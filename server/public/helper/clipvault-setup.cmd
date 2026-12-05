<# : Clipvault laptop helper for Windows. Double-click this file to install (or run: clipvault-setup.cmd uninstall)
@echo off
set "CV_SELF=%~f0"
set "CV_MODE=%~1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText($env:CV_SELF)))"
echo.
pause
exit /b
#>
# ---------------------------------------------------------------------------------------------
# The lines above are for Windows' command prompt; PowerShell reads them as a comment.
# Started as a script block (not as a .ps1 file), so PC script policies that block .ps1 files
# do not stop it. Modes (env CV_MODE): '' = install, 'uninstall', 'run' = the background sync.
# Two-way TEXT clipboard sync with Clipvault. Needs Tailscale on.
# ---------------------------------------------------------------------------------------------
$Url     = if ($env:CLIPVAULT_URL) { $env:CLIPVAULT_URL.TrimEnd('/') } else { 'http://127.0.0.1:8080' }
$Dir     = Join-Path $env:LOCALAPPDATA 'Clipvault'
$Copy    = Join-Path $Dir 'clipvault-sync.ps1'
$PidFile = Join-Path $Dir 'sync.pid'
$LogFile = Join-Path $Dir 'sync.log'
$DevFile = Join-Path $Dir 'device.txt'
$Startup = [Environment]::GetFolderPath('Startup')
$Starter = Join-Path $Startup 'Clipvault sync.cmd'
$Mode    = "$env:CV_MODE".Trim().ToLower()

function Log($msg) {
  try {
    if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 200KB) { Remove-Item $LogFile -Force }
    Add-Content -Path $LogFile -Value ("{0:yyyy-MM-dd HH:mm:ss}  {1}" -f (Get-Date), $msg)
  } catch {}
}
function Stop-Running {
  if (Test-Path $PidFile) {
    $old = Get-Content $PidFile -ErrorAction SilentlyContinue
    if ($old) { Stop-Process -Id ([int]$old) -Force -ErrorAction SilentlyContinue }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  }
}
function Start-Background {
  $env:CV_MODE = 'run'; $env:CV_SELF = $Copy
  Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command',
    '& ([scriptblock]::Create([IO.File]::ReadAllText($env:CV_SELF)))')
  $env:CV_MODE = ''
}

# ------------------------------------------------------------------ uninstall
if ($Mode -eq 'uninstall') {
  Stop-Running
  Remove-Item $Starter -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $Startup 'Clipvault sync.lnk') -Force -ErrorAction SilentlyContinue
  Remove-Item $Dir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host 'Clipvault sync has been removed from this PC.' -ForegroundColor Green
  return
}

# ------------------------------------------------------------------ install
if ($Mode -ne 'run') {
  try {
    Write-Host 'Installing Clipvault sync...'
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
    [IO.File]::WriteAllText($Copy, [IO.File]::ReadAllText($env:CV_SELF))
    if (-not (Test-Path $DevFile)) { [IO.File]::WriteAllText($DevFile, $env:COMPUTERNAME) }
    # Start with Windows: a tiny .cmd in the Startup folder (no shortcuts or COM objects needed)
    $lines = @(
      '@echo off',
      'set "CV_MODE=run"',
      'set "CV_SELF=%LOCALAPPDATA%\Clipvault\clipvault-sync.ps1"',
      'start "" /min powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText($env:CV_SELF)))"'
    )
    [IO.File]::WriteAllText($Starter, ($lines -join "`r`n") + "`r`n")
    Remove-Item (Join-Path $Startup 'Clipvault sync.lnk') -Force -ErrorAction SilentlyContinue
    Stop-Running
    Start-Background
    Start-Sleep -Seconds 3
    $ok = (Test-Path $PidFile) -and (Get-Process -Id ([int](Get-Content $PidFile)) -ErrorAction SilentlyContinue)
    try { $reach = (Invoke-WebRequest -Uri "$Url/healthz" -UseBasicParsing -TimeoutSec 8).Content -eq 'ok' } catch { $reach = $false }
    Write-Host ''
    if ($ok) { Write-Host "Done. Clipvault sync is running in the background as '$(Get-Content $DevFile)'." -ForegroundColor Green }
    else { Write-Host "Installed, but the background sync did not start. Details: $LogFile" -ForegroundColor Yellow }
    if (-not $reach) { Write-Host 'Note: Clipvault is not reachable right now. Turn on Tailscale; the sync connects by itself.' -ForegroundColor Yellow }
    Write-Host 'It starts by itself every time you log in. You can close this window.'
    Write-Host "To remove it later, run this file again from a command prompt with:  uninstall"
  } catch {
    Write-Host ''
    Write-Host "Install failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Please send a screenshot of this window.'
  }
  return
}

# ------------------------------------------------------------------ run (background sync)
Stop-Running
[IO.File]::WriteAllText($PidFile, "$PID")
$Device = if (Test-Path $DevFile) { (Get-Content $DevFile -Raw).Trim() } else { $env:COMPUTERNAME }
if (-not $Device) { $Device = $env:COMPUTERNAME }
$ProgressPreference = 'SilentlyContinue'
$headers = @{ 'X-Clipvault' = '1'; 'X-Device' = [Uri]::EscapeDataString($Device) }
function Get-LatestId { try { return [string](Invoke-WebRequest -Uri "$Url/api/clips/latest.id" -UseBasicParsing -TimeoutSec 10).Content } catch { return $null } }
function Get-Clip { try { return Get-Clipboard -Raw -ErrorAction Stop } catch { return $null } }
function Norm($t) { if ($t) { return ($t -replace "`r`n", "`n").Trim() } return '' }

Log "started as '$Device' (PID $PID)"
$last = Get-Clip
$lastId = Get-LatestId
$tick = 0; $lastError = ''; $got = ''
while ($true) {
  Start-Sleep -Seconds 1
  try {
    $now = Get-Clip
    if ($now -and $now -ne $last) {
      $last = $now
      # never send back what just came in from another device (Windows may reformat it)
      if ((Norm $now) -ne $got -and $now.Length -le 2000000) {
        $bytes = [Text.Encoding]::UTF8.GetBytes($now)
        Invoke-RestMethod -Method Post -Uri "$Url/api/clips" -Headers $headers -ContentType 'text/plain; charset=utf-8' -Body $bytes -TimeoutSec 15 | Out-Null
        $lastId = Get-LatestId
      }
    }
    $tick++
    if ($tick % 2 -eq 0) {
      $info = Get-LatestId
      if ($info -and $info -ne $lastId) {
        $lastId = $info
        $parts = $info -split "`t"
        if ($parts.Count -ge 3 -and $parts[2] -eq 'text' -and $parts[1] -ne $Device) {
          $resp = Invoke-WebRequest -Uri "$Url/api/clips/latest.txt" -UseBasicParsing -TimeoutSec 15
          $ms = New-Object System.IO.MemoryStream
          $resp.RawContentStream.CopyTo($ms)
          $text = [Text.Encoding]::UTF8.GetString($ms.ToArray())
          if ($text) { $got = Norm $text; Set-Clipboard -Value $text; $last = Get-Clip }
        }
      }
    }
    $lastError = ''
  } catch {
    $msg = $_.Exception.Message
    if ($msg -ne $lastError) { Log "error: $msg"; $lastError = $msg }
    Start-Sleep -Seconds 3
  }
}
