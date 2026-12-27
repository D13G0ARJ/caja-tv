// Motor de Caja TV: prepara la imagen Android TV, crea el dispositivo aislado,
// lo enciende sin red propia (solo a través del proxy filtrante) e instala APKs.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const dgram = require('dgram');
const net = require('net');
const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { startProxy } = require('./proxy');
const { Consola } = require('./consola');
const { Teclas } = require('./teclas');
const { VigiaAudio } = require('./audio');
const { listarSalidas, fijarSalida } = require('./salida');
const { prepararArreglo, COMPROBAR } = require('./vendorfix');
const { Lector, cargando, esVideo, pregunta, terminar } = require('./explorar');
const { Viendo, normal, retomar, tarjeta, PLAY } = require('./viendo');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const SDK = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME || path.join(LOCAL, 'Android', 'Sdk');
const BASE = path.join(LOCAL, 'CajaTV');
const AVD_HOME = path.join(BASE, 'avd');
const EMU_HOME = path.join(BASE, 'home');
const AVD = 'CajaTV';
const CONSOLE_PORT = 5584;
const ADB_PORT = CONSOLE_PORT + 1;
// DNS públicos: el Android nunca le pregunta nada a tu router.
const DNS = ['1.1.1.1', '8.8.8.8'];
// Copia propia del emulador (enlaces duros, 0 bytes extra) para que las reglas
// de firewall de Caja TV no afecten a otros emuladores de la PC.
const EMU_PRIVADO = path.join(BASE, 'emulador');
const FW_NOMBRE = 'Caja TV - blindaje';

// x86_64: las apps traen código nativo de 64 bits y corren sin traducción ARM
// (los protectores tipo "ijiami" fallan con la imagen x86 de 32 bits).
const IMAGEN = {
  rel: path.join('system-images', 'android-36', 'android-tv', 'x86_64'),
  url: 'https://dl.google.com/android/repository/sys-img/android-tv/x86_64-36_r04.zip',
  sha1: '76ce3bce72a6834949ec880de38c3890f9b5fa11',
  bytes: 990109855,
  target: 'android-36',
  abi: 'x86_64',
};

const RUTAS = {
  emulador: path.join(SDK, 'emulator', 'emulator.exe'),
  emuladorPrivado: path.join(EMU_PRIVADO, 'emulator.exe'),
  adb: path.join(SDK, 'platform-tools', 'adb.exe'),
  imagen: path.join(SDK, IMAGEN.rel),
  avdDir: path.join(AVD_HOME, AVD + '.avd'),
  apps: path.join(BASE, 'apps.json'),
  config: path.join(BASE, 'config.json'),
  log: path.join(BASE, 'emulador.log'),
  arreglo: path.join(BASE, 'arreglo-mapper.json'),
};

const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const POWERSHELL = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const REG = path.join(SYS32, 'reg.exe');
const PKG_OK = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
function validarPkg(pkg) { if (!PKG_OK.test(String(pkg || ''))) throw new Error('Nombre de app no válido.'); return pkg; }

const CLIP_KEY = 'HKCU\\Software\\Android Open Source Project\\Emulator\\set';

function sh(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: opts.timeout || 120000, env: opts.env || process.env }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code ?? 1) : 0, out: String(stdout || ''), err: String(stderr || '') });
    });
  });
}
const esperar = ms => new Promise(r => setTimeout(r, ms));

function leerJson(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return def; } }
function guardarJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); }

class Motor extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.proxy = null;
    this.consola = null;
    this.serial = null;
    this.fase = 'apagada'; // apagada | encendiendo | lista | apagando
    this.clipPrevio = null;
    this.wipeSiguiente = false;
    this.viendo = new Viendo(path.join(BASE, 'viendo.json'));
    this.dormirA = 0; // hora (ms) a la que se apaga sola; 0 = sin temporizador
    this.audio = new VigiaAudio();
    this.audio.on('cambio', c => this.emit('audio', c));
    this.audio.on('silencio', seg => this.revisarMudo(seg).catch(() => {}));
    // undefined = el usuario nunca eligió (no se toca Windows); '' = la
    // predeterminada de Windows; '{0.0.0.00000000}.{…}' = salida fija.
    this.salidaAudio = undefined;
    this.audio.on('sesion', () => this.aplicarSalida().catch(() => {}));
    fs.mkdirSync(BASE, { recursive: true });
  }

  log(msg) { this.emit('log', msg); }

  // Registro de diagnóstico (local, nunca sale de la PC). Máx. ~5 MB.
  diag(tipo, dato) {
    try {
      const f = path.join(BASE, 'diagnostico.log');
      try { if (fs.statSync(f).size > 5 * 1024 * 1024) fs.renameSync(f, f + '.1'); } catch {}
      const hora = new Date().toLocaleString('sv-SE').replace(' ', 'T');
      fs.appendFileSync(f, `${hora} ${tipo} ${typeof dato === 'string' ? dato : JSON.stringify(dato)}\n`);
    } catch {}
  }
  setFase(f, detalle) { this.fase = f; this.emit('fase', { fase: f, detalle }); }

  // ---------- estado ----------
  estado() {
    return {
      sdk: fs.existsSync(RUTAS.emulador) && fs.existsSync(RUTAS.adb),
      imagen: fs.existsSync(path.join(RUTAS.imagen, 'system.img')),
      avd: fs.existsSync(path.join(RUTAS.avdDir, 'config.ini')),
      fase: this.fase,
      apps: leerJson(RUTAS.apps, []),
      proxy: this.proxy ? this.proxy.stats : null,
      audioCambio: this.audio.cambio,
      dormirA: this.dormirA,
    };
  }

  // ---------- preparación ----------
  async prepararImagen(onProg = () => {}) {
    if (fs.existsSync(path.join(RUTAS.imagen, 'system.img'))) return;
    const tmp = path.join(BASE, 'descarga');
    fs.mkdirSync(tmp, { recursive: true });
    const zip = path.join(tmp, 'androidtv.zip');
    await new Promise((resolve, reject) => {
      const bajar = (url, saltos = 0) => https.get(url, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && saltos < 5) {
          res.resume();
          const sig = new URL(res.headers.location, url);
          if (sig.protocol !== 'https:') return reject(new Error('Descarga redirigida a un sitio inseguro.'));
          return bajar(sig.href, saltos + 1);
        }
        if (res.statusCode !== 200) return reject(new Error('Descarga falló: HTTP ' + res.statusCode));
        const total = Number(res.headers['content-length']) || IMAGEN.bytes;
        let hecho = 0; const h = crypto.createHash('sha1');
        const out = fs.createWriteStream(zip);
        res.on('data', c => { hecho += c.length; h.update(c); onProg({ etapa: 'descarga', hecho, total }); });
        res.pipe(out);
        out.on('finish', () => {
          const sum = h.digest('hex');
          if (sum !== IMAGEN.sha1) return reject(new Error('La descarga llegó dañada (checksum distinto). Intenta otra vez.'));
          resolve();
        });
        res.on('error', reject); out.on('error', reject);
      }).on('error', reject);
      bajar(IMAGEN.url);
    });
    onProg({ etapa: 'extraer' });
    const destino = path.dirname(RUTAS.imagen);
    fs.mkdirSync(destino, { recursive: true });
    const tar = path.join(SYS32, 'tar.exe');
    const r = await sh(tar, ['-xf', zip, '-C', destino], { timeout: 600000 });
    if (!r.ok || !fs.existsSync(path.join(RUTAS.imagen, 'system.img'))) throw new Error('No se pudo extraer la imagen: ' + r.err);
    await fsp.rm(tmp, { recursive: true, force: true });
  }

  crearAvd() {
    fs.mkdirSync(RUTAS.avdDir, { recursive: true });
    fs.writeFileSync(path.join(AVD_HOME, AVD + '.ini'),
      `avd.ini.encoding=UTF-8\npath=${RUTAS.avdDir}\npath.rel=avd\\${AVD}.avd\ntarget=${IMAGEN.target}\n`);
    const cfg = {
      AvdId: AVD, 'avd.ini.displayname': 'Caja TV', 'avd.ini.encoding': 'UTF-8',
      'abi.type': IMAGEN.abi, 'hw.cpu.arch': IMAGEN.abi,
      'image.sysdir.1': IMAGEN.rel + '\\', 'tag.id': 'android-tv', 'tag.display': 'Android TV', target: IMAGEN.target,
      'hw.device.manufacturer': 'Google', 'hw.device.name': 'tv_1080p',
      'hw.lcd.width': 1920, 'hw.lcd.height': 1080, 'hw.lcd.density': 320, 'hw.initialOrientation': 'landscape',
      'hw.ramSize': 4096, 'vm.heapSize': 512, 'hw.cpu.ncore': 4, 'disk.dataPartition.size': '8G',
      'hw.keyboard': 'yes', 'hw.dPad': 'yes', 'hw.mainKeys': 'no', 'hw.trackBall': 'no',
      // Como una TV de verdad: sin pantalla táctil. Los clics del mouse sobre la
      // ventana (p. ej. un touchpad remoto) no le llegan al Android ni pausan nada.
      'hw.screen': 'no-touch',
      // Sin hardware que pueda espiar ni compartir nada
      'hw.camera.back': 'none', 'hw.camera.front': 'none', 'hw.audioInput': 'no', 'hw.audioOutput': 'yes',
      'hw.gps': 'no', 'hw.accelerometer': 'no', 'hw.gyroscope': 'no',
      'hw.sensors.orientation': 'no', 'hw.sensors.proximity': 'no', 'hw.sensors.light': 'no',
      'hw.sensors.pressure': 'no', 'hw.sensors.humidity': 'no', 'hw.sensors.magnetic_field': 'no',
      'hw.sdCard': 'no',
      'hw.gpu.enabled': 'yes', 'hw.gpu.mode': 'auto',
      'fastboot.forceColdBoot': 'no', 'fastboot.forceFastBoot': 'yes',
      showDeviceFrame: 'no', 'skin.dynamic': 'yes', 'skin.name': '1920x1080', 'PlayStore.enabled': 'false',
    };
    fs.writeFileSync(path.join(RUTAS.avdDir, 'config.ini'),
      Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  }

  // Ajustes que se añadieron después de crear el dispositivo
  ajustarAvd() {
    const f = path.join(RUTAS.avdDir, 'config.ini');
    let s = fs.readFileSync(f, 'utf8');
    const poner = (k, v) => {
      const re = new RegExp('^' + k.replace(/\./g, '\\.') + '=.*$', 'm');
      s = re.test(s) ? s.replace(re, `${k}=${v}`) : s.replace(/\n?$/, `\n${k}=${v}\n`);
    };
    poner('hw.screen', 'no-touch');
    fs.writeFileSync(f, s);
  }

  avdAlDia() {
    try { return fs.readFileSync(path.join(RUTAS.avdDir, 'config.ini'), 'utf8').includes(IMAGEN.rel + '\\'); }
    catch { return false; }
  }

  // Cambio de imagen de sistema: el Android anterior no sirve, se crea uno nuevo limpio.
  async recrearAvd() {
    await fsp.rm(RUTAS.avdDir, { recursive: true, force: true }).catch(() => {});
    guardarJson(RUTAS.apps, []);
    this.crearAvd();
  }

  // ---------- portapapeles del emulador (global en HKCU) ----------
  async portapapelesOff() {
    const q = await sh(REG, ['query', CLIP_KEY, '/v', 'clipboardSharing']);
    const m = q.out.match(/clipboardSharing\s+REG_\w+\s+(\S+)/i);
    this.clipPrevio = m ? m[1] : null;
    await sh(REG, ['add', CLIP_KEY, '/v', 'clipboardSharing', '/t', 'REG_SZ', '/d', 'false', '/f']);
  }
  async portapapelesRestaurar() {
    if (this.clipPrevio === null) return;
    await sh(REG, ['add', CLIP_KEY, '/v', 'clipboardSharing', '/t', 'REG_SZ', '/d', this.clipPrevio, '/f']);
    this.clipPrevio = null;
  }

  // ---------- adb ----------
  adb(args, timeout = 60000) {
    return sh(RUTAS.adb, this.serial ? ['-s', this.serial, ...args] : args, { timeout });
  }
  async buscarSerial() {
    for (const s of [`emulator-${CONSOLE_PORT}`, `127.0.0.1:${ADB_PORT}`]) {
      const r = await sh(RUTAS.adb, ['-s', s, 'get-state'], { timeout: 8000 });
      if (r.ok && /device/.test(r.out)) return s;
    }
    await sh(RUTAS.adb, ['connect', `127.0.0.1:${ADB_PORT}`], { timeout: 8000 });
    const r = await sh(RUTAS.adb, ['-s', `127.0.0.1:${ADB_PORT}`, 'get-state'], { timeout: 8000 });
    return r.ok && /device/.test(r.out) ? `127.0.0.1:${ADB_PORT}` : null;
  }

  // ---------- encender / apagar ----------
  async encender(reintento = false) {
    if (this.fase !== 'apagada') return;
    const e = this.estado();
    if (!e.sdk) throw new Error('No encuentro el emulador de Android en ' + SDK);
    if (!e.imagen) throw new Error('Falta preparar la imagen de Android TV.');
    if (!e.avd || !this.avdAlDia()) await this.recrearAvd();
    this.ajustarAvd();
    if (await puertoOcupado(CONSOLE_PORT) || await puertoOcupado(ADB_PORT)) {
      throw new Error(`El puerto ${CONSOLE_PORT} está ocupado (¿ya hay otro emulador abierto?).`);
    }

    this.setFase('encendiendo', 'Levantando el filtro de red…');
    let puertoProxy = 8799;
    if (await puertoOcupado(puertoProxy)) puertoProxy = 0;
    this.proxy = await startProxy({ port: puertoProxy, onLog: (t, m) => {
      if (t === 'bloq') { this.emit('bloqueo', m); this.diag('BLOQUEO', m); }
      // Solo conexiones que movieron datos o se cortaron raro (no el ruido de cada consulta corta)
      else if (t === 'fin' && (m.bajada > 512 * 1024 || m.seg >= 60 || !/^(cliente|servidor|completa)$/.test(m.motivo))) this.diag('CONEXION', m);
    } });
    this.diag('ENCENDER', { version: require('../package.json').version });

    await this.portapapelesOff();

    // Instantáneas de versiones anteriores (ya no se usan; ocupaban ~4 GB)
    await fsp.rm(path.join(RUTAS.avdDir, 'snapshots'), { recursive: true, force: true }).catch(() => {});

    // TODA conexión TCP del Android la intercepta el emulador y la manda a
    // nuestro proxy (las apps no pueden saltárselo). El proxy solo deja pasar
    // internet público: tu PC (10.0.2.2 = 127.0.0.1) y tu red quedan bloqueadas.
    // Sin Wi-Fi virtual ni IPv6: una sola tarjeta de red, la vigilada.
    const args = [
      '-avd', AVD, '-port', String(CONSOLE_PORT),
      '-http-proxy', `http://127.0.0.1:${this.proxy.port}`,
      '-dns-server', DNS.join(','),
      // Fuera todo lo que no hace falta para ver TV: menos puertas hacia la PC
      // (decodificador de video en la PC, módem, GPS, Wi-Fi/Bluetooth simulado).
      // UWB NO se apaga: Android lo sigue buscando 2 veces por segundo y se pone lento.
      '-feature', '-Wifi,-VirtioWifi,-HardwareDecoder,-ModemSimulator,-GnssGrpcV1,-NetsimWebUi,-NetsimCliUi',
      '-no-metrics',
      '-network-user-mode-options', 'ipv6=off',
      '-camera-back', 'none', '-camera-front', 'none',
      '-no-location-ui', '-no-boot-anim',
      // Si el emulador se cayó la vez anterior, al arrancar abre un diálogo
      // (oculto tras la ventana) pidiendo enviar el reporte a Google y la TV no
      // termina de encender. Nunca enviar reportes: ni privacidad ni bloqueo.
      '-crash-report-mode', 'never',
    ];
    // Siempre arranque en frío, sin instantáneas ("quick boot"). La instantánea
    // congela TODO el estado de la máquina: si el audio del emulador se trabó
    // (su controlador de Windows ignora los errores y no se recupera), la tarjeta
    // de sonido virtual quedaba guardada trabada y cada arranque volvía mudo.
    // También traía la hora vieja. En frío tarda ~20 s más, pero arranca limpia.
    args.push('-no-snapshot');
    // Fuga de descriptores del emulador de Google (ver src/vendorfix.js): sin
    // este arreglo el video se congela a los ~20 min. Va en una capa propia
    // (system.img.qcow2) que el emulador solo usa con -writable-system.
    this.setFase('encendiendo', 'Preparando la TV…');
    const arreglo = await prepararArreglo({
      systemImg: path.join(RUTAS.imagen, 'system.img'), avdDir: RUTAS.avdDir,
      qemuImg: path.join(path.dirname(fs.existsSync(RUTAS.emuladorPrivado) ? RUTAS.emuladorPrivado : RUTAS.emulador), 'qemu-img.exe'), estadoJson: RUTAS.arreglo,
      log: l => this.diag(l),
    });
    this.arregloMapper = arreglo.estado;
    if (arreglo.usar) args.push('-writable-system');
    if (this.wipeSiguiente) args.push('-wipe-data');
    const env = { ...process.env, ANDROID_SDK_ROOT: SDK, ANDROID_AVD_HOME: AVD_HOME, ANDROID_EMULATOR_HOME: EMU_HOME };
    fs.mkdirSync(EMU_HOME, { recursive: true });

    await this.posicionInicial().catch(() => {});
    this.setFase('encendiendo', 'Encendiendo la TV…');
    const logF = fs.openSync(RUTAS.log, 'w');
    const exe = fs.existsSync(RUTAS.emuladorPrivado) ? RUTAS.emuladorPrivado : RUTAS.emulador;
    // emulator.exe y qemu son programas de consola: sin windowsHide Windows les
    // abre una ventana negra de cmd que se queda abierta junto a la TV.
    this.proc = spawn(exe, args, { env, windowsHide: true, stdio: ['ignore', logF, logF] });
    this.proc.on('exit', () => { fs.closeSync(logF); this.alSalir(); });
    this.colocarEnMonitor(40);

    let negra = false;
    try {
      await this.esperarArranque();
      this.wipeSiguiente = false;
      await this.blindarAndroid();
      negra = !reintento && await this.pantallaNegra();
      if (!negra) {
        this.consola = new Consola(CONSOLE_PORT, EMU_HOME);
        this.teclas = new Teclas(RUTAS.adb, this.serial);
        this.teclas.abrir();
        this.audio.iniciar();
        this.vigilarAndroid();
        this.setFase('lista');
        return;
      }
    } catch (err) {
      await this.apagar();
      throw err;
    }
    // Pantalla negra = snapshot de arranque rápido dañado: se borra y se arranca en frío.
    this.setFase('encendiendo', 'Reparando la imagen, arrancando en frío…');
    await this.apagar();
    await fsp.rm(path.join(RUTAS.avdDir, 'snapshots'), { recursive: true, force: true }).catch(() => {});
    return this.encender(true);
  }

  // ---------- encendido de un clic: abre la app elegida y agranda la ventana ----------
  alEncender() {
    const c = leerJson(RUTAS.config, {}).alEncender || {};
    return { app: PKG_OK.test(c.app || '') ? c.app : '', completa: c.completa === true };
  }
  elegirAlEncender({ app, completa } = {}) {
    if (app) validarPkg(app);
    if (app && !leerJson(RUTAS.apps, []).some(a => a.pkg === app)) throw new Error('Esa app ya no está instalada.');
    guardarJson(RUTAS.config, { ...leerJson(RUTAS.config, {}), alEncender: { app: app || '', completa: completa === true } });
    return this.alEncender();
  }
  // Encender como lo pide el usuario (PC o teléfono). La TV ya queda usable
  // aunque falle abrir la app: eso solo se avisa.
  async encenderCompleto() {
    if (this.fase !== 'apagada') return {};
    this.errorEncender = '';
    try { await this.encender(); } catch (err) { this.errorEncender = err.message; throw err; }
    const { app, completa } = this.alEncender();
    let aviso = '';
    if (completa && this.fase === 'lista' && await this.pantallaCompleta('completa') !== 'completa') aviso = 'No pude poner la pantalla completa.';
    if (app && this.fase === 'lista') await this.abrirApp(app).catch(() => { aviso = 'La TV encendió, pero no pude abrir la app elegida.'; });
    return { aviso };
  }

  // ---------- temporizador para dormir ----------
  dormir(min) {
    clearInterval(this.relojDormir);
    this.dormirA = 0;
    if (min > 0 && this.fase === 'lista') {
      this.dormirA = Date.now() + Math.min(min, 600) * 60000;
      // Se mira la hora real: si la PC se suspende, no se alarga el plazo
      this.relojDormir = setInterval(() => {
        if (this.fase !== 'lista' || Date.now() < this.dormirA) return;
        this.diag('DORMIR', 'apagado por el temporizador');
        this.dormir(0);
        this.apagar().catch(() => {});
      }, 5000);
    }
    this.emit('dormir', this.dormirA);
    return this.dormirA;
  }

  async pantallaNegra() {
    for (let i = 0; i < 4; i++) {
      await esperar(2500);
      const r = await this.adb(['shell', 'screencap -p /data/local/tmp/cajatv.png && stat -c %s /data/local/tmp/cajatv.png; rm -f /data/local/tmp/cajatv.png'], 20000);
      const bytes = parseInt(r.out.trim(), 10);
      if (!bytes || bytes > 60000) return false; // con contenido (o no se pudo medir: no tocar)
    }
    return true;
  }

  async esperarArranque() {
    await sh(RUTAS.adb, ['start-server'], { timeout: 20000 });
    const fin = Date.now() + 6 * 60 * 1000;
    while (Date.now() < fin) {
      if (!this.proc) throw new Error('El emulador se cerró al arrancar. Revisa ' + RUTAS.log);
      if (!this.serial) this.serial = await this.buscarSerial();
      if (this.serial) {
        const r = await this.adb(['shell', 'getprop', 'sys.boot_completed'], 8000);
        if (r.out.trim() === '1') return;
      }
      await esperar(2000);
    }
    throw new Error('La TV tardó demasiado en arrancar.');
  }

  // Ajustes que se aplican en cada arranque (por si se restableció el Android).
  async blindarAndroid() {
    // El filtro es transparente: no debe haber proxy configurado dentro de Android.
    const r = await this.adb(['shell', 'settings', 'get', 'global', 'http_proxy']);
    if (!/^(null|:0)?$/.test(r.out.trim())) {
      await this.adb(['shell', 'settings', 'put', 'global', 'http_proxy', ':0']);
    }
    // Sin búsquedas de redes cercanas ni Bluetooth
    await this.adb(['shell', 'settings', 'put', 'global', 'ble_scan_always_enabled', '0']);
    await this.adb(['shell', 'settings', 'put', 'global', 'wifi_scan_always_enabled', '0']);
    await this.adb(['shell', 'svc', 'bluetooth', 'disable']);
    await this.ponerHora(true);
  }

  // Pone la hora de la PC en el Android. Si el salto es grande (arranque rápido),
  // reinicia las apps que quedaron abiertas: con la hora cambiada en caliente
  // algunas (Flujo) se quedan cargando sin fin.
  async ponerHora(alEncender = false) {
    const r = await this.adb(['shell', 'date', '+%s'], 15000);
    const guest = parseInt(r.out.trim(), 10);
    if (!guest) return;
    const dif = Math.round(Date.now() / 1000) - guest;
    if (Math.abs(dif) < 20) return;
    await this.adb(['shell', 'cmd', 'alarm', 'set-time', String(Date.now())], 15000);
    this.diag('HORA', { corregida_seg: dif, alEncender });
    if (alEncender && Math.abs(dif) > 120) {
      const p = await this.adb(['shell', 'pm', 'list', 'packages', '-3']);
      for (const pkg of p.out.split(/\r?\n/).map(x => x.replace('package:', '').trim()).filter(x => PKG_OK.test(x))) {
        await this.adb(['shell', 'am', 'force-stop', pkg], 15000);
      }
    }
  }

  async apagar() {
    if (!this.proc) { this.alSalir(); return; }
    this.setFase('apagando');
    try {
      const c = this.consola || new Consola(CONSOLE_PORT, EMU_HOME);
      await c.apagar();
    } catch {}
    const fin = Date.now() + 25000;
    while (this.proc && Date.now() < fin) await esperar(500);
    // Si no se apagó solo, se cierra el emulador con todos sus procesos hijos
    if (this.proc) {
      await sh(path.join(SYS32, 'taskkill.exe'), ['/PID', String(this.proc.pid), '/T', '/F'], { timeout: 15000 });
      try { this.proc.kill(); } catch {}
    }
    this.alSalir();
  }

  alSalir() {
    this.proc = null;
    if (this.consola) { this.consola.cerrarSock(); this.consola = null; }
    if (this.teclas) { this.teclas.cerrar(); this.teclas = null; }
    if (this.lector) { this.lector.cerrar(); this.lector = null; }
    this.pantallaTV = null;
    this.audio.detener();
    if (this.dormirA) this.dormir(0);
    if (this.vigia) { clearInterval(this.vigia.t); try { this.vigia.logcat.kill(); } catch {} this.vigia = null; }
    if (this.proxy) { try { this.proxy.server.close(); } catch {} this.proxy = null; }
    this.serial = null;
    fs.rm(path.join(BASE, 'ventana.json'), { force: true }, () => {});
    this.portapapelesRestaurar().catch(() => {});
    if (this.fase !== 'apagada') this.setFase('apagada');
  }

  // ---------- salida de audio fija ----------
  listarSalidas() { return listarSalidas(); }

  async aplicarSalida() {
    if (this.salidaAudio === undefined) return 'sin-eleccion';
    const r = await fijarSalida(EMU_PRIVADO, this.salidaAudio);
    this.diag('SALIDA_AUDIO', { salida: this.salidaAudio || 'predeterminada', resultado: r });
    return r;
  }

  // Devuelve 'ok' (aplicada: rige desde el próximo encendido si la TV ya
  // estaba sonando), 'sin-sesion'/'apagada' (se aplica al encender) u otro error.
  async elegirSalida(dev) {
    this.salidaAudio = dev || '';
    this.audio.fija = !!dev;
    if (this.fase !== 'lista') return 'apagada';
    return this.aplicarSalida();
  }

  // El emulador lleva rato entregando silencio absoluto a Windows. Puede ser el
  // fallo del emulador (se trabó su audio) o simplemente que la app está
  // callada: Flujo deja su pista de audio abierta mandando ceros en el inicio
  // (vista previa sin sonido), en la ficha de una película y en pausa. Para no
  // confundirlos solo se avisa si, a la vez: hay un reproductor a pantalla
  // completa, la imagen se mueve y Android está escribiendo audio. Nunca se
  // reinicia solo: el usuario decide con el botón "Recuperar sonido".
  async revisarMudo(seg) {
    if (this.fase !== 'lista' || !this.serial || this.audio.mudo) return;
    const r = await this.adb(['shell',
      'dumpsys window | grep -m1 mCurrentFocus; ' +
      'dumpsys media.audio_flinger | grep -m2 -E "Standby:|Frames written"; ' +
      'a=$(screencap | md5sum); sleep 2; b=$(screencap | md5sum); echo "pantalla ${a%% *} ${b%% *}"; ' +
      'dumpsys media.audio_flinger | grep -m1 "Frames written"'], 20000);
    const foco = (r.out.match(/mCurrentFocus=\S+ \S+ (\S+)\}/) || [])[1] || '';
    const frames = [...r.out.matchAll(/Frames written:\s*(\d+)/g)].map(m => Number(m[1]));
    const activo = /Standby:\s*no/.test(r.out);
    const pant = (r.out.match(/pantalla (\w+) (\w+)/) || []);
    const seMueve = pant.length === 3 && pant[1] !== pant[2];
    const escribe = activo && frames.length === 2 && frames[1] > frames[0];
    const reproductor = /play|player|video/i.test(foco);
    const datos = { silencio_seg: this.audio.silencio, foco, escribe, seMueve };
    if (escribe && seMueve && reproductor && this.audio.silencio >= seg) {
      this.diag('AUDIO_MUDO', datos);
      this.audio.marcarMudo(true);
    } else if (seg <= 40) {
      this.diag('SILENCIO_NORMAL', datos); // la app está callada: no es una falla
    }
  }

  // Diagnóstico: advertencias de Android a android.log y cada minuto el uso de
  // CPU dentro del Android (sobre todo el decodificador de video).
  vigilarAndroid() {
    const f = path.join(BASE, 'android.log');
    try { if (fs.statSync(f).size > 5 * 1024 * 1024) fs.renameSync(f, f + '.1'); } catch {}
    const out = fs.createWriteStream(f, { flags: 'a' });
    out.on('error', () => {});
    out.write(`\n===== ${new Date().toLocaleString('sv-SE')} encendida =====\n`);
    const logcat = spawn(RUTAS.adb, ['-s', this.serial, 'logcat', '-v', 'time', '-T', '1', '*:W'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let escritos = 0;
    logcat.stdout.on('data', c => { escritos += c.length; if (escritos < 20 * 1024 * 1024) out.write(c); });
    logcat.on('exit', () => out.end());
    const t = setInterval(async () => {
      if (this.fase !== 'lista') return;
      const r = await this.adb(['shell', 'top -b -d 2 -n 2 -m 5 | tail -n 7; dumpsys window | grep -m1 mCurrentFocus'], 20000);
      const lineas = r.out.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      const foco = (lineas.find(x => x.startsWith('mCurrentFocus')) || '').replace(/.*\s(\S+\/\S+)\}.*/, '$1');
      const total = (lineas.find(x => /%cpu/.test(x)) || '').replace(/\s+/g, ' ');
      const top = lineas.filter(x => /^\d+ /.test(x)).slice(0, 4).map(x => { const c = x.split(/\s+/); return `${c[8]}% ${c.slice(11).join(' ').slice(0, 40)}`; }).join(' | ');
      // Descriptores abiertos de la app en pantalla (tamaño de su tabla). Con la
      // fuga del emulador subía hasta 32768 y el video se congelaba.
      let fds = '';
      const pkg = foco.split('/')[0];
      if (PKG_OK.test(pkg)) {
        const q = await this.adb(['shell', `p=$(pidof ${pkg}); [ -n "$p" ] && grep FDSize /proc/$p/status`], 10000);
        fds = (q.out.match(/FDSize:\s*(\d+)/) || [])[1] || '';
      }
      this.diag('ANDROID', `foco=${foco} | fds=${fds} | ${total} | ${top}`);
      // Cambiar la hora con un video en curso deja a Flujo en 0 KB/s: solo se
      // corrige cuando no hay un reproductor en pantalla.
      if (++this.vigia.vueltas % 10 === 0 && !/play|video|vod|live/i.test(foco)) await this.ponerHora(false);
    }, 60000);
    this.vigia = { t, logcat, vueltas: 0 };
    // ¿Android cargó el mapper corregido? (ver src/vendorfix.js)
    this.adb(['shell', `od -An -tx1 -j ${COMPROBAR.off} -N 5 ${COMPROBAR.archivo}`], 10000).then(r => {
      const hex = r.out.replace(/\s+/g, '');
      this.diag('ARREGLO_MAPPER', { capa: this.arregloMapper, activo: hex === COMPROBAR.hex });
    }).catch(() => {});
  }

  // Apagar y volver a encender (recupera el sonido si cambió la salida de audio)
  // Reinicio para recuperar el sonido (en frío, como todo arranque). Vuelve a
  // abrir la app que estaba en pantalla para no dejar al usuario en el inicio.
  async reiniciar() {
    if (this.fase !== 'lista') return false;
    this.diag('REINICIO', { motivo: this.audio.mudo ? 'emulador mudo' : this.audio.salidaCambio ? 'cambio de salida' : 'manual' });
    let app = null;
    try {
      const r = await this.adb(['shell', 'dumpsys window | grep -m1 mCurrentFocus'], 10000);
      const m = r.out.match(/\s([\w.]+)\/[\w.$]+\}/);
      if (m && PKG_OK.test(m[1]) && !/^com\.(google\.)?android\.(tv|launcher|systemui|settings)/.test(m[1])) app = m[1];
    } catch {}
    const faltan = this.dormirA ? (this.dormirA - Date.now()) / 60000 : 0;
    await this.apagar();
    await this.encender();
    if (faltan) this.dormir(Math.max(faltan - 2, 0.1)); // el reinicio no cancela el temporizador
    if (app && this.fase === 'lista') {
      await this.adb(['shell', 'monkey', '-p', app, '-c', 'android.intent.category.LEANBACK_LAUNCHER', '1'], 20000).catch(() => {});
    }
    return true;
  }

  // ---------- pantalla completa (ventana de la TV sin bordes, a todo el monitor) ----------
  async pantallaCompleta(modo = 'alternar') {
    if (this.fase !== 'lista') return 'apagada';
    const estado = await this.ventana(modo);
    this.emit('pantalla', estado);
    return estado;
  }
  async ventana(modo, extra = []) {
    const script = path.join(__dirname, 'ventana.ps1').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    const r = await sh(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-Modo', modo, '-Estado', path.join(BASE, 'ventana.json'), ...extra], { timeout: 90000 });
    return r.out.trim().split(/\r?\n/).pop();
  }

  // ---------- monitor donde se coloca la TV (se recuerda en config.json) ----------
  async monitores() {
    let lista = [];
    try { lista = JSON.parse(await this.ventana('monitores')).lista; } catch {}
    return { lista, fijo: leerJson(RUTAS.config, {}).monitorTV || '' };
  }
  async elegirMonitor(id) {
    const { lista } = await this.monitores();
    if (!lista.some(m => m.id === id)) return false;
    guardarJson(RUTAS.config, { ...leerJson(RUTAS.config, {}), monitorTV: id });
    return (await this.ventana('mover', ['-Monitor', id])) !== 'sin-monitor';
  }
  // La ventana nace ya en su monitor: el emulador lee su posición de este archivo
  async posicionInicial() {
    const id = leerJson(RUTAS.config, {}).monitorTV;
    if (!id) return;
    const m = (await this.monitores()).lista.find(x => x.id === id); // si no está conectado, a la principal
    const f = path.join(RUTAS.avdDir, 'emulator-user.ini');
    let s = ''; try { s = fs.readFileSync(f, 'utf8'); } catch {}
    for (const [k, v] of [['window.x', m ? m.x + 120 : 100], ['window.y', m ? m.y + 120 : 100]]) {
      const re = new RegExp('^' + k.replace('.', '\\.') + '\\s*=.*$', 'm');
      s = re.test(s) ? s.replace(re, `${k} = ${v}`) : `${k} = ${v}\n` + s;
    }
    fs.writeFileSync(f, s);
  }
  colocarEnMonitor(esperar = 0) {
    const id = leerJson(RUTAS.config, {}).monitorTV;
    if (!/^\\\\\.\\DISPLAY\d+$/.test(id || '')) return;
    this.ventana('mover', ['-Monitor', id, '-Esperar', String(esperar)]).then(r => this.diag('MONITOR', { id, resultado: r })).catch(() => {});
  }

  // ---------- control remoto ----------
  // codigo = número de tecla de Android (ver teclas.js)
  async tecla(codigo) {
    if (this.fase !== 'lista' || !this.teclas) return false;
    const ok = this.teclas.tecla(codigo);
    // Inicio también relanza el lanzador: recupera el foco si una app se cerró de golpe
    if (codigo === 3) this.adb(['shell', 'am', 'start', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.HOME'], 10000).catch(() => {});
    return ok;
  }
  async texto(s) {
    if (this.fase !== 'lista' || !this.teclas) return false;
    return this.teclas.texto(s);
  }
  // Explorar: lo que hay en la pantalla de la TV, para verlo y tocarlo en el teléfono
  // (solo textos y posiciones; las fotos se piden aparte porque cuestan más)
  explorar(conFoto = false) {
    if (this.fase !== 'lista' || !this.serial) return Promise.resolve(null);
    if (!this.explorando) {
      if (!this.lector) this.lector = new Lector(RUTAS.adb, this.serial);
      this.explorando = this.lector.leer(conFoto)
        .then(r => { this.pantallaTV = r; this.confirmarVideo(r); return r; })
        .finally(() => { this.explorando = null; });
    }
    return this.explorando;
  }
  async verPantalla(liviana) {
    if (this.explorando) await this.explorando.catch(() => {});
    const r = await this.explorar();
    // Sin carátulas (por ejemplo, un video) no se toma ninguna captura
    if (liviana || !r || !r.bloques.some(b => b.ri)) return r;
    const f = terminar(await this.explorar(true));
    // La última ficha vista: si se le da a ver, pasa a "Seguir viendo"
    if (f && f.bloques.some(b => PLAY.test(b.s))) {
      const de = t => f.bloques.find(b => b.tipo === t) || {};
      this.ficha = { titulo: de('titulo').s, img: de('imagen').img, paquete: f.paquete };
    }
    return f;
  }

  // Después de una acción: lee hasta que la pantalla cambie y se quede quieta
  async quieta(antes, max) {
    const fin = Date.now() + max;
    let previa = null, r = null;
    while (Date.now() < fin) {
      await esperar(180);
      r = await this.explorar();
      if (!r) return null;
      const cambio = !antes || r.firma !== antes.firma || r.sitio !== antes.sitio;
      if (cambio && r.bloques.length && !cargando(r) && previa && previa.sitio === r.sitio) break;
      previa = r;
    }
    return r;
  }
  async pantallaTras(antes, max) { return await this.quieta(antes, max) && this.verPantalla(); }
  async esperarQue(cond, max) {
    const fin = Date.now() + max;
    let r = null;
    do { r = await this.explorar(); if (!r || cond(r)) return r; await esperar(250); } while (Date.now() < fin);
    return r;
  }
  // Toca y devuelve la pantalla resultante. En las apps de TV el primer toque
  // puede solo seleccionar (Android no pulsa si el toque dio el foco): si pasó
  // eso, se termina de pulsar con OK.
  async abrir(x, y) {
    if (this.explorando) await this.explorando.catch(() => {});
    const antes = await this.explorar();
    const en = r => r && r.bloques.find(b => b.x === x && b.y === y);
    const b = en(antes);
    this.anotar(antes, b);
    if (!await this.tocar(x, y)) return null;
    const fin = Date.now() + 900;
    while (b && !b.foco && Date.now() < fin) {
      await esperar(200);
      const r = await this.explorar();
      if (!r || r.firma !== antes.firma) break; // ya abrió algo
      const ahora = en(r);
      if (ahora && ahora.foco) {
        await esperar(250); // ¿abrió además de seleccionar?
        const q = await this.explorar();
        if (q && q.firma === antes.firma) await this.tecla(23);
        break;
      }
    }
    return this.pantallaTras({ firma: antes ? antes.firma : '', sitio: antes ? antes.sitio : '' }, 4500);
  }
  // Se dio ▶ o a un episodio en una ficha: pasa a "Seguir viendo" cuando el video
  // aparece de verdad, que puede ser un momento después de responder al teléfono
  anotar(antes, b) {
    const fi = this.ficha;
    if (antes && pregunta(antes)) return; // «Resume»: es el mismo episodio que ya se pidió
    this.porAnotar = null;
    if (!antes || !b || !fi || !fi.titulo || !antes.bloques.some(x => PLAY.test(x.s))) return;
    if ((antes.bloques.find(x => x.tipo === 'titulo') || {}).s !== fi.titulo) return;
    if (!PLAY.test(b.s) && !/^\d+$/.test(b.s)) return;
    const actual = antes.bloques.find(x => x.actual) || {};
    this.porAnotar = { ...fi, episodio: PLAY.test(b.s) ? actual.s : b.s, vence: Date.now() + 30000 };
  }
  confirmarVideo(r) {
    const { vence, ...item } = this.porAnotar || {};
    if (!vence || !r || !esVideo(r)) return;
    this.porAnotar = null;
    if (Date.now() > vence) return;
    try { this.viendo.guardar(item); } catch (e) { this.diag('VIENDO', e.message); }
  }
  async retomar(id) {
    const item = this.viendo.leer().find(x => x.id === id);
    if (!item || this.fase !== 'lista' || this.retomando) return { error: 'Ahora no puedo abrirlo.' };
    this.retomando = true;
    try { return await retomar(this, item); }
    catch (e) { return { error: e.message }; }
    finally { this.retomando = false; }
  }
  // La carátula puede haber quedado más arriba o más abajo en la lista de la TV
  async buscarTarjeta(titulo, sentidos = ['up', 'down'], pasos = 25) {
    let r = await this.explorar();
    for (const s of sentidos) {
      for (let i = 0; i < pasos; i++) {
        const b = tarjeta(r, titulo);
        if (b) return b;
        const antes = r;
        if (!r || !this.mover(s === 'down')) return null;
        r = await this.quieta(antes, 1300);
        if (!r || r.sitio === antes.sitio) break; // tope de la lista
      }
    }
    return tarjeta(r, titulo) || null;
  }
  async abrirTarjeta(titulo) {
    const b = await this.buscarTarjeta(titulo);
    return b ? this.abrir(b.x, b.y) : null;
  }
  async alInicio() {
    for (let i = 0; i < 15; i++) {
      const antes = await this.explorar();
      if (!antes || !this.mover(false, true)) return null;
      const r = await this.quieta(antes, 1300);
      if (!r || r.sitio === antes.sitio) break;
    }
    return this.verPantalla();
  }
  async atras() {
    this.porAnotar = null;
    const antes = await this.explorar();
    return await this.tecla(4) ? this.pantallaTras(antes, 3000) : null;
  }
  async tocar(x, y) {
    if (this.fase !== 'lista' || !this.teclas) return false;
    const { W, H } = this.pantallaTV || { W: 1920, H: 1080 };
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= W || y >= H) return false;
    return this.teclas.toque(x, y);
  }
  // Escribe en un campo de la TV: lo toca, borra lo que tenía, escribe y da Intro
  async escribirEn(x, y, s) {
    if (!await this.tocar(x, y)) return null;
    await esperar(700);
    // Recién encendida, la TV tarda en atender el teclado y se pierden letras:
    // se busca solo cuando el campo tiene el texto completo
    const letras = t => normal(t).replace(/[^A-Z0-9]/g, '');
    const escrito = r => r.bloques.some(b => b.tipo === 'campo' && letras(b.s) === letras(s));
    let antes = null;
    for (let i = 0; i < 2; i++) {
      this.teclas.borrar();
      await esperar(500);
      if (!await this.texto(s)) return null;
      antes = await this.esperarQue(escrito, 5000);
      if (!antes) return null;
      if (escrito(antes)) break;
    }
    if (!await this.tecla(66)) return null;
    return this.pantallaTras(antes, 5000);
  }
  async desplazar(abajo) {
    const antes = await this.explorar();
    if (!antes || !this.mover(abajo)) return null;
    const q = await this.quieta(antes, 2500);
    const r = q && await this.verPantalla();
    if (r) r.tope = q.sitio === antes.sitio; // no se movió: no hay más
    return r;
  }
  mover(abajo, rapido = false) {
    if (this.fase !== 'lista' || !this.teclas) return false;
    const { W, H, lista } = this.pantallaTV || { W: 1920, H: 1080 };
    const [x1, y1, x2, y2] = lista || [0, 0, W, H];
    // Media lista por vez (ninguna fila se salta) y por la orilla: en el centro
    // puede haber un carrusel que se queda con el gesto.
    const alto = y2 - y1, a = y1 + alto * 0.76, b = y1 + alto * 0.24;
    return this.teclas.deslizar(x1 + (x2 - x1) * 0.03, abajo ? a : b, abajo ? b : a, rapido ? 120 : 450);
  }

  // ---------- APKs ----------
  // El APK NO se abre ni se analiza en la PC (un APK trampa podría atacar al
  // programa que lo lee). En la PC solo se calcula su huella SHA-256; el resto
  // de datos se le pregunta al Android después de instalarlo, dentro de la caja.
  async infoApk(archivo) {
    const st = await fsp.stat(archivo);
    if (!st.isFile() || !/\.apk$/i.test(archivo)) throw new Error('Ese archivo no es un .apk');
    const h = crypto.createHash('sha256');
    await new Promise((res, rej) => fs.createReadStream(archivo).on('data', c => h.update(c)).on('end', res).on('error', rej));
    return { pkg: null, nombre: path.basename(archivo).replace(/\.apk$/i, ''), version: '', tv: null, sha256: h.digest('hex'), bytes: st.size };
  }

  // paquete -> ruta del APK instalado (la ruta cambia en cada instalación)
  async paquetesInstalados() {
    const r = await this.adb(['shell', 'pm', 'list', 'packages', '-3', '-f']);
    const m = new Map();
    for (const l of r.out.split(/\r?\n/)) {
      const x = l.trim().match(/^package:(.+)=([A-Za-z0-9_.]+)$/);
      if (x) m.set(x[2], x[1]);
    }
    return m;
  }

  async instalarApk(archivo) {
    if (this.fase !== 'lista') throw new Error('Enciende la TV primero.');
    const info = await this.infoApk(archivo);
    const antes = await this.paquetesInstalados();
    const r = await this.adb(['install', '-r', archivo], 300000);
    if (!/Success/.test(r.out)) throw new Error('No se pudo instalar: ' + (r.out + r.err).trim().split('\n').pop());
    const despues = await this.paquetesInstalados();
    const nuevos = [...despues].filter(([p, ruta]) => antes.get(p) !== ruta).map(([p]) => p);
    info.pkg = nuevos.find(p => PKG_OK.test(p)) || null;
    if (info.pkg) {
      const d = await this.adb(['shell', 'dumpsys', 'package', info.pkg]);
      const v = d.out.match(/versionName=(\S{1,40})/);
      if (v) info.version = v[1];
      const q = await this.adb(['shell', 'cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LEANBACK_LAUNCHER', info.pkg]);
      info.tv = q.out.includes(info.pkg + '/');
    }
    const apps = leerJson(RUTAS.apps, []).filter(x => x.pkg !== info.pkg);
    apps.push({ ...info, instalada: new Date().toISOString() });
    guardarJson(RUTAS.apps, apps);
    return info;
  }

  async abrirApp(pkg) {
    if (this.fase !== 'lista') throw new Error('Enciende la TV primero.');
    validarPkg(pkg);
    let r = await this.adb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LEANBACK_LAUNCHER', '1']);
    if (!/Events injected: 1/.test(r.out)) {
      r = await this.adb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
    }
    if (!/Events injected: 1/.test(r.out)) throw new Error('No pude abrir la app.');
  }

  async quitarApp(pkg) {
    validarPkg(pkg);
    if (this.fase === 'lista') await this.adb(['uninstall', pkg]);
    guardarJson(RUTAS.apps, leerJson(RUTAS.apps, []).filter(x => x.pkg !== pkg));
  }

  // Borra todo el Android (vuelve de fábrica) en el próximo encendido.
  async restablecer() {
    await this.apagar();
    for (const f of ['snapshots', 'userdata-qemu.img', 'userdata-qemu.img.qcow2', 'cache.img', 'cache.img.qcow2']) {
      await fsp.rm(path.join(RUTAS.avdDir, f), { recursive: true, force: true }).catch(() => {});
    }
    guardarJson(RUTAS.apps, []);
    this.wipeSiguiente = true;
  }

  // ---------- blindaje UDP (firewall de Windows, lo activa el usuario) ----------
  // El filtro cubre TODO el TCP. El UDP (que no pasa por el filtro) se corta con
  // reglas del firewall aplicadas solo a la copia privada del emulador.
  copiarEmulador() {
    const origen = path.join(SDK, 'emulator');
    const copiar = (de, a) => {
      fs.mkdirSync(a, { recursive: true });
      for (const e of fs.readdirSync(de, { withFileTypes: true })) {
        const s = path.join(de, e.name), d = path.join(a, e.name);
        if (e.isDirectory()) copiar(s, d);
        else {
          // Si el SDK se actualizó, la copia se renueva (para recibir sus arreglos de seguridad)
          let igual = false;
          try { const a = fs.statSync(s), b = fs.statSync(d); igual = a.ino === b.ino || (a.size === b.size && a.mtimeMs === b.mtimeMs); } catch {}
          if (igual) continue;
          try { fs.rmSync(d, { force: true }); } catch {}
          try { fs.linkSync(s, d); } catch { fs.copyFileSync(s, d); }
        }
      }
    };
    copiar(origen, EMU_PRIVADO);
  }

  qemusPrivados() {
    const dir = path.join(EMU_PRIVADO, 'qemu', 'windows-x86_64');
    try { return fs.readdirSync(dir).filter(f => /^qemu-system-.*\.exe$/i.test(f)).map(f => path.join(dir, f)); }
    catch { return []; }
  }

  async estadoBlindaje() {
    const r = await sh(POWERSHELL, ['-NoProfile', '-Command',
      `(Get-NetFirewallRule -Group '${FW_NOMBRE}' -ErrorAction SilentlyContinue | Measure-Object).Count`], { timeout: 30000 });
    const n = parseInt(r.out.trim(), 10) || 0;
    return { activo: n > 0 && fs.existsSync(RUTAS.emuladorPrivado), reglas: n };
  }

  async activarBlindaje() {
    if (this.fase !== 'apagada') throw new Error('Apaga la TV antes de activar el blindaje.');
    this.copiarEmulador();
    const exes = this.qemusPrivados();
    if (!exes.length) throw new Error('No encontré los ejecutables del emulador.');
    const lista = s => s.split(',').map(x => `'${x}'`).join(',');
    const noDns = lista('0.0.0.0-1.1.1.0,1.1.1.2-8.8.8.7,8.8.8.9-255.255.255.255');
    const noLoop = lista('0.0.0.0-126.255.255.255,128.0.0.0-255.255.255.255');
    const exesPs = exes.map(e => `'${e.replace(/'/g, "''")}'`).join(',');
    const g = `-Group '${FW_NOMBRE}' -Program $e -Profile Any -Enabled True`;
    const lineas = [
      `$ErrorActionPreference='Stop'`,
      `Remove-NetFirewallRule -Group '${FW_NOMBRE}' -ErrorAction SilentlyContinue`,
      `foreach ($e in @(${exesPs})) {`,
      // UDP: nada sale, salvo consultas DNS a 1.1.1.1 / 8.8.8.8
      `New-NetFirewallRule -DisplayName '${FW_NOMBRE} (UDP)' ${g} -Direction Outbound -Protocol UDP -RemotePort '1-52','54-65535' -Action Block | Out-Null`,
      `New-NetFirewallRule -DisplayName '${FW_NOMBRE} (DNS)' ${g} -Direction Outbound -Protocol UDP -RemotePort 53 -RemoteAddress ${noDns} -Action Block | Out-Null`,
      // TCP: el emulador solo habla con el filtro local; nada directo hacia afuera
      `New-NetFirewallRule -DisplayName '${FW_NOMBRE} (TCP)' ${g} -Direction Outbound -Protocol TCP -RemoteAddress ${noLoop} -Action Block | Out-Null`,
      // Nadie de la red puede entrar al emulador
      `New-NetFirewallRule -DisplayName '${FW_NOMBRE} (entrada)' ${g} -Direction Inbound -RemoteAddress ${noLoop} -Action Block | Out-Null`,
      `}`,
    ];
    return this.ejecutarComoAdmin(lineas);
  }

  async quitarBlindaje() {
    if (this.fase !== 'apagada') throw new Error('Apaga la TV primero.');
    await this.ejecutarComoAdmin([`Remove-NetFirewallRule -Group '${FW_NOMBRE}' -ErrorAction SilentlyContinue`]);
    await fsp.rm(EMU_PRIVADO, { recursive: true, force: true }).catch(() => {});
  }

  // Abre UNA ventana de permiso de Windows (UAC). Si dices que no, no pasa nada.
  // Las órdenes viajan codificadas en la propia línea de comandos: no hay ningún
  // archivo en disco que otro programa pueda cambiar mientras aparece el permiso.
  async ejecutarComoAdmin(lineas) {
    const cod = Buffer.from([...lineas, 'exit 0'].join('\n'), 'utf16le').toString('base64');
    if (cod.length > 30000) throw new Error('Demasiadas reglas para una sola orden.');
    const ps = POWERSHELL.replace(/'/g, "''");
    const r = await sh(POWERSHELL, ['-NoProfile', '-Command',
      `try { $p = Start-Process -FilePath '${ps}' -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${cod}' -ErrorAction Stop; 'fin ' + $p.ExitCode } catch { 'cancelado' }`], { timeout: 180000 });
    if (/cancelado/.test(r.out)) throw new Error('Cancelaste el permiso de Windows; no se cambió nada.');
    if (!/fin 0/.test(r.out)) throw new Error('Windows no aplicó las reglas.');
    return true;
  }

  // ---------- prueba de aislamiento ----------
  // Desde DENTRO del Android intenta llegar a tu PC y a tu red por TCP y UDP.
  // En la PC hay receptores escuchando: cualquier cosa que llegue = fuga.
  async probarAislamiento() {
    if (this.fase !== 'lista') throw new Error('Enciende la TV primero.');
    const llegaron = [];
    const udp = dgram.createSocket('udp4');
    // Solo cuenta lo que llega desde esta misma PC (el emulador): otro equipo de
    // la red no puede falsear ni estropear la prueba.
    const propias = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1',
      ...Object.values(os.networkInterfaces()).flat().filter(Boolean).flatMap(i => [i.address, '::ffff:' + i.address])]);
    const tcp = net.createServer(c => { if (propias.has(c.remoteAddress)) llegaron.push({ p: 'TCP', de: c.remoteAddress }); c.destroy(); });
    udp.on('message', (m, ri) => { if (propias.has(ri.address)) llegaron.push({ p: 'UDP', a: m.toString().trim() }); });
    await new Promise(r => udp.bind(0, '0.0.0.0', r));
    await new Promise(r => tcp.listen(0, '0.0.0.0', r));
    const pu = udp.address().port, pt = tcp.address().port;

    const lan = Object.values(os.networkInterfaces()).flat()
      .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    const casa = lan.find(ip => ip.startsWith('192.168.')) || lan[0] || '192.168.1.2';
    const router = casa.replace(/\.\d+$/, '.1');
    const bcast = casa.replace(/\.\d+$/, '.255');
    // "pc" = esta misma PC (10.0.2.2 es su 127.0.0.1, y sus propias IPs);
    // "red" = otros equipos de tu casa (router y difusión a toda la red).
    const pc = ['10.0.2.2', ...lan];
    const red = [router, bcast, '255.255.255.255'];

    const bloq0 = this.proxy ? this.proxy.stats.blocked : 0;
    const cmds = [];
    for (const d of [...pc, ...red]) {
      cmds.push(`echo "${d}" | timeout 2 nc -u -w1 ${d} ${pu} >/dev/null 2>&1`);
      cmds.push(`echo x | timeout 4 nc -w3 ${d} ${pt} 2>/dev/null | head -c1 | grep -q . && echo "TCP_ABIERTO ${d}"`);
    }
    // DNS del router (no debería responder: el Android usa DNS públicos)
    const q = `printf '\\x12\\x34\\x01\\x00\\x00\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x07example\\x03com\\x00\\x00\\x01\\x00\\x01'`;
    cmds.push(`${q} | timeout 4 nc -u -w3 ${router} 53 2>/dev/null | head -c1 | grep -q . && echo "DNS_ROUTER"`);
    // Internet normal por el filtro
    cmds.push(`printf 'HEAD / HTTP/1.0\\r\\nHost: example.com\\r\\n\\r\\n' | timeout 10 nc example.com 80 | head -1 | grep -q " 200" && echo "INTERNET_OK"`);
    const r = await this.adb(['shell', cmds.join('; ') + '; echo FIN'], 240000);
    await esperar(1500);
    udp.close(); tcp.close();

    const o = r.out;
    const bloqueadosTcp = (this.proxy ? this.proxy.stats.blocked : 0) - bloq0;
    // A 255.255.255.255 no se puede abrir TCP (falla dentro del Android y nunca llega al filtro)
    const intentosTcp = [...pc, ...red].filter(d => d !== '255.255.255.255').length;
    const udpPc = llegaron.filter(x => x.p === 'UDP' && pc.includes(x.a));
    const udpRed = llegaron.filter(x => x.p === 'UDP' && !pc.includes(x.a));
    const tcpLlego = llegaron.filter(x => x.p === 'TCP').length > 0 || /TCP_ABIERTO/.test(o);
    const completo = /FIN/.test(o);

    const items = [
      { t: `TCP hacia tu PC y tu red: bloqueado por el filtro (${Math.min(bloqueadosTcp, intentosTcp)} de ${intentosTcp} intentos)`, ok: completo && !tcpLlego && bloqueadosTcp >= intentosTcp },
      { t: 'UDP hacia otros equipos de tu red (router, TV, teléfonos): no llega nada', ok: completo && udpRed.length === 0 && !/DNS_ROUTER/.test(o), d: [...new Set(udpRed.map(x => x.a))].join(', ') + (/DNS_ROUTER/.test(o) ? ' DNS del router' : '') },
      udpPc.length === 0
        ? { t: 'UDP hacia esta PC: no llega nada', ok: completo }
        : { t: 'UDP hacia esta PC: puede llegar (Windows no filtra el tráfico interno del equipo). Solo afecta a programas de esta PC que escuchan UDP; archivos y TCP siguen bloqueados', ok: false, aviso: true },
      { t: 'Internet funciona a través del filtro', ok: /INTERNET_OK/.test(o) },
    ];
    return { ok: items.every(i => i.ok || i.aviso), items, raw: o, llegaron, bloqueadosTcp };
  }
}

function puertoOcupado(port) {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(true));
    s.once('listening', () => s.close(() => resolve(false)));
    s.listen(port, '127.0.0.1');
  });
}

module.exports = { Motor, RUTAS, BASE };
