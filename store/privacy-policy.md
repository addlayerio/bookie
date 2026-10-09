# Política de privacidad de Bookie

**Última actualización:** 9 de octubre de 2026

Bookie es una extensión de Chrome que reemplaza la página de pestaña nueva por un
tablero de marcadores organizados en categorías, y que puede cerrar las pestañas
que no usás y conservarlas en ese tablero.

## Resumen

**No recolectamos ningún dato.** Bookie no tiene servidores. No existe ningún
sistema al que se envíe tu información: lo que guardás queda en tu computadora y,
si vos lo activás, en tu propia cuenta de Google Drive. El desarrollador no puede
ver, acceder ni recuperar nada de eso.

## Qué guarda Bookie

Únicamente lo que vos creás dentro de la extensión:

- Marcadores: dirección web, título y una nota opcional
- Categorías y tableros: nombre, color y orden
- Pestañas estacionadas: dirección web, título, momento en que se cerraron y en
  qué computadora estaban
- Un nombre para cada computadora, para distinguirlas al sincronizar
- Preferencias de la interfaz, como el último tablero abierto, y la configuración
  de las pestañas (si se estacionan solas, después de cuánto tiempo y qué sitios
  no se cierran nunca)

Bookie **no** lee tu historial de navegación, ni tus marcadores del navegador, ni
el contenido de las páginas que visitás.

## Pestañas estacionadas

Para estacionar pestañas, Bookie consulta la dirección, el título y el momento de
último uso de las pestañas que tenés abiertas. Lo hace una vez por minuto si
activaste el estacionamiento automático, o cuando apretás "Estacionar las
abiertas". Con eso decide cuáles cerrar; de las que **no** se cierran no guarda
nada.

Las que se cierran quedan guardadas, igual que un marcador, hasta que las volvés a
abrir o las descartás. La función viene desactivada.

Cuando usás "Guardar en Bookie…" o "Suspender en Bookie" desde el clic derecho, el
ícono de la extensión o un atajo de teclado, Bookie lee la dirección y el título
de esa pestaña (o del link elegido), y nada más.

## Dónde se guarda

**En tu computadora.** Todo se almacena localmente con IndexedDB, dentro del
espacio privado de la extensión.

**En tu Google Drive, solo si conectás la sincronización.** La función es opcional
y está desactivada hasta que la actives explícitamente. Cuando la activás:

- Los datos se guardan en la carpeta de datos de aplicación de tu Drive
  (`appDataFolder`), que es privada de esta extensión y está oculta entre tus
  archivos
- El permiso solicitado es `drive.appdata`, que **solo** da acceso a esa carpeta.
  Bookie no puede ver, listar ni modificar ningún otro archivo de tu Drive
- Esos datos viajan entre tu computadora y tu cuenta de Google. No pasan por
  ningún servidor del desarrollador, porque no existe ninguno

Para leer y escribir esa carpeta, Bookie guarda localmente un token de acceso de
Google. Se almacena en el área de almacenamiento local de la extensión, nunca se
transmite a nadie más que a Google, y se borra al desconectar la cuenta.

## Con quién se comparte

Con nadie.

Bookie se comunica exclusivamente con servicios de Google, y solo para hacer
funcionar la sincronización que vos activaste:

| Destino | Para qué |
|---|---|
| `accounts.google.com` | Iniciar sesión y autorizar el acceso |
| `www.googleapis.com` | Leer y escribir en la carpeta privada de tu Drive |
| `oauth2.googleapis.com` | Revocar el acceso cuando desconectás la cuenta |

No hay analítica, ni telemetría, ni publicidad, ni rastreadores, ni bibliotecas de
terceros que reporten uso. No vendemos datos, entre otras razones porque no los
tenemos.

Los iconos de los sitios se toman del caché local de Chrome. Bookie no le pide
iconos a ningún servicio externo, así que la lista de sitios que guardaste no se
filtra a nadie.

## Cómo borrar tus datos

- **Locales:** desinstalá la extensión. Chrome elimina su almacenamiento.
- **En Drive:** abrí el panel de sincronización y usá *Desconectar*. Para eliminar
  además la carpeta guardada, entrá a la configuración de tu cuenta de Google, en
  la sección de aplicaciones con acceso a tu cuenta, y quitá el acceso de Bookie.

Podés desactivar la sincronización cuando quieras. La extensión sigue funcionando
solo con los datos locales.

## Menores

Bookie no está dirigido a menores de 13 años y no recolecta datos de nadie.

## Cambios

Si esta política cambia, se actualizará la fecha del encabezado y la versión
publicada junto con la extensión.

## Contacto

Ante cualquier duda sobre esta política, escribí a: **Mpanichella@live.com**
