@echo off
chcp 65001 >nul
setlocal

set "RUNTIME_DIR=D:\HandmadeShop\.handmade-runtime"

echo ========================================
echo   LEN NHA MINH - DUNG WEBSITE
echo ========================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command "$pidFile='D:\HandmadeShop\.handmade-runtime\frontend.cmd.pid'; $project='D:\HandmadeShop\frontend'; if (Test-Path -LiteralPath $pidFile) { $pidValue=[int](Get-Content -LiteralPath $pidFile -Raw); $proc=Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq $pidValue }; if ($proc -and $proc.CommandLine -and $proc.CommandLine.Contains($project)) { Write-Host '[STOP] Dang dung Frontend...'; & taskkill /PID $pidValue /T /F | Out-Host } else { Write-Host '[SKIP] Khong tim thay Frontend do START_WEBSITE.bat mo.' }; Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue } else { Write-Host '[SKIP] Khong co PID Frontend da luu.' }"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$pidFile='D:\HandmadeShop\.handmade-runtime\backend.cmd.pid'; $project='D:\HandmadeShop\backend'; if (Test-Path -LiteralPath $pidFile) { $pidValue=[int](Get-Content -LiteralPath $pidFile -Raw); $proc=Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq $pidValue }; if ($proc -and $proc.CommandLine -and $proc.CommandLine.Contains($project)) { Write-Host '[STOP] Dang dung Backend...'; & taskkill /PID $pidValue /T /F | Out-Host } else { Write-Host '[SKIP] Khong tim thay Backend do START_WEBSITE.bat mo.' }; Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue } else { Write-Host '[SKIP] Khong co PID Backend da luu.' }"

echo.
echo Da gui lenh dung cac terminal do START_WEBSITE.bat tao.
echo Neu port 3000 hoac 5173 van chay, co the server do khong phai START_WEBSITE.bat mo; hay dong terminal do thu cong.
echo.
pause
endlocal
