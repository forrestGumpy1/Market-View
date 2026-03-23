@echo off
setlocal

cd /d "%~dp0"

echo.
echo Starting server (HTTP + WS on port 3001)...
echo Open (in your browser): http://127.0.0.1:3001
echo.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":3001" ^| findstr LISTENING') do (
  echo Port 3001 in use (PID %%p) - stopping it...
  taskkill /F /PID %%p >nul 2>nul
)

set USE_UWS=0
start "" cmd /c "timeout /t 1 >nul ^& start \"\" http://127.0.0.1:3001"
node server.js
