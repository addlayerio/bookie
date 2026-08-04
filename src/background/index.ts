/**
 * Service worker. Deliberadamente vacío.
 *
 * El sync corre en la new tab (ver sync/manager.ts), no acá. Razones:
 *
 *  - En MV3 el worker se muere a los ~30s de inactividad: no hay "proceso de
 *    fondo" persistente, solo despertares por alarma.
 *  - Sincronizar desde los dos lados duplicaría la concurrencia sobre
 *    IndexedDB y sobre el archivo propio en Drive, a cambio de poco: la new tab
 *    se abre con cada Ctrl+T, que dispara más seguido que cualquier alarma.
 *
 * Si algún día hace falta sincronizar con el navegador abierto pero sin abrir
 * pestañas, va acá — y entonces sí hay que agregar un lease en `meta` para que
 * las dos pasadas no se pisen.
 */

export {};
