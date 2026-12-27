'use strict';
const $ = s => document.querySelector(s);
const C = window.caja;
let fase = 'apagada';
let bloqueos = 0;
let ocupado = false;

function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.className = 'toast'; }, err ? 6000 : 3200);
}

function pintarFase(f, detalle) {
  fase = f;
  const chip = $('#chip'), pw = $('#power');
  chip.className = 'chip' + (f === 'lista' ? ' on' : (f === 'encendiendo' || f === 'apagando') ? ' busy' : '');
  pw.className = 'power' + (f === 'lista' ? ' on' : (f === 'encendiendo' || f === 'apagando') ? ' busy' : '');
  const txt = { apagada: 'Apagada', encendiendo: 'Encendiendo…', lista: 'Encendida', apagando: 'Apagando…' }[f];
  chip.querySelector('span').textContent = txt;
  const T = {
    apagada: ['La TV está apagada', 'Enciéndela para ver tus apps. La ventana de la TV se abre aparte; puedes usar las flechas del teclado o el control del teléfono.'],
    encendiendo: ['Encendiendo…', detalle || 'La primera vez tarda un par de minutos; después, unos segundos.'],
    lista: ['La TV está encendida', 'Usa la ventana de la TV con las flechas, Enter y Esc, o el control del teléfono.'],
    apagando: ['Apagando…', 'Guardando el estado para que la próxima vez arranque rápido.'],
  }[f];
  $('#heroT').textContent = T[0]; $('#heroP').textContent = T[1];
  document.querySelectorAll('[data-need-on]').forEach(b => { b.disabled = f !== 'lista'; });
  $('#btnProbar').disabled = f !== 'lista';
}

function inicial(nombre) { return (nombre || '?').trim().charAt(0).toUpperCase(); }

async function pintarApps() {
  const e = await C.estado();
  const ul = $('#apps'); ul.innerHTML = '';
  pintarAlEncender(e.apps).catch(() => {});
  if (!e.apps.length) {
    const li = document.createElement('li'); li.className = 'vacio';
    li.textContent = 'Todavía no hay apps. Instala un APK para empezar.';
    ul.appendChild(li); return;
  }
  for (const a of e.apps) {
    const li = document.createElement('li');
    li.innerHTML = `<div class="ico"></div><div class="meta"><b></b><span></span></div>
      <button class="btn small" data-need-on>Abrir</button><button class="btn small ghost">Quitar</button>`;
    li.querySelector('.ico').textContent = inicial(a.nombre);
    li.querySelector('b').textContent = a.nombre;
    li.querySelector('span').textContent = [a.version && 'v' + a.version, a.tv ? 'para TV' : 'para móvil'].filter(Boolean).join(' · ');
    const [bA, bQ] = li.querySelectorAll('button');
    bA.disabled = fase !== 'lista';
    bA.onclick = async () => { try { await C.abrir(a.pkg); toast('Abriendo ' + a.nombre + ' en la TV'); } catch (err) { toast(err.message, true); } };
    bQ.onclick = async () => {
      if (!confirm(`¿Quitar ${a.nombre} de la caja?`)) return;
      try { await C.quitar(a.pkg); pintarApps(); toast(a.nombre + ' eliminada'); } catch (err) { toast(err.message, true); }
    };
    ul.appendChild(li);
  }
}

async function instalar(ruta) {
  if (!ruta) return;
  if (!/\.apk$/i.test(ruta)) return toast('Ese archivo no es un .apk', true);
  const box = $('#apkInfo');
  try {
    const info = await C.infoApk(ruta);
    box.classList.remove('hidden');
    box.innerHTML = `<b></b><br>Paquete: <span class="p"></span><br>SHA-256: <span class="h"></span>`;
    const titulo = i => `${i.nombre} ${i.version ? 'v' + i.version : ''} ${i.tv === true ? '(versión TV)' : i.tv === false ? '(versión móvil)' : ''}`;
    box.querySelector('b').textContent = titulo(info);
    box.querySelector('.p').textContent = info.pkg || 'desconocido';
    box.querySelector('.h').textContent = info.sha256;
    if (fase !== 'lista') { toast('Enciende la TV y vuelve a soltar el APK para instalarlo.'); return; }
    toast('Instalando ' + info.nombre + ' dentro de la caja…');
    const r = await C.instalar(ruta);
    box.querySelector('b').textContent = titulo(r);
    box.querySelector('.p').textContent = r.pkg || 'desconocido';
    toast(r.nombre + ' instalada');
    await pintarApps();
    if (r.pkg && confirm(`${r.nombre} quedó instalada. ¿Abrirla ahora en la TV?`)) await C.abrir(r.pkg);
  } catch (err) { toast(err.message, true); }
}

async function power() {
  if (ocupado) return;
  ocupado = true;
  try {
    if (fase === 'lista') await C.apagar();
    else if (fase === 'apagada') {
      if (!$('#btnFw').dataset.on && !$('#btnFw').classList.contains('hidden') &&
        !confirm('El blindaje UDP no está activo: una app podría mandar paquetes UDP a otros equipos de tu red.\n\nRecomendado: pulsa "Cancelar" y luego "Activar blindaje UDP".\n\n¿Encender igual?')) return;
      const r = await C.encender(); if (r && r.aviso) toast(r.aviso, true); else toast('TV lista'); pintarApps(); }
  } catch (err) { toast(err.message, true); }
  finally { ocupado = false; }
}

async function probar() {
  const ul = $('#checks');
  ul.innerHTML = '<li class="wait">Probando desde dentro del Android… (unos 30 s)</li>';
  $('#btnProbar').disabled = true;
  try {
    const r = await C.probar();
    ul.innerHTML = '';
    for (const it of r.items) {
      const li = document.createElement('li');
      li.className = it.ok ? 'ok' : it.aviso ? 'warn' : 'bad';
      li.textContent = it.t + (it.ok || it.aviso ? '' : ' — FALLÓ' + (it.d ? ': ' + it.d : ''));
      ul.appendChild(li);
    }
    toast(r.ok ? 'Aislamiento verificado' + (r.items.some(i => i.aviso) ? ' (con un aviso)' : '') : 'Ojo: alguna prueba falló', !r.ok);
  } catch (err) { ul.innerHTML = ''; toast(err.message, true); }
  finally { $('#btnProbar').disabled = fase !== 'lista'; }
}

async function pintarBlindaje() {
  const li = $('#liUdp'), b = $('#btnFw');
  try {
    const s = await C.blindaje();
    b.classList.remove('hidden');
    if (s.activo) {
      li.className = 'ok';
      li.textContent = 'Blindaje UDP activo: el firewall corta el UDP hacia tu red de casa (el de esta PC hacia sí misma no lo puede filtrar)';
      b.textContent = 'Quitar blindaje'; b.className = 'btn small ghost'; b.dataset.on = '1';
    } else {
      li.className = 'bad';
      li.textContent = 'Blindaje UDP sin activar: el UDP (no el TCP) todavía puede tocar tu PC y tu red';
      b.textContent = 'Activar blindaje UDP'; b.className = 'btn small'; b.dataset.on = '';
    }
  } catch (err) { li.className = 'bad'; li.textContent = 'No pude revisar el blindaje: ' + err.message; }
}

$('#btnFw').onclick = async () => {
  if (fase !== 'apagada') return toast('Apaga la TV primero.', true);
  const on = $('#btnFw').dataset.on === '1';
  if (!on && !confirm('Windows te pedirá permiso de administrador una sola vez para crear reglas de firewall que SOLO afectan a Caja TV. ¿Seguir?')) return;
  $('#btnFw').disabled = true;
  try {
    if (on) await C.quitarBlindaje(); else await C.activarBlindaje();
    toast(on ? 'Blindaje quitado' : 'Blindaje UDP activado. Enciende la TV y pulsa "Probar ahora" para verificarlo.');
  } catch (err) { toast(err.message, true); }
  finally { $('#btnFw').disabled = false; pintarBlindaje(); }
};

async function setup() {
  $('#btnSetup').disabled = true;
  $('#setupMsg').textContent = 'Conectando…';
  try {
    await C.preparar();
    $('#setup').classList.add('hidden');
    toast('Listo. Ya puedes encender la TV.');
  } catch (err) {
    $('#setupMsg').textContent = err.message;
    $('#btnSetup').disabled = false;
  }
}

C.on('fase', f => { pintarFase(f.fase, f.detalle); if (f.fase !== 'lista') $('#btnFull span').textContent = 'Pantalla completa'; if (f.fase === 'lista' || f.fase === 'apagada') pintarApps(); });
C.on('bloqueo', () => { bloqueos++; $('#bloqueos').textContent = 'Intentos bloqueados en esta sesión: ' + bloqueos; });
C.on('progreso', p => {
  if (p.etapa === 'descarga') {
    const pct = Math.min(100, (p.hecho / p.total) * 100);
    $('#barFill').style.width = pct.toFixed(1) + '%';
    $('#setupMsg').textContent = `Descargando… ${(p.hecho / 1048576).toFixed(0)} de ${(p.total / 1048576).toFixed(0)} MB`;
  } else if (p.etapa === 'extraer') {
    $('#barFill').style.width = '100%';
    $('#setupMsg').textContent = 'Verificado. Preparando el sistema…';
  }
});

$('#power').onclick = power;
$('#btnFull').onclick = async () => {
  try { const e = await C.pantallaCompleta(); if (e === 'sin-ventana') toast('No encuentro la ventana de la TV', true); }
  catch (err) { toast(err.message, true); }
};
C.on('pantalla', e => { $('#btnFull span').textContent = e === 'completa' ? 'Salir de pantalla completa' : 'Pantalla completa'; });
$('#btnApk').onclick = async () => { const f = await C.elegirApk(); if (f) instalar(f); };
$('#btnProbar').onclick = probar;
$('#btnSetup').onclick = setup;
$('#btnReset').onclick = async () => {
  if (!confirm('Esto borra TODAS las apps y datos que hay dentro de la caja y la deja como nueva. ¿Seguir?')) return;
  try { await C.restablecer(); await pintarApps(); toast('Caja restablecida. El próximo encendido será como nuevo.'); } catch (err) { toast(err.message, true); }
};

const drop = $('#drop');
['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); if (ev === 'drop' || e.target === document.documentElement) drop.classList.remove('over'); }));
document.addEventListener('drop', e => {
  const f = e.dataTransfer.files[0];
  if (f) instalar(C.rutaDe(f));
});

(async () => {
  const e = await C.estado();
  pintarFase(e.fase);
  pintarAudio(e.audioCambio);
  pintarDormir(e.dormirA);
  if (!e.sdk) toast('No encuentro el emulador de Android en esta PC.', true);
  else if (!e.imagen) $('#setup').classList.remove('hidden');
  pintarApps();
  pintarBlindaje();
  try {
    const c = await C.control();
    if (c.url) { $('#qr').src = c.qr; $('#url').textContent = c.url; }
    else $('#url').textContent = c.error || 'Control no disponible';
  } catch (err) { $('#url').textContent = err.message; }
})();

function pintarAudio(c) { $('#avisoAudio').classList.toggle('hidden', !c); }
C.on('audio', pintarAudio);
$('#btnSonido').onclick = async () => {
  $('#btnSonido').disabled = true;
  try { toast('Reiniciando la TV para recuperar el sonido…'); await C.reiniciar(); toast('TV lista, con sonido'); pintarApps(); }
  catch (err) { toast(err.message, true); }
  finally { $('#btnSonido').disabled = false; }
};

$('#btnCodigo').onclick = async () => {
  if (!confirm('¿Crear un código nuevo? Tendrás que volver a escanear el QR en el teléfono.')) return;
  try {
    await C.nuevoCodigo();
    const c = await C.control();
    if (c.url) { $('#qr').src = c.qr; $('#url').textContent = c.url; toast('Código nuevo listo: escanea el QR otra vez'); }
  } catch (err) { toast(err.message, true); }
};

// ---------- salida de audio fija de la TV ----------
async function pintarSalidas() {
  const sel = $('#salida');
  try {
    const { lista, actual } = await C.salidas();
    while (sel.options.length > 1) sel.remove(1);
    for (const s of lista) { const o = document.createElement('option'); o.value = s.id; o.textContent = s.nombre; sel.appendChild(o); }
    // Si la elegida ya no está conectada, se muestra como aviso sin cambiar la elección guardada
    if (actual && !lista.some(s => s.id === actual)) {
      const o = document.createElement('option'); o.value = actual; o.textContent = 'Salida elegida (no conectada ahora)'; sel.appendChild(o);
    }
    sel.value = actual || '';
  } catch (err) { toast(err.message, true); }
}
$('#salida').onchange = async e => {
  const sel = e.target; sel.disabled = true;
  try {
    await C.elegirSalida(sel.value);
    toast(sel.value ? 'Listo: la TV sonará siempre por esa salida (desde el próximo encendido)' : 'Listo: la TV usará la salida predeterminada de Windows (desde el próximo encendido)');
  } catch (err) { toast(err.message, true); pintarSalidas(); }
  finally { sel.disabled = false; }
};
pintarSalidas();

// ---------- al encender: app y pantalla completa ----------
async function pintarAlEncender(apps) {
  const sel = $('#alApp'), c = await C.alEncender();
  while (sel.options.length > 1) sel.remove(1);
  for (const a of apps) if (a.pkg) { const o = document.createElement('option'); o.value = a.pkg; o.textContent = 'Abrir ' + a.nombre; sel.appendChild(o); }
  sel.value = apps.some(a => a.pkg === c.app) ? c.app : '';
  $('#alFull').checked = c.completa;
}
$('#alApp').onchange = $('#alFull').onchange = async () => {
  try { await C.elegirAlEncender({ app: $('#alApp').value, completa: $('#alFull').checked }); toast('Guardado: se aplica en el próximo encendido'); }
  catch (err) { toast(err.message, true); }
};

// ---------- temporizador para dormir (se pone desde el teléfono) ----------
let dormirA = 0;
function pintarDormir(t) {
  if (t !== undefined) dormirA = t;
  $('#dormir').classList.toggle('hidden', !dormirA);
  if (dormirA) $('#dormir span').textContent = `Se apaga sola en ${Math.max(1, Math.ceil((dormirA - Date.now()) / 60000))} min.`;
}
C.on('dormir', pintarDormir);
setInterval(() => pintarDormir(), 15000);
$('#btnDormir').onclick = () => C.dormir(0).catch(err => toast(err.message, true));
