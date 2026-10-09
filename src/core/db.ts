import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { Clock, newDeviceId } from './clock';
import { canApplyIncremental, fold, foldAll } from './fold';
import { emptyState, type Op, type State } from './types';

const DB_NAME = 'bookie';
const DB_VERSION = 1;
const STATE_KEY = 'current';
const PENDING_USAGE_KEY = 'pendingUsage';
const RETIRED_NOTICE_KEY = 'notice:retired';

/** Clicks contabilizados que todavía no se convirtieron en ops. */
export type PendingUsage = Record<string, { n: number; last: number }>;

interface BookieDB extends DBSchema {
  /** Log append-only. Fuente de verdad. */
  oplog: { key: string; value: Op; indexes: { ts: number } };
  /** Estado materializado. Vista derivada: se puede tirar y reconstruir. */
  state: { key: string; value: State };
  /** deviceId, último ts del reloj, y más adelante los cursores de Drive. */
  meta: { key: string; value: unknown };
}

/**
 * Persistencia local. IndexedDB es el único store: el oplog es la fuente de
 * verdad y `state` es una vista materializada para que el new tab no tenga que
 * plegar el log en cada Ctrl+T.
 *
 * Todavía no habla con Drive. Cuando lo haga, el sync solo agrega dos cosas:
 * subir las ops propias y llamar a `ingest()` con las ajenas.
 */
export class Store {
  private constructor(
    private readonly db: IDBPDatabase<BookieDB>,
    readonly deviceId: string,
    readonly clock: Clock,
    private state: State,
  ) {}

  static async open(): Promise<Store> {
    const db = await openDB<BookieDB>(DB_NAME, DB_VERSION, {
      upgrade(database) {
        const oplog = database.createObjectStore('oplog', { keyPath: 'id' });
        oplog.createIndex('ts', 'ts');
        database.createObjectStore('state');
        database.createObjectStore('meta');
      },
    });

    let deviceId = (await db.get('meta', 'deviceId')) as string | undefined;
    if (!deviceId) {
      deviceId = newDeviceId();
      await db.put('meta', deviceId, 'deviceId');
    }

    const lastTs = ((await db.get('meta', 'lastTs')) as number | undefined) ?? 0;
    const state = (await db.get('state', STATE_KEY)) ?? emptyState();

    return new Store(db, deviceId, new Clock(lastTs), state);
  }

  /** Estado actual en memoria. Síncrono a propósito: es el hot path del new tab. */
  getState(): State {
    return this.state;
  }

  /**
   * Suma un click al contador pendiente de un bookmark.
   *
   * Es local y deliberadamente NO genera una op: se llama en el momento del
   * click, justo antes de navegar, así que tiene que ser una sola escritura
   * corta. Lo pendiente se convierte en ops al abrir la próxima pestaña, con
   * `takePendingUsage`.
   *
   * Esto reemplaza a un debounce en memoria que no podía funcionar: al hacer
   * click el documento se destruye por la navegación, y con él cualquier
   * temporizador o volcado diferido.
   */
  async bumpPendingUsage(bookmarkId: string, at: number): Promise<void> {
    const tx = this.db.transaction('meta', 'readwrite');
    const pending = ((await tx.store.get(PENDING_USAGE_KEY)) ?? {}) as PendingUsage;
    const current = pending[bookmarkId] ?? { n: 0, last: 0 };
    pending[bookmarkId] = { n: current.n + 1, last: Math.max(current.last, at) };
    void tx.store.put(pending, PENDING_USAGE_KEY);
    await tx.done;
  }

  /** Devuelve lo acumulado y lo vacía, en una sola transacción. */
  async takePendingUsage(): Promise<PendingUsage> {
    const tx = this.db.transaction('meta', 'readwrite');
    const pending = ((await tx.store.get(PENDING_USAGE_KEY)) ?? {}) as PendingUsage;
    void tx.store.delete(PENDING_USAGE_KEY);
    await tx.done;
    return pending;
  }

  /** Clave-valor libre. Lo usa el sync para sus cursores. */
  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await this.db.get('meta', key)) as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    await this.db.put('meta', value, key);
  }

  async allOps(): Promise<Op[]> {
    return this.db.getAll('oplog');
  }

  /** Ops propias con `ts` mayor al dado. Es lo que se le subirá a Drive. */
  async ownOpsSince(ts: number): Promise<Op[]> {
    const ops = await this.db.getAll('oplog');
    return ops.filter((op) => op.dev === this.deviceId && op.ts > ts);
  }

  /** Aplica una mutación local: la persiste y actualiza el estado. */
  async apply(op: Op): Promise<State> {
    return this.ingest([op]);
  }

  /**
   * Incorpora ops (propias o de otra máquina) y devuelve el estado nuevo.
   *
   * Es idempotente: las ops ya conocidas se descartan por id, así que reprocesar
   * un archivo entero de Drive no cambia nada.
   */
  async ingest(incoming: Op[]): Promise<State> {
    if (incoming.length === 0) return this.state;

    const tx = this.db.transaction('oplog', 'readwrite');
    const fresh: Op[] = [];
    for (const op of incoming) {
      if (await tx.store.get(op.id)) continue;
      fresh.push(op);
      void tx.store.put(op);
    }
    await tx.done;

    if (fresh.length === 0) return this.state;

    // Adelantar el reloj al ver ops remotas, para no generar ops que se
    // ordenen antes de cambios que ya vimos.
    for (const op of fresh) this.clock.observe(op.ts);

    this.state = canApplyIncremental(this.state, fresh)
      ? fold(this.state, fresh)
      : // Llegó algo viejo (máquina que estuvo offline): aplicarlo encima
        // pisaría valores más nuevos, así que replegamos todo. Con este
        // volumen son milisegundos.
        foldAll(await this.allOps());

    await this.persist();
    return this.state;
  }

  private async persist(): Promise<void> {
    const tx = this.db.transaction(['state', 'meta'], 'readwrite');
    void tx.objectStore('state').put(this.state, STATE_KEY);
    void tx.objectStore('meta').put(this.clock.lastTs, 'lastTs');
    await tx.done;
  }

  /**
   * Deja las ops de una máquina exactamente como `ops`: agrega las nuevas y
   * borra las que ya no están.
   *
   * Es lo que hace visible la compactación de otra máquina. `ingest` solo
   * agrega, así que sin esto lo que ella quitó de su archivo seguiría vivo acá
   * para siempre. Después se repliega entero: el camino incremental supone un
   * log que solo crece.
   */
  async replaceOps(deviceId: string, ops: Op[]): Promise<State> {
    const keep = new Set(ops.map((op) => op.id));
    const tx = this.db.transaction('oplog', 'readwrite');
    for (const op of await tx.store.getAll()) {
      if (op.dev === deviceId && !keep.has(op.id)) void tx.store.delete(op.id);
    }
    for (const op of ops) void tx.store.put(op);
    await tx.done;

    for (const op of ops) this.clock.observe(op.ts);
    this.state = foldAll(await this.allOps());
    await this.persist();
    return this.state;
  }

  /**
   * Borra TODO lo local, identidad incluida.
   *
   * Solo para una máquina que encontró que otra la dio de baja: su log ya no es
   * confiable para las demás, así que arranca de cero con un `deviceId` nuevo y
   * se reconstruye desde Drive. Deja una marca para avisarle al usuario por qué.
   */
  async wipeAfterRetirement(): Promise<void> {
    const tx = this.db.transaction(['oplog', 'state', 'meta'], 'readwrite');
    void tx.objectStore('oplog').clear();
    void tx.objectStore('state').clear();
    void tx.objectStore('meta').clear();
    void tx.objectStore('meta').put(true, RETIRED_NOTICE_KEY);
    await tx.done;
  }

  /** Devuelve y borra la marca de `wipeAfterRetirement`. */
  async takeRetiredNotice(): Promise<boolean> {
    const notice = (await this.db.get('meta', RETIRED_NOTICE_KEY)) === true;
    if (notice) await this.db.delete('meta', RETIRED_NOTICE_KEY);
    return notice;
  }

  /** Tira el estado materializado y lo reconstruye desde el log. Para debug y recovery. */
  async rebuild(): Promise<State> {
    this.state = foldAll(await this.allOps());
    await this.persist();
    return this.state;
  }

  close(): void {
    this.db.close();
  }
}
