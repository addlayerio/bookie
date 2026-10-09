/**
 * Estacionamiento de pestañas: qué se cierra, cuándo, y cómo llega al oplog.
 *
 * Lo comparten el service worker (que estaciona solo, por inactividad) y la
 * pestaña nueva (que estaciona a pedido y es la única que escribe el oplog).
 *
 * POR QUÉ EL WORKER NO ESCRIBE EL OPLOG. La pestaña nueva tiene el estado en
 * memoria y lo persiste entero; si el worker agregara ops a IndexedDB por
 * debajo, la próxima escritura de la pestaña las taparía. En vez de eso el
 * worker deja cada tanda en `chrome.storage.local` y la pestaña nueva la
 * convierte en ops, igual que hace con los clicks pendientes (ver
 * `Store.bumpPendingUsage`).
 *
 * Cada tanda va en SU PROPIA clave: con una sola lista compartida, una tanda
 * escrita entre que la pestaña lee la lista y la borra se perdería.
 */

export interface TabSettings {
  /** Estacionar solas las pestañas que no se usan. */
  auto: boolean;
  /** Minutos sin usar a partir de los cuales una pestaña se estaciona. */
  idleMinutes: number;
  /** Sitios que nunca se estacionan (`mail.google.com`, `meet.google.com`…). */
  keep: string[];
}

/**
 * Apagado por defecto: que una actualización empiece a cerrar pestañas sin que
 * nadie lo haya pedido sería la peor sorpresa posible.
 */
export const DEFAULT_TAB_SETTINGS: TabSettings = { auto: false, idleMinutes: 120, keep: [] };

export const IDLE_CHOICES = [
  { minutes: 15, label: '15 minutos' },
  { minutes: 30, label: '30 minutos' },
  { minutes: 60, label: '1 hora' },
  { minutes: 120, label: '2 horas' },
  { minutes: 240, label: '4 horas' },
  { minutes: 480, label: '8 horas' },
  { minutes: 1440, label: '1 día' },
  { minutes: 4320, label: '3 días' },
] as const;

const SETTINGS_KEY = 'bookie:tabSettings';
const BATCH_PREFIX = 'bookie:park:';

/** Lo que importa de una pestaña. Coincide con `chrome.tabs.Tab`. */
export interface TabLike {
  id?: number;
  url?: string;
  title?: string;
  active: boolean;
  pinned: boolean;
  audible?: boolean;
  status?: string;
  /** Último acceso, en ms. Chrome 121+. */
  lastAccessed?: number;
}

/**
 * ¿Esta pestaña se puede estacionar?
 *
 * Nunca se tocan: la activa de cada ventana, las fijadas, las que suenan, las
 * que todavía cargan, las que no son web (chrome://, la propia extensión) y
 * los sitios de la lista `keep`. Cerrar una pestaña pierde lo que no está en la
 * URL —un formulario a medio llenar, una llamada—, así que ante la duda no.
 *
 * `ignoreIdle` es para el "estacionar ahora": ahí manda el usuario, no el reloj.
 */
export function parkable(
  tab: TabLike,
  settings: TabSettings,
  now: number,
  { ignoreIdle = false }: { ignoreIdle?: boolean } = {},
): boolean {
  if (tab.active || tab.pinned || tab.audible || tab.status === 'loading') return false;
  if (!tab.url || !/^https?:\/\//.test(tab.url)) return false;
  if (isKept(tab.url, settings.keep)) return false;
  if (ignoreIdle) return true;
  if (typeof tab.lastAccessed !== 'number') return false;
  return now - tab.lastAccessed >= settings.idleMinutes * 60_000;
}

/** El host coincide con un sitio de la lista o es un subdominio suyo. */
function isKept(url: string, keep: string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return false;
  }
  return keep.some((site) => {
    const s = normalizeSite(site);
    return s !== '' && (host === s || host.endsWith(`.${s}`));
  });
}

/** Acepta lo que la gente escribe: `https://www.github.com/x` vale como `github.com`. */
export function normalizeSite(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (!value) return '';
  try {
    return new URL(/^[a-z]+:\/\//.test(value) ? value : `https://${value}`).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Pestañas que se cerraron juntas, esperando convertirse en ops. */
export interface ParkBatch {
  id: string;
  at: number;
  tabs: { url: string; title: string }[];
}

export function makeBatch(tabs: TabLike[], at: number): ParkBatch {
  const random = Math.floor(Math.random() * 36 ** 4).toString(36);
  return {
    id: `${at.toString(36)}${random}`,
    at,
    tabs: tabs.map((t) => ({ url: t.url ?? '', title: t.title || t.url || '' })),
  };
}

/**
 * Id de entidad de cada pestaña de una tanda.
 *
 * Determinístico a propósito: si dos pestañas nuevas abiertas a la vez procesan
 * la misma tanda, escriben la MISMA entidad y no aparece duplicada. La posición
 * va al final para que ordenar por id reconstruya el orden original.
 */
export function tabEntityId(batchId: string, index: number): string {
  return `tab_${batchId}_${index}`;
}

// --- chrome.storage ---

export async function loadTabSettings(): Promise<TabSettings> {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_TAB_SETTINGS, ...(data[SETTINGS_KEY] as Partial<TabSettings> | undefined) };
}

export async function saveTabSettings(settings: TabSettings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function queueBatch(batch: ParkBatch): Promise<void> {
  await chrome.storage.local.set({ [BATCH_PREFIX + batch.id]: batch });
}

/** Devuelve las tandas pendientes y las saca de la cola. */
export async function takeBatches(): Promise<ParkBatch[]> {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((key) => key.startsWith(BATCH_PREFIX));
  if (keys.length === 0) return [];
  const batches = keys.map((key) => all[key] as ParkBatch).sort((a, b) => a.at - b.at);
  await chrome.storage.local.remove(keys);
  return batches;
}

/** ¿Este cambio de `chrome.storage` trae tandas nuevas? */
export function hasNewBatch(changes: Record<string, chrome.storage.StorageChange>): boolean {
  return Object.entries(changes).some(([key, change]) => key.startsWith(BATCH_PREFIX) && change.newValue);
}

/**
 * Estaciona las pestañas que llevan más de `idleMinutes` sin usarse.
 *
 * Primero encola y DESPUÉS cierra: si el worker muere entre las dos cosas, lo
 * peor que pasa es una pestaña abierta que además figura estacionada. Al revés,
 * se perdería.
 */
export async function parkIdleTabs(now = Date.now()): Promise<number> {
  const settings = await loadTabSettings();
  if (!settings.auto) return 0;

  const victims = (await chrome.tabs.query({})).filter((tab) => parkable(tab, settings, now));
  if (victims.length === 0) return 0;

  await queueBatch(makeBatch(victims, now));
  await chrome.tabs.remove(victims.flatMap((tab) => (tab.id === undefined ? [] : [tab.id])));
  return victims.length;
}
