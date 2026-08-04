import { describe, expect, it } from 'vitest';
import { foldAll } from '../src/core/fold';
import {
  bookmarksOf,
  boards,
  categoriesInColumn,
  categoriesOf,
  columnCount,
  orphanBookmarks,
} from '../src/core/selectors';
import type { Op } from '../src/core/types';
import { comparable, Device } from './device';

/** Id de la única categoría que crea `seed()` en ese board. */
function catOf(d: Device, boardId: string): string {
  return categoriesOf(d.state, boardId)[0]!.id;
}

/** Board + categoría base, replicado en ambas máquinas antes de divergir. */
function seed(): { a: Device; b: Device; boardId: string; catId: string } {
  const a = new Device('aaaa');
  const b = new Device('bbbb');

  const boardOp = a.do((m, s) => m.addBoard(s, 'Dev'));
  const catOp = a.do((m, s) => m.addCategory(s, boardOp.eid, 'Rust'));
  Device.sync(a, b);

  return { a, b, boardId: boardOp.eid, catId: catOp.eid };
}

describe('convergencia', () => {
  it('dos máquinas que editan offline llegan al mismo estado tras sincronizar', () => {
    const { a, b, catId } = seed();

    a.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://doc.rust-lang.org', 'The Book'));
    a.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://crates.io', 'crates.io'));
    b.tick(50).do((m, s) => m.addBookmark(s, catId, 'https://docs.rs', 'docs.rs'));
    b.tick(10).do((m, s) => m.addCategory(s, 'board_x', 'Sin board'));

    Device.sync(a, b);

    expect(comparable(a.state)).toEqual(comparable(b.state));
    expect(bookmarksOf(a.state, catId)).toHaveLength(3);
  });

  it('el mismo conjunto de ops en cualquier orden da el mismo estado', () => {
    const { a, b, catId } = seed();

    a.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'A'));
    b.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://b.dev', 'B'));
    a.tick(5).do((m, s) => m.updateBookmark(s.bms[Object.keys(s.bms)[0]!]!.id, { title: 'A editado' }));
    Device.sync(a, b);

    const ops = a.ops;
    const permutations: Op[][] = [
      ops,
      [...ops].reverse(),
      // Intercalado determinístico: pares primero, impares después.
      [...ops.filter((_, i) => i % 2 === 0), ...ops.filter((_, i) => i % 2 === 1)],
      [...ops].sort((x, y) => (x.id < y.id ? -1 : 1)),
    ];

    const results = permutations.map((p) => comparable(foldAll(p)));
    for (const r of results) expect(r).toEqual(results[0]);
  });

  it('reprocesar el log entero no cambia nada (idempotencia)', () => {
    const { a, b, catId } = seed();
    a.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'A'));
    Device.sync(a, b);

    const before = comparable(b.state);
    b.ingest([...a.ops, ...a.ops, ...b.ops]);
    expect(comparable(b.state)).toEqual(before);
  });
});

describe('LWW por campo', () => {
  it('renombrar en una máquina y mover en la otra: sobreviven los dos cambios', () => {
    const { a, b, boardId, catId } = seed();

    const bm = a.do((m, s) => m.addBookmark(s, catId, 'https://doc.rust-lang.org', 'The Book'));
    const otherCat = a.do((m, s) => m.addCategory(s, boardId, 'Leer después'));
    Device.sync(a, b);

    // A renombra. B, en paralelo, lo mueve de columna.
    a.tick(100).do((m) => m.updateBookmark(bm.eid, { title: 'The Rust Book' }));
    b.tick(200).do((m, s) => m.moveBookmark(s, bm.eid, otherCat.eid, 0));

    Device.sync(a, b);

    // Si las ops llevaran la entidad entera en vez de solo los campos tocados,
    // la más nueva pisaría a la otra y perderíamos uno de los dos cambios.
    expect(a.state.bms[bm.eid]!.title).toBe('The Rust Book');
    expect(a.state.bms[bm.eid]!.catId).toBe(otherCat.eid);
    expect(comparable(a.state)).toEqual(comparable(b.state));
  });

  it('dos ediciones del mismo campo: gana la de ts mayor, en ambas máquinas', () => {
    const { a, b, catId } = seed();
    const bm = a.do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    Device.sync(a, b);

    a.tick(100).do((m) => m.updateBookmark(bm.eid, { title: 'desde A' }));
    b.tick(500).do((m) => m.updateBookmark(bm.eid, { title: 'desde B' }));
    Device.sync(a, b);

    expect(a.state.bms[bm.eid]!.title).toBe('desde B');
    expect(b.state.bms[bm.eid]!.title).toBe('desde B');
  });
});

describe('tombstones', () => {
  it('un borrado no se resucita por una edición posterior de otra máquina', () => {
    const { a, b, catId } = seed();
    const bm = a.do((m, s) => m.addBookmark(s, catId, 'https://viejo.dev', 'Viejo'));
    Device.sync(a, b);

    a.tick(100).do((m) => m.deleteBookmark(bm.eid));
    b.tick(500).do((m) => m.updateBookmark(bm.eid, { title: 'renombrado en B' }));
    Device.sync(a, b);

    expect(a.state.bms[bm.eid]!.deletedAt).not.toBeNull();
    expect(b.state.bms[bm.eid]!.deletedAt).not.toBeNull();
    expect(bookmarksOf(a.state, catId)).toHaveLength(0);
    expect(comparable(a.state)).toEqual(comparable(b.state));
  });

  it('sin lápida el borrado volvería: la op de creación sigue en el log', () => {
    const { a, b, catId } = seed();
    const bm = a.do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    a.tick(10).do((m) => m.deleteBookmark(bm.eid));

    // B recibe creación y borrado juntos, en el orden "equivocado".
    b.ingest([...a.ops].reverse());
    expect(bookmarksOf(b.state, catId)).toHaveLength(0);
  });

  it('borrar una categoría deja huérfanos rescatables, no pérdida silenciosa', () => {
    const { a, b, catId } = seed();

    a.tick(100).do((m) => m.deleteCategory(catId));
    b.tick(200).do((m, s) => m.addBookmark(s, catId, 'https://tarde.dev', 'Agregado tarde'));
    Device.sync(a, b);

    expect(categoriesOf(a.state, a.state.cats[catId]!.boardId)).toHaveLength(0);
    const orphans = orphanBookmarks(a.state);
    expect(orphans).toHaveLength(1);
    expect(orphans[0]!.title).toBe('Agregado tarde');
  });

  it('borrar un board deja huérfanos a los bookmarks agregados en paralelo', () => {
    const { a, b, boardId, catId } = seed();

    // A elimina el board entero (la UI borra en cascada categorías y bookmarks).
    a.tick(100).do((m) => m.deleteCategory(catId));
    a.tick(1).do((m) => m.deleteBoard(boardId));

    // B, sin enterarse, agrega un bookmark a una categoría de ese board.
    b.tick(200).do((m, s) => m.addBookmark(s, catId, 'https://tarde.dev', 'Agregado tarde'));
    Device.sync(a, b);

    expect(boards(a.state)).toHaveLength(0);
    expect(orphanBookmarks(a.state).map((o) => o.title)).toEqual(['Agregado tarde']);
  });

  it('un bookmark cuya categoría vive pero cuyo board murió también es huérfano', () => {
    const { a, boardId, catId } = seed();
    a.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));

    // Solo el board: la categoría queda viva pero inalcanzable.
    a.tick(100).do((m) => m.deleteBoard(boardId));

    expect(a.state.cats[catId]!.deletedAt).toBeNull();
    expect(orphanBookmarks(a.state)).toHaveLength(1);
  });
});

describe('el escenario del fin de semana', () => {
  it('una máquina con estado viejo no borra lo que se hizo mientras estuvo apagada', () => {
    const { a, b, catId } = seed();

    // Viernes: la laptop (B) se cierra sincronizada.
    const viernes = comparable(b.state);
    expect(viernes).toEqual(comparable(a.state));

    // Fin de semana: la desktop (A) agrega 15 bookmarks.
    for (let i = 0; i < 15; i++) {
      a.tick(1000).do((m, s) => m.addBookmark(s, catId, `https://fin-de-semana.dev/${i}`, `Post ${i}`));
    }

    // Lunes: la laptop despierta con el estado del viernes y agrega uno.
    b.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://lunes.dev', 'Lunes'));
    Device.sync(a, b);

    // Con volcado de estado completo, la subida de B habría borrado los 15.
    expect(bookmarksOf(a.state, catId)).toHaveLength(16);
    expect(comparable(a.state)).toEqual(comparable(b.state));
  });
});

describe('columnas de paneles', () => {
  it('mover a otra columna es una sola op y no toca las demás categorías', () => {
    const { a, boardId } = seed();
    const otra = a.tick(10).do((m, s) => m.addCategory(s, boardId, 'Otra', null, 0));

    const antes = a.ops.length;
    a.tick(10).do((m, s) => m.moveCategory(s, otra.eid, boardId, 2, 0));

    expect(a.ops.length - antes).toBe(1);
    expect(categoriesInColumn(a.state, boardId, 2).map((c) => c.id)).toEqual([otra.eid]);
    expect(categoriesInColumn(a.state, boardId, 0).map((c) => c.id)).toEqual([catOf(a, boardId)]);
  });

  it('columnCount deja siempre una columna vacía al final, con piso de 4', () => {
    const { a, boardId } = seed();
    expect(columnCount(a.state, boardId)).toBe(4);

    const lejos = a.tick(10).do((m, s) => m.addCategory(s, boardId, 'Lejos', null, 6));
    expect(columnCount(a.state, boardId)).toBe(8);

    // Nunca puede quedar un panel fuera del rango dibujado.
    expect(a.state.cats[lejos.eid]!.column).toBeLessThan(columnCount(a.state, boardId));
  });

  it('dos máquinas moviendo el mismo panel a columnas distintas convergen', () => {
    const { a, b, boardId } = seed();
    const panel = a.tick(10).do((m, s) => m.addCategory(s, boardId, 'Disputado', null, 0));
    Device.sync(a, b);

    a.tick(100).do((m, s) => m.moveCategory(s, panel.eid, boardId, 1, 0));
    b.tick(500).do((m, s) => m.moveCategory(s, panel.eid, boardId, 3, 0));
    Device.sync(a, b);

    expect(a.state.cats[panel.eid]!.column).toBe(3);
    expect(comparable(a.state)).toEqual(comparable(b.state));
  });

  it('cambiar de columna no pisa el color puesto en otra máquina', () => {
    const { a, b, boardId } = seed();
    const panel = a.tick(10).do((m, s) => m.addCategory(s, boardId, 'Panel', null, 0));
    Device.sync(a, b);

    a.tick(100).do((m) => m.updateCategory(panel.eid, { color: 'purple' }));
    b.tick(500).do((m, s) => m.moveCategory(s, panel.eid, boardId, 2, 0));
    Device.sync(a, b);

    expect(a.state.cats[panel.eid]!.color).toBe('purple');
    expect(a.state.cats[panel.eid]!.column).toBe(2);
  });
});

describe('orden fraccional', () => {
  it('arrastrar un bookmark genera una sola op', () => {
    const { a, catId } = seed();
    for (let i = 0; i < 10; i++) {
      a.tick(10).do((m, s) => m.addBookmark(s, catId, `https://x.dev/${i}`, `Item ${i}`));
    }
    const antes = a.ops.length;
    const target = bookmarksOf(a.state, catId)[9]!;

    a.tick(10).do((m, s) => m.moveBookmark(s, target.id, catId, 0));

    expect(a.ops.length - antes).toBe(1);
    expect(bookmarksOf(a.state, catId)[0]!.id).toBe(target.id);
  });

  it('dos máquinas insertando al final generan la misma clave, y aun así el orden coincide', () => {
    const { a, b, catId } = seed();

    const x = a.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'de A'));
    const y = b.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://b.dev', 'de B'));

    // Misma clave de orden: ambas calcularon "después del último" sobre el mismo estado.
    expect(a.state.bms[x.eid]!.order).toBe(b.state.bms[y.eid]!.order);

    Device.sync(a, b);

    // El desempate por id hace que las dos máquinas los muestren igual.
    expect(bookmarksOf(a.state, catId).map((i) => i.id)).toEqual(
      bookmarksOf(b.state, catId).map((i) => i.id),
    );
  });

  it('mover entre columnas es la misma op que reordenar', () => {
    const { a, boardId, catId } = seed();
    const otra = a.do((m, s) => m.addCategory(s, boardId, 'Otra'));
    const bm = a.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));

    const antes = a.ops.length;
    a.tick(10).do((m, s) => m.moveBookmark(s, bm.eid, otra.eid, 0));

    expect(a.ops.length - antes).toBe(1);
    expect(bookmarksOf(a.state, catId)).toHaveLength(0);
    expect(bookmarksOf(a.state, otra.eid)).toHaveLength(1);
  });
});

describe('reloj', () => {
  it('nunca retrocede aunque el reloj de pared vaya para atrás', () => {
    const d = new Device('cccc', 1_000_000);
    const t1 = d.clock.now();
    d.tick(-5000); // NTP corrige hacia atrás, o resume de suspensión
    const t2 = d.clock.now();
    expect(t2).toBeGreaterThan(t1);
  });

  it('una máquina atrasada no genera ops que se ordenen antes de lo que ya vio', () => {
    const rapida = new Device('rapi', 5_000_000);
    const lenta = new Device('lent', 1_000_000); // 4000 s atrás

    const board = rapida.do((m, s) => m.addBoard(s, 'Board'));
    lenta.ingest(rapida.ops);

    // Sin `observe()`, la op de la lenta tendría ts ~1.000.000 y perdería
    // siempre contra cualquier cosa de la rápida.
    const op = lenta.do((m) => m.renameBoard(board.eid, 'Renombrado en la lenta'));
    expect(op.ts).toBeGreaterThan(board.ts);

    Device.sync(rapida, lenta);
    expect(rapida.state.boards[board.eid]!.title).toBe('Renombrado en la lenta');
  });
});

describe('selectores', () => {
  it('boards y categorías salen ordenados y sin borrados', () => {
    const a = new Device('aaaa');
    const b1 = a.do((m, s) => m.addBoard(s, 'Primero'));
    const b2 = a.tick(10).do((m, s) => m.addBoard(s, 'Segundo'));
    const b3 = a.tick(10).do((m, s) => m.addBoard(s, 'Tercero'));

    a.tick(10).do((m) => m.deleteBoard(b2.eid));
    expect(boards(a.state).map((x) => x.title)).toEqual(['Primero', 'Tercero']);

    a.tick(10).do((m, s) => m.moveBoard(s, b3.eid, 0));
    expect(boards(a.state).map((x) => x.id)).toEqual([b3.eid, b1.eid]);
  });
});
