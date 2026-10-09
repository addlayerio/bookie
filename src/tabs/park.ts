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

/** Tiempos que se ofrecen directo. Cualquier otro se elige con "Otro tiempo…". */
export const IDLE_CHOICES = [
  { minutes: 30, label: '30 minutos' },
  { minutes: 60, label: '1 hora' },
  { minutes: 120, label: '2 horas' },
  { minutes: 240, label: '4 horas' },
  { minutes: 480, label: '8 horas' },
  { minutes: 1440, label: '1 día' },
] as const;

export const IDLE_UNITS = [
  { minutes: 1, label: 'minutos' },
  { minutes: 60, label: 'horas' },
  { minutes: 1440, label: 'días' },
] as const;

/**
 * Piso del tiempo configurable. Por debajo, una pestaña en la que se está
 * leyendo en otra ventana se cerraría mientras se la usa.
 */
export const MIN_IDLE_MINUTES = 5;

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
  /**
   * Posición de la primera pestaña dentro de su tanda. Distinto de 0 cuando la
   * tanda se va armando de a una (ver `suspendTab`): sin esto, la segunda
   * pestaña suspendida pisaría el id de la primera.
   */
  offset?: number;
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
  // La clave lleva el offset: dos entregas de la misma tanda pueden estar en
  // cola a la vez, y con la misma clave la segunda borraría a la primera.
  await chrome.storage.local.set({ [`${BATCH_PREFIX}${batch.id}:${batch.offset ?? 0}`]: batch });
}

/** Devuelve las tandas pendientes y las saca de la cola. */
export async function takeBatches(): Promise<ParkBatch[]> {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((key) => key.startsWith(BATCH_PREFIX));
  if (keys.length === 0) return [];
  const batches = keys
    .map((key) => all[key] as ParkBatch)
    .sort((a, b) => a.at - b.at || (a.offset ?? 0) - (b.offset ?? 0));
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

/** Cuánto dura abierta la tanda de las suspensiones manuales. */
export const SUSPEND_GROUP_MS = 30 * 60_000;
const SUSPEND_GROUP_KEY = 'bookie:suspendGroup';

/**
 * Suspende UNA pestaña a pedido del usuario (menú o atajo).
 *
 * A diferencia del automático, no se protegen la activa, las fijadas ni las que
 * suenan: si el usuario la eligió, es esa. Solo se exige que sea una página web,
 * porque una página interna de Chrome no se puede volver a abrir desde un link.
 *
 * Mientras no pase media hora desde la última suspensión, todas van a la misma
 * tanda: de a una por vez, cada una abriría su propio grupo de "1 pestaña" y el
 * tablero se llenaría de encabezados.
 */
export async function suspendTab(tab: TabLike, now = Date.now()): Promise<boolean> {
  if (tab.id === undefined || !tab.url || !/^https?:\/\//.test(tab.url)) return false;

  const stored = (await chrome.storage.local.get(SUSPEND_GROUP_KEY))[SUSPEND_GROUP_KEY] as
    | { id: string; at: number; next: number }
    | undefined;
  const open = stored && now - stored.at < SUSPEND_GROUP_MS;
  const fresh = makeBatch([tab], now);
  const batch: ParkBatch = open ? { ...fresh, id: stored.id, offset: stored.next } : fresh;

  await chrome.storage.local.set({
    [SUSPEND_GROUP_KEY]: { id: batch.id, at: now, next: (batch.offset ?? 0) + 1 },
  });
  await queueBatch(batch);
  await chrome.tabs.remove(tab.id);
  return true;
}

// --- Restauraciones desde el popup ---

const DISMISS_PREFIX = 'bookie:dismiss:';

/**
 * Anota que una pestaña suspendida se reabrió desde el popup.
 *
 * El popup no escribe el oplog (ver tabs/save.ts): deja el pedido y la pestaña
 * nueva lo convierte en `del`. La clave es el id de la entidad, así que anotar
 * dos veces la misma es inofensivo.
 */
export async function queueDismiss(tabId: string): Promise<void> {
  await chrome.storage.local.set({ [DISMISS_PREFIX + tabId]: Date.now() });
}

/**
 * Las anotadas que todavía no se aplicaron, sin sacarlas de la cola. El popup
 * las oculta: sin esto, una pestaña recién reabierta seguiría en la lista hasta
 * que se abra una pestaña nueva.
 */
export async function pendingDismissals(): Promise<Set<string>> {
  const all = await chrome.storage.local.get(null);
  return new Set(
    Object.keys(all)
      .filter((key) => key.startsWith(DISMISS_PREFIX))
      .map((key) => key.slice(DISMISS_PREFIX.length)),
  );
}

export async function takeDismissals(): Promise<string[]> {
  const ids = [...(await pendingDismissals())];
  if (ids.length > 0) await chrome.storage.local.remove(ids.map((id) => DISMISS_PREFIX + id));
  return ids;
}

export function hasNewDismiss(changes: Record<string, chrome.storage.StorageChange>): boolean {
  return Object.entries(changes).some(([key, change]) => key.startsWith(DISMISS_PREFIX) && change.newValue);
}
