// "Explorar": lee la pantalla de la TV (accesibilidad de Android + una captura)
// y la convierte en carátulas, botones y textos para mostrarlos en el teléfono.
// No habla con los servidores de ninguna app: solo ve lo que ya está en la TV.
'use strict';
const { execFile, spawn } = require('child_process');
const path = require('path');

let nativeImage = null;
try { ({ nativeImage } = require('electron')); } catch {}

const MAX_TARJETAS = 40;
const MAX_TEXTO = 1200;

// ---------- lectura ----------
function adbBinario(adb, serial, args, timeout) {
  return new Promise(resolve => {
    execFile(adb, ['-s', serial, ...args], { encoding: 'buffer', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout },
      (err, out) => resolve(err ? null : out));
  });
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodificar(s) {
  return s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
    if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10FFFF ? String.fromCodePoint(n) : '';
  });
}

// El XML de uiautomator es plano (solo <node …>), no hace falta un lector completo
function parsear(xml) {
  const raiz = { a: {}, b: [0, 0, 0, 0], hijos: [], padre: null };
  const pila = [raiz];
  // Los valores van entre comillas dobles, o simples si el texto trae dobles
  const re = /<node\b((?:\s+[\w-]+=(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\/node>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[0] === '</node>') { if (pila.length > 1) pila.pop(); continue; }
    const a = {};
    m[1].replace(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g, (_, k, v, v2) => { a[k] = decodificar(v ?? v2); return ''; });
    const b = (a.bounds || '').match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    const n = { a, b: b ? b.slice(1).map(Number) : [0, 0, 0, 0], hijos: [], padre: pila[pila.length - 1] };
    n.padre.hijos.push(n);
    if (!m[2]) pila.push(n);
  }
  return raiz;
}

// ---------- interpretación ----------
const CROMO = /^(tv_version|tv_time|tv_week|tv_date|channel_name|iv_setting)$/;
const ETIQUETAS = { iv_search: 'Buscar' };
const idDe = n => (n.a['resource-id'] || '').split('/').pop();
const claseDe = n => (n.a.class || '').split('.').pop();
const visible = n => n.b[2] > n.b[0] && n.b[3] > n.b[1];
const pulsable = n => n.a.clickable === 'true';
const textoDe = n => (n.a.text || n.a['content-desc'] || '').replace(/\u00a0/g, ' ').trim();

function bajo(n) { const r = []; (function rec(x) { for (const h of x.hijos) { r.push(h); rec(h); } })(n); return r; }
function ancestros(n) { const r = []; for (let p = n.padre; p && p.padre; p = p.padre) r.push(p); return r; }

function analizar(raiz) {
  const todos = bajo(raiz);
  const [, , W, H] = (todos[0] && todos[0].b) || [0, 0, 1920, 1080];
  const externos = todos.filter(n => pulsable(n) && visible(n) && !ancestros(n).some(pulsable));
  const setExternos = new Set(externos);
  const dentro = new Set();
  for (const n of externos) for (const h of bajo(n)) dentro.add(h);

  const usados = new Set();
  const datos = new Map();
  for (const n of externos) {
    const sub = [n, ...bajo(n)];
    const [x1, y1, x2, y2] = n.b, w = x2 - x1, h = y2 - y1;
    const campo = sub.find(s => claseDe(s) === 'EditText');
    const grande = w >= 120 && h >= 120;
    let textos = sub.map(textoDe).filter(Boolean);
    if (!textos.length && !campo && grande) {
      // El título suele estar al lado (debajo de la carátula), en el mismo grupo
      let grupo = null;
      for (const p of ancestros(n)) {
        const s = bajo(p);
        if (s.some(x => x !== n && setExternos.has(x))) break;
        grupo = s;
      }
      if (grupo) {
        const fuera = grupo.filter(x => !dentro.has(x) && x !== n && textoDe(x));
        fuera.forEach(x => usados.add(x));
        textos = fuera.map(textoDe);
      }
    }
    const titulo = (textos.join(' · ') || ETIQUETAS[idDe(n)] || '').slice(0, 200);
    const foco = sub.some(s => s.a.focused === 'true');
    const x = Math.round((x1 + x2) / 2), y = Math.round((y1 + y2) / 2);
    if (campo) { datos.set(n, { tipo: 'campo', s: titulo, x, y }); continue; }
    // El reproductor es un solo botón del tamaño de la pantalla: su texto son los subtítulos
    if (w * h >= W * H * 0.9) { if (titulo) datos.set(n, { tipo: 'texto', s: titulo }); continue; }
    if (CROMO.test(idDe(n))) continue;
    const imgs = grande ? sub.filter(s => claseDe(s) === 'ImageView') : [];
    if (imgs.length) {
      if (y2 >= H - 2 && h < 300) continue; // asomada en el borde: sale al bajar
      // Se recorta la imagen de adentro, sin el margen que la app deja para el foco
      const area = i => (i.b[2] - i.b[0]) * (i.b[3] - i.b[1]);
      const dentroDe = i => i.b[0] >= x1 && i.b[1] >= y1 && i.b[2] <= x2 && i.b[3] <= y2 && !/focus/i.test(idDe(i));
      const im = imgs.filter(i => dentroDe(i) && area(i) >= w * h * 0.6).sort((p, q) => area(q) - area(p))[0];
      const ri = im ? [im.b[0], im.b[1], im.b[2] - im.b[0], im.b[3] - im.b[1]] : [x1, y1, w, h];
      datos.set(n, { tipo: 'tarjeta', s: titulo, x, y, foco, r: [x1, y1, w, h], ri });
    } else if (titulo) {
      datos.set(n, { tipo: 'boton', s: titulo, x, y, foco });
    } else if (h >= 30 && w >= 60 && h < 120) {
      datos.set(n, { tipo: 'boton', s: '', x, y, foco });
    }
  }

  // Carrusel: varias carátulas encimadas; solo se puede tocar la de adelante
  const conCaratula = [...datos].filter(([, d]) => d.tipo === 'tarjeta');
  for (const [n, d] of conCaratula) {
    const area = d.r[2] * d.r[3];
    if (conCaratula.some(([o, c]) => o !== n && c.r[2] * c.r[3] > area && d.x > c.r[0] && d.x < c.r[0] + c.r[2] && d.y > c.r[1] && d.y < c.r[1] + c.r[3])) datos.delete(n);
  }

  // Cortadas por el borde de la lista: más bajas que otra del mismo ancho
  const cartas = [...datos].filter(([, d]) => d.tipo === 'tarjeta');
  for (const [n, d] of cartas) {
    if (cartas.some(([, c]) => Math.abs(c.r[2] - d.r[2]) < 6 && c.r[3] * 0.8 > d.r[3])) datos.delete(n);
  }

  const bloques = [];
  for (const n of todos) {
    if (datos.has(n)) { bloques.push(datos.get(n)); continue; }
    if (dentro.has(n) || setExternos.has(n) || usados.has(n) || !visible(n)) continue;
    // Póster de una ficha: imagen suelta, vertical y de buen tamaño
    const iw = n.b[2] - n.b[0], ih = n.b[3] - n.b[1];
    if (claseDe(n) === 'ImageView' && ih >= 240 && ih < H * 0.8 && iw >= 160 && iw < ih) {
      bloques.unshift({ tipo: 'imagen', s: '', ri: [n.b[0], n.b[1], iw, ih] });
      continue;
    }
    const s = textoDe(n);
    if (!s || CROMO.test(idDe(n)) || n.b[1] < H * 0.13) continue;
    if (idDe(n) === 'tv_rate') { bloques.push({ tipo: 'texto', s: '★ ' + s.slice(0, 10) }); continue; }
    const titular = n.b[3] - n.b[1] >= 48 && s.length < 80 && s[0] !== '(';
    bloques.push({ tipo: titular ? 'titulo' : 'texto', s: s.slice(0, MAX_TEXTO) });
  }

  // Botones sin texto dentro de una numeración (el episodio que se está viendo
  // muestra una animación en lugar del número)
  for (let i = 0; i < bloques.length; i++) {
    const b = bloques[i];
    if (b.tipo !== 'boton' || b.s) continue;
    const sig = bloques[i + 1], ant = bloques[i - 1];
    if (sig && sig.tipo === 'boton' && /^\d+$/.test(sig.s) && +sig.s > 1) { b.s = String(+sig.s - 1); b.actual = true; }
    else if (ant && ant.tipo === 'boton' && /^\d+$/.test(ant.s)) { b.s = String(+ant.s + 1); b.actual = true; }
  }

  const lista = todos.filter(n => n.a.scrollable === 'true' && visible(n))
    .sort((p, q) => (q.b[2] - q.b[0]) * (q.b[3] - q.b[1]) - (p.b[2] - p.b[0]) * (p.b[3] - p.b[1]))[0];
  let tarjetas = 0;
  const ficha = bloques.some(b => b.tipo === 'boton' && /^play$/i.test(b.s));
  const poster = bloques.find(b => b.tipo === 'imagen');
  return {
    W, H, paquete: (todos.find(n => n.a.package) || { a: {} }).a.package || '',
    lista: lista ? lista.b : null,
    bloques: bloques.filter(b => b.s || (ficha && b === poster) || b.tipo === 'tarjeta' || b.tipo === 'campo').filter(b => b.tipo !== 'tarjeta' || ++tarjetas <= MAX_TARJETAS),
  };
}

// ---------- imágenes ----------
const aUrl = buf => 'data:image/jpeg;base64,' + buf.toString('base64');
function ponerImagenes(r, png) {
  if (!nativeImage || !nativeImage.createFromBuffer || !png) return;
  const img = nativeImage.createFromBuffer(png);
  const t = img.getSize();
  if (!t.width) return;
  const e = t.width / (r.W || t.width);
  for (const b of r.bloques) {
    if (!b.ri) continue;
    const x = Math.max(0, Math.round(b.ri[0] * e)), y = Math.max(0, Math.round(b.ri[1] * e));
    const width = Math.min(t.width - x, Math.round(b.ri[2] * e)), height = Math.min(t.height - y, Math.round(b.ri[3] * e));
    if (width < 8 || height < 8) continue;
    let c = img.crop({ x, y, width, height });
    const max = width > height * 1.2 ? 560 : 300;
    if (width > max) c = c.resize({ width: max, quality: 'good' });
    b.img = aUrl(c.toJPEG(74));
    b.ancha = b.ri[2] > r.W * 0.25;
  }
}

// Lo que identifica una pantalla: sin la velocidad de descarga, que cambia sola
const firma = (r, conSitio) => r.bloques.map(b => b.tipo + b.s.replace(/\d+(\.\d+)?\s*[KM]b\/s/g, '') + (conSitio ? `@${b.x},${b.y}` : '')).join('|');

const cargando = r => r.bloques.some(b => /^(searching|loading)\b/i.test(b.s));
// Un video no tiene nada que tocar (a lo más, subtítulos o la velocidad de carga)
// o muestra su reloj (00:12:34)
const VELOCIDAD = /^\d+(\.\d+)?\s*[KM]?b\/s$/i;
// «Ibas por 00:02:17: Cancel / Resume» también lleva un reloj, pero hay que contestar
const SEGUIR = /^(resume|continuar|reanudar)$/i;
const pregunta = r => r.bloques.some(b => b.tipo === 'boton' && SEGUIR.test(b.s));
const esVideo = r => !cargando(r) && !pregunta(r) && (!r.bloques.some(b => /^(boton|tarjeta|campo)$/.test(b.tipo) && !VELOCIDAD.test(b.s)) || r.bloques.some(b => /\b\d{1,2}:\d{2}:\d{2}\b/.test(b.s)));

function armar(xml, foto) {
  // Con un video en pantalla puede no haber árbol: queda solo la imagen
  const r = xml.includes('<hierarchy') ? analizar(parsear(xml)) : { W: 1920, H: 1080, paquete: '', lista: null, bloques: [] };
  r.firma = firma(r, false); r.sitio = firma(r, true);
  r.foto = foto;
  return r;
}
// Recortar las carátulas cuesta: solo se hace con la pantalla que se va a mandar
function terminar(r) {
  if (r && r.foto) { ponerImagenes(r, r.foto); r.foto = null; r.conFoto = true; }
  return r;
}
function paraTelefono(r) {
  const { sitio, foto, conFoto, ...p } = r;
  return { ...p, video: esVideo(r), bloques: r.bloques.map(({ r: _r, ri, ...b }) => b) };
}

// ---------- lectura ----------
// Rápida (~0,2 s): un lector propio que se queda encendido dentro del Android
// (código en tools/lector). Si no arranca, se usa el de Android (~2,5 s).
const JAR = path.join(__dirname, 'lector.jar').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
const JAR_TV = '/data/local/tmp/cajatv-lector.jar';
const OCIO = 3 * 60 * 1000;

class Lector {
  constructor(adb, serial) { this.adb = adb; this.serial = serial; this.proc = null; this.fallo = false; this.espera = null; }

  async abrir() {
    if (this.proc) return true;
    if (this.fallo || !await adbBinario(this.adb, this.serial, ['push', JAR, JAR_TV], 10000)) return false;
    const p = spawn(this.adb, ['-s', this.serial, 'shell', '-T', `CLASSPATH=${JAR_TV} exec app_process / Lector`], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc = p;
    let partes = [];
    p.stdout.on('data', d => {
      let i;
      while ((i = d.indexOf(10)) >= 0) {
        partes.push(d.subarray(0, i)); d = d.subarray(i + 1);
        const l = Buffer.concat(partes).toString('latin1').trim(); partes = [];
        if (this.espera) this.espera(l);
      }
      if (d.length) partes.push(d);
    });
    p.stdin.on('error', () => {}); p.on('error', () => {});
    p.on('exit', () => { if (this.proc === p) { this.proc = null; if (this.espera) this.espera(null); } });
    if (await this.linea(8000) === 'LISTO') return true;
    this.fallo = true; this.cerrar();
    return false;
  }
  linea(ms) {
    return new Promise(r => {
      const t = setTimeout(() => { this.espera = null; r(null); }, ms);
      this.espera = l => { clearTimeout(t); this.espera = null; r(l); };
    });
  }
  async leer(conFoto) {
    clearTimeout(this.ocio);
    this.ocio = setTimeout(() => this.cerrar(), OCIO);
    if (await this.abrir()) {
      const l = this.linea(6000);
      this.proc.stdin.write(conFoto ? 'f\n' : '\n');
      const s = await l;
      if (s) {
        const [xml, jpg] = s.split(' ');
        return armar(Buffer.from(xml || '', 'base64').toString('utf8'), jpg ? Buffer.from(jpg, 'base64') : null);
      }
      this.cerrar();
    }
    const [xml, png] = await Promise.all([
      adbBinario(this.adb, this.serial, ['exec-out', 'uiautomator', 'dump', '/dev/tty'], 15000),
      conFoto ? adbBinario(this.adb, this.serial, ['exec-out', 'screencap', '-p'], 10000) : null,
    ]);
    return armar(xml ? xml.toString('utf8') : '', png);
  }
  cerrar() { clearTimeout(this.ocio); const p = this.proc; this.proc = null; if (p) { try { p.stdin.end(); p.kill(); } catch {} } }
}

module.exports = { Lector, SEGUIR, cargando, esVideo, pregunta, terminar, paraTelefono, parsear, analizar };
