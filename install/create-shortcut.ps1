# Creates "TV Display Manager" shortcuts on the desktop (and optionally in the Start menu / Startup).
param([switch]$Startup)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
# Refuse to run from inside a zip or a temp folder: the shortcut would point to files Windows deletes.
$appRoot = Split-Path -Parent $root
$temp = [IO.Path]::GetFullPath($env:TEMP)
if ($appRoot.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path (Join-Path $appRoot 'server\index.js'))) {
  Write-Host ''
  Write-Host 'This is running from inside the zip file or a temporary folder.' -ForegroundColor Red
  Write-Host 'Right-click the zip, choose Extract All, extract it to a folder such as C:\TVDisplayManager,'
  Write-Host 'then run Create Desktop Shortcut.bat from the extracted folder.'
  exit 1
}
$root = $appRoot
$shell = New-Object -ComObject WScript.Shell

function New-Link($path, $script, $icon, $description) {
  $lnk = $shell.CreateShortcut($path)
  # wscript.exe runs the .vbs launcher with no console window.
  $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $lnk.Arguments = '"' + $script + '"'
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = "$icon,0"
  $lnk.Description = $description
  $lnk.Save()
}

# Remove launchers from earlier versions so there is only one "Start TV Display Manager".
foreach ($old in 'Start TV Display Manager.bat', 'Stop TV Display Manager.bat') {
  $oldPath = Join-Path $root $old
  if (Test-Path $oldPath) { Remove-Item $oldPath -Force }
}

$icon = Join-Path $root 'assets\tvdm.ico'
$start = Join-Path $root 'Start TV Display Manager.vbs'
$stop = Join-Path $root 'Stop TV Display Manager.vbs'
$desktop = [Environment]::GetFolderPath('Desktop')   # works with OneDrive desktops too
$programs = [Environment]::GetFolderPath('Programs')

New-Link (Join-Path $desktop 'TV Display Manager.lnk') $start $icon 'Start the TV Display Manager and open the admin console'
New-Link (Join-Path $programs 'TV Display Manager.lnk') $start $icon 'Start the TV Display Manager and open the admin console'
New-Link (Join-Path $programs 'Stop TV Display Manager.lnk') $stop $icon 'Stop the TV Display Manager server'
Write-Host "Shortcut added to the desktop and the Start menu."

if ($Startup) {
  $startupDir = [Environment]::GetFolderPath('Startup')
  New-Link (Join-Path $startupDir 'TV Display Manager.lnk') $start $icon 'Start the TV Display Manager when Windows starts'
  Write-Host "It will also start automatically when you sign in to Windows."
}
