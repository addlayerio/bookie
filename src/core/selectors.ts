import { byOrder } from './order';
import {
  usageBookmarkId,
  type Board,
  type Bookmark,
  type Category,
  type CategoryKind,
  type ParkedTab,
  type Shortcut,
  type State,
} from './types';

/** Solo entidades vivas (sin lápida). */
function alive<T extends { deletedAt: number | null }>(items: T[]): T[] {
  return items.filter((i) => i.deletedAt === null);
}

export function boards(state: State): Board[] {
  return byOrder(alive(Object.values(state.boards)));
}

export function categoriesOf(state: State, boardId: string): Category[] {
  return byOrder(alive(Object.values(state.cats)).filter((c) => c.boardId === boardId));
}

/**
 * Columna de una categoría, tolerando estados materializados de antes de que
 * el campo existiera. `state` es una vista derivada, pero puede venir de
 * IndexedDB sin haberse replegado todavía.
 */
export function columnOf(cat: Category): number {
  return cat.column ?? 0;
}

export function categoriesInColumn(state: State, boardId: string, column: number): Category[] {
  return categoriesOf(state, boardId).filter((c) => columnOf(c) === column);
}

/**
 * Cuántas columnas dibujar: las que estén en uso más una vacía al final para
 * poder soltar ahí, con un piso de 4.
 *
 * Se calcula en vez de fijarse para que nunca desaparezca un panel que quedó en
 * una columna alta (por ejemplo, creado en un monitor más ancho).
 */
export function columnCount(state: State, boardId: string, minimum = 4): number {
  const used = categoriesOf(state, boardId).reduce((max, c) => Math.max(max, columnOf(c) + 1), 0);
  return Math.max(minimum, used + 1);
}

export function bookmarksOf(state: State, catId: string): Bookmark[] {
  return byOrder(alive(Object.values(state.bms)).filter((b) => b.catId === catId));
}

/**
 * Bookmarks vivos que ya no son alcanzables navegando: su categoría no existe
 * o está borrada, o el board de esa categoría lo está.
 *
 * Es la contracara del tombstone pegajoso (ver fold.ts). Si una máquina borra
 * una categoría —o un board entero, que borra en cascada— mientras otra le
 * agrega bookmarks, esos bookmarks sobreviven pero apuntan a la nada. Hay que
 * mostrarlos en algún lado o serían pérdida silenciosa, que es exactamente lo
 * que todo este diseño intenta evitar.
 *
 * La cadena se chequea entera, no solo la categoría: un bookmark cuya categoría
 * vive pero cuyo board fue borrado es igual de inalcanzable.
 */
export function orphanBookmarks(state: State): Bookmark[] {
  return byOrder(
    alive(Object.values(state.bms)).filter((b) => {
      const cat = state.cats[b.catId];
      if (!cat || cat.deletedAt !== null) return true;
      const board = state.boards[cat.boardId];
      return !board || board.deletedAt !== null;
    }),
  );
}

/** Búsqueda simple en memoria. Con unos miles de bookmarks es instantánea. */
export function searchBookmarks(state: State, query: string): Bookmark[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return byOrder(
    alive(Object.values(state.bms)).filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.url.toLowerCase().includes(q) ||
        (b.note?.toLowerCase().includes(q) ?? false),
    ),
  );
}

export function shortcuts(state: State): Shortcut[] {
  return byOrder(alive(Object.values(state.scs)));
}

/**
 * Dónde se puede guardar un bookmark: cada tablero con sus paneles normales.
 *
 * Los automáticos quedan afuera (su contenido lo decide el uso) y también los
 * tableros que no tienen ningún panel donde guardar.
 */
export function bookmarkTargets(state: State): { board: Board; panels: Category[] }[] {
  return boards(state)
    .map((board) => ({ board, panels: categoriesOf(state, board.id).filter((c) => !isAutoPanel(c)) }))
    .filter((entry) => entry.panels.length > 0);
}

/** Tipo de panel, tolerando categorías creadas antes de que existieran los automáticos. */
export function categoryKind(cat: Category): CategoryKind {
  return cat.kind ?? 'normal';
}

export function isAutoPanel(cat: Category): boolean {
  return categoryKind(cat) !== 'normal';
}

interface UsageTotal {
  bookmark: Bookmark;
  /** Suma de los contadores de todas las máquinas. */
  count: number;
  /** Acceso más reciente entre todas las máquinas. */
  last: number;
}

/**
 * Agrega los registros de uso por bookmark, sumando entre máquinas.
 *
 * La suma es la única forma correcta de combinar contadores que viven en
 * registros separados: cada máquina lleva el suyo y ninguna sabe del resto.
 * Para la recencia, en cambio, corresponde el máximo — "cuándo lo usé por
 * última vez" es el más reciente de todos, no la suma de nada.
 *
 * Se descartan los registros de bookmarks borrados o inalcanzables: si no, un
 * panel automático mostraría cosas que ya no existen en ningún tablero.
 */
function usageTotals(state: State): UsageTotal[] {
  const totals = new Map<string, UsageTotal>();
  const orphans = new Set(orphanBookmarks(state).map((b) => b.id));

  for (const usage of Object.values(state.uses)) {
    if (usage.deletedAt !== null) continue;

    const bookmarkId = usageBookmarkId(usage.id);
    if (!bookmarkId) continue;

    const bookmark = state.bms[bookmarkId];
    if (!bookmark || bookmark.deletedAt !== null || orphans.has(bookmark.id)) continue;

    const entry = totals.get(bookmarkId) ?? { bookmark, count: 0, last: 0 };
    entry.count += usage.n;
    entry.last = Math.max(entry.last, usage.last);
    totals.set(bookmarkId, entry);
  }

  return [...totals.values()];
}

const DEFAULT_PANEL_LIMIT = 10;

/** Bookmarks abiertos más recientemente, del último al más viejo. */
export function recentBookmarks(state: State, limit = DEFAULT_PANEL_LIMIT): Bookmark[] {
  return usageTotals(state)
    .filter((entry) => entry.last > 0)
    .sort((a, b) => b.last - a.last || (a.bookmark.id < b.bookmark.id ? -1 : 1))
    .slice(0, limit)
    .map((entry) => entry.bookmark);
}

/** Bookmarks más abiertos, sumando todas las máquinas. */
export function frequentBookmarks(state: State, limit = DEFAULT_PANEL_LIMIT): Bookmark[] {
  return usageTotals(state)
    .filter((entry) => entry.count > 0)
    // El desempate por id evita que dos bookmarks con el mismo conteo se
    // intercambien de lugar entre renders, que se vería como un parpadeo.
    .sort((a, b) => b.count - a.count || (a.bookmark.id < b.bookmark.id ? -1 : 1))
    .slice(0, limit)
    .map((entry) => entry.bookmark);
}

/** Contenido de un panel: los suyos si es normal, o los automáticos según su tipo. */
export function panelBookmarks(state: State, cat: Category): Bookmark[] {
  const limit = cat.limit ?? DEFAULT_PANEL_LIMIT;
  switch (categoryKind(cat)) {
    case 'recent':
      return recentBookmarks(state, limit);
    case 'frequent':
      return frequentBookmarks(state, limit);
    case 'normal':
      return bookmarksOf(state, cat.id);
  }
}

/** Total de entidades vivas. Para mostrar contadores y para decidir compactación. */
export function counts(state: State): { boards: number; cats: number; bms: number } {
  return {
    boards: alive(Object.values(state.boards)).length,
    cats: alive(Object.values(state.cats)).length,
    bms: alive(Object.values(state.bms)).length,
  };
}

// --- Pestañas estacionadas ---

/** Las pestañas suspendidas en un mismo día. */
export interface TabGroup {
  id: string;
  /** Cuándo se estacionó la tanda más reciente del día. */
  at: number;
  /** Máquina donde estaban abiertas; vacío si el día mezcla varias. */
  from: string;
  tabs: ParkedTab[];
}

/** Pestañas vivas, de la más reciente a la más vieja. */
export function parkedTabs(state: State): ParkedTab[] {
  return alive(Object.values(state.tabs ?? {})).sort(
    (a, b) => b.parkedAt - a.parkedAt || (a.id < b.id ? -1 : 1),
  );
}

/**
 * Pestañas agrupadas por día (hora local), el más reciente primero.
 *
 * Dentro del día van las tandas de la más nueva a la más vieja, y dentro de
 * cada tanda se respeta el orden en que estaban: el id lleva la posición (ver
 * tabs/park.ts), así que ordenar por id lo reconstruye.
 */
export function tabGroups(state: State, query = ''): TabGroup[] {
  const q = query.trim().toLowerCase();
  const batches = new Map<string, { at: number; tabs: ParkedTab[] }>();

  for (const tab of parkedTabs(state)) {
    if (q && !tab.title.toLowerCase().includes(q) && !tab.url.toLowerCase().includes(q)) continue;
    const batch = batches.get(tab.group) ?? { at: tab.parkedAt, tabs: [] };
    batch.at = Math.max(batch.at, tab.parkedAt);
    batch.tabs.push(tab);
    batches.set(tab.group, batch);
  }

  const days = new Map<string, TabGroup>();
  const sorted = [...batches.entries()].sort(([a, x], [b, y]) => y.at - x.at || (a < b ? -1 : 1));
  for (const [, batch] of sorted) {
    batch.tabs.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    const id = dayKey(batch.at);
    const day = days.get(id) ?? { id, at: batch.at, from: batch.tabs[0]!.from, tabs: [] };
    for (const tab of batch.tabs) {
      if (tab.from !== day.from) day.from = '';
      day.tabs.push(tab);
    }
    days.set(id, day);
  }
  return [...days.values()];
}

function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
