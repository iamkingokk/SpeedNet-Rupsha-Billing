@echo off
setlocal

set "PROJECT_DIR=D:\Web Project\SpeedNet Rupsha Billing\SpeedNet-Rupsha-Billing-"
set "APP_URL=http://localhost:3000/"
set /a ATTEMPTS=0
set "PATH=%ProgramFiles%\nodejs;%PATH%"

cd /d "%PROJECT_DIR%" || (
  echo Could not find the SpeedNet project folder:
  echo %PROJECT_DIR%
  pause
  exit /b 1
)

curl.exe --silent --fail --max-time 2 "%APP_URL%" -o NUL >nul 2>&1
if not errorlevel 1 goto :open_browser

start "SpeedNet Local Server" /D "%PROJECT_DIR%" cmd.exe /k "npm.cmd run dev"

:wait_for_server
set /a ATTEMPTS+=1
timeout /t 1 /nobreak >nul
curl.exe --silent --fail --max-time 2 "%APP_URL%" -o NUL >nul 2>&1
if not errorlevel 1 goto :open_browser
if %ATTEMPTS% geq 60 goto :server_timeout
goto :wait_for_server

:open_browser
start "" "%APP_URL%"
exit /b 0

:server_timeout
echo SpeedNet did not respond at %APP_URL% within 60 seconds.
echo Check the SpeedNet Local Server window for startup errors.
pause
exit /b 1
