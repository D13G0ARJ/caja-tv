# Pantalla completa para la ventana del emulador (Caja TV).
# Uso: ventana.ps1 -Pid <pid de qemu> -Modo completa|normal|alternar|estado|monitores|mover -Estado <archivo json>
#      -Monitor <\\.\DISPLAYn> -Esperar <segundos a que aparezca la ventana>
param([int]$ProcId, [string]$Modo = 'alternar', [string]$Estado, [string]$Monitor, [int]$Esperar = 0)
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

function Buscar-TV {
  $script:hTV = [IntPtr]::Zero
  [void][CajaWin]::EnumWindows({ param($h, $l)
    if ([CajaWin]::IsWindowVisible($h) -and ([CajaWin]::Titulo($h) -like 'Android Emulator - CajaTV*')) { $script:hTV = $h }
    return $true }, [IntPtr]::Zero)
  return $script:hTV
}
if ($Modo -eq 'monitores') {
  $h = Buscar-TV
  $actual = $(if ($h -ne [IntPtr]::Zero) { [System.Windows.Forms.Screen]::FromHandle($h).DeviceName } else { '' })
  $lista = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
    @{ id = $_.DeviceName; x = $_.Bounds.X; y = $_.Bounds.Y; w = $_.Bounds.Width; h = $_.Bounds.Height; principal = $_.Primary; actual = ($_.DeviceName -eq $actual) } })
  Write-Output (@{ lista = $lista } | ConvertTo-Json -Depth 4 -Compress); exit 0
}
if ($Modo -eq 'mover') {
  $destino = [System.Windows.Forms.Screen]::AllScreens | Where-Object { $_.DeviceName -eq $Monitor } | Select-Object -First 1
  if (-not $destino) { Write-Output 'sin-monitor'; exit 0 }
  $h = Buscar-TV; $fin = (Get-Date).AddSeconds($Esperar)
  while ($h -eq [IntPtr]::Zero -and (Get-Date) -lt $fin) { Start-Sleep -Milliseconds 500; $h = Buscar-TV }
  if ($h -eq [IntPtr]::Zero) { Write-Output 'sin-ventana'; exit 0 }
  if ($Esperar) { Start-Sleep -Milliseconds 1500 }   # el emulador se acomoda solo al abrir
  $b = $destino.Bounds; $a = $destino.WorkingArea
  $g = $null
  if ($Estado -and (Test-Path $Estado)) { $g = Get-Content $Estado -Raw | ConvertFrom-Json }
  $r = New-Object CajaWin+RECT; [void][CajaWin]::GetWindowRect($h, [ref]$r)
  $completa = [bool]($g -and $g.completa)
  $w = $(if ($completa) { [int]$g.w } else { $r.R - $r.L }); $alto = $(if ($completa) { [int]$g.h } else { $r.B - $r.T })
  $nx = $a.X + [Math]::Max(0, [int](($a.Width - $w) / 2)); $ny = $a.Y + [Math]::Max(0, [int](($a.Height - $alto) / 2))
  if ($completa) {
    # Al salir de pantalla completa la ventana queda en el monitor nuevo
    $g.x = $nx; $g.y = $ny; $g | ConvertTo-Json | Set-Content $Estado
    [void][CajaWin]::SetWindowPos($h, $TOPMOST, $b.X, $b.Y, $b.Width, $b.Height, 0x0040)
  }
  elseif ([System.Windows.Forms.Screen]::FromHandle($h).DeviceName -ne $Monitor) {
    [void][CajaWin]::SetWindowPos($h, [IntPtr]::Zero, $nx, $ny, 0, 0, 0x0001 -bor 0x0004 -bor 0x0010)
  }
  Write-Output 'movida'; exit 0
}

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
