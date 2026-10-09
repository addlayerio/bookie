import { describe, expect, it } from 'vitest';
import { foldAll } from '../src/core/fold';
import { bookmarksOf } from '../src/core/selectors';
import type { Op, State } from '../src/core/types';
import { opsFileName, syncOnce } from '../src/sync/engine';
import { parseOps, serializeOps } from '../src/sync/jsonl';
import { Device } from './device';
import { FakeDrive, FakeStore } from './fake-drive';

/**
 * Lo que el usuario puede ver: solo entidades vivas.
 *
 * La compactación vacía los campos de las entidades muertas —ningún selector
 * los lee, solo `deletedAt`— así que comparar el estado crudo daría diferencias
 * que no existen para nadie. Esto es lo que tiene que coincidir.
 */
function visible(s: State): unknown {
  const live = (rec: Record<string, { deletedAt: number | null }>): [string, unknown][] =>
    Object.entries(rec)
      .filter(([, e]) => e.deletedAt === null)
      .sort(([x], [y]) => (x < y ? -1 : 1));
  return { boards: live(s.boards), cats: live(s.cats), bms: live(s.bms), scs: live(s.scs), uses: live(s.uses) };
}

/** Varias máquinas contra el mismo Drive, con un board y una categoría compartidos. */
function fleet(...ids: string[]) {
  const drive = new FakeDrive();
  const stores = ids.map((id) => new FakeStore(new Device(id)));
  const [first] = stores;
  const board = first!.device.do((m, s) => m.addBoard(s, 'Dev'));
  const cat = first!.device.tick(10).do((m, s) => m.addCategory(s, board.eid, 'Rust'));
  const sync = (s: FakeStore) => syncOnce(s, drive);
  const syncAll = async (rounds = 2): Promise<void> => {
    for (let r = 0; r < rounds; r++) for (const s of stores) await sync(s);
  };
  const fileOf = (id: string) => parseOps(drive.contentOf(opsFileName(id)) ?? '');
  return { drive, stores, catId: cat.eid, sync, syncAll, fileOf };
}

/** PRNG determinístico: un test aleatorio que falla tiene que fallar siempre igual. */
function rng(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x * 1_103_515_245 + 12_345) % 2 ** 31;
    return x / 2 ** 31;
  };
}

describe('limpieza local', () => {
  it('quita las escrituras propias pisadas', async () => {
    const { stores, catId, sync, fileOf } = fleet('aaaa');
    const [a] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'v0'));
    for (let i = 1; i <= 5; i++) a!.device.tick(10).do((m) => m.updateBookmark(bm.eid, { title: `v${i}` }));

    await sync(a!);

    const titles = fileOf('aaaa').ops.filter((op) => op.op === 'set' && 'title' in op.fields && op.eid === bm.eid);
    expect(titles).toHaveLength(1);
    expect(a!.device.state.bms[bm.eid]!.title).toBe('v5');
    // La creación conserva el resto de sus campos aunque pierda el título.
    expect(a!.device.state.bms[bm.eid]!.url).toBe('https://x.dev');
  });

  it('no fusiona ops: un campo viejo propio no le gana a uno más nuevo ajeno', async () => {
    const { stores, catId, syncAll } = fleet('aaaa', 'bbbb');
    const [a, b] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'creado'));
    await syncAll();

    // t1: A renombra. t2: B renombra. t3: A solo mueve.
    a!.device.tick(100).do((m) => m.updateBookmark(bm.eid, { title: 'de A' }));
    b!.device.tick(200).do((m) => m.updateBookmark(bm.eid, { title: 'de B' }));
    a!.device.tick(300).do((m, s) => m.moveBookmark(s, bm.eid, catId, 0));
    await syncAll(3);

    expect(a!.device.state.bms[bm.eid]!.title).toBe('de B');
    expect(b!.device.state.bms[bm.eid]!.title).toBe('de B');
  });

  it('quita los set propios sobre entidades borradas por otra máquina', async () => {
    const { stores, catId, syncAll, fileOf } = fleet('aaaa', 'bbbb');
    const [a, b] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await syncAll();

    b!.device.tick(100).do((m) => m.deleteBookmark(bm.eid));
    await syncAll();

    expect(fileOf('aaaa').ops.some((op) => op.eid === bm.eid)).toBe(false);
  });
});

describe('purga de lápidas', () => {
  it('espera el acuse de todas y recién ahí purga', async () => {
    const { stores, catId, sync, fileOf } = fleet('aaaa', 'bbbb');
    const [a, b] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await sync(a!);
    await sync(b!);

    a!.device.tick(100).do((m) => m.deleteBookmark(bm.eid));
    await sync(a!);
    // B todavía no vio el borrado: la lápida tiene que seguir.
    expect(fileOf('aaaa').ops.some((op) => op.op === 'del' && op.eid === bm.eid)).toBe(true);

    await sync(b!); // ve el borrado y acusa
    await sync(a!); // ve el acuse y purga
    expect(fileOf('aaaa').ops.some((op) => op.eid === bm.eid)).toBe(false);

    await sync(b!);
    // Sin ninguna op que la mencione, la entidad desaparece del todo.
    expect(b!.device.state.bms[bm.eid]).toBeUndefined();
    expect(visible(a!.device.state)).toEqual(visible(b!.device.state));
  });

  it('nada resucita: una máquina offline con ediciones viejas', async () => {
    const { stores, catId, sync, syncAll } = fleet('aaaa', 'bbbb', 'cccc');
    const [a, b, c] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await syncAll();

    // C edita sin conexión mientras A borra.
    c!.device.tick(50).do((m) => m.updateBookmark(bm.eid, { title: 'editado offline' }));
    a!.device.tick(100).do((m) => m.deleteBookmark(bm.eid));
    for (let i = 0; i < 3; i++) {
      await sync(a!);
      await sync(b!);
    }
    // C tiene archivo y no acusó: la lápida no se puede purgar.
    expect(bookmarksOf(b!.device.state, catId)).toHaveLength(0);

    await sync(c!);
    await syncAll(3);

    for (const s of stores) {
      expect(bookmarksOf(s.device.state, catId)).toHaveLength(0);
      expect(s.device.state.bms[bm.eid]?.deletedAt ?? 'purgada').not.toBeNull();
    }
  });

  it('dos máquinas que borraron lo mismo purgan cada una la suya', async () => {
    const { stores, catId, syncAll, fileOf } = fleet('aaaa', 'bbbb');
    const [a, b] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await syncAll();

    a!.device.tick(100).do((m) => m.deleteBookmark(bm.eid));
    b!.device.tick(100).do((m) => m.deleteBookmark(bm.eid));
    await syncAll(4);

    expect(fileOf('aaaa').ops.some((op) => op.eid === bm.eid)).toBe(false);
    expect(fileOf('bbbb').ops.some((op) => op.eid === bm.eid)).toBe(false);
  });

  it('una máquina sin encabezado (versión vieja) bloquea la purga', async () => {
    const { drive, stores, catId, sync, fileOf } = fleet('aaaa');
    const [a] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await sync(a!);

    // Una versión anterior: archivo sin encabezado, con alguna op propia.
    const viejo = new Device('vvvv');
    viejo.do((m) => m.nameDevice('vvvv', 'Vieja'));
    drive.seedLegacyFile(opsFileName('vvvv'), serializeOps(viejo.ops));

    a!.device.tick(100).do((m) => m.deleteBookmark(bm.eid));
    for (let i = 0; i < 3; i++) await sync(a!);

    expect(fileOf('aaaa').ops.some((op) => op.op === 'del' && op.eid === bm.eid)).toBe(true);
  });
});

describe('baja de máquinas', () => {
  it('una máquina dada de baja deja de bloquear la purga', async () => {
    const { stores, catId, sync, syncAll, fileOf } = fleet('aaaa', 'bbbb', 'cccc');
    const [a, b, c] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await syncAll();

    a!.device.tick(100).do((m) => m.deleteBookmark(bm.eid));
    for (let i = 0; i < 3; i++) {
      await sync(a!);
      await sync(b!);
    }
    expect(fileOf('aaaa').ops.some((op) => op.op === 'del' && op.eid === bm.eid)).toBe(true);

    const cutoff = Math.max(...a!.device.ops.filter((op) => op.dev === 'cccc').map((op) => op.ts));
    a!.device.tick(10).do((m) => m.retireDevice('cccc', cutoff));
    for (let i = 0; i < 3; i++) {
      await sync(a!);
      await sync(b!);
    }

    expect(fileOf('aaaa').ops.some((op) => op.eid === bm.eid)).toBe(false);
    void c;
  });

  it('se ignoran en todas partes las ops posteriores al corte', async () => {
    const { stores, catId, sync, syncAll } = fleet('aaaa', 'bbbb', 'cccc');
    const [a, b, c] = stores;
    await syncAll();
    const cutoff = Math.max(...a!.device.ops.filter((op) => op.dev === 'cccc').map((op) => op.ts), 0);

    // C sube algo nuevo, pero A la da de baja con lo que conocía antes.
    c!.device.tick(1000).do((m, s) => m.addBookmark(s, catId, 'https://tarde.dev', 'Tarde'));
    await sync(c!);
    a!.device.tick(2000).do((m) => m.retireDevice('cccc', cutoff));
    await sync(a!);
    await sync(b!);
    await sync(a!);

    expect(bookmarksOf(a!.device.state, catId).map((x) => x.title)).not.toContain('Tarde');
    expect(bookmarksOf(b!.device.state, catId).map((x) => x.title)).not.toContain('Tarde');
  });

  it('la máquina dada de baja se entera y no sube nada', async () => {
    const { drive, stores, sync, syncAll } = fleet('aaaa', 'cccc');
    const [a, c] = stores;
    await syncAll();
    const cutoff = Math.max(...a!.device.ops.filter((op) => op.dev === 'cccc').map((op) => op.ts), 0);
    a!.device.tick(100).do((m) => m.retireDevice('cccc', cutoff));
    await sync(a!);

    const before = drive.contentOf(opsFileName('cccc'));
    c!.device.tick(10).do((m) => m.nameDevice('cccc', 'Sigo acá'));
    const result = await sync(c!);

    expect(result.retired).toBe(true);
    expect(drive.contentOf(opsFileName('cccc'))).toBe(before);
  });

  it('el archivo congelado de una máquina dada de baja protege sus entidades', async () => {
    const { stores, catId, sync, syncAll, fileOf } = fleet('aaaa', 'bbbb', 'cccc');
    const [a, b, c] = stores;
    const bm = a!.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await syncAll();
    // C tocó la entidad antes de quedar inactiva.
    c!.device.tick(10).do((m) => m.updateBookmark(bm.eid, { title: 'C estuvo acá' }));
    await sync(c!);
    await syncAll();

    const cutoff = Math.max(...a!.device.ops.filter((op) => op.dev === 'cccc').map((op) => op.ts));
    a!.device.tick(10).do((m) => m.retireDevice('cccc', cutoff));
    a!.device.tick(10).do((m) => m.deleteBookmark(bm.eid));
    for (let i = 0; i < 4; i++) {
      await sync(a!);
      await sync(b!);
    }

    // Una máquina nueva leería ese `set` desde cero: sin la lápida, resucitaría.
    expect(fileOf('aaaa').ops.some((op) => op.op === 'del' && op.eid === bm.eid)).toBe(true);
    const nueva = new FakeStore(new Device('nnnn'));
    await sync(nueva);
    expect(bookmarksOf(nueva.device.state, catId)).toHaveLength(0);
  });
});

describe('equivalencia y tamaño', () => {
  it('compactar no cambia lo visible, con historiales aleatorios de 3 máquinas', async () => {
    for (const seed of [1, 7, 42, 1234]) {
      const rand = rng(seed);
      const { stores, catId, sync, syncAll } = fleet('aaaa', 'bbbb', 'cccc');
      const everything: Op[] = [...stores[0]!.device.ops];

      for (let step = 0; step < 300; step++) {
        const s = stores[Math.floor(rand() * stores.length)]!;
        const live = bookmarksOf(s.device.state, catId);
        const roll = rand();
        s.device.tick(1 + Math.floor(rand() * 50));
        let op: Op;
        if (live.length === 0 || roll < 0.35) {
          op = s.device.do((m, st) => m.addBookmark(st, catId, `https://x.dev/${step}`, `bm ${step}`));
        } else {
          const target = live[Math.floor(rand() * live.length)]!;
          if (roll < 0.6) op = s.device.do((m) => m.updateBookmark(target.id, { title: `t${step}` }));
          else if (roll < 0.8) op = s.device.do((m, st) => m.moveBookmark(st, target.id, catId, 0));
          else op = s.device.do((m) => m.deleteBookmark(target.id));
        }
        everything.push(op);
        if (rand() < 0.3) await sync(stores[Math.floor(rand() * stores.length)]!);
      }
      await syncAll(4);

      const expected = visible(foldAll(everything));
      for (const s of stores) expect(visible(s.device.state)).toEqual(expected);
    }
  });

  it('el archivo queda acotado aunque se creen y borren miles de cosas', async () => {
    const { drive, stores, catId, sync } = fleet('aaaa', 'bbbb', 'cccc');
    for (let i = 0; i < 3000; i++) {
      const s = stores[i % stores.length]!;
      const bm = s.device.tick(10).do((m, st) => m.addBookmark(st, catId, `https://x.dev/${i}`, `Pestaña ${i}`));
      s.device.tick(10).do((m) => m.deleteBookmark(bm.eid));
      await sync(s);
    }
    for (let r = 0; r < 3; r++) for (const s of stores) await sync(s);

    for (const s of stores) {
      const size = drive.contentOf(opsFileName(s.deviceId))!.length;
      expect(size).toBeLessThan(5_000);
    }
  });
});

describe('formato', () => {
  it('el encabezado se lee aparte y no cuenta como línea descartada', () => {
    const d = new Device('aaaa');
    d.do((m, s) => m.addBoard(s, 'Dev'));
    const parsed = parseOps(serializeOps(d.ops, { hdr: 1, seen: { bbbb: 123 } }));

    expect(parsed.header).toEqual({ hdr: 1, seen: { bbbb: 123 } });
    expect(parsed.skipped).toBe(0);
    expect(parsed.ops).toEqual(d.ops);
  });

  it('un archivo sin encabezado se lee igual', () => {
    const d = new Device('aaaa');
    d.do((m, s) => m.addBoard(s, 'Dev'));
    const parsed = parseOps(serializeOps(d.ops));

    expect(parsed.header).toBeNull();
    expect(parsed.ops).toEqual(d.ops);
  });
});
