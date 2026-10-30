import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fold } from '../src/core/fold';
import { parkedTabs, tabGroups } from '../src/core/selectors';
import { emptyState, type State } from '../src/core/types';
import { opsFileName, syncOnce } from '../src/sync/engine';
import {
  DEFAULT_TAB_SETTINGS,
  makeBatch,
  normalizeSite,
  parkable,
  parkIdleTabs,
  tabEntityId,
  takeBatches,
  type TabLike,
  type TabSettings,
} from '../src/tabs/park';
import { Device } from './device';
import { FakeDrive, FakeStore } from './fake-drive';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;
const ON: TabSettings = { auto: true, idleMinutes: 60, keep: [] };

function tab(over: Partial<TabLike> = {}): TabLike {
  return {
    id: 1,
    url: 'https://example.com/a',
    title: 'Ejemplo',
    active: false,
    pinned: false,
    audible: false,
    status: 'complete',
    lastAccessed: NOW - 2 * HOUR,
    ...over,
  };
}

/** Estaciona en `d` las pestañas de una tanda, como lo hace la new tab. */
function park(d: Device, batchId: string, urls: string[], at = NOW): void {
  urls.forEach((url, i) => {
    d.tick(1).do((m) =>
      m.parkTab(tabEntityId(batchId, i), { url, title: url, parkedAt: at, group: batchId, from: d.id }),
    );
  });
}

describe('qué se estaciona', () => {
  it('una pestaña inactiva más allá del umbral, sí', () => {
    expect(parkable(tab(), ON, NOW)).toBe(true);
  });

  it('una usada hace menos que el umbral, no', () => {
    expect(parkable(tab({ lastAccessed: NOW - 30 * 60_000 }), ON, NOW)).toBe(false);
  });

  it('nunca la activa, las fijadas, las que suenan ni las que cargan', () => {
    expect(parkable(tab({ active: true }), ON, NOW)).toBe(false);
    expect(parkable(tab({ pinned: true }), ON, NOW)).toBe(false);
    expect(parkable(tab({ audible: true }), ON, NOW)).toBe(false);
    expect(parkable(tab({ status: 'loading' }), ON, NOW)).toBe(false);
  });

  it('nunca lo que no es una página web', () => {
    expect(parkable(tab({ url: 'chrome://settings' }), ON, NOW)).toBe(false);
    expect(parkable(tab({ url: 'chrome-extension://abc/index.html' }), ON, NOW)).toBe(false);
    expect(parkable(tab({ url: undefined }), ON, NOW)).toBe(false);
  });

  it('respeta la lista de sitios, subdominios incluidos', () => {
    const keep = { ...ON, keep: ['google.com'] };
    expect(parkable(tab({ url: 'https://mail.google.com/u/0' }), keep, NOW)).toBe(false);
    expect(parkable(tab({ url: 'https://google.com' }), keep, NOW)).toBe(false);
    expect(parkable(tab({ url: 'https://notgoogle.com' }), keep, NOW)).toBe(true);
  });

  it('sin `lastAccessed` no adivina: no la toca', () => {
    expect(parkable(tab({ lastAccessed: undefined }), ON, NOW)).toBe(false);
  });

  it('"estacionar ahora" ignora el umbral pero no las protecciones', () => {
    const fresh = tab({ lastAccessed: NOW - 1000 });
    expect(parkable(fresh, ON, NOW, { ignoreIdle: true })).toBe(true);
    expect(parkable(tab({ pinned: true }), ON, NOW, { ignoreIdle: true })).toBe(false);
  });

  it('normaliza lo que la gente escribe como sitio', () => {
    expect(normalizeSite('https://www.GitHub.com/foo')).toBe('github.com');
    expect(normalizeSite('  meet.google.com ')).toBe('meet.google.com');
    expect(normalizeSite('')).toBe('');
  });
});

describe('tablero de pestañas', () => {
  it('agrupa por día: la tanda más reciente primero, cada una en su orden original', () => {
    const d = new Device('aaaa');
    park(d, 'vieja', ['https://a.dev', 'https://b.dev'], NOW - HOUR);
    park(d, 'nueva', Array.from({ length: 12 }, (_, i) => `https://n.dev/${i}`), NOW);

    const groups = tabGroups(d.state);
    expect(groups).toHaveLength(1);
    // Orden numérico: la 10 va después de la 2, no entre la 1 y la 2.
    expect(groups[0]!.tabs.map((t) => t.url)).toEqual([
      ...Array.from({ length: 12 }, (_, i) => `https://n.dev/${i}`),
      'https://a.dev',
      'https://b.dev',
    ]);
  });

  it('días distintos van en grupos distintos, el más reciente primero', () => {
    const d = new Device('aaaa');
    park(d, 'anteayer', ['https://a.dev'], NOW - 48 * HOUR);
    park(d, 'hoy', ['https://b.dev'], NOW);

    expect(tabGroups(d.state).map((g) => g.tabs.map((t) => t.url))).toEqual([['https://b.dev'], ['https://a.dev']]);
  });

  it('restaurar o descartar la saca del tablero', () => {
    const d = new Device('aaaa');
    park(d, 'g', ['https://a.dev', 'https://b.dev']);
    d.tick(1).do((m) => m.dismissTab(tabEntityId('g', 0)));

    expect(parkedTabs(d.state).map((t) => t.url)).toEqual(['https://b.dev']);
  });

  it('filtra por la búsqueda', () => {
    const d = new Device('aaaa');
    park(d, 'g', ['https://rust-lang.org', 'https://go.dev']);
    expect(tabGroups(d.state, 'rust')[0]!.tabs.map((t) => t.url)).toEqual(['https://rust-lang.org']);
    expect(tabGroups(d.state, 'nada')).toHaveLength(0);
  });

  it('procesar la misma tanda dos veces no la duplica', () => {
    const d = new Device('aaaa');
    park(d, 'g', ['https://a.dev']);
    park(d, 'g', ['https://a.dev']);
    expect(parkedTabs(d.state)).toHaveLength(1);
  });

  it('una tanda procesada tarde no revive una pestaña ya restaurada', () => {
    const d = new Device('aaaa');
    park(d, 'g', ['https://a.dev']);
    d.tick(1).do((m) => m.dismissTab(tabEntityId('g', 0)));
    park(d, 'g', ['https://a.dev']);
    expect(parkedTabs(d.state)).toHaveLength(0);
  });

  it('se pliega sobre un estado guardado por una versión sin pestañas', () => {
    const d = new Device('aaaa');
    park(d, 'g', ['https://a.dev']);
    const viejo = emptyState() as Partial<State>;
    delete viejo.tabs;

    const state = fold(viejo as State, d.ops);
    expect(parkedTabs(state)).toHaveLength(1);
  });

  it('el id de la tanda es único y lleva el momento', () => {
    const a = makeBatch([tab()], NOW);
    const b = makeBatch([tab()], NOW);
    expect(a.id).not.toBe(b.id);
    expect(a.tabs).toEqual([{ url: 'https://example.com/a', title: 'Ejemplo' }]);
  });
});

describe('pestañas entre máquinas', () => {
  it('lo estacionado en una se ve y se restaura desde la otra', async () => {
    const drive = new FakeDrive();
    const a = new FakeStore(new Device('aaaa'));
    const b = new FakeStore(new Device('bbbb'));

    park(a.device, 'g', ['https://a.dev', 'https://b.dev']);
    await syncOnce(a, drive);
    await syncOnce(b, drive);
    expect(parkedTabs(b.device.state).map((t) => t.from)).toEqual(['aaaa', 'aaaa']);

    b.device.tick(10).do((m) => m.dismissTab(tabEntityId('g', 0)));
    await syncOnce(b, drive);
    await syncOnce(a, drive);
    expect(parkedTabs(a.device.state).map((t) => t.url)).toEqual(['https://b.dev']);
  });

  it('un mes de estacionar y restaurar no infla los archivos', async () => {
    const drive = new FakeDrive();
    const a = new FakeStore(new Device('aaaa'));
    const b = new FakeStore(new Device('bbbb'));

    for (let day = 0; day < 30; day++) {
      const batch = `d${day}`;
      park(a.device, batch, Array.from({ length: 40 }, (_, i) => `https://x.dev/${day}/${i}`));
      await syncOnce(a, drive);
      await syncOnce(b, drive);
      // B restaura todo lo del día desde la otra máquina.
      for (let i = 0; i < 40; i++) b.device.tick(1).do((m) => m.dismissTab(tabEntityId(batch, i)));
      await syncOnce(b, drive);
      await syncOnce(a, drive);
    }
    await syncOnce(b, drive);
    await syncOnce(a, drive);

    expect(parkedTabs(a.device.state)).toHaveLength(0);
    expect(drive.contentOf(opsFileName('aaaa'))!.length).toBeLessThan(2_000);
    expect(drive.contentOf(opsFileName('bbbb'))!.length).toBeLessThan(2_000);
  });
});

describe('el worker', () => {
  let storage: Record<string, unknown>;
  let removed: number[];
  let events: string[];
  let open: TabLike[];

  beforeEach(() => {
    storage = {};
    removed = [];
    events = [];
    open = [];
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: async (key: string | null) =>
            key === null ? { ...storage } : key in storage ? { [key]: storage[key] } : {},
          set: async (items: Record<string, unknown>) => {
            events.push('queue');
            Object.assign(storage, items);
          },
          remove: async (keys: string[]) => {
            for (const k of keys) delete storage[k];
          },
        },
      },
      tabs: {
        query: async () => open,
        remove: async (ids: number[]) => {
          events.push('close');
          removed.push(...ids);
        },
      },
    };
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it('apagado por defecto: no cierra nada', async () => {
    open = [tab()];
    expect(DEFAULT_TAB_SETTINGS.auto).toBe(false);
    expect(await parkIdleTabs(NOW)).toBe(0);
    expect(removed).toEqual([]);
  });

  it('encola la tanda ANTES de cerrar las pestañas', async () => {
    storage['bookie:tabSettings'] = ON;
    open = [tab({ id: 1 }), tab({ id: 2, active: true }), tab({ id: 3, pinned: true }), tab({ id: 4 })];

    expect(await parkIdleTabs(NOW)).toBe(2);
    expect(removed).toEqual([1, 4]);
    expect(events).toEqual(['queue', 'close']);

    const batches = await takeBatches();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.tabs).toHaveLength(2);
    // Tomarlas las saca de la cola.
    expect(await takeBatches()).toEqual([]);
  });
});
