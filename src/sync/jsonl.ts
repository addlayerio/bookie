import { isEntityKind, type Op } from '../core/types';

/**
 * Serialización del oplog a JSONL.
 *
 * Una op por línea, sin envolturas. Elegido para que el archivo en Drive se
 * pueda abrir con un editor de texto y entender qué pasó y cuándo — cuando algo
 * se rompa, eso vale más que cualquier formato compacto.
 */

/**
 * Primera línea del archivo de una máquina: qué vio de las demás.
 *
 * `seen[X]` es el `ts` más alto de las ops de X que esta máquina ya ingirió y
 * sobre las que ya corrió su propia limpieza. Es el acuse que permite purgar
 * lápidas (ver core/compact.ts). Las versiones anteriores a la compactación no
 * lo escriben, y al leerlo lo descartan como una línea más que no es op.
 */
export interface FileHeader {
  hdr: 1;
  seen: Record<string, number>;
}

export function serializeOps(ops: Op[], header?: FileHeader): string {
  const lines = ops.map((op) => JSON.stringify(op));
  if (header) lines.unshift(JSON.stringify(header));
  return lines.join('\n');
}

/**
 * Parsea un archivo de ops, salteando líneas rotas en vez de fallar entero.
 *
 * Es deliberadamente tolerante: si una escritura quedó cortada por la mitad
 * (Drive no tiene append atómico), perder esa línea es infinitamente mejor que
 * no poder leer el resto del historial de esa máquina.
 */
export function parseOps(content: string): { ops: Op[]; skipped: number; header: FileHeader | null } {
  const ops: Op[] = [];
  let skipped = 0;
  let header: FileHeader | null = null;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isOp(parsed)) ops.push(parsed);
      else if (!header && isHeader(parsed)) header = parsed;
      else skipped++;
    } catch {
      skipped++;
    }
  }

  return { ops, skipped, header };
}

function isHeader(value: unknown): value is FileHeader {
  if (typeof value !== 'object' || value === null) return false;
  const h = value as Record<string, unknown>;
  if (h.hdr !== 1 || typeof h.seen !== 'object' || h.seen === null) return false;
  return Object.values(h.seen).every((ts) => typeof ts === 'number' && Number.isFinite(ts));
}

/**
 * Validación mínima antes de dejar entrar una op al log local.
 *
 * No confiamos en el archivo remoto: lo escribió otra máquina, posiblemente con
 * otra versión del código. Una op sin `ts` o sin `eid` rompería el fold en
 * silencio y sería imposible de rastrear después.
 */
function isOp(value: unknown): value is Op {
  if (typeof value !== 'object' || value === null) return false;
  const op = value as Record<string, unknown>;
  return (
    typeof op.id === 'string' &&
    typeof op.ts === 'number' &&
    Number.isFinite(op.ts) &&
    typeof op.dev === 'string' &&
    typeof op.eid === 'string' &&
    isEntityKind(op.kind) &&
    (op.op === 'del' || (op.op === 'set' && typeof op.fields === 'object' && op.fields !== null))
  );
}
