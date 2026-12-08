@echo off
title Asistente WhatsApp Business - Soluciones Contables Pro
cd /d "%~dp0"
if not exist "node_modules" (
  echo Instalando dependencias por primera vez...
  call npm install
)
if not exist "dist\index.js" (
  echo Compilando...
  call npm run build
)
echo.
echo ============================================================
echo   INICIANDO WHATSAPP BUSINESS BOT (0978980722)
echo   Si es la primera vez, escanea el codigo QR con tu celular:
echo   WhatsApp Business -> Menu -> Dispositivos vinculados
echo ============================================================
echo.
call npm start
pause
