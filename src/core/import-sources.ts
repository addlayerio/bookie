import { parseNetscapeBookmarks, type ImportResult } from './import-netscape';

/**
 * Registro de orígenes de importación.
 *
 * La pantalla no sabe de Papaly: recorre esta lista. Sumar un origen mañana
 * —un JSON de Raindrop, un CSV, lo que sea— es agregar una entrada acá con su
 * propio parser, sin tocar la interfaz ni el código que aplica los datos.
 *
 * Todos los orígenes desembocan en la misma `ImportResult`, que es lo que
 * permite que el paso de "convertir a ops" sea uno solo y compartido.
 */
export interface ImportSource {
  id: string;
  /** Nombre visible. Menciona los servicios concretos, no el formato. */
  label: string;
  /** Una línea explicando de dónde sale el archivo. */
  hint: string;
  /** Filtro del selector de archivos. */
  accept: string;
  parse(content: string): ImportResult;
}

export const IMPORT_SOURCES: ImportSource[] = [
  {
    id: 'netscape',
    label: 'Papaly, Chrome, Firefox y similares',
    hint:
      'Archivo HTML de marcadores. Es el formato que exportan casi todos: en ' +
      'Papaly está en las opciones del tablero, y en los navegadores, en el ' +
      'administrador de marcadores.',
    accept: '.html,.htm,text/html',
    parse: parseNetscapeBookmarks,
  },
];

export function findImportSource(id: string): ImportSource | null {
  return IMPORT_SOURCES.find((source) => source.id === id) ?? null;
}
