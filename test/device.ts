import { Clock } from '../src/core/clock';
import { canApplyIncremental, fold, foldAll } from '../src/core/fold';
import { Mutations } from '../src/core/mutations';
import { emptyState, type Op, type State } from '../src/core/types';

/**
 * Máquina simulada: mismo comportamiento que `Store` pero en memoria y con
 * reloj controlado, para poder reproducir escenarios de desfasaje y staleness
 * sin IndexedDB ni esperas.
 */
export class Device {
  readonly clock: Clock;
  readonly mut: Mutations;
  /** Log local, incluye ops propias y recibidas. */
  ops: Op[] = [];
  state: State = emptyState();

  constructor(
    readonly id: string,
    /** Reloj de pared simulado. Avanza solo con `tick()`. */
    private wall = 1_000_000,
  ) {
    this.clock = new Clock(0, () => this.wall);
    this.mut = new Mutations(id, this.clock);
  }

  /** Avanza el reloj de pared simulado. */
  tick(ms = 1): this {
    this.wall += ms;
    return this;
  }

  /** Ejecuta una mutación local y la pliega. */
  do(make: (m: Mutations, s: State) => Op): Op {
    const op = make(this.mut, this.state);
    this.ingest([op]);
    return op;
  }

  /** Incorpora ops, con la misma lógica de idempotencia y re-fold que `Store`. */
  ingest(incoming: Op[]): State {
    const known = new Set(this.ops.map((o) => o.id));
    const fresh = incoming.filter((o) => !known.has(o.id));
    if (fresh.length === 0) return this.state;

    this.ops.push(...fresh);
    for (const op of fresh) this.clock.observe(op.ts);

    this.state = canApplyIncremental(this.state, fresh)
      ? fold(this.state, fresh)
      : foldAll(this.ops);
    return this.state;
  }

  /** Mismo contrato que `Store.replaceOps`. */
  replaceOps(deviceId: string, ops: Op[]): State {
    this.ops = [...this.ops.filter((o) => o.dev !== deviceId), ...ops];
    for (const op of ops) this.clock.observe(op.ts);
    this.state = foldAll(this.ops);
    return this.state;
  }

  /** Ops que esta máquina generó (lo que subiría a su archivo en Drive). */
  ownOps(): Op[] {
    return this.ops.filter((o) => o.dev === this.id);
  }

  /** Sincronización bidireccional completa entre dos máquinas. */
  static sync(a: Device, b: Device): void {
    const aOps = [...a.ops];
    const bOps = [...b.ops];
    a.ingest(bOps);
    b.ingest(aOps);
  }
}

/**
 * Estado normalizado para comparar. El orden de las claves de un objeto no es
 * significativo, así que hay que ordenarlas antes de comparar dos estados que
 * se construyeron aplicando las mismas ops en distinta secuencia.
 */
export function comparable(s: State): unknown {
  return {
    boards: sortedEntries(s.boards),
    cats: sortedEntries(s.cats),
    bms: sortedEntries(s.bms),
    devs: sortedEntries(s.devs),
    scs: sortedEntries(s.scs),
    uses: sortedEntries(s.uses),
    tabs: sortedEntries(s.tabs ?? {}),
    baseTs: s.baseTs,
  };
}

function sortedEntries(rec: Record<string, unknown>): [string, unknown][] {
  return Object.entries(rec).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
}
