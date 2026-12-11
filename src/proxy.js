// Proxy filtrante: todo el tráfico TCP del emulador pasa por aquí (-http-proxy).
// Solo deja salir hacia internet público; bloquea la PC (loopback) y la red de casa.
'use strict';
const http = require('http');
const net = require('net');
const dns = require('dns');

function ipv4ToInt(ip) {
  return ip.split('.').reduce((a, o) => (a * 256) + Number(o), 0);
}
const V4_BLOCK = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [ipv4ToInt(base), bits]);

function isBlockedV4(ip) {
  const n = ipv4ToInt(ip);
  return V4_BLOCK.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    return n >= base && n < base + size;
  });
}

function isBlocked(ip) {
  if (net.isIPv4(ip)) return isBlockedV4(ip);
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    const mapped = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedV4(mapped[1]);
    if (l === '::' || l === '::1') return true;
    if (/^f[cd]/.test(l)) return true;          // fc00::/7 privadas
    if (/^fe[89ab]/.test(l)) return true;       // fe80::/10 enlace local
    if (/^ff/.test(l)) return true;             // multicast
    if (/^fec0/.test(l)) return true;           // slirp host v6
    if (/^64:ff9b::/.test(l)) return true;
    return false;
  }
  return true;
}

// Resuelve el destino y devuelve una IP pública segura (evita DNS rebinding:
// nos conectamos a la IP verificada, no al nombre).
function resolveSafe(host, cb) {
  const h = host.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) return cb(isBlocked(h) ? new Error('bloqueado ' + h) : null, h);
  dns.lookup(h, { all: true }, (err, addrs) => {
    if (err || !addrs.length) return cb(err || new Error('sin DNS'));
    const bad = addrs.find(a => isBlocked(a.address));
    if (bad) return cb(new Error('bloqueado ' + h + ' -> ' + bad.address));
    const v4 = addrs.find(a => a.family === 4);
    cb(null, (v4 || addrs[0]).address);
  });
}

function splitHostPort(s, defPort) {
  const m = s.match(/^\[([^\]]+)\](?::(\d+))?$/) || s.match(/^([^:]+)(?::(\d+))?$/);
  if (!m) return null;
  return { host: m[1], port: Number(m[2] || defPort) };
}

function startProxy({ port = 0, onLog = () => {} } = {}) {
  const stats = { allowed: 0, blocked: 0 };
  const server = http.createServer((req, res) => {
    // Petición HTTP normal (URL absoluta)
    let u;
    try { u = new URL(req.url); } catch { res.writeHead(400); return res.end(); }
    if (u.protocol !== 'http:') { res.writeHead(400); return res.end(); }
    const port2 = Number(u.port || 80);
    resolveSafe(u.hostname, (err, ip) => {
      if (err) { stats.blocked++; onLog('bloq', err.message); res.writeHead(403); return res.end('bloqueado'); }
      stats.allowed++;
      const headers = { ...req.headers };
      delete headers['proxy-connection']; delete headers['proxy-authorization'];
      const up = http.request({ host: ip, port: port2, method: req.method, path: u.pathname + u.search, headers, servername: u.hostname }, r => {
        res.writeHead(r.statusCode, r.headers); r.pipe(res);
      });
      up.on('error', () => { try { res.writeHead(502); res.end(); } catch {} });
      req.pipe(up);
    });
  });

  server.on('connect', (req, sock, head) => {
    const hp = splitHostPort(req.url, 443);
    if (!hp) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    resolveSafe(hp.host, (err, ip) => {
      if (err) {
        stats.blocked++; onLog('bloq', err.message + ':' + hp.port);
        sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return;
      }
      stats.allowed++; onLog('ok', hp.host + ':' + hp.port);
      const up = net.connect(hp.port, ip, () => {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) up.write(head);
        up.pipe(sock); sock.pipe(up);
      });
      const kill = () => { up.destroy(); sock.destroy(); };
      up.on('error', () => { try { sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {} kill(); });
      sock.on('error', kill);
      up.setTimeout(0);
    });
  });
  server.on('clientError', (e, s) => s.destroy());

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Solo en loopback: nadie de la red puede usar este proxy.
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, stats }));
  });
}

module.exports = { startProxy, isBlocked };

if (require.main === module) {
  const p = Number(process.argv[2] || 8799);
  startProxy({ port: p, onLog: (t, m) => console.log(new Date().toISOString().slice(11, 19), t, m) })
    .then(r => console.log('proxy en 127.0.0.1:' + r.port));
}
