import { compact } from '../core/compact';
import { compareOps, type Op, type State } from '../core/types';
import { FOLDER_MIME, type DriveApi, type DriveFile } from './drive';
import { parseOps, serializeOps, type FileHeader } from './jsonl';

/**
 * Motor de sincronización. Puro respecto de Chrome: recibe un `DriveApi` y un
 * store, así que se puede testear entero contra un Drive en memoria.
 *
 * La regla que hace que todo funcione: CADA MÁQUINA ESCRIBE ÚNICAMENTE SU
 * PROPIO ARCHIVO. Nadie hace read-modify-write sobre algo compartido, así que
 * el conflicto de escritura no se resuelve — no puede ocurrir. Sin locks, sin
 * ETags, sin compare-and-swap, sin reintentos por colisión.
 */

export const FOLDER_NAME = 'Bookie';

const FILE_PREFIX = 'bookie-ops-';
const FILE_SUFFIX = '.jsonl';
/** Nombre de la primera versión, cuando los archivos iban sueltos y sin marca. */
const LEGACY_PREFIX = 'ops-';

export const META_CURSORS = 'sync:cursors';
/** Hash del último contenido subido. Reemplaza al viejo `sync:pushedCount`. */
export const META_PUSHED_HASH = 'sync:pushedHash';
/** `seen` propio: hasta qué `ts` se ingirió cada máquina. Va al encabezado. */
export const META_SEEN = 'sync:seen';
/** Encabezado `seen` del último archivo bajado de cada máquina. */
export const META_ACKS = 'sync:acks';
export const META_LAST_SYNC = 'sync:lastSync';
export const META_FOLDER_ID = 'sync:folderId';

export function opsFileName(deviceId: string): string {
  return `${FILE_PREFIX}${deviceId}${FILE_SUFFIX}`;
}

/** Se aceptan los dos nombres al leer: un archivo viejo no debe volverse invisible. */
function opsFileDeviceId(name: string): string | null {
  if (!name.endsWith(FILE_SUFFIX)) return null;
  const base = name.slice(0, -FILE_SUFFIX.length);
  if (base.startsWith(FILE_PREFIX)) return base.slice(FILE_PREFIX.length);
  if (base.startsWith(LEGACY_PREFIX)) return base.slice(LEGACY_PREFIX.length);
  return null;
}

/** Lo que el motor necesita del store local. `Store` lo implementa. */
export interface SyncStore {
  readonly deviceId: string;
  allOps(): Promise<Op[]>;
  ingest(ops: Op[]): Promise<unknown>;
  /** Deja las ops de `deviceId` exactamente como `ops`, y repliega. */
  replaceOps(deviceId: string, ops: Op[]): Promise<unknown>;
  getState(): State;
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta(key: string, value: unknown): Promise<void>;
}

/** Una máquina vista en la carpeta compartida. */
export interface RemoteDevice {
  id: string;
  /** `modifiedTime` de su archivo: cuándo escribió por última vez. */
  lastWrite: string;
  isSelf: boolean;
}

export interface SyncResult {
  /** Ops nuevas incorporadas desde otras máquinas. */
  pulled: number;
  /** Ops propias subidas (0 si no hubo cambios que subir). */
  pushed: number;
  /** Líneas corruptas descartadas al parsear. */
  skipped: number;
  /** Campos u ops propias que se quitaron al compactar en esta pasada. */
  pruned: number;
  /** Lápidas propias purgadas en esta pasada. */
  purged: number;
  devices: RemoteDevice[];
  /**
   * Otra máquina dio de baja a esta. No se subió nada: el archivo propio quedó
   * congelado y hay que reiniciar con otra identidad (ver SyncManager).
   */
  retired: boolean;
}

/**
 * Ubica la carpeta `Bookie/`, creándola si hace falta.
 *
 * Si dos máquinas la crearon a la vez, se elige la de id menor: es un criterio
 * determinístico, así que todas convergen a la misma sin coordinarse. La
 * duplicada queda vacía y es inofensiva, porque `list()` no filtra por carpeta
 * y encuentra los archivos estén donde estén.
 */
async function ensureFolder(store: SyncStore, drive: DriveApi, files: DriveFile[]): Promise<string> {
  const existing = files
    .filter((f) => f.mimeType === FOLDER_MIME && f.name === FOLDER_NAME)
    .sort((a, b) => (a.id < b.id ? -1 : 1))[0];

  if (existing) {
    await store.setMeta(META_FOLDER_ID, existing.id);
    return existing.id;
  }

  const created = await drive.createFolder(FOLDER_NAME);
  await store.setMeta(META_FOLDER_ID, created.id);
  return created.id;
}

/**
 * Una pasada completa: bajar, compactar, subir.
 *
 * El orden importa. Bajamos TAMBIÉN nuestro propio archivo cuando no tenemos
 * cursor de él (arranque en frío, o IndexedDB limpiada). Sin eso, una máquina
 * que perdió su log local sobreescribiría su archivo remoto con menos datos de
 * los que tenía. Bajar primero garantiza que lo que subimos sea un superconjunto.
 *
 * Y se compacta DESPUÉS de bajar y ANTES de subir, en la misma pasada que
 * escribe el encabezado: así el acuse `seen` que publicamos nunca adelanta a la
 * limpieza que garantiza (ver core/compact.ts).
 */
export async function syncOnce(store: SyncStore, drive: DriveApi): Promise<SyncResult> {
  const all = await drive.list();
  const opsFiles = all
    .map((file) => ({ file, deviceId: opsFileDeviceId(file.name) }))
    .filter((entry): entry is { file: DriveFile; deviceId: string } => entry.deviceId !== null);

  const self = store.deviceId;
  const cursors = (await store.getMeta<Record<string, string>>(META_CURSORS)) ?? {};

  // Anunciarse ANTES de bajar nada. Una máquina sin archivo no cuenta como par
  // para la purga de lápidas (ver core/compact.ts), pero si ya bajó datos
  // puede editarlos offline: si alguien purgara la lápida de algo que ella
  // todavía ve vivo, su edición lo resucitaría al subir. Con el archivo creado
  // primero, desde que tiene datos ya hay que esperar su acuse.
  if (!opsFiles.some((entry) => entry.deviceId === self)) {
    const created = await drive.create(
      opsFileName(self),
      serializeOps([], { hdr: 1, seen: {} }),
      await ensureFolder(store, drive, all),
    );
    cursors[created.id] = created.modifiedTime;
    opsFiles.push({ file: created, deviceId: self });
  }
  const seen = (await store.getMeta<Record<string, number>>(META_SEEN)) ?? {};
  const acks = (await store.getMeta<Record<string, Record<string, number> | null>>(META_ACKS)) ?? {};
  let pulled = 0;
  let skipped = 0;

  // Una máquina con más de un archivo (restos del formato viejo) no se puede
  // reemplazar archivo por archivo: cada uno pisaría al anterior. Ahí se suma.
  const filesPerDevice = new Map<string, number>();
  for (const { deviceId } of opsFiles) {
    filesPerDevice.set(deviceId, (filesPerDevice.get(deviceId) ?? 0) + 1);
  }

  for (const { file, deviceId } of opsFiles) {
    // Si `modifiedTime` no cambió, el contenido tampoco: no hace falta bajarlo.
    if (cursors[file.id] === file.modifiedTime) continue;

    const content = await drive.download(file.id);
    const parsed = parseOps(content);

    if (deviceId === self || filesPerDevice.get(deviceId)! > 1) {
      // El archivo propio se SUMA: es el rescate del arranque en frío.
      await store.ingest(parsed.ops);
    } else {
      // El ajeno se REEMPLAZA: si su dueña compactó, lo que quitó tiene que
      // desaparecer también acá. Es seguro porque solo quita lo que ya no
      // cambia el resultado.
      await store.replaceOps(deviceId, parsed.ops);
    }

    if (deviceId !== self) {
      acks[deviceId] = parsed.header?.seen ?? null;
      const top = parsed.ops.reduce((max, op) => Math.max(max, op.ts), -Infinity);
      // `seen` nunca retrocede: si la otra purgó su op más alta, igual ya la vimos.
      if (top > (seen[deviceId] ?? -Infinity)) seen[deviceId] = top;
    }

    cursors[file.id] = file.modifiedTime;
    pulled += parsed.ops.length;
    skipped += parsed.skipped;
  }

  await store.setMeta(META_SEEN, seen);
  await store.setMeta(META_ACKS, acks);

  let ownFile = opsFiles.find((entry) => entry.deviceId === self)?.file;
  const devices = (): RemoteDevice[] => {
    const list: RemoteDevice[] = opsFiles
      .filter((entry) => entry.deviceId !== self)
      .map(({ file, deviceId }) => ({ id: deviceId, lastWrite: file.modifiedTime, isSelf: false }));
    if (ownFile) list.unshift({ id: self, lastWrite: ownFile.modifiedTime, isSelf: true });
    return list;
  };

  // Dada de baja: no se sube nada. El archivo propio queda congelado tal como
  // lo conocían las demás cuando fijaron el corte.
  if (typeof store.getState().devs[self]?.cutoff === 'number') {
    await store.setMeta(META_CURSORS, cursors);
    return { pulled, pushed: 0, skipped, pruned: 0, purged: 0, devices: devices(), retired: true };
  }

  const peers = [...new Set(opsFiles.map((entry) => entry.deviceId))].filter((d) => d !== self);
  const before = (await store.allOps()).filter((op) => op.dev === self);
  const { own, pruned, purged } = compact({ ops: await store.allOps(), self, peers, acks });
  if (pruned > 0 || purged > 0 || own.length !== before.length) {
    await store.replaceOps(self, own);
  }

  const header: FileHeader = { hdr: 1, seen };
  const content = serializeOps([...own].sort(compareOps), header);
  const hash = contentHash(content);
  const pushedHash = await store.getMeta<string>(META_PUSHED_HASH);
  let pushed = 0;

  // Se sube aunque solo haya cambiado el encabezado: el acuse es lo que deja
  // purgar a las demás.
  if (ownFile && hash !== pushedHash) {
    const saved = await drive.update(ownFile.id, content);

    // Guardar el cursor propio con el modifiedTime que devolvió la escritura
    // evita volver a bajar nuestro propio archivo en la próxima pasada.
    cursors[saved.id] = saved.modifiedTime;
    ownFile = saved;
    pushed = own.length;
    await store.setMeta(META_PUSHED_HASH, hash);
  }

  await store.setMeta(META_CURSORS, cursors);

  return { pulled, pushed, skipped, pruned, purged, devices: devices(), retired: false };
}

/**
 * FNV-1a de 32 bits. Solo decide "¿cambió lo que voy a subir?": una colisión
 * costaría saltear una subida hasta el próximo cambio, no corromper nada.
 */
function contentHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}
