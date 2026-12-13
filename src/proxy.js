// Proxy filtrante: todo el tráfico TCP del emulador pasa por aquí (-http-proxy).
// Solo deja salir hacia internet público (IPv4); bloquea la PC, la red de casa,
// las direcciones propias del equipo y la IP pública de la casa (NAT de retorno).
'use strict';
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const { Resolver } = require('dns');

const DNS_PUBLICOS = ['1.1.1.1', '8.8.8.8'];
const MAX_CONEXIONES = 256;
// Conexiones calladas legítimas (notificaciones, reproductores con el búfer lleno)
// pueden pasar minutos sin datos: solo se cierran tras 30 min (keep-alive detecta las muertas).
const INACTIVIDAD_MS = 30 * 60 * 1000;

// Rangos que nunca son "internet público"
const V4_FIJOS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function nuevaLista(extras = []) {
  const bl = new net.BlockList();
  for (const [base, bits] of V4_FIJOS) bl.addSubnet(base, bits, 'ipv4');
  // Direcciones de las tarjetas de red de esta PC (y su subred), aunque sean públicas
  for (const i of Object.values(os.networkInterfaces()).flat()) {
    if (!i || i.family !== 'IPv4') continue;
    const bits = i.cidr ? Number(i.cidr.split('/')[1]) : 32;
    try { bl.addSubnet(i.address, Math.max(bits, 16), 'ipv4'); } catch {}
  }
  for (const ip of extras) if (net.isIPv4(ip)) bl.addAddress(ip, 'ipv4');
  return bl;
}

let extras = [];          // IP pública de la casa, cuando se conoce
let lista = nuevaLista();
let listaHecha = Date.now();

// Solo IPv4 público. Todo IPv6 se rechaza (el Android no tiene IPv6 y así no
// hay formas raras de escribir 127.0.0.1, como ::ffff:7f00:1 o 0::1).
function isBlocked(ip) {
  if (!net.isIPv4(ip)) return true;
  if (Date.now() - listaHecha > 60000) { lista = nuevaLista(extras); listaHecha = Date.now(); }
  return lista.check(ip, 'ipv4');
}

// Averigua la IP pública (sin datos personales: es la misma consulta que haría
// cualquier app). Así una app no puede volver a entrar a tu router por fuera.
function aprenderIpPublica() {
  const req = https.get({ host: '1.1.1.1', path: '/cdn-cgi/trace', timeout: 8000 }, res => {
    let s = '';
    res.on('data', c => { s += c; if (s.length > 4096) res.destroy(); });
    res.on('end', () => {
      const m = s.match(/^ip=(\d+\.\d+\.\d+\.\d+)$/m);
      if (m && !extras.includes(m[1])) { extras.push(m[1]); lista = nuevaLista(extras); listaHecha = Date.now(); }
    });
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => {});
}

// Resolvedor propio (servidores DNS de Windows, p. ej. los de tu VPN): no lee el
// archivo hosts, no hace consultas a nombres de la red local (LLMNR/NetBIOS) ni
// interpreta formatos numéricos raros. Si falla, prueba con DNS públicos.
const resolver = new Resolver({ timeout: 4000, tries: 2 });
const resolverPublico = new Resolver({ timeout: 4000, tries: 1 });
resolverPublico.setServers(DNS_PUBLICOS);

// Resuelve el destino y devuelve una IP pública segura (evita DNS rebinding:
// nos conectamos a la IP verificada, no al nombre).
function resolveSafe(host, cb) {
  const h = String(host || '').replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (net.isIP(h)) return cb(isBlocked(h) ? new Error('bloqueado ' + h) : null, h);
  // Nombres sin punto ("router", "localhost", nombres de equipos) = red local
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(h) || h.endsWith('.local') || h.endsWith('.localhost') || h.endsWith('.lan') || h.endsWith('.home.arpa')) {
    return cb(new Error('bloqueado ' + h));
  }
  const usar = (err, addrs) => {
    if (err || !addrs || !addrs.length) return cb(err || new Error('sin DNS'));
    const bad = addrs.find(a => isBlocked(a));
    if (bad) return cb(new Error('bloqueado ' + h + ' -> ' + bad));
    cb(null, addrs[0]);
  };
  resolver.resolve4(h, (err, addrs) => {
    if (err && err.code !== 'ENOTFOUND' && err.code !== 'ENODATA') return resolverPublico.resolve4(h, usar);
    usar(err, addrs);
  });
}

function splitHostPort(s, defPort) {
  const m = String(s).match(/^\[([^\]]+)\](?::(\d+))?$/) || String(s).match(/^([^:\[\]]+)(?::(\d+))?$/);
  if (!m) return null;
  const port = Number(m[2] || defPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

function startProxy({ port = 0, onLog = () => {} } = {}) {
  const stats = { allowed: 0, blocked: 0 };
  let abiertas = 0;
  aprenderIpPublica();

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
      const t0 = Date.now(); let bajada = 0, motivo = null, codigo = 0;
      const up = http.request({ host: ip, port: port2, method: req.method, path: u.pathname + u.search, headers, timeout: INACTIVIDAD_MS }, r => {
        codigo = r.statusCode;
        r.on('data', c => { bajada += c.length; });
        r.on('end', () => { motivo = motivo || 'completa'; });
        res.writeHead(r.statusCode, r.headers); r.pipe(res);
      });
      up.on('timeout', () => { motivo = 'inactividad'; up.destroy(); });
      up.on('error', e => { motivo = motivo || 'error ' + (e.code || e.message); try { res.writeHead(502); res.end(); } catch {} });
      res.on('close', () => {
        if (!motivo) { motivo = 'cliente'; up.destroy(); }
        onLog('fin', { t: 'http', host: u.hostname, port: port2, codigo, bajada, seg: Math.round((Date.now() - t0) / 1000), motivo });
      });
      req.pipe(up);
    });
  });

  server.on('connect', (req, sock, head) => {
    const hp = splitHostPort(req.url, 443);
    if (!hp) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    if (abiertas >= MAX_CONEXIONES) { sock.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return; }
    resolveSafe(hp.host, (err, ip) => {
      if (err) {
        stats.blocked++; onLog('bloq', err.message + ':' + hp.port);
        sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return;
      }
      stats.allowed++; onLog('ok', hp.host + ':' + hp.port);
      abiertas++;
      let cerrada = false, subida = 0, bajada = 0;
      const t0 = Date.now();
      const up = net.connect({ port: hp.port, host: ip, family: 4 }, () => {
        sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head && head.length) up.write(head);
        up.pipe(sock); sock.pipe(up);
      });
      up.setKeepAlive(true, 60000); sock.setKeepAlive(true, 60000);
      up.on('data', c => { bajada += c.length; });
      sock.on('data', c => { subida += c.length; });
      const kill = motivo => {
        if (!cerrada) {
          cerrada = true; abiertas--;
          onLog('fin', { t: 'tunel', host: hp.host, port: hp.port, subida, bajada, seg: Math.round((Date.now() - t0) / 1000), motivo });
        }
        up.destroy(); sock.destroy();
      };
      up.on('error', e => { try { sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {} kill('error servidor ' + (e.code || '')); });
      up.on('close', () => kill('servidor')); sock.on('close', () => kill('cliente'));
      sock.on('error', e => kill('error cliente ' + (e.code || '')));
      up.setTimeout(INACTIVIDAD_MS, () => kill('inactividad'));
    });
  });
  server.on('clientError', (e, s) => s.destroy());
  server.maxConnections = MAX_CONEXIONES * 2;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // Solo en loopback: nadie de la red puede usar este proxy.
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, stats }));
  });
}

module.exports = { startProxy, isBlocked, resolveSafe, splitHostPort };

if (require.main === module) {
  const p = Number(process.argv[2] || 8799);
  startProxy({ port: p, onLog: (t, m) => console.log(new Date().toISOString().slice(11, 19), t, m) })
    .then(r => console.log('proxy en 127.0.0.1:' + r.port));
}
