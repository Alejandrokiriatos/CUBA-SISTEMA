@echo off
setlocal EnableExtensions
title CUBA SISTEMA - Servidor local
cd /d "%~dp0"

echo ==========================================
echo       CUBA: SISTEMA - PRUEBA LOCAL
echo ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [1/4] Node.js no esta instalado. Intentando instalar Node.js 22 LTS...
  where winget >nul 2>nul
  if not errorlevel 1 (
    winget install --id OpenJS.NodeJS.LTS --exact --silent --accept-package-agreements --accept-source-agreements
  ) else (
    echo No se encontro winget. Descargando el instalador oficial de Node.js...
    powershell -NoProfile -ExecutionPolicy Bypass -Command "$u='https://nodejs.org/dist/latest-v22.x/node-v22.16.0-x64.msi'; $p=Join-Path $env:TEMP 'node-cuba-setup.msi'; Invoke-WebRequest -Uri $u -OutFile $p; Start-Process msiexec.exe -ArgumentList '/i', $p, '/qn', '/norestart' -Wait"
  )
  set "PATH=%ProgramFiles%\nodejs;%APPDATA%\npm;%PATH%"
)

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: No se pudo instalar Node.js. Instala Node.js 22 LTS y vuelve a ejecutar este archivo.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 22 (
  echo ERROR: Se necesita Node.js 22 o superior. Version detectada:
  node -v
  pause
  exit /b 1
)

echo [2/4] Instalando dependencias...
call npm install
if errorlevel 1 (
  echo ERROR al instalar dependencias. Revisa la conexion a Internet y vuelve a intentarlo.
  pause
  exit /b 1
)

if not exist data mkdir data

echo [3/4] Compilando el servidor...
call npm run build
if errorlevel 1 (
  echo ERROR de compilacion. No se iniciara un servidor incompleto.
  pause
  exit /b 1
)

echo [4/4] Iniciando servidor local...
echo.
echo Abre http://localhost:3000 en tu navegador.
echo La base de datos se guarda en data\cuba-sistema.sqlite
echo Para detener el servidor pulsa CTRL+C.
echo.
call npm start
pause
