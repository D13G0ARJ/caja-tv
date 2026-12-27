// Datos de ejemplo para las capturas del README (no toca el emulador ni la red).
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const escena = process.argv.find(a => a.startsWith('--escena='))?.split('=')[1] || 'lista';
const oyentes = {};
const apps = [
  { pkg: 'com.ejemplo.tv', nombre: 'Mi TV en vivo', version: '3.4.0', tv: true },
  { pkg: 'com.ejemplo.player', nombre: 'Reproductor', version: '1.9.2', tv: true },
];
const items = [
  { t: 'TCP hacia tu PC y tu red: bloqueado por el filtro (6 de 6 intentos)', ok: true },
  { t: 'UDP hacia otros equipos de tu red (router, TV, teléfonos): no llega nada', ok: true },
  { t: 'UDP hacia esta PC: puede llegar (Windows no filtra el tráfico interno del equipo). Solo afecta a programas de esta PC que escuchan UDP; archivos y TCP siguen bloqueados', ok: false, aviso: true },
  { t: 'Internet funciona a través del filtro', ok: true },
];

contextBridge.exposeInMainWorld('caja', {
  estado: async () => ({ sdk: true, imagen: escena !== 'setup', avd: true, fase: escena === 'setup' ? 'apagada' : 'lista', apps: escena === 'setup' ? [] : apps }),
  preparar: async () => ({}), encender: async () => {}, apagar: async () => {},
  elegirApk: async () => null, infoApk: async () => ({}), instalar: async () => ({}),
  abrir: async () => {}, quitar: async () => {}, restablecer: async () => {},
  probar: async () => ({ ok: true, items }),
  blindaje: async () => ({ activo: true, reglas: 32 }),
  activarBlindaje: async () => {}, quitarBlindaje: async () => {},
  pantallaCompleta: async () => 'completa',
  alEncender: async () => ({ app: 'com.ejemplo.tv', completa: true }), elegirAlEncender: async () => ({}), dormir: async () => 0,
  salidas: async () => ({ lista: [], actual: null }), elegirSalida: async () => {},
  control: async () => ({ url: 'http://192.168.1.50:8797/?t=ejemplo', qr: await ipcRenderer.invoke('demo-qr') }),
  rutaDe: () => '',
  on: (canal, fn) => { oyentes[canal] = fn; },
});

window.addEventListener('DOMContentLoaded', () => {
  setTimeout(async () => {
    if (escena === 'lista') {
      oyentes.fase && oyentes.fase({ fase: 'lista' });
      setTimeout(() => { document.querySelector('#btnProbar').disabled = false; document.querySelector('#btnProbar').click(); }, 300);
      setTimeout(() => { for (let i = 0; i < 7; i++) oyentes.bloqueo && oyentes.bloqueo('x'); }, 300);
    }
    if (escena === 'setup') {
      oyentes.progreso && oyentes.progreso({ etapa: 'descarga', hecho: 612 * 1048576, total: 944 * 1048576 });
      document.querySelector('#btnSetup').disabled = true;
    }
    setTimeout(() => { const t = document.querySelector('#toast'); if (t) t.className = 'toast'; }, 900);
  }, 500);
});
