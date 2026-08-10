import { Store } from '../core/db';
import { Mutations } from '../core/mutations';
import { bookmarksOf, boards, categoriesOf, orphanBookmarks } from '../core/selectors';
import type { ImportResult } from '../core/import-netscape';
import { usageId, type CategoryKind, type Op, type State } from '../core/types';
import { SyncManager } from '../sync/manager';
import { confirmDialog, formDialog } from './ui/dialog';
import { enableDragAndDrop, type DropResult } from './ui/dnd';
import { closeMenu } from './ui/menu';
import { openImport } from './ui/import';
import { defaultDeviceName, openSettings, renderSyncBadge } from './ui/settings';
import {
  PANEL_TYPES,
  parseColumnDropId,
  renderBoard,
  renderBoardList,
  renderShortcuts,
  renderStats,
  type Actions,
} from './ui/view';

const ACTIVE_BOARD_KEY = 'bookie:activeBoard';
/** En cuántas columnas se reparten los paneles importados. */
const IMPORT_COLUMNS = 4;

/**
 * Controlador de la start page.
 *
 * Toda mutación sigue el mismo camino: se construye una op, se appendea al log,
 * el estado se repliega y se vuelve a renderizar. No hay ningún atajo que
 * escriba el estado directamente — si lo hubiera, ese cambio no se sincronizaría.
 */
class App {
  private store!: Store;
  private mut!: Mutations;
  /** Opcional: el tablero se dibuja antes de que el sync exista. */
  private sync?: SyncManager;
  private activeBoardId: string | null = null;
  private query = '';

  private readonly $boards = document.getElementById('boards') as HTMLElement;
  private readonly $board = document.getElementById('board') as HTMLElement;
  private readonly $search = document.getElementById('search') as HTMLInputElement;
  private readonly $stats = document.getElementById('board-stats') as HTMLElement;
  private readonly $addBoard = document.getElementById('add-board') as HTMLButtonElement;
  private readonly $addCategory = document.getElementById('add-category') as HTMLButtonElement;
  private readonly $syncBadge = document.getElementById('sync-badge') as HTMLElement;
  private readonly $shortcuts = document.getElementById('shortcuts') as HTMLElement;
  private readonly $openSettings = document.getElementById('open-settings') as HTMLButtonElement;

  async start(): Promise<void> {
    this.store = await Store.open();
    this.mut = new Mutations(this.store.deviceId, this.store.clock);

    this.activeBoardId = localStorage.getItem(ACTIVE_BOARD_KEY);

    this.$search.addEventListener('input', () => {
      this.query = this.$search.value;
      this.render();
    });
    this.$addBoard.addEventListener('click', () => this.actions.addBoard());
    this.$addCategory.addEventListener('click', () => {
      if (this.activeBoardId) this.actions.addCategory(this.activeBoardId, 0);
    });

    this.trackClicks();

    this.$openSettings.addEventListener('click', () => this.openSettingsPanel());
    enableDragAndDrop(document.body, (r) => void this.onDrop(r));
    document.addEventListener('keydown', (ev) => this.onKey(ev));

    // Los clicks de la sesión anterior se convierten en ops ANTES de pintar,
    // así los paneles automáticos ya salen al día en el primer render.
    await this.flushPendingUsage();

    // Se pinta antes de tocar la red: el new tab nunca espera a Drive.
    this.render();

    const sync = new SyncManager(this.store);
    this.sync = sync;
    sync.onChange(() => this.paintSyncBadge());
    // Cuando llegan ops de otra máquina el estado ya cambió, así que hay que
    // volver a dibujar el tablero, no solo el indicador.
    sync.onChange((status) => {
      if (status.state === 'idle' && (status.lastResult?.pulled ?? 0) > 0) this.render();
    });
    this.paintSyncBadge();
    void this.ensureDeviceName().then(() => sync.start());
  }

  private paintSyncBadge(): void {
    const sync = this.sync;
    if (!sync) return;
    renderSyncBadge(this.$syncBadge, sync.getStatus(), () => this.openSettingsPanel());
  }

  private openSettingsPanel(): void {
    const sync = this.sync;
    if (!sync) return;
    openSettings({
      manager: sync,
      deviceId: this.store.deviceId,
      deviceName: (id) => this.store.getState().devs[id]?.name || null,
      renameDevice: (name) => {
        void this.push((m) => m.nameDevice(this.store.deviceId, name));
      },
      usageCount: Object.keys(this.store.getState().uses).length,
      clearUsage: () => void this.clearAllUsage(),
      openImport: () => openImport({ apply: (result) => this.applyImport(result) }),
    });
  }

  /**
   * Cuenta cada apertura de un bookmark.
   *
   * Va por delegación en el documento y no en cada fila: el tablero se redibuja
   * entero con cada cambio, así que enganchar por fila obligaría a resuscribirse
   * todo el tiempo.
   *
   * EL PUNTO DELICADO. Un click en un bookmark NAVEGA, y con la navegación se
   * destruye el documento: cualquier volcado diferido —un temporizador, un
   * handler de visibilitychange— muere antes de completarse. Por eso se frena
   * la navegación, se espera la escritura local (una transacción corta, unos
   * milisegundos) y recién ahí se navega a mano.
   *
   * Los clicks con modificador y el botón del medio abren en otra pestaña, así
   * que esta no se destruye: ahí no hace falta frenar nada.
   */
  private trackClicks(): void {
    document.addEventListener('click', (ev) => {
      const link = (ev.target as HTMLElement)?.closest<HTMLAnchorElement>('.bm-link');
      const row = (ev.target as HTMLElement)?.closest<HTMLElement>('.bm');
      const id = row?.dataset.bmId;
      if (!link || !id) return;

      const opensElsewhere =
        ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0;
      if (opensElsewhere) {
        void this.countOpen(id);
        return;
      }

      ev.preventDefault();
      void this.countOpen(id).then(() => {
        window.location.href = link.href;
      });
    });
  }

  private async countOpen(bookmarkId: string): Promise<void> {
    try {
      await this.store.bumpPendingUsage(bookmarkId, Date.now());
    } catch (error) {
      // Contar no puede impedir que el usuario abra su bookmark.
      console.warn('[bookie] no se pudo contabilizar la apertura', error);
    }
  }

  /**
   * Convierte los clicks acumulados en ops, al abrir la pestaña.
   *
   * Acá está el ahorro: entre dos aperturas de pestaña puede haber muchos
   * clicks sobre el mismo bookmark, y todos se resuelven en UNA op con el total.
   * La op lleva el acumulado histórico —lo que ya había sincronizado más lo
   * pendiente—, no el delta, para que siga siendo declarativa e idempotente.
   */
  private async flushPendingUsage(): Promise<void> {
    const pending = await this.store.takePendingUsage();
    const deviceId = this.store.deviceId;

    for (const [bookmarkId, counter] of Object.entries(pending)) {
      const previous = this.store.getState().uses[usageId(bookmarkId, deviceId)];
      await this.push((m) =>
        m.recordUsage(
          bookmarkId,
          deviceId,
          (previous?.n ?? 0) + counter.n,
          Math.max(previous?.last ?? 0, counter.last),
        ),
      );
    }
  }

  /**
   * Convierte lo importado en ops.
   *
   * Crea tableros NUEVOS en vez de fusionar con los existentes. Fusionar exige
   * decidir qué es "el mismo panel" —¿por nombre? ¿ignorando mayúsculas?— y
   * cualquier criterio se equivoca en algún caso, mezclando datos de forma que
   * no se puede deshacer. Duplicar es visible y se arregla borrando.
   *
   * Los paneles se reparten en columnas para que no caigan todos apilados en la
   * primera, que con veinte paneles sería inusable.
   */
  private async applyImport(result: ImportResult): Promise<number> {
    let imported = 0;

    for (const board of result.boards) {
      const boardOp = await this.push((m, s) => m.addBoard(s, board.title));

      for (const [index, category] of board.categories.entries()) {
        const column = index % IMPORT_COLUMNS;
        const catOp = await this.push((m, s) =>
          m.addCategory(s, boardOp.eid, category.title, null, column),
        );

        for (const bookmark of category.bookmarks) {
          await this.push((m, s) =>
            m.addBookmark(s, catOp.eid, bookmark.url, bookmark.title),
          );
          imported++;
        }
      }
    }

    this.activeBoardId = null;
    this.render();
    return imported;
  }

  private async clearAllUsage(): Promise<void> {
    const ok = await confirmDialog({
      title: 'Borrar estadísticas de uso',
      message:
        'Se vacían los paneles de recientes y más usados en esta computadora. ' +
        'Las otras conservan las suyas hasta que hagas lo mismo ahí.',
      confirmLabel: 'Borrar',
      danger: true,
    });
    if (!ok) return;

    const deviceId = this.store.deviceId;
    for (const usage of Object.values(this.store.getState().uses)) {
      if (usage.deletedAt !== null || !usage.id.endsWith(`::${deviceId}`)) continue;
      const bookmarkId = usage.id.slice(0, usage.id.lastIndexOf('::'));
      await this.push((m) => m.clearUsage(bookmarkId, deviceId));
    }
    this.render();
  }

  /**
   * Bautiza esta máquina la primera vez, para que la pantalla de sync muestre
   * "Chrome en Linux" y no un id hexadecimal. El usuario después lo cambia.
   */
  private async ensureDeviceName(): Promise<void> {
    const id = this.store.deviceId;
    if (this.store.getState().devs[id]?.name) return;
    await this.push((m) => m.nameDevice(id, defaultDeviceName(id)));
  }

  // --- Infraestructura ---

  /**
   * Crea una op contra el estado actual, la persiste y la devuelve.
   *
   * Devuelve la op (no el estado) porque quien crea una entidad necesita su id,
   * y `op.eid` lo tiene de forma exacta. Deducirlo del estado sería adivinar.
   */
  private async push(make: (m: Mutations, s: State) => Op): Promise<Op> {
    const op = make(this.mut, this.store.getState());
    await this.store.apply(op);
    // Con debounce: una ráfaga (borrar un board en cascada son N ops) sube en
    // una sola pasada en vez de N escrituras a Drive.
    this.sync?.schedulePush();
    return op;
  }

  private render(): void {
    const state = this.store.getState();
    const all = boards(state);

    if (this.activeBoardId === null || !all.some((b) => b.id === this.activeBoardId)) {
      this.activeBoardId = all[0]?.id ?? null;
    }
    if (this.activeBoardId) localStorage.setItem(ACTIVE_BOARD_KEY, this.activeBoardId);

    this.$addCategory.disabled = this.activeBoardId === null;
    renderShortcuts(this.$shortcuts, state, this.actions);
    renderBoardList(this.$boards, state, this.activeBoardId, this.actions);
    renderBoard(this.$board, state, this.activeBoardId, this.query, this.actions);
    renderStats(this.$stats, state, this.activeBoardId);
  }

  private onKey(ev: KeyboardEvent): void {
    const typing = (ev.target as HTMLElement)?.matches('input, textarea');
    if (ev.key === '/' && !typing) {
      ev.preventDefault();
      this.$search.focus();
      return;
    }
    if (ev.key === 'Escape') {
      closeMenu();
      if (this.query) {
        this.query = '';
        this.$search.value = '';
        this.render();
      }
    }
  }

  // --- Drag & drop ---

  /**
   * Reordenar y mover entre contenedores es la misma op, y toca un puñado de
   * campos: la clave fraccional de orden y, para categorías, la columna.
   */
  private async onDrop(r: DropResult): Promise<void> {
    switch (r.kind) {
      case 'bm':
        await this.push((m, s) => m.moveBookmark(s, r.id, r.containerId, r.index));
        break;
      case 'cat': {
        const { boardId, column } = parseColumnDropId(r.containerId);
        await this.push((m, s) => m.moveCategory(s, r.id, boardId, column, r.index));
        break;
      }
      case 'board':
        await this.push((m, s) => m.moveBoard(s, r.id, r.index));
        break;
      case 'sc':
        await this.push((m, s) => m.moveShortcut(s, r.id, r.index));
        break;
    }
    this.render();
  }

  // --- Acciones ---

  private readonly actions: Actions = {
    selectBoard: (id) => {
      this.activeBoardId = id;
      this.render();
    },

    addBoard: () => {
      void (async () => {
        const data = await formDialog({
          title: 'Nuevo tablero',
          fields: [{ name: 'title', label: 'Nombre', placeholder: 'Trabajo', required: true }],
          submitLabel: 'Crear',
        });
        if (!data?.title) return;
        const op = await this.push((m, s) => m.addBoard(s, data.title!));
        this.activeBoardId = op.eid;
        this.render();
      })();
    },

    renameBoard: (id, title) => {
      void this.push((m) => m.renameBoard(id, title)).then(() => this.render());
    },

    deleteBoard: (id) => {
      void (async () => {
        const state = this.store.getState();
        const cats = categoriesOf(state, id);
        const total = cats.reduce((n, c) => n + bookmarksOf(state, c.id).length, 0);

        const ok = await confirmDialog({
          title: 'Eliminar tablero',
          message:
            total > 0
              ? `Se eliminarán ${cats.length} categoría(s) y ${total} bookmark(s).`
              : 'El tablero está vacío.',
          confirmLabel: 'Eliminar',
          danger: true,
        });
        if (!ok) return;

        // Borrado en cascada: sin esto las categorías quedarían vivas pero sin
        // tablero que las muestre, o sea invisibles pero ocupando lugar.
        for (const cat of cats) {
          for (const bm of bookmarksOf(this.store.getState(), cat.id)) {
            await this.push((m) => m.deleteBookmark(bm.id));
          }
          await this.push((m) => m.deleteCategory(cat.id));
        }
        await this.push((m) => m.deleteBoard(id));
        this.activeBoardId = null;
        this.render();
      })();
    },

    addCategory: (boardId, column) => {
      void (async () => {
        const data = await formDialog({
          title: 'Nuevo panel',
          fields: [
            { name: 'title', label: 'Nombre', placeholder: 'Documentación', required: true },
            {
              name: 'kind',
              label: 'Contenido',
              type: 'select',
              value: 'normal',
              options: [...PANEL_TYPES],
            },
          ],
          submitLabel: 'Crear',
        });
        if (!data?.title) return;
        const kind = (data.kind ?? 'normal') as CategoryKind;
        await this.push((m, s) => m.addCategory(s, boardId, data.title!, null, column, kind));
        this.render();
      })();
    },

    renameCategory: (id, title) => {
      void this.push((m) => m.updateCategory(id, { title })).then(() => this.render());
    },

    recolorCategory: (id, color) => {
      void this.push((m) => m.updateCategory(id, { color })).then(() => this.render());
    },

    deleteCategory: (id) => {
      void (async () => {
        const items = bookmarksOf(this.store.getState(), id);
        const ok = await confirmDialog({
          title: 'Eliminar categoría',
          message:
            items.length > 0
              ? `Se eliminarán ${items.length} bookmark(s).`
              : 'La categoría está vacía.',
          confirmLabel: 'Eliminar',
          danger: true,
        });
        if (!ok) return;

        for (const bm of items) await this.push((m) => m.deleteBookmark(bm.id));
        await this.push((m) => m.deleteCategory(id));
        this.render();
      })();
    },

    addShortcut: () => {
      void (async () => {
        const data = await formDialog({
          title: 'Nuevo acceso directo',
          fields: [
            { name: 'url', label: 'URL', type: 'url', placeholder: 'https://…', required: true },
            { name: 'title', label: 'Nombre', placeholder: 'Opcional' },
          ],
          submitLabel: 'Agregar',
        });
        if (!data?.url) return;
        const url = normalizeUrl(data.url);
        await this.push((m, s) => m.addShortcut(s, url, data.title?.trim() || hostOf(url)));
        this.render();
      })();
    },

    editShortcut: (id) => {
      void (async () => {
        const sc = this.store.getState().scs[id];
        if (!sc) return;
        const data = await formDialog({
          title: 'Editar acceso directo',
          fields: [
            { name: 'title', label: 'Nombre', value: sc.title },
            { name: 'url', label: 'URL', type: 'url', value: sc.url, required: true },
          ],
        });
        if (!data?.url) return;
        const url = normalizeUrl(data.url);
        await this.push((m) =>
          m.updateShortcut(id, { url, title: data.title?.trim() || hostOf(url) }),
        );
        this.render();
      })();
    },

    deleteShortcut: (id) => {
      void (async () => {
        const sc = this.store.getState().scs[id];
        if (!sc) return;
        const ok = await confirmDialog({
          title: 'Quitar acceso directo',
          message: `Se quitará "${sc.title || sc.url}" de la barra.`,
          confirmLabel: 'Quitar',
          danger: true,
        });
        if (!ok) return;
        await this.push((m) => m.deleteShortcut(id));
        this.render();
      })();
    },

    addBookmark: (catId) => {
      void (async () => {
        const data = await formDialog({
          title: 'Agregar bookmark',
          fields: [
            { name: 'url', label: 'URL', type: 'url', placeholder: 'https://…', required: true },
            { name: 'title', label: 'Título', placeholder: 'Opcional' },
          ],
          submitLabel: 'Agregar',
        });
        if (!data?.url) return;
        const url = normalizeUrl(data.url);
        await this.push((m, s) => m.addBookmark(s, catId, url, data.title?.trim() || hostOf(url)));
        this.render();
      })();
    },

    editBookmark: (id) => {
      void (async () => {
        const bm = this.store.getState().bms[id];
        if (!bm) return;
        const data = await formDialog({
          title: 'Editar bookmark',
          fields: [
            { name: 'title', label: 'Título', value: bm.title, required: true },
            { name: 'url', label: 'URL', type: 'url', value: bm.url, required: true },
            { name: 'note', label: 'Nota', value: bm.note ?? '', placeholder: 'Opcional' },
          ],
        });
        if (!data) return;
        await this.push((m) =>
          m.updateBookmark(id, {
            title: data.title!.trim(),
            url: normalizeUrl(data.url!),
            note: data.note?.trim() || null,
          }),
        );
        this.render();
      })();
    },

    deleteBookmark: (id) => {
      void (async () => {
        const bm = this.store.getState().bms[id];
        if (!bm) return;

        // Se confirma aunque sea un solo bookmark: el botón de borrar vive al
        // lado del de editar, aparece al pasar el mouse por encima de la fila, y
        // no hay forma de deshacer. Un click de más es pérdida permanente.
        //
        // TODO(undo): con un op kind 'undel' esto pasa a ser reversible, y ahí
        // sí conviene sacar el diálogo y ofrecer deshacer.
        const ok = await confirmDialog({
          title: 'Eliminar bookmark',
          message: `Se eliminará "${bm.title || bm.url}".`,
          confirmLabel: 'Eliminar',
          danger: true,
        });
        if (!ok) return;

        await this.push((m) => m.deleteBookmark(id));
        this.render();
      })();
    },

    rescueOrphans: (boardId) => {
      void (async () => {
        const orphans = orphanBookmarks(this.store.getState());
        if (orphans.length === 0) return;

        const created = await this.push((m, s) => m.addCategory(s, boardId, 'Rescatados'));
        const catId = created.eid;

        for (const bm of orphans) {
          const atEnd = bookmarksOf(this.store.getState(), catId).length;
          await this.push((m, s) => m.moveBookmark(s, bm.id, catId, atEnd));
        }
        this.render();
      })();
    },
  };
}

/** Completa el esquema si falta: la gente escribe "github.com", no la URL entera. */
function normalizeUrl(raw: string): string {
  const value = raw.trim();
  return /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

void new App().start();
