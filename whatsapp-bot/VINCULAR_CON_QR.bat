@echo off
chcp 65001 >nul
title Vincular WhatsApp por QR - SC TRIBUTARIO
cd /d "%~dp0"

echo ============================================================
echo   VINCULAR WHATSAPP POR QR - SC TRIBUTARIO
echo ============================================================
echo.
echo Esto reemplaza la sesion de WhatsApp del bot (la actual quedo
echo corrupta: los clientes no reciben los mensajes).
echo.
echo TENÉ EL CELULAR A MANO:
echo   WhatsApp Business - Menu - Dispositivos vinculados
echo   Si hay sesiones viejas, cerralas (dejá solo el telefono).
echo.
echo Se va a abrir una pagina en el navegador con un QR grande que
echo se renueva solo. Escanealo desde "Vincular dispositivo".
echo.

echo Deteniendo el bot (si esta corriendo)...
powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort 3901 -State Listen -ErrorAction SilentlyContinue; if ($c) { Stop-Process -Id $c.OwningProcess -Force; Write-Host 'Bot detenido.' } else { Write-Host 'El bot no estaba corriendo.' }"
echo.

if not exist "node_modules\qrcode" (
  echo Instalando dependencia del QR...
  call npm install qrcode
)
if not exist "dist\index.js" (
  echo Compilando el bot...
  call npm run build
)

node vincular-qr.js
if errorlevel 1 (
  echo.
  echo ============================================================
  echo   NO se pudo vincular. La sesion vieja quedo respaldada.
  echo   Proba de nuevo en unos minutos (WhatsApp a veces limita
  echo   los intentos seguidos).
  echo ============================================================
  pause
  exit /b 1
)

echo.
echo Listo. El bot ya arranco con la sesion nueva en segundo plano.
timeout /t 6 >nul
