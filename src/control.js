// Servidor del control remoto para el teléfono (misma Wi-Fi).
// Solo acepta órdenes con el código secreto que va dentro del QR, y solo
// escucha en la IP de la red de casa (no en otras tarjetas de red).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const { CODIGOS: TECLAS } = require('./teclas');
const { paraTelefono } = require('./explorar');

// IP privada de la red de casa (192.168.x, 10.x o 172.16-31.x). Si no hay
// ninguna, el control queda solo en esta PC.
function ipLocal() {
  const ips = Object.entries(os.networkInterfaces())
    .flatMap(([n, l]) => (l || []).map(i => ({ n, ...i })))
    .filter(i => i.family === 'IPv4' && !i.internal);
  const privada = i => /^192\.168\./.test(i.address) || /^10\./.test(i.address) || /^172\.(1[6-9]|2\d|3[01])\./.test(i.address);
  const virtual = i => /vpn|virtual|vethernet|wsl|hyper-v|tap|tun|expressvpn|vmware|vbox/i.test(i.n);
  const casa = ips.find(i => /^192\.168\./.test(i.address) && !virtual(i))
    || ips.find(i => privada(i) && !virtual(i))
    || ips.find(privada);
  return casa ? casa.address : '127.0.0.1';
}

function iniciarControl({ motor, puerto = 8797, token }) {
  let codigo = token;
  // Saltos de línea normalizados: el navegador convierte CRLF en LF antes de
  // calcular la huella del script, así que la página y la huella deben usar LF.
  const html = fs.readFileSync(path.join(__dirname, 'remote.html'), 'utf8').replace(/\r\n?/g, '\n');
  const pagina = Buffer.from(html, 'utf8');
  // CSP: solo se ejecuta el script propio de la página (por su huella)
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  const hash = m ? crypto.createHash('sha256').update(m[1], 'utf8').digest('base64') : '';
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  const seguridad = { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

  const igual = t => {
    const a = Buffer.from(String(t || '')), b = Buffer.from(codigo);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', ...seguridad }); res.end(JSON.stringify(obj)); };

  const ip = ipLocal();
  const server = http.createServer((req, res) => {
    // Solo peticiones dirigidas a esta IP (evita trucos de "DNS rebinding")
    const host = String(req.headers.host || '');
    if (host !== `${ip}:${puerto}` && host !== `127.0.0.1:${puerto}` && host !== `localhost:${puerto}`) { res.writeHead(421); return res.end(); }
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/control')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp, ...seguridad });
      return res.end(pagina);
    }
    if (!u.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
    if (!igual(u.searchParams.get('t'))) return json(res, 401, { error: 'codigo' });

    if (u.pathname === '/api/ping') return json(res, 200, {
      tv: motor.fase === 'lista', phase: motor.fase, audio: !!(motor.audio && motor.audio.cambio),
      sleep: motor.dormirA ? Math.max(0, Math.round((motor.dormirA - Date.now()) / 1000)) : 0,
      error: motor.fase === 'apagada' ? motor.errorEncender || '' : '',
    });

    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      let d = {}; try { d = JSON.parse(body || '{}'); } catch {}
      if (u.pathname === '/api/key') {
        const k = Object.prototype.hasOwnProperty.call(TECLAS, d.k) ? TECLAS[d.k] : null;
        if (!k) return json(res, 400, { error: 'tecla' });
        const ok = await motor.tecla(k);
        return json(res, 200, { ok, tv: motor.fase === 'lista' });
      }
      if (u.pathname === '/api/full') {
        const estado = await motor.pantallaCompleta('alternar');
        return json(res, 200, { ok: true, estado, tv: motor.fase === 'lista' });
      }
      if (u.pathname === '/api/reiniciar') {
        if (motor.fase !== 'lista') return json(res, 200, { ok: false, tv: false });
        motor.reiniciar().catch(() => {});
        return json(res, 200, { ok: true, tv: true });
      }
      if (u.pathname === '/api/text') {
        const ok = await motor.texto(String(d.s || '').slice(0, 200));
        return json(res, 200, { ok, tv: motor.fase === 'lista' });
      }
      // ---- pestaña Explorar ----
      const tv = motor.fase === 'lista';
      const pantalla = async p => { const r = await p.catch(() => null); return json(res, 200, { ok: !!r, tv, ...(r ? paraTelefono(r) : {}) }); };
      if (u.pathname === '/api/explore') return pantalla(motor.verPantalla(d.light === true));
      if (u.pathname === '/api/tap') return pantalla(motor.abrir(Number(d.x), Number(d.y)));
      if (u.pathname === '/api/back') return pantalla(motor.atras());
      if (u.pathname === '/api/open') return pantalla(motor.abrirTarjeta(String(d.title || '').slice(0, 200)));
      if (u.pathname === '/api/scroll') return pantalla(d.dir === 'top' ? motor.alInicio() : motor.desplazar(true));
      if (u.pathname === '/api/watching') return json(res, 200, { ok: true, tv, items: motor.viendo.paraTelefono() });
      if (u.pathname === '/api/watching/remove') { motor.viendo.quitar(String(d.id || '')); return json(res, 200, { ok: true }); }
      if (u.pathname === '/api/watching/open') {
        const r = await motor.retomar(String(d.id || ''));
        return json(res, 200, { ok: !!r.pantalla, tv, error: r.error || '', ...(r.pantalla ? paraTelefono(r.pantalla) : {}) });
      }
      if (u.pathname === '/api/type') return pantalla(motor.escribirEn(Number(d.x), Number(d.y), String(d.s || '').slice(0, 200)));
      if (u.pathname === '/api/power') {
        if (d.on !== true) { motor.apagar().catch(() => {}); return json(res, 200, { ok: true }); }
        if (motor.fase !== 'apagada') return json(res, 200, { ok: true });
        // La misma precaución que en la PC, donde encender sin blindaje pide confirmar
        const b = await motor.estadoBlindaje().catch(() => null);
        if (!b || !b.activo) return json(res, 200, { ok: false, error: 'El blindaje UDP no está activo. Actívalo en Caja TV o enciende la TV desde la PC.' });
        motor.encenderCompleto().catch(() => {}); // tarda: el teléfono sigue el avance con /api/ping
        return json(res, 200, { ok: true });
      }
      if (u.pathname === '/api/sleep') {
        const min = Number(d.min);
        if (!Number.isFinite(min) || min < 0 || min > 600) return json(res, 400, { error: 'minutos' });
        return json(res, 200, { ok: !!motor.dormir(min) || min === 0, tv });
      }
      if (u.pathname === '/api/displays') return json(res, 200, { ok: true, tv, ...(await motor.monitores()) });
      if (u.pathname === '/api/display') return json(res, 200, { ok: await motor.elegirMonitor(String(d.id || '')), tv });
      json(res, 404, {});
    });
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(puerto, ip, () => {
      const ctl = {
        server, ip,
        get url() { return `http://${ip}:${puerto}/?t=${codigo}`; },
        cambiarCodigo(nuevo) { codigo = nuevo; },
        cerrar() { return new Promise(r => server.close(() => r())); },
      };
      resolve(ctl);
    });
  });
}

module.exports = { iniciarControl, ipLocal, TECLAS };
