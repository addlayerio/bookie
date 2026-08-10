/**
 * Importador del formato Netscape Bookmark, que es lo que exporta Papaly (y
 * también Chrome, Firefox y el resto).
 *
 * MAPEO. La jerarquía de Papaly coincide exactamente con la de Bookie:
 *
 *   <H3> de nivel 1  →  tablero
 *   <H3> de nivel 2  →  panel
 *   <A>              →  bookmark
 *
 * Se parsea con `DOMParser` y no con expresiones regulares. El formato es HTML
 * mal formado a propósito —`<DT>` y `<p>` nunca se cierran— y las URLs traen
 * `&`, comillas y entidades sin escapar. El parser del navegador ya resuelve
 * todo eso; una regex se rompe con el primer caso raro y falla en silencio.
 */

export interface ImportedBookmark {
  title: string;
  url: string;
}

export interface ImportedCategory {
  title: string;
  bookmarks: ImportedBookmark[];
}

export interface ImportedBoard {
  title: string;
  categories: ImportedCategory[];
}

export interface ImportResult {
  boards: ImportedBoard[];
  counts: { boards: number; categories: number; bookmarks: number };
  /** `true` si hubo que reparar la codificación de algún texto. */
  repairedEncoding: boolean;
}

/** Nombre del panel donde caen los bookmarks sueltos de un tablero. */
const LOOSE_CATEGORY = 'General';
/** Tablero para lo que esté fuera de toda carpeta. */
const LOOSE_BOARD = 'Importados';

/**
 * Repara texto UTF-8 que fue leído como Latin-1.
 *
 * El export de Papaly declara `charset=UTF-8` pero escribe los bytes como si
 * fueran Latin-1, así que "Diseño" llega como "DiseÃ±o" y "Guía" como "GuÃ­a".
 * Se deshace mapeando cada carácter de vuelta a su byte y decodificando como
 * UTF-8 de verdad.
 *
 * `fatal: true` es la red de seguridad: si los bytes NO son UTF-8 válido, tira
 * y se devuelve el original. Así un texto que ya estaba bien nunca se rompe por
 * "repararlo".
 */
export function repairMojibake(text: string): string {
  // Un carácter fuera del rango de un byte significa que el texto ya está bien
  // decodificado: mapearlo a bytes no tendría sentido.
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0xff) return text;
  }

  try {
    const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Si no cambió nada, no había nada que reparar.
    return decoded;
  } catch {
    return text;
  }
}

/**
 * Normaliza espacios y repara la codificación.
 *
 * No hay pre-filtro por "pinta de roto": los dos guardas de `repairMojibake`
 * —caracteres fuera del rango de un byte, y decodificación estricta— ya
 * garantizan que un texto sano vuelva intacto. Un filtro extra por patrón solo
 * agrega otra forma de equivocarse: el primero que escribí no reconocía
 * "DiseÃ±o" y dejaba pasar el error justo en el caso más común.
 */
function clean(text: string): { value: string; repaired: boolean } {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  const fixed = repairMojibake(trimmed);
  return { value: fixed, repaired: fixed !== trimmed };
}

/**
 * El `<DL>` con el contenido de una carpeta.
 *
 * `<DT>` no se auto-cierra ante `<DL>` —solo ante otro `<DT>` o `<DD>`—, así
 * que al parsear el `<DL>` de los hijos queda ADENTRO del `<DT>` que tiene el
 * título. Se contempla igual el caso hermano porque algunos exportadores sí
 * cierran `</DT>`, y ahí el árbol sale distinto.
 */
function contentsOf(dt: Element): Element | null {
  const nested = dt.querySelector(':scope > dl');
  if (nested) return nested;

  let node = dt.nextElementSibling;
  while (node) {
    if (node.tagName === 'DL') return node;
    // Otro <DT> significa que esta carpeta estaba vacía.
    if (node.tagName === 'DT') return null;
    node = node.nextElementSibling;
  }
  return null;
}

/** Entradas directas de un `<DL>`, en el orden del archivo. */
function entriesOf(dl: Element): Element[] {
  return [...dl.children].filter((node) => node.tagName === 'DT');
}

export function parseNetscapeBookmarks(html: string): ImportResult {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let repairedEncoding = false;

  const text = (node: Element): string => {
    const { value, repaired } = clean(node.textContent ?? '');
    if (repaired) repairedEncoding = true;
    return value;
  };

  const bookmarksIn = (dl: Element | null): ImportedBookmark[] => {
    if (!dl) return [];
    const found: ImportedBookmark[] = [];
    for (const dt of entriesOf(dl)) {
      // `:scope >` es imprescindible: sin él, una carpeta se llevaría los
      // bookmarks de todas sus subcarpetas, duplicándolos.
      const anchor = dt.querySelector(':scope > a');
      const url = anchor?.getAttribute('href')?.trim();
      // Sin URL no hay bookmark que crear.
      if (!anchor || !url) continue;
      found.push({ title: text(anchor) || url, url });
    }
    return found;
  };

  /**
   * Carpetas de segundo nivel en adelante, aplanadas a paneles.
   *
   * Papaly solo anida tres niveles, pero un export de Chrome puede tener más.
   * En vez de descartarlos, las carpetas más profundas se vuelven paneles con
   * el nombre compuesto ("Padre / Hijo"): así no se pierde ni un bookmark, que
   * es lo único que no se puede deshacer después.
   */
  const categoriesIn = (dl: Element | null, prefix: string): ImportedCategory[] => {
    if (!dl) return [];
    const result: ImportedCategory[] = [];

    for (const dt of entriesOf(dl)) {
      const heading = dt.querySelector(':scope > h3');
      if (!heading) continue;

      const title = text(heading);
      const name = prefix ? `${prefix} / ${title}` : title;
      const contents = contentsOf(dt);

      // La carpeta entra aunque esté vacía: si el usuario la tenía en Papaly,
      // la quiere. Sus bookmarks directos van al panel; las subcarpetas se
      // convierten en paneles aparte.
      result.push({ title: name, bookmarks: bookmarksIn(contents) });
      result.push(...categoriesIn(contents, name));
    }

    return result;
  };

  const boards: ImportedBoard[] = [];
  const rootLists = [...doc.querySelectorAll('dl')];
  const root = rootLists[0] ?? null;

  if (root) {
    for (const dt of entriesOf(root)) {
      const heading = dt.querySelector(':scope > h3');
      if (!heading) continue;
      const contents = contentsOf(dt);
      const title = text(heading);

      const categories = categoriesIn(contents, '');
      // Bookmarks colgados directamente del tablero, sin panel que los contenga.
      const loose = bookmarksIn(contents);
      if (loose.length > 0) {
        categories.unshift({ title: LOOSE_CATEGORY, bookmarks: loose });
      }

      boards.push({ title, categories });
    }

    // Bookmarks fuera de toda carpeta: se rescatan en un tablero propio en vez
    // de descartarlos en silencio.
    const orphans = bookmarksIn(root);
    if (orphans.length > 0) {
      boards.push({ title: LOOSE_BOARD, categories: [{ title: LOOSE_CATEGORY, bookmarks: orphans }] });
    }
  }

  return {
    boards,
    counts: {
      boards: boards.length,
      categories: boards.reduce((n, b) => n + b.categories.length, 0),
      bookmarks: boards.reduce(
        (n, b) => n + b.categories.reduce((m, c) => m + c.bookmarks.length, 0),
        0,
      ),
    },
    repairedEncoding,
  };
}
