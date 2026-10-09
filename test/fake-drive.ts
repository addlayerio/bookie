import { FOLDER_MIME, type DriveApi, type DriveFile } from '../src/sync/drive';
import type { SyncStore } from '../src/sync/engine';
import { Device } from './device';

/**
 * Drive en memoria. Modela lo que importa del servicio real:
 *
 *  - `modifiedTime` cambia en cada escritura (es el cursor de cambio)
 *  - escribir REEMPLAZA el archivo entero (Drive no tiene append)
 *  - los archivos son visibles para todas las máquinas de la misma cuenta
 *
 * También cuenta las descargas, para poder afirmar que no se rebaja lo que no
 * cambió — que es lo que hace barato el sync.
 */
export class FakeDrive implements DriveApi {
  private files = new Map<string, DriveFile & { content: string; parentId: string }>();
  private seq = 0;
  downloads = 0;
  uploads = 0;

  async list(): Promise<DriveFile[]> {
    return [...this.files.values()].map(({ id, name, modifiedTime, mimeType }) => ({
      id,
      name,
      modifiedTime,
      mimeType,
    }));
  }

  async createFolder(name: string): Promise<DriveFile> {
    const id = `folder-${++this.seq}`;
    this.files.set(id, {
      id,
      name,
      content: '',
      parentId: 'appDataFolder',
      modifiedTime: this.stamp(),
      mimeType: FOLDER_MIME,
    });
    return this.meta(id);
  }

  async download(id: string): Promise<string> {
    const file = this.files.get(id);
    if (!file) throw new Error(`404 ${id}`);
    this.downloads++;
    return file.content;
  }

  async create(name: string, content: string, parentId = 'appDataFolder'): Promise<DriveFile> {
    const id = `file-${++this.seq}`;
    this.files.set(id, { id, name, content, parentId, modifiedTime: this.stamp() });
    this.uploads++;
    return this.meta(id);
  }

  async update(id: string, content: string): Promise<DriveFile> {
    const file = this.files.get(id);
    if (!file) throw new Error(`404 ${id}`);
    file.content = content;
    file.modifiedTime = this.stamp();
    this.uploads++;
    return this.meta(id);
  }

  // --- Ayudas para los tests ---

  contentOf(name: string): string | undefined {
    return [...this.files.values()].find((f) => f.name === name)?.content;
  }

  /** Simula una escritura cortada por la mitad. */
  truncate(name: string, keepChars: number): void {
    const file = [...this.files.values()].find((f) => f.name === name);
    if (!file) throw new Error(`no existe ${name}`);
    file.content = file.content.slice(0, keepChars);
    file.modifiedTime = this.stamp();
  }

  /** Solo archivos de datos, sin carpetas. */
  names(): string[] {
    return [...this.files.values()]
      .filter((f) => f.mimeType !== FOLDER_MIME)
      .map((f) => f.name)
      .sort();
  }

  folderNames(): string[] {
    return [...this.files.values()]
      .filter((f) => f.mimeType === FOLDER_MIME)
      .map((f) => f.name)
      .sort();
  }

  /** Nombre de la carpeta que contiene un archivo, o null si está en la raíz. */
  parentNameOf(fileName: string): string | null {
    const file = [...this.files.values()].find((f) => f.name === fileName);
    if (!file || file.parentId === 'appDataFolder') return null;
    return this.files.get(file.parentId)?.name ?? null;
  }

  /** Inyecta un archivo tal como lo dejaría una versión vieja: suelto en la raíz. */
  seedLegacyFile(name: string, content: string): void {
    const id = `legacy-${++this.seq}`;
    this.files.set(id, {
      id,
      name,
      content,
      parentId: 'appDataFolder',
      modifiedTime: this.stamp(),
    });
  }

  resetCounters(): void {
    this.downloads = 0;
    this.uploads = 0;
  }

  private meta(id: string): DriveFile {
    const { id: fileId, name, modifiedTime } = this.files.get(id)!;
    return { id: fileId, name, modifiedTime };
  }

  /** Reloj lógico: `Date.now()` no avanza entre dos escrituras seguidas. */
  private stamp(): string {
    return `t${++this.seq}`;
  }
}

/** Adapta el `Device` en memoria a lo que espera el motor de sync. */
export class FakeStore implements SyncStore {
  private meta = new Map<string, unknown>();

  constructor(readonly device: Device) {}

  get deviceId(): string {
    return this.device.id;
  }

  async allOps(): Promise<typeof this.device.ops> {
    return this.device.ops;
  }

  async ingest(ops: typeof this.device.ops): Promise<unknown> {
    return this.device.ingest(ops);
  }

  async replaceOps(deviceId: string, ops: typeof this.device.ops): Promise<unknown> {
    return this.device.replaceOps(deviceId, ops);
  }

  getState(): typeof this.device.state {
    return this.device.state;
  }

  async getMeta<T>(key: string): Promise<T | undefined> {
    return this.meta.get(key) as T | undefined;
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    this.meta.set(key, value);
  }

  /** Simula perder IndexedDB conservando la identidad de la máquina. */
  wipeLocalOps(): void {
    this.device.ops = [];
  }
}
