import {
  compareOps,
  emptyState,
  type Board,
  type Bookmark,
  type Category,
  type DeviceInfo,
  type Entity,
  type EntityKind,
  type Shortcut,
  type Usage,
  type ParkedTab,
  type Op,
  type State,
} from './types';

/**
 * Pliega ops sobre un estado base y devuelve el estado resultante.
 *
 * La firma toma `base` a propósito: un snapshot compactado no es más que un
 * `State` con su `baseTs`, así que cuando sumemos compactación esto ya sirve
 * sin tocar un solo call site. `fold(emptyState(), todasLasOps)` es el caso
 * degenerado de hoy.
 *
 * Es una función pura: no muta `base`.
 */
export function fold(base: State, ops: Op[]): State {
  const state = structuredClone(base);
  for (const op of [...ops].sort(compareOps)) {
    applyOp(state, op);
  }
  return state;
}

/**
 * Pliega desde cero. Atajo para el arranque y para el re-fold completo.
 *
 * Es el único punto que aplica `effectiveOps`: todo re-fold pasa por acá, y el
 * camino incremental se niega a avanzar (ver `canApplyIncremental`) cuando el
 * filtro de bajas podría cambiar el resultado.
 */
export function foldAll(ops: Op[]): State {
  return fold(emptyState(), effectiveOps(ops));
}

/**
 * Corte de cada máquina dada de baja: el `ts` a partir del cual sus ops se
 * ignoran.
 *
 * Sale del campo `cutoff` de las entidades `dev`, con el mismo LWW que el fold.
 * Lo que una máquina escribe sobre SU PROPIA baja no cuenta: si no, al volver
 * podría anularla con una op posterior al corte y reintroducir justo lo que el
 * corte existe para frenar.
 */
export function retirementCutoffs(ops: Op[]): Map<string, number> {
  const latest = new Map<string, Op>();
  for (const op of ops) {
    if (op.kind !== 'dev' || op.op !== 'set' || op.dev === op.eid || !('cutoff' in op.fields)) continue;
    const previous = latest.get(op.eid);
    if (!previous || compareOps(previous, op) < 0) latest.set(op.eid, op);
  }

  const cutoffs = new Map<string, number>();
  for (const [deviceId, op] of latest) {
    const cutoff = op.op === 'set' ? op.fields.cutoff : null;
    if (typeof cutoff === 'number') cutoffs.set(deviceId, cutoff);
  }
  return cutoffs;
}

/**
 * El log sin las ops que una máquina dada de baja generó después de su corte.
 *
 * Su reloj es monotónico, así que todo lo que hizo sin llegar a subir queda por
 * encima del corte. Y como el corte viaja dentro de una op, todas las máquinas
 * descartan exactamente el mismo conjunto aunque hayan visto versiones
 * distintas de su archivo.
 */
export function effectiveOps(ops: Op[]): Op[] {
  const cutoffs = retirementCutoffs(ops);
  if (cutoffs.size === 0) return ops;
  return ops.filter((op) => {
    const cutoff = cutoffs.get(op.dev);
    return cutoff === undefined || op.ts <= cutoff;
  });
}

/**
 * ¿Se pueden aplicar estas ops encima del estado sin replegar todo?
 *
 * Solo si todas son estrictamente posteriores a la marca de agua. Una op con
 * `ts <= baseTs` llegó tarde (máquina que estuvo offline) y aplicarla encima
 * pisaría valores más nuevos, así que ese caso exige re-fold completo.
 *
 * Con este volumen de datos replegar cuesta milisegundos; no vale la pena
 * optimizarlo con timestamps por campo.
 */
export function canApplyIncremental(state: State, ops: Op[]): boolean {
  return ops.every(
    (op) =>
      op.ts > state.baseTs &&
      // Una baja nueva puede invalidar ops que ya se aplicaron, y una op de una
      // máquina dada de baja puede tener que descartarse: las dos cosas las
      // resuelve solo `foldAll`.
      !(op.kind === 'dev' && op.op === 'set' && 'cutoff' in op.fields) &&
      !isPastCutoff(state, op),
  );
}

function isPastCutoff(state: State, op: Op): boolean {
  const cutoff = state.devs[op.dev]?.cutoff;
  return typeof cutoff === 'number' && op.ts > cutoff;
}

/** Colección del estado donde vive cada tipo de entidad. */
export function bucketFor(state: State, kind: EntityKind): Record<string, Entity> {
  switch (kind) {
    case 'board':
      return state.boards as Record<string, Entity>;
    case 'cat':
      return state.cats as Record<string, Entity>;
    case 'bm':
      return state.bms as Record<string, Entity>;
    case 'dev':
      return state.devs as Record<string, Entity>;
    case 'sc':
      return state.scs as Record<string, Entity>;
    case 'use':
      return state.uses as Record<string, Entity>;
    case 'tab':
      // `??=` porque el estado guardado por una versión anterior no lo tiene.
      return (state.tabs ??= {}) as Record<string, Entity>;
  }
}

/**
 * Entidad recién nacida. Existe porque un `set` sobre un id desconocido crea:
 * creación y edición son la misma op, que es lo que la hace idempotente.
 */
function blank(kind: EntityKind, id: string): Entity {
  const base = { id, order: 'a0', deletedAt: null };
  switch (kind) {
    case 'board':
      return { ...base, title: '' } satisfies Board;
    case 'cat':
      return { ...base, boardId: '', title: '', color: null, column: 0 } satisfies Category;
    case 'bm':
      return { ...base, catId: '', url: '', title: '', note: null } satisfies Bookmark;
    case 'dev':
      return { ...base, name: '' } satisfies DeviceInfo;
    case 'sc':
      return { ...base, url: '', title: '' } satisfies Shortcut;
    case 'use':
      return { ...base, n: 0, last: 0 } satisfies Usage;
    case 'tab':
      return { ...base, url: '', title: '', parkedAt: 0, group: '', from: '' } satisfies ParkedTab;
  }
}

function applyOp(state: State, op: Op): void {
  const bucket = bucketFor(state, op.kind);
  const entity = bucket[op.eid] ?? blank(op.kind, op.eid);

  if (op.op === 'del') {
    // El tombstone es pegajoso: una vez borrada, una op `set` posterior NO la
    // resucita. Es asimétrico a propósito — un borrado es deliberado y raro, y
    // que reaparezca porque otra máquina le tocó el título después es lo peor
    // que puede pasar en términos de sorpresa.
    //
    // El costo es que los hijos de una entidad borrada quedan huérfanos: si A
    // borra una categoría mientras B le agrega bookmarks, esos bookmarks
    // sobreviven pero apuntan a la nada. No se pierden — `orphanBookmarks()`
    // en selectors.ts los rescata a un grupo aparte.
    //
    // TODO(undo): un op kind 'undel' que limpie `deletedAt` alcanza para
    // deshacer borrados. Son ~5 líneas cuando lo necesitemos.
    entity.deletedAt ??= op.ts;
  } else {
    // `id` y `deletedAt` no son escribibles por una op: la identidad no cambia
    // y la lápida solo la pone un `del`. El tipo `Fields` ya los excluye, pero
    // una línea corrupta del log es JSON crudo y acá no confiamos en el tipo.
    const { id: _id, deletedAt: _deletedAt, ...safe } = op.fields as Record<string, unknown>;
    Object.assign(entity, safe);
  }

  bucket[op.eid] = entity;
  if (op.ts > state.baseTs) state.baseTs = op.ts;
}
