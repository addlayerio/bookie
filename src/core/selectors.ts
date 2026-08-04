import { byOrder } from './order';
import type { Board, Bookmark, Category, State } from './types';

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

/** Total de entidades vivas. Para mostrar contadores y para decidir compactación. */
export function counts(state: State): { boards: number; cats: number; bms: number } {
  return {
    boards: alive(Object.values(state.boards)).length,
    cats: alive(Object.values(state.cats)).length,
    bms: alive(Object.values(state.bms)).length,
  };
}
