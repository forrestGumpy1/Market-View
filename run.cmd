@echo off
setlocal

cd /d "%~dp0"

echo Installing backend deps...
call npm.cmd install
if errorlevel 1 exit /b 1

echo Installing frontend deps (for local UMD scripts)...
pushd "%~dp0frontend" >nul
call npm.cmd install
if errorlevel 1 exit /b 1
popd >nul

call "%~dp0run-dev.cmd"
