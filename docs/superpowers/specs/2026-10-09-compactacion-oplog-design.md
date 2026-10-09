# Compactación del oplog

**Estado:** diseño aprobado en conversación, pendiente de revisión escrita
**Fecha:** 2026-10-09
**Siguiente proyecto que depende de este:** gestión de pestañas (pestañas como entidad `tab` del oplog)

## Por qué

El archivo de cada máquina en Drive se sube **entero** en cada pasada
(`serializeOps(ownOps)` en `sync/engine.ts`) y las demás lo bajan entero. Hoy no
importa: los marcadores cambian unas decenas de veces por día. El proyecto
siguiente —estacionar pestañas como entidades del oplog— genera del orden de 200
altas y 200 bajas por día. Sin compactación son ~100 KB/día de log que nunca se
achica (~35 MB/año por máquina), subidos y bajados en cada sync y replegados
enteros cada vez que llega una op fuera de orden.

Objetivo: que el tamaño del archivo de cada máquina quede acotado por lo que
**está vivo** más una ventana de lápidas recientes, no por todo lo que pasó.

## Restricciones que no se tocan

- **Cada máquina escribe únicamente su propio archivo.** Nada de snapshots
  compartidos ni read-modify-write sobre algo común.
- **El resultado del fold no cambia.** Compactar y después plegar tiene que dar
  exactamente el mismo `State` que plegar sin compactar, en todas las máquinas.
- **Nada resucita.** Una entidad borrada no puede volver nunca, ni siquiera por
  ops viejas de una máquina que estuvo offline.
- Las versiones anteriores de Bookie tienen que poder leer un archivo compactado
  sin romperse.

## Dos tipos de basura

| Tipo | Ejemplo | ¿Requiere coordinación? |
|---|---|---|
| Escrituras propias pisadas | renombrar un marcador cinco veces; editar algo ya borrado | No |
| Lápidas | el `del` de cada cosa borrada (y, en el proyecto siguiente, de cada pestaña restaurada) | Sí: hay que saber que todas las máquinas ya la vieron |

## 1. Limpieza local

Corre en cada pasada de sync, **antes** de subir el archivo propio. Toca solo
ops con `dev === deviceId` propio.

Para cada op `set` propia, se le quita el campo `f` si se cumple cualquiera de
estas condiciones:

1. **Pisado por la misma máquina:** existe otra op `set` propia sobre la misma
   entidad, posterior en `compareOps`, que también escribe `f`. La escritura
   anterior ya no puede ganar nunca, sea cual sea lo que hagan las otras máquinas.
2. **Entidad muerta:** la entidad tiene `deletedAt !== null` en el estado actual
   (por un `del` propio o ajeno). La lápida es pegajosa, así que ningún campo de
   una entidad muerta afecta lo que se muestra.

Si una op `set` se queda sin campos, se elimina del log.

**Lo que NO se hace:** fusionar varias ops de distintos `ts` en una sola. LWW es
por campo y por `ts`; si se fusionan, un campo viejo hereda el `ts` nuevo y le gana
a una escritura de otra máquina que en realidad era posterior.

Las ops `del` no se tocan en la limpieza local; solo la purga (§2) las elimina.

## 2. Purga de lápidas

### Encabezado con acuses

El archivo de cada máquina pasa a empezar con una línea de encabezado:

```json
{"hdr":1,"seen":{"bbbb":1760000000000,"cccc":1759990000000}}
```

`seen[X]` es el `ts` máximo de las ops de la máquina `X` que esta máquina ya
ingirió **y sobre las que ya corrió la limpieza local**. Como la limpieza y el
encabezado se escriben en la misma subida, ver `seen[D] ≥ T` en el archivo de una
máquina garantiza que esa máquina ya vio el `del` de `D` en `T` y que su archivo
ya no tiene `set` sobre esa entidad.

`parseOps` reconoce la línea de encabezado y la devuelve aparte; no la cuenta como
descartada.

### Condición de purga

La máquina `D` elimina de su log su op `del` sobre la entidad `E`, con `ts = T`,
cuando se cumplen las dos condiciones:

1. **Acuse de todas las máquinas activas:** para cada máquina `X` con archivo en
   Drive, distinta de `D` y no dada de baja (§3), su encabezado tiene
   `seen[D] ≥ T`.
2. **Ninguna referencia viva:** ninguna op `set` de ninguna máquina, en el log
   local de `D`, apunta a `E`. Esto **incluye las ops de máquinas dadas de baja**
   (hasta su corte), cuyos archivos quedan congelados en Drive: si una de ellas
   tocó `E`, esa lápida no se purga nunca. Es un costo acotado a cambio de que
   nada resucite cuando una máquina nueva lea ese archivo desde cero.

Las ops `del` de otras máquinas sobre la misma `E` **no** cuentan para la
condición 2. Si dos máquinas borraron lo mismo, cada una purga la suya por su
cuenta; si contaran, se bloquearían entre sí para siempre.

### Por qué no resucita nada

Resucitar exige que una op `set` sobre `E` llegue a una máquina que ya no tiene
ninguna lápida de `E`. Las `set` que existían quedan cubiertas por la condición 2.
Una nueva no puede aparecer: toda máquina que acusó ya ve a `E` como muerta y la
UI no ofrece editarla. Las máquinas dadas de baja no pueden aportar ops
posteriores a su corte (§3).

### Máquinas viejas sin encabezado

Una máquina con una versión anterior de Bookie no escribe encabezado, así que
nunca acusa nada y bloquea la purga hasta que se actualice. Es el comportamiento
correcto: no sabemos qué vio.

En esas versiones el encabezado se cuenta como una línea descartada y el panel de
sync muestra "Líneas descartadas: 1" (`newtab/ui/settings.ts`). Es cosmético y se
acepta.

## 3. Baja de máquinas

### Sugerencia

En el panel de sync, una máquina cuyo archivo no se modificó en **más de 30 días**
(`RemoteDevice.lastWrite`, que ya se obtiene en cada pasada) se muestra como
"inactiva hace N días", con un botón **Olvidar esta máquina**. Nada se da de baja
sin ese click.

### Registro

La baja se escribe como un `set` sobre la entidad `dev` existente, con dos campos
nuevos en `DeviceInfo`:

- `retiredAt: number | null`: momento de la baja.
- `cutoff: number | null`: `ts` máximo de las ops de esa máquina que conocía
  quien la dio de baja.

Viaja por el oplog como cualquier otro cambio, así que llega sola a todas las
máquinas.

### Efecto

- Una máquina dada de baja deja de contar en la condición 1 de la purga.
- **Todas las máquinas ignoran sus ops con `ts > cutoff`**, al plegar y al
  evaluar la condición 2. Como su reloj es monotónico, todo lo que hizo sin subir
  queda por encima del corte. El corte viaja dentro de la op, así que todas las
  máquinas descartan exactamente el mismo conjunto, aunque hayan visto versiones
  distintas de su archivo.

### Si vuelve

Al sincronizar, la máquina encuentra su propia entidad `dev` con `retiredAt`
puesto. Entonces:

1. Descarta su log local y su estado.
2. Genera un `deviceId` nuevo.
3. Se reconstruye desde los archivos de Drive.
4. Muestra el aviso: *"Esta máquina estaba dada de baja; se restauró desde la
   nube. Los cambios que no se habían subido antes de la baja se perdieron."*

Su archivo viejo queda en Drive, congelado, y se sigue leyendo hasta el corte:
lo que aportó antes de la baja sigue siendo válido.

## 4. Cambios en el motor de sync

- **Bajar un archivo ajeno reemplaza en vez de sumar.** Hoy `Store.ingest` solo
  agrega. Al bajar el archivo de `B`, las ops locales con `dev === B` pasan a ser
  *exactamente* las del archivo. Sin esto, lo que `B` compactó no desaparecería
  nunca del log de las otras máquinas. Es seguro porque `B` solo elimina ops que no
  afectan el resultado (§1) o lápidas que ya nadie necesita (§2).
- **El archivo propio no se reemplaza al bajarlo.** En arranque en frío se sigue
  bajando para no subir menos de lo que había (`engine.ts`), pero se *suma* al log
  local como hoy.
- **Cursor de subida por contenido, no por cantidad.** `META_PUSHED_COUNT`
  (cantidad de ops propias) deja de servir, porque compactar baja la cantidad. Se
  reemplaza por un hash del contenido serializado (encabezado incluido): se sube
  si difiere del último subido.
- Después de reemplazar ops o purgar lápidas se repliega todo (`foldAll`), porque
  el estado incremental supone un log que solo crece.

## 5. Pruebas

Sobre el `Device` y el Drive falso de `test/`, en el estilo de
`convergence.test.ts`:

- **Equivalencia:** con historiales aleatorios de 3 máquinas, `foldAll(compactado)`
  da lo mismo que `foldAll(original)`.
- **No fusiona:** A escribe `title` en t1 y `order` en t3, B escribe `title` en t2.
  Después de compactar A, gana el `title` de B.
- **Purga bloqueada y liberada:** la lápida sigue mientras falte un acuse y
  desaparece cuando están todos.
- **Nada resucita:** una máquina offline con `set` viejos sobre `E` vuelve después
  de la purga, y `E` sigue muerta.
- **Doble borrado:** A y B borran `E`; cada una purga la suya sin bloquearse.
- **Baja:** las ops por encima del corte se ignoran en todas las máquinas; la
  máquina que vuelve se reinicia con id nuevo y avisa.
- **Archivo congelado:** una máquina dada de baja que tocó `E` impide purgar la
  lápida de `E`.
- **Compatibilidad:** el parser reconoce el encabezado; un archivo sin encabezado
  (versión vieja) se lee igual y su máquina cuenta como "sin acuse".
- **Tamaño acotado:** 10.000 ciclos de crear y borrar entre 3 máquinas que
  sincronizan seguido; el archivo de cada una queda por debajo de un tope fijo.

## Fuera de alcance

- Las pestañas en sí (proyecto siguiente, con su propio spec).
- `undel` / deshacer borrado.
- Purgar los registros de uso (`use`) de marcadores borrados: son una op por
  marcador y máquina, el volumen no lo justifica.
- Compactación del estado materializado o de IndexedDB más allá de reemplazar
  ops: el estado ya es derivado.
