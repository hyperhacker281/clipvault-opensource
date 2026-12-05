<# : Clipvault phone setup (one time). Plug the Android phone in by USB with USB debugging on, then double-click.
@echo off
set "CV_SELF=%~f0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText($env:CV_SELF)))"
echo.
pause
exit /b
#>
# ---------------------------------------------------------------------------------------------
# Lets the Clipvault Android app send what you copy by itself (Android 10+ blocks this by default).
# Downloads Google's adb tool to a temporary folder, grants two permissions to the Clipvault app
# only (read system logs to notice a copy, show over other apps to read it for a moment), restarts
# the app and deletes the tool again. Nothing else on the phone is changed. Undo: reinstall the app.
# ---------------------------------------------------------------------------------------------
$Pkg = 'org.selfhosted.clipvault'
$Tmp = Join-Path $env:TEMP ('clipvault-adb-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$ProgressPreference = 'SilentlyContinue'
$adb = $null
function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Adb { & $adb @args 2>&1 | Out-String }
try {
  Say 'Clipvault phone setup' 'Cyan'
  Say 'Downloading Google''s Android tool (adb, about 7 MB)...'
  New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile "$Tmp\pt.zip" -UseBasicParsing
  Expand-Archive -Path "$Tmp\pt.zip" -DestinationPath $Tmp -Force
  $adb = Join-Path $Tmp 'platform-tools\adb.exe'

  Say 'Looking for the phone... (on the phone, tap "Allow" if it asks to allow USB debugging)'
  Adb start-server | Out-Null
  $state = ''
  for ($i = 0; $i -lt 60; $i++) {
    $state = (Adb get-state).Trim()
    if ($state -eq 'device') { break }
    Start-Sleep -Seconds 2
  }
  if ($state -ne 'device') {
    $list = Adb devices
    if ($list -match 'unauthorized') { throw 'The phone did not allow this computer. Unlock it, tap "Allow" on the USB debugging question, then run this again.' }
    throw 'No phone found. Check the cable (it must carry data), that USB debugging is on, and try another USB port.'
  }
  Say ('Found: ' + (Adb shell getprop ro.product.model).Trim())

  if ((Adb shell pm path $Pkg) -notmatch 'package:') { throw 'Clipvault is not installed on this phone.' }
  $out = Adb shell pm grant $Pkg android.permission.READ_LOGS
  if ($out -match 'has not requested|Exception|Error') {
    throw 'This Clipvault app version is too old. Install the newest Clipvault app on the phone (1.0.7 or later), then run this again.'
  }
  $out2 = Adb shell appops set $Pkg SYSTEM_ALERT_WINDOW allow
  if ($out2 -match 'Exception|Error') { Say "Note: could not allow 'show over other apps': $out2" 'Yellow' }
  Adb shell am force-stop $Pkg | Out-Null
  Adb shell am start -n "$Pkg/.MainActivity" | Out-Null

  Say ''
  Say 'Done. Clipvault on the phone now sends what you copy by itself.' 'Green'
  Say 'On the phone: if Android asks "Allow Clipvault to access all device logs?", choose Allow.'
  Say 'Check: Clipvault > Settings > "Automatic sending: on".'
  Say 'You can unplug the phone and turn USB debugging off again (Settings > Developer options).'
} catch {
  Say ''
  Say ("Setup did not finish: " + $_.Exception.Message) 'Red'
  Say 'Nothing was changed on the phone unless it says so above. Send a screenshot if it keeps failing.'
} finally {
  if ($adb -and (Test-Path $adb)) { try { & $adb kill-server 2>&1 | Out-Null } catch {} }
  Start-Sleep -Milliseconds 500
  Remove-Item $Tmp -Recurse -Force -ErrorAction SilentlyContinue
}
