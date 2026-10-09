import { bucketFor, effectiveOps, foldAll } from './fold';
import { compareOps, type EntityKind, type Op, type SetOp, type State } from './types';

/**
 * Compactación del log PROPIO de una máquina.
 *
 * Solo toca ops con `dev === self`: cada máquina escribe únicamente su archivo,
 * así que es lo único que puede achicar. Las demás compactan el suyo y, al
 * bajarlo, el motor reemplaza sus ops locales (ver sync/engine.ts).
 *
 * Dos pasos, de distinto riesgo:
 *
 * 1. LIMPIEZA LOCAL — siempre segura, sin coordinación. Se quitan los campos que
 *    ya no pueden ganar: los que esta máquina volvió a escribir después, y
 *    todos los de entidades muertas (la lápida es pegajosa, ver fold.ts).
 *
 * 2. PURGA DE LÁPIDAS — solo con acuse de todas las máquinas activas. Ver
 *    `canPurge`.
 *
 * Lo que NUNCA se hace es fusionar ops de distintos `ts` en una. LWW es por
 * campo: si A escribió `title` en t1 y `order` en t3, y B escribió `title` en
 * t2, fusionar lo de A en una op con t3 haría que su `title` viejo le gane al
 * de B, que en realidad era posterior.
 */

export interface CompactInput {
  /** Log local completo: propias y ajenas. */
  ops: Op[];
  self: string;
  /**
   * Máquinas con archivo en Drive, sin contar la propia. Son las que tienen que
   * acusar antes de purgar una lápida.
   */
  peers: string[];
  /**
   * Encabezado `seen` del último archivo bajado de cada par. `null` si su
   * archivo no tiene encabezado: una versión vieja que no acusa nada.
   */
  acks: Record<string, Record<string, number> | null>;
}

export interface CompactResult {
  /** Ops propias después de compactar, en orden. */
  own: Op[];
  /** Campos o ops propias que se quitaron en la limpieza local. */
  pruned: number;
  /** Lápidas propias purgadas. */
  purged: number;
}

export function compact({ ops, self, peers, acks }: CompactInput): CompactResult {
  const state = foldAll(ops);
  const own = ops.filter((op) => op.dev === self).sort(compareOps);

  const { kept, pruned } = pruneSuperseded(own, state);

  const others = effectiveOps(ops).filter((op) => op.dev !== self);
  const referenced = new Set<string>();
  for (const op of [...others, ...kept]) {
    if (op.op === 'set') referenced.add(entityKey(op.kind, op.eid));
  }

  const retired = (deviceId: string): boolean => typeof state.devs[deviceId]?.cutoff === 'number';
  const activePeers = peers.filter((p) => p !== self && !retired(p));

  let purged = 0;
  const final = kept.filter((op) => {
    if (op.op !== 'del') return true;
    if (!canPurge(op, activePeers, acks, referenced)) return true;
    purged++;
    return false;
  });

  return { own: final, pruned, purged };
}

/**
 * Limpieza local: quita de cada `set` propio los campos que ya no pueden ganar.
 *
 * Se recorre del más nuevo al más viejo acumulando qué campos ya escribió esta
 * máquina después. Un campo escrito más tarde por la MISMA máquina siempre le
 * gana al anterior, sea lo que sea que hagan las otras, así que el anterior
 * sobra. Un `set` que se queda sin campos se elimina.
 */
function pruneSuperseded(own: Op[], state: State): { kept: Op[]; pruned: number } {
  const writtenLater = new Map<string, Set<string>>();
  const kept: Op[] = [];
  let pruned = 0;

  for (let i = own.length - 1; i >= 0; i--) {
    const op = own[i]!;
    if (op.op === 'del') {
      kept.push(op);
      continue;
    }

    const key = entityKey(op.kind, op.eid);
    if (isDead(state, op.kind, op.eid)) {
      pruned++;
      continue;
    }

    const later = writtenLater.get(key) ?? new Set<string>();
    const fields = Object.fromEntries(
      Object.entries(op.fields).filter(([field]) => !later.has(field)),
    ) as SetOp['fields'];
    for (const field of Object.keys(op.fields)) later.add(field);
    writtenLater.set(key, later);

    const dropped = Object.keys(op.fields).length - Object.keys(fields).length;
    if (Object.keys(fields).length === 0) {
      pruned++;
      continue;
    }
    if (dropped > 0) pruned++;
    kept.push(dropped > 0 ? { ...op, fields } : op);
  }

  return { kept: kept.reverse(), pruned };
}

/**
 * ¿Se puede tirar esta lápida propia?
 *
 * 1. Todas las máquinas activas acusaron haberla visto (`seen[self] >= ts`).
 *    Como cada una limpia sus `set` sobre la entidad en la MISMA subida en que
 *    acusa, el acuse garantiza que ya no tiene nada pendiente sobre ella.
 *
 * 2. Ningún `set` de nadie la referencia. Cubre los archivos congelados de las
 *    máquinas dadas de baja: si una tocó la entidad antes de su corte, esa
 *    lápida se queda para siempre, porque una máquina nueva leería ese `set`
 *    desde cero y sin la lápida la resucitaría.
 *
 * Los `del` de otras máquinas sobre la misma entidad no cuentan para (2): si
 * dos máquinas borraron lo mismo, cada una purga la suya sin esperar a la otra.
 * Si contaran, se bloquearían entre sí para siempre.
 */
function canPurge(
  op: Op,
  activePeers: string[],
  acks: CompactInput['acks'],
  referenced: Set<string>,
): boolean {
  if (referenced.has(entityKey(op.kind, op.eid))) return false;
  return activePeers.every((peer) => (acks[peer]?.[op.dev] ?? -Infinity) >= op.ts);
}

function isDead(state: State, kind: EntityKind, eid: string): boolean {
  return (bucketFor(state, kind)[eid]?.deletedAt ?? null) !== null;
}

function entityKey(kind: EntityKind, eid: string): string {
  return `${kind}:${eid}`;
}
