<p align="center"><img src="docs/banner.png" alt="Caja TV" width="100%"></p>

<p align="center">
  <a href="README.md">English</a> · <b>Español</b>
</p>

# Caja TV

**Corre apps de Android TV en tu PC con Windows dentro de una caja aislada, y contrólalas desde el teléfono.**

La mayoría de los emuladores de Android para PC están llenos de publicidad y no se pueden manejar desde el teléfono. Caja TV va por otro camino: usa el **emulador oficial de Android** de Google con la **imagen oficial de Android TV**, cierra la red del dispositivo virtual y te da un control remoto en el navegador del teléfono. Escaneas un QR y listo.

Nació para una tarea concreta: instalar un `.apk` del que no te fías del todo y verlo en grande, **sin que pueda tocar tu PC ni tu red de casa**.

<p align="center">
  <img src="docs/app.png" alt="Ventana principal" width="68%">
  &nbsp;
  <img src="docs/control.png" alt="Control en el teléfono" width="24%">
</p>

## Funciones

- **Instalar APK arrastrando.** Antes de instalarlo dentro de la caja muestra el nombre, el paquete y la huella SHA-256.
- **Control desde el teléfono por Wi-Fi.** Flechas, OK, Atrás, Inicio, Menú, volumen, play/pausa, canal +/− y un cuadro para escribir usuarios y búsquedas. Se vincula con un QR que lleva un código secreto.
- **Pantalla completa** con un botón, con `F11` o desde el teléfono.
- **Un clic y a ver.** Elige qué app se abre al encender la TV y si va en pantalla completa.
- **Encender, apagar y dormir desde el teléfono.** Con Caja TV abierta en la PC, enciende la TV desde el sofá o deja que se apague sola en 30, 60 o 90 minutos.
- **Elige el monitor.** Un mapa de tus monitores en el teléfono: toca uno y la TV se coloca ahí, y lo recuerda.
- **Arranque rápido.** Tras el primer arranque enciende en unos 10 segundos gracias a los snapshots del emulador. Si alguna vez un snapshot sale en negro, Caja TV lo repara y arranca en frío sola.
- **Prueba de aislamiento integrada.** Desde *dentro* del Android intenta llegar a tu PC y a tu red por TCP y UDP, mientras unos receptores en la PC registran cualquier cosa que llegue. Muestra el resultado tal cual es.
- **Restablecer de fábrica.** Un clic y la caja vuelve a un Android limpio.
- **Sin pausas accidentales.** Como una TV de verdad, la caja no tiene pantalla táctil: los clics del mouse sobre su ventana (por ejemplo, desde una app de touchpad remoto) no le llegan al Android. Usa el control del teléfono o el teclado.
- **Recuperar el sonido.** Si cambias la salida de audio de Windows con la TV encendida, el emulador se queda mudo. Caja TV lo detecta y ofrece un botón **Recuperar sonido** en la PC y en el control del teléfono.

## Cómo funciona el aislamiento

| Capa | Qué hace |
|---|---|
| Máquina virtual | Android corre en la máquina virtual del emulador, con hipervisor. No ve tus discos, archivos ni programas. |
| Filtro de red | Toda conexión TCP del Android pasa por un proxy filtrante local (`-http-proxy`) que las apps no pueden saltarse. Solo deja salir a internet público **IPv4**. Rechaza tu PC (`10.0.2.2` → `127.0.0.1`), los rangos privados y reservados, tu red, las direcciones propias de esta PC y la IP pública de tu casa (NAT de retorno). También rechaza todo destino IPv6, así que trucos como `::ffff:7f00:1` no funcionan. Resuelve los nombres con su propio resolvedor (sin archivo hosts ni búsquedas en la red local), rechaza nombres sueltos como `router` y se conecta a la IP que verificó, así que los trucos de *DNS rebinding* no funcionan. Si el proxy se detiene, el Android se queda sin conexión: nunca sale directo. |
| DNS | Android resuelve con `1.1.1.1` / `8.8.8.8`, nunca con tu router. |
| Hardware | Cámara, micrófono, GPS, sensores, tarjeta SD, Wi-Fi virtual y Bluetooth desactivados. El portapapeles compartido con Windows se apaga mientras la caja está encendida y luego se restaura. Se apagan funciones del emulador que no hacen falta para ver TV, para reducir con qué puede hablar el Android en la PC: decodificador de video en la PC, módem simulado, UWB, GPS, interfaz de netsim y métricas de uso. |
| Archivos APK | El APK **nunca se abre ni se analiza en la PC**. La PC solo calcula su SHA-256; el nombre del paquete, la versión y si es versión TV se le preguntan al Android después de instalarlo, dentro de la caja. |
| Control del teléfono | Envía teclas y toques *hacia adentro*. Hacia afuera solo manda a tu teléfono los textos y carátulas que hay en la TV (pestaña Explorar). La lista «Seguir viendo» se guarda solo en tu PC. Escucha solo en la dirección de tu red de casa (no en todas las tarjetas de red), exige el código secreto del QR, revisa la cabecera `Host`, usa una CSP estricta y el código se puede cambiar con un clic. |
| Blindaje UDP (opcional) | El UDP no pasa por el proxy, así que con un clic (y un permiso de administrador) se crean reglas del Firewall de Windows para la **copia privada** del emulador de Caja TV. No afecta a otros emuladores de tu PC. Las órdenes de administrador viajan codificadas en la línea de comandos: no hay ningún archivo que otro programa pueda cambiar mientras aparece el permiso. Caja TV pregunta antes de encender sin él. |

### Limitación conocida (dicha claramente)

Con el blindaje UDP activo, el UDP hacia **otros equipos de tu red** (router, TV, teléfonos) queda bloqueado. Pero **Windows no filtra el tráfico interno del propio equipo**, así que una app maliciosa todavía podría mandar paquetes UDP a programas **de esta misma PC** que escuchan por UDP. Tus archivos y todo el TCP siguen bloqueados. La prueba de aislamiento lo muestra como un aviso amarillo.

La otra advertencia honesta: Caja TV usa el emulador oficial de Android como frontera de seguridad. Un ataque que lograra escapar del propio emulador (un fallo en QEMU o en los gráficos que se procesan en la PC) correría con los permisos de tu usuario de Windows. Ese tipo de ataque es raro y caro, pero no imposible. Mantén actualizado el emulador del SDK de Android.

Ten en cuenta también que lo que escribas *dentro* de una app (usuarios, contraseñas) lo ve esa app. No reutilices ahí contraseñas importantes.

## Requisitos

- Windows 10/11 de 64 bits con virtualización por hardware (el emulador usa WHPX).
- El emulador y las platform-tools del SDK de Android. Basta con instalar [Android Studio](https://developer.android.com/studio) o las herramientas de línea de comandos. Caja TV busca el SDK en `%LOCALAPPDATA%\Android\Sdk` o en `ANDROID_SDK_ROOT`. Las `build-tools` son opcionales y sirven para leer el nombre de los APK.
- Cerca de 1 GB para la imagen Android TV (x86_64, Android 16). Caja TV la descarga de Google la primera vez y verifica su checksum.
- 4 GB de RAM libres mientras la caja está encendida.

<p align="center"><img src="docs/preparar.png" alt="Primera preparación" width="68%"></p>

## Instalar

Descarga `CajaTV-Setup-x.y.z.exe` desde [Releases](../../releases) y ejecútalo. Se instala solo para tu usuario (sin permisos de administrador) y crea un acceso directo en el escritorio.

El instalador no tiene firma digital, así que la primera vez Windows SmartScreen puede mostrar un aviso.

## Uso

1. Abre **Caja TV** y pulsa el botón de encendido. La ventana de la TV se abre al lado de la app.
2. Arrastra un `.apk` a la app, o usa **Instalar APK…**, y luego pulsa **Abrir**.
3. Escanea el QR con el teléfono (misma Wi-Fi). Si Windows pregunta por el firewall, permite **Redes privadas**.
4. Opcional: activa el **Blindaje UDP**, enciende la TV y pulsa **Probar ahora**.

Si una app tiene versión **para TV**, usa esa (se maneja con flechas). Las apps que solo traen código x86 de 32 bits pueden no funcionar.

## Compilar desde el código

```bash
npm install
npm start          # ejecutar en desarrollo
npm run dist       # generar el instalador NSIS en dist/
```

`npx electron tools/capturas.js` vuelve a generar las capturas de `docs/` con datos de ejemplo.

## Estructura

```
main.js            Proceso principal de Electron, IPC, atajo F11
preload.js         Puente seguro hacia la interfaz
renderer/          Interfaz de la app
src/motor.js       Ciclo del emulador, AVD, APKs, blindaje UDP, prueba de aislamiento
src/proxy.js       Proxy filtrante (solo internet público)
src/control.js     Servidor del control del teléfono (protegido con código)
src/remote.html    Página del control
src/teclas.js      Envío de teclas por una sesión adb permanente
src/ventana.ps1    Pantalla completa sin bordes para la ventana del emulador
```

## Aviso

Caja TV es un proyecto independiente y no está afiliado a Google ni a ninguna app que instales en ella. Instala solo apps y mira solo contenido que tengas derecho a usar.

## Licencia

[MIT](LICENSE)
