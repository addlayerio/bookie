import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, cpSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Empaqueta `dist/` en un .zip listo para subir a la Chrome Web Store.
 *
 *   npm run package
 *
 * Saca el campo `key` del manifest. Ese campo existe para fijar el ID de la
 * extensión en desarrollo y que sea el mismo en todas tus máquinas; la Web
 * Store asigna el ID ella misma a partir de su propia clave, así que subirlo es
 * ruido en el mejor caso y motivo de rechazo en el peor.
 *
 * OJO: por eso mismo, el ID de la extensión publicada VA A SER DISTINTO del de
 * desarrollo. Como el URI de redireccionamiento de OAuth incluye el ID
 * (`https://<id>.chromiumapp.org/`), después de la primera subida hay que
 * registrar el URI nuevo en Google Cloud Console o el sync deja de autenticar.
 */

const root = new URL('..', import.meta.url).pathname;
const dist = resolve(root, 'dist');
const stage = resolve(root, '.package');
const manifestPath = resolve(dist, 'manifest.json');

if (!existsSync(manifestPath)) {
  console.error('No hay dist/manifest.json. Corré primero: npm run build');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

if (manifest.oauth2?.client_id?.startsWith('REEMPLAZAR')) {
  console.error('El manifest todavía tiene el client_id de plantilla. Configurá OAuth antes de publicar.');
  process.exit(1);
}

rmSync(stage, { recursive: true, force: true });
cpSync(dist, stage, { recursive: true });

const { key, ...forStore } = manifest;
writeFileSync(resolve(stage, 'manifest.json'), JSON.stringify(forStore, null, 2) + '\n');

const output = resolve(root, `bookie-${manifest.version}.zip`);
rmSync(output, { force: true });
execFileSync('zip', ['-r', '-q', output, '.'], { cwd: stage });
rmSync(stage, { recursive: true, force: true });

console.log(`Listo: bookie-${manifest.version}.zip`);
console.log(key ? '  · se quitó el campo "key" (la Store asigna el ID)' : '  · el manifest no tenía "key"');
console.log('  · después de subirlo, actualizá el redirect URI en Cloud Console con el ID nuevo');
