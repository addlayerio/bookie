import { describe, expect, it } from 'vitest';
import { buildAuthUrl, parseRedirect } from '../src/sync/auth';

/**
 * Tests de las dos funciones puras del flujo OAuth.
 *
 * Existen porque un error acá no se ve como un error: se ve como una pantalla
 * de Google diciendo `400 invalid_request`, sin indicar qué parámetro está mal.
 * Depurar eso a ojo cuesta horas; estas aserciones cuestan milisegundos.
 */

/**
 * Valores de ejemplo, sin relación con la configuración real.
 *
 * El `clientId` y el `redirectUri` son entradas cualquiera: lo que se prueba es
 * que `buildAuthUrl` las coloque en el parámetro correcto y bien escapadas, no
 * que valgan algo en particular. En runtime el redirect ni siquiera sale de un
 * archivo — lo arma `chrome.identity.getRedirectURL()` con el ID de la
 * extensión que esté corriendo.
 *
 * Van deliberadamente falsos para que nadie los confunda con configuración que
 * haya que mantener sincronizada con Cloud Console.
 */
const BASE = {
  clientId: 'id-de-cliente-de-ejemplo.apps.googleusercontent.com',
  scopes: ['https://www.googleapis.com/auth/drive.appdata'],
  redirectUri: 'https://ejemplo-de-test.chromiumapp.org/',
  state: 'deadbeef',
  silent: false,
};

describe('URL de autorización', () => {
  it('lleva los parámetros que Google exige', () => {
    const url = new URL(buildAuthUrl(BASE));

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe(BASE.clientId);
    expect(url.searchParams.get('redirect_uri')).toBe(BASE.redirectUri);
    expect(url.searchParams.get('state')).toBe('deadbeef');
  });

  it('pide un token, no un código', () => {
    // Canjear un código exige client_secret, y un secreto dentro de una
    // extensión no es un secreto: cualquiera abre el bundle y lo lee.
    expect(new URL(buildAuthUrl(BASE)).searchParams.get('response_type')).toBe('token');
  });

  it('separa los scopes con espacios, no con comas', () => {
    const url = new URL(
      buildAuthUrl({ ...BASE, scopes: ['scope/uno', 'scope/dos'] }),
    );
    expect(url.searchParams.get('scope')).toBe('scope/uno scope/dos');
  });

  it('en modo silencioso manda prompt=none, y en interactivo no', () => {
    // `prompt=none` es lo que hace que la renovación no muestre ninguna
    // ventana. Si se colara en el flujo interactivo, el usuario nunca podría
    // dar el consentimiento inicial.
    expect(new URL(buildAuthUrl({ ...BASE, silent: true })).searchParams.get('prompt')).toBe('none');
    expect(new URL(buildAuthUrl(BASE)).searchParams.get('prompt')).toBeNull();
  });

  it('el redirect_uri va escapado y se recupera intacto', () => {
    const url = new URL(buildAuthUrl(BASE));
    expect(url.searchParams.get('redirect_uri')).toBe(BASE.redirectUri);
    expect(url.toString()).toContain('chromiumapp.org');
  });
});

describe('parseo del redirect', () => {
  const redirect = (fragment: string): string => `${BASE.redirectUri}#${fragment}`;

  it('lee el token del fragmento', () => {
    const parsed = parseRedirect(
      redirect('access_token=ya29.abc&expires_in=3599&state=deadbeef&token_type=Bearer'),
      'deadbeef',
    );
    expect(parsed.token).toEqual({ accessToken: 'ya29.abc', expiresIn: 3599 });
    expect(parsed.error).toBeUndefined();
  });

  it('rechaza una respuesta cuyo state no coincide', () => {
    // El state vuelve tal cual: si difiere, la respuesta no es de nuestro pedido.
    const parsed = parseRedirect(
      redirect('access_token=ya29.abc&expires_in=3599&state=otro'),
      'deadbeef',
    );
    expect(parsed.token).toBeUndefined();
    expect(parsed.error).toBe('state_mismatch');
  });

  it('NO lee el token de la query, solo del fragmento', () => {
    // El fragmento no viaja al servidor; ahí está la gracia del flujo implícito.
    // Aceptarlo desde la query abriría la puerta a un token inyectado por un
    // redirect ajeno.
    const enQuery = `${BASE.redirectUri}?access_token=robado&state=deadbeef`;
    expect(parseRedirect(enQuery, 'deadbeef').token).toBeUndefined();
  });

  it('asume una hora si Google no manda expires_in', () => {
    const parsed = parseRedirect(redirect('access_token=ya29.abc&state=deadbeef'), 'deadbeef');
    expect(parsed.token?.expiresIn).toBe(3600);
  });

  it('propaga el motivo del rechazo en vez de tragárselo', () => {
    // Google devuelve el porqué; perderlo obliga a diagnosticar a ciegas, que
    // es exactamente lo que costó horas al configurar esto.
    const parsed = parseRedirect(redirect('error=access_denied&state=deadbeef'), 'deadbeef');
    expect(parsed.error).toBe('access_denied');
    expect(parsed.hint).toMatch(/usuario de prueba/);
  });

  it('para un error desconocido devuelve el código igual, sin pista', () => {
    const parsed = parseRedirect(redirect('error=algo_nuevo&state=deadbeef'), 'deadbeef');
    expect(parsed.error).toBe('algo_nuevo');
    expect(parsed.hint).toBeUndefined();
  });

  it('el mismatch de redirect explica en cuál de los dos campos va', () => {
    // Los dos campos están uno arriba del otro en Cloud Console y se confunden
    // todo el tiempo; nombrarlos ahorra la vuelta entera.
    const parsed = parseRedirect(redirect('error=redirect_uri_mismatch&state=deadbeef'), 'deadbeef');
    expect(parsed.hint).toMatch(/URIs de redireccionamiento/);
    expect(parsed.hint).toMatch(/Orígenes autorizados de JavaScript/);
  });

  it('traduce los errores de configuración más comunes', () => {
    for (const code of [
      'access_denied',
      'invalid_request',
      'invalid_client',
      'invalid_scope',
      'redirect_uri_mismatch',
    ]) {
      const parsed = parseRedirect(redirect(`error=${code}&state=deadbeef`), 'deadbeef');
      expect(parsed.hint, `falta pista para ${code}`).toBeTruthy();
    }
  });
});
