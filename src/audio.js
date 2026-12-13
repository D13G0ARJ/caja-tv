// Vigila el sonido mientras la TV está encendida. El emulador (controlador de
// audio antiguo de Windows) puede quedarse mudo para siempre: al cambiar la
// salida predeterminada (bocinas → TV por HDMI…) o, a veces, sin causa visible.
// Solo lo arregla reiniciar la TV, así que se detecta y se avisa.
'use strict';
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Cada segundo: identificador de la salida predeterminada y el nivel máximo
// (pico) que el emulador (qemu) está entregando a Windows en cualquier salida.
// Formato de cada línea: <id>|<pico>  (pico -1 = el emulador no tiene sesión de audio)
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection c); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection { int GetCount(out int n); int Item(int i, out IMMDevice d); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); int NotImpl2(); int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id); }
[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 { int A(); int B(); int GetSessionEnumerator(out IAudioSessionEnumerator e); }
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator { int GetCount(out int n); int GetSession(int i, out IAudioSessionControl2 s); }
[Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 { int GetState(out int s); int a1(); int a2(); int a3(); int a4(); int a5(); int a6(); int a7(); int a8(); int a9(); int a10(); int GetProcessId(out uint pid); }
[Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioMeterInformation { int GetPeakValue(out float p); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public static class SalidaAudio {
  public static string Actual() {
    try { var e = (IMMDeviceEnumerator)new MMDeviceEnumerator(); IMMDevice d;
      if (e.GetDefaultAudioEndpoint(0, 1, out d) != 0 || d == null) return "ninguna";
      string id; d.GetId(out id); return id; } catch { return "error"; }
  }
  public static float Pico(int[] pids) {
    float max = -1;
    try {
      var e = (IMMDeviceEnumerator)new MMDeviceEnumerator(); IMMDeviceCollection c; e.EnumAudioEndpoints(0, 1, out c); int n; c.GetCount(out n);
      for (int i = 0; i < n; i++) {
        IMMDevice d; c.Item(i, out d); Guid g = typeof(IAudioSessionManager2).GUID; object o;
        if (d.Activate(ref g, 23, IntPtr.Zero, out o) != 0) continue;
        IAudioSessionEnumerator se; ((IAudioSessionManager2)o).GetSessionEnumerator(out se); int k; se.GetCount(out k);
        for (int j = 0; j < k; j++) {
          IAudioSessionControl2 s; se.GetSession(j, out s); uint pid; s.GetProcessId(out pid);
          if (Array.IndexOf(pids, (int)pid) < 0) continue;
          float p = 0; try { ((IAudioMeterInformation)s).GetPeakValue(out p); } catch {}
          if (p > max) max = p;
        }
      }
    } catch {}
    return max;
  }
}
"@
$n = 0; $pids = @()
while ($true) {
  if ($n % 10 -eq 0) { $pids = [int[]]@([System.Diagnostics.Process]::GetProcessesByName('qemu-system-x86_64') | ForEach-Object { $_.Id }) }
  $n++
  $pk = if ($pids.Count) { [SalidaAudio]::Pico($pids) } else { -1 }
  [Console]::Out.WriteLine([SalidaAudio]::Actual() + '|' + $pk.ToString([Globalization.CultureInfo]::InvariantCulture)); [Console]::Out.Flush()
  Start-Sleep -Seconds 1
}
`;

// Segundos seguidos con el emulador entregando silencio absoluto antes de
// revisar si de verdad debería estar sonando algo (una película real nunca
// tiene 40 s de silencio digital exacto).
const SEG_SILENCIO = 40;

class VigiaAudio extends EventEmitter {
  // fija = la TV tiene su propia salida: los cambios de la predeterminada de Windows no le afectan
  constructor() { super(); this.proc = null; this.fija = false; this.reiniciarEstado(); }

  reiniciarEstado() {
    this.inicial = null; this.cambio = false;
    this.salidaCambio = false; this.mudo = false; this.silencio = 0; this.conSesion = false;
  }

  // cambio = hay que ofrecer "Recuperar sonido" (cambió la salida o el emulador quedó mudo)
  actualizar() {
    const c = this.salidaCambio || this.mudo;
    if (c !== this.cambio) { this.cambio = c; this.emit('cambio', c); }
  }

  // Lo llama el motor cuando confirma que Android sí está reproduciendo audio
  marcarMudo(m) { this.mudo = m; this.actualizar(); }

  iniciar() {
    this.detener();
    this.reiniciarEstado();
    const cod = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    const p = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', cod], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.proc = p;
    let buf = '';
    p.stdout.on('data', c => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        this.procesar(buf.slice(0, i)); buf = buf.slice(i + 1);
      }
      if (buf.length > 4096) buf = '';
    });
    p.on('exit', () => { if (this.proc === p) this.proc = null; });
  }

  // Una lectura por segundo: "<id de la salida>|<pico del emulador>"
  procesar(linea) {
    const [id, pk] = String(linea).trim().split('|');
    if (id && id !== 'error') {
      if (this.inicial === null) this.inicial = id;
      this.salidaCambio = !this.fija && id !== this.inicial;
    }
    const pico = parseFloat(pk);
    // El emulador abrió el audio en Windows: ya se le puede fijar la salida
    if (pico >= 0 && !this.conSesion) { this.conSesion = true; this.emit('sesion'); }
    if (pico > 0) {
      this.silencio = 0;
      if (this.mudo) this.mudo = false;
    } else if (pico === 0) {
      // Silencio exacto: se pregunta al motor al llegar al umbral y luego cada 30 s
      this.silencio++;
      if (this.silencio >= SEG_SILENCIO && (this.silencio - SEG_SILENCIO) % 30 === 0) this.emit('silencio', this.silencio);
    }
    this.actualizar();
  }

  detener() {
    if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; }
    this.salidaCambio = false; this.mudo = false; this.silencio = 0;
    this.actualizar();
  }
}

module.exports = { VigiaAudio };
