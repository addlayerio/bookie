import { describe, expect, it } from 'vitest';
import { frequentBookmarks, recentBookmarks, shortcuts } from '../src/core/selectors';
import { UsageTracker } from '../src/core/usage';
import { usageId } from '../src/core/types';
import { comparable, Device } from './device';

/**
 * Estadísticas de uso y accesos directos.
 *
 * El punto delicado es el merge de contadores: viven en registros separados por
 * máquina, y combinarlos mal pierde clicks en silencio.
 */

function board(): { d: Device; boardId: string; catId: string } {
  const d = new Device('aaaa');
  const b = d.do((m, s) => m.addBoard(s, 'Dev'));
  const c = d.tick(10).do((m, s) => m.addCategory(s, b.eid, 'Rust'));
  return { d, boardId: b.eid, catId: c.eid };
}

describe('contadores de uso', () => {
  it('el total suma los contadores de todas las máquinas', () => {
    const { d, catId } = board();
    const bm = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://x.dev', 'X'));

    // Cada máquina lleva su propio registro; el total es la suma.
    d.tick(10).do((m) => m.recordUsage(bm.eid, 'aaaa', 3, 1000));
    d.tick(10).do((m) => m.recordUsage(bm.eid, 'bbbb', 4, 2000));

    expect(frequentBookmarks(d.state)).toHaveLength(1);
    expect(d.state.uses[usageId(bm.eid, 'aaaa')]!.n).toBe(3);
    expect(d.state.uses[usageId(bm.eid, 'bbbb')]!.n).toBe(4);
  });

  it('un contador compartido perdería clicks; separados, no', () => {
    const a = new Device('aaaa');
    const b = new Device('bbbb');
    const brd = a.do((m, s) => m.addBoard(s, 'Dev'));
    const cat = a.tick(10).do((m, s) => m.addCategory(s, brd.eid, 'C'));
    const uno = a.tick(10).do((m, s) => m.addBookmark(s, cat.eid, 'https://uno.dev', 'Uno'));
    const dos = a.tick(10).do((m, s) => m.addBookmark(s, cat.eid, 'https://dos.dev', 'Dos'));
    Device.sync(a, b);

    // "uno" se usa poco en cada máquina pero en las dos; "dos" mucho en una sola.
    a.tick(100).do((m) => m.recordUsage(uno.eid, 'aaaa', 6, 5000));
    b.tick(100).do((m) => m.recordUsage(uno.eid, 'bbbb', 6, 6000));
    a.tick(10).do((m) => m.recordUsage(dos.eid, 'aaaa', 9, 4000));
    Device.sync(a, b);

    // Con LWW sobre un contador único, "uno" valdría 6 y perdería. Sumando,
    // vale 12 y queda primero, que es lo correcto.
    expect(frequentBookmarks(a.state).map((x) => x.title)).toEqual(['Uno', 'Dos']);
    expect(comparable(a.state)).toEqual(comparable(b.state));
  });

  it('la recencia es el máximo entre máquinas, no la suma', () => {
    const { d, catId } = board();
    const viejo = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://v.dev', 'Viejo'));
    const nuevo = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://n.dev', 'Nuevo'));

    // Números elegidos para que sumar y tomar el máximo den órdenes OPUESTOS:
    // "Viejo" suma 10.000 entre dos máquinas pero su acceso más reciente es
    // 5.000, contra los 6.000 de "Nuevo". Si esto se sumara, "Viejo" quedaría
    // primero, que es justo lo que no queremos.
    d.tick(10).do((m) => m.recordUsage(viejo.eid, 'aaaa', 1, 5000));
    d.tick(10).do((m) => m.recordUsage(viejo.eid, 'bbbb', 1, 5000));
    d.tick(10).do((m) => m.recordUsage(nuevo.eid, 'aaaa', 1, 6000));

    // "cuándo lo usé por última vez" es el más reciente, no la suma de fechas.
    expect(recentBookmarks(d.state).map((x) => x.title)).toEqual(['Nuevo', 'Viejo']);
  });

  it('no muestra bookmarks borrados ni huérfanos', () => {
    const { d, catId } = board();
    const vivo = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'Vivo'));
    const muerto = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://b.dev', 'Muerto'));
    d.tick(10).do((m) => m.recordUsage(vivo.eid, 'aaaa', 5, 1000));
    d.tick(10).do((m) => m.recordUsage(muerto.eid, 'aaaa', 99, 9000));

    d.tick(10).do((m) => m.deleteBookmark(muerto.eid));

    // Sin este filtro, un panel automático mostraría cosas que ya no existen.
    expect(frequentBookmarks(d.state).map((x) => x.title)).toEqual(['Vivo']);
    expect(recentBookmarks(d.state).map((x) => x.title)).toEqual(['Vivo']);
  });

  it('respeta el límite del panel', () => {
    const { d, catId } = board();
    for (let i = 0; i < 15; i++) {
      const bm = d.tick(10).do((m, s) => m.addBookmark(s, catId, `https://x.dev/${i}`, `B${i}`));
      d.tick(10).do((m) => m.recordUsage(bm.eid, 'aaaa', i + 1, 1000 + i));
    }
    expect(frequentBookmarks(d.state, 10)).toHaveLength(10);
    expect(frequentBookmarks(d.state, 3).map((x) => x.title)).toEqual(['B14', 'B13', 'B12']);
  });

  it('el orden es estable cuando dos empatan', () => {
    const { d, catId } = board();
    const uno = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'A'));
    const dos = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://b.dev', 'B'));
    d.tick(10).do((m) => m.recordUsage(uno.eid, 'aaaa', 5, 1000));
    d.tick(10).do((m) => m.recordUsage(dos.eid, 'aaaa', 5, 1000));

    // Sin desempate, dos empatados se intercambiarían entre renders y el panel
    // parpadearía.
    const primero = frequentBookmarks(d.state).map((x) => x.id);
    expect(frequentBookmarks(d.state).map((x) => x.id)).toEqual(primero);
  });
});

describe('tracker con debounce', () => {
  function tracker(d: Device, flushed: [string, number][]) {
    return new UsageTracker({
      deviceId: 'aaaa',
      getState: () => d.state,
      flush: async (bookmarkId, counter) => void flushed.push([bookmarkId, counter.n]),
      delayMs: 10_000,
      now: () => 12345,
    });
  }

  it('muchos clicks sobre pocos bookmarks generan pocas escrituras', async () => {
    // Es la razón de ser del tracker: sin debounce, cada click sería una op y
    // el log crecería ~18.000 ops al año por máquina.
    const { d, catId } = board();
    const uno = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'A'));
    const dos = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://b.dev', 'B'));

    const flushed: [string, number][] = [];
    const t = tracker(d, flushed);

    for (let i = 0; i < 30; i++) t.record(uno.eid);
    for (let i = 0; i < 20; i++) t.record(dos.eid);
    await t.flush();

    // 50 clicks → 2 escrituras, una por bookmark, con el total acumulado.
    expect(flushed).toHaveLength(2);
    expect(flushed).toContainEqual([uno.eid, 30]);
    expect(flushed).toContainEqual([dos.eid, 20]);
  });

  it('arranca desde el total ya sincronizado, no desde cero', async () => {
    // Si contara solo la sesión actual, cada volcado pisaría la cuenta con un
    // número más chico y el histórico se perdería.
    const { d, catId } = board();
    const bm = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'A'));
    d.tick(10).do((m) => m.recordUsage(bm.eid, 'aaaa', 40, 900));

    const flushed: [string, number][] = [];
    const t = tracker(d, flushed);
    t.record(bm.eid);
    t.record(bm.eid);
    await t.flush();

    expect(flushed).toEqual([[bm.eid, 42]]);
  });

  it('volcar sin nada pendiente no escribe', async () => {
    const { d } = board();
    const flushed: [string, number][] = [];
    const t = tracker(d, flushed);

    await t.flush();
    await t.flush();

    expect(flushed).toHaveLength(0);
  });

  it('los clicks que llegan durante el volcado no se pierden', async () => {
    const { d, catId } = board();
    const bm = d.tick(10).do((m, s) => m.addBookmark(s, catId, 'https://a.dev', 'A'));

    const flushed: [string, number][] = [];
    const t = new UsageTracker({
      deviceId: 'aaaa',
      getState: () => d.state,
      flush: async (id, counter) => {
        flushed.push([id, counter.n]);
        // Llega un click justo mientras se escribe.
        if (flushed.length === 1) t.record(bm.eid);
      },
      delayMs: 10_000,
      now: () => 12345,
    });

    t.record(bm.eid);
    await t.flush();
    expect(t.pendingCount).toBe(1);

    await t.flush();
    expect(flushed).toHaveLength(2);
  });
});

describe('accesos directos', () => {
  it('se sincronizan como cualquier otra entidad', () => {
    const a = new Device('aaaa');
    const b = new Device('bbbb');

    a.do((m, s) => m.addShortcut(s, 'https://gmail.com', 'Gmail'));
    b.tick(50).do((m, s) => m.addShortcut(s, 'https://jira.com', 'Jira'));
    Device.sync(a, b);

    expect(shortcuts(a.state).map((x) => x.title).sort()).toEqual(['Gmail', 'Jira']);
    expect(comparable(a.state)).toEqual(comparable(b.state));
  });

  it('reordenar es una sola op', () => {
    const d = new Device('aaaa');
    const uno = d.do((m, s) => m.addShortcut(s, 'https://a.dev', 'A'));
    d.tick(10).do((m, s) => m.addShortcut(s, 'https://b.dev', 'B'));
    d.tick(10).do((m, s) => m.addShortcut(s, 'https://c.dev', 'C'));

    const antes = d.ops.length;
    // El índice se cuenta entre los OTROS items, excluyendo al que se mueve:
    // sacando A de [A, B, C] quedan [B, C], y el índice 2 es después de C.
    d.tick(10).do((m, s) => m.moveShortcut(s, uno.eid, 2));

    expect(d.ops.length - antes).toBe(1);
    expect(shortcuts(d.state).map((x) => x.title)).toEqual(['B', 'C', 'A']);

    // Y el índice 1 lo deja en el medio.
    d.tick(10).do((m, s) => m.moveShortcut(s, uno.eid, 1));
    expect(shortcuts(d.state).map((x) => x.title)).toEqual(['B', 'A', 'C']);
  });

  it('quitarlo no lo resucita al sincronizar', () => {
    const a = new Device('aaaa');
    const b = new Device('bbbb');
    const sc = a.do((m, s) => m.addShortcut(s, 'https://a.dev', 'A'));
    Device.sync(a, b);

    a.tick(100).do((m) => m.deleteShortcut(sc.eid));
    b.tick(200).do((m) => m.updateShortcut(sc.eid, { title: 'Renombrado en B' }));
    Device.sync(a, b);

    expect(shortcuts(a.state)).toHaveLength(0);
    expect(comparable(a.state)).toEqual(comparable(b.state));
  });
});
