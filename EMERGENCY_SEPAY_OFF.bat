@echo off
setlocal
cd /d D:\HandmadeShop
echo Emergency action: restart Backend with SePay Live/Test forced OFF.
echo Also pause the webhook in SePay Dashboard to stop delivery/retries.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "D:\HandmadeShop\start-dev.ps1" -EmergencyLiveOff
if errorlevel 1 (
  echo.
  echo Emergency shutdown could not be confirmed. No process was force-killed.
  pause
  exit /b 1
)
exit /b 0
