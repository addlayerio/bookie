import { describe, expect, it } from 'vitest';
import { describeDriveError } from '../src/sync/drive';

/**
 * El mensaje de error de Google suele ser accionable —a veces trae el link
 * exacto para arreglar el problema— pero viene envuelto en JSON. Mostrarlo
 * crudo lo esconde en un muro de llaves justo cuando alguien está peleando con
 * un fallo.
 */
describe('mensajes de error de Drive', () => {
  it('extrae el mensaje útil del JSON de Google', () => {
    const body = JSON.stringify({
      error: {
        code: 403,
        message:
          'Google Drive API has not been used in project 694356326778 before or it is disabled. ' +
          'Enable it by visiting https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=694356326778 then retry.',
      },
    });

    const described = describeDriveError(403, body);
    expect(described).toMatch(/^Google Drive API has not been used/);
    expect(described).not.toContain('{');
    // El link tiene que sobrevivir: es lo que resuelve el problema.
    expect(described).toContain('https://console.developers.google.com/');
  });

  it('cae al cuerpo crudo si la respuesta no es JSON', () => {
    // Un 502 de un proxy devuelve HTML, no el formato de la API.
    expect(describeDriveError(502, '<html>Bad Gateway</html>')).toContain('502');
    expect(describeDriveError(502, '<html>Bad Gateway</html>')).toContain('Bad Gateway');
  });

  it('no se rompe con un cuerpo vacío', () => {
    expect(describeDriveError(401, '')).toBe('Error 401');
  });

  it('ignora un JSON válido que no tenga el mensaje esperado', () => {
    expect(describeDriveError(500, '{"algo":"otro"}')).toContain('500');
  });

  it('recorta cuerpos gigantes para que no revienten el panel', () => {
    expect(describeDriveError(500, 'x'.repeat(5000)).length).toBeLessThanOrEqual(300);
  });
});
