import { Clock, opId } from './clock';
import { keyAtEnd, keyAtIndex } from './order';
import { bookmarksOf, boards, categoriesInColumn } from './selectors';
import type { DelOp, EntityKind, Fields, SetOp, State } from './types';

/**
 * Fábrica de ops. Es pura: no toca IndexedDB ni la red, solo devuelve la op
 * que hay que appendear al log. Eso la hace trivial de testear y deja la
 * persistencia como un detalle de db.ts.
 */
export class Mutations {
  constructor(
    private readonly dev: string,
    private readonly clock: Clock,
  ) {}

  /** Id de entidad único entre máquinas, con el mismo truco que `opId`. */
  private newEntityId(kind: EntityKind, ts: number): string {
    return `${kind}_${this.dev}${ts.toString(36)}`;
  }

  /** `ts` se pasa explícito al crear entidades, para que el id y la op compartan tick. */
  private set(kind: EntityKind, eid: string, fields: Fields, ts = this.clock.now()): SetOp {
    return { id: opId(this.dev, ts), ts, dev: this.dev, kind, eid, op: 'set', fields };
  }

  private del(kind: EntityKind, eid: string): DelOp {
    const ts = this.clock.now();
    return { id: opId(this.dev, ts), ts, dev: this.dev, kind, eid, op: 'del' };
  }

  // --- Boards ---

  addBoard(state: State, title: string): SetOp {
    const ts = this.clock.now();
    const eid = this.newEntityId('board', ts);
    return this.set('board', eid, { title, order: keyAtEnd(boards(state)) }, ts);
  }

  renameBoard(eid: string, title: string): SetOp {
    return this.set('board', eid, { title });
  }

  moveBoard(state: State, eid: string, index: number): SetOp {
    return this.set('board', eid, { order: keyAtIndex(boards(state), index, eid) });
  }

  deleteBoard(eid: string): DelOp {
    return this.del('board', eid);
  }

  // --- Categorías ---

  addCategory(
    state: State,
    boardId: string,
    title: string,
    color: string | null = null,
    column = 0,
  ): SetOp {
    const ts = this.clock.now();
    const eid = this.newEntityId('cat', ts);
    return this.set('cat', eid, {
      boardId,
      title,
      color,
      column,
      order: keyAtEnd(categoriesInColumn(state, boardId, column)),
    }, ts);
  }

  updateCategory(eid: string, fields: Pick<Fields, 'title' | 'color'>): SetOp {
    return this.set('cat', eid, fields);
  }

  /**
   * Mueve una categoría a una columna (del mismo board o de otro).
   *
   * Reordenar dentro de la columna y saltar de columna son la misma op: cambia
   * `column` y la clave de orden, nada más.
   */
  moveCategory(state: State, eid: string, toBoardId: string, column: number, index: number): SetOp {
    return this.set('cat', eid, {
      boardId: toBoardId,
      column,
      order: keyAtIndex(categoriesInColumn(state, toBoardId, column), index, eid),
    });
  }

  deleteCategory(eid: string): DelOp {
    return this.del('cat', eid);
  }

  // --- Bookmarks ---

  addBookmark(state: State, catId: string, url: string, title: string, note: string | null = null): SetOp {
    const ts = this.clock.now();
    const eid = this.newEntityId('bm', ts);
    return this.set('bm', eid, {
      catId,
      url,
      title,
      note,
      order: keyAtEnd(bookmarksOf(state, catId)),
    }, ts);
  }

  updateBookmark(eid: string, fields: Pick<Fields, 'title' | 'url' | 'note'>): SetOp {
    return this.set('bm', eid, fields);
  }

  /**
   * Mueve un bookmark dentro de su columna o a otra.
   *
   * Reordenar y cambiar de columna son la MISMA operación, y toca un solo
   * registro. Con posiciones enteras esto serían N ops renumerando la columna
   * origen y otras N la destino.
   */
  moveBookmark(state: State, eid: string, toCatId: string, index: number): SetOp {
    return this.set('bm', eid, {
      catId: toCatId,
      order: keyAtIndex(bookmarksOf(state, toCatId), index, eid),
    });
  }

  deleteBookmark(eid: string): DelOp {
    return this.del('bm', eid);
  }

  // --- Máquinas ---

  /**
   * Bautiza o renombra una máquina.
   *
   * El `eid` ES el deviceId, así que la op es idempotente y cualquier máquina
   * puede leer el nombre de las demás. Solo se emite cuando el nombre cambia:
   * escribir una op por sync inflaría el log sin aportar nada.
   */
  nameDevice(deviceId: string, name: string): SetOp {
    return this.set('dev', deviceId, { name });
  }
}
