@echo off
setlocal
cd /d "%~dp0"
where dotnet >nul 2>&1
if errorlevel 1 (
  if exist "%ProgramFiles%\dotnet\dotnet.exe" set "PATH=%ProgramFiles%\dotnet;%PATH%"
)
echo Building YargRoomBridge plugin...
dotnet build YargRoomBridge.csproj -c Release %*
if errorlevel 1 (
  echo Build failed.
  pause
  exit /b 1
)
echo Done!
if not defined NO_PAUSE pause
