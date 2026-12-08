@echo off
cd /d "%~dp0"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
copy /Y "%~dp0iniciar_oculto.vbs" "%STARTUP%\SantiagoCordova_WhatsAppBot.vbs" >nul
echo.
echo ============================================================
echo   INICIO AUTOMATICO ACTIVADO!
echo   Cada vez que enciendas Windows, el bot arrancara oculto
echo   en segundo plano (sin ventana negra).
echo   Para probarlo ahora mismo, lo iniciaremos en segundo plano.
echo ============================================================
echo.
wscript "%~dp0iniciar_oculto.vbs"
pause
