/**
 * Autenticación con Google. Dos caminos, en orden de preferencia.
 *
 * 1. `chrome.identity.getAuthToken` — el bueno. Chrome administra el token:
 *    lo cachea, lo renueva contra la cuenta con la que está logueado el
 *    navegador, y nada de eso pasa por código nuestro. Requiere un cliente
 *    OAuth de tipo "Extensión de Chrome" atado al ID del item PUBLICADO en la
 *    Web Store; con una extensión sin publicar devuelve `400 invalid_request`.
 *
 * 2. `chrome.identity.launchWebAuthFlow` — el respaldo, para la versión cargada
 *    sin empaquetar, cuyo ID no coincide con el item publicado. Usa un cliente
 *    "Aplicación web" con redirect a `chromiumapp.org`, que no exige publicación.
 *
 * POR QUÉ EL ORDEN IMPORTA. El camino 2 usa flujo implícito
 * (`response_type=token`) en vez de código + PKCE, porque canjear un código con
 * un cliente web exige `client_secret` y un secreto dentro de una extensión no
 * es un secreto: cualquiera abre el bundle y lo lee. La consecuencia es que el
 * token dura una hora y no hay refresh token, así que hay que renovarlo a mano
 * con `prompt=none` — y esa renovación es frágil: falla si la sesión de Google
 * necesita revalidarse o si hay varias cuentas y ninguna pista de cuál usar.
 *
 * Ese era el origen de las desconexiones espontáneas: el mecanismo, no el
 * permiso. El camino 1 lo elimina de raíz.
 */

import { SCOPES, WEB_CLIENT_ID } from './oauth-config';

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const TOKEN_STORAGE_KEY = 'bookie:googleToken';
/** Margen antes del vencimiento real, para no usar un token que expira en vuelo. */
const EXPIRY_MARGIN_MS = 60_000;

export class AuthError extends Error {
  constructor(
    message: string,
    readonly kind: 'unavailable' | 'denied' | 'not-configured',
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

interface StoredToken {
  accessToken: string;
  expiresAt: number;
}

const EVER_CONNECTED_KEY = 'bookie:everConnected';

/**
 * Motivo del último fallo de renovación silenciosa.
 *
 * Existe porque una renovación silenciosa que falla NO es una excepción: es un
 * camino esperado y se resuelve devolviendo `null`. Pero sin registrar el
 * porqué, la interfaz solo puede decir "desconectado", que es indistinguible de
 * no haber conectado nunca — y deja al usuario sin nada que hacer más que
 * reconectar a ciegas cada vez.
 */
let lastSilentFailure: string | null = null;

export function lastAuthFailure(): string | null {
  return lastSilentFailure;
}

/** ¿El usuario autorizó alguna vez en esta máquina? Distingue "expiró" de "nunca conectó". */
export async function hasEverConnected(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return false;
  const data = await chrome.storage.local.get(EVER_CONNECTED_KEY);
  return data[EVER_CONNECTED_KEY] === true;
}

function identity(): typeof chrome.identity | null {
  return typeof chrome !== 'undefined' && chrome.identity ? chrome.identity : null;
}

export function isAvailable(): boolean {
  return identity() !== null;
}

interface OAuthConfig {
  clientId: string;
  scopes: string[];
}

function isUsableClientId(id: string): boolean {
  return id.endsWith('.apps.googleusercontent.com') && !id.startsWith('REEMPLAZAR');
}

/** Config del camino de respaldo (cliente "Aplicación web"). */
function webConfig(): OAuthConfig | null {
  if (typeof chrome === 'undefined') return null;
  if (!isUsableClientId(WEB_CLIENT_ID)) return null;
  return { clientId: WEB_CLIENT_ID, scopes: SCOPES };
}

/** ¿El manifest tiene un cliente de tipo "Extensión de Chrome" para `getAuthToken`? */
function manifestClientId(): string | null {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getManifest) return null;
  const manifest = chrome.runtime.getManifest() as { oauth2?: { client_id?: string } };
  const id = manifest.oauth2?.client_id ?? '';
  return isUsableClientId(id) ? id : null;
}

export function isConfigured(): boolean {
  return manifestClientId() !== null || webConfig() !== null;
}

/** `https://<extension-id>.chromiumapp.org/` — lo que se registra en Cloud Console. */
export function redirectUri(): string {
  const api = identity();
  return api ? api.getRedirectURL() : '';
}

/**
 * Arma la URL de autorización.
 *
 * Exportada y pura para poder testearla: es donde se cuelan los errores que
 * después aparecen como un `invalid_request` opaco en una pantalla de Google.
 */
export function buildAuthUrl(opts: {
  clientId: string;
  scopes: string[];
  redirectUri: string;
  state: string;
  /** Silencioso: falla en vez de mostrar UI si hace falta interacción. */
  silent: boolean;
  loginHint?: string;
}): string {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    response_type: 'token',
    redirect_uri: opts.redirectUri,
    scope: opts.scopes.join(' '),
    state: opts.state,
  });
  if (opts.silent) params.set('prompt', 'none');
  if (opts.loginHint) params.set('login_hint', opts.loginHint);
  return `${AUTH_ENDPOINT}?${params}`;
}

/**
 * Motivo del rechazo, tal como lo devuelve Google.
 *
 * Se traducen los que uno se come de verdad configurando la app. El texto
 * genérico de Google ("no se pudo autorizar") no dice qué arreglar, y adivinarlo
 * cuesta horas.
 */
const ERROR_HINTS: Record<string, string> = {
  access_denied:
    'Google bloqueó el acceso. Si la app está en modo Testing, agregá tu cuenta ' +
    'como usuario de prueba en la pantalla de consentimiento (sección "Público").',
  admin_policy_enforced:
    'Una política de tu organización bloquea este acceso. Probá con una cuenta personal.',
  invalid_request:
    'La solicitud no es válida. Revisá que el URI de redireccionamiento registrado ' +
    'coincida exactamente con el que muestra el panel, en Detalles técnicos.',
  invalid_client:
    'El client_id del manifest no corresponde a un cliente OAuth válido de este proyecto.',
  invalid_scope: 'El scope pedido no está autorizado para este cliente.',
  redirect_uri_mismatch:
    'El URI de redireccionamiento no coincide con ninguno de los registrados. ' +
    'Copiá el de abajo y pegalo en "URIs de redireccionamiento autorizados" ' +
    'de tu cliente OAuth (no en "Orígenes autorizados de JavaScript").',
};

export interface RedirectResult {
  token?: { accessToken: string; expiresIn: number };
  /** Código crudo de Google, si rechazó. */
  error?: string;
  /** Explicación accionable, cuando el código es uno conocido. */
  hint?: string;
}

/**
 * Interpreta el redirect final.
 *
 * En el flujo implícito la respuesta viene en el FRAGMENTO (`#access_token=…`),
 * no en la query: el fragmento no viaja al servidor, que es justamente el punto.
 * Aceptarlo desde la query permitiría inyectar un token con un redirect ajeno.
 */
export function parseRedirect(url: string, expectedState: string): RedirectResult {
  const hash = url.split('#')[1];
  if (!hash) return { error: 'no_fragment' };

  const params = new URLSearchParams(hash);
  // El `state` vuelve tal cual: si no coincide, la respuesta no es de nuestro pedido.
  if (params.get('state') !== expectedState) return { error: 'state_mismatch' };

  const error = params.get('error');
  if (error) return { error, hint: ERROR_HINTS[error] };

  const accessToken = params.get('access_token');
  if (!accessToken) return { error: 'no_token' };

  return { token: { accessToken, expiresIn: Number(params.get('expires_in') ?? 3600) } };
}

function randomState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readStored(): Promise<StoredToken | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const data = await chrome.storage.local.get(TOKEN_STORAGE_KEY);
  return (data[TOKEN_STORAGE_KEY] as StoredToken | undefined) ?? null;
}

async function writeStored(token: StoredToken | null): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  if (token) await chrome.storage.local.set({ [TOKEN_STORAGE_KEY]: token });
  else await chrome.storage.local.remove(TOKEN_STORAGE_KEY);
}

/**
 * Camino 1: token administrado por Chrome.
 *
 * Devuelve `null` —sin tirar excepción— cuando este camino no está disponible:
 * sin cliente de Extensión en el manifest, o con un ID que no corresponde al
 * item publicado (el caso de la versión cargada sin empaquetar). Ahí manda el
 * respaldo, así que un fallo acá es esperado y no un error que mostrar.
 */
/**
 * Señales de que el cliente OAuth existe y solo falta que el usuario autorice.
 *
 * Distinguir esto es lo que evita mostrarle una pantalla de error de Google
 * antes de caer al respaldo. Cualquier otro fallo —cliente mal configurado,
 * navegador sin las claves de API de Google, como Brave— significa que este
 * camino NO va a andar por más que se insista con una ventana.
 */
const CAN_PROMPT = /not granted|revoked|user is not signed in|no puede/i;

interface ManagedProbe {
  token: string | null;
  /** ¿Vale la pena abrirle una ventana al usuario por este camino? */
  canPrompt: boolean;
}

/**
 * Prueba el camino administrado SIN mostrar nada.
 *
 * Siempre en silencio: si `getAuthToken` no puede funcionar en este navegador o
 * con este cliente, pedirlo de forma interactiva le abre al usuario una pantalla
 * de "Acceso bloqueado" que después se resuelve sola por el respaldo. Parece que
 * la extensión está rota cuando en realidad está funcionando.
 */
async function probeManaged(): Promise<ManagedProbe> {
  const api = identity();
  if (!api?.getAuthToken || !manifestClientId()) return { token: null, canPrompt: false };

  return new Promise((resolve) => {
    api.getAuthToken({ interactive: false }, (result: unknown) => {
      const error = chrome.runtime.lastError;
      if (error) {
        const message = error.message ?? '';
        console.debug('[bookie] getAuthToken silencioso falló:', message);
        return resolve({ token: null, canPrompt: CAN_PROMPT.test(message) });
      }
      resolve({ token: normalizeToken(result), canPrompt: true });
    });
  });
}

/** Pide autorización por el camino administrado. Solo tras un probe favorable. */
async function requestManaged(): Promise<string | null> {
  const api = identity();
  if (!api?.getAuthToken) return null;

  return new Promise((resolve) => {
    api.getAuthToken({ interactive: true }, (result: unknown) => {
      const error = chrome.runtime.lastError;
      if (error) {
        console.debug('[bookie] getAuthToken interactivo falló:', error.message);
        return resolve(null);
      }
      resolve(normalizeToken(result));
    });
  });
}

async function adoptManaged(token: string): Promise<string> {
  managedTokenInUse = true;
  lastSilentFailure = null;
  await markEverConnected();
  return token;
}

/**
 * Recuerda qué camino entregó el token vigente.
 *
 * Hace falta al invalidarlo: descartar un token administrado por Chrome exige
 * `removeCachedAuthToken`, mientras que el del respaldo se borra del storage.
 * Limpiar el lugar equivocado deja el token muerto en circulación.
 */
let managedTokenInUse = false;

/**
 * El shape del callback de `getAuthToken` cambió entre versiones de Chrome:
 * primero un string, después un objeto `{ token, grantedScopes }`. Se aceptan
 * los dos, porque la extensión corre en cualquiera de las dos.
 */
function normalizeToken(result: unknown): string | null {
  if (typeof result === 'string') return result || null;
  if (result && typeof result === 'object' && 'token' in result) {
    const token = (result as { token?: unknown }).token;
    return typeof token === 'string' ? token : null;
  }
  return null;
}

async function markEverConnected(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [EVER_CONNECTED_KEY]: true });
}

/** Corre el flujo y devuelve el token, o null si hacía falta UI y era silencioso. */
async function runFlow(cfg: OAuthConfig, silent: boolean): Promise<StoredToken | null> {
  const api = identity();
  if (!api) throw new AuthError('chrome.identity no está disponible', 'unavailable');

  const state = randomState();
  const url = buildAuthUrl({
    clientId: cfg.clientId,
    scopes: cfg.scopes,
    redirectUri: redirectUri(),
    state,
    silent,
  });

  // Se loguea el pedido completo: cuando Google rechaza, la pantalla que ve el
  // usuario no dice qué parámetro está mal, y compararlo con lo registrado en
  // Cloud Console es la única forma de resolverlo.
  if (!silent) console.info('[bookie] autorización →', url);

  const outcome = await new Promise<{ redirect: string | null; lastError: string | null }>(
    (resolve) => {
      api.launchWebAuthFlow({ url, interactive: !silent }, (result) => {
        // En modo silencioso, "hace falta interacción" es un camino esperado y
        // no una excepción. Pero el motivo hay que GUARDARLO: sin él la
        // interfaz solo puede decir "desconectado" y nadie sabe por qué.
        resolve({ redirect: result ?? null, lastError: chrome.runtime.lastError?.message ?? null });
      });
    },
  );

  if (!outcome.redirect) {
    const reason = outcome.lastError ?? 'Chrome no devolvió una respuesta';
    if (silent) {
      lastSilentFailure = reason;
      console.info('[bookie] renovación silenciosa falló:', reason);
      return null;
    }
    throw new AuthError(`No se completó la autorización: ${reason}`, 'denied');
  }

  const parsed = parseRedirect(outcome.redirect, state);
  if (!parsed.token) {
    // Se propaga el motivo de Google, no un mensaje genérico: es la diferencia
    // entre saber qué arreglar y probar a ciegas.
    const detail = parsed.hint ?? `Google rechazó la autorización (${parsed.error}).`;
    if (silent) {
      lastSilentFailure = detail;
      console.info('[bookie] renovación silenciosa rechazada:', parsed.error, detail);
      return null;
    }
    throw new AuthError(detail, 'denied');
  }

  const token: StoredToken = {
    accessToken: parsed.token.accessToken,
    expiresAt: Date.now() + parsed.token.expiresIn * 1000,
  };
  await writeStored(token);
  lastSilentFailure = null;
  managedTokenInUse = false;
  await markEverConnected();
  return token;
}

/**
 * Token de acceso vigente.
 *
 * Con `interactive: false` nunca muestra UI: usa el guardado si sirve, si no
 * prueba renovarlo en silencio, y si tampoco se puede devuelve `null`. Eso es
 * lo que permite sincronizar al abrir una pestaña sin molestar a nadie.
 */
export async function getToken(interactive: boolean): Promise<string | null> {
  // Camino 1, siempre en silencio: si anda, no hay nada que renovar a mano y
  // el problema de las desconexiones espontáneas desaparece.
  const probe = await probeManaged();
  if (probe.token) return adoptManaged(probe.token);

  const cfg = webConfig();
  if (!cfg) {
    if (!interactive) return null;
    throw new AuthError('Falta configurar el client_id de OAuth', 'not-configured');
  }

  const stored = await readStored();
  if (stored && stored.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return stored.accessToken;

  // El token guardado ya no sirve. Se descarta antes de intentar renovarlo, para
  // no dejar uno vencido dando vueltas si la renovación falla.
  if (stored) await writeStored(null);

  const silent = await runFlow(cfg, true);
  if (silent) return silent.accessToken;
  if (!interactive) return null;

  // Recién acá se muestra algo, y solo por el camino que puede prosperar. Si el
  // probe dijo que este navegador o este cliente no sirven, se va derecho al
  // respaldo en vez de abrir una ventana condenada a fallar.
  if (probe.canPrompt) {
    const managed = await requestManaged();
    if (managed) return adoptManaged(managed);
  }

  const fresh = await runFlow(cfg, false);
  return fresh?.accessToken ?? null;
}

/**
 * Descarta el token vigente. Se llama ante un 401, para forzar renovación.
 *
 * Hay que limpiar el lugar correcto según qué camino lo entregó: el
 * administrado vive en el caché de Chrome y se saca con `removeCachedAuthToken`;
 * el del respaldo, en el storage local. Chrome sigue entregando un token
 * cacheado aunque el servidor ya lo haya rechazado, así que borrar el lugar
 * equivocado deja la sincronización rota hasta reiniciar el navegador.
 */
export async function invalidateToken(): Promise<void> {
  const api = identity();
  if (managedTokenInUse && api?.removeCachedAuthToken) {
    const token = await currentManagedToken();
    if (token) {
      await new Promise<void>((resolve) => api.removeCachedAuthToken({ token }, () => resolve()));
    }
    managedTokenInUse = false;
  }
  await writeStored(null);
}

/** Desconecta la cuenta: borra el token local y lo revoca en Google. */
export async function disconnect(): Promise<void> {
  const stored = await readStored();

  // Se pide el token administrado ANTES de limpiar nada: es el único momento en
  // que se lo puede obtener para revocarlo. Sin esto, desconectar borraría lo
  // local pero dejaría el permiso vivo en la cuenta de Google.
  const managed = await currentManagedToken();

  await invalidateToken();
  await writeStored(null);
  lastSilentFailure = null;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.remove(EVER_CONNECTED_KEY);
  }

  for (const token of [managed, stored?.accessToken]) {
    if (!token) continue;
    await fetch(`${REVOKE_ENDPOINT}?token=${encodeURIComponent(token)}`, {
      method: 'POST',
    }).catch(() => undefined);
  }
}

/** Token administrado vigente, sin pedir interacción. `null` si no hay. */
async function currentManagedToken(): Promise<string | null> {
  const api = identity();
  if (!api?.getAuthToken || !manifestClientId()) return null;
  return new Promise((resolve) => {
    api.getAuthToken({ interactive: false }, (result: unknown) => {
      void chrome.runtime.lastError;
      resolve(normalizeToken(result));
    });
  });
}
