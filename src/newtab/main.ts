import { Store } from '../core/db';
import { Mutations } from '../core/mutations';
import {
  bookmarkTargets,
  bookmarksOf,
  boards,
  categoriesOf,
  orphanBookmarks,
  parkedTabs,
  tabGroups,
} from '../core/selectors';
import type { ImportResult } from '../core/import-netscape';
import { usageId, type CategoryKind, type Op, type State } from '../core/types';
import { SyncManager } from '../sync/manager';
import { hasNewSave, takeSaves } from '../tabs/save';
import {
  hasNewBatch,
  hasNewDismiss,
  takeDismissals,
  loadTabSettings,
  makeBatch,
  parkable,
  saveTabSettings,
  tabEntityId,
  takeBatches,
  type ParkBatch,
  type TabSettings,
} from '../tabs/park';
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
  renderTabs,
  renderTabsNav,
  type Actions,
} from './ui/view';

const ACTIVE_BOARD_KEY = 'bookie:activeBoard';
/** Qué se ve a la derecha: un tablero o las pestañas estacionadas. */
const VIEW_KEY = 'bookie:view';

/** Fuera de la extensión (dev server) no hay pestañas que manejar. */
const hasTabsApi = typeof chrome !== 'undefined' && Boolean(chrome.tabs && chrome.storage);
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
  private view: 'board' | 'tabs' = 'board';
  private tabSettings: TabSettings | null = null;
  private query = '';

  private readonly $boards = document.getElementById('boards') as HTMLElement;
  private readonly $tabsNav = document.getElementById('tabs-nav') as HTMLElement;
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
    this.view = localStorage.getItem(VIEW_KEY) === 'tabs' ? 'tabs' : 'board';

    this.$search.addEventListener('input', () => {
      this.query = this.$search.value;
      this.render();
    });
    this.$addBoard.addEventListener('click', () => this.actions.addBoard());
    this.$addCategory.addEventListener('click', () => {
      if (this.activeBoardId) this.actions.addCategory(this.activeBoardId, 0);
    });

    this.trackClicks();

    this.$openSettings.addEventListener('click', () => void this.openSettingsPanel());
    enableDragAndDrop(document.body, (r) => void this.onDrop(r));
    document.addEventListener('keydown', (ev) => this.onKey(ev));

    if (await this.store.takeRetiredNotice()) {
      void confirmDialog({
        title: 'Esta computadora se restauró desde la nube',
        message:
          'Otra computadora la había dado de baja por inactividad, así que se ' +
          'reconstruyó con lo que hay en Google Drive. Los cambios hechos acá que ' +
          'no se habían subido antes de la baja se perdieron.',
        confirmLabel: 'Entendido',
      });
    }

    // Los clicks de la sesión anterior se convierten en ops ANTES de pintar,
    // así los paneles automáticos ya salen al día en el primer render.
    await this.flushPendingUsage();

    // Lo que el worker estacionó, y lo que se guardó desde el popup, mientras
    // no había ninguna pestaña nueva abierta.
    await this.drainParkedBatches();
    await this.drainSaves();
    await this.drainDismissals();

    // Se pinta antes de tocar la red: el new tab nunca espera a Drive.
    this.render();

    if (hasTabsApi) {
      void loadTabSettings().then((settings) => {
        this.tabSettings = settings;
        if (this.view === 'tabs') this.render();
      });
      // El worker puede estacionar con esta pestaña abierta: se refleja en vivo.
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && hasNewBatch(changes)) {
          void this.drainParkedBatches().then(() => this.render());
        }
        if (area === 'local' && hasNewSave(changes)) {
          void this.drainSaves().then(() => this.render());
        }
        if (area === 'local' && hasNewDismiss(changes)) {
          void this.drainDismissals().then(() => this.render());
        }
      });
    }

    const sync = new SyncManager(this.store);
    this.sync = sync;
    sync.onChange(() => this.paintSyncBadge());
    // Cuando llegan ops de otra máquina el estado ya cambió, así que hay que
    // volver a dibujar el tablero, no solo el indicador.
    sync.onChange((status) => {
      if (status.lastResult?.retired) void this.restartAfterRetirement();
      else if (status.state === 'idle' && (status.lastResult?.pulled ?? 0) > 0) this.render();
    });
    this.paintSyncBadge();
    void this.ensureDeviceName().then(() => sync.start());
  }

  private paintSyncBadge(): void {
    const sync = this.sync;
    if (!sync) return;
    renderSyncBadge(this.$syncBadge, sync.getStatus(), () => void this.openSettingsPanel());
  }

  private async openSettingsPanel(): Promise<void> {
    const sync = this.sync;
    if (!sync) return;
    // Si se abre antes de que termine la lectura del arranque, la sección de
    // pestañas no aparecería: se espera acá.
    if (hasTabsApi && !this.tabSettings) this.tabSettings = await loadTabSettings();
    openSettings({
      manager: sync,
      deviceId: this.store.deviceId,
      deviceName: (id) => this.store.getState().devs[id]?.name || null,
      renameDevice: (name) => {
        void this.push((m) => m.nameDevice(this.store.deviceId, name));
      },
      isRetired: (id) => typeof this.store.getState().devs[id]?.cutoff === 'number',
      retireDevice: (id) => void this.retireDevice(id),
      usageCount: Object.keys(this.store.getState().uses).length,
      tabs: this.tabSettings
        ? {
            current: () => this.tabSettings!,
            save: (next) => {
              this.tabSettings = next;
              void saveTabSettings(next).then(() => this.render());
            },
          }
        : undefined,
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
      if (this.onTabClick(ev)) return;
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

  /**
   * Restaurar una pestaña estacionada es abrir su link: la entidad se descarta
   * y se navega. Mismo cuidado que con los bookmarks: el `del` se escribe ANTES
   * de navegar, porque la navegación destruye este documento.
   */
  private onTabClick(ev: MouseEvent): boolean {
    const link = (ev.target as HTMLElement)?.closest<HTMLAnchorElement>('.tab-link');
    const id = (ev.target as HTMLElement)?.closest<HTMLElement>('.tab')?.dataset.tabId;
    if (!link || !id) return false;

    const opensElsewhere = ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0;
    if (opensElsewhere) {
      void this.push((m) => m.dismissTab(id)).then(() => this.render());
      return true;
    }

    ev.preventDefault();
    void this.push((m) => m.dismissTab(id)).then(() => {
      window.location.href = link.href;
    });
    return true;
  }

  /** Convierte en ops las tandas que dejó el worker. */
  private async drainParkedBatches(): Promise<void> {
    if (!hasTabsApi) return;
    try {
      for (const batch of await takeBatches()) await this.applyBatch(batch);
    } catch (error) {
      console.warn('[bookie] no se pudieron leer las pestañas estacionadas', error);
    }
  }

  /**
   * Convierte en bookmarks lo guardado desde el popup.
   *
   * Si el panel elegido se borró mientras tanto, el bookmark se crea igual: queda
   * en "Sin categoría", desde donde se rescata. Perderlo en silencio sería peor.
   */
  private async drainSaves(): Promise<void> {
    if (!hasTabsApi) return;
    try {
      for (const save of await takeSaves()) {
        await this.push((m, s) => m.addBookmark(s, save.catId, save.url, save.title));
      }
    } catch (error) {
      console.warn('[bookie] no se pudieron aplicar los guardados pendientes', error);
    }
  }

  /** Convierte en `del` las pestañas que se reabrieron desde el popup. */
  private async drainDismissals(): Promise<void> {
    if (!hasTabsApi) return;
    try {
      for (const id of await takeDismissals()) {
        // Si ya está borrada no hace falta otra lápida. Si todavía no llegó por
        // sync, el `del` igual sirve: es pegajoso y gana cuando llegue.
        if (typeof this.store.getState().tabs?.[id]?.deletedAt !== 'number') {
          await this.push((m) => m.dismissTab(id));
        }
      }
    } catch (error) {
      console.warn('[bookie] no se pudieron aplicar las restauraciones pendientes', error);
    }
  }

  private async applyBatch(batch: ParkBatch): Promise<void> {
    const from = this.store.deviceId;
    for (const [index, tab] of batch.tabs.entries()) {
      await this.push((m) =>
        m.parkTab(tabEntityId(batch.id, (batch.offset ?? 0) + index), {
          url: tab.url,
          title: tab.title,
          parkedAt: batch.at,
          group: batch.id,
          from,
        }),
      );
    }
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
   * Estaciona ahora todas las pestañas abiertas que se puedan, en todas las
   * ventanas, menos esta. Las ops se escriben ANTES de cerrar nada: si algo
   * falla a mitad de camino, sobra una pestaña abierta, no falta una.
   */
  private async parkOpenTabs(): Promise<void> {
    if (!hasTabsApi) return;
    const settings = this.tabSettings ?? (await loadTabSettings());
    const current = await chrome.tabs.getCurrent();
    const now = Date.now();
    const victims = (await chrome.tabs.query({})).filter(
      (tab) => tab.id !== current?.id && parkable(tab, settings, now, { ignoreIdle: true }),
    );
    if (victims.length === 0) {
      await confirmDialog({
        title: 'Nada para suspender',
        message: 'No hay pestañas abiertas que se puedan suspender: las fijadas, las que suenan y las que no son páginas web se dejan siempre.',
        confirmLabel: 'Entendido',
      });
      return;
    }

    await this.applyBatch(makeBatch(victims, now));
    await chrome.tabs.remove(victims.flatMap((tab) => (tab.id === undefined ? [] : [tab.id])));
    this.render();
  }

  /** Pasa una pestaña estacionada a un panel, como bookmark. */
  private async saveTabAsBookmark(id: string): Promise<void> {
    const state = this.store.getState();
    const tab = state.tabs?.[id];
    if (!tab) return;

    const options = bookmarkTargets(state).flatMap(({ board, panels }) =>
      panels.map((cat) => ({ value: cat.id, label: `${board.title} › ${cat.title || 'Sin título'}` })),
    );
    if (options.length === 0) {
      await confirmDialog({
        title: 'No hay paneles',
        message: 'Creá un panel en algún tablero para poder guardar marcadores.',
        confirmLabel: 'Entendido',
      });
      return;
    }

    const data = await formDialog({
      title: 'Guardar como marcador',
      fields: [
        { name: 'title', label: 'Título', value: tab.title, required: true },
        { name: 'catId', label: 'Panel', type: 'select', value: options[0]!.value, options },
      ],
      submitLabel: 'Guardar',
    });
    if (!data?.catId) return;

    await this.push((m, s) => m.addBookmark(s, data.catId!, tab.url, data.title?.trim() || tab.title));
    await this.push((m) => m.dismissTab(id));
    this.render();
  }

  /**
   * Da de baja otra máquina que dejó de sincronizar.
   *
   * El corte es lo último suyo que esta conoce: lo que haya hecho después y no
   * llegó a subir se descarta en todas partes. Por eso se confirma.
   */
  private async retireDevice(deviceId: string): Promise<void> {
    const name = this.store.getState().devs[deviceId]?.name || 'esa computadora';
    const ok = await confirmDialog({
      title: 'Olvidar computadora',
      message:
        `"${name}" no sincroniza hace más de un mes y eso impide limpiar el ` +
        'historial de las demás. Si la volvés a usar, se va a restaurar desde la ' +
        'nube y va a perder lo que tenga sin subir.',
      confirmLabel: 'Olvidar',
      danger: true,
    });
    if (!ok) return;

    const cutoff = (await this.store.allOps())
      .filter((op) => op.dev === deviceId)
      .reduce((max, op) => Math.max(max, op.ts), 0);
    await this.push((m) => m.retireDevice(deviceId, cutoff));
  }

  /**
   * Otra máquina dio de baja a esta: se borra todo y se recarga con una
   * identidad nueva, que se reconstruye desde Drive en el próximo sync.
   */
  private async restartAfterRetirement(): Promise<void> {
    await this.store.wipeAfterRetirement();
    window.location.reload();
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

    localStorage.setItem(VIEW_KEY, this.view);
    const tabsView = this.view === 'tabs';

    renderShortcuts(this.$shortcuts, state, this.actions);
    renderTabsNav(this.$tabsNav, state, tabsView, this.actions);
    renderBoardList(this.$boards, state, tabsView ? null : this.activeBoardId, this.actions);
    this.$addCategory.hidden = tabsView;

    if (tabsView) {
      renderTabs(
        this.$board,
        state,
        {
          deviceId: this.store.deviceId,
          deviceName: (id) => state.devs[id]?.name || null,
          autoEnabled: this.tabSettings?.auto ?? null,
          query: this.query,
        },
        this.actions,
      );
      this.$stats.textContent = `${parkedTabs(state).length} pestañas suspendidas`;
      return;
    }

    this.$addCategory.disabled = this.activeBoardId === null;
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
      this.view = 'board';
      this.render();
    },

    selectTabs: () => {
      this.view = 'tabs';
      this.render();
    },

    parkOpenTabs: () => void this.parkOpenTabs(),

    restoreGroup: (groupId) => {
      void (async () => {
        const group = tabGroups(this.store.getState()).find((g) => g.id === groupId);
        if (!group || !hasTabsApi) return;
        for (const tab of group.tabs) {
          await chrome.tabs.create({ url: tab.url, active: false });
          await this.push((m) => m.dismissTab(tab.id));
        }
        this.render();
      })();
    },

    dismissGroup: (groupId) => {
      void (async () => {
        const group = tabGroups(this.store.getState()).find((g) => g.id === groupId);
        if (!group) return;
        const ok = await confirmDialog({
          title: 'Descartar pestañas',
          message: `Se descartan ${group.tabs.length} pestaña(s) suspendidas, sin volver a abrirlas.`,
          confirmLabel: 'Descartar',
          danger: true,
        });
        if (!ok) return;
        for (const tab of group.tabs) await this.push((m) => m.dismissTab(tab.id));
        this.render();
      })();
    },

    dismissTab: (id) => {
      void this.push((m) => m.dismissTab(id)).then(() => this.render());
    },

    saveTabAsBookmark: (id) => void this.saveTabAsBookmark(id),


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
