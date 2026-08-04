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
    if (!token) return this.patch({ state: 'disconnected' });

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
    if (this.status.state === 'disconnected' || this.status.state === 'not-configured') return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.run(), PUSH_DEBOUNCE_MS);
  }

  /**
   * Una pasada de sync. Nunca corre dos en paralelo: la segunda se engancha a
   * la primera. Dos pasadas concurrentes escribirían el mismo archivo remoto
   * con cursores desincronizados.
   */
  async run(): Promise<void> {
    if (this.running) return this.running;
    if (this.status.state === 'disconnected' || this.status.state === 'not-configured') return;

    this.patch({ state: 'syncing' });
    this.running = (async () => {
      try {
        const result = await syncOnce(this.store, this.drive);
        const at = Date.now();
        await this.store.setMeta(META_LAST_SYNC, at);
        this.patch({ state: 'idle', lastSync: at, lastError: null, lastResult: result });
      } catch (error) {
        // Un 401 acá significa que el usuario revocó el acceso desde su cuenta.
        const denied = error instanceof Error && /\b401\b|Sin autorizar/.test(error.message);
        this.patch({
          state: denied ? 'disconnected' : 'error',
          lastError: denied ? null : describe(error),
        });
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
