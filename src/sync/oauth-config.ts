/**
 * Identificadores OAuth.
 *
 * Hacen falta DOS clientes distintos porque conviven dos mecanismos de
 * autenticación, y cada uno solo funciona con su tipo de cliente:
 *
 *   getAuthToken       ←→  cliente "Extensión de Chrome", atado al ID del item
 *                          publicado en la Web Store. Chrome administra el token.
 *
 *   launchWebAuthFlow  ←→  cliente "Aplicación web", con redirect a
 *                          chromiumapp.org. No exige publicación.
 *
 * El de Extensión vive en `oauth2.client_id` del manifest porque `getAuthToken`
 * lo lee de ahí y no acepta que se le pase por parámetro. El de Aplicación web
 * vive acá porque ese lugar ya está ocupado.
 */

/**
 * Cliente de tipo "Aplicación web", usado como respaldo.
 *
 * Es el camino de la versión cargada sin empaquetar: su ID de extensión no
 * coincide con el item publicado, así que `getAuthToken` la rechaza.
 */
export const WEB_CLIENT_ID = '694356326778-udtavnkapscdjl7suchnvlo97r8rnfk4.apps.googleusercontent.com';

export const SCOPES = ['https://www.googleapis.com/auth/drive.appdata'];
