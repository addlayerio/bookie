/**
 * Drag & drop con pointer events.
 *
 * No usa la API nativa de HTML5 drag-and-drop: esa da una imagen fantasma que
 * no se puede estilar bien, no reordena con animación y se comporta distinto en
 * cada plataforma. Con pointer events controlamos todo y funciona igual con
 * mouse, touch y lápiz.
 *
 * Es genérico: opera sobre atributos `data-*` del DOM, así que el mismo módulo
 * mueve bookmarks, categorías y tabs de board sin saber nada del dominio.
 *
 *   [data-drag-kind] [data-drag-id]                   → item arrastrable
 *   [data-drag-handle]                                → si existe dentro del item,
 *                                                       solo se arrastra desde ahí
 *   [data-drop-kind] [data-drop-id] [data-drop-axis]  → contenedor que acepta
 *   [data-no-drag]                                    → no inicia arrastre
 *
 * Solo se dropea en contenedores del mismo `kind` que el item.
 */

export interface DropResult {
  kind: string;
  id: string;
  /** Id del contenedor destino (categoría para bookmarks, board para categorías). */
  containerId: string;
  /** Índice de inserción dentro del destino, ya excluyendo al item movido. */
  index: number;
}

type Axis = 'x' | 'y' | 'grid';

const DRAG_THRESHOLD_PX = 4;
const AUTOSCROLL_EDGE_PX = 80;
const AUTOSCROLL_SPEED_PX = 14;

interface DragSession {
  kind: string;
  id: string;
  source: HTMLElement;
  ghost: HTMLElement;
  indicator: HTMLElement;
  offsetX: number;
  offsetY: number;
  target: { containerId: string; index: number } | null;
}

let session: DragSession | null = null;
/** Se consume en el `click` inmediato al soltar, para no navegar tras arrastrar. */
let suppressNextClick = false;

/**
 * Habilita el drag & drop en un contenedor raíz. Se llama una vez; los items
 * pueden aparecer y desaparecer libremente porque todo va por delegación.
 */
export function enableDragAndDrop(root: HTMLElement, onDrop: (result: DropResult) => void): void {
  root.addEventListener('pointerdown', (ev) => onPointerDown(ev, root, onDrop));

  // Los <a href> y los <img> son arrastrables NATIVAMENTE. Sin esto, al mover
  // el puntero sobre un bookmark el browser arranca su propio drag de link,
  // que dispara `pointercancel` y mata la sesión apenas empezada: el bookmark
  // simplemente no se arrastra. Acá no se usa la API nativa para nada, así que
  // se cancela de raíz en todo el árbol.
  root.addEventListener('dragstart', (ev) => ev.preventDefault());

  // Capture: hay que matar el click antes de que llegue al <a> del bookmark.
  root.addEventListener(
    'click',
    (ev) => {
      if (!suppressNextClick) return;
      suppressNextClick = false;
      ev.preventDefault();
      ev.stopPropagation();
    },
    true,
  );
}

function onPointerDown(ev: PointerEvent, root: HTMLElement, onDrop: (r: DropResult) => void): void {
  if (ev.button !== 0 || session) return;

  const target = ev.target as HTMLElement;
  // Un elemento con [data-no-drag] (botones de acción, inputs) no inicia arrastre.
  if (target.closest('[data-no-drag]')) return;

  const item = target.closest<HTMLElement>('[data-drag-kind]');
  if (!item) return;

  // Si el item define un asa, solo se arrastra desde ahí. Es lo que hace que un
  // panel de categoría se agarre del header y no desde cualquier punto muerto.
  const handle = item.querySelector<HTMLElement>(':scope > [data-drag-handle]');
  if (handle && !handle.contains(target)) return;

  const kind = item.dataset.dragKind!;
  const id = item.dataset.dragId!;
  const startX = ev.clientX;
  const startY = ev.clientY;

  const onMove = (move: PointerEvent): void => {
    if (!session) {
      const moved = Math.hypot(move.clientX - startX, move.clientY - startY);
      if (moved < DRAG_THRESHOLD_PX) return;
      session = startSession(item, kind, id, startX, startY);
      document.body.classList.add('is-dragging');
    }
    updateSession(move, root);
  };

  const onUp = (): void => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    if (!session) return;

    const result = session.target
      ? { kind: session.kind, id: session.id, ...session.target }
      : null;
    endSession();
    suppressNextClick = true;
    // Si no hubo drag real el click legítimo sigue vivo, así que se limpia solo.
    setTimeout(() => (suppressNextClick = false), 0);
    if (result) onDrop(result);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

function startSession(
  item: HTMLElement,
  kind: string,
  id: string,
  x: number,
  y: number,
): DragSession {
  const rect = item.getBoundingClientRect();

  const ghost = item.cloneNode(true) as HTMLElement;
  ghost.classList.add('drag-ghost');
  ghost.style.width = `${rect.width}px`;
  ghost.style.height = `${rect.height}px`;
  document.body.append(ghost);

  const indicator = document.createElement('div');
  indicator.className = 'drop-indicator';
  document.body.append(indicator);

  item.classList.add('is-dragging-source');

  return {
    kind,
    id,
    source: item,
    ghost,
    indicator,
    offsetX: x - rect.left,
    offsetY: y - rect.top,
    target: null,
  };
}

function updateSession(ev: PointerEvent, root: HTMLElement): void {
  if (!session) return;
  const s = session;

  s.ghost.style.transform = `translate(${ev.clientX - s.offsetX}px, ${ev.clientY - s.offsetY}px)`;
  autoScroll(ev, root);

  const container = findContainer(ev, s.kind);
  if (!container) {
    s.target = null;
    s.indicator.style.opacity = '0';
    return;
  }

  const axis = (container.dataset.dropAxis ?? 'y') as Axis;
  const siblings = [...container.querySelectorAll<HTMLElement>(`:scope > [data-drag-kind="${s.kind}"]`)]
    .filter((el) => el !== s.source);

  const index = insertionIndex(siblings, ev, axis);
  s.target = { containerId: container.dataset.dropId!, index };
  drawIndicator(s.indicator, container, siblings, index, axis);
}

/**
 * Contenedor bajo el puntero que acepte este `kind`.
 *
 * Usa `elementsFromPoint` en vez de `ev.target` porque el fantasma está debajo
 * del cursor y taparía todo — por eso también lleva `pointer-events: none`,
 * pero esto es defensa en profundidad para contenedores anidados.
 */
function findContainer(ev: PointerEvent, kind: string): HTMLElement | null {
  for (const el of document.elementsFromPoint(ev.clientX, ev.clientY)) {
    const container = (el as HTMLElement).closest<HTMLElement>(`[data-drop-kind="${kind}"]`);
    if (container) return container;
  }
  return null;
}

/** Índice donde caería el item, comparando el puntero contra el centro de cada hermano. */
function insertionIndex(siblings: HTMLElement[], ev: PointerEvent, axis: Axis): number {
  if (siblings.length === 0) return 0;

  if (axis === 'grid') {
    // En grilla comparamos distancia real al centro y decidimos por el lado.
    let best = 0;
    let bestDist = Infinity;
    siblings.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dist = Math.hypot(ev.clientX - cx, ev.clientY - cy);
      if (dist < bestDist) {
        bestDist = dist;
        best = ev.clientX > cx ? i + 1 : i;
      }
    });
    return best;
  }

  const pos = axis === 'x' ? ev.clientX : ev.clientY;
  for (let i = 0; i < siblings.length; i++) {
    const r = siblings[i]!.getBoundingClientRect();
    const mid = axis === 'x' ? r.left + r.width / 2 : r.top + r.height / 2;
    if (pos < mid) return i;
  }
  return siblings.length;
}

function drawIndicator(
  indicator: HTMLElement,
  container: HTMLElement,
  siblings: HTMLElement[],
  index: number,
  axis: Axis,
): void {
  const horizontal = axis === 'x' || axis === 'grid';
  const ref = siblings[index] ?? siblings[index - 1];
  const after = !siblings[index] && siblings.length > 0;
  const rect = (ref ?? container).getBoundingClientRect();

  indicator.style.opacity = '1';
  if (horizontal) {
    const x = ref ? (after ? rect.right : rect.left) : rect.left + 8;
    indicator.style.transform = `translate(${x - 1}px, ${rect.top}px)`;
    indicator.style.width = '2px';
    indicator.style.height = `${ref ? rect.height : 40}px`;
  } else {
    const y = ref ? (after ? rect.bottom : rect.top) : rect.top + 8;
    indicator.style.transform = `translate(${rect.left}px, ${y - 1}px)`;
    indicator.style.width = `${rect.width}px`;
    indicator.style.height = '2px';
  }
}

/** Desplaza la página cuando el puntero se acerca a un borde durante el arrastre. */
function autoScroll(ev: PointerEvent, root: HTMLElement): void {
  const scroller = root.closest('html') ?? document.documentElement;
  if (ev.clientY < AUTOSCROLL_EDGE_PX) {
    scroller.scrollTop -= AUTOSCROLL_SPEED_PX;
  } else if (window.innerHeight - ev.clientY < AUTOSCROLL_EDGE_PX) {
    scroller.scrollTop += AUTOSCROLL_SPEED_PX;
  }
}

function endSession(): void {
  if (!session) return;
  session.ghost.remove();
  session.indicator.remove();
  session.source.classList.remove('is-dragging-source');
  document.body.classList.remove('is-dragging');
  session = null;
}
