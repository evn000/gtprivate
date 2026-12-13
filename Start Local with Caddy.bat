@echo off
cd /d "%~dp0"
growserver.exe start:local
echo.
echo Server stopped. Press any key to close.
pause >nul
