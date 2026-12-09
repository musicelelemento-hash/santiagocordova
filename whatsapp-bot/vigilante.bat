@echo off
REM Vigilante del bot de WhatsApp: si el proceso se cae, lo vuelve a levantar.
REM Si ya hay algo escuchando en el puerto 3901, no arranca otro (evita duplicados).
cd /d "%~dp0"
:loop
netstat -ano | findstr /R /C:":3901 " | findstr /I "LISTENING" >nul
if errorlevel 1 (
  node dist\index.js >> bot.log 2>&1
)
timeout /t 15 /nobreak >nul
goto loop
