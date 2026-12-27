// Genera las imágenes del README en docs/ con datos de ejemplo.
// Uso: npx electron tools/capturas.js
'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');

const RAIZ = path.join(__dirname, '..');
const DOCS = path.join(RAIZ, 'docs');
fs.mkdirSync(DOCS, { recursive: true });
const espera = ms => new Promise(r => setTimeout(r, ms));

ipcMain.handle('demo-qr', () => QRCode.toDataURL('http://192.168.1.50:8797/?t=ejemplo', { margin: 1, width: 360, color: { dark: '#0c0e13', light: '#ffffff' } }));

async function captura(archivo, { url, w, h, escena, preload = true, extra, js }) {
  const win = new BrowserWindow({
    width: w, height: h, show: false, useContentSize: true, backgroundColor: '#0c0e13',
    webPreferences: preload ? { preload: path.join(__dirname, 'demo-preload.js'), contextIsolation: true, sandbox: false, additionalArguments: ['--escena=' + escena] } : {},
  });
  for (let i = 0; i < 3; i++) {
    try { await win.loadFile(url, extra ? { query: extra } : undefined); break; }
    catch (e) { if (i === 2) throw e; await espera(500); }
  }
  if (js) await win.webContents.executeJavaScript(js);
  await espera(2200);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(DOCS, archivo), img.toPNG());
  win.destroy();
  console.log('ok', archivo);
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  await captura('app.png', { url: path.join(RAIZ, 'renderer', 'index.html'), w: 1000, h: 740, escena: 'lista' });
  await captura('preparar.png', { url: path.join(RAIZ, 'renderer', 'index.html'), w: 1000, h: 740, escena: 'setup' });
  await captura('control.png', { url: path.join(RAIZ, 'src', 'remote.html'), w: 400, h: 820, preload: false, extra: { t: 'ejemplo' }, js: "window.fetch = () => Promise.resolve({ status: 200, json: async () => ({ tv: true, phase: 'lista' }) }); ping();" });
  await captura('banner.png', { url: path.join(__dirname, 'banner.html'), w: 1280, h: 640, preload: false });
  app.quit();
});
