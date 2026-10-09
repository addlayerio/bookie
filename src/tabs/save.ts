/**
 * "Guardar en Bookie": el camino de una página desde el menú del navegador
 * hasta un panel.
 *
 * El popup NO escribe el oplog, por la misma razón que el worker no lo hace
 * (ver tabs/park.ts): la pestaña nueva tiene el estado en memoria y lo persiste
 * entero, así que una op escrita por debajo quedaría tapada. El popup deja el
 * pedido en `chrome.storage.local` y la pestaña nueva lo convierte en
 * bookmark, igual que con las tandas de pestañas.
 */

const SAVE_PREFIX = 'bookie:save:';
/** Página elegida desde el menú, para que el popup sepa qué guardar. */
const TARGET_KEY = 'bookie:saveTarget';
/**
 * Cuánto vale la página elegida desde el menú. Pasado eso, el popup se abrió por
 * otro camino (el ícono, el atajo) y corresponde la pestaña activa.
 */
const TARGET_TTL_MS = 30_000;

export interface SaveRequest {
  id: string;
  url: string;
  title: string;
  catId: string;
  at: number;
}

export interface SaveTarget {
  url: string;
  title: string;
  at: number;
}

export async function queueSave(request: Omit<SaveRequest, 'id'>): Promise<void> {
  const id = `${request.at.toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36)}`;
  await chrome.storage.local.set({ [SAVE_PREFIX + id]: { ...request, id } });
}

/** Devuelve los guardados pendientes y los saca de la cola. */
export async function takeSaves(): Promise<SaveRequest[]> {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((key) => key.startsWith(SAVE_PREFIX));
  if (keys.length === 0) return [];
  const saves = keys.map((key) => all[key] as SaveRequest).sort((a, b) => a.at - b.at);
  await chrome.storage.local.remove(keys);
  return saves;
}

export function hasNewSave(changes: Record<string, chrome.storage.StorageChange>): boolean {
  return Object.entries(changes).some(([key, change]) => key.startsWith(SAVE_PREFIX) && change.newValue);
}

/**
 * Anota qué página quiere guardar el usuario antes de abrir el popup.
 *
 * Hace falta porque el popup no recibe parámetros: abierto desde un link, la
 * pestaña activa NO es lo que hay que guardar. Va en `storage.session`, que se
 * borra al cerrar el navegador y no viaja a ningún lado.
 */
export async function setSaveTarget(target: SaveTarget): Promise<void> {
  await chrome.storage.session.set({ [TARGET_KEY]: target });
}

/** Toma la página anotada por el menú, si es reciente, y la consume. */
export async function takeSaveTarget(now = Date.now()): Promise<SaveTarget | null> {
  const target = (await chrome.storage.session.get(TARGET_KEY))[TARGET_KEY] as SaveTarget | undefined;
  if (!target) return null;
  await chrome.storage.session.remove(TARGET_KEY);
  return now - target.at <= TARGET_TTL_MS ? target : null;
}

/** Solo se guardan páginas web: un `chrome://` no se puede abrir desde un link. */
export function isSavable(url: string | undefined): url is string {
  return Boolean(url && /^https?:\/\//.test(url));
}
