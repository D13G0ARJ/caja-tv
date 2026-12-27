'use strict';
const { app, BrowserWindow, ipcMain, dialog, globalShortcut, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { Motor, RUTAS, BASE } = require('./src/motor');
const { iniciarControl, ipLocal } = require('./src/control');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const motor = new Motor();
let win = null;
let control = null;
let saliendo = false;

function config(nuevoToken = false) {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(RUTAS.config, 'utf8')); } catch {}
  if (!c.token || nuevoToken) {
    c.token = crypto.randomBytes(16).toString('hex');
    fs.mkdirSync(BASE, { recursive: true });
    fs.writeFileSync(RUTAS.config, JSON.stringify(c, null, 2));
  }
  return c;
}

// Salida de audio elegida para la TV (se aplica cuando el emulador abre el audio)
{
  const c = config();
  if (typeof c.salidaAudio === 'string') { motor.salidaAudio = c.salidaAudio; motor.audio.fija = !!c.salidaAudio; }
}

// El control escucha solo en la IP de casa; si la IP cambió, se vuelve a abrir.
async function abrirControl() {
  if (control && control.server && control.ip === ipLocal()) return;
  if (control && control.cerrar) await control.cerrar().catch(() => {});
  try {
    control = await iniciarControl({ motor, token: config().token });
  } catch (e) {
    control = { url: null, error: 'No pude abrir el puerto 8797 para el control: ' + e.message };
  }
}

const enviar = (canal, dato) => { if (win && !win.isDestroyed()) win.webContents.send(canal, dato); };
motor.on('fase', f => {
  enviar('fase', f);
  // F11 = pantalla completa de la TV, solo mientras está encendida
  if (f.fase === 'lista') { try { globalShortcut.register('F11', () => motor.pantallaCompleta('alternar')); } catch {} }
  else if (f.fase === 'apagada' || f.fase === 'apagando') globalShortcut.unregister('F11');
});
motor.on('pantalla', e => enviar('pantalla', e));
motor.on('dormir', t => enviar('dormir', t));
motor.on('audio', c => enviar('audio', c));
motor.on('bloqueo', m => enviar('bloqueo', m));

function crearVentana() {
  win = new BrowserWindow({
    width: 1000, height: 760, minWidth: 860, minHeight: 640,
    backgroundColor: '#0c0e13', title: 'Caja TV', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  // La interfaz no necesita ningún permiso (cámara, micrófono, notificaciones…)
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  crearVentana();
  await abrirControl();
});

const manejar = (canal, fn) => ipcMain.handle(canal, async (_e, ...a) => {
  try { return { ok: true, v: await fn(...a) }; }
  catch (err) { return { ok: false, error: err.message || String(err) }; }
});

manejar('estado', () => motor.estado());
manejar('preparar', async () => {
  await motor.prepararImagen(p => enviar('progreso', p));
  motor.crearAvd();
  return motor.estado();
});
manejar('encender', () => motor.encenderCompleto());
manejar('alEncender', () => motor.alEncender());
manejar('elegirAlEncender', c => motor.elegirAlEncender(c));
manejar('dormir', min => motor.dormir(Number(min) || 0));
manejar('apagar', () => motor.apagar());
manejar('elegirApk', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Elige el APK', filters: [{ name: 'APK de Android', extensions: ['apk'] }], properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0];
});
manejar('infoApk', f => motor.infoApk(f));
manejar('instalar', f => motor.instalarApk(f));
manejar('abrir', pkg => motor.abrirApp(pkg));
manejar('quitar', pkg => motor.quitarApp(pkg));
manejar('restablecer', () => motor.restablecer());
manejar('reiniciar', () => motor.reiniciar());
manejar('probar', async () => { const r = await motor.probarAislamiento(); return { ok: r.ok, items: r.items }; });
manejar('blindaje', () => motor.estadoBlindaje());
manejar('activarBlindaje', () => motor.activarBlindaje());
manejar('quitarBlindaje', () => motor.quitarBlindaje());
manejar('tecla', k => motor.tecla(k));
manejar('pantallaCompleta', () => motor.pantallaCompleta('alternar'));
manejar('control', async () => {
  await abrirControl();
  if (!control || !control.url) return { error: control && control.error };
  const qr = await QRCode.toDataURL(control.url, { margin: 1, width: 360, color: { dark: '#0c0e13', light: '#ffffff' } });
  return { url: control.url, qr };
});

// Código nuevo: el teléfono que tenía el anterior deja de funcionar
manejar('salidas', async () => {
  const c = config();
  return { lista: await motor.listarSalidas(), actual: typeof c.salidaAudio === 'string' ? c.salidaAudio : null };
});
manejar('elegirSalida', async dev => {
  dev = typeof dev === 'string' ? dev : '';
  if (dev && !(await motor.listarSalidas()).some(s => s.id === dev)) throw new Error('Esa salida de audio ya no está disponible');
  const c = config();
  c.salidaAudio = dev;
  fs.writeFileSync(RUTAS.config, JSON.stringify(c, null, 2));
  return motor.elegirSalida(dev);
});
manejar('nuevoCodigo', async () => {
  const c = config(true);
  if (control && control.cambiarCodigo) control.cambiarCodigo(c.token);
  return true;
});

app.on('before-quit', async e => {
  if (saliendo || motor.fase === 'apagada') return;
  e.preventDefault();
  saliendo = true;
  enviar('fase', { fase: 'apagando' });
  await motor.apagar().catch(() => {});
  app.quit();
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
