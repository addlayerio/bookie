// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseNetscapeBookmarks, repairMojibake } from '../src/core/import-netscape';

/**
 * Importador del export de Papaly.
 *
 * El fixture es un recorte del archivo real, con sus rarezas conservadas: los
 * `<DT>` sin cerrar, las tildes rotas, una carpeta vacía, URLs con `&` y `#`
 * sin escapar, y el `<script>` que Papaly pega al final.
 */

// Ruta desde la raíz: en jsdom `import.meta.url` no es una URL de archivo.
const REAL_EXPORT = readFileSync(resolve('test/fixtures/papaly-export.html'), 'utf8');

describe('estructura', () => {
  it('los tres niveles del archivo mapean a tablero, panel y bookmark', () => {
    const { boards } = parseNetscapeBookmarks(REAL_EXPORT);

    expect(boards.map((b) => b.title)).toEqual(['AddLayer', 'Privado', 'Worldsys']);
    expect(boards[0]!.categories.map((c) => c.title)).toEqual(['LLC']);
    expect(boards[0]!.categories[0]!.bookmarks.map((b) => b.title)).toEqual([
      'LucaGreen',
      'NerdTeam',
    ]);
  });

  it('respeta el orden del archivo, que es el que el usuario ve', () => {
    const { boards } = parseNetscapeBookmarks(REAL_EXPORT);
    const privado = boards.find((b) => b.title === 'Privado')!;

    expect(privado.categories.map((c) => c.title)).toEqual(['Domotica', 'Freelance', 'Diseño']);
  });

  it('conserva las carpetas vacías', () => {
    // Si el usuario tenía el panel en Papaly, lo quiere: descartarlo por estar
    // vacío sería decidir por él.
    const { boards } = parseNetscapeBookmarks(REAL_EXPORT);
    const worldsys = boards.find((b) => b.title === 'Worldsys')!;
    const vacia = worldsys.categories.find((c) => c.title === 'Colaboracion')!;

    expect(vacia).toBeDefined();
    expect(vacia.bookmarks).toEqual([]);
  });

  it('las URLs sobreviven enteras, con query y fragmento', () => {
    // Es lo que hace inviable parsear con regex: `&` y `#` sin escapar.
    const { boards } = parseNetscapeBookmarks(REAL_EXPORT);
    const deconz = boards
      .find((b) => b.title === 'Privado')!
      .categories.find((c) => c.title === 'Domotica')!.bookmarks[0]!;

    expect(deconz.url).toBe('http://192.168.1.67/pwa/devices-sensors2.html?_v=ce7f&gwid=00212E#sensor/6');
  });

  it('ignora el script que Papaly agrega al final', () => {
    const { counts } = parseNetscapeBookmarks(REAL_EXPORT);
    expect(counts.bookmarks).toBe(7);
    expect(counts.boards).toBe(3);
    expect(counts.categories).toBe(6);
  });
});

describe('codificación rota', () => {
  it('repara las tildes que Papaly escribe mal', () => {
    // El archivo declara UTF-8 pero escribe los bytes como Latin-1.
    expect(repairMojibake('DiseÃ±o')).toBe('Diseño');
    expect(repairMojibake('GuÃ­a')).toBe('Guía');
    expect(repairMojibake('LatinoamÃ©rica')).toBe('Latinoamérica');
    // Ojo: la secuencia real incluye U+0081, invisible, porque "Á" es C3 81
    // y el segundo byte no tiene glifo. Escribirlo a ojo da un texto distinto
    // que ya no es UTF-8 válido — y ahí la reparación correctamente no aplica.
    expect(repairMojibake('\u00c2\u00bfCU\u00c3\u0081NDO')).toBe('¿CUÁNDO');
    expect(repairMojibake('Â¿CUÃNDO')).toBe('Â¿CUÃNDO');
  });

  it('no toca un texto que ya está bien', () => {
    // "Reparar" lo sano es el riesgo real de este tipo de heurística.
    for (const ok of ['Diseño', 'Guía de Arquitectura', 'Kubernetes', '日本語', 'ñandú']) {
      expect(repairMojibake(ok)).toBe(ok);
    }
  });

  it('deja intacto lo que no es UTF-8 válido', () => {
    // Bytes sueltos que no forman UTF-8: se devuelven tal cual en vez de
    // producir caracteres de reemplazo.
    expect(repairMojibake('café ÿþ')).toBe('café ÿþ');
  });

  it('aplica la reparación al parsear, y lo reporta', () => {
    const { boards, repairedEncoding } = parseNetscapeBookmarks(REAL_EXPORT);
    const privado = boards.find((b) => b.title === 'Privado')!;

    expect(repairedEncoding).toBe(true);
    expect(privado.categories.map((c) => c.title)).toContain('Diseño');
    expect(privado.categories[1]!.bookmarks[0]!.title).toBe(
      'Encontrá freelancers y trabajo freelance en Latinoamérica - Workana',
    );
  });
});

describe('casos que el archivo real no tiene', () => {
  it('rescata los bookmarks colgados de un tablero sin panel', () => {
    const html = `<DL><p>
      <DT><H3>Tablero</H3>
      <DL><p>
        <DT><A HREF="https://suelto.dev">Suelto</A>
        <DT><H3>Panel</H3>
        <DL><p><DT><A HREF="https://dentro.dev">Dentro</A></DL><p>
      </DL><p>
    </DL>`;
    const { boards } = parseNetscapeBookmarks(html);

    // Sin esto se perderían en silencio, que es lo único irreversible.
    expect(boards[0]!.categories.map((c) => c.title)).toEqual(['General', 'Panel']);
    expect(boards[0]!.categories[0]!.bookmarks.map((b) => b.title)).toEqual(['Suelto']);
  });

  it('aplana carpetas más profundas en vez de descartarlas', () => {
    // Papaly solo anida tres niveles, pero un export de Chrome puede tener más.
    const html = `<DL><p>
      <DT><H3>Tablero</H3>
      <DL><p>
        <DT><H3>Padre</H3>
        <DL><p>
          <DT><A HREF="https://a.dev">A</A>
          <DT><H3>Hijo</H3>
          <DL><p><DT><A HREF="https://b.dev">B</A></DL><p>
        </DL><p>
      </DL><p>
    </DL>`;
    const { boards } = parseNetscapeBookmarks(html);

    expect(boards[0]!.categories.map((c) => c.title)).toEqual(['Padre', 'Padre / Hijo']);
    expect(boards[0]!.categories[1]!.bookmarks.map((b) => b.title)).toEqual(['B']);
  });

  it('un bookmark sin título usa su URL', () => {
    const { boards } = parseNetscapeBookmarks(
      '<DL><p><DT><H3>T</H3><DL><p><DT><H3>C</H3><DL><p><DT><A HREF="https://x.dev"></A></DL><p></DL><p></DL>',
    );
    expect(boards[0]!.categories[0]!.bookmarks[0]!.title).toBe('https://x.dev');
  });

  it('descarta anclas sin href, que no son bookmarks', () => {
    const { counts } = parseNetscapeBookmarks(
      '<DL><p><DT><H3>T</H3><DL><p><DT><H3>C</H3><DL><p><DT><A>Sin destino</A></DL><p></DL><p></DL>',
    );
    expect(counts.bookmarks).toBe(0);
  });

  it('un archivo vacío o ajeno no explota', () => {
    expect(parseNetscapeBookmarks('').counts.boards).toBe(0);
    expect(parseNetscapeBookmarks('<html><body><p>nada</p></body></html>').counts.boards).toBe(0);
  });
});
