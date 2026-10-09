import { Store } from '../core/db';
import { bookmarkTargets } from '../core/selectors';
import { pendingDismissals, queueDismiss, suspendTab } from '../tabs/park';
import { isSavable, queueSave, takeSaveTarget, type SaveTarget } from '../tabs/save';
import { renderMessage, renderSaveForm } from './form';
import { renderLauncher } from './launcher';

/**
 * Popup de Bookie. Dos pantallas:
 *
 *  - El MENÚ (clic en el ícono, Alt+Shift+B): buscador, pestañas suspendidas,
 *    marcadores, y los botones de guardar y suspender.
 *  - El FORMULARIO de guardar: directo si se llegó desde "Guardar en Bookie…"
 *    del clic derecho, o desde el botón del menú.
 *
 * Lee IndexedDB pero NO escribe el oplog (ver tabs/save.ts): guardar, reabrir
 * una pestaña y contar aperturas quedan en cola para la pestaña nueva.
 */

/** Último panel elegido, para proponerlo la próxima vez. */
const LAST_CAT_KEY = 'bookie:lastSaveCat';

const host = document.getElementById('app') as HTMLElement;
const close = (): void => window.close();

async function start(): Promise<void> {
  const target = await takeSaveTarget();
  const store = await Store.open();

  if (target) {
    showSaveForm(store, target, close);
    return;
  }

  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  const page: SaveTarget | null = active?.url
    ? { url: active.url, title: active.title ?? '', at: Date.now() }
    : null;
  const savable = isSavable(page?.url);

  const showLauncher = async (): Promise<void> => {
    renderLauncher(host, {
      state: store.getState(),
      hidden: await pendingDismissals(),
      canSave: savable,
      canSuspend: savable,
      onSave: () => page && showSaveForm(store, page, () => void showLauncher()),
      onSuspend: () => void (active && suspendTab(active).then(close)),
      // El pedido se anota ANTES de abrir: al abrir una pestaña el popup se
      // cierra y con él este código, así que lo que viene después no corre.
      onOpenTab: (tab) => void queueDismiss(tab.id).then(() => openAndClose(tab.url)),
      onOpenBookmark: (bm) =>
        void store
          .bumpPendingUsage(bm.id, Date.now())
          .catch(() => undefined)
          .then(() => openAndClose(bm.url)),
      onOpenBookie: () => void chrome.tabs.create({}).then(close),
    });
  };
  await showLauncher();
}

function showSaveForm(store: Store, page: SaveTarget, onBack: () => void): void {
  if (!isSavable(page.url)) {
    renderMessage(host, 'Esta página no se puede guardar: solo se guardan páginas web.', onBack);
    return;
  }

  renderSaveForm(host, {
    page,
    targets: bookmarkTargets(store.getState()),
    lastCatId: readLastCat(),
    onCancel: onBack,
    onOpenBookie: () => void chrome.tabs.create({}).then(close),
    onSave: (title, catId) => {
      void (async () => {
        await queueSave({ url: page.url, title, catId, at: Date.now() });
        writeLastCat(catId);
        renderMessage(host, 'Guardado. Lo vas a ver en Bookie al abrir una pestaña nueva.', close);
        setTimeout(close, 900);
      })();
    },
  });
}

async function openAndClose(url: string): Promise<void> {
  await chrome.tabs.create({ url });
  close();
}

function readLastCat(): string | null {
  try {
    return localStorage.getItem(LAST_CAT_KEY);
  } catch {
    return null;
  }
}

function writeLastCat(catId: string): void {
  try {
    localStorage.setItem(LAST_CAT_KEY, catId);
  } catch {
    // Recordar el panel es una comodidad: si no se puede, se ofrece el primero.
  }
}

start().catch((error) => {
  console.error('[bookie] popup', error);
  renderMessage(host, 'No se pudo abrir Bookie. Probá de nuevo.', close);
});
