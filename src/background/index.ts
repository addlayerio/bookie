import { parkIdleTabs } from '../tabs/park';

/**
 * Service worker. Solo estaciona pestañas inactivas.
 *
 * El sync corre en la new tab (ver sync/manager.ts), no acá. Razones:
 *
 *  - En MV3 el worker se muere a los ~30s de inactividad: no hay "proceso de
 *    fondo" persistente, solo despertares por alarma.
 *  - Sincronizar desde los dos lados duplicaría la concurrencia sobre
 *    IndexedDB y sobre el archivo propio en Drive, a cambio de poco: la new tab
 *    se abre con cada Ctrl+T, que dispara más seguido que cualquier alarma.
 *
 * Estacionar, en cambio, SÍ tiene que pasar con la new tab cerrada: el punto es
 * que las pestañas se ordenen solas. Pero el worker no toca el oplog: deja cada
 * tanda en `chrome.storage.local` y la new tab la convierte en ops (ver
 * tabs/park.ts, que explica por qué).
 */

const ALARM = 'park-idle-tabs';

/**
 * Cada minuto alcanza: el umbral mínimo configurable es de 15 minutos, así que
 * una pestaña se estaciona como mucho un minuto después de lo pedido.
 */
async function ensureAlarm(): Promise<void> {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(() => void ensureAlarm());
chrome.runtime.onStartup.addListener(() => void ensureAlarm());

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM) return;
  parkIdleTabs().catch((error) => console.warn('[bookie] no se pudieron estacionar pestañas', error));
});
