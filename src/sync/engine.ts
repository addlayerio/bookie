import { compareOps, type Op } from '../core/types';
import { FOLDER_MIME, type DriveApi, type DriveFile } from './drive';
import { parseOps, serializeOps } from './jsonl';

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
export const META_PUSHED_COUNT = 'sync:pushedCount';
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
  devices: RemoteDevice[];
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
 * Una pasada completa: primero bajar, después subir.
 *
 * El orden importa. Bajamos TAMBIÉN nuestro propio archivo cuando no tenemos
 * cursor de él (arranque en frío, o IndexedDB limpiada). Sin eso, una máquina
 * que perdió su log local sobreescribiría su archivo remoto con menos datos de
 * los que tenía. Bajar primero garantiza que lo que subimos sea un superconjunto.
 */
export async function syncOnce(store: SyncStore, drive: DriveApi): Promise<SyncResult> {
  const all = await drive.list();
  const opsFiles = all
    .map((file) => ({ file, deviceId: opsFileDeviceId(file.name) }))
    .filter((entry): entry is { file: DriveFile; deviceId: string } => entry.deviceId !== null);

  const cursors = (await store.getMeta<Record<string, string>>(META_CURSORS)) ?? {};
  let pulled = 0;
  let skipped = 0;

  for (const { file } of opsFiles) {
    // Si `modifiedTime` no cambió, el contenido tampoco: no hace falta bajarlo.
    if (cursors[file.id] === file.modifiedTime) continue;

    const content = await drive.download(file.id);
    const parsed = parseOps(content);
    await store.ingest(parsed.ops);

    cursors[file.id] = file.modifiedTime;
    pulled += parsed.ops.length;
    skipped += parsed.skipped;
  }

  const ownName = opsFileName(store.deviceId);
  const ownOps = (await store.allOps())
    .filter((op) => op.dev === store.deviceId)
    .sort(compareOps);

  const pushedCount = (await store.getMeta<number>(META_PUSHED_COUNT)) ?? 0;
  let pushed = 0;
  let ownFile = opsFiles.find((entry) => entry.deviceId === store.deviceId)?.file;

  // El log es append-only y las ops nunca se modifican, así que la cantidad
  // alcanza como cursor de "qué falta subir".
  if (ownOps.length > 0 && ownOps.length !== pushedCount) {
    const content = serializeOps(ownOps);
    const saved = ownFile
      ? await drive.update(ownFile.id, content)
      : await drive.create(ownName, content, await ensureFolder(store, drive, all));

    // Guardar el cursor propio con el modifiedTime que devolvió la escritura
    // evita volver a bajar nuestro propio archivo en la próxima pasada.
    cursors[saved.id] = saved.modifiedTime;
    ownFile = saved;
    pushed = ownOps.length;
    await store.setMeta(META_PUSHED_COUNT, ownOps.length);
  }

  await store.setMeta(META_CURSORS, cursors);

  const devices: RemoteDevice[] = opsFiles
    .filter((entry) => entry.deviceId !== store.deviceId)
    .map(({ file, deviceId }) => ({ id: deviceId, lastWrite: file.modifiedTime, isSelf: false }));

  if (ownFile) {
    devices.unshift({ id: store.deviceId, lastWrite: ownFile.modifiedTime, isSelf: true });
  }

  return { pulled, pushed, skipped, devices };
}
