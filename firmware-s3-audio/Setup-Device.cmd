@echo off
setlocal
cd /d "%~dp0"
set "PY=%USERPROFILE%\.platformio\penv\Scripts\python.exe"
if not exist "%PY%" (
  echo Khong tim thay Python cua PlatformIO. Mo project bang VS Code va cai PlatformIO IDE.
  pause
  exit /b 1
)
"%PY%" -E -B setup_device.py %*
if errorlevel 1 (
  pause
  exit /b 1
)
