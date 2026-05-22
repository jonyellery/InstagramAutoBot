@echo off
echo ========================================
echo   Instagram Auto Bot - Iniciando...
echo ========================================
echo.

cd /d "%~dp0"

echo Verificando Node.js...
node --version
if errorlevel 1 (
    echo ERRO: Node.js nao encontrado!
    pause
    exit /b 1
)

echo.
echo Instalando dependencias (se necessario)...
if not exist "node_modules" (
    call npm install
)

echo.
echo Iniciando o aplicativo...
call npm run start:electron-only

pause
