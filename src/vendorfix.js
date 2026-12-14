'use strict';
// Arreglo de una fuga del emulador de Google (imagen Android TV 16, rev 4).
//
// El "mapper" de memoria gráfica del emulador (/vendor/lib64/hw/mapper.ranchu.so,
// device/generic/goldfish hals/gralloc/mapper.cpp) recibe en lock() una "cerca"
// (acquireFence) que, según el contrato de Android (IMapper stable-c: "Ownership
// is passed to the callee"), debe cerrar. La espera con sync_wait() pero nunca
// la cierra. Las apps que pintan el video con la CPU (ANativeWindow_lock, como
// el reproductor de Flujo) pierden un descriptor por cuadro: a ~25 cuadros/s
// llegan al tope de 32768 en ~22 min y la imagen se congela. En un aparato real
// no pasa.
//
// Arreglo: la partición /vendor vive dentro de system.img (disco "super") y no
// está verificada por dm-verity. NO se toca la imagen de Google: se crea la capa
// propia del emulador (system.img.qcow2 en la carpeta del AVD, la que usa con
// -writable-system) y solo en ella se escriben 3 sitios del binario, todos
// comprobados byte a byte antes. Si algo no coincide (otra versión de la imagen)
// no se usa nada y la TV arranca como siempre.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const VERSION = 1;                  // cambia si cambia el parche
const BLK = 4096;
// Inicio de waitFenceFd() en mapper.ranchu.so (rev 4): push rbp; mov rbp,rsp;
// push r14; push rbx; mov ebx,edi; mov esi,5000; call sync_wait
const FIRMA = Buffer.from('554889e541565389fbbe88130000e8', 'hex');
const FIRMA_OFF = 0x5570;           // posiciones dentro del .so
const EPILOGO_OFF = 0x55db;         // pop rbx; pop r14; pop rbp; ret
const EPILOGO = Buffer.from('5b415e5dc3', 'hex');
const CUEVA_OFF = 0x98d0;           // relleno de ceros al final del segmento de código
const PLT_CLOSE = 0x9670;           // close@plt
const PH_CODIGO = 0x40 + 2 * 56;    // 3.er program header (PT_LOAD r-x)
const TAM_CODIGO = 0x58d0;

// En la imagen, ext4 guarda seguidos los bloques no vacíos del .so; su bloque
// 0x3000 es un hueco (ceros) y no ocupa sitio. La "región" son los 9 bloques
// guardados: .so 0x0-0x2fff → región 0x0-0x2fff; .so 0x4000-0x9fff → región
// 0x3000-0x8fff (desplazamiento .so - 0x1000).
const REGION_TAM = 0x9000;
const enRegion = soOff => (soOff >= 0x4000 ? soOff - 0x1000 : soOff);
const R = {
  elf: 0,
  func: enRegion(FIRMA_OFF),
  epilogo: enRegion(EPILOGO_OFF),
  cueva: enRegion(CUEVA_OFF),
  plt: enRegion(PLT_CLOSE),
};

function cueva() {
  // push rax; push rax; mov edi,ebx; call close; pop rax; pop rax;
  // pop rbx; pop r14; pop rbp; ret   (pila alineada a 16 antes del call;
  // eax, el valor de retorno, se conserva; ebx = el fd de la cerca)
  const b = Buffer.from('505089dfe80000000058585b415e5dc3', 'hex');
  b.writeInt32LE(PLT_CLOSE - (CUEVA_OFF + 4 + 5), 5);
  return b;
}
function saltoACueva() {
  const b = Buffer.alloc(5); b[0] = 0xe9;
  b.writeInt32LE(CUEVA_OFF - (EPILOGO_OFF + 5), 1);
  return b;
}

function verificar(reg, parcheada) {
  if (reg.length !== REGION_TAM) return 'región incompleta';
  if (reg.readUInt32BE(R.elf) !== 0x7f454c46) return 'sin ELF';
  if (!reg.subarray(R.func, R.func + FIRMA.length).equals(FIRMA)) return 'firma distinta';
  const tipo = reg.readUInt32LE(R.elf + PH_CODIGO), flags = reg.readUInt32LE(R.elf + PH_CODIGO + 4);
  const off = reg.readBigUInt64LE(R.elf + PH_CODIGO + 8), va = reg.readBigUInt64LE(R.elf + PH_CODIGO + 16);
  const fsz = reg.readBigUInt64LE(R.elf + PH_CODIGO + 32), msz = reg.readBigUInt64LE(R.elf + PH_CODIGO + 40);
  if (tipo !== 1 || flags !== 5 || off !== 0x4000n || va !== 0x4000n) return 'program header distinto';
  const tam = BigInt(parcheada ? TAM_CODIGO + 16 : TAM_CODIGO);
  if (fsz !== tam || msz !== tam) return 'tamaño de código distinto';
  if (reg[R.plt] !== 0xff || reg[R.plt + 1] !== 0x25) return 'close@plt distinto';
  if (parcheada) {
    if (!reg.subarray(R.epilogo, R.epilogo + 5).equals(saltoACueva())) return 'salto distinto';
    if (!reg.subarray(R.cueva, R.cueva + 16).equals(cueva())) return 'cueva distinta';
    return null;
  }
  if (!reg.subarray(R.epilogo, R.epilogo + 5).equals(EPILOGO)) return 'epílogo distinto';
  if (reg.subarray(R.cueva, R.cueva + 48).some(x => x !== 0)) return 'sin relleno libre';
  if (reg.subarray(R.cueva - 16, R.cueva).every(x => x === 0)) return 'fin de segmento inesperado';
  return null;
}

function parchear(reg) {
  saltoACueva().copy(reg, R.epilogo);
  cueva().copy(reg, R.cueva);
  reg.writeBigUInt64LE(BigInt(TAM_CODIGO + 16), R.elf + PH_CODIGO + 32);
  reg.writeBigUInt64LE(BigInt(TAM_CODIGO + 16), R.elf + PH_CODIGO + 40);
}

// Busca la firma en system.img (~8 GB) leyendo por trozos. Solo la primera vez.
function buscar(ruta) {
  const fd = fs.openSync(ruta, 'r');
  try {
    const TROZO = 64 << 20, buf = Buffer.alloc(TROZO + 64);
    const tam = fs.fstatSync(fd).size;
    const hallados = [];
    for (let pos = 0; pos < tam; pos += TROZO) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      const v = buf.subarray(0, n);
      for (let i = v.indexOf(FIRMA); i >= 0 && i < TROZO; i = v.indexOf(FIRMA, i + 1)) hallados.push(pos + i);
    }
    return hallados;
  } finally { fs.closeSync(fd); }
}

function leer(ruta, pos, tam) {
  const fd = fs.openSync(ruta, 'r');
  try { const b = Buffer.alloc(tam); const n = fs.readSync(fd, b, 0, tam, pos); return b.subarray(0, n); } finally { fs.closeSync(fd); }
}

function correr(exe, args) {
  return new Promise((res, rej) => execFile(exe, args, { windowsHide: true, timeout: 120000 },
    (e, so, se) => e ? rej(new Error(String(se || e.message).trim().split('\n').pop())) : res(String(so))));
}

// Deja lista la capa system.img.qcow2 con el arreglo. Devuelve:
//   { usar: true }  → arrancar con -writable-system (usa la capa)
//   { usar: false } → arrancar como siempre (sin capa)
async function prepararArreglo({ systemImg, avdDir, qemuImg, estadoJson, log = () => {} }) {
  const capa = path.join(avdDir, 'system.img.qcow2');
  const quitarCapa = () => { try { fs.rmSync(capa, { force: true }); } catch {} };
  const no = (estado, det) => { log(`ARREGLO_MAPPER ${estado}${det ? ' ' + det : ''}`); quitarCapa(); return { usar: false, estado }; };
  try {
    const st = fs.statSync(systemImg);
    const origen = `${st.size}:${Math.round(st.mtimeMs)}`;
    let est = {};
    try { est = JSON.parse(fs.readFileSync(estadoJson, 'utf8')); } catch {}
    if (est.version === VERSION && est.origen === origen && est.listo && fs.existsSync(capa) &&
        est.capaTam === fs.statSync(capa).size) {
      return { usar: true, estado: 'ya-aplicado' };
    }
    let pos = est.origen === origen && Number.isInteger(est.pos) ? est.pos : undefined;
    if (pos === undefined) {
      const h = buscar(systemImg);
      if (h.length !== 1) return no('sin-firma', String(h.length));
      pos = h[0] - R.func;
    }
    if (pos < 0 || pos % BLK) return no('desalineado');
    const reg = leer(systemImg, pos, REGION_TAM);
    const mal = verificar(reg, false);
    if (mal) return no('no-coincide', mal);
    parchear(reg);
    if (verificar(reg, true)) return no('error', 'verificación tras parchear');
    // Capa nueva y solo los 3 bloques que cambian. La capa de vendor.img la
    // vuelve a crear el emulador (una vieja podría apuntar a otro archivo).
    quitarCapa();
    try { fs.rmSync(path.join(avdDir, 'vendor.img.qcow2'), { force: true }); } catch {}
    await correr(qemuImg, ['create', '-q', '-f', 'qcow2', '-F', 'raw', '-b', systemImg, capa]);
    const tmp = path.join(path.dirname(estadoJson), 'arreglo-bloque.tmp');
    const bloques = [...new Set([R.elf, R.epilogo, R.cueva].map(r => r - (r % BLK)))];
    for (const b0 of bloques) {
      fs.writeFileSync(tmp, reg.subarray(b0, b0 + BLK));
      await correr(qemuImg, ['convert', '-n', '-f', 'raw', tmp, '--target-image-opts',
        `driver=raw,offset=${pos + b0},size=${BLK},file.driver=qcow2,file.file.filename=${capa}`]);
    }
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(estadoJson, JSON.stringify({ version: VERSION, origen, pos, listo: true, capaTam: fs.statSync(capa).size }));
    log('ARREGLO_MAPPER aplicado');
    return { usar: true, estado: 'aplicado' };
  } catch (e) {
    return no('error', e.message);
  }
}

// Para comprobar desde Android que el arreglo está activo.
const COMPROBAR = { archivo: '/vendor/lib64/hw/mapper.ranchu.so', off: EPILOGO_OFF, hex: saltoACueva().toString('hex') };

module.exports = { prepararArreglo, COMPROBAR, _interno: { verificar, parchear, R, cueva, saltoACueva, buscar, leer } };
