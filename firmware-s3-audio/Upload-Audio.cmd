@echo off
setlocal
echo OFFLINE audio only. For Wi-Fi and MQTT use Setup-Device.cmd.
cd /d "%~dp0"
set "PIO=%USERPROFILE%\.platformio\penv\Scripts\platformio.exe"
if not exist "%PIO%" set "PIO=platformio"
"%PIO%" device list
if errorlevel 1 goto failed
echo Close Serial Monitor. Upload replaces the firmware on the selected board.
set "PORT="
set /p "PORT=Type port (e.g. COM5), or Enter to cancel: "
if not defined PORT exit /b 0
set PORT | findstr /i /r /x "PORT=COM[0-9][0-9]*" >nul
if errorlevel 1 goto failed
"%PIO%" run -e audio -t upload --upload-port "%PORT%"
if errorlevel 1 goto failed
echo Press RST if the menu does not appear. Use m t d r. Ctrl+C to close.
"%PIO%" device monitor -p "%PORT%" -b 115200
exit /b
:failed
echo Failed. Check PlatformIO, the port and the USB connection.
pause
exit /b 1
