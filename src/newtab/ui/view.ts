import {
  bookmarksOf,
  boards,
  categoryKind,
  isAutoPanel,
  panelBookmarks,
  shortcuts,
  categoriesInColumn,
  categoriesOf,
  columnCount,
  counts,
  orphanBookmarks,
  parkedTabs,
  searchBookmarks,
  tabGroups,
  type TabGroup,
} from '../../core/selectors';
import type { Bookmark, Category, ParkedTab, State } from '../../core/types';
import { makeEditable } from './inline';
import { openMenu } from './menu';

/**
 * Tipos de panel que ofrece el diálogo de creación.
 *
 * Vive acá y no dentro del controlador para que haya UNA sola lista: si el
 * diálogo ofreciera un tipo que el render no conoce, se crearía un panel que no
 * muestra nada y nadie se enteraría hasta usarlo.
 */
export const PANEL_TYPES = [
  { value: 'normal', label: 'Los bookmarks que yo le agregue' },
  { value: 'recent', label: 'Últimos usados (se llena solo)' },
  { value: 'frequent', label: 'Más usados (se llena solo)' },
] as const;

/** Paleta de acentos de categoría. Los valores viven en styles.css. */
export const CATEGORY_COLORS = ['blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'slate'] as const;

/**
 * Separador del id de un contenedor de columna: `<boardId>#<columna>`.
 *
 * dnd.ts es genérico y solo devuelve `data-drop-id`, así que la columna viaja
 * codificada ahí. Se parsea con `parseColumnDropId`.
 */
const COLUMN_ID_SEP = '#';

export function columnDropId(boardId: string, column: number): string {
  return `${boardId}${COLUMN_ID_SEP}${column}`;
}

export function parseColumnDropId(value: string): { boardId: string; column: number } {
  const at = value.lastIndexOf(COLUMN_ID_SEP);
  return {
    boardId: value.slice(0, at),
    column: Number(value.slice(at + 1)),
  };
}

/** Todo lo que la vista puede disparar. El controlador las implementa. */
export interface Actions {
  selectBoard(id: string): void;
  addBoard(): void;
  renameBoard(id: string, title: string): void;
  deleteBoard(id: string): void;

  addCategory(boardId: string, column: number): void;
  renameCategory(id: string, title: string): void;
  recolorCategory(id: string, color: string | null): void;
  deleteCategory(id: string): void;

  addShortcut(): void;
  editShortcut(id: string): void;
  deleteShortcut(id: string): void;

  addBookmark(catId: string): void;
  editBookmark(id: string): void;
  deleteBookmark(id: string): void;
  rescueOrphans(boardId: string): void;

  selectTabs(): void;
  parkOpenTabs(): void;
  restoreGroup(groupId: string): void;
  dismissGroup(groupId: string): void;
  dismissTab(id: string): void;
  saveTabAsBookmark(id: string): void;
  openTabSettings(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function iconButton(glyph: string, title: string, onClick: (ev: MouseEvent) => void): HTMLButtonElement {
  const btn = el('button', 'icon-btn');
  btn.type = 'button';
  btn.textContent = glyph;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.dataset.noDrag = '';
  btn.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    onClick(ev);
  });
  return btn;
}

/**
 * Favicon desde el caché de Chrome: sin red y sin filtrarle el historial a nadie.
 *
 * `_favicon` no descarga nada: lee la base local de favicons, que se llena con
 * las páginas que el usuario visitó. Y busca por URL EXACTA, así que un marcador
 * a `https://github.com` (sin barra) puede no encontrar el ícono guardado bajo
 * `https://github.com/`. Por eso hay cadena de respaldo, no una sola consulta.
 */
export function faviconUrl(pageUrl: string): string {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return '';
  const url = new URL(chrome.runtime.getURL('/_favicon/'));
  url.searchParams.set('pageUrl', pageUrl);
  url.searchParams.set('size', '32');
  return url.toString();
}

/** Origen del marcador, para reintentar cuando la URL completa no da en el caché. */
export function originOf(pageUrl: string): string | null {
  try {
    return new URL(pageUrl).origin;
  } catch {
    return null;
  }
}

/** Inicial visible del sitio, para el monograma de respaldo. */
export function monogramOf(pageUrl: string, title: string): string {
  const host = originOf(pageUrl)
    ? new URL(pageUrl).hostname.replace(/^www\./, '')
    : '';
  const source = host || title.trim();
  return (source[0] ?? '?').toUpperCase();
}

/**
 * Color estable derivado del host.
 *
 * Tiene que depender solo del host y no de la posición ni del momento: si
 * cambiara entre renders, el tablero titilaría con cada actualización.
 */
export function monogramHue(pageUrl: string, title: string): number {
  const source = originOf(pageUrl) ?? title;
  let hash = 0;
  for (let i = 0; i < source.length; i++) hash = (hash * 31 + source.charCodeAt(i)) | 0;
  return Math.abs(hash) % 360;
}

// --- Barra de accesos directos ---

/**
 * Fila de botones grandes, arriba del tablero.
 *
 * Son entidades del oplog como cualquier otra, así que se sincronizan y se
 * arrastran para reordenar con el mismo mecanismo genérico que todo lo demás.
 */
export function renderShortcuts(host: HTMLElement, state: State, actions: Actions): void {
  host.dataset.dropKind = 'sc';
  host.dataset.dropId = 'root';
  host.dataset.dropAxis = 'x';

  const items = shortcuts(state).map((sc) => {
    const item = el('div', 'shortcut');
    item.dataset.dragKind = 'sc';
    item.dataset.dragId = sc.id;
    item.title = sc.title ? `${sc.title}\n${sc.url}` : sc.url;

    const link = el('a', 'shortcut-link');
    link.href = sc.url;
    link.draggable = false;
    link.append(faviconNode(sc.url, sc.title, 'shortcut-icon'));
    item.append(link);

    const remove = iconButton('×', 'Quitar acceso directo', () => actions.deleteShortcut(sc.id));
    remove.classList.add('shortcut-remove');
    item.append(remove);

    item.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      actions.editShortcut(sc.id);
    });
    return item;
  });

  const add = el('button', 'shortcut shortcut--add', '+');
  add.type = 'button';
  add.title = 'Agregar acceso directo';
  add.dataset.noDrag = '';
  add.addEventListener('click', () => actions.addShortcut());
  items.push(add as unknown as HTMLDivElement);

  host.replaceChildren(...items);
}

// --- Sidebar de tableros ---

export function renderBoardList(
  host: HTMLElement,
  state: State,
  activeId: string | null,
  actions: Actions,
): void {
  host.dataset.dropKind = 'board';
  host.dataset.dropId = 'root';
  host.dataset.dropAxis = 'y';

  const rows = boards(state).map((board) => {
    const row = el('div', `board-item${board.id === activeId ? ' is-active' : ''}`);
    row.dataset.dragKind = 'board';
    row.dataset.dragId = board.id;

    const label = el('span', 'board-item-label', board.title || 'Sin título');
    makeEditable(label, board.title, (value) => actions.renameBoard(board.id, value));
    row.append(label);

    row.append(
      iconButton('⋯', 'Opciones del tablero', (ev) => {
        openMenu(ev.currentTarget as HTMLElement, [
          {
            label: 'Renombrar',
            icon: '✎',
            onSelect: () => label.dispatchEvent(new MouseEvent('dblclick')),
          },
          {
            label: 'Eliminar tablero',
            icon: '🗑',
            danger: true,
            onSelect: () => actions.deleteBoard(board.id),
          },
        ]);
      }),
    );

    row.addEventListener('click', () => actions.selectBoard(board.id));
    return row;
  });

  if (rows.length === 0) {
    const hint = el('p', 'sidebar-empty', 'Sin tableros todavía');
    host.replaceChildren(hint);
    return;
  }
  host.replaceChildren(...rows);
}

// --- Bookmarks ---

/**
 * Ícono del marcador, con respaldo en cascada.
 *
 * El monograma va DEBAJO de la imagen, no en lugar de ella: si el favicon carga,
 * lo tapa; si no, queda algo legible. Sin esto, un marcador a un sitio que el
 * usuario nunca visitó deja un hueco vacío, que es justo el caso más común al
 * agregar uno nuevo.
 */
function faviconNode(url: string, title: string, iconClass = 'bm-icon'): HTMLElement {
  const wrap = el('span', `${iconClass}-wrap`, monogramOf(url, title));
  wrap.style.setProperty('--monogram-hue', String(monogramHue(url, title)));

  const icon = el('img', iconClass);
  icon.alt = '';
  icon.loading = 'lazy';
  icon.draggable = false;
  icon.src = faviconUrl(url);

  // La base de favicons se consulta por URL exacta. Si la completa no da,
  // se reintenta con el origen antes de rendirse al monograma.
  let triedOrigin = false;
  icon.addEventListener('error', () => {
    const origin = originOf(url);
    if (!triedOrigin && origin && origin !== url) {
      triedOrigin = true;
      icon.src = faviconUrl(origin);
      return;
    }
    icon.remove();
  });

  wrap.append(icon);
  return wrap;
}

function bookmarkRow(bm: Bookmark, actions: Actions, draggable = true): HTMLElement {
  const row = el('div', 'bm');
  // Identidad para contabilizar la apertura. Va SIEMPRE, y separada de los
  // atributos de arrastre: en un panel automático la fila no se arrastra, pero
  // el click cuenta igual.
  row.dataset.bmId = bm.id;
  // En un panel automático el orden lo decide el uso, así que arrastrar no
  // tendría efecto: prometer algo que no pasa es peor que no ofrecerlo.
  if (draggable) {
    row.dataset.dragKind = 'bm';
    row.dataset.dragId = bm.id;
  }

  const link = el('a', 'bm-link');
  link.href = bm.url;
  link.title = bm.note ? `${bm.url}\n\n${bm.note}` : bm.url;
  // Ver dnd.ts: el drag nativo de links e imágenes cancela nuestra sesión.
  link.draggable = false;

  link.append(faviconNode(bm.url, bm.title), el('span', 'bm-title', bm.title || bm.url));
  row.append(link);

  const tools = el('span', 'bm-actions');
  tools.dataset.noDrag = '';
  tools.append(
    iconButton('✎', 'Editar', () => actions.editBookmark(bm.id)),
    iconButton('🗑', 'Eliminar', () => actions.deleteBookmark(bm.id)),
  );
  row.append(tools);

  return row;
}

// --- Paneles de categoría ---

function categoryPanel(state: State, cat: Category, actions: Actions): HTMLElement {
  const panel = el('section', 'panel');
  panel.dataset.dragKind = 'cat';
  panel.dataset.dragId = cat.id;
  if (cat.color) panel.dataset.color = cat.color;

  const items = panelBookmarks(state, cat);
  const auto = isAutoPanel(cat);
  panel.dataset.kind = categoryKind(cat);

  const head = el('header', 'panel-head');
  // El panel se arrastra solo desde el header (ver [data-drag-handle] en dnd.ts).
  head.dataset.dragHandle = '';

  const title = el('h2', 'panel-title', cat.title || 'Sin título');
  makeEditable(title, cat.title, (value) => actions.renameCategory(cat.id, value));

  head.append(title, el('span', 'panel-count', String(items.length)));
  if (!auto) {
    head.append(iconButton('+', 'Agregar bookmark', () => actions.addBookmark(cat.id)));
  }
  head.append(
    iconButton('⋯', 'Opciones de la categoría', (ev) => {
      openMenu(ev.currentTarget as HTMLElement, [
        { label: 'Renombrar', icon: '✎', onSelect: () => title.dispatchEvent(new MouseEvent('dblclick')) },
        ...(auto
          ? []
          : [{ label: 'Agregar bookmark', icon: '+', onSelect: () => actions.addBookmark(cat.id) }]),
        ...CATEGORY_COLORS.map((color) => ({
          label: color,
          swatch: color,
          onSelect: () => actions.recolorCategory(cat.id, color),
        })),
        { label: 'Sin color', icon: '∅', onSelect: () => actions.recolorCategory(cat.id, null) },
        { label: 'Eliminar categoría', icon: '🗑', danger: true, onSelect: () => actions.deleteCategory(cat.id) },
      ]);
    }),
  );
  panel.append(head);

  const body = el('div', 'panel-body');
  if (!auto) {
    body.dataset.dropKind = 'bm';
    body.dataset.dropId = cat.id;
    body.dataset.dropAxis = 'y';
  }

  if (items.length === 0) {
    body.append(
      el('p', 'empty', auto ? 'Se llena solo a medida que uses tus bookmarks' : 'Vacía · arrastrá bookmarks acá'),
    );
  } else {
    for (const bm of items) body.append(bookmarkRow(bm, actions, !auto));
  }
  panel.append(body);

  return panel;
}

/** Panel de solo lectura, para búsqueda y huérfanos. */
function plainPanel(title: string, items: Bookmark[], modifier: string, actions: Actions): HTMLElement {
  const panel = el('section', `panel ${modifier}`.trim());
  const head = el('header', 'panel-head');
  head.append(el('h2', 'panel-title', title), el('span', 'panel-count', String(items.length)));
  panel.append(head);

  const body = el('div', 'panel-body');
  if (items.length === 0) {
    body.append(el('p', 'empty', 'Sin resultados'));
  } else {
    for (const bm of items) body.append(bookmarkRow(bm, actions));
  }
  panel.append(body);
  return panel;
}

// --- Tablero activo ---

export function renderBoard(
  host: HTMLElement,
  state: State,
  activeBoardId: string | null,
  query: string,
  actions: Actions,
): void {
  host.classList.toggle('columns--search', Boolean(query.trim()));

  if (query.trim()) {
    const hits = searchBookmarks(state, query);
    host.replaceChildren(plainPanel(`Resultados: "${query.trim()}"`, hits, 'panel--wide', actions));
    return;
  }

  if (activeBoardId === null) {
    host.replaceChildren(blankState(actions));
    return;
  }

  const total = columnCount(state, activeBoardId);
  const columns: HTMLElement[] = [];

  for (let index = 0; index < total; index++) {
    const column = el('div', 'column');
    column.dataset.dropKind = 'cat';
    column.dataset.dropId = columnDropId(activeBoardId, index);
    column.dataset.dropAxis = 'y';

    for (const cat of categoriesInColumn(state, activeBoardId, index)) {
      column.append(categoryPanel(state, cat, actions));
    }

    const add = el('button', 'column-add', '+ Crear panel');
    add.type = 'button';
    add.dataset.noDrag = '';
    add.addEventListener('click', () => actions.addCategory(activeBoardId, index));
    column.append(add);

    columns.push(column);
  }

  // Bookmarks vivos cuya categoría o tablero se borró en otra máquina. Se
  // muestran aparte para que un borrado concurrente no sea pérdida invisible.
  const orphans = orphanBookmarks(state);
  if (orphans.length > 0) {
    const panel = plainPanel('Sin categoría', orphans, 'panel--orphan', actions);
    const rescue = el('button', 'btn btn--ghost', 'Mover a una categoría nueva');
    rescue.type = 'button';
    rescue.addEventListener('click', () => actions.rescueOrphans(activeBoardId));
    panel.append(rescue);
    columns[0]?.prepend(panel);
  }

  host.replaceChildren(...columns);
}

export function renderStats(host: HTMLElement, state: State, activeBoardId: string | null): void {
  if (activeBoardId === null) {
    host.textContent = '';
    return;
  }
  const cats = categoriesOf(state, activeBoardId);
  const bms = cats.reduce((n, c) => n + bookmarksOf(state, c.id).length, 0);
  const all = counts(state);
  host.textContent = `${cats.length} categorías · ${bms} bookmarks · ${all.bms} en total`;
}

function blankState(actions: Actions): HTMLElement {
  const box = el('div', 'blank');
  box.append(el('p', '', 'Todavía no hay ningún tablero.'));
  const btn = el('button', 'btn btn--primary', 'Crear el primero');
  btn.type = 'button';
  btn.addEventListener('click', () => actions.addBoard());
  box.append(btn);
  return box;
}

// --- Pestañas estacionadas ---

/**
 * Entrada fija del sidebar, arriba de los tableros.
 *
 * No es un tablero del modelo: no se renombra, no se borra ni se arrastra. Por
 * eso se dibuja aparte y no dentro de la lista de tableros.
 */
export function renderTabsNav(host: HTMLElement, state: State, active: boolean, actions: Actions): void {
  const row = el('div', `board-item tabs-nav${active ? ' is-active' : ''}`);
  row.append(el('span', 'board-item-label', 'Pestañas'));
  const count = parkedTabs(state).length;
  if (count > 0) row.append(el('span', 'tabs-nav-count', String(count)));
  row.addEventListener('click', () => actions.selectTabs());
  host.replaceChildren(row);
}

export interface TabsViewContext {
  deviceId: string;
  deviceName(id: string): string | null;
  /** null mientras no se sabe (la configuración se lee async). */
  autoEnabled: boolean | null;
  query: string;
  now?: number;
}

export function renderTabs(host: HTMLElement, state: State, ctx: TabsViewContext, actions: Actions): void {
  host.classList.add('columns--search');

  const head = el('div', 'tabs-head');
  const intro = el('div', 'tabs-intro');
  intro.append(el('h2', 'tabs-title', 'Pestañas estacionadas'));
  intro.append(
    el(
      'p',
      'tabs-sub',
      ctx.autoEnabled === false
        ? 'Se cerraron en el navegador y quedaron acá. Hacé click para volver a abrirlas.'
        : 'Las que no usás se cierran solas y quedan acá. Hacé click para volver a abrirlas.',
    ),
  );
  head.append(intro);

  const tools = el('div', 'tabs-tools');
  const park = el('button', 'btn btn--primary', 'Estacionar las abiertas');
  park.type = 'button';
  park.title = 'Cierra todas las pestañas abiertas menos esta, las fijadas y las que suenan';
  park.addEventListener('click', () => actions.parkOpenTabs());
  const config = el('button', 'btn', ctx.autoEnabled === false ? 'Activar automático…' : 'Configurar…');
  config.type = 'button';
  config.addEventListener('click', () => actions.openTabSettings());
  tools.append(config, park);
  head.append(tools);

  const groups = tabGroups(state, ctx.query);
  const body: HTMLElement[] = [head];

  if (groups.length === 0) {
    body.push(
      el(
        'p',
        'blank tabs-blank',
        ctx.query.trim() ? 'Ninguna pestaña estacionada coincide.' : 'No hay pestañas estacionadas.',
      ),
    );
  }
  for (const group of groups) body.push(tabGroupPanel(group, ctx, actions));

  host.replaceChildren(...body);
}

function tabGroupPanel(group: TabGroup, ctx: TabsViewContext, actions: Actions): HTMLElement {
  const panel = el('section', 'panel panel--wide tabs-group');
  const head = el('header', 'panel-head tabs-group-head');

  const where = group.from && group.from !== ctx.deviceId
    ? ` · en ${ctx.deviceName(group.from) ?? 'otra computadora'}`
    : '';
  head.append(
    el('h3', 'panel-title', `${groupLabel(group.at, ctx.now ?? Date.now())}${where}`),
    el('span', 'panel-count', `${group.tabs.length} pestaña${group.tabs.length === 1 ? '' : 's'}`),
  );

  const restore = el('button', 'btn btn--tiny', 'Restaurar todas');
  restore.type = 'button';
  restore.addEventListener('click', () => actions.restoreGroup(group.id));
  const dismiss = el('button', 'btn btn--tiny', 'Descartar');
  dismiss.type = 'button';
  dismiss.addEventListener('click', () => actions.dismissGroup(group.id));
  head.append(restore, dismiss);
  panel.append(head);

  const body = el('div', 'panel-body');
  for (const tab of group.tabs) body.append(tabRow(tab, actions));
  panel.append(body);
  return panel;
}

function tabRow(tab: ParkedTab, actions: Actions): HTMLElement {
  const row = el('div', 'bm tab');
  row.dataset.tabId = tab.id;

  const link = el('a', 'bm-link tab-link');
  link.href = tab.url;
  link.title = tab.url;
  link.draggable = false;
  link.append(
    faviconNode(tab.url, tab.title),
    el('span', 'bm-title', tab.title || tab.url),
    el('span', 'tab-host', hostLabel(tab.url)),
  );
  row.append(link);

  const tools = el('span', 'bm-actions');
  tools.append(
    iconButton('★', 'Guardar como marcador', () => actions.saveTabAsBookmark(tab.id)),
    iconButton('×', 'Descartar', () => actions.dismissTab(tab.id)),
  );
  row.append(tools);
  return row;
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** "Hoy 14:30", "Ayer 09:10", "12 oct 18:00". */
export function groupLabel(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const dayMs = 24 * 60 * 60 * 1000;
  if (at >= startOfToday.getTime()) return `Hoy ${time}`;
  if (at >= startOfToday.getTime() - dayMs) return `Ayer ${time}`;
  const day = date.toLocaleDateString('es', { day: 'numeric', month: 'short' }).replace('.', '');
  return `${day} ${time}`;
}
