import { usageId, type State } from './types';

/**
 * Contabiliza aperturas de bookmarks sin inflar el oplog.
 *
 * EL PROBLEMA. Un click es un evento de alta frecuencia. Escribir una op por
 * click generaría ~18.000 ops al año por máquina, contra las ~2.000 que produce
 * todo el resto junto — y sin compactación, el log crece para siempre.
 *
 * LA SOLUCIÓN. El contador se acumula en memoria, que es gratis, y se vuelca
 * cada tanto llevando el TOTAL acumulado. Cincuenta clicks sobre ocho bookmarks
 * generan ocho ops, no cincuenta: el log crece con la cantidad de bookmarks
 * distintos usados por ventana, no con los clicks.
 *
 * Como la op es declarativa ("el contador vale 42"), volcar de más es
 * inofensivo. Un incremento ("sumá 1") no tendría esa propiedad: un reintento
 * inflaría la cuenta en silencio.
 */

/** Espera antes de volcar. Agrupa la ráfaga de quien abre varias pestañas seguidas. */
const FLUSH_DELAY_MS = 20_000;

export interface UsageCounter {
  n: number;
  last: number;
}

export interface UsageTrackerOptions {
  deviceId: string;
  /** Estado actual, para arrancar el conteo desde lo ya sincronizado. */
  getState: () => State;
  /** Persiste un total acumulado. Se llama una vez por bookmark por ventana. */
  flush: (bookmarkId: string, counter: UsageCounter) => Promise<void>;
  delayMs?: number;
  now?: () => number;
}

export class UsageTracker {
  /** Bookmarks tocados desde el último volcado. */
  private pending = new Map<string, UsageCounter>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly delayMs: number;
  private readonly now: () => number;

  constructor(private readonly opts: UsageTrackerOptions) {
    this.delayMs = opts.delayMs ?? FLUSH_DELAY_MS;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Registra una apertura.
   *
   * Arranca desde el total que ya tiene esta máquina en el estado, para que el
   * volcado lleve el acumulado histórico y no solo lo de esta sesión. Sin eso,
   * cada volcado pisaría la cuenta con un número más chico.
   */
  record(bookmarkId: string): void {
    const current = this.pending.get(bookmarkId) ?? this.fromState(bookmarkId);
    this.pending.set(bookmarkId, { n: current.n + 1, last: this.now() });
    this.schedule();
  }

  private fromState(bookmarkId: string): UsageCounter {
    const stored = this.opts.getState().uses[usageId(bookmarkId, this.opts.deviceId)];
    return { n: stored?.n ?? 0, last: stored?.last ?? 0 };
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => void this.flush(), this.delayMs);
  }

  /**
   * Vuelca lo pendiente. Idempotente: sin nada pendiente no hace nada.
   *
   * Conviene llamarla también al ocultarse la pestaña — si no, los clicks de la
   * última ventana se pierden al cerrar el navegador.
   */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending.size === 0) return;

    // Se vacía ANTES de persistir: si llegan clicks mientras se escribe, van a
    // la tanda siguiente en vez de perderse o contarse dos veces.
    const batch = [...this.pending.entries()];
    this.pending.clear();

    for (const [bookmarkId, counter] of batch) {
      await this.opts.flush(bookmarkId, counter);
    }
  }

  /** Cuántos bookmarks esperan volcado. Para tests y diagnóstico. */
  get pendingCount(): number {
    return this.pending.size;
  }
}
