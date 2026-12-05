@echo off
setlocal
cd /d D:\HandmadeShop
echo Stopping only verified HandmadeShop processes and the Ngrok endpoint (MariaDB is left running)...
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "D:\HandmadeShop\stop-dev.ps1"
if errorlevel 1 (
  echo.
  echo Some process was left running because safe shutdown could not be confirmed.
  pause
  exit /b 1
)
echo MariaDB 3310 remains running by design; this script never force-stops the database.
exit /b 0
