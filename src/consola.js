// Cliente de la consola del emulador (telnet local con token).
// Se usa para teclas del control (latencia mínima) y para apagar.
'use strict';
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');

function leerToken(homeDir) {
  const cands = [
    homeDir && path.join(homeDir, '.emulator_console_auth_token'),
    path.join(os.homedir(), '.emulator_console_auth_token'),
  ].filter(Boolean);
  for (const f of cands) {
    try { return fs.readFileSync(f, 'utf8').trim(); } catch {}
  }
  return '';
}

class Consola {
  constructor(port, homeDir) {
    this.port = port; this.homeDir = homeDir;
    this.sock = null; this.ready = null; this.queue = []; this.buf = '';
  }
  conectar() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const s = net.connect(this.port, '127.0.0.1');
      let fase = 'banner';
      const fail = e => { this.cerrarSock(); reject(e); };
      s.setNoDelay(true);
      s.on('error', fail);
      s.on('close', () => this.cerrarSock());
      s.on('data', d => {
        this.buf += d.toString();
        if (fase === 'banner' && /OK\r?\n/.test(this.buf)) {
          fase = 'auth'; this.buf = '';
          const tok = leerToken(this.homeDir);
          s.write('auth ' + tok + '\r\n');
        } else if (fase === 'auth' && /(OK|KO)[^\n]*\n/.test(this.buf)) {
          if (/KO/.test(this.buf)) return fail(new Error('auth consola: ' + this.buf.trim()));
          fase = 'listo'; this.buf = '';
          this.sock = s; resolve(this);
        } else if (fase === 'listo') {
          // respuestas: liberar comandos en orden
          let m;
          while ((m = this.buf.match(/(OK|KO[^\n]*)\r?\n/))) {
            this.buf = this.buf.slice(m.index + m[0].length);
            const cb = this.queue.shift(); if (cb) cb(m[1]);
          }
        }
      });
    });
    return this.ready;
  }
  cerrarSock() {
    if (this.sock) { try { this.sock.destroy(); } catch {} }
    this.sock = null; this.ready = null;
    this.queue.splice(0).forEach(cb => cb('KO cerrado'));
  }
  async cmd(c) {
    await this.conectar();
    return new Promise(res => {
      const t = setTimeout(() => res('KO timeout'), 4000);
      this.queue.push(r => { clearTimeout(t); res(r); });
      this.sock.write(c + '\r\n');
    });
  }
  async tecla(nombre) {
    return this.cmd(`event send EV_KEY:${nombre}:1 EV_KEY:${nombre}:0`);
  }
  async texto(s) {
    // la consola acepta texto ASCII; se envía en trozos cortos
    const limpio = s.replace(/[^\x20-\x7E]/g, '');
    for (let i = 0; i < limpio.length; i += 40) {
      await this.cmd('event text ' + limpio.slice(i, i + 40));
    }
  }
  async apagar() {
    try { await this.cmd('kill'); } catch {}
    this.cerrarSock();
  }
}

module.exports = { Consola };

if (require.main === module) {
  const [port, home, ...rest] = process.argv.slice(2);
  const c = new Consola(Number(port), home);
  (async () => {
    const r = await c.cmd(rest.join(' '));
    console.log(r); c.cerrarSock();
  })().catch(e => { console.error(e.message); process.exit(1); });
}
