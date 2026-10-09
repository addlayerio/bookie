// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { confirmDialog, formDialog } from '../src/newtab/ui/dialog';
import { defaultDeviceName, openSettings } from '../src/newtab/ui/settings';
import {
  columnDropId,
  groupLabel,
  PANEL_TYPES,
  parseColumnDropId,
  renderBoard,
  renderTabs,
  renderTabsNav,
} from '../src/newtab/ui/view';
import { DEFAULT_TAB_SETTINGS, type TabSettings } from '../src/tabs/park';
import { renderSaveForm } from '../src/popup/form';
import { renderLauncher, type LauncherOptions } from '../src/popup/launcher';
import { bookmarkTargets } from '../src/core/selectors';
import type { Actions } from '../src/newtab/ui/view';
import type { SyncManager, SyncStatus } from '../src/sync/manager';
import { Device } from './device';

/**
 * Tests de la capa DOM. Existen por dos bugs concretos que llegaron al usuario:
 *
 *  1. Enter en un diálogo cancelaba en vez de confirmar.
 *  2. Los bookmarks no se podían arrastrar.
 *
 * Los dos son invariantes de la plataforma que se rompen en silencio: el
 * `type` por defecto de un `<button>` dentro de un form es `submit`, y los
 * `<a href>`/`<img>` son arrastrables nativamente. Nada tipa eso, así que se
 * fija acá.
 */

beforeAll(() => {
  // `_favicon` solo existe dentro de la extensión. Se simula lo mínimo para
  // que `faviconUrl` produzca URLs reales y se pueda probar la cascada.
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      id: 'testextensionid',
      getURL: (path: string) => `chrome-extension://testextensionid${path}`,
    },
  };

  // jsdom no implementa <dialog>. Se emula lo mínimo: `close(value)` fija
  // returnValue y dispara 'close', que es el contrato del que depende dialog.ts.
  const proto = window.HTMLDialogElement.prototype;
  proto.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto.close = function close(this: HTMLDialogElement, value?: string) {
    this.open = false;
    if (value !== undefined) this.returnValue = value;
    this.dispatchEvent(new Event('close'));
  };
});

beforeEach(() => {
  document.body.replaceChildren();
});

/** Acciones que no hacen nada: estos tests miran el DOM, no el comportamiento. */
const noopActions = new Proxy({}, { get: () => () => {} }) as Actions;

/**
 * Enter dentro de un form dispara *implicit submission*, y el browser elige el
 * PRIMER botón submit del DOM. Si "Cancelar" fuera submit y estuviera primero,
 * confirmar con Enter cancelaría — que es exactamente lo que pasaba.
 */
function firstSubmitButton(dlg: HTMLDialogElement): HTMLButtonElement {
  const buttons = [...dlg.querySelectorAll('button')];
  return buttons.find((b) => b.type !== 'button')!;
}

describe('diálogos: Enter confirma, no cancela', () => {
  it('el primer botón submit de formDialog es el de confirmar', () => {
    void formDialog({ title: 'Nueva categoría', fields: [{ name: 'title', label: 'Nombre' }] });
    const dlg = document.querySelector('dialog')!;

    expect(firstSubmitButton(dlg).value).toBe('ok');
    expect(dlg.querySelector<HTMLButtonElement>('[data-cancel]')!.type).toBe('button');
  });

  it('el primer botón submit de confirmDialog es el de confirmar', () => {
    void confirmDialog({ title: 'Eliminar', message: '¿Seguro?' });
    const dlg = document.querySelector('dialog')!;

    expect(firstSubmitButton(dlg).value).toBe('ok');
    expect(dlg.querySelector<HTMLButtonElement>('[data-cancel]')!.type).toBe('button');
  });

  it('formDialog resuelve con los datos al confirmar', async () => {
    const pending = formDialog({
      title: 'Nueva categoría',
      fields: [{ name: 'title', label: 'Nombre' }],
    });
    const dlg = document.querySelector('dialog')!;
    dlg.querySelector('input')!.value = 'Rust';
    dlg.close('ok');

    expect(await pending).toEqual({ title: 'Rust' });
  });

  it('formDialog resuelve null al cancelar', async () => {
    const pending = formDialog({ title: 'x', fields: [{ name: 'title', label: 'Nombre' }] });
    document.querySelector('dialog')!.close('');
    expect(await pending).toBeNull();
  });

  it('confirmDialog distingue confirmar de cancelar', async () => {
    const ok = confirmDialog({ title: 'x', message: 'y' });
    document.querySelector('dialog')!.close('ok');
    expect(await ok).toBe(true);

    const cancel = confirmDialog({ title: 'x', message: 'y' });
    document.querySelector('dialog')!.close('');
    expect(await cancel).toBe(false);
  });

  it('el diálogo se saca del DOM al cerrarse', async () => {
    const pending = confirmDialog({ title: 'x', message: 'y' });
    document.querySelector('dialog')!.close('');
    await pending;
    expect(document.querySelector('dialog')).toBeNull();
  });
});

describe('diálogo de crear panel', () => {
  it('ofrece los tres tipos de panel', () => {
    // El usuario no encontraba "más usados": está dentro de este diálogo, así
    // que conviene fijar que realmente aparezca y no confiar en que compila.
    void formDialog({
      title: 'Nuevo panel',
      fields: [
        { name: 'title', label: 'Nombre' },
        { name: 'kind', label: 'Contenido', type: 'select', value: 'normal', options: [...PANEL_TYPES] },
      ],
    });

    const select = document.querySelector<HTMLSelectElement>('dialog select[name="kind"]')!;
    expect([...select.options].map((o) => o.value)).toEqual(['normal', 'recent', 'frequent']);
    expect([...select.options].map((o) => o.textContent)).toEqual(
      PANEL_TYPES.map((t) => t.label),
    );
    expect(select.value).toBe('normal');
  });

  it('el tipo elegido llega en los datos del formulario', () => {
    const pending = formDialog({
      title: 'Nuevo panel',
      fields: [
        { name: 'title', label: 'Nombre' },
        { name: 'kind', label: 'Contenido', type: 'select', value: 'normal', options: [...PANEL_TYPES] },
      ],
    });

    const dlg = document.querySelector('dialog')!;
    dlg.querySelector('input')!.value = 'Lo que más uso';
    dlg.querySelector<HTMLSelectElement>('select')!.value = 'frequent';
    dlg.close('ok');

    return expect(pending).resolves.toEqual({ title: 'Lo que más uso', kind: 'frequent' });
  });
});

describe('render de bookmarks', () => {

  function boardWithOneBookmark(): { host: HTMLElement; boardId: string } {
    const d = new Device('aaaa');
    const board = d.do((m, s) => m.addBoard(s, 'Dev'));
    const cat = d.tick(10).do((m, s) => m.addCategory(s, board.eid, 'Rust'));
    d.tick(10).do((m, s) => m.addBookmark(s, cat.eid, 'https://doc.rust-lang.org', 'The Book'));

    const host = document.createElement('main');
    document.body.append(host);
    renderBoard(host, d.state, board.eid, '', noopActions);
    return { host, boardId: board.eid };
  }

  it('el link y el favicon no son arrastrables nativamente', () => {
    // El drag nativo de <a>/<img> dispara pointercancel y mata la sesión de
    // arrastre propia: sin esto, los bookmarks no se pueden mover.
    const { host } = boardWithOneBookmark();

    expect(host.querySelector<HTMLAnchorElement>('.bm-link')!.draggable).toBe(false);
    expect(host.querySelector<HTMLImageElement>('.bm-icon')!.draggable).toBe(false);
  });

  it('los contenedores de drop llevan los atributos que espera dnd.ts', () => {
    const { host, boardId } = boardWithOneBookmark();

    // Cada columna es un contenedor de categorías, con su índice codificado.
    const column = host.querySelector<HTMLElement>('.column')!;
    expect(column.dataset.dropKind).toBe('cat');
    expect(parseColumnDropId(column.dataset.dropId!)).toEqual({ boardId, column: 0 });

    const body = host.querySelector<HTMLElement>('.panel-body')!;
    expect(body.dataset.dropKind).toBe('bm');
    expect(body.dataset.dropId).toBeTruthy();

    const row = host.querySelector<HTMLElement>('.bm')!;
    expect(row.dataset.dragKind).toBe('bm');
    expect(row.dataset.dragId).toBeTruthy();
  });

  it('el panel de categoría solo se arrastra desde su header', () => {
    const { host } = boardWithOneBookmark();
    const panel = host.querySelector<HTMLElement>('.panel')!;

    expect(panel.dataset.dragKind).toBe('cat');
    // dnd.ts busca `:scope > [data-drag-handle]`: tiene que ser hijo directo.
    expect(panel.querySelector(':scope > [data-drag-handle]')).toBe(
      panel.querySelector('.panel-head'),
    );
  });

  it('dibuja al menos 4 columnas, todas receptoras de paneles', () => {
    const { host } = boardWithOneBookmark();
    const columns = [...host.querySelectorAll<HTMLElement>('.column')];

    expect(columns.length).toBeGreaterThanOrEqual(4);
    columns.forEach((col, index) => {
      expect(parseColumnDropId(col.dataset.dropId!).column).toBe(index);
    });
  });

  it('cada panel se dibuja en la columna que dice su modelo', () => {
    const d = new Device('aaaa');
    const board = d.do((m, s) => m.addBoard(s, 'Dev'));
    d.tick(10).do((m, s) => m.addCategory(s, board.eid, 'Izquierda', null, 0));
    d.tick(10).do((m, s) => m.addCategory(s, board.eid, 'Derecha', null, 2));

    const host = document.createElement('main');
    document.body.append(host);
    renderBoard(host, d.state, board.eid, '', noopActions);

    const columns = [...host.querySelectorAll<HTMLElement>('.column')];
    const titlesIn = (i: number): string[] =>
      [...columns[i]!.querySelectorAll('.panel-title')].map((t) => t.textContent!);

    expect(titlesIn(0)).toEqual(['Izquierda']);
    expect(titlesIn(1)).toEqual([]);
    expect(titlesIn(2)).toEqual(['Derecha']);
  });

  it('los botones de acción no inician arrastre', () => {
    const { host } = boardWithOneBookmark();
    for (const btn of host.querySelectorAll('.icon-btn')) {
      expect(btn.closest('[data-no-drag]')).not.toBeNull();
    }
  });
});

describe('favicons', () => {
  function rowFor(url: string, title = 'Un sitio'): HTMLElement {
    const d = new Device('aaaa');
    const board = d.do((m, s) => m.addBoard(s, 'Dev'));
    const cat = d.tick(10).do((m, s) => m.addCategory(s, board.eid, 'C'));
    d.tick(10).do((m, s) => m.addBookmark(s, cat.eid, url, title));

    const host = document.createElement('main');
    document.body.append(host);
    renderBoard(host, d.state, board.eid, '', noopActions);
    return host.querySelector<HTMLElement>('.bm-icon-wrap')!;
  }

  it('pide el favicon por la URL completa del marcador', () => {
    const img = rowFor('https://github.com/rust-lang/rust').querySelector('img')!;
    const src = new URL(img.src);

    expect(src.pathname).toBe('/_favicon/');
    expect(src.searchParams.get('pageUrl')).toBe('https://github.com/rust-lang/rust');
    expect(src.searchParams.get('size')).toBe('32');
  });

  it('si la URL completa no da en el caché, reintenta con el origen', () => {
    // La base de favicons se consulta por URL EXACTA: un marcador a una página
    // que el usuario nunca abrió no tiene entrada, aunque sí conozca el sitio.
    const img = rowFor('https://github.com/rust-lang/rust').querySelector('img')!;

    img.dispatchEvent(new Event('error'));

    expect(new URL(img.src).searchParams.get('pageUrl')).toBe('https://github.com');
  });

  it('si tampoco hay ícono para el origen, queda el monograma', () => {
    const wrap = rowFor('https://github.com/rust-lang/rust');
    const img = wrap.querySelector('img')!;

    img.dispatchEvent(new Event('error')); // reintento con el origen
    img.dispatchEvent(new Event('error')); // sin ícono en ninguna forma

    expect(wrap.querySelector('img')).toBeNull();
    expect(wrap.textContent).toBe('G');
  });

  it('no reintenta en bucle cuando la URL ya es el origen', () => {
    const wrap = rowFor('https://github.com');
    const img = wrap.querySelector('img')!;

    img.dispatchEvent(new Event('error'));

    expect(wrap.querySelector('img')).toBeNull();
  });

  it('el monograma sale del host, sin www', () => {
    expect(rowFor('https://www.netflix.com/browse').textContent).toBe('N');
    expect(rowFor('https://docs.rs').textContent).toBe('D');
  });

  it('sin URL parseable cae al título', () => {
    expect(rowFor('no-es-una-url', 'Zoho').textContent).toBe('Z');
  });

  it('el color depende solo del host, así el tablero no titila al redibujar', () => {
    const hue = (url: string): string | null =>
      rowFor(url).style.getPropertyValue('--monogram-hue');

    // Mismo sitio, distintas páginas → mismo color.
    expect(hue('https://github.com/a')).toBe(hue('https://github.com/b'));
    // Dos renders del mismo marcador → mismo color.
    expect(hue('https://github.com/a')).toBe(hue('https://github.com/a'));
    // Sitios distintos → colores distintos.
    expect(hue('https://github.com/a')).not.toBe(hue('https://gitlab.com/a'));
  });
});

describe('pantalla de sincronización', () => {
  /** Manager mínimo: la pantalla solo lee estado y dispara acciones. */
  function fakeManager(state: Partial<SyncStatus> = {}) {
    const status: SyncStatus = {
      state: 'idle',
      lastSync: Date.now() - 120_000,
      lastError: null,
      lastResult: null,
      ...state,
    };
    return {
      getStatus: () => status,
      onChange: () => () => {},
      connect: async () => {},
      disconnect: async () => {},
      run: async () => {},
    } as unknown as SyncManager;
  }

  function open(overrides: Partial<SyncStatus> = {}, names: Record<string, string> = {}): HTMLElement {
    openSettings({
      manager: fakeManager(overrides),
      deviceId: 'a1b2c3',
      deviceName: (id) => names[id] ?? null,
      renameDevice: () => {},
      isRetired: () => false,
      retireDevice: () => {},
      usageCount: 0,
      clearUsage: () => {},
      openImport: () => {},
    });
    return document.querySelector('dialog')!;
  }

  it('lo técnico va plegado, no a la vista', () => {
    const dlg = open();
    const details = dlg.querySelector('details')!;

    expect(details.open).toBe(false);
    // El id crudo y el nombre de archivo solo existen dentro del bloque plegado.
    expect(details.textContent).toContain('a1b2c3');
    expect(details.textContent).toContain('bookie-ops-a1b2c3.jsonl');

    const visible = dlg.textContent!.replace(details.textContent!, '');
    expect(visible).not.toContain('bookie-ops-');
    expect(visible).not.toContain('.jsonl');
  });

  it('muestra el nombre de la máquina, no su id', () => {
    const dlg = open(
      {
        lastResult: {
          pulled: 0,
          pushed: 0,
          skipped: 0,
          pruned: 0,
          purged: 0,
          retired: false,
          devices: [
            { id: 'a1b2c3', lastWrite: new Date().toISOString(), isSelf: true },
            { id: 'd4e5f6', lastWrite: new Date(Date.now() - 7_200_000).toISOString(), isSelf: false },
          ],
        },
      },
      { a1b2c3: 'Desktop casa', d4e5f6: 'Laptop trabajo' },
    );

    const rows = [...dlg.querySelectorAll('.device')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('.device-name')!.textContent).toBe('Desktop casa');
    expect(rows[0]!.querySelector('.device-meta')!.textContent).toBe('Esta computadora');
    expect(rows[1]!.querySelector('.device-name')!.textContent).toBe('Laptop trabajo');
    expect(rows[1]!.querySelector('.device-meta')!.textContent).toBe('hace 2 h');
  });

  it('antes del primer sync ya lista esta computadora', () => {
    const dlg = open({ lastResult: null }, { a1b2c3: 'Desktop casa' });
    const rows = [...dlg.querySelectorAll('.device')];

    expect(rows).toHaveLength(1);
    expect(rows[0]!.querySelector('.device-meta')!.textContent).toBe('Esta computadora');
  });

  it('solo se puede renombrar la máquina propia', () => {
    const dlg = open({
      lastResult: {
        pulled: 0,
        pushed: 0,
        skipped: 0,
        pruned: 0,
        purged: 0,
        retired: false,
        devices: [
          { id: 'a1b2c3', lastWrite: '', isSelf: true },
          { id: 'd4e5f6', lastWrite: '', isSelf: false },
        ],
      },
    });
    const rows = [...dlg.querySelectorAll('.device')];

    expect(rows[0]!.querySelector('.icon-btn')).not.toBeNull();
    expect(rows[1]!.querySelector('.icon-btn')).toBeNull();
  });

  it('convierte en link las URLs que trae el error', () => {
    // Google manda en el mensaje el link exacto para arreglar el problema;
    // como texto plano hay que seleccionarlo y copiarlo a mano.
    const dlg = open({
      state: 'error',
      lastError:
        'Google Drive API has not been used in project 694356326778. Enable it by visiting ' +
        'https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=694356326778 then retry.',
    });

    const link = dlg.querySelector<HTMLAnchorElement>('.settings-error a')!;
    expect(link.href).toContain('console.developers.google.com');
    expect(link.target).toBe('_blank');
    // El texto alrededor del link tiene que seguir intacto.
    expect(dlg.querySelector('.settings-error')!.textContent).toContain('then retry.');
  });

  it('no interpreta el error como HTML', () => {
    // El texto viene de una respuesta remota: se arma con textContent, nunca
    // con innerHTML.
    const dlg = open({ state: 'error', lastError: 'roto <img src=x onerror=alert(1)> fin' });
    const box = dlg.querySelector('.settings-error')!;

    expect(box.querySelector('img')).toBeNull();
    expect(box.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('distingue sesión caducada de nunca haber conectado', () => {
    // Son situaciones distintas y necesitan mensajes distintos: una pide
    // configurar, la otra solo volver a autorizar. Mostrar "Sin conectar" en
    // ambas hacía parecer que la extensión se olvida sola.
    const caducada = open({ state: 'expired' });
    expect(caducada.querySelector('.settings-headline')!.textContent).toBe(
      'La sesión con Google caducó',
    );
    // Lo más importante del mensaje: que no se perdió nada.
    expect(caducada.textContent).toMatch(/No se perdió nada/);
    expect(caducada.querySelector('.btn--primary')!.textContent).toBe('Reconectar con Google');
    (caducada as HTMLDialogElement).close('');

    const nunca = open({ state: 'disconnected' });
    expect(nunca.querySelector('.settings-headline')!.textContent).toBe(
      'Tus bookmarks están solo en esta computadora',
    );
    expect(nunca.textContent).not.toMatch(/caducó/);
    expect(nunca.querySelector('.btn--primary')!.textContent).toBe('Conectar con Google');
  });

  it('al caducar muestra el motivo que devolvió Google, no un mensaje vacío', () => {
    const dlg = open({
      state: 'expired',
      lastError: 'La solicitud de autorización falló: interaction_required',
    });
    expect(dlg.querySelector('.settings-error')!.textContent).toContain('interaction_required');
  });

  it('el titular dice qué pasa, sin jerga de estados', () => {
    expect(open({ state: 'idle' }).querySelector('.settings-headline')!.textContent).toBe(
      'Tus bookmarks se guardan en Google Drive',
    );
    document.querySelector('dialog')!.close('');
    expect(open({ state: 'disconnected' }).querySelector('.settings-headline')!.textContent).toBe(
      'Tus bookmarks están solo en esta computadora',
    );
  });
});

describe('nombre por defecto de la máquina', () => {
  it('incluye el sistema y un sufijo del id', () => {
    // Sin sufijo, dos máquinas del mismo sistema tendrían nombre idéntico y la
    // lista no serviría para distinguirlas.
    const name = defaultDeviceName('a1b2c3d4e5');
    expect(name).toMatch(/^Chrome en /);
    expect(name).toContain('a1b2');
    expect(defaultDeviceName('ffffffff')).not.toBe(name);
  });
});

describe('codificación del id de columna', () => {
  it('ida y vuelta', () => {
    expect(parseColumnDropId(columnDropId('board_abc123', 3))).toEqual({
      boardId: 'board_abc123',
      column: 3,
    });
  });

  it('usa el último separador, así un id con # no rompe el parseo', () => {
    expect(parseColumnDropId(columnDropId('board_a#b', 7))).toEqual({
      boardId: 'board_a#b',
      column: 7,
    });
  });
});

describe('contabilización de aperturas', () => {
  function bookmarkRowIn(auto: boolean): HTMLElement {
    const d = new Device('aaaa');
    const board = d.do((m, s) => m.addBoard(s, 'Dev'));
    const cat = d.tick(10).do((m, s) =>
      m.addCategory(s, board.eid, 'P', null, 0, auto ? 'frequent' : 'normal'),
    );
    const bm = d.tick(10).do((m, s) => m.addBookmark(s, cat.eid, 'https://x.dev', 'X'));
    if (auto) d.tick(10).do((m) => m.recordUsage(bm.eid, 'aaaa', 5, 1000));

    const host = document.createElement('main');
    document.body.append(host);
    renderBoard(host, d.state, board.eid, '', noopActions);
    return host.querySelector<HTMLElement>('.bm')!;
  }

  it('toda fila lleva su id, se pueda arrastrar o no', () => {
    // El contador de clicks lo lee de acá. Si dependiera de `data-drag-id`, en
    // los paneles automáticos —donde la fila no se arrastra— no contaría nada,
    // y esos son justamente los paneles que viven del conteo.
    expect(bookmarkRowIn(false).dataset.bmId).toBeTruthy();
    expect(bookmarkRowIn(true).dataset.bmId).toBeTruthy();
  });

  it('en un panel automático la fila no se arrastra pero sí se identifica', () => {
    const row = bookmarkRowIn(true);
    expect(row.dataset.dragKind).toBeUndefined();
    expect(row.dataset.bmId).toBeTruthy();
  });
});

describe('pestañas estacionadas', () => {
  const NOW = new Date(2026, 9, 9, 18, 0).getTime();

  function parked(): Device {
    const d = new Device('aaaa');
    const fields = (url: string, at: number, group: string, from = 'aaaa') => ({
      url,
      title: url,
      parkedAt: at,
      group,
      from,
    });
    d.do((m) => m.parkTab('tab_g1_0', fields('https://a.dev', NOW - 60_000, 'g1')));
    d.tick(1).do((m) => m.parkTab('tab_g1_1', fields('https://b.dev', NOW - 60_000, 'g1')));
    d.tick(1).do((m) => m.parkTab('tab_g2_0', fields('https://c.dev', NOW - 26 * 3_600_000, 'g2', 'bbbb')));
    d.tick(1).do((m) => m.nameDevice('bbbb', 'Laptop'));
    return d;
  }

  function render(d: Device, query = ''): HTMLElement {
    const host = document.createElement('main');
    renderTabs(
      host,
      d.state,
      { deviceId: 'aaaa', deviceName: (id) => d.state.devs[id]?.name ?? null, autoEnabled: true, query, now: NOW },
      noopActions,
    );
    return host;
  }

  it('una sección por tanda, con cuándo y desde qué máquina', () => {
    const titles = [...render(parked()).querySelectorAll('.tabs-group .panel-title')].map((t) => t.textContent);
    expect(titles[0]).toMatch(/^Hoy /);
    expect(titles[1]).toMatch(/^Ayer .* · en Laptop$/);
  });

  it('cada fila es un link a la página, identificado para restaurarla', () => {
    const rows = render(parked()).querySelectorAll<HTMLElement>('.tab');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.dataset.tabId).toBe('tab_g1_0');
    expect(rows[0]!.querySelector<HTMLAnchorElement>('.tab-link')!.href).toBe('https://a.dev/');
    // No se arrastra: no hay nada que reordenar.
    expect(rows[0]!.dataset.dragKind).toBeUndefined();
  });

  it('la búsqueda filtra y avisa si no queda nada', () => {
    expect(render(parked(), 'c.dev').querySelectorAll('.tab')).toHaveLength(1);
    expect(render(parked(), 'zzz').querySelector('.tabs-blank')).toBeTruthy();
  });

  it('el sidebar muestra cuántas hay', () => {
    const host = document.createElement('nav');
    renderTabsNav(host, parked().state, false, noopActions);
    expect(host.querySelector('.tabs-nav-count')!.textContent).toBe('3');
  });

  it('las etiquetas de tiempo: hoy, ayer, fecha', () => {
    expect(groupLabel(NOW - 60_000, NOW)).toMatch(/^Hoy \d\d:\d\d$/);
    expect(groupLabel(NOW - 20 * 3_600_000, NOW)).toMatch(/^Ayer /);
    expect(groupLabel(NOW - 5 * 24 * 3_600_000, NOW)).toMatch(/^4 oct /);
  });

  function openWithTabs(initial: TabSettings): { dlg: HTMLElement; saved: () => TabSettings } {
    let saved = initial;
    openSettings({
      manager: {
        getStatus: () => ({ state: 'idle', lastSync: null, lastError: null, lastResult: null }),
        onChange: () => () => {},
      } as unknown as SyncManager,
      deviceId: 'a1b2c3',
      deviceName: () => null,
      renameDevice: () => {},
      isRetired: () => false,
      retireDevice: () => {},
      usageCount: 0,
      clearUsage: () => {},
      openImport: () => {},
      tabs: { current: () => saved, save: (next) => (saved = next) },
    });
    return { dlg: [...document.querySelectorAll('dialog')].at(-1)!, saved: () => saved };
  }

  it('"Nunca" es apagado y elegir un tiempo lo activa', () => {
    const { dlg, saved } = openWithTabs(DEFAULT_TAB_SETTINGS);
    const when = dlg.querySelector<HTMLSelectElement>('select[name="tabs-when"]')!;
    expect(when.value).toBe('never');

    when.value = '240';
    when.dispatchEvent(new Event('change'));
    expect(saved()).toMatchObject({ auto: true, idleMinutes: 240 });

    when.value = 'never';
    when.dispatchEvent(new Event('change'));
    expect(saved()).toMatchObject({ auto: false, idleMinutes: 240 });
  });

  it('"Otro tiempo" acepta cualquier cantidad y unidad', () => {
    const { dlg, saved } = openWithTabs(DEFAULT_TAB_SETTINGS);
    const when = dlg.querySelector<HTMLSelectElement>('select[name="tabs-when"]')!;
    const custom = dlg.querySelector<HTMLElement>('.settings-custom-idle')!;
    expect(custom.hidden).toBe(true);

    when.value = 'custom';
    when.dispatchEvent(new Event('change'));
    expect(custom.hidden).toBe(false);

    const amount = dlg.querySelector<HTMLInputElement>('input[name="tabs-amount"]')!;
    const unit = dlg.querySelector<HTMLSelectElement>('select[name="tabs-unit"]')!;
    amount.value = '3';
    unit.value = '60';
    unit.dispatchEvent(new Event('change'));
    expect(saved()).toMatchObject({ auto: true, idleMinutes: 180 });

    // Por debajo del piso no se guarda.
    amount.value = '2';
    unit.value = '1';
    unit.dispatchEvent(new Event('change'));
    expect(saved().idleMinutes).toBe(180);
  });

  it('un tiempo que no está en la lista se muestra como "Otro", en su unidad', () => {
    const { dlg } = openWithTabs({ auto: true, idleMinutes: 2880, keep: [] });
    expect(dlg.querySelector<HTMLSelectElement>('select[name="tabs-when"]')!.value).toBe('custom');
    expect(dlg.querySelector<HTMLInputElement>('input[name="tabs-amount"]')!.value).toBe('2');
    expect(dlg.querySelector<HTMLSelectElement>('select[name="tabs-unit"]')!.value).toBe('1440');
  });

  it('normaliza la lista de sitios al guardarla', () => {
    const { dlg, saved } = openWithTabs(DEFAULT_TAB_SETTINGS);
    const keep = dlg.querySelector<HTMLTextAreaElement>('textarea[name="tabs-keep"]')!;
    keep.value = 'https://www.Meet.google.com/abc\n\nmail.google.com';
    keep.dispatchEvent(new Event('change'));
    expect(saved().keep).toEqual(['meet.google.com', 'mail.google.com']);
  });
});

describe('popup "Guardar en Bookie"', () => {
  function setup(lastCatId: string | null = null) {
    const d = new Device('aaaa');
    const dev = d.do((m, s) => m.addBoard(s, 'Dev'));
    const rust = d.tick(1).do((m, s) => m.addCategory(s, dev.eid, 'Rust'));
    const go = d.tick(1).do((m, s) => m.addCategory(s, dev.eid, 'Go'));
    d.tick(1).do((m, s) => m.addCategory(s, dev.eid, 'Recientes', null, 1, 'recent'));
    const casa = d.tick(1).do((m, s) => m.addBoard(s, 'Casa'));
    const recetas = d.tick(1).do((m, s) => m.addCategory(s, casa.eid, 'Recetas'));
    d.tick(1).do((m, s) => m.addBoard(s, 'Vacío'));

    const saved: [string, string][] = [];
    const host = document.createElement('div');
    renderSaveForm(host, {
      page: { url: 'https://doc.rust-lang.org', title: 'The Book' },
      targets: bookmarkTargets(d.state),
      lastCatId,
      onSave: (title, catId) => saved.push([title, catId]),
      onCancel: () => {},
      onOpenBookie: () => {},
    });
    const board = host.querySelector<HTMLSelectElement>('select[name="board"]')!;
    const panel = host.querySelector<HTMLSelectElement>('select[name="panel"]')!;
    return { host, board, panel, saved, ids: { dev: dev.eid, casa: casa.eid, rust: rust.eid, go: go.eid, recetas: recetas.eid } };
  }

  it('ofrece solo tableros con paneles donde guardar, sin los automáticos', () => {
    const { board, panel } = setup();
    expect([...board.options].map((o) => o.textContent)).toEqual(['Dev', 'Casa']);
    expect([...panel.options].map((o) => o.textContent)).toEqual(['Rust', 'Go']);
  });

  it('propone el último panel usado, con su tablero', () => {
    // El reloj simulado hace que los ids sean los mismos en cada setup.
    const { ids } = setup();
    const { board, panel } = setup(ids.recetas);
    expect(board.value).toBe(ids.casa);
    expect(panel.value).toBe(ids.recetas);
  });

  it('sin último panel (o si se borró), propone el primero', () => {
    const { panel, ids } = setup('cat_que_ya_no_existe');
    expect(panel.value).toBe(ids.rust);
  });

  it('cambiar de tablero cambia los paneles', () => {
    const { board, panel, ids } = setup();
    board.value = ids.casa;
    board.dispatchEvent(new Event('change'));
    expect([...panel.options].map((o) => o.textContent)).toEqual(['Recetas']);
  });

  it('guardar manda el título editado y el panel elegido', () => {
    const { host, panel, saved, ids } = setup();
    const title = host.querySelector<HTMLInputElement>('input[name="title"]')!;
    title.value = '  El libro de Rust  ';
    panel.value = ids.go;
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(saved).toEqual([['El libro de Rust', ids.go]]);
  });

  it('sin paneles, explica qué hacer en vez de mostrar selectores vacíos', () => {
    const host = document.createElement('div');
    renderSaveForm(host, {
      page: { url: 'https://x.dev', title: 'X' },
      targets: [],
      lastCatId: null,
      onSave: () => {},
      onCancel: () => {},
      onOpenBookie: () => {},
    });
    expect(host.querySelector('select')).toBeNull();
    expect(host.textContent).toContain('Creá uno en Bookie');
  });
});

describe('menú del ícono', () => {
  function setup(over: Partial<LauncherOptions> = {}) {
    const d = new Device('aaaa');
    const board = d.do((m, s) => m.addBoard(s, 'Dev'));
    const cat = d.tick(1).do((m, s) => m.addCategory(s, board.eid, 'Rust'));
    d.tick(1).do((m, s) => m.addBookmark(s, cat.eid, 'https://doc.rust-lang.org', 'The Rust Book'));
    d.tick(1).do((m, s) => m.addBookmark(s, cat.eid, 'https://go.dev', 'Go'));
    const tab = (id: string, url: string, title: string, at: number) =>
      d.tick(1).do((m) => m.parkTab(id, { url, title, parkedAt: at, group: 'g', from: 'aaaa' }));
    tab('tab_g_0', 'https://rustlings.dev', 'rustlings', 2);
    tab('tab_g_1', 'https://news.ycombinator.com', 'Hacker News', 1);

    const opened: string[] = [];
    const host = document.createElement('div');
    document.body.append(host);
    renderLauncher(host, {
      state: d.state,
      hidden: new Set(),
      canSave: true,
      canSuspend: true,
      onSave: () => opened.push('save'),
      onSuspend: () => opened.push('suspend'),
      onOpenTab: (t) => opened.push(`tab:${t.url}`),
      onOpenBookmark: (b) => opened.push(`bm:${b.url}`),
      onOpenBookie: () => opened.push('bookie'),
      ...over,
    });
    const search = host.querySelector<HTMLInputElement>('input[name="q"]')!;
    const type = (q: string) => {
      search.value = q;
      search.dispatchEvent(new Event('input'));
    };
    const titles = () => [...host.querySelectorAll('.launcher-section-title')].map((t) => t.textContent);
    return { host, search, type, titles, opened };
  }

  it('sin buscar muestra solo las pestañas, la más reciente primero', () => {
    const { host, titles } = setup();
    expect(titles()).toEqual(['Pestañas · 2']);
    expect([...host.querySelectorAll('.launcher-row-title')].map((t) => t.textContent)).toEqual([
      'rustlings',
      'Hacker News',
    ]);
  });

  it('al buscar muestra pestañas y marcadores en secciones, pestañas primero', () => {
    const { host, type, titles } = setup();
    type('rust');
    expect(titles()).toEqual(['Pestañas · 1', 'Marcadores · 1']);
    expect(host.querySelector('.launcher-row--bm .launcher-row-meta')!.textContent).toBe('Dev › Rust');
  });

  it('si no hay pestañas que coincidan, no muestra la sección vacía', () => {
    const { type, titles } = setup();
    type('go.dev');
    expect(titles()).toEqual(['Marcadores · 1']);
  });

  it('avisa cuando no coincide nada', () => {
    const { host, type } = setup();
    type('zzzz');
    expect(host.textContent).toContain('Nada coincide');
  });

  it('Enter abre el primer resultado; click abre el elegido', () => {
    const { host, search, type, opened } = setup();
    type('rust');
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    host.querySelector<HTMLButtonElement>('.launcher-row--bm')!.click();
    expect(opened).toEqual(['tab:https://rustlings.dev', 'bm:https://doc.rust-lang.org']);
  });

  it('oculta las pestañas ya reabiertas cuyo borrado está pendiente', () => {
    const { titles } = setup({ hidden: new Set(['tab_g_0']) });
    expect(titles()).toEqual(['Pestañas · 1']);
  });

  it('en una página interna no ofrece guardar ni suspender', () => {
    const { host } = setup({ canSave: false, canSuspend: false });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.launcher-tools button')];
    expect(buttons.every((b) => b.disabled)).toBe(true);
  });
});
