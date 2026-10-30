# Material para la ficha de Chrome Web Store

Todo listo para copiar y pegar en el Developer Dashboard. La política de
privacidad está en [privacy-policy.md](privacy-policy.md) y hay que hospedarla en
una URL pública (un Gist o GitHub Pages alcanza).

---

## Nombre

```
Bookie
```

## Descripción breve

Máximo 132 caracteres. Esta usa 129 (es la misma del `manifest.json`):

```
Reemplaza la pestaña nueva por un tablero de marcadores y guarda ahí las pestañas que no usás. Sincronización opcional con Drive.
```

## Descripción detallada

> Menciona explícitamente que reemplaza la pestaña nueva, en la primera línea.
> Los revisores miran con lupa las extensiones que hacen eso, porque es un vector
> clásico de adware. Ocultarlo es la forma más rápida de que te rechacen.

```
Bookie reemplaza la página de pestaña nueva por un tablero donde tus marcadores
viven organizados en categorías, a la vista y a un click. Y si abrís más
pestañas de las que podés manejar, también las ordena por vos.

En lugar de una lista interminable en la barra del navegador, tenés tableros
—uno para el trabajo, otro para lo personal, los que quieras— con los marcadores
agrupados en paneles de colores. Todo se reordena arrastrando.

QUÉ PODÉS HACER

• Organizar en tableros, categorías y columnas
• Arrastrar y soltar para reordenar o mover entre categorías
• Buscar entre todos tus marcadores mientras escribís
• Renombrar con doble click, sin abrir ventanas
• Distinguir categorías por color
• Ver el ícono de cada sitio, tomado del caché local del navegador

PESTAÑAS SUSPENDIDAS

Las pestañas que no usás hace un rato se cierran solas y quedan en "Pestañas",
arriba de tus tableros, agrupadas por el momento en que se cerraron. Un click
las vuelve a abrir; otro las guarda como marcador en el panel que elijas.

• Vos elegís después de cuánto tiempo sin usarlas: 2 horas, 4, un día, lo que
  quieras. O las suspendés todas a mano, con un botón
• Nunca se cierran la pestaña activa, las fijadas ni las que reproducen sonido
• Podés indicar sitios que no se cierran nunca, como tu correo o tus reuniones
• Viene desactivado: no se cierra nada hasta que lo actives

DESDE CUALQUIER PÁGINA

• Click en el ícono de Bookie: tus pestañas suspendidas y un buscador que
  encuentra pestañas y marcadores a la vez
• Clic derecho → "Guardar en Bookie…" para guardar la página (o un link) en el
  tablero y panel que elijas, sin salir de donde estás
• Clic derecho → "Suspender en Bookie" para cerrar la pestaña y dejarla en
  Pestañas
• Atajos de teclado: Alt+Shift+B abre el menú y Alt+Shift+S suspende la pestaña

SINCRONIZACIÓN OPCIONAL

Si trabajás en más de una computadora, podés conectar tu cuenta de Google y tener
los mismos marcadores en todas. Las pestañas suspendidas también viajan: lo que
cerraste en la oficina lo reabrís desde tu casa.

Los datos se guardan en una carpeta privada de TU Google Drive, oculta entre tus
archivos y accesible solo por esta extensión. No hay servidores intermedios: la
información viaja entre tu computadora y tu cuenta, y nadie más puede verla.

El permiso que se solicita es el mínimo posible (drive.appdata): da acceso
únicamente a esa carpeta. Bookie no puede ver el resto de tu Drive.

La sincronización viene desactivada. Si no la activás, todo queda en tu
computadora y la extensión funciona igual.

PRIVACIDAD

• Sin analítica, sin telemetría, sin publicidad, sin rastreadores
• No se recolecta ningún dato: el desarrollador no tiene servidores
• No se lee tu historial de navegación ni el contenido de las páginas
• Para suspender pestañas, Bookie mira solo la dirección, el título y hace
  cuánto no usás cada pestaña abierta. Guarda únicamente las que se suspenden
• Los íconos salen del caché de Chrome, no se le piden a ningún servicio externo
```

> Si algún día publicás el código, agregá al final `Código abierto: <URL>`. Sin
> repositorio público esa frase es una afirmación falsa en un listado público, y
> es de las que un revisor puede verificar.

## Categoría

`Productividad` → subcategoría `Herramientas`

## Idioma

Español (podés agregar traducciones después; no bloquea la publicación)

## Visibilidad

**No listada.** Se instala con el link, no aparece en búsquedas, y las
actualizaciones llegan solas a todas tus máquinas.

> Importante: publicar la extensión NO saca al cliente OAuth del modo Testing.
> Son trámites separados. Si alguien ajeno a tu lista de usuarios de prueba
> instala Bookie, va a poder usarla en local pero no va a poder sincronizar.

---

## Descripción de la finalidad única

Campo obligatorio, en la pestaña **Prácticas de privacidad**. La política exige
que la extensión tenga UNA finalidad angosta y fácil de entender. El riesgo acá
es que la sincronización parezca una segunda finalidad; por eso el texto la
presenta como parte de la misma.

```
Bookie tiene una única finalidad: organizar y dar acceso, desde la página de
pestaña nueva, a las páginas web que el usuario quiere conservar.

Reemplaza esa página por un tablero donde los marcadores se agrupan en
categorías, se reordenan arrastrando y se buscan al escribir.

Las pestañas estacionadas son la misma finalidad aplicada a las páginas que el
usuario tiene abiertas: las que no usa se cierran y se conservan en ese mismo
tablero, desde donde se reabren o se convierten en marcadores.

La sincronización opcional con Google Drive no es una finalidad aparte: existe
para que esos mismos datos estén disponibles cuando el usuario usa más de una
computadora.
```

> El riesgo con las pestañas es que parezcan una segunda finalidad. Por eso el
> texto las presenta como lo mismo que los marcadores —páginas que el usuario
> conserva— y no como "gestión de pestañas" a secas.

## Justificación del uso de código remoto

```
La extensión no usa código remoto.

Todo el JavaScript y el CSS se empaquetan dentro del archivo publicado. No se
cargan scripts externos, no se usa eval ni new Function, y no hay importaciones
dinámicas desde ninguna URL.

Las únicas solicitudes de red son a la API de Google Drive, y devuelven datos del
propio usuario (sus marcadores, en formato JSON), que nunca se ejecutan como
código.
```

> En el formulario esto corresponde a **"No, no utilizo código remoto"**. Marcarlo
> mal dispara una revisión mucho más exigente.

---

## Justificación de permisos

El dashboard pide una explicación por permiso. Tienen que ser concretas: decir
"para que funcione la extensión" es motivo de rechazo.

### `storage`

```
Guarda las preferencias de la interfaz y el token de acceso de Google necesario
para la sincronización opcional con Drive. No se transmite a ningún servidor del
desarrollador, que no existe.
```

### `unlimitedStorage`

```
Los marcadores se guardan localmente en IndexedDB. Una colección grande, con su
historial de cambios para poder sincronizar sin perder datos, supera la cuota por
omisión. Sin este permiso el usuario perdería información al llegar al límite.
```

### `favicon`

```
Muestra el ícono de cada sitio junto a su marcador, para poder reconocerlos de un
vistazo. Usa el caché local de favicons del navegador: no se hace ninguna
solicitud de red, lo que evita revelar a terceros qué sitios guardó el usuario.
```

### `identity`

```
Permite iniciar sesión con Google mediante OAuth cuando el usuario activa la
sincronización opcional con Drive. Sin este permiso no hay forma de autorizar el
acceso a su propia carpeta de datos. La función viene desactivada y solo se usa
si el usuario la habilita.
```

### `tabs`

```
Se usa para suspender pestañas y para guardar la página actual.

Para suspender, lee la dirección, el título y el momento de último uso de las
pestañas abiertas, cierra las que el usuario no usa hace más del tiempo que
eligió y las conserva en su tablero para reabrirlas con un click. La función
automática viene desactivada; el usuario también puede suspender una pestaña a
mano desde el clic derecho, el ícono de la extensión o un atajo de teclado.

Para guardar, lee la dirección y el título de la pestaña activa cuando el
usuario elige "Guardar en Bookie".

No se lee el contenido de las páginas ni el historial de navegación, y solo se
guardan las pestañas que efectivamente se suspenden o se guardan.
```

### `alarms`

```
Revisa una vez por minuto si hay pestañas que llevan sin usarse más del tiempo
elegido por el usuario, para suspenderlas. Sin una alarma, la suspensión
automática solo podría ocurrir al abrir una pestaña nueva. Si el usuario no la
activó, la revisión termina sin hacer nada.
```

### `contextMenus`

```
Agrega dos opciones al clic derecho: "Guardar en Bookie…" (sobre una página o
un link), que abre el formulario de la extensión para elegir en qué tablero y
panel guardarlo, y "Suspender en Bookie" (sobre una página o el ícono de la
extensión), que cierra la pestaña y la conserva en el tablero de pestañas para
reabrirla después. Solo actúan cuando el usuario las elige.
```

### `host_permissions` — `https://www.googleapis.com/` y `https://oauth2.googleapis.com/`

```
Lee y escribe los datos del usuario en la carpeta privada de su propio Google
Drive (API de Drive, en googleapis.com) y revoca el token de acceso cuando
desconecta la cuenta (oauth2.googleapis.com). Son los únicos hosts que contacta
la extensión.
```

### `chrome_url_overrides.newtab`

```
La extensión ES un reemplazo de la página de pestaña nueva: su función principal
es mostrar los marcadores organizados al abrir una pestaña. El usuario lo elige
al instalarla y puede revertirlo desinstalándola.
```

---

## Formulario de uso de datos

Las tres certificaciones se cumplen. Marcá las tres:

- ✅ No vendo ni transfiero datos de usuarios a terceros ajenos a los casos de uso aprobados
- ✅ No uso ni transfiero datos para fines ajenos a la funcionalidad principal
- ✅ No uso ni transfiero datos para determinar solvencia crediticia ni para préstamos

Sobre qué datos maneja, declarar con honestidad:

| Categoría | ¿Aplica? | Aclaración a incluir |
|---|---|---|
| Contenido de sitios web | Sí | Direcciones y títulos que el usuario elige guardar como marcadores, y los de las pestañas que se estacionan. Quedan en su equipo y, si lo activa, en su propio Drive. |
| Información de autenticación | Sí | Un token de acceso de Google guardado localmente, solo si activa la sincronización. Nunca se envía a nadie más que a Google. |
| Historial de navegación | **Sí** | No se lee el historial del navegador. Pero para estacionar pestañas se consulta la dirección, el título y el último uso de las pestañas abiertas, y se guardan las que se cierran. Declararlo como "No" sería falso. |
| Información personal identificable | **No** | — |
| Ubicación, salud, finanzas, comunicaciones | **No** | — |

> La distinción que importa: la extensión **maneja** esos datos, pero el
> desarrollador **no recolecta** ninguno. Conviene dejarlo escrito en las
> aclaraciones, porque es lo que un revisor va a querer confirmar.

---

## Capturas de pantalla

Mínimo 1, hasta 5. **1280×800** (recomendado) o 640×400. PNG o JPEG, sin bordes
ni marcos de navegador.

Las que más ayudan a que aprueben, en orden:

1. **El tablero con contenido real** — varios paneles, categorías de colores,
   íconos visibles. Es la que muestra que la extensión hace lo que dice.
2. **Un arrastre a mitad de camino** — con el indicador de posición visible.
3. **La búsqueda con resultados** filtrados.
4. **El panel de sincronización conectado** — refuerza que los datos van al Drive
   del usuario. Tapá el ID de tu computadora si te incomoda.
5. **Las pestañas estacionadas**, agrupadas por tanda.

Para tomarlas: abrí una pestaña nueva, poné la ventana en 1280×800 y capturá solo
el contenido de la página, sin la barra de Chrome.

---

## Checklist antes de enviar

### Pestaña Prácticas de privacidad
- [ ] Descripción de la finalidad única
- [ ] Justificación de `favicon`
- [ ] Justificación de `identity`
- [ ] Justificación de `storage`
- [ ] Justificación de `tabs`
- [ ] Justificación de `alarms`
- [ ] Justificación de `contextMenus`
- [ ] Justificación de `unlimitedStorage`
- [ ] Justificación del permiso de host
- [ ] Justificación de código remoto → **No utilizo código remoto**
- [ ] Las tres certificaciones de uso de datos marcadas

### Página Configuración (a nivel cuenta, no del elemento)
- [ ] Correo de contacto del editor cargado
- [ ] Correo de contacto **verificado** (llega un mail con un enlace; sin este
      paso no se puede publicar aunque todo lo demás esté completo)

### Resto
- [ ] Política de privacidad hospedada, con la URL cargada en el dashboard
- [ ] Versión del `manifest.json` incrementada respecto del envío anterior
- [ ] `npm run package` corrido después del último cambio
- [ ] Al menos una captura de 1280×800
- [ ] Las ocho justificaciones de permiso pegadas
- [ ] Ficha y descripción actualizadas con las pestañas estacionadas
- [ ] Formulario de uso de datos: **Historial de navegación → Sí**
- [ ] Política de privacidad re-hospedada (cambió con las pestañas)
- [ ] Visibilidad en **No listada**
- [x] **ID asignado por la Store:** `kpefiblmcpjjmgiimkkenbcpdbhokelj`
- [ ] Agregar `https://kpefiblmcpjjmgiimkkenbcpdbhokelj.chromiumapp.org/` a los
      URIs de redireccionamiento en Cloud Console, **sin borrar el de
      desarrollo** (`edpkpneffimafpglmceadcnkanpogohp`), para que sigan
      funcionando las dos versiones
