// Salida de audio fija para la TV. Windows permite que cada programa tenga su
// propia salida (Configuración → Sonido → Volumen de la aplicación y
// preferencias de dispositivo). Si el emulador queda fijado a una salida, que
// cambie la predeterminada de Windows (a mano, o porque lo hizo Discord u otra
// app) ya no le afecta: justo ese cambio es el que lo deja mudo.
// La preferencia se guarda por programa y Windows la aplica cuando el emulador
// abre el audio, así que rige desde el siguiente encendido de la TV.
'use strict';
const path = require('path');
const { spawn } = require('child_process');

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ID_OK = /^\{0\.0\.0\.00000000\}\.\{[0-9a-f-]{36}\}$/i;

function ps(script, timeout = 20000) {
  return new Promise(res => {
    const cod = Buffer.from(script, 'utf16le').toString('base64');
    const p = spawn(POWERSHELL, ['-NoProfile', '-NonInteractive', '-EncodedCommand', cod], { windowsHide: true });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeout);
    p.on('close', () => { clearTimeout(t); res(out.trim()); });
    p.on('error', () => { clearTimeout(t); res(''); });
  });
}

// Salidas de audio activas: [{ id, nombre }]
async function listarSalidas() {
  const out = await ps(`
$ErrorActionPreference = 'SilentlyContinue'
$r = @()
Get-ChildItem 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render' | ForEach-Object {
  if ((Get-ItemProperty $_.PSPath).DeviceState -eq 1) {
    $p = Get-ItemProperty ($_.PSPath + '\\Properties')
    $r += [pscustomobject]@{ id = '{0.0.0.00000000}.' + $_.PSChildName; nombre = ($p.'{a45c254e-df1c-4efd-8020-67d146a850e0},2' + ' (' + $p.'{b3f8fa53-0004-438e-9003-51a46e139bfc},6' + ')') }
  }
}
ConvertTo-Json -InputObject @($r) -Compress
`);
  try { return JSON.parse(out).filter(s => ID_OK.test(s.id)); } catch { return []; }
}

// Fija (o con dev = '' devuelve a la predeterminada de Windows) la salida de
// los procesos qemu de nuestra copia del emulador. Windows solo lo acepta si
// el proceso ya abrió el audio: si no, responde 'sin-sesion'.
async function fijarSalida(dirEmulador, dev) {
  if (dev && !ID_OK.test(dev)) return 'id-invalido';
  const dir = String(dirEmulador).replace(/'/g, "''");
  const out = await ps(`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[Guid("ab3d4648-e242-459f-b02f-541c70306324"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioPolicyConfigFactory {
  int i1(); int i2(); int i3();
  int a1(); int a2(); int a3(); int a4(); int a5(); int a6(); int a7(); int a8(); int a9(); int a10();
  int a11(); int a12(); int a13(); int a14(); int a15(); int a16(); int a17(); int a18(); int a19();
  [PreserveSig] int SetPersistedDefaultAudioEndpoint(uint pid, int flow, int role, IntPtr deviceId);
}
public static class Politica {
  [DllImport("combase.dll")] static extern int WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string s, int len, out IntPtr h);
  [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr h);
  [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr cls, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object f);
  public static int Fijar(uint pid, string dev) {
    IntPtr cls; string n = "Windows.Media.Internal.AudioPolicyConfig"; WindowsCreateString(n, n.Length, out cls);
    Guid iid = typeof(IAudioPolicyConfigFactory).GUID; object o;
    int hr = RoGetActivationFactory(cls, ref iid, out o); WindowsDeleteString(cls);
    if (hr != 0) return hr;
    var f = (IAudioPolicyConfigFactory)o; IntPtr h = IntPtr.Zero;
    if (dev.Length > 0) { string full = @"\\\\?\\SWD#MMDEVAPI#" + dev + "#{e6327cad-dcec-4949-ae8a-991e976a79d2}"; WindowsCreateString(full, full.Length, out h); }
    int r1 = f.SetPersistedDefaultAudioEndpoint(pid, 0, 1, h);
    int r2 = f.SetPersistedDefaultAudioEndpoint(pid, 0, 0, h);
    if (h != IntPtr.Zero) WindowsDeleteString(h);
    return r1 != 0 ? r1 : r2;
  }
}
"@
$ok = 0; $sin = 0
Get-Process qemu-system-x86_64 -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '${dir}*' } | ForEach-Object {
  if ([Politica]::Fijar([uint32]$_.Id, '${dev || ''}') -eq 0) { $ok++ } else { $sin++ }
}
if ($ok) { 'ok' } elseif ($sin) { 'sin-sesion' } else { 'sin-tv' }
`);
  return out || 'error';
}

module.exports = { listarSalidas, fijarSalida };
