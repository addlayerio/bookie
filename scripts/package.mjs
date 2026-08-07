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

/*
 * Sin cliente de tipo "Extensión de Chrome" el paquete es publicable igual: cae
 * al flujo web de respaldo, que funciona. Pero ese camino entrega un token de
 * una hora que hay que renovar a mano, y esa renovación es la que produce las
 * desconexiones espontáneas. Así que se avisa, no se bloquea.
 */
const missingManagedAuth = !manifest.oauth2?.client_id
  || manifest.oauth2.client_id.startsWith('REEMPLAZAR');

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

if (missingManagedAuth) {
  console.log('');
  console.log('  AVISO: sin cliente OAuth de tipo "Extensión de Chrome" en oauth2.client_id.');
  console.log('  El paquete funciona igual, por el flujo web de respaldo, pero ese camino');
  console.log('  usa tokens de una hora que hay que renovar a mano — es el que produce las');
  console.log('  desconexiones cada tanto. Para que Chrome administre el token, creá el');
  console.log('  cliente con el ID del item publicado y pegá su client_id en el manifest.');
}
