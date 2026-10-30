import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parkedTabs, tabGroups } from '../src/core/selectors';
import { MENU_SAVE, MENU_SUSPEND, COMMAND_SUSPEND, onCommand, onMenuClick } from '../src/tabs/menu';
import {
  pendingDismissals,
  queueDismiss,
  SUSPEND_GROUP_MS,
  suspendTab,
  tabEntityId,
  takeBatches,
  takeDismissals,
  type TabLike,
} from '../src/tabs/park';
import { queueSave, takeSaves, takeSaveTarget } from '../src/tabs/save';
import { Device } from './device';

const NOW = 1_800_000_000_000;

let local: Record<string, unknown>;
let session: Record<string, unknown>;
let removed: number[];
let opened: string[];
let popupFails: boolean;

function area(store: () => Record<string, unknown>) {
  return {
    get: async (key: string | null) => {
      const data = store();
      return key === null ? { ...data } : key in data ? { [key]: data[key] } : {};
    },
    set: async (items: Record<string, unknown>) => void Object.assign(store(), items),
    remove: async (keys: string | string[]) => {
      for (const k of [keys].flat()) delete store()[k];
    },
  };
}

beforeEach(() => {
  local = {};
  session = {};
  removed = [];
  opened = [];
  popupFails = false;
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: { local: area(() => local), session: area(() => session) },
    tabs: { remove: async (id: number) => void removed.push(id) },
    action: {
      openPopup: async () => {
        if (popupFails) throw new Error('no soportado');
        opened.push('popup');
      },
    },
    windows: { create: async ({ url }: { url: string }) => void opened.push(`window:${url}`) },
    runtime: { getURL: (p: string) => `chrome-extension://x/${p}` },
  };
});

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

function tab(id: number, over: Partial<TabLike> = {}): TabLike {
  return { id, url: `https://x.dev/${id}`, title: `T${id}`, active: true, pinned: false, ...over };
}

/** Aplica las tandas en cola como lo hace la pestaña nueva. */
async function drainInto(d: Device): Promise<void> {
  for (const batch of await takeBatches()) {
    batch.tabs.forEach((t, i) => {
      d.tick(1).do((m) =>
        m.parkTab(tabEntityId(batch.id, (batch.offset ?? 0) + i), {
          url: t.url,
          title: t.title,
          parkedAt: batch.at,
          group: batch.id,
          from: d.id,
        }),
      );
    });
  }
}

describe('suspender una pestaña', () => {
  it('la cierra y la encola, aunque sea la activa o esté fijada', async () => {
    expect(await suspendTab(tab(1, { pinned: true }), NOW)).toBe(true);
    expect(removed).toEqual([1]);
    expect((await takeBatches())[0]!.tabs).toEqual([{ url: 'https://x.dev/1', title: 'T1' }]);
  });

  it('no toca lo que no es una página web', async () => {
    expect(await suspendTab(tab(1, { url: 'chrome://settings' }), NOW)).toBe(false);
    expect(removed).toEqual([]);
  });

  it('las de la misma media hora van a la misma tanda, sin pisarse', async () => {
    await suspendTab(tab(1), NOW);
    await suspendTab(tab(2), NOW + 10 * 60_000);
    await suspendTab(tab(3), NOW + 20 * 60_000);
    const d = new Device('aaaa');
    // Las tres siguen en cola juntas: claves distintas aunque compartan tanda.
    await drainInto(d);

    const groups = tabGroups(d.state);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.tabs.map((t) => t.url)).toEqual(['https://x.dev/1', 'https://x.dev/2', 'https://x.dev/3']);
  });

  it('pasada la media hora desde la última, empieza otra tanda', async () => {
    await suspendTab(tab(1), NOW);
    await suspendTab(tab(2), NOW + SUSPEND_GROUP_MS + 1);
    const d = new Device('aaaa');
    await drainInto(d);
    expect(new Set(parkedTabs(d.state).map((t) => t.group)).size).toBe(2);
  });
});

describe('menú contextual y atajos', () => {
  it('"Suspender" desde el menú y desde el atajo', async () => {
    await onMenuClick({ menuItemId: MENU_SUSPEND }, tab(1));
    await onCommand(COMMAND_SUSPEND, tab(2));
    expect(removed).toEqual([1, 2]);
  });

  it('"Guardar" sobre la página anota la página y abre el popup', async () => {
    await onMenuClick({ menuItemId: MENU_SAVE }, tab(1));
    expect(opened).toEqual(['popup']);
    expect(await takeSaveTarget()).toMatchObject({ url: 'https://x.dev/1', title: 'T1' });
  });

  it('"Guardar" sobre un link guarda el link, no la página', async () => {
    await onMenuClick({ menuItemId: MENU_SAVE, linkUrl: 'https://otro.dev/post' }, tab(1));
    expect(await takeSaveTarget()).toMatchObject({ url: 'https://otro.dev/post', title: '' });
  });

  it('si Chrome no deja abrir el popup, abre el formulario en una ventanita', async () => {
    popupFails = true;
    await onMenuClick({ menuItemId: MENU_SAVE }, tab(1));
    expect(opened).toEqual(['window:chrome-extension://x/src/popup/index.html']);
  });

  it('no ofrece guardar páginas internas', async () => {
    await onMenuClick({ menuItemId: MENU_SAVE }, tab(1, { url: 'chrome://extensions' }));
    expect(opened).toEqual([]);
  });

  it('la página anotada vence: el popup abierto después usa la pestaña activa', async () => {
    await onMenuClick({ menuItemId: MENU_SAVE }, tab(1));
    expect(await takeSaveTarget(Date.now() + 60_000)).toBeNull();
  });
});

describe('cola de guardados', () => {
  it('se toman en orden y se vacía', async () => {
    await queueSave({ url: 'https://b.dev', title: 'B', catId: 'c1', at: 2 });
    await queueSave({ url: 'https://a.dev', title: 'A', catId: 'c1', at: 1 });

    expect((await takeSaves()).map((s) => s.title)).toEqual(['A', 'B']);
    expect(await takeSaves()).toEqual([]);
  });
});

describe('restauraciones desde el popup', () => {
  it('se ven como pendientes hasta que la pestaña nueva las toma', async () => {
    await queueDismiss('tab_g_0');
    await queueDismiss('tab_g_0');
    await queueDismiss('tab_g_1');

    expect([...(await pendingDismissals())].sort()).toEqual(['tab_g_0', 'tab_g_1']);
    expect((await takeDismissals()).sort()).toEqual(['tab_g_0', 'tab_g_1']);
    expect(await pendingDismissals()).toEqual(new Set());
  });
});
