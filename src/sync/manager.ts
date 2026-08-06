import * as auth from './auth';
import { GoogleDrive } from './drive';
import { META_LAST_SYNC, syncOnce, type SyncResult, type SyncStore } from './engine';

/**
 * Orquesta el sync: decide cuándo correrlo y expone el estado a la UI.
 *
 * La sincronización corre desde la new tab, no desde el service worker. En MV3
 * el worker se muere a los ~30s y correr los dos en paralelo duplicaría la
 * superficie de concurrencia sobre IndexedDB sin ganar nada: la new tab se abre
 * con cada Ctrl+T, que es un disparador más frecuente que cualquier alarma.
 */

export type SyncState =
  | 'not-configured'
  | 'unavailable'
  | 'disconnected'
  /** Ya autorizó en esta máquina, pero la sesión con Google caducó. */
  | 'expired'
  | 'idle'
  | 'syncing'
  | 'error';

export interface SyncStatus {
  state: SyncState;
  lastSync: number | null;
  lastError: string | null;
  lastResult: SyncResult | null;
}

/** Espera tras una mutación local antes de subir, para agrupar ráfagas. */
const PUSH_DEBOUNCE_MS = 3_000;
/** Chequeo periódico de cambios ajenos mientras la pestaña está abierta. */
const POLL_INTERVAL_MS = 5 * 60_000;

export class SyncManager {
  private status: SyncStatus = {
    state: 'disconnected',
    lastSync: null,
    lastError: null,
    lastResult: null,
  };
  private listeners = new Set<(status: SyncStatus) => void>();
  private drive = new GoogleDrive();
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;

  constructor(private readonly store: SyncStore) {}

  getStatus(): SyncStatus {
    return this.status;
  }

  onChange(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Arranca: resuelve el estado inicial, sincroniza y programa el polling. */
  async start(): Promise<void> {
    this.store
      .getMeta<number>(META_LAST_SYNC)
      .then((ts) => this.patch({ lastSync: ts ?? null }))
      .catch(() => undefined);

    if (!auth.isAvailable()) return this.patch({ state: 'unavailable' });
    if (!auth.isConfigured()) return this.patch({ state: 'not-configured' });

    const token = await auth.getToken(false).catch(() => null);
    if (!token) {
      // El token de acceso vive una hora y el flujo implícito no da refresh
      // token, así que al día siguiente SIEMPRE se pasa por la renovación
      // silenciosa. Cuando esa falla, hay que decir por qué y distinguir el
      // caso de quien nunca conectó: no es lo mismo "configurá esto" que
      // "volvé a autorizar, caducó".
      const everConnected = await auth.hasEverConnected().catch(() => false);
      return this.patch({
        state: everConnected ? 'expired' : 'disconnected',
        lastError: everConnected ? auth.lastAuthFailure() : null,
      });
    }

    this.patch({ state: 'idle' });
    void this.run();
    setInterval(() => void this.run(), POLL_INTERVAL_MS);
  }

  /** Pide autorización al usuario. Solo desde un gesto suyo: abre un popup. */
  async connect(): Promise<void> {
    try {
      const token = await auth.getToken(true);
      if (!token) return this.patch({ state: 'disconnected' });
      this.patch({ state: 'idle', lastError: null });
      await this.run();
    } catch (error) {
      this.patch({
        state: error instanceof auth.AuthError && error.kind === 'not-configured'
          ? 'not-configured'
          : 'error',
        lastError: describe(error),
      });
    }
  }

  async disconnect(): Promise<void> {
    await auth.disconnect();
    this.patch({ state: 'disconnected', lastError: null, lastResult: null });
  }

  /** Sincroniza tras una mutación local, agrupando ráfagas de cambios. */
  schedulePush(): void {
    if (!canSync(this.status.state)) return;
    if (this.debounce) clearTimeout(this.debounce);
    // Nota: al estar 'expired' no se programa nada. Las ops quedan en el log
    // local y suben enteras cuando el usuario reconecta — el oplog es la razón
    // por la que perder la sesión unos días no pierde ningún cambio.
    this.debounce = setTimeout(() => void this.run(), PUSH_DEBOUNCE_MS);
  }

  /**
   * Una pasada de sync. Nunca corre dos en paralelo: la segunda se engancha a
   * la primera. Dos pasadas concurrentes escribirían el mismo archivo remoto
   * con cursores desincronizados.
   */
  async run(): Promise<void> {
    if (this.running) return this.running;
    if (!canSync(this.status.state)) return;

    this.patch({ state: 'syncing' });
    this.running = (async () => {
      try {
        const result = await syncOnce(this.store, this.drive);
        const at = Date.now();
        await this.store.setMeta(META_LAST_SYNC, at);
        this.patch({ state: 'idle', lastSync: at, lastError: null, lastResult: result });
      } catch (error) {
        // Un 401 acá significa que la sesión dejó de valer a mitad de camino:
        // token vencido sin renovación posible, o acceso revocado desde la
        // cuenta de Google. Se trata igual que al arrancar, para no mostrar dos
        // mensajes distintos ante la misma situación.
        const denied = error instanceof Error && /\b401\b|Sin autorizar/.test(error.message);
        if (denied) {
          const everConnected = await auth.hasEverConnected().catch(() => false);
          this.patch({
            state: everConnected ? 'expired' : 'disconnected',
            lastError: everConnected ? auth.lastAuthFailure() : null,
          });
        } else {
          this.patch({ state: 'error', lastError: describe(error) });
        }
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private patch(next: Partial<SyncStatus>): void {
    this.status = { ...this.status, ...next };
    for (const listener of this.listeners) listener(this.status);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Estados desde los que tiene sentido intentar una pasada.
 *
 * `expired` queda afuera igual que `disconnected`: sin sesión válida, cada
 * intento dispararía una renovación silenciosa que ya sabemos que falla.
 */
function canSync(state: SyncState): boolean {
  return state === 'idle' || state === 'syncing' || state === 'error';
}
