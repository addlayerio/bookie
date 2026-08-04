import { isEntityKind, type Op } from '../core/types';

/**
 * Serialización del oplog a JSONL.
 *
 * Una op por línea, sin envolturas. Elegido para que el archivo en Drive se
 * pueda abrir con un editor de texto y entender qué pasó y cuándo — cuando algo
 * se rompa, eso vale más que cualquier formato compacto.
 */

export function serializeOps(ops: Op[]): string {
  return ops.map((op) => JSON.stringify(op)).join('\n');
}

/**
 * Parsea un archivo de ops, salteando líneas rotas en vez de fallar entero.
 *
 * Es deliberadamente tolerante: si una escritura quedó cortada por la mitad
 * (Drive no tiene append atómico), perder esa línea es infinitamente mejor que
 * no poder leer el resto del historial de esa máquina.
 */
export function parseOps(content: string): { ops: Op[]; skipped: number } {
  const ops: Op[] = [];
  let skipped = 0;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isOp(parsed)) ops.push(parsed);
      else skipped++;
    } catch {
      skipped++;
    }
  }

  return { ops, skipped };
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
