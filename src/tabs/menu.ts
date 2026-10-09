import { suspendTab, type TabLike } from './park';
import { isSavable, setSaveTarget } from './save';

/**
 * Menú contextual y atajos de teclado: "Guardar en Bookie…" y "Suspender en
 * Bookie".
 *
 * Chrome no deja que una extensión agregue opciones al menú de la PESTAÑA (el
 * clic derecho sobre la barra de pestañas): no existe ese contexto en la API.
 * Por eso van en el clic derecho sobre la página, sobre un link y sobre el
 * ícono de la extensión.
 */

export const MENU_SAVE = 'bookie-save';
export const MENU_SUSPEND = 'bookie-suspend';
/** Atajo de "Suspender". El de "Guardar" es `_execute_action`, que abre el popup solo. */
export const COMMAND_SUSPEND = 'suspend-tab';

/** Se llama al instalar o actualizar: los menús persisten entre reinicios del worker. */
export async function registerMenus(): Promise<void> {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: MENU_SAVE,
    title: 'Guardar en Bookie…',
    contexts: ['page', 'link'],
  });
  chrome.contextMenus.create({
    id: MENU_SUSPEND,
    title: 'Suspender en Bookie',
    contexts: ['page', 'action'],
  });
}

export interface MenuClick {
  menuItemId: string | number;
  linkUrl?: string;
  selectionText?: string;
}

export async function onMenuClick(info: MenuClick, tab: TabLike | undefined): Promise<void> {
  if (info.menuItemId === MENU_SUSPEND) {
    if (tab) await suspendTab(tab);
    return;
  }
  if (info.menuItemId !== MENU_SAVE) return;

  // Sobre un link se guarda el link, no la página donde está. La API no da el
  // texto del link: si no hay nada seleccionado, el título arranca vacío y el
  // popup propone la URL, que el usuario edita.
  const url = info.linkUrl ?? tab?.url;
  if (!isSavable(url)) return;
  const title = info.linkUrl ? (info.selectionText ?? '') : (tab?.title ?? '');
  await setSaveTarget({ url, title, at: Date.now() });
  await openSaveDialog();
}

export async function onCommand(command: string, tab: TabLike | undefined): Promise<void> {
  if (command === COMMAND_SUSPEND && tab) await suspendTab(tab);
}

/**
 * Abre el popup de guardar.
 *
 * `action.openPopup` desde un menú contextual no anda en todas las versiones
 * de Chrome. Si falla, el mismo formulario se abre en una ventanita.
 */
async function openSaveDialog(): Promise<void> {
  try {
    await chrome.action.openPopup();
  } catch {
    await chrome.windows.create({
      url: chrome.runtime.getURL('src/popup/index.html'),
      type: 'popup',
      width: 380,
      height: 380,
      focused: true,
    });
  }
}
