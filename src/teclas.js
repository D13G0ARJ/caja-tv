// Envía teclas al Android con "input keyevent" por una sesión adb abierta
// (≈35 ms por tecla). La consola del emulador responde OK pero no inyecta
// nada en esta imagen, y escribir en /dev/input lo bloquea SELinux.
'use strict';
const { spawn } = require('child_process');

class Teclas {
  constructor(adb, serial) {
    this.adb = adb; this.serial = serial;
    this.sh = null; this.pend = 0; this.buf = '';
  }
  abrir() {
    if (this.sh) return;
    const sh = spawn(this.adb, ['-s', this.serial, 'shell'], { windowsHide: true });
    sh.stdout.on('data', d => {
      this.buf += d.toString();
      let n = 0;
      this.buf = this.buf.replace(/@K@/g, () => { n++; return ''; });
      if (this.buf.length > 4096) this.buf = '';
      this.pend = Math.max(0, this.pend - n);
    });
    sh.on('exit', () => { if (this.sh === sh) { this.sh = null; this.pend = 0; } });
    sh.on('error', () => {});
    sh.stdin.on('error', () => {});
    this.sh = sh;
  }
  enviar(linea) {
    this.abrir();
    // Si se acumulan (dedo pegado en la flecha), se descartan para no "arrastrar" la TV
    if (this.pend >= 4) return false;
    this.pend++;
    this.sh.stdin.write(linea + '; echo @K@\n');
    return true;
  }
  tecla(codigo) { return this.enviar(`input keyevent ${Number(codigo)}`); }
  toque(x, y) { return this.enviar(`input tap ${Math.round(Number(x))} ${Math.round(Number(y))}`); }
  deslizar(x, y1, y2, ms = 400) { return this.enviar(`input swipe ${[x, y1, x, y2, ms].map(v => Math.round(Number(v))).join(' ')}`); }
  borrar(n = 50) { return this.enviar('input keyevent 123' + ' 67'.repeat(n)); } // fin + retroceso
  texto(s) {
    // "input text" solo acepta ASCII: á → a, ñ → n (los buscadores lo entienden)
    const limpio = String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '').replace(/'/g, '').replace(/ /g, '%s');
    if (!limpio) return false;
    return this.enviar(`input text '${limpio}'`);
  }
  cerrar() { if (this.sh) { try { this.sh.kill(); } catch {} } this.sh = null; this.pend = 0; }
}

// Códigos de tecla de Android
const CODIGOS = {
  up: 19, down: 20, left: 21, right: 22, ok: 23,
  back: 4, home: 3, menu: 82,
  play: 85, ff: 90, rew: 89,
  mute: 164, volup: 24, voldown: 25,
  chup: 166, chdown: 167,
};

module.exports = { Teclas, CODIGOS };
