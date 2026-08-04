/**
 * Edición inline de un título: doble click y el texto se vuelve editable.
 *
 * Enter o blur confirman, Escape cancela. Es más directo que abrir un diálogo
 * para renombrar, que es la interacción que uno espera en un tablero.
 */
export function makeEditable(
  el: HTMLElement,
  current: string,
  onCommit: (value: string) => void,
): void {
  el.addEventListener('dblclick', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    startEditing(el, current, onCommit);
  });
}

export function startEditing(
  el: HTMLElement,
  current: string,
  onCommit: (value: string) => void,
): void {
  if (el.dataset.editing === 'true') return;
  el.dataset.editing = 'true';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'inline-input';
  input.value = current;
  // Sin esto el pointerdown del input inicia un arrastre del panel entero.
  input.dataset.noDrag = '';

  const previous = el.textContent ?? '';
  el.textContent = '';
  el.append(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (commit: boolean): void => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    input.remove();
    el.textContent = previous;
    delete el.dataset.editing;
    if (commit && value && value !== current) onCommit(value);
  };

  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') finish(true);
    if (ev.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}
