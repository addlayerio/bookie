import { describe, expect, it } from 'vitest';
import { foldAll } from '../src/core/fold';
import { byOrder, keyAtIndex, keyBetween } from '../src/core/order';
import { compareOps, type Op } from '../src/core/types';

/**
 * Tests unitarios de las dos reglas de desempate.
 *
 * Existen porque los tests de escenario NO las ejercitaban: al plegar el log
 * completo, las dos máquinas construyen los objetos en el mismo orden de
 * inserción y el sort estable tapa cualquier ambigüedad. Estos las atacan
 * directo, con datos armados para que el desempate sea lo único que decide.
 */

function op(id: string, ts: number, dev: string, title: string): Op {
  return { id, ts, dev, kind: 'bm', eid: 'bm_1', op: 'set', fields: { title } };
}

describe('orden total de ops', () => {
  it('desempata por dev cuando el ts es idéntico, aunque el id diga lo contrario', () => {
    // Ids elegidos para que ordenen AL REVÉS que los dev: si el desempate por
    // dev desapareciera, el id decidiría y ganaría la otra op.
    const desdeA = op('zzz', 5000, 'aaaa', 'de A');
    const desdeB = op('aaa', 5000, 'bbbb', 'de B');

    // dev 'aaaa' < 'bbbb'  =>  B es la última  =>  gana B.
    expect(compareOps(desdeA, desdeB)).toBeLessThan(0);
    expect(foldAll([desdeA, desdeB]).bms.bm_1!.title).toBe('de B');
    expect(foldAll([desdeB, desdeA]).bms.bm_1!.title).toBe('de B');
  });

  it('desempata por id cuando ts y dev son idénticos', () => {
    const primera = op('aaa', 5000, 'same', 'primera');
    const segunda = op('bbb', 5000, 'same', 'segunda');

    expect(compareOps(primera, segunda)).toBeLessThan(0);
    expect(foldAll([segunda, primera]).bms.bm_1!.title).toBe('segunda');
  });

  it('el orden es total: comparar en ambos sentidos da signos opuestos', () => {
    const ops = [
      op('a', 100, 'dev1', 'x'),
      op('b', 100, 'dev1', 'x'),
      op('c', 100, 'dev2', 'x'),
      op('d', 200, 'dev1', 'x'),
    ];
    for (const x of ops) {
      for (const y of ops) {
        if (x === y) continue;
        expect(Math.sign(compareOps(x, y))).toBe(-Math.sign(compareOps(y, x)));
      }
    }
  });
});

describe('byOrder', () => {
  it('con claves de orden iguales, desempata por id sin importar el orden de entrada', () => {
    // Este es el caso real: dos máquinas offline agregan al final de la misma
    // columna y generan la MISMA clave fraccional.
    const items = [
      { id: 'bm_zzz', order: 'a1' },
      { id: 'bm_aaa', order: 'a1' },
      { id: 'bm_mmm', order: 'a0' },
    ];

    const esperado = ['bm_mmm', 'bm_aaa', 'bm_zzz'];
    expect(byOrder(items).map((i) => i.id)).toEqual(esperado);
    expect(byOrder([...items].reverse()).map((i) => i.id)).toEqual(esperado);
    expect(byOrder([items[1]!, items[2]!, items[0]!]).map((i) => i.id)).toEqual(esperado);
  });

  it('no muta el array de entrada', () => {
    const items = [
      { id: 'b', order: 'a1' },
      { id: 'a', order: 'a0' },
    ];
    byOrder(items);
    expect(items.map((i) => i.id)).toEqual(['b', 'a']);
  });
});

describe('claves fraccionales', () => {
  it('keyBetween produce una clave estrictamente intermedia', () => {
    const a = keyBetween(null, null);
    const b = keyBetween(a, null);
    const medio = keyBetween(a, b);
    expect(a < medio).toBe(true);
    expect(medio < b).toBe(true);
  });

  it('insertar 50 veces en el mismo hueco no rompe el orden', () => {
    let lista = [
      { id: 'i0', order: keyBetween(null, null) },
      { id: 'i1', order: keyBetween(keyBetween(null, null), null) },
    ];
    for (let i = 0; i < 50; i++) {
      lista.push({ id: `x${i}`, order: keyAtIndex(byOrder(lista), 1) });
      lista = byOrder(lista);
    }
    const claves = lista.map((i) => i.order);
    expect([...claves].sort()).toEqual(claves);
    expect(new Set(claves).size).toBe(claves.length);
  });

  it('keyAtIndex ignora al item que se está moviendo', () => {
    const lista = byOrder([
      { id: 'a', order: 'a0' },
      { id: 'b', order: 'a1' },
      { id: 'c', order: 'a2' },
    ]);
    // Mover 'a' al final: sin excluirlo, calcularía contra su propia posición.
    const clave = keyAtIndex(lista, 2, 'a');
    expect(clave > 'a2').toBe(true);
  });
});
