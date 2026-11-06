@echo off
chcp 65001 >nul
setlocal

set "PROJECT_DIR=D:\HandmadeShop"
set "BACKEND_DIR=D:\HandmadeShop\backend"
set "FRONTEND_DIR=D:\HandmadeShop\frontend"
set "RUNTIME_DIR=D:\HandmadeShop\.handmade-runtime"
set "FRONTEND_URL=http://localhost:5173/"
set "ADMIN_URL=http://localhost:5173/admin"

if not exist "%RUNTIME_DIR%" mkdir "%RUNTIME_DIR%"

echo ========================================
echo   LEN NHA MINH - KHOI DONG WEBSITE
echo ========================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if errorlevel 1 (
  echo [CANH BAO] Chua thay MySQL/MariaDB tren port 3306.
  echo Vui long mo XAMPP va Start MySQL truoc khi demo website.
  echo.
) else (
  echo [OK] MySQL/MariaDB dang chay tren port 3306.
  echo.
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if errorlevel 1 (
  echo [START] Dang khoi dong Backend tai http://localhost:3000 ...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', 'cd /d D:\HandmadeShop\backend && npm run dev' -WorkingDirectory 'D:\HandmadeShop\backend' -PassThru; $p.Id | Set-Content -LiteralPath 'D:\HandmadeShop\.handmade-runtime\backend.cmd.pid' -Encoding ASCII"
) else (
  echo [SKIP] Backend da dang chay tren port 3000, khong mo them server moi.
)

echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "if (Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if errorlevel 1 (
  echo [START] Dang khoi dong Frontend tai http://localhost:5173 ...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', 'cd /d D:\HandmadeShop\frontend && npm run dev' -WorkingDirectory 'D:\HandmadeShop\frontend' -PassThru; $p.Id | Set-Content -LiteralPath 'D:\HandmadeShop\.handmade-runtime\frontend.cmd.pid' -Encoding ASCII"
) else (
  echo [SKIP] Frontend da dang chay tren port 5173, khong mo them server moi.
)

echo.
echo Dang cho server san sang...
timeout /t 8 /nobreak >nul

echo Dang mo trang khach hang...
start "" "%FRONTEND_URL%"

echo Dang mo trang Admin...
start "" "%ADMIN_URL%"

echo.
echo Hoan tat. Co the xem log trong cac cua so terminal Backend/Frontend.
echo Neu website bao loi database, hay kiem tra XAMPP MySQL da Start chua.
echo.
pause
endlocal
