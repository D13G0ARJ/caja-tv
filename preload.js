'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const llamar = async (canal, ...a) => {
  const r = await ipcRenderer.invoke(canal, ...a);
  if (!r.ok) throw new Error(r.error);
  return r.v;
};

contextBridge.exposeInMainWorld('caja', {
  estado: () => llamar('estado'),
  preparar: () => llamar('preparar'),
  encender: () => llamar('encender'),
  alEncender: () => llamar('alEncender'),
  elegirAlEncender: c => llamar('elegirAlEncender', c),
  dormir: min => llamar('dormir', min),
  apagar: () => llamar('apagar'),
  elegirApk: () => llamar('elegirApk'),
  infoApk: f => llamar('infoApk', f),
  instalar: f => llamar('instalar', f),
  abrir: p => llamar('abrir', p),
  quitar: p => llamar('quitar', p),
  restablecer: () => llamar('restablecer'),
  reiniciar: () => llamar('reiniciar'),
  probar: () => llamar('probar'),
  blindaje: () => llamar('blindaje'),
  activarBlindaje: () => llamar('activarBlindaje'),
  quitarBlindaje: () => llamar('quitarBlindaje'),
  control: () => llamar('control'),
  nuevoCodigo: () => llamar('nuevoCodigo'),
  salidas: () => llamar('salidas'),
  elegirSalida: dev => llamar('elegirSalida', dev),
  pantallaCompleta: () => llamar('pantallaCompleta'),
  rutaDe: file => webUtils.getPathForFile(file),
  on: (canal, fn) => {
    if (!['fase', 'progreso', 'bloqueo', 'pantalla', 'audio', 'dormir'].includes(canal)) return;
    ipcRenderer.on(canal, (_e, d) => fn(d));
  },
});
