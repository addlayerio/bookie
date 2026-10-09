import type { Board, Category } from '../core/types';

/**
 * Formulario del popup "Guardar en Bookie": título, tablero y panel.
 *
 * Es solo DOM, sin chrome.* ni IndexedDB, para poder probarlo en jsdom. El
 * cableado con el navegador vive en popup/main.ts.
 */

export interface SaveFormOptions {
  page: { url: string; title: string };
  /** Tableros con al menos un panel donde guardar (ver `bookmarkTargets`). */
  targets: { board: Board; panels: Category[] }[];
  /** Panel elegido la última vez, para proponerlo de nuevo. */
  lastCatId: string | null;
  onSave(title: string, catId: string): void;
  onCancel(): void;
  /** Abre Bookie para crear un panel, cuando no hay ninguno. */
  onOpenBookie(): void;
}

export function renderSaveForm(host: HTMLElement, opts: SaveFormOptions): void {
  const form = document.createElement('form');
  form.className = 'dlg-form popup-form';

  const heading = document.createElement('h1');
  heading.className = 'dlg-title';
  heading.textContent = 'Guardar en Bookie';
  form.append(heading);

  if (opts.targets.length === 0) {
    form.append(message('Todavía no tenés ningún panel donde guardar. Creá uno en Bookie y volvé a intentar.'));
    form.append(actions([button('Cerrar', 'btn', opts.onCancel), button('Abrir Bookie', 'btn btn--primary', opts.onOpenBookie)]));
    host.replaceChildren(form);
    return;
  }

  const title = document.createElement('input');
  title.className = 'dlg-input';
  title.name = 'title';
  title.required = true;
  title.value = opts.page.title || opts.page.url;

  const url = document.createElement('p');
  url.className = 'popup-url';
  url.textContent = opts.page.url;

  const board = select('board');
  const panel = select('panel');

  const initial =
    opts.targets.find((t) => t.panels.some((p) => p.id === opts.lastCatId)) ?? opts.targets[0]!;
  for (const target of opts.targets) {
    board.append(option(target.board.id, target.board.title || 'Sin título'));
  }
  board.value = initial.board.id;

  const fillPanels = (boardId: string, preferred: string | null): void => {
    const target = opts.targets.find((t) => t.board.id === boardId)!;
    panel.replaceChildren(...target.panels.map((p) => option(p.id, p.title || 'Sin título')));
    panel.value = target.panels.some((p) => p.id === preferred) ? preferred! : target.panels[0]!.id;
  };
  fillPanels(initial.board.id, opts.lastCatId);
  board.addEventListener('change', () => fillPanels(board.value, null));

  form.append(field('Título', title), url, field('Tablero', board), field('Panel', panel));

  const cancel = button('Cancelar', 'btn', opts.onCancel);
  const save = button('Guardar', 'btn btn--primary');
  // `submit` y no `button`: Enter en el título tiene que guardar.
  save.type = 'submit';
  form.append(actions([cancel, save]));

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const value = title.value.trim();
    if (!value) return;
    save.disabled = true;
    opts.onSave(value, panel.value);
  });

  host.replaceChildren(form);
  title.select();
}

/** Mensaje en lugar del formulario: página no guardable, error, confirmación. */
export function renderMessage(host: HTMLElement, text: string, onClose: () => void): void {
  const box = document.createElement('div');
  box.className = 'dlg-form popup-form';
  box.append(message(text), actions([button('Cerrar', 'btn', onClose)]));
  host.replaceChildren(box);
}

function message(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'dlg-msg';
  p.textContent = text;
  return p;
}

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'dlg-field';
  const text = document.createElement('span');
  text.className = 'dlg-label';
  text.textContent = label;
  wrap.append(text, control);
  return wrap;
}

function select(name: string): HTMLSelectElement {
  const node = document.createElement('select');
  node.className = 'dlg-input';
  node.name = name;
  return node;
}

function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

function actions(buttons: HTMLButtonElement[]): HTMLElement {
  const footer = document.createElement('footer');
  footer.className = 'dlg-actions';
  footer.append(...buttons);
  return footer;
}

function button(label: string, className: string, onClick?: () => void): HTMLButtonElement {
  const node = document.createElement('button');
  // Explícito: dentro de un form el default es `submit` (ver test/dom.test.ts).
  node.type = 'button';
  node.className = className;
  node.textContent = label;
  if (onClick) node.addEventListener('click', onClick);
  return node;
}
