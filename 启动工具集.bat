@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Power Platform Toolbox
set "ENTRY_PORT=3400"

echo.
echo   ==========================================================
echo     Power Platform Toolbox  -  统一工作台 (XrmToolBox 架构)
echo     http://localhost:%ENTRY_PORT%
echo   ==========================================================
echo.

netstat -ano | findstr /C:":%ENTRY_PORT% " | findstr /I "LISTENING" >nul
if not errorlevel 1 (
  echo   [i] 统一工作台已在运行，正在按已记住的浏览器配置打开...
  curl.exe -fsS -X POST -H "Origin: http://localhost:%ENTRY_PORT%" "http://127.0.0.1:%ENTRY_PORT%/api/browser/open" >nul 2>nul
  if errorlevel 1 (
    start "" "http://localhost:%ENTRY_PORT%"
  )
  timeout /t 2 >nul
  exit /b 0
)

set "HOST_EXE="
if exist "runtime\dist\toolbox-host.exe" set "HOST_EXE=runtime\dist\toolbox-host.exe"
if not defined HOST_EXE if exist "src\Toolbox.Host\bin\Release\net8.0\toolbox-host.exe" set "HOST_EXE=src\Toolbox.Host\bin\Release\net8.0\toolbox-host.exe"
if not defined HOST_EXE if exist "src\Toolbox.Host\bin\Debug\net8.0\toolbox-host.exe" set "HOST_EXE=src\Toolbox.Host\bin\Debug\net8.0\toolbox-host.exe"

if defined HOST_EXE (
  echo   [i] 正在启动统一宿主: %HOST_EXE%
  echo       全局登录态与插件缓存分离，支持 Online 与 OP 本地版。
  echo       关闭本窗口将自动停止全部托管插件进程。
  echo.
  "%HOST_EXE%" --port %ENTRY_PORT% --root "%~dp0."
  goto :done
)

where dotnet >nul 2>nul
if errorlevel 1 (
  echo   [X] 找不到 toolbox-host.exe，且 PATH 中未找到 dotnet SDK。
  echo       请安装 .NET 8 SDK 或先执行 dotnet build PowerPlatformToolbox.sln -c Release。
  echo.
  pause
  exit /b 1
)

echo   [i] 未检测到预编译产物，正在通过 dotnet run 启动统一宿主...
echo.
dotnet run --project "src\Toolbox.Host\Toolbox.Host.csproj" -- --port %ENTRY_PORT% --root "%~dp0."

:done
echo.
echo   统一工作台已停止，所有插件进程已自动关闭。
pause