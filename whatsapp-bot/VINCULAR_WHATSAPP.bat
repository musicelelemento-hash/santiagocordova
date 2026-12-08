@echo off
chcp 65001 >nul
title Vincular WhatsApp - SC TRIBUTARIO
cd /d "%~dp0"

echo ============================================================
echo   VINCULAR WHATSAPP (sesion nueva) - SC TRIBUTARIO
echo ============================================================
echo.
echo Esto reemplaza la sesion de WhatsApp del bot (la actual quedo
echo corrupta: los clientes no reciben los mensajes).
echo.
echo IMPORTANTE antes de empezar: tené el CELULAR en la mano y abri
echo   WhatsApp Business - Menu - Dispositivos vinculados
echo   y cerra ahi las sesiones viejas (dejá solo el telefono).
echo.
echo El codigo que aparece abajo caduca rapido: escribilo en el
echo celular apenas lo veas. Si caduca, el programa muestra otro.
echo.

echo Deteniendo el bot (si esta corriendo)...
powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort 3901 -State Listen -ErrorAction SilentlyContinue; if ($c) { Stop-Process -Id $c.OwningProcess -Force; Write-Host 'Bot detenido.' } else { Write-Host 'El bot no estaba corriendo.' }"
echo.

if not exist "dist\index.js" (
  echo Compilando el bot...
  call npm run build
)

node vincular.js
if errorlevel 1 (
  echo.
  echo ============================================================
  echo   NO se pudo vincular. La sesion vieja quedo respaldada.
  echo   Volve a ejecutar este archivo cuando estes listo.
  echo ============================================================
  pause
  exit /b 1
)

echo.
echo Listo. El bot ya arranco con la sesion nueva en segundo plano.
timeout /t 6 >nul
