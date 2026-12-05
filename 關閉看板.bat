@echo off
rem Stop the background dashboard server.
powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*market-dashboard*start.ps1*' }; if ($p) { $p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; 'Dashboard stopped.' } else { 'Dashboard was not running.' }"
timeout /t 3 >nul
