// "Seguir viendo": recuerda lo que se puso desde el teléfono y vuelve a abrirlo
// buscándolo en la app de la TV, como lo haría una persona. Se guarda solo en
// esta PC (viendo.json). Ajustado a los nombres que usa Flujo.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SEGUIR, cargando, esVideo, pregunta } = require('./explorar');

const MAX = 20;
const normal = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const boton = (r, re) => r && r.bloques.find(b => b.tipo === 'boton' && re.test(b.s));
const tarjeta = (r, titulo) => r && r.bloques.find(b => b.tipo === 'tarjeta' && normal(b.s) === normal(titulo));
const PLAY = /^play$/i;

// Lo que se escribe en el buscador. Primero el título completo: «X» y «X (Castellano)»
// son fichas distintas y, buscando solo «X», la app no muestra la otra. Si no
// aparece, el tramo más largo sin símbolos.
function consultas(titulo) {
  const t = normal(titulo), corto = t.replace(/\(.*?\)/g, ' ').split(/[^A-Z0-9 ]+/).map(s => s.trim()).sort((a, b) => b.length - a.length)[0];
  return [...new Set([t.replace(/[^\x20-\x7e]+/g, ' ').replace(/ +/g, ' ').trim(), corto])].filter(Boolean);
}

// La búsqueda de «q» ya terminó (con o sin lo que se quería)
const buscado = (r, q) => !cargando(r) && r.bloques.some(b => b.tipo === 'campo' && normal(b.s) === q) && r.bloques.some(b => /^(search results|resultados)/i.test(b.s));

class Viendo {
  constructor(archivo) { this.archivo = archivo; }
  leer() { try { const l = JSON.parse(fs.readFileSync(this.archivo, 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } }
  escribir(l) {
    fs.mkdirSync(path.dirname(this.archivo), { recursive: true });
    fs.writeFileSync(this.archivo + '.tmp', JSON.stringify(l));
    fs.renameSync(this.archivo + '.tmp', this.archivo);
  }
  guardar({ titulo, img, episodio, paquete }) {
    const id = crypto.createHash('sha1').update(paquete + '|' + normal(titulo)).digest('hex').slice(0, 12);
    const l = this.leer(), antes = l.find(x => x.id === id);
    this.escribir([{ id, titulo, img: img || (antes && antes.img) || '', episodio: episodio || '', paquete, fecha: new Date().toISOString() }, ...l.filter(x => x.id !== id)].slice(0, MAX));
  }
  quitar(id) { this.escribir(this.leer().filter(x => x.id !== id)); }
  paraTelefono() { return this.leer().map(({ id, titulo, img, episodio }) => ({ id, titulo, img, episodio })); }
}

// Lleva la TV hasta el título y lo pone. Cada paso lee la pantalla: si algo no
// está donde se espera, se detiene y lo dice en vez de pulsar a ciegas.
async function retomar(motor, item) {
  const no = error => ({ error });
  let r = await motor.explorar();
  if (!r) return no('No pude leer la pantalla de la TV.');
  const enCasa = x => x.paquete === item.paquete && (boton(x, /^(Buscar|OK|PLAY)$/i) || tarjeta(x, 'SERIE') || x.bloques.some(b => b.tipo === 'campo'));
  // Recién abierta, la app enseña su portada vacía: «Atrás» la cerraría
  if (r.paquete === item.paquete && !r.bloques.length) r = await motor.esperarQue(x => x.bloques.length, 3000);
  for (let i = 0, abierta = 0; i < 9; i++) {
    if (!r) return no('No pude leer la pantalla de la TV.');
    if (r.paquete !== item.paquete) {
      if (abierta++ > 1) break;
      await motor.abrirApp(item.paquete);
      // Si ya estaba abierta vuelve a donde quedó, quizá a un video, y no a su inicio
      r = await motor.esperarQue(enCasa, abierta === 1 ? 9000 : 20000);
      continue;
    }
    if (pregunta(r)) { // no se quita con «Atrás», y cancelarla podría perder el minuto
      const s = boton(r, SEGUIR);
      await motor.abrir(s.x, s.y); await motor.atras(); r = await motor.explorar();
      continue;
    }
    const campo = r.bloques.find(b => b.tipo === 'campo');
    const titulo = (r.bloques.find(b => b.tipo === 'titulo') || {}).s;
    if (boton(r, PLAY) && normal(titulo) === normal(item.titulo)) return ponerFicha(motor, r, item);
    if (campo) {
      let b = null;
      for (const q of consultas(item.titulo)) {
        await motor.escribirEn(campo.x, campo.y, q);
        // Recién encendida, la primera búsqueda puede tardar bastante
        await motor.esperarQue(x => tarjeta(x, item.titulo) || buscado(x, q), 15000);
        b = await motor.buscarTarjeta(item.titulo, ['down'], 3);
        if (b) break;
      }
      if (!b) return no('Ya no encuentro «' + item.titulo + '» en la app.');
      await motor.abrir(b.x, b.y);
      r = await motor.esperarQue(x => boton(x, PLAY), 6000);
      return r && boton(r, PLAY) ? ponerFicha(motor, r, item) : no('No pude abrir la ficha.');
    }
    const siguiente = boton(r, /^Buscar$/) || (!esVideo(r) && boton(r, /^OK$/i)) || tarjeta(r, 'SERIE');
    if (siguiente) {
      await motor.abrir(siguiente.x, siguiente.y);
      r = await motor.esperarQue(x => x.bloques.some(b => b.tipo === 'campo') || boton(x, /^Buscar$/) || tarjeta(x, 'SERIE'), 6000);
    } else { await motor.atras(); r = await motor.explorar(); }
  }
  return no('No llegué al buscador de la app. Vuelve a su inicio e inténtalo otra vez.');
}
// La app recuerda el minuto y, según la conexión, tarda unos segundos en preguntar
// si sigue desde ahí: que siga. No hace esperar al teléfono.
async function seguirDesdeAhi(motor) {
  const q = await motor.esperarQue(x => pregunta(x) || x.bloques.some(b => PLAY.test(b.s)) && !motor.porAnotar, 12000);
  const s = q && pregunta(q) && boton(q, SEGUIR);
  if (s) await motor.abrir(s.x, s.y);
}
async function ponerFicha(motor, r, item) {
  await motor.verPantalla(); // guarda el póster de la ficha
  // Al volver a encender, el PLAY de la app puede empezar por el primer episodio:
  // se pulsa el que se estaba viendo, abriendo antes su grupo (1-8, 9-16…) si hace falta
  const n = Number(item.episodio), es = b => b.tipo === 'boton' && /^\d+$/.test(b.s) && Number(b.s) === n;
  let b = n ? r.bloques.find(es) : null;
  const grupo = n && !b && r.bloques.find(x => { const m = x.tipo === 'boton' && /^(\d+)\s*-\s*(\d+)$/.exec(x.s); return m && n >= Math.min(m[1], m[2]) && n <= Math.max(m[1], m[2]); });
  if (grupo) {
    await motor.abrir(grupo.x, grupo.y);
    r = await motor.esperarQue(x => x.bloques.some(es), 4000) || r;
    b = r.bloques.find(es);
  }
  if (n && !b) return { error: 'Abrí la ficha, pero no encuentro el episodio ' + n + '. Toca Actualizar para elegirlo.' };
  b = b || boton(r, PLAY);
  const p = await motor.abrir(b.x, b.y);
  seguirDesdeAhi(motor).catch(() => {});
  return { pantalla: p };
}

module.exports = { Viendo, retomar, normal, tarjeta, boton, PLAY, consultas };
