// "Explorar": lee la pantalla de la TV (accesibilidad de Android + una captura)
// y la convierte en carátulas, botones y textos para mostrarlos en el teléfono.
// No habla con los servidores de ninguna app: solo ve lo que ya está en la TV.
'use strict';
const { execFile } = require('child_process');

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
  // Sin carátulas ni ficha (video, juegos u otra app): se manda la pantalla entera, tocable
  if (!r.bloques.some(b => b.img) && !r.bloques.some(b => b.tipo === 'campo')) r.vista = aUrl(img.resize({ width: 800, quality: 'good' }).toJPEG(62));
}

// ---------- todo junto ----------
async function leerPantalla(adb, serial) {
  const [xml, png] = await Promise.all([
    adbBinario(adb, serial, ['exec-out', 'uiautomator', 'dump', '/dev/tty'], 15000),
    adbBinario(adb, serial, ['exec-out', 'screencap', '-p'], 10000),
  ]);
  const s = xml ? xml.toString('utf8') : '';
  // Con un video en pantalla Android no llega a "quedarse quieto" y no hay árbol
  const r = s.includes('<hierarchy') ? analizar(parsear(s)) : { W: 1920, H: 1080, paquete: '', lista: null, bloques: [] };
  ponerImagenes(r, png);
  for (const b of r.bloques) { delete b.r; delete b.ri; }
  return r;
}

module.exports = { leerPantalla, parsear, analizar };
