@echo off
setlocal
title YARG Party Mode
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
)

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22.5 or newer is required to run YARG Party Mode.
  echo Install it with:  winget install OpenJS.NodeJS.LTS
  echo Or download from: https://nodejs.org/
  pause
  exit /b 1
)

node -e "const [ma,mi]=process.versions.node.split('.').map(Number); if(ma>22||(ma===22&&mi>=5)) process.exit(0); console.error('Found Node.js '+process.versions.node+' - need >= 22.5.0.'); process.exit(1);"
if errorlevel 1 (
  echo Upgrade Node.js with: winget install OpenJS.NodeJS.LTS
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing lightweight dependencies ^(adm-zip, qrcode^)...
  call npm install --omit=dev
  if errorlevel 1 (
    echo Failed to install dependencies.
    pause
    exit /b 1
  )
)

set "LAUNCH_YARG_ON_START=true"
echo Starting YARG Party Mode...
node src/server.js
if errorlevel 1 (
  echo.
  echo Server stopped with an error.
  pause
)
