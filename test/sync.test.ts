import { describe, expect, it } from 'vitest';
import { bookmarksOf, boards, categoriesOf } from '../src/core/selectors';
import { FOLDER_NAME, opsFileName, syncOnce } from '../src/sync/engine';
import { parseOps, serializeOps } from '../src/sync/jsonl';
import { ENTITY_KINDS } from '../src/core/types';
import { comparable, Device } from './device';
import { FakeDrive, FakeStore } from './fake-drive';

/** Dos máquinas contra la misma carpeta de Drive, con un board ya compartido. */
function pair(): {
  drive: FakeDrive;
  a: FakeStore;
  b: FakeStore;
  boardId: string;
  catId: string;
  sync: (s: FakeStore) => Promise<void>;
} {
  const drive = new FakeDrive();
  const a = new FakeStore(new Device('aaaa'));
  const b = new FakeStore(new Device('bbbb'));
  const sync = async (s: FakeStore): Promise<void> => {
    await syncOnce(s, drive);
  };

  const board = a.device.do((m, s) => m.addBoard(s, 'Dev'));
  const cat = a.device.tick(10).do((m, s) => m.addCategory(s, board.eid, 'Rust'));

  return { drive, a, b, boardId: board.eid, catId: cat.eid, sync };
}

describe('sync contra Drive', () => {
  it('una máquina nueva recibe todo el historial', async () => {
    const { a, b, catId, sync } = pair();
    a.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://doc.rust-lang.org', 'The Book'));

    await sync(a);
    await sync(b);

    expect(bookmarksOf(b.device.state, catId).map((x) => x.title)).toEqual(['The Book']);
    expect(comparable(a.device.state)).toEqual(comparable(b.device.state));
  });

  it('cada máquina escribe solo su propio archivo', async () => {
    const { drive, a, b, catId, sync } = pair();
    await sync(a);
    await sync(b);

    b.device.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://docs.rs', 'docs.rs'));
    await sync(b);

    expect(drive.names()).toEqual([opsFileName('aaaa'), opsFileName('bbbb')]);
    expect(drive.folderNames()).toEqual([FOLDER_NAME]);

    // El archivo de A no contiene ni una op de B, y viceversa. Es el invariante
    // que hace imposible el conflicto de escritura.
    const fromA = parseOps(drive.contentOf(opsFileName('aaaa'))!).ops;
    const fromB = parseOps(drive.contentOf(opsFileName('bbbb'))!).ops;
    expect(fromA.every((op) => op.dev === 'aaaa')).toBe(true);
    expect(fromB.every((op) => op.dev === 'bbbb')).toBe(true);
  });

  it('ediciones concurrentes en ambas máquinas convergen', async () => {
    const { a, b, catId, sync } = pair();
    await sync(a);
    await sync(b);

    a.device.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'de A'));
    b.device.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://b.dev', 'de B'));

    // Dos rondas: la primera sube, la segunda baja lo del otro.
    await sync(a);
    await sync(b);
    await sync(a);

    expect(bookmarksOf(a.device.state, catId)).toHaveLength(2);
    expect(comparable(a.device.state)).toEqual(comparable(b.device.state));
  });

  it('el escenario del fin de semana, ahora sobre Drive de verdad', async () => {
    const { a, b, catId, sync } = pair();
    await sync(a);
    await sync(b);

    // Fin de semana: la desktop agrega 15 bookmarks y sube.
    for (let i = 0; i < 15; i++) {
      a.device.tick(1000).do((m, s) => m.addBookmark(s, catId, `https://f.dev/${i}`, `Post ${i}`));
    }
    await sync(a);

    // Lunes: la laptop despierta con el estado del viernes, agrega uno y sube.
    b.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://lunes.dev', 'Lunes'));
    await sync(b);
    await sync(a);

    expect(bookmarksOf(a.device.state, catId)).toHaveLength(16);
    expect(comparable(a.device.state)).toEqual(comparable(b.device.state));
  });

  it('sincronizar de más no hace nada (idempotencia)', async () => {
    const { drive, a, b, catId, sync } = pair();
    a.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await sync(a);
    await sync(b);

    const before = comparable(b.device.state);
    drive.resetCounters();
    await sync(b);
    await sync(b);

    expect(comparable(b.device.state)).toEqual(before);
    // Nada cambió, así que no se baja ni se sube nada.
    expect(drive.downloads).toBe(0);
    expect(drive.uploads).toBe(0);
  });

  it('no vuelve a bajar el archivo propio después de subirlo', async () => {
    const { drive, a, catId, sync } = pair();
    await sync(a);

    drive.resetCounters();
    a.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await sync(a);
    const afterPush = drive.downloads;
    await sync(a);

    // La subida deja el cursor propio al día; si no, cada pasada rebajaría
    // nuestro propio log entero.
    expect(afterPush).toBe(0);
    expect(drive.downloads).toBe(0);
  });

  it('solo se baja el archivo que cambió', async () => {
    const { drive, a, b, catId, sync } = pair();
    await sync(a);
    await sync(b);
    await sync(a);

    drive.resetCounters();
    b.device.tick(100).do((m, s) => m.addBookmark(s, catId, 'https://b.dev', 'de B'));
    await sync(b);
    await sync(a);

    // A baja el archivo de B y ninguno más.
    expect(drive.downloads).toBe(1);
  });

  it('una máquina que perdió su base local la recupera en vez de pisarla', async () => {
    const { a, catId, sync } = pair();
    for (let i = 0; i < 5; i++) {
      a.device.tick(10).do((m, s) => m.addBookmark(s, catId, `https://x.dev/${i}`, `Item ${i}`));
    }
    await sync(a);

    // Se limpia IndexedDB conservando el deviceId: sin bajar el archivo propio
    // antes de subir, el push lo sobreescribiría con un log vacío.
    a.wipeLocalOps();
    a.device.state = new Device('tmp').state;
    await a.setMeta('sync:cursors', {});
    await a.setMeta('sync:pushedHash', undefined);

    await sync(a);

    expect(bookmarksOf(a.device.state, catId)).toHaveLength(5);
  });

  it('una línea cortada se descarta sin arrastrar al resto del archivo', async () => {
    const { drive, a, b, catId, sync } = pair();
    for (let i = 0; i < 4; i++) {
      a.device.tick(10).do((m, s) => m.addBookmark(s, catId, `https://x.dev/${i}`, `Item ${i}`));
    }
    await sync(a);

    // Se corta el archivo a la mitad de una línea, como una escritura truncada.
    const full = drive.contentOf(opsFileName('aaaa'))!;
    drive.truncate(opsFileName('aaaa'), Math.floor(full.length * 0.8));

    await sync(b);

    // Sobrevive todo lo anterior al corte; solo se pierde la línea partida.
    expect(bookmarksOf(b.device.state, catId).length).toBeGreaterThan(0);
    expect(bookmarksOf(b.device.state, catId).length).toBeLessThan(4);
  });

  it('acepta todas las entidades del modelo, no un subconjunto congelado', async () => {
    // Regresión: al sumar la entidad `dev` el validador seguía con la lista
    // vieja, así que los nombres de máquina se descartaban como líneas rotas y
    // desaparecían al sincronizar. Compilaba perfecto.
    const drive = new FakeDrive();
    const origen = new Device('cccc');
    const board = origen.do((m, s) => m.addBoard(s, 'B'));
    const cat = origen.tick(10).do((m, s) => m.addCategory(s, board.eid, 'C'));
    const bm = origen.tick(10).do((m, s) => m.addBookmark(s, cat.eid, 'https://x.dev', 'X'));
    origen.tick(10).do((m) => m.nameDevice('cccc', 'Máquina'));
    origen.tick(10).do((m, s) => m.addShortcut(s, 'https://acceso.dev', 'Acceso'));
    origen.tick(10).do((m) => m.recordUsage(bm.eid, 'cccc', 3, 1_700_000_000_000));
    origen.tick(10).do((m) =>
      m.parkTab('tab_x_0', { url: 'https://t.dev', title: 'T', parkedAt: 1, group: 'x', from: 'cccc' }),
    );

    drive.seedLegacyFile('bookie-ops-cccc.jsonl', serializeOps(origen.ops));
    const destino = new FakeStore(new Device('dddd'));
    await syncOnce(destino, drive);

    expect(destino.device.ops).toHaveLength(origen.ops.length);
    // Cada tipo del modelo tiene que sobrevivir el viaje por Drive. Si mañana
    // se agrega uno y el validador no se entera, este test lo caza.
    const recibidos = new Set(destino.device.ops.map((o) => o.kind));
    expect([...recibidos].sort()).toEqual([...ENTITY_KINDS].sort());
  });

  it('descarta ops remotas que no tienen la forma esperada', async () => {
    const { drive, b, sync } = pair();
    await drive.create(opsFileName('cccc'), [
      '{"no":"es una op"}',
      'esto no es json',
      '{"id":"x","ts":"no es número","dev":"cccc","kind":"bm","eid":"e","op":"set","fields":{}}',
    ].join('\n'));

    await sync(b);

    // No confiamos en el archivo remoto: lo escribió otra máquina, quizá con
    // otra versión del código. Una op malformada rompería el fold en silencio.
    expect(b.device.ops).toHaveLength(0);
  });
});

describe('organización en Drive', () => {
  it('los archivos van dentro de la carpeta Bookie', async () => {
    const { drive, a, b, catId, sync } = pair();
    a.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await sync(a);
    await sync(b);
    b.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://y.dev', 'Y'));
    await sync(b);

    expect(drive.parentNameOf(opsFileName('aaaa'))).toBe(FOLDER_NAME);
    expect(drive.parentNameOf(opsFileName('bbbb'))).toBe(FOLDER_NAME);
    // Una sola carpeta: la segunda máquina reutiliza la que encontró.
    expect(drive.folderNames()).toEqual([FOLDER_NAME]);
  });

  it('si dos máquinas crean la carpeta a la vez, igual se ven los archivos', async () => {
    const drive = new FakeDrive();
    const a = new FakeStore(new Device('aaaa'));
    const b = new FakeStore(new Device('bbbb'));

    // Sin haberse visto nunca, cada una crea su propia carpeta y escribe ahí.
    a.device.do((m, s) => m.addBoard(s, 'Desde A'));
    b.device.do((m, s) => m.addBoard(s, 'Desde B'));
    await syncOnce(a, drive);
    await syncOnce(b, drive);
    await syncOnce(a, drive);

    // `list()` no filtra por carpeta padre justamente para que esto funcione:
    // filtrando, cada máquina vería solo la suya y nunca se encontrarían.
    expect(boards(a.device.state).map((x) => x.title).sort()).toEqual(['Desde A', 'Desde B']);
    expect(comparable(a.device.state)).toEqual(comparable(b.device.state));
  });

  it('sigue leyendo archivos del formato viejo, sueltos en la raíz', async () => {
    const drive = new FakeDrive();
    const legacy = new Device('cccc');
    const board = legacy.do((m, s) => m.addBoard(s, 'Viejo'));
    legacy.tick(10).do((m, s) => m.addCategory(s, board.eid, 'Categoría vieja'));

    // Nombre de la primera versión: `ops-<id>.jsonl`, sin carpeta ni marca.
    drive.seedLegacyFile('ops-cccc.jsonl', serializeOps(legacy.ops));

    const nueva = new FakeStore(new Device('dddd'));
    await syncOnce(nueva, drive);

    // Un archivo viejo no puede volverse invisible por cambiar la convención.
    expect(categoriesOf(nueva.device.state, board.eid).map((c) => c.title)).toEqual([
      'Categoría vieja',
    ]);
  });

  it('reporta las máquinas vistas y cuál es la propia', async () => {
    const { drive, a, b, catId, sync } = pair();
    a.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));
    await sync(a);
    b.device.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://y.dev', 'Y'));
    await sync(b);

    const result = await syncOnce(a, drive);
    expect(result.devices.map((d) => d.id).sort()).toEqual(['aaaa', 'bbbb']);
    expect(result.devices.find((d) => d.id === 'aaaa')!.isSelf).toBe(true);
    expect(result.devices.find((d) => d.id === 'bbbb')!.isSelf).toBe(false);
    expect(result.devices.every((d) => d.lastWrite.length > 0)).toBe(true);
  });

  it('el nombre de máquina viaja como op y lo ven las demás', async () => {
    const { a, b, sync } = pair();
    a.device.tick(10).do((m) => m.nameDevice('aaaa', 'Desktop casa'));
    await sync(a);
    await sync(b);

    expect(b.device.state.devs.aaaa!.name).toBe('Desktop casa');

    // Renombrar es idempotente: el eid ES el deviceId.
    a.device.tick(100).do((m) => m.nameDevice('aaaa', 'Desktop del living'));
    await sync(a);
    await sync(b);
    expect(Object.keys(b.device.state.devs)).toEqual(['aaaa']);
    expect(b.device.state.devs.aaaa!.name).toBe('Desktop del living');
  });
});

describe('formato JSONL', () => {
  it('ida y vuelta', () => {
    const d = new Device('aaaa');
    const board = d.do((m, s) => m.addBoard(s, 'Dev'));
    d.tick(10).do((m, s) => m.addCategory(s, board.eid, 'Rust'));

    const { ops, skipped } = parseOps(serializeOps(d.ops));
    expect(skipped).toBe(0);
    expect(ops).toEqual(d.ops);
  });

  it('tolera líneas vacías y espacios', () => {
    const d = new Device('aaaa');
    d.do((m, s) => m.addBoard(s, 'Dev'));

    const messy = `\n  ${serializeOps(d.ops)}  \n\n`;
    expect(parseOps(messy).ops).toEqual(d.ops);
    expect(parseOps(messy).skipped).toBe(0);
  });
});
