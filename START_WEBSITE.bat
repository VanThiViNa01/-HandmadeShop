@echo off
setlocal
cd /d D:\HandmadeShop
echo Starting Len Nha Minh (Live ready_made + Handmade all after full preflight; use -SafeMode to force Live/Test OFF)...
set "PS51=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS51%" (
  echo Windows PowerShell 5.1 was not found; no launcher was run.
  exit /b 1
)
"%PS51%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "D:\HandmadeShop\start-dev.ps1" %*
if errorlevel 1 (
  echo.
  echo Startup did not complete. Review the PowerShell error above.
  pause
  exit /b 1
)
echo.
echo Current Customer URL: http://localhost:5173/
echo Current Admin URL:    http://localhost:5173/admin
echo The fixed Ngrok Free dev-domain webhook URL and final Live status are printed by the launcher. SePay Dashboard webhook settings are never changed here.
start "" "http://localhost:5173/"
exit /b 0
