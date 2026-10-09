/**
 * Modelo de datos y formato del oplog.
 *
 * Reglas de diseño que sostienen todo el sync (no romperlas sin releer esto):
 *
 * 1. Las ops son DECLARATIVAS ("el campo X vale Y a la hora T"), nunca
 *    imperativas ("mové esto una posición arriba"). Aplicar dos veces la misma
 *    op tiene que dar el mismo resultado, porque un reintento de red o un sync
 *    duplicado no puede corromper el estado.
 *
 * 2. Cada op lleva solo los campos que cambiaron. Eso da LWW por campo gratis:
 *    si una máquina renombra y otra mueve el mismo bookmark, sobreviven las dos.
 *
 * 3. El orden total (ts, dev, id) es determinístico: todas las máquinas pliegan
 *    el mismo conjunto de ops al mismo estado, sin coordinación.
 *
 * 4. Los borrados son tombstones con timestamp. Sin la lápida, una op vieja de
 *    otra máquina resucita lo borrado. Sin el timestamp, la compactación futura
 *    no puede decidir cuáles son seguras de purgar.
 */

/**
 * Fuente única de los tipos de entidad.
 *
 * `EntityKind` se deriva de esta lista y `isEntityKind` la usa para validar lo
 * que llega de Drive. Cuando estaban separados, agregar una entidad nueva
 * compilaba perfecto pero el validador la rechazaba como línea corrupta y sus
 * ops desaparecían en silencio al sincronizar.
 */
export const ENTITY_KINDS = ['board', 'cat', 'bm', 'dev', 'sc', 'use', 'tab'] as const;

export type EntityKind = (typeof ENTITY_KINDS)[number];

export function isEntityKind(value: unknown): value is EntityKind {
  return typeof value === 'string' && (ENTITY_KINDS as readonly string[]).includes(value);
}

/** Campos comunes a toda entidad persistida. */
export interface EntityBase {
  id: string;
  /** Clave de orden fraccional (ver core/order.ts). Ordenable como string. */
  order: string;
  /** Timestamp del borrado, o null si está viva. Es la lápida. */
  deletedAt: number | null;
}

export interface Board extends EntityBase {
  title: string;
}

/**
 * Qué muestra un panel.
 *
 * `normal` lista los bookmarks que le asignaron; los otros dos se llenan solos
 * a partir de las estadísticas de uso. Modelarlos como un tipo de categoría —y
 * no como una sección aparte— les da gratis columnas, orden, color y arrastre.
 */
export type CategoryKind = 'normal' | 'recent' | 'frequent';

export interface Category extends EntityBase {
  boardId: string;
  title: string;
  /** Nombre de token de color, no un hex. null = color por defecto. */
  color: string | null;
  /** Ausente en categorías creadas antes de que existieran los paneles automáticos. */
  kind?: CategoryKind;
  /** Cuántos items muestra un panel automático. Ignorado en los normales. */
  limit?: number;
  /**
   * Columna del board donde vive el panel (0-based).
   *
   * Es explícito y no derivado: los paneles se apilan en columnas de ancho fijo
   * y tienen que quedarse donde el usuario los soltó. Repartirlos
   * automáticamente haría que agregar un panel reacomode todos los demás.
   *
   * `order` ordena dentro de la columna; entre columnas distintas las claves
   * pueden repetirse sin problema.
   */
  column: number;
}

export interface Bookmark extends EntityBase {
  catId: string;
  url: string;
  title: string;
  note: string | null;
}

/**
 * Nombre legible de una máquina ("Laptop trabajo"), para no mostrarle al
 * usuario un id hexadecimal en la pantalla de sincronización.
 *
 * Va en el oplog y no en un archivo aparte por dos razones: se sincroniza solo
 * como todo lo demás, y así CADA máquina puede mostrar el nombre de las otras.
 *
 * Su `id` es el `deviceId`, no uno generado: ya es único y estable, y hace que
 * renombrar sea idempotente sin lógica extra.
 *
 * Ojo con el volumen: solo se escribe una op cuando el nombre CAMBIA. El
 * "última vez visto" no se guarda acá — sale gratis del `modifiedTime` del
 * archivo en Drive, que ya se consulta en cada pasada. Guardarlo como op
 * generaría ~300 ops por día por máquina y haría explotar el log.
 */
export interface DeviceInfo extends EntityBase {
  name: string;
  /**
   * Momento en que OTRA máquina dio de baja a esta. Ausente o null = activa.
   *
   * Una máquina dada de baja deja de bloquear la purga de lápidas (ver
   * core/compact.ts), y por eso mismo sus ops posteriores a `cutoff` se
   * ignoran en todas partes: podrían apuntar a entidades cuya lápida ya no
   * existe y resucitarlas.
   */
  retiredAt?: number | null;
  /** `ts` máximo de sus ops que conocía quien la dio de baja. Ver `effectiveOps`. */
  cutoff?: number | null;
}

/** Acceso directo de la barra superior. No pertenece a ninguna categoría. */
export interface Shortcut extends EntityBase {
  url: string;
  title: string;
}

/**
 * Estadísticas de uso de un bookmark EN UNA MÁQUINA.
 *
 * Su `id` es `<bookmarkId>::<deviceId>`, y cada máquina escribe únicamente los
 * registros que llevan su propio id. Es el mismo principio que los archivos de
 * Drive: nadie pisa a nadie, así que no hay conflicto que resolver.
 *
 * POR QUÉ UN REGISTRO POR MÁQUINA Y NO UNO SOLO. Un contador compartido con
 * last-write-wins pierde incrementos: si A lo deja en 10 y B en 12, LWW elige 12
 * y los de A desaparecen. Separados, el total es la suma y no se pierde nada.
 *
 * POR QUÉ NO CRECE EL LOG. El contador se acumula en memoria y se vuelca con
 * debounce (ver core/usage.ts). Una op lleva el total acumulado, no un
 * incremento, así que 50 clicks sobre 8 bookmarks generan 8 ops y no 50.
 * Además, al ser declarativa, volcar dos veces el mismo valor es inofensivo.
 */
export interface Usage extends EntityBase {
  /** Cuántas veces se abrió en esta máquina. */
  n: number;
  /** Último acceso en esta máquina. La recencia global es el máximo entre todas. */
  last: number;
}

/**
 * Pestaña estacionada: se cerró en el navegador y quedó acá para reabrirla.
 *
 * Restaurarla o descartarla es un `del`. Son las entidades de vida más corta
 * del modelo —cientos por día— y por eso dependen de la compactación (ver
 * core/compact.ts): sin ella, cada una dejaría una lápida para siempre.
 */
export interface ParkedTab extends EntityBase {
  url: string;
  title: string;
  /** Cuándo se cerró la pestaña. */
  parkedAt: number;
  /** Tanda en la que se estacionó: las que se cerraron juntas se muestran juntas. */
  group: string;
  /** Máquina donde estaba abierta. */
  from: string;
}

export type Entity = Board | Category | Bookmark | DeviceInfo | Shortcut | Usage | ParkedTab;

const USAGE_SEP = '::';

export function usageId(bookmarkId: string, deviceId: string): string {
  return `${bookmarkId}${USAGE_SEP}${deviceId}`;
}

/** Bookmark al que pertenece un registro de uso. `null` si el id está mal formado. */
export function usageBookmarkId(id: string): string | null {
  const at = id.lastIndexOf(USAGE_SEP);
  return at > 0 ? id.slice(0, at) : null;
}

/** Campos que una op puede escribir: todo menos la identidad y la lápida. */
export type Fields = Partial<
  Omit<Board & Category & Bookmark & DeviceInfo & Shortcut & Usage & ParkedTab, 'id' | 'deletedAt'>
>;

interface OpBase {
  /** Identificador único e irrepetible de la op. Clave de idempotencia. */
  id: string;
  /** Reloj de pared monotónico de la máquina que la generó. */
  ts: number;
  /** Id de la máquina que la generó. Desempata `ts` iguales. */
  dev: string;
  kind: EntityKind;
  /** Id de la entidad afectada. */
  eid: string;
}

export interface SetOp extends OpBase {
  op: 'set';
  fields: Fields;
}

export interface DelOp extends OpBase {
  op: 'del';
}

export type Op = SetOp | DelOp;

/**
 * Estado materializado. Es una vista derivada del oplog: se puede tirar y
 * reconstruir en cualquier momento plegando el log de nuevo.
 */
export interface State {
  boards: Record<string, Board>;
  cats: Record<string, Category>;
  bms: Record<string, Bookmark>;
  /** Nombres de máquina, indexados por `deviceId`. */
  devs: Record<string, DeviceInfo>;
  /** Accesos directos de la barra superior. */
  scs: Record<string, Shortcut>;
  /** Estadísticas de uso, indexadas por `<bookmarkId>::<deviceId>`. */
  uses: Record<string, Usage>;
  /**
   * Pestañas estacionadas. Puede faltar en un estado materializado guardado por
   * una versión anterior: leerlo con `tabsOf` o vía `bucketFor`.
   */
  tabs: Record<string, ParkedTab>;
  /**
   * Marca de agua: `ts` de la op más alta ya plegada en este estado.
   *
   * Si llega una op con `ts <= baseTs`, este estado no se puede actualizar de
   * forma incremental (aplicarla encima pisaría valores más nuevos) y hay que
   * replegar el log completo. Ver `foldIncremental` en core/fold.ts.
   *
   * También es el gancho para la compactación futura: un snapshot no es más
   * que un `State` con su `baseTs`, y `fold(snapshot, opsPosteriores)` lo pone
   * al día sin cambiar una línea de la firma.
   */
  baseTs: number;
}

export function emptyState(): State {
  return { boards: {}, cats: {}, bms: {}, devs: {}, scs: {}, uses: {}, tabs: {}, baseTs: 0 };
}

/**
 * Orden total y determinístico entre ops.
 *
 * `ts` primero, `dev` para desempatar relojes idénticos, `id` como último
 * recurso. Los dos desempates son lo que garantiza que dos máquinas con el
 * mismo conjunto de ops lleguen exactamente al mismo estado.
 */
export function compareOps(a: Op, b: Op): number {
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.dev !== b.dev) return a.dev < b.dev ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}
