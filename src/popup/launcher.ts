import { parkedTabs, searchBookmarks } from '../core/selectors';
import type { Bookmark, ParkedTab, State } from '../core/types';
import { faviconNode } from '../newtab/ui/view';

/**
 * Menú del ícono de Bookie: buscador, "Guardar esta página…", "Suspender esta
 * pestaña" y la lista de pestañas suspendidas.
 *
 * Sin texto en el buscador muestra las pestañas; al escribir, lo que coincide
 * en dos secciones: primero Pestañas, después Marcadores. Un solo buscador, sin
 * tener que elegir dónde buscar.
 *
 * Solo DOM, como popup/form.ts: el cableado con Chrome vive en popup/main.ts.
 */

export interface LauncherOptions {
  state: State;
  /** Pestañas ya reabiertas desde acá cuyo `del` todavía no se aplicó. */
  hidden: Set<string>;
  canSave: boolean;
  canSuspend: boolean;
  onSave(): void;
  onSuspend(): void;
  onOpenTab(tab: ParkedTab): void;
  onOpenBookmark(bookmark: Bookmark): void;
  onOpenBookie(): void;
}

/** Tope de marcadores en los resultados: el popup no es la pantalla de búsqueda. */
const MAX_BOOKMARKS = 30;

export function renderLauncher(host: HTMLElement, opts: LauncherOptions): void {
  const root = document.createElement('div');
  root.className = 'launcher';

  const search = document.createElement('input');
  search.type = 'search';
  search.name = 'q';
  search.className = 'dlg-input launcher-search';
  search.placeholder = 'Buscar pestañas y marcadores';
  search.autocomplete = 'off';

  const tools = document.createElement('div');
  tools.className = 'launcher-tools';
  tools.append(
    button('Guardar esta página…', 'btn btn--primary', opts.onSave, !opts.canSave),
    button('Suspender esta pestaña', 'btn', opts.onSuspend, !opts.canSuspend),
  );

  const list = document.createElement('div');
  list.className = 'launcher-list';

  const footer = document.createElement('footer');
  footer.className = 'launcher-foot';
  footer.append(button('Abrir Bookie', 'btn btn--tiny', opts.onOpenBookie));

  const tabs = parkedTabs(opts.state).filter((t) => !opts.hidden.has(t.id));

  /** Primer resultado visible, para abrirlo con Enter. */
  let first: (() => void) | null = null;

  const paint = (): void => {
    const q = search.value.trim().toLowerCase();
    const sections: HTMLElement[] = [];
    first = null;

    const tabHits = q ? tabs.filter((t) => matches(q, t.title, t.url)) : tabs;
    if (tabHits.length > 0 || !q) {
      sections.push(
        section(
          `Pestañas · ${tabHits.length}`,
          tabHits.map((tab) => row(tab.url, tab.title, hostOf(tab.url), 'launcher-row--tab', () => opts.onOpenTab(tab))),
          q ? '' : 'No hay pestañas suspendidas.',
        ),
      );
      if (tabHits[0]) first = () => opts.onOpenTab(tabHits[0]!);
    }

    if (q) {
      const bookmarks = searchBookmarks(opts.state, q).slice(0, MAX_BOOKMARKS);
      if (bookmarks.length > 0) {
        sections.push(
          section(
            `Marcadores · ${bookmarks.length}`,
            bookmarks.map((bm) => row(bm.url, bm.title, whereIs(opts.state, bm), 'launcher-row--bm', () => opts.onOpenBookmark(bm))),
            '',
          ),
        );
        first ??= () => opts.onOpenBookmark(bookmarks[0]!);
      }
      if (tabHits.length === 0 && bookmarks.length === 0) {
        sections.push(empty('Nada coincide con la búsqueda.'));
      }
    }

    list.replaceChildren(...sections);
  };

  search.addEventListener('input', paint);
  search.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && first) {
      ev.preventDefault();
      first();
    }
  });

  root.append(search, tools, list, footer);
  host.replaceChildren(root);
  paint();
  search.focus();
}

function matches(q: string, ...fields: string[]): boolean {
  return fields.some((f) => f.toLowerCase().includes(q));
}

function section(title: string, rows: HTMLElement[], emptyText: string): HTMLElement {
  const box = document.createElement('section');
  box.className = 'launcher-section';
  const head = document.createElement('h2');
  head.className = 'launcher-section-title';
  head.textContent = title;
  box.append(head);
  if (rows.length === 0 && emptyText) box.append(empty(emptyText));
  box.append(...rows);
  return box;
}

function row(url: string, title: string, detail: string, modifier: string, onOpen: () => void): HTMLElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = `launcher-row ${modifier}`;
  item.title = url;

  const label = document.createElement('span');
  label.className = 'launcher-row-title';
  label.textContent = title || url;

  const meta = document.createElement('span');
  meta.className = 'launcher-row-meta';
  meta.textContent = detail;

  item.append(faviconNode(url, title), label, meta);
  item.addEventListener('click', onOpen);
  return item;
}

function empty(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'empty';
  p.textContent = text;
  return p;
}

/** "Tablero › Panel" de un marcador, para distinguir dos con el mismo título. */
function whereIs(state: State, bm: Bookmark): string {
  const cat = state.cats[bm.catId];
  const board = cat ? state.boards[cat.boardId] : undefined;
  if (!cat || cat.deletedAt !== null || !board || board.deletedAt !== null) return 'Sin categoría';
  return `${board.title} › ${cat.title}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function button(label: string, className: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  node.textContent = label;
  node.disabled = disabled;
  node.addEventListener('click', onClick);
  return node;
}
