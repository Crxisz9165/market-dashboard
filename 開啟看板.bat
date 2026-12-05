@echo off
rem Start the dashboard server in the background if it is not running, then open it.
powershell -NoProfile -Command "try{Invoke-WebRequest http://localhost:8765/feeds.json -UseBasicParsing -TimeoutSec 2 | Out-Null; exit 0}catch{exit 1}"
if errorlevel 1 (
  start "" powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0start.ps1" -NoBrowser
  timeout /t 3 /nobreak >nul
)
start "" http://localhost:8765/
