import { getToken, invalidateToken } from './auth';

/**
 * Cliente mínimo de Google Drive, restringido a `appDataFolder`.
 *
 * appDataFolder es una carpeta oculta y exclusiva de esta extensión, atada a la
 * cuenta Google. Dos máquinas con la misma cuenta ven la misma carpeta — que es
 * exactamente el mecanismo de sincronización.
 */

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const MIME = 'application/x-ndjson';

export const FOLDER_MIME = 'application/vnd.google-apps.folder';

export interface DriveFile {
  id: string;
  name: string;
  /** Cursor de cambio: si no varió, el contenido tampoco. */
  modifiedTime: string;
  mimeType?: string;
}

/** Superficie que usa el motor de sync. Los tests la implementan en memoria. */
export interface DriveApi {
  /** Todo lo que hay en el espacio de la app, incluido lo que está en subcarpetas. */
  list(): Promise<DriveFile[]>;
  download(id: string): Promise<string>;
  create(name: string, content: string, parentId?: string): Promise<DriveFile>;
  update(id: string, content: string): Promise<DriveFile>;
  createFolder(name: string): Promise<DriveFile>;
}

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'DriveError';
  }
}

export class GoogleDrive implements DriveApi {
  /**
   * Lista TODO el espacio de la app, sin filtrar por carpeta padre.
   *
   * Es a propósito. Si dos máquinas crean la carpeta `Bookie/` a la vez quedan
   * dos carpetas, y filtrando por padre cada una vería solo la suya y jamás se
   * encontrarían. Listando plano, los archivos aparecen estén donde estén.
   */
  async list(): Promise<DriveFile[]> {
    const params = new URLSearchParams({
      spaces: 'appDataFolder',
      fields: 'files(id,name,modifiedTime,mimeType)',
      pageSize: '500',
    });
    const data = await this.request<{ files?: DriveFile[] }>(`${API}/files?${params}`);
    return data.files ?? [];
  }

  async createFolder(name: string): Promise<DriveFile> {
    return this.request<DriveFile>(`${API}/files?fields=id,name,modifiedTime,mimeType`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, parents: ['appDataFolder'], mimeType: FOLDER_MIME }),
    });
  }

  async download(id: string): Promise<string> {
    return this.request<string>(`${API}/files/${id}?alt=media`, {}, 'text');
  }

  /**
   * Crear se hace en dos pasos: metadata primero y contenido después.
   *
   * Se evita `uploadType=multipart` a propósito — arma el cuerpo con un
   * boundary que no puede aparecer en el contenido, y garantizarlo con datos
   * arbitrarios es una fuente de bugs silenciosos. Dos requests, y solo la
   * primera vez.
   */
  async create(name: string, content: string, parentId = 'appDataFolder'): Promise<DriveFile> {
    const created = await this.request<DriveFile>(`${API}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, parents: [parentId], mimeType: MIME }),
    });
    return this.update(created.id, content);
  }

  /** Drive no tiene API de append: escribir es reemplazar el archivo entero. */
  async update(id: string, content: string): Promise<DriveFile> {
    const params = new URLSearchParams({ uploadType: 'media', fields: 'id,name,modifiedTime' });
    return this.request<DriveFile>(`${UPLOAD}/files/${id}?${params}`, {
      method: 'PATCH',
      headers: { 'Content-Type': MIME },
      body: content,
    });
  }

  /**
   * Request autenticada, con un reintento ante 401.
   *
   * El reintento no es opcional: Chrome cachea el token y lo sigue entregando
   * después de vencido, así que el primer 401 es esperable y se resuelve
   * descartando el token del caché y pidiendo uno nuevo.
   */
  private async request<T>(url: string, init: RequestInit = {}, as: 'json' | 'text' = 'json'): Promise<T> {
    let token = await getToken(false);
    if (!token) throw new DriveError('Sin autorizar', 401);

    let response = await fetch(url, withAuth(init, token));

    if (response.status === 401) {
      // El token guardado puede haber sido revocado antes de vencer. Se descarta
      // y se pide uno nuevo en silencio; si tampoco sale, hay que reconectar.
      await invalidateToken();
      token = await getToken(false);
      if (!token) throw new DriveError('Sin autorizar', 401);
      response = await fetch(url, withAuth(init, token));
    }

    if (!response.ok) {
      throw new DriveError(describeDriveError(response.status, await response.text()), response.status);
    }

    return (as === 'text' ? await response.text() : await response.json()) as T;
  }
}

/**
 * Convierte la respuesta de error en algo legible.
 *
 * Google devuelve `{"error":{"code":403,"message":"…"}}`, y el `message` suele
 * ser accionable —incluso trae el link para arreglarlo—. Mostrar el JSON entero
 * lo esconde adentro de un muro de llaves y comillas.
 */
export function describeDriveError(status: number, body: string): string {
  try {
    const message = (JSON.parse(body) as { error?: { message?: unknown } })?.error?.message;
    if (typeof message === 'string' && message) return message;
  } catch {
    // Cuerpo que no es JSON (un HTML de error, una respuesta vacía): sigue abajo.
  }
  return body ? `${status} ${body}`.slice(0, 300) : `Error ${status}`;
}

function withAuth(init: RequestInit, token: string): RequestInit {
  return {
    ...init,
    headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
  };
}
