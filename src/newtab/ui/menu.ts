/** Menú contextual anclado a un elemento. Uno solo abierto a la vez. */

export interface MenuItem {
  label: string;
  /** Glifo corto; el proyecto no carga una librería de iconos. */
  icon?: string;
  /** Nombre de color del catálogo: muestra un punto en vez del glifo. */
  swatch?: string;
  danger?: boolean;
  onSelect: () => void;
}

let open: HTMLElement | null = null;

export function closeMenu(): void {
  open?.remove();
  open = null;
}

export function openMenu(anchor: HTMLElement, items: MenuItem[]): void {
  closeMenu();

  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');

  for (const item of items) {
    const btn = document.createElement('button');
    btn.className = `menu-item${item.danger ? ' menu-item--danger' : ''}`;
    btn.setAttribute('role', 'menuitem');
    btn.type = 'button';
    if (item.swatch) {
      const dot = document.createElement('span');
      dot.className = 'menu-swatch';
      dot.dataset.color = item.swatch;
      btn.append(dot);
    } else if (item.icon) {
      const icon = document.createElement('span');
      icon.className = 'menu-icon';
      icon.textContent = item.icon;
      btn.append(icon);
    }
    btn.append(document.createTextNode(item.label));
    btn.addEventListener('click', () => {
      closeMenu();
      item.onSelect();
    });
    menu.append(btn);
  }

  document.body.append(menu);
  open = menu;
  position(menu, anchor);

  // Se cierra con el próximo click en cualquier lado. `capture` para ganarle a
  // los handlers de la app, y en el próximo tick para no comerse este click.
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutside, { capture: true, once: true });
  }, 0);
  document.addEventListener('keydown', onKey);

  menu.querySelector<HTMLElement>('.menu-item')?.focus();
}

function onOutside(ev: PointerEvent): void {
  if (open?.contains(ev.target as Node)) return;
  closeMenu();
}

function onKey(ev: KeyboardEvent): void {
  if (!open) {
    document.removeEventListener('keydown', onKey);
    return;
  }
  if (ev.key === 'Escape') {
    closeMenu();
    document.removeEventListener('keydown', onKey);
  }
}

/** Ancla abajo-izquierda, replegando si se saldría de la ventana. */
function position(menu: HTMLElement, anchor: HTMLElement): void {
  const a = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const gap = 4;

  let left = a.left;
  let top = a.bottom + gap;
  if (left + m.width > window.innerWidth - 8) left = window.innerWidth - m.width - 8;
  if (top + m.height > window.innerHeight - 8) top = a.top - m.height - gap;

  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}
