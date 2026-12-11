# Pantalla completa para la ventana del emulador (Caja TV).
# Uso: ventana.ps1 -Pid <pid de qemu> -Modo completa|normal|alternar|estado -Estado <archivo json>
param([int]$ProcId, [string]$Modo = 'alternar', [string]$Estado)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class CajaWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public struct RECT { public int L, T, R, B; }
  public static List<IntPtr> DeProceso(uint pid) {
    var l = new List<IntPtr>();
    EnumWindows((h, x) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) l.Add(h); return true; }, IntPtr.Zero);
    return l;
  }
  public static string Titulo(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, 256); return s.ToString(); }
}
'@
$GWL_STYLE = -16
$WS_CAPTION = 0x00C00000; $WS_THICKFRAME = 0x00040000
$TOPMOST = [IntPtr](-1); $NOTOPMOST = [IntPtr](-2)

if (-not $ProcId) {
  # Busca la ventana de la TV por su título y usa su proceso
  $script:hallado = 0
  [void][CajaWin]::EnumWindows({ param($h, $l)
    if ([CajaWin]::IsWindowVisible($h) -and ([CajaWin]::Titulo($h) -like 'Android Emulator - CajaTV*')) { $p = 0; [void][CajaWin]::GetWindowThreadProcessId($h, [ref]$p); $script:hallado = $p }
    return $true }, [IntPtr]::Zero)
  $ProcId = $script:hallado
  if (-not $ProcId) { Write-Output 'sin-ventana'; exit 0 }
}
$ventanas = [CajaWin]::DeProceso([uint32]$ProcId)
$tv = $null; $otras = @()
foreach ($h in $ventanas) {
  $r = New-Object CajaWin+RECT; [void][CajaWin]::GetWindowRect($h, [ref]$r)
  $area = ($r.R - $r.L) * ($r.B - $r.T)
  if ([CajaWin]::Titulo($h) -like 'Android Emulator - CajaTV*') { $tv = $h } else { $otras += $h }
}
if (-not $tv) { Write-Output 'sin-ventana'; exit 0 }

$guardado = $null
if ($Estado -and (Test-Path $Estado)) { $guardado = Get-Content $Estado -Raw | ConvertFrom-Json }
$enCompleta = [bool]($guardado -and $guardado.completa)
if ($Modo -eq 'estado') { Write-Output ($(if ($enCompleta) { 'completa' } else { 'normal' })); exit 0 }
if ($Modo -eq 'alternar') { $Modo = $(if ($enCompleta) { 'normal' } else { 'completa' }) }

if ($Modo -eq 'completa' -and -not $enCompleta) {
  $r = New-Object CajaWin+RECT; [void][CajaWin]::GetWindowRect($tv, [ref]$r)
  $estilo = [CajaWin]::GetWindowLong($tv, $GWL_STYLE)
  @{ completa = $true; estilo = $estilo; x = $r.L; y = $r.T; w = $r.R - $r.L; h = $r.B - $r.T; ocultas = @($otras | ForEach-Object { $_.ToInt64() }) } | ConvertTo-Json | Set-Content $Estado
  $pantalla = [System.Windows.Forms.Screen]::FromHandle($tv).Bounds
  foreach ($o in $otras) { [void][CajaWin]::ShowWindow($o, 0) }   # esconde la barra lateral
  [void][CajaWin]::SetWindowLong($tv, $GWL_STYLE, ($estilo -band (-bnot ($WS_CAPTION -bor $WS_THICKFRAME))))
  [void][CajaWin]::SetWindowPos($tv, $TOPMOST, $pantalla.X, $pantalla.Y, $pantalla.Width, $pantalla.Height, 0x0020 -bor 0x0040)
  [void][CajaWin]::SetForegroundWindow($tv)
  Write-Output 'completa'
}
elseif ($Modo -eq 'normal' -and $enCompleta) {
  [void][CajaWin]::SetWindowLong($tv, $GWL_STYLE, [int]$guardado.estilo)
  [void][CajaWin]::SetWindowPos($tv, $NOTOPMOST, [int]$guardado.x, [int]$guardado.y, [int]$guardado.w, [int]$guardado.h, 0x0020 -bor 0x0040)
  foreach ($o in @($guardado.ocultas)) { if ($o) { [void][CajaWin]::ShowWindow([IntPtr][int64]$o, 5) } }
  Remove-Item $Estado -ErrorAction SilentlyContinue
  Write-Output 'normal'
}
else { Write-Output $(if ($enCompleta) { 'completa' } else { 'normal' }) }
