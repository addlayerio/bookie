import type { ImportResult } from '../../core/import-netscape';
import { IMPORT_SOURCES, type ImportSource } from '../../core/import-sources';

/**
 * Diálogo de importación.
 *
 * No conoce ningún origen en particular: los recorre desde el registro. Sumar
 * uno mañana no toca este archivo.
 *
 * Tiene DOS pasos a propósito. Importar crea decenas de tableros y cientos de
 * bookmarks de una, y no hay forma de deshacerlo: mostrar antes qué se
 * interpretó —y que el usuario vea sus propios nombres bien escritos— es la
 * única defensa contra aplicar un archivo mal leído.
 */

export interface ImportContext {
  /** Aplica lo parseado. Devuelve cuántos bookmarks entraron. */
  apply(result: ImportResult): Promise<number>;
}

export function openImport(ctx: ImportContext): void {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg dlg--settings';

  const body = document.createElement('div');
  body.className = 'dlg-form';
  dlg.append(body);

  dlg.addEventListener('close', () => dlg.remove());

  let source: ImportSource = IMPORT_SOURCES[0]!;
  let parsed: ImportResult | null = null;
  let fileName = '';
  let busy = false;

  function paint(): void {
    body.replaceChildren();

    const title = document.createElement('h2');
    title.className = 'dlg-title';
    title.textContent = 'Importar marcadores';
    body.append(title);

    body.append(parsed ? preview(parsed, fileName) : picker());
    body.append(actions());
  }

  /** Paso 1: elegir origen y archivo. */
  function picker(): HTMLElement {
    const box = document.createElement('div');

    if (IMPORT_SOURCES.length > 1) {
      const label = document.createElement('label');
      label.className = 'dlg-field';

      const caption = document.createElement('span');
      caption.className = 'dlg-label';
      caption.textContent = 'Origen';

      const select = document.createElement('select');
      select.className = 'dlg-input';
      for (const option of IMPORT_SOURCES) {
        const node = document.createElement('option');
        node.value = option.id;
        node.textContent = option.label;
        node.selected = option.id === source.id;
        select.append(node);
      }
      select.addEventListener('change', () => {
        source = IMPORT_SOURCES.find((s) => s.id === select.value) ?? source;
        paint();
      });

      label.append(caption, select);
      box.append(label);
    }

    const hint = document.createElement('p');
    hint.className = 'settings-sub';
    hint.textContent = source.hint;
    box.append(hint);

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = source.accept;
    input.className = 'dlg-input';
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;
      void file.text().then((content) => {
        try {
          parsed = source.parse(content);
          fileName = file.name;
        } catch (error) {
          parsed = null;
          body.append(errorNote(`No se pudo leer el archivo: ${describe(error)}`));
          return;
        }
        paint();
      });
    });
    box.append(input);

    return box;
  }

  /** Paso 2: qué se entendió del archivo, antes de tocar nada. */
  function preview(result: ImportResult, name: string): HTMLElement {
    const box = document.createElement('div');

    const summary = document.createElement('p');
    summary.className = 'settings-sub';
    summary.textContent =
      result.counts.bookmarks === 0
        ? `No se encontraron marcadores en ${name}.`
        : `De ${name}: ${result.counts.boards} tablero(s), ` +
          `${result.counts.categories} panel(es) y ${result.counts.bookmarks} marcador(es).`;
    box.append(summary);

    if (result.repairedEncoding) {
      const fixed = document.createElement('p');
      fixed.className = 'settings-sub';
      // Vale decirlo: el usuario ve tildes correctas donde el archivo tenía
      // basura, y si no se explica parece que la extensión inventó texto.
      fixed.textContent =
        'El archivo tenía las tildes mal codificadas y se repararon. Revisá abajo ' +
        'que los nombres se lean bien.';
      box.append(fixed);
    }

    const tree = document.createElement('ul');
    tree.className = 'import-tree';
    for (const board of result.boards) {
      const item = document.createElement('li');

      const name = document.createElement('strong');
      name.textContent = board.title;
      item.append(name);

      const panels = document.createElement('span');
      panels.className = 'import-tree-meta';
      const total = board.categories.reduce((n, c) => n + c.bookmarks.length, 0);
      panels.textContent = ` — ${board.categories.length} panel(es), ${total} marcador(es)`;
      item.append(panels);

      const list = document.createElement('ul');
      for (const category of board.categories) {
        const sub = document.createElement('li');
        sub.textContent = `${category.title} (${category.bookmarks.length})`;
        list.append(sub);
      }
      item.append(list);
      tree.append(item);
    }
    box.append(tree);

    const warning = document.createElement('p');
    warning.className = 'settings-sub';
    warning.textContent =
      'Se agregan como tableros nuevos, sin tocar los que ya tenés. Si importás ' +
      'dos veces, vas a terminar con todo duplicado.';
    box.append(warning);

    return box;
  }

  function actions(): HTMLElement {
    const footer = document.createElement('footer');
    footer.className = 'dlg-actions';

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn';
    close.textContent = parsed ? 'Cancelar' : 'Cerrar';
    close.addEventListener('click', () => dlg.close(''));
    footer.append(close);

    if (parsed && parsed.counts.bookmarks > 0) {
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'btn';
      back.textContent = 'Elegir otro archivo';
      back.addEventListener('click', () => {
        parsed = null;
        paint();
      });

      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'btn btn--primary';
      confirm.textContent = busy ? 'Importando…' : 'Importar';
      confirm.disabled = busy;
      confirm.addEventListener('click', () => {
        if (!parsed || busy) return;
        busy = true;
        paint();
        void ctx.apply(parsed).then(
          () => dlg.close('ok'),
          (error: unknown) => {
            busy = false;
            paint();
            body.append(errorNote(`Falló la importación: ${describe(error)}`));
          },
        );
      });

      footer.append(back, confirm);
    }

    return footer;
  }

  document.body.append(dlg);
  paint();
  dlg.showModal();
}

function errorNote(message: string): HTMLElement {
  const node = document.createElement('p');
  node.className = 'settings-error';
  node.textContent = message;
  return node;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
