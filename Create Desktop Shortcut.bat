@echo off
rem Double-click to put a "TV Display Manager" shortcut on the desktop and in the Start menu.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install\create-shortcut.ps1"
if errorlevel 1 (
  echo.
  echo Could not create the shortcut automatically. You can make one by hand:
  echo right-click "Start TV Display Manager.vbs", choose Show more options, then Send to, Desktop.
)
echo.
pause
