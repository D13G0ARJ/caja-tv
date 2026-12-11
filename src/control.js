// Servidor del control remoto para el teléfono (misma Wi-Fi).
// Solo acepta órdenes con el código secreto que va dentro del QR.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const { CODIGOS: TECLAS } = require('./teclas');

function ipLocal() {
  const ips = Object.entries(os.networkInterfaces())
    .flatMap(([n, l]) => (l || []).map(i => ({ n, ...i })))
    .filter(i => i.family === 'IPv4' && !i.internal);
  const casa = ips.find(i => /^192\.168\./.test(i.address)) || ips.find(i => /^10\./.test(i.address)) || ips[0];
  return casa ? casa.address : '127.0.0.1';
}

function iniciarControl({ motor, puerto = 8797, token }) {
  const pagina = fs.readFileSync(path.join(__dirname, 'remote.html'));
  const igual = t => {
    const a = Buffer.from(String(t || '')), b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/control')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
      return res.end(pagina);
    }
    if (!u.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
    if (!igual(u.searchParams.get('t'))) return json(res, 401, { error: 'codigo' });

    if (u.pathname === '/api/ping') return json(res, 200, { tv: motor.fase === 'lista' });

    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', async () => {
      let d = {}; try { d = JSON.parse(body || '{}'); } catch {}
      if (u.pathname === '/api/key') {
        const k = TECLAS[d.k];
        if (!k) return json(res, 400, { error: 'tecla' });
        const ok = await motor.tecla(k);
        return json(res, 200, { ok, tv: motor.fase === 'lista' });
      }
      if (u.pathname === '/api/full') {
        const estado = await motor.pantallaCompleta('alternar');
        return json(res, 200, { ok: true, estado, tv: motor.fase === 'lista' });
      }
      if (u.pathname === '/api/text') {
        const ok = await motor.texto(String(d.s || '').slice(0, 200));
        return json(res, 200, { ok, tv: motor.fase === 'lista' });
      }
      json(res, 404, {});
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(puerto, '0.0.0.0', () => {
      const url = `http://${ipLocal()}:${puerto}/?t=${token}`;
      resolve({ server, url });
    });
  });
}

module.exports = { iniciarControl, TECLAS };
