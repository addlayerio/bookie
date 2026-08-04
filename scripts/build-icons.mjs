import { readFileSync, mkdirSync } from 'node:fs';
import sharp from 'sharp';

/**
 * Rasteriza los íconos de la extensión desde los SVG de assets/.
 *
 * Hay DOS fuentes a propósito. A 16px cada rasgo ocupa uno o dos píxeles, así
 * que el detalle no se encoge: se empasta. Reducir el ícono grande a 16 da una
 * mancha marrón. `icon-small.svg` saca elementos (cejas, brillos, tachas, ondas
 * de los lados) y agranda los que quedan, que es la única forma de que a ese
 * tamaño se siga leyendo algo.
 *
 *   npm run icons
 */

const SOURCES = {
  main: readFileSync(new URL('../assets/icon.svg', import.meta.url)),
  small: readFileSync(new URL('../assets/icon-small.svg', import.meta.url)),
};

/** Qué fuente usa cada tamaño. */
const TARGETS = [
  { size: 16, source: 'small' },
  { size: 32, source: 'main' },
  { size: 48, source: 'main' },
  { size: 128, source: 'main' },
];

const OUT = new URL('../public/icons/', import.meta.url);
mkdirSync(OUT, { recursive: true });

for (const { size, source } of TARGETS) {
  const file = new URL(`icon-${size}.png`, OUT);
  await sharp(SOURCES[source], { density: 900 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(file.pathname);
  console.log(`icon-${size}.png  ←  ${source}`);
}
