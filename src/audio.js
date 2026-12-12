// Vigila la salida de audio predeterminada de Windows mientras la TV está
// encendida. El emulador se queda mudo si la salida cambia (bocinas → TV por
// HDMI, etc.) y solo lo arregla reiniciar la TV, así que avisamos.
'use strict';
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Solo lee el identificador de la salida predeterminada cada 3 s (Core Audio).
const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int NotImpl1(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int NotImpl1(); int NotImpl2(); int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public static class SalidaAudio {
  public static string Actual() {
    try { var e = (IMMDeviceEnumerator)new MMDeviceEnumerator(); IMMDevice d;
      if (e.GetDefaultAudioEndpoint(0, 1, out d) != 0 || d == null) return "ninguna";
      string id; d.GetId(out id); return id; } catch { return "error"; }
  }
}
"@
while ($true) { [Console]::Out.WriteLine([SalidaAudio]::Actual()); [Console]::Out.Flush(); Start-Sleep -Seconds 3 }
`;

class VigiaAudio extends EventEmitter {
  constructor() { super(); this.proc = null; this.inicial = null; this.cambio = false; }

  iniciar() {
    this.detener();
    this.inicial = null; this.cambio = false;
    const cod = Buffer.from(SCRIPT, 'utf16le').toString('base64');
    const p = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', cod], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.proc = p;
    let buf = '';
    p.stdout.on('data', c => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const id = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!id || id === 'error') continue;
        if (this.inicial === null) { this.inicial = id; continue; }
        const cambio = id !== this.inicial;
        if (cambio !== this.cambio) { this.cambio = cambio; this.emit('cambio', cambio); }
      }
      if (buf.length > 4096) buf = '';
    });
    p.on('exit', () => { if (this.proc === p) this.proc = null; });
  }

  detener() {
    if (this.proc) { try { this.proc.kill(); } catch {} this.proc = null; }
    if (this.cambio) { this.cambio = false; this.emit('cambio', false); }
  }
}

module.exports = { VigiaAudio };
