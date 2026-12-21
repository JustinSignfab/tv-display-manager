@echo off
rem Troubleshooting only: runs the server in a visible window so you can read its messages.
rem Normally use the desktop shortcut, which runs it in the background.
title TV Display Manager server (troubleshooting) - close to stop
cd /d "%~dp0.."
if "%PORT%"=="" set "PORT=8090"
if not exist "node_modules\" call npm install --omit=dev
node server\index.js
pause
