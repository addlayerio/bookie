# Bookie

Start page de bookmarks para Chrome (reemplazo de Papaly), con boards, categorías
en columnas, pestañas estacionadas y sincronización multi-máquina sobre Google
Drive.

```bash
npm install
npm test          # motor de sync: convergencia, LWW, tombstones, orden
npm run build     # genera dist/, cargable con "Load unpacked" en chrome://extensions
npm run dev       # HMR
npm run icons     # regenera los PNG desde assets/*.svg
npm run package   # .zip listo para la Chrome Web Store
```

Para publicar, el material de la ficha está en [store/listing.md](store/listing.md)
y la política de privacidad en [store/privacy-policy.md](store/privacy-policy.md).

## Estado actual

| | |
|---|---|
| ✅ | Motor de oplog: ops declarativas, orden total determinístico, fold, tombstones |
| ✅ | Orden fraccional (drag = 1 op), reloj monotónico, IndexedDB |
| ✅ | Tableros, categorías y bookmarks: crear, renombrar, recolorear, eliminar |
| ✅ | Drag & drop de las tres cosas, con pointer events propios |
| ✅ | Layout tipo Papaly: sidebar de tableros + paneles agrupados en columnas |
| ✅ | Búsqueda, favicons desde el caché de Chrome, tema claro/oscuro |
| ✅ | Sync con Google Drive (`appDataFolder`) + panel de configuración |
| ✅ | Barra de accesos directos, sincronizada y reordenable |
| ✅ | Paneles automáticos: últimos usados y más usados |
| ✅ | Importación desde Papaly, Chrome, Firefox y similares |
| ✅ | Compactación del log: limpieza local y purga de lápidas con acuse ([diseño](docs/superpowers/specs/2026-10-09-compactacion-oplog-design.md)) |
| ✅ | Baja de máquinas inactivas desde el panel de sync |
| ✅ | Pestañas estacionadas: automático por inactividad o a mano, sincronizadas |
| ✅ | Menú del ícono: pestañas suspendidas y búsqueda de pestañas y marcadores (Alt+Shift+B) |
| ✅ | Guardar la página o un link desde el clic derecho, eligiendo tablero y panel |
| ✅ | Suspender la pestaña actual (clic derecho, ícono, Alt+Shift+S) |
| ⬜ | Deshacer borrado (op kind `undel`) |

## Configurar Google Drive

Sin esto la extensión funciona igual, pero solo en local. El panel de sync (abajo
del sidebar) muestra estos pasos si falta configurar.

El ID de la extensión está **fijado** con la clave pública en `manifest.json`, así
que es el mismo en todas tus máquinas — que es justo lo que hace falta para que el
OAuth ande en la segunda:

```
edpkpneffimafpglmceadcnkanpogohp
```

1. En [console.cloud.google.com](https://console.cloud.google.com) creá un proyecto
2. Activá la **Google Drive API**
3. Credenciales → Crear credenciales → **ID de cliente de OAuth** → tipo
   **Aplicación web** (no "Extensión de Chrome", ver abajo)
4. En **URIs de redireccionamiento autorizados**, agregá **los dos**:
   ```
   https://edpkpneffimafpglmceadcnkanpogohp.chromiumapp.org/   ← desarrollo (unpacked)
   https://kpefiblmcpjjmgiimkkenbcpdbhokelj.chromiumapp.org/   ← publicado (Web Store)
   ```
   El ID de la extensión forma parte del URI, y la versión unpacked y la
   publicada tienen IDs distintos: la primera sale del `key` del manifest, la
   segunda la asigna la Store. Registrar solo uno rompe la otra versión.
5. En la pantalla de consentimiento: **Externo**, modo *Testing*, agregate como
   usuario de prueba, y sumá el scope `.../auth/drive.appdata`
6. Copiá el client_id generado en `oauth2.client_id` del `manifest.json`
7. `npm run build` y recargá la extensión
8. Click en el indicador de sync del sidebar → **Conectar con Google**

### Dos caminos de autenticación

La extensión intenta dos mecanismos, en este orden:

**1. `chrome.identity.getAuthToken`** — el bueno. **Chrome administra el token**:
lo cachea y lo renueva contra la cuenta con la que está logueado el navegador,
sin que pase por código nuestro. Necesita un cliente OAuth de tipo **"Extensión
de Chrome"** atado al ID del item **publicado** (`kpefiblmcpjjmgiimkkenbcpdbhokelj`),
y su client_id va en `oauth2.client_id` del manifest, porque `getAuthToken` lo lee
de ahí y no acepta que se le pase por parámetro.

**2. `chrome.identity.launchWebAuthFlow`** — el respaldo, para la versión cargada
sin empaquetar, cuyo ID no coincide con el item publicado. Usa el cliente
"Aplicación web" definido en [oauth-config.ts](src/sync/oauth-config.ts).

**Por qué el orden importa.** El camino 2 usa flujo implícito, que entrega un
token de **una hora sin refresh token**: hay que renovarlo a mano con
`prompt=none`, y esa renovación falla cada tanto —si la sesión de Google necesita
revalidarse, o si hay varias cuentas y ninguna pista de cuál usar—. Ese era el
origen de las desconexiones espontáneas: **el mecanismo, no el permiso**. El
camino 1 lo elimina de raíz.

Mientras `oauth2.client_id` tenga el placeholder, el código lo rechaza y usa el
respaldo. La extensión funciona igual; solo se sigue arrastrando la caducidad.

**El camino 1 se prueba SIEMPRE en silencio primero.** Si `getAuthToken` no puede
funcionar —cliente mal configurado, o un navegador que no trae las claves de API
de Google, como Brave— pedirlo de forma interactiva le abre al usuario una
pantalla de "Acceso bloqueado" que después se resuelve sola por el respaldo:
parece que la extensión está rota cuando en realidad está funcionando. Solo se
insiste con una ventana cuando el error dice que el cliente está bien y falta
que el usuario autorice.

### Por qué el respaldo es "Aplicación web" y no "Extensión de Chrome"

El tipo "Extensión de Chrome" va de la mano de `chrome.identity.getAuthToken`, y
hoy Google asume que ese ID corresponde a un item **publicado en la Chrome Web
Store** — el campo se llama literalmente *"Última parte de la URL de Chrome Web
Store"*. Con una extensión cargada como unpacked no puede validarlo y devuelve
`400 invalid_request`, sin ajuste de configuración que lo arregle.

Por eso la autenticación usa **`chrome.identity.launchWebAuthFlow`** contra un
cliente de tipo "Aplicación web", con redirect a `chromiumapp.org`. No exige
publicación, no es específico de Google (habilita OneDrive) y funciona en Edge y
Firefox además de Chrome.

Se usa el **flujo implícito** (`response_type=token`), no código + PKCE: canjear
un código con un cliente web exige `client_secret`, y un secreto embebido en una
extensión no es un secreto — cualquiera abre el bundle y lo lee. El costo es que
el token dura una hora, y se renueva solo en silencio con `prompt=none` mientras
la sesión de Google siga viva.

> El `key` del manifest ahora es **doblemente necesario**: el URI de
> redireccionamiento incluye el ID de la extensión, así que si el ID cambiara
> entre máquinas el redirect no coincidiría con el registrado.

El scope es `drive.appdata`, **no** `drive`: da acceso solo a una carpeta oculta y
exclusiva de esta extensión. No ensucia tu Drive ni pide permiso para leer tus
archivos, y eso también simplifica la revisión si algún día la publicás.

La clave privada quedó en `.keys/` (gitignoreado). No hace falta para nada salvo
que quieras empaquetar un `.crx`; el ID sale solo de la pública, que ya está en el
manifest.

## Interacciones

| | |
|---|---|
| Doble click en un título | Renombrar inline (Enter confirma, Esc cancela) |
| `⋯` en tablero o panel | Menú: renombrar, color, eliminar |
| `+` en el header del panel | Agregar bookmark |
| Arrastrar una fila | Reordenar o mover a otra categoría |
| Arrastrar el header de un panel | Mover entre columnas o reordenar |
| Arrastrar un tablero del sidebar | Reordenar tableros |
| `/` | Foco en la búsqueda · `Esc` la limpia |

## Columnas

Los paneles se agrupan en **columnas de ancho fijo** y cada categoría lleva su
columna en el modelo (`Category.column`), no derivada del orden. Es a propósito:
si se repartieran automáticamente, agregar un panel reacomodaría todos los demás
y nada se quedaría donde lo dejaste. `order` ordena dentro de la columna; entre
columnas distintas las claves pueden repetirse sin problema.

Se dibujan las columnas en uso más una vacía al final, con un piso de 4
(`columnCount`). Se calcula en vez de fijarse para que **nunca desaparezca** un
panel que quedó en una columna alta — por ejemplo, creado en un monitor más
ancho o en otra máquina.

Como `dnd.ts` es genérico y solo devuelve `data-drop-id`, la columna viaja
codificada ahí como `<boardId>#<columna>` y se parsea con `parseColumnDropId`.

El drag & drop no usa la API nativa de HTML5 sino pointer events propios
([ui/dnd.ts](src/newtab/ui/dnd.ts)): la nativa da un fantasma que no se puede
estilar, no reordena con animación y se comporta distinto en cada plataforma.
El módulo es genérico — opera sobre atributos `data-*`, así que mueve bookmarks,
categorías y tabs sin saber nada del dominio.

## Importación

Se lee el formato **Netscape Bookmark**, que es lo que exportan Papaly, Chrome,
Firefox y prácticamente todos. La jerarquía mapea uno a uno:

```
<H3> de nivel 1  →  tablero
<H3> de nivel 2  →  panel
<A>              →  bookmark
```

Los orígenes viven en un registro ([import-sources.ts](src/core/import-sources.ts))
y la pantalla los recorre sin conocer ninguno en particular: sumar uno mañana es
agregar una entrada con su parser, sin tocar la interfaz ni el código que aplica
los datos.

**Se parsea con `DOMParser`, no con regex.** El formato es HTML mal formado a
propósito —`<DT>` y `<p>` nunca se cierran— y las URLs traen `&`, `#` y comillas
sin escapar. Dos detalles que cuestan caro si se ignoran:

- `<DT>` **no** se auto-cierra ante `<DL>`, solo ante otro `<DT>`, así que el
  `<DL>` de los hijos queda ADENTRO del `<DT>`, no como hermano.
- Hay que usar `:scope >` al buscar el `<A>` de una entrada: sin eso, una carpeta
  se lleva los bookmarks de todas sus subcarpetas y quedan duplicados.

**El export de Papaly trae las tildes rotas**: declara UTF-8 pero escribe los
bytes como Latin-1, así que "Diseño" llega como "DiseÃ±o". Se repara mapeando
cada carácter de vuelta a su byte y decodificando en UTF-8 estricto. Ese
`fatal: true` es la red de seguridad: si los bytes no son UTF-8 válido, se
devuelve el original, de modo que un texto sano nunca se rompe por "repararlo".

**Se crean tableros nuevos, no se fusiona.** Fusionar exige decidir qué es "el
mismo panel" y cualquier criterio se equivoca en algún caso, mezclando datos de
forma irreversible. Duplicar es visible y se arregla borrando.

Antes de aplicar nada, el diálogo muestra qué se entendió del archivo: no hay
forma de deshacer una importación de cientos de bookmarks.

## Estadísticas de uso

Los paneles de *últimos usados* y *más usados* se llenan contando aperturas. Es
información de naturaleza distinta al resto: un click es un evento de alta
frecuencia, y escribir una op por click generaría ~18.000 ops al año por máquina
contra las ~2.000 que produce todo lo demás junto.

**El click escribe un contador local; el oplog se actualiza al abrir la
pestaña.** El primer intento fue acumular en memoria y volcar con debounce, y no
podía funcionar: un click en un bookmark NAVEGA, y con la navegación se destruye
el documento junto con cualquier temporizador o handler de `visibilitychange`.
Nunca llegaba a escribirse nada.

Ahora el click frena la navegación, espera una escritura local corta
(`Store.bumpPendingUsage`, unos milisegundos) y navega a mano. Al abrir la
próxima pestaña, lo acumulado se convierte en ops antes del primer render. Entre
dos aperturas de pestaña puede haber muchos clicks sobre el mismo bookmark, y
todos se resuelven en UNA op con el total.

La op lleva el TOTAL acumulado, no un incremento: al ser declarativa, escribirla
de más es inofensivo, mientras que un "sumá 1" inflaría la cuenta ante cualquier
reintento.

**Un registro por (bookmark, máquina)**, con id `<bookmarkId>::<deviceId>`. Cada
máquina escribe solo los suyos, así que no hay conflicto posible, y el total es
la **suma**. Con un contador único compartido, LWW perdería incrementos: si A lo
deja en 10 y B en 12, gana 12 y los de A desaparecen.

Para la recencia, en cambio, corresponde el **máximo**: "cuándo lo usé por
última vez" es el más reciente de todos, no la suma de fechas.

## Cómo se sincroniza (y por qué así)

El problema central: **un archivo compartido entre máquinas pierde datos en
silencio.** Si cada máquina sube su estado completo, la última en subir pisa a
la anterior, y no hay bug que arreglar — el diseño simplemente no puede
distinguir "borré esto" de "nunca vi aquello".

La solución es no sincronizar el estado, sino los cambios:

```
appDataFolder/                     ← carpeta privada de la app, oculta en tu Drive
  Bookie/
    bookie-ops-A1B2.jsonl          ← SOLO la máquina A escribe acá
    bookie-ops-C3D4.jsonl          ← SOLO la máquina B escribe acá
    snapshot-<ts>.json             ← compactación (futuro), nombre nuevo cada vez
```

`list()` consulta el espacio de la app **plano, sin filtrar por carpeta padre**.
Es a propósito: si dos máquinas crean `Bookie/` a la vez quedan dos carpetas, y
filtrando por padre cada una vería solo la suya y jamás se encontrarían. Al
listar plano los archivos aparecen estén donde estén, y los nombres de la
primera versión (`ops-<id>.jsonl`, sueltos en la raíz) se siguen leyendo.

**Cada máquina escribe únicamente su propio archivo.** Nadie hace
read-modify-write sobre algo compartido, así que el conflicto de escritura no se
resuelve: no puede ocurrir. Sin locks, sin ETags, sin compare-and-swap, sin
reintentos. Es menos código que la alternativa, no más.

### Las cuatro reglas que sostienen todo

**1. Ops declarativas, nunca imperativas.** Cada op dice "el campo X vale Y a la
hora T", no "mové esto una posición arriba". Aplicarla dos veces da el mismo
resultado, así que un reintento de red o un sync duplicado no corrompe nada.

**2. Deltas, no entidades completas.** Cada op lleva solo los campos que tocó.
Eso da LWW **por campo** gratis: si una máquina renombra un bookmark y otra lo
mueve de columna, sobreviven los dos cambios. Con entidades completas, la op más
nueva pisaría a la otra.

**3. Orden total determinístico** — `(ts, dev, id)`. Los desempates no son
decorativos: son lo que garantiza que todas las máquinas plieguen el mismo
conjunto de ops exactamente al mismo estado, sin nadie que coordine el orden.

**4. Tombstones con timestamp.** Sin la lápida, una op vieja de otra máquina
resucita lo borrado. Sin el timestamp, la compactación no puede decidir cuáles
son seguras de purgar.

### El reloj

`Date.now()` a secas no alcanza: una máquina con el reloj adelantado gana
*siempre*, y los cambios de la otra desaparecen sin aviso. No hace falta nada
exótico — con una laptop suspendida ya pasa.

No usamos un HLC completo (es sobreingeniería para unas decenas de cambios por
día), pero `Clock` se queda con sus dos propiedades útiles:

- `now()` nunca retrocede, aunque NTP corrija hacia atrás
- `observe()` adelanta el reloj al ver ops remotas, así una máquina atrasada no
  genera ops que se ordenen *antes* de cambios que ya vio

### El orden de los items

Índices fraccionales (`"a0"`, `"a1"`, `"a0V"`), no enteros. Arrastrar un
bookmark es **una op que toca un campo**; con posiciones enteras habría que
renumerar la columna entera (N ops por drag) y dos máquinas reordenando en
paralelo dejarían el orden destruido.

Detalle no obvio: dos máquinas offline que agregan al final de la misma columna
generan la **misma clave**. Por eso `byOrder()` desempata por `id` — sin eso,
cada máquina mostraría un orden distinto para el mismo dato.

### Borrado pegajoso y huérfanos

Una vez borrada, una entidad no se resucita por un `set` posterior. Es asimétrico
a propósito: los borrados son deliberados y raros, y que algo reaparezca porque
otra máquina le tocó el título es la peor sorpresa posible.

El costo: si A borra una categoría mientras B le agrega bookmarks, esos
bookmarks quedan huérfanos. **No se pierden** — `orphanBookmarks()` los rescata
y la UI los muestra en "Sin categoría". Cualquier otra cosa sería pérdida
silenciosa, que es justo lo que todo este diseño evita.

## Arquitectura

```
src/core/
  types.ts       Modelo, formato de op, orden total (compareOps)
  clock.ts       Reloj monotónico, ids de máquina y de op
  order.ts       Índices fraccionales, byOrder con desempate
  fold.ts        fold(base, ops) → State. El corazón.
  selectors.ts   Vistas ordenadas, huérfanos, búsqueda
  mutations.ts   Fábrica de ops (pura, sin IO)
  db.ts          IndexedDB: oplog + state materializado + meta
src/newtab/
  main.ts        Controlador: acciones, teclado, wiring
  ui/view.ts     Render del DOM a partir del state
  ui/dnd.ts      Drag & drop genérico por atributos data-*
  ui/menu.ts     Menú contextual
  ui/dialog.ts   Diálogos sobre <dialog> nativo
  ui/inline.ts   Renombrar con doble click
  ui/settings.ts Panel de configuración de Drive
src/sync/
  auth.ts        chrome.identity, scope drive.appdata
  drive.ts       Cliente REST de appDataFolder (interfaz DriveApi)
  jsonl.ts       Serializar/parsear el log, tolerante a líneas rotas
  engine.ts      syncOnce(): pull + push. Puro respecto de Chrome.
  manager.ts     Cuándo sincronizar y estado para la UI
src/background/  Service worker (vacío a propósito, ver el archivo)
```

**Toda mutación pasa por el log.** El controlador no escribe el estado nunca:
construye una op, la appendea, y el estado se repliega. Si algún atajo escribiera
`state` directamente, ese cambio no se sincronizaría a las otras máquinas —
y sería invisible hasta que fuera tarde.

**IndexedDB es el único store local.** El oplog es la fuente de verdad; `state`
es una vista materializada que se puede tirar y reconstruir (`store.rebuild()`).
La new tab lee `state` y pinta — nunca pliega el log en el arranque, porque se
abre con cada Ctrl+T y tiene que aparecer instantánea.

### Detalles del motor de sync

**Se baja primero, se sube después — y el archivo propio también se baja.** No es
paranoia: si una máquina pierde su IndexedDB pero conserva su identidad,
subiendo primero sobreescribiría su archivo remoto con un log vacío. Bajar antes
garantiza que lo que se sube sea un superconjunto. Hay un test que lo fija.

**El cursor es `modifiedTime`.** Si no cambió, el contenido tampoco y no se baja.
Después de subir se guarda el `modifiedTime` que devolvió la escritura, si no
cada pasada volvería a bajar nuestro propio log entero.

**No se confía en el archivo remoto.** Lo escribió otra máquina, quizá con otra
versión del código. Las ops se validan antes de entrar al log local: una op sin
`ts` o con `kind` inválido rompería el fold en silencio y sería imposible de
rastrear después. Las líneas rotas se descartan una por una, así una escritura
truncada no se lleva puesto el resto del historial.

**El sync corre en la new tab, no en el service worker.** En MV3 el worker se
muere a los ~30s, y hacerlo en los dos lados duplicaría la concurrencia sobre
IndexedDB y sobre el archivo propio a cambio de poco: la new tab se abre con
cada Ctrl+T.

**El nombre de cada máquina es una entidad más del oplog** (`kind: 'dev'`, con el
`deviceId` como `eid`). Va ahí y no en un archivo aparte porque así se sincroniza
solo y cada máquina puede mostrar el nombre de las otras. Solo se emite una op
cuando el nombre **cambia**: el "última vez visto" sale gratis del `modifiedTime`
del archivo en Drive. Guardarlo como op generaría ~300 ops por día por máquina.

**`ENTITY_KINDS` es la fuente única de los tipos de entidad.** Estuvieron
duplicados —el tipo en `types.ts`, la validación en `jsonl.ts`— y al sumar la
entidad `dev` el validador siguió con la lista vieja: compilaba perfecto, pero
los nombres de máquina se descartaban como líneas corruptas y desaparecían al
sincronizar. Hay un test que recorre `ENTITY_KINDS` y exige que todos sobrevivan
el viaje por Drive.

**Límite conocido de los tests:** el query real de `GoogleDrive.list()` no está
cubierto. `FakeDrive` implementa la interfaz y devuelve todo, así que los tests
verifican que el *motor* no filtre por carpeta, pero no detectarían que alguien
agregue un filtro por padre en el HTTP.

## Tests

133 tests, y **están verificados por mutación**: se rompió cada invariante a
propósito para confirmar que la suite lo detecta. Dos desempates pasaban
vacuamente y por eso existe `test/ordering.test.ts`, que los ataca directo.

`test/dom.test.ts` cubre invariantes de la plataforma que se rompen en silencio
y que nada tipa:

- **Dentro de un `<form>`, un `<button>` sin `type` es `submit`**, y Enter dispara
  el primero del DOM. Con "Cancelar" primero, confirmar con Enter cancelaba.
- **Los `<a href>` y los `<img>` son arrastrables nativamente.** El drag nativo
  dispara `pointercancel` y mata la sesión de arrastre propia, así que los
  bookmarks no se podían mover.

Los dos llegaron al usuario antes de tener test. Ahora fallan si vuelven.

`test/device.ts` simula una máquina con reloj controlado, lo que permite
reproducir escenarios reales sin red ni esperas — incluido *el escenario del fin
de semana*: la laptop se cierra el viernes, la desktop agrega 15 bookmarks, y el
lunes la laptop sincroniza sin borrar nada.

## Lo que falta, y en qué orden

1. **UI real** — drag & drop con `@dnd-kit`, edición inline, agregar la pestaña actual
2. **Importador de Papaly** — export a HTML (formato Netscape) y/o scrape del DOM del board.
   Ojo: el export a HTML aplana boards/categorías a carpetas y puede perder el orden;
   el scrape preserva mejor la estructura visual. Conviene hacer los dos y comparar.
3. **Drive** — scope `drive.appdata` (no `drive`: no ensucia el Drive del usuario ni pide
   leer todos sus archivos). Solo agrega transporte; el modelo de datos ya está.
4. **Compactación** — ya está preparada: `fold(base, ops)` toma un base, los tombstones
   tienen `deletedAt`, y `State.baseTs` es la marca de agua. Es código nuevo, no refactor.

### Papercuts conocidos de Drive

- Drive **no tiene API de append**: subir el archivo propio es reemplazarlo entero. Por
  eso conviene que el log propio se mantenga chico (o rotar a segmentos inmutables).
- Bajar solo lo nuevo se haría con `Range: bytes=<cursor>-` sobre `alt=media`; hoy no
  hace falta porque el cursor por `modifiedTime` ya evita las descargas inútiles.
  Si algún día se usa: un `Range` puede cortar a mitad de línea y hay que bufferear
  la cola parcial.
- El token del flujo implícito dura una hora. Se renueva solo con `prompt=none`; si
  el usuario cerró sesión en Google, hay que reconectar a mano.

## Sumar otro backend (OneDrive, Dropbox…)

El motor de sync no sabe nada de Google: habla contra la interfaz `DriveApi` de
[drive.ts](src/sync/drive.ts), con cinco métodos. OneDrive tiene el equivalente
exacto de `appDataFolder` (el App Folder de Microsoft Graph, `/drive/special/approot`),
así que el modelo mapea uno a uno y sería otra implementación de esa interfaz más
su auth. `launchWebAuthFlow` ya no es específico de Google, así que esa parte
también sirve.

Lo que no se ahorra es el registro de la app del lado del proveedor (Azure, en el
caso de OneDrive): es el mismo setup de desarrollador por única vez que pide Google.

### Nota sobre `npm audit`

Las alertas son del toolchain de desarrollo (el dev server de esbuild), no de código
que se empaquete en la extensión. Solo importan si corrés `npm run dev` en una red
que no controlás.
