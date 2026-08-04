/**
 * Reloj monotónico e identidad de la máquina.
 *
 * No es un HLC completo, pero se queda con las dos propiedades que importan
 * para este volumen de cambios (unas decenas por día, no miles por segundo):
 *
 *  - `now()` nunca retrocede, aunque el sistema suspenda/reanude o NTP corrija
 *    el reloj hacia atrás.
 *  - `observe()` adelanta el reloj al ver ops remotas, así una máquina con el
 *    reloj atrasado no genera ops que se ordenen ANTES de cambios que ya vio.
 *    Sin esto, un reloj lento perdería siempre contra uno adelantado.
 */
export class Clock {
  private last: number;

  constructor(
    persistedLast = 0,
    /** Fuente de tiempo inyectable: los tests necesitan simular relojes desfasados. */
    private readonly wallClock: () => number = Date.now,
  ) {
    this.last = persistedLast;
  }

  /** Timestamp estrictamente mayor al anterior. Nunca devuelve dos veces lo mismo. */
  now(): number {
    const ts = Math.max(this.wallClock(), this.last + 1);
    this.last = ts;
    return ts;
  }

  /** Adelanta el reloj tras ver una op remota. Idempotente. */
  observe(ts: number): void {
    if (ts > this.last) this.last = ts;
  }

  /** Valor a persistir en `meta` para sobrevivir al reinicio del service worker. */
  get lastTs(): number {
    return this.last;
  }
}

/** Genera un id de máquina nuevo. Se guarda una sola vez y no cambia más. */
export function newDeviceId(): string {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Id de op: `<dev>-<ts en base36>`.
 *
 * No necesita aleatoriedad. `Clock.now()` es estrictamente creciente, así que
 * el par (máquina, ts) ya es único por construcción — y de paso los tests
 * quedan determinísticos.
 */
export function opId(dev: string, ts: number): string {
  return `${dev}-${ts.toString(36)}`;
}
