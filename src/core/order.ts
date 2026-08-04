import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/**
 * Orden por índice fraccional.
 *
 * Cada item lleva una clave string ordenable ("a0", "a1", "a0V"). Para insertar
 * entre dos, se genera una clave estrictamente intermedia. Consecuencias:
 *
 *  - Arrastrar un bookmark = UNA op que toca UN campo. Con posiciones enteras
 *    habría que renumerar toda la columna (N ops por cada drag) y dos máquinas
 *    reordenando en paralelo dejarían el orden hecho un desastre.
 *  - Merge trivial entre máquinas: las claves no dependen de las vecinas.
 */

/** Clave entre `a` y `b`. `null` significa "extremo de la lista". */
export function keyBetween(a: string | null, b: string | null): string {
  return generateKeyBetween(a, b);
}

/** N claves entre `a` y `b`, en orden. Útil para importar en lote. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  return generateNKeysBetween(a, b, n);
}

/** Item mínimo ordenable. */
interface Ordered {
  id: string;
  order: string;
}

/**
 * Ordena por clave fraccional, desempatando por `id`.
 *
 * El desempate NO es decorativo: dos máquinas offline que agregan un bookmark
 * al final de la misma columna generan la MISMA clave (ambas calculan
 * `keyBetween(ultima, null)` sobre el mismo estado). Sin desempate estable,
 * cada máquina los mostraría en un orden distinto para el mismo dato.
 */
export function byOrder<T extends Ordered>(items: T[]): T[] {
  return [...items].sort((x, y) => {
    if (x.order !== y.order) return x.order < y.order ? -1 : 1;
    return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  });
}

/** Clave para insertar al final de una lista ya ordenada. */
export function keyAtEnd<T extends Ordered>(sorted: T[]): string {
  const last = sorted.at(-1);
  return keyBetween(last ? last.order : null, null);
}

/** Clave para insertar al principio de una lista ya ordenada. */
export function keyAtStart<T extends Ordered>(sorted: T[]): string {
  const first = sorted[0];
  return keyBetween(null, first ? first.order : null);
}

/**
 * Clave para soltar un item en la posición `index` de una lista ordenada,
 * excluyendo al propio item si ya estaba ahí.
 */
export function keyAtIndex<T extends Ordered>(sorted: T[], index: number, movingId?: string): string {
  const others = movingId ? sorted.filter((i) => i.id !== movingId) : sorted;
  const clamped = Math.max(0, Math.min(index, others.length));
  const before = clamped > 0 ? others[clamped - 1]!.order : null;
  const after = clamped < others.length ? others[clamped]!.order : null;
  return keyBetween(before, after);
}
