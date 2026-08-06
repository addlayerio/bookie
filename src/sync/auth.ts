/**
 * Autenticación con Google vía `chrome.identity.launchWebAuthFlow`.
 *
 * Se abandonó `getAuthToken` porque su cliente OAuth es de tipo "Extensión de
 * Chrome", y hoy Google asume que ese ID corresponde a un item PUBLICADO en la
 * Chrome Web Store. Con una extensión cargada como unpacked no puede validarlo
 * y rechaza el pedido con `400 invalid_request`, sin ajuste de configuración
 * que lo arregle.
 *
 * `launchWebAuthFlow` usa un cliente de tipo "Aplicación web" con redirect a
 * `https://<extension-id>.chromiumapp.org/`, que no exige publicación. De paso
 * deja de ser específico de Google (habilita OneDrive) y funciona en Edge y
 * Firefox, no solo en Chrome.
 *
 * FLUJO IMPLÍCITO (`response_type=token`), no código + PKCE: canjear un código
 * con un cliente web exige `client_secret`, y un secreto dentro de una
 * extensión no es un secreto — cualquiera abre el bundle y lo lee. El costo es
 * que el token dura una hora; se renueva solo, en silencio, con `prompt=none`
 * mientras la sesión de Google siga viva.
 */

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

function config(): OAuthConfig | null {
  if (typeof chrome === 'undefined' || !chrome.runtime?.getManifest) return null;
  const manifest = chrome.runtime.getManifest() as {
    oauth2?: { client_id?: string; scopes?: string[] };
  };
  const clientId = manifest.oauth2?.client_id ?? '';
  const scopes = manifest.oauth2?.scopes ?? [];
  if (!clientId.endsWith('.apps.googleusercontent.com') || clientId.startsWith('REEMPLAZAR')) {
    return null;
  }
  return { clientId, scopes };
}

export function isConfigured(): boolean {
  return config() !== null;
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
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [EVER_CONNECTED_KEY]: true });
  }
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
  const cfg = config();
  if (!cfg) {
    if (!interactive) return null;
    throw new AuthError('Falta configurar el client_id de OAuth en el manifest', 'not-configured');
  }

  const stored = await readStored();
  if (stored && stored.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return stored.accessToken;

  // El token guardado ya no sirve. Se descarta antes de intentar renovarlo, para
  // no dejar uno vencido dando vueltas si la renovación falla.
  if (stored) await writeStored(null);

  const silent = await runFlow(cfg, true);
  if (silent) return silent.accessToken;
  if (!interactive) return null;

  const fresh = await runFlow(cfg, false);
  return fresh?.accessToken ?? null;
}

/** Descarta el token guardado. Se llama ante un 401, para forzar renovación. */
export async function invalidateToken(): Promise<void> {
  await writeStored(null);
}

/** Desconecta la cuenta: borra el token local y lo revoca en Google. */
export async function disconnect(): Promise<void> {
  const stored = await readStored();
  await writeStored(null);
  lastSilentFailure = null;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.remove(EVER_CONNECTED_KEY);
  }
  if (!stored) return;
  await fetch(`${REVOKE_ENDPOINT}?token=${encodeURIComponent(stored.accessToken)}`, {
    method: 'POST',
  }).catch(() => undefined);
}
