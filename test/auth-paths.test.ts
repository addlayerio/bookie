import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Elección de camino de autenticación.
 *
 * Existe por el bug de las desconexiones espontáneas: el flujo implícito de
 * respaldo entrega un token de una hora sin refresh token, y renovarlo a mano
 * con `prompt=none` falla cada tanto. `getAuthToken` no tiene ese problema
 * porque el token lo administra Chrome — pero solo funciona en la versión
 * publicada. De ahí el orden, y de ahí que haya que fijarlo con tests.
 */

const EXT_CLIENT = '111-extension.apps.googleusercontent.com';

interface StubOptions {
  /** client_id en el manifest: null simula que no hay cliente de Extensión. */
  manifestClientId?: string | null;
  /** Qué devuelve getAuthToken: un token, o null para simular que falla. */
  managedToken?: string | null;
  /** Qué devuelve launchWebAuthFlow como URL de redirect. */
  webRedirect?: (url: string) => string | null;
}

interface Calls {
  getAuthToken: number;
  launchWebAuthFlow: number;
}

function installChromeStub(opts: StubOptions): Calls {
  const calls: Calls = { getAuthToken: 0, launchWebAuthFlow: 0 };
  const store = new Map<string, unknown>();
  const runtime: Record<string, unknown> = {
    id: 'testext',
    getURL: (p: string) => `chrome-extension://testext${p}`,
    getManifest: () => ({
      oauth2:
        opts.manifestClientId === null
          ? undefined
          : { client_id: opts.manifestClientId ?? EXT_CLIENT },
    }),
    lastError: undefined,
  };

  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime,
    identity: {
      getRedirectURL: () => 'https://testext.chromiumapp.org/',
      getAuthToken: (_d: unknown, cb: (t: unknown) => void) => {
        calls.getAuthToken++;
        const token = opts.managedToken ?? null;
        runtime.lastError = token ? undefined : { message: 'OAuth2 not granted or revoked.' };
        cb(token);
        runtime.lastError = undefined;
      },
      removeCachedAuthToken: (_d: unknown, cb: () => void) => cb(),
      launchWebAuthFlow: (d: { url: string }, cb: (u: unknown) => void) => {
        calls.launchWebAuthFlow++;
        const redirect = opts.webRedirect?.(d.url) ?? null;
        runtime.lastError = redirect ? undefined : { message: 'User did not approve access.' };
        cb(redirect ?? undefined);
        runtime.lastError = undefined;
      },
    },
    storage: {
      local: {
        get: async (k: string) => ({ [k]: store.get(k) }),
        set: async (obj: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(obj)) store.set(k, v);
        },
        remove: async (k: string) => void store.delete(k),
      },
    },
  };

  return calls;
}

/** Redirect exitoso del flujo implícito, respetando el `state` que se pidió. */
function successfulWebRedirect(url: string): string {
  const state = new URL(url).searchParams.get('state')!;
  return `https://testext.chromiumapp.org/#access_token=web-token&expires_in=3600&state=${state}`;
}

/** El módulo guarda estado entre llamadas, así que se recarga en cada test. */
async function freshAuth(): Promise<typeof import('../src/sync/auth')> {
  vi.resetModules();
  return import('../src/sync/auth');
}

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe('elección de camino', () => {
  it('prefiere el token administrado por Chrome y ni toca el respaldo', async () => {
    const calls = installChromeStub({ managedToken: 'managed-token' });
    const auth = await freshAuth();

    expect(await auth.getToken(false)).toBe('managed-token');
    expect(calls.getAuthToken).toBe(1);
    // Lo importante: no se corre el flujo implícito, que es el que caduca.
    expect(calls.launchWebAuthFlow).toBe(0);
  });

  it('cae al flujo web cuando getAuthToken falla', async () => {
    // Es el caso de la versión cargada sin empaquetar: su ID de extensión no
    // coincide con el item publicado, así que Chrome rechaza el pedido.
    const calls = installChromeStub({
      managedToken: null,
      webRedirect: successfulWebRedirect,
    });
    const auth = await freshAuth();

    expect(await auth.getToken(false)).toBe('web-token');
    expect(calls.getAuthToken).toBe(1);
    expect(calls.launchWebAuthFlow).toBe(1);
  });

  it('sin cliente de Extensión en el manifest, no intenta el camino administrado', async () => {
    const calls = installChromeStub({
      manifestClientId: null,
      webRedirect: successfulWebRedirect,
    });
    const auth = await freshAuth();

    expect(await auth.getToken(false)).toBe('web-token');
    expect(calls.getAuthToken).toBe(0);
    expect(calls.launchWebAuthFlow).toBe(1);
  });

  it('un token administrado no se guarda en el storage local', async () => {
    // Lo administra Chrome: duplicarlo en storage crearía una segunda copia que
    // vence por su cuenta y que habría que invalidar aparte.
    installChromeStub({ managedToken: 'managed-token' });
    const auth = await freshAuth();
    await auth.getToken(false);

    const stored = await chrome.storage.local.get('bookie:googleToken');
    expect(stored['bookie:googleToken']).toBeUndefined();
  });

  it('cualquiera de los dos caminos marca que ya se conectó alguna vez', async () => {
    // Es lo que distingue "sesión caducada" de "nunca conectaste" en el panel.
    installChromeStub({ managedToken: 'managed-token' });
    const managed = await freshAuth();
    await managed.getToken(false);
    expect(await managed.hasEverConnected()).toBe(true);

    installChromeStub({ managedToken: null, webRedirect: successfulWebRedirect });
    const web = await freshAuth();
    await web.getToken(false);
    expect(await web.hasEverConnected()).toBe(true);
  });

  it('si fallan los dos caminos devuelve null sin explotar', async () => {
    const calls = installChromeStub({ managedToken: null, webRedirect: () => null });
    const auth = await freshAuth();

    expect(await auth.getToken(false)).toBeNull();
    expect(calls.getAuthToken).toBe(1);
    expect(calls.launchWebAuthFlow).toBe(1);
    // Y deja registrado el porqué, para poder mostrarlo.
    expect(auth.lastAuthFailure()).toContain('did not approve');
  });

  it('reusa el token del flujo web mientras siga vigente', async () => {
    const calls = installChromeStub({ managedToken: null, webRedirect: successfulWebRedirect });
    const auth = await freshAuth();

    await auth.getToken(false);
    await auth.getToken(false);

    // La segunda vez sale del storage: renovar de más es justamente lo que
    // dispara los fallos de `prompt=none`.
    expect(calls.launchWebAuthFlow).toBe(1);
  });
});
