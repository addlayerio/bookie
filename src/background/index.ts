import { onCommand, onMenuClick, registerMenus } from '../tabs/menu';
import { parkIdleTabs } from '../tabs/park';

/**
 * Service worker. Estaciona pestañas inactivas y atiende el menú contextual
 * ("Guardar en Bookie…", "Suspender en Bookie") y los atajos de teclado.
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
 * Cada minuto alcanza: el umbral mínimo configurable es de 5 minutos (ver
 * `MIN_IDLE_MINUTES`), así que una pestaña se suspende como mucho un minuto
 * después de lo pedido.
 */
async function ensureAlarm(): Promise<void> {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void ensureAlarm();
  void registerMenus();
});
chrome.runtime.onStartup.addListener(() => void ensureAlarm());

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM) return;
  parkIdleTabs().catch((error) => console.warn('[bookie] no se pudieron estacionar pestañas', error));
});

// Los listeners van en el nivel superior: un worker que despierta por un click
// en el menú tiene que encontrarlos registrados en la primera vuelta.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  onMenuClick(info, tab).catch((error) => console.warn('[bookie] menú contextual', error));
});

chrome.commands.onCommand.addListener((command, tab) => {
  onCommand(command, tab).catch((error) => console.warn('[bookie] atajo', error));
});
