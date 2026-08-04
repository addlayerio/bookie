/**
 * Diálogos sobre el elemento nativo `<dialog>`: trae modal real, foco atrapado
 * y cierre con Escape sin escribir nada de eso a mano.
 */

export interface Field {
  name: string;
  label: string;
  value?: string;
  placeholder?: string;
  type?: 'text' | 'url';
  required?: boolean;
}

/** Confirmación destructiva. Resuelve en `false` si se cancela o se cierra con Esc. */
export function confirmDialog(opts: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}): Promise<boolean> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  // "Cancelar" es type="button", no submit. Si fuera submit, al ser el primero
  // del DOM se lo llevaría el Enter por implicit submission del form.
  dlg.innerHTML = `
    <form method="dialog" class="dlg-form">
      <h2 class="dlg-title"></h2>
      <p class="dlg-msg"></p>
      <footer class="dlg-actions">
        <button type="button" class="btn" data-cancel>Cancelar</button>
        <button value="ok" class="btn btn--primary"></button>
      </footer>
    </form>`;

  dlg.querySelector('.dlg-title')!.textContent = opts.title;
  dlg.querySelector('.dlg-msg')!.textContent = opts.message;
  dlg.querySelector('[data-cancel]')!.addEventListener('click', () => dlg.close(''));

  const confirm = dlg.querySelector<HTMLButtonElement>('.btn--primary')!;
  confirm.textContent = opts.confirmLabel ?? 'Aceptar';
  if (opts.danger) confirm.classList.add('btn--danger');

  document.body.append(dlg);
  dlg.showModal();
  confirm.focus();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok';
      dlg.remove();
      resolve(ok);
    });
  });
}

/** Formulario corto. Resuelve `null` si se cancela. */
export function formDialog(opts: {
  title: string;
  fields: Field[];
  submitLabel?: string;
}): Promise<Record<string, string> | null> {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';

  const form = document.createElement('form');
  form.method = 'dialog';
  form.className = 'dlg-form';

  const title = document.createElement('h2');
  title.className = 'dlg-title';
  title.textContent = opts.title;
  form.append(title);

  for (const field of opts.fields) {
    const wrap = document.createElement('label');
    wrap.className = 'dlg-field';

    const label = document.createElement('span');
    label.className = 'dlg-label';
    label.textContent = field.label;

    const input = document.createElement('input');
    input.name = field.name;
    input.type = field.type ?? 'text';
    input.value = field.value ?? '';
    input.className = 'dlg-input';
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.required) input.required = true;

    wrap.append(label, input);
    form.append(wrap);
  }

  const actions = document.createElement('footer');
  actions.className = 'dlg-actions';
  // Ojo con el orden y el type: dentro de un form, un <button> sin type es
  // submit, y Enter dispara el PRIMERO del DOM. Si "Cancelar" fuera submit,
  // confirmar con Enter cancelaría el diálogo.
  actions.innerHTML = `
    <button type="button" class="btn" data-cancel>Cancelar</button>
    <button value="ok" class="btn btn--primary"></button>`;
  actions.querySelector<HTMLButtonElement>('.btn--primary')!.textContent = opts.submitLabel ?? 'Guardar';
  actions.querySelector('[data-cancel]')!.addEventListener('click', () => dlg.close(''));

  form.append(actions);
  dlg.append(form);
  document.body.append(dlg);
  dlg.showModal();
  form.querySelector('input')?.focus();
  form.querySelector('input')?.select();

  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'ok') {
        dlg.remove();
        resolve(null);
        return;
      }
      const data = Object.fromEntries(
        new FormData(form).entries(),
      ) as Record<string, string>;
      dlg.remove();
      resolve(data);
    });
  });
}
