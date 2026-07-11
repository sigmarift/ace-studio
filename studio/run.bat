@echo off
setlocal enabledelayedexpansion
title ACE Studio
cd /d "%~dp0"

echo ============================================
echo    ACE Studio - starting up
echo ============================================
echo.

REM ---- Optional auto-update: pull the latest code before running -------
REM If update_url.txt exists (a GitHub .zip URL), refresh the code first so you
REM never have to re-share a zip. Local state (.venv, database, session) is kept.
REM Skip auto-update on a development machine (a git clone) so local edits aren't lost.
if exist ".git" goto :afterupdate
if exist "..\.git" goto :afterupdate
set "UPDATE_URL="
set "UPDATE_TOKEN="
if exist "update_url.txt" set /p UPDATE_URL=<update_url.txt
if exist "update_token.txt" set /p UPDATE_TOKEN=<update_token.txt
if defined UPDATE_URL (
  echo Checking for the latest version...
  if defined UPDATE_TOKEN (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_update.ps1" -Url "!UPDATE_URL!" -Dest "%CD%" -Token "!UPDATE_TOKEN!"
  ) else (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_update.ps1" -Url "!UPDATE_URL!" -Dest "%CD%"
  )
  echo.
)
:afterupdate

REM ---- Reuse an existing, working environment --------------------------
REM If .venv already has a Python, we DON'T need system Python at all -
REM just activate it and launch.
if exist ".venv\Scripts\python.exe" (
  echo Found existing environment ^(.venv^) - reusing it.
  goto run
)

REM ---- A leftover but broken .venv? remove it so we can rebuild --------
if exist ".venv" (
  echo Existing .venv is incomplete - rebuilding it...
  rmdir /s /q ".venv"
)

REM ---- Find Python (needed only to (re)create the environment) ---------
set "PY="
py -3 --version >nul 2>&1 && set "PY=py -3"
if not defined PY ( python --version >nul 2>&1 && set "PY=python" )

if not defined PY (
  echo Python was not found on this computer.
  echo.
  where winget >nul 2>&1
  if !errorlevel! == 0 (
    echo Installing Python automatically via winget...
    echo A Windows prompt may ask for permission - please click Yes.
    winget install -e --id Python.Python.3.12 --silent --accept-package-agreements --accept-source-agreements
    echo.
    echo ------------------------------------------------------------
    echo  Python has been installed. Please CLOSE this window and
    echo  double-click run.bat again so the new Python is picked up.
    echo ------------------------------------------------------------
    pause
    exit /b
  ) else (
    echo Automatic install is not available on this PC.
    echo Opening the official Python download page in your browser.
    echo   1. Install it, and TICK "Add python.exe to PATH".
    echo   2. Then double-click run.bat again.
    start "" https://www.python.org/downloads/
    pause
    exit /b
  )
)
echo Using Python: %PY%

echo Creating a private environment ^(.venv^)...
%PY% -m venv .venv
if !errorlevel! neq 0 ( echo Could not create the environment. & pause & exit /b )

:run
REM ---- Activate the environment for this window -----------------------
set "VPY=.venv\Scripts\python.exe"
call ".venv\Scripts\activate.bat" >nul 2>&1
if not exist "%VPY%" ( echo Environment is broken - delete the .venv folder and run again. & pause & exit /b )

REM ---- Dependencies (first run, or whenever requirements.txt changes) -
REM We compare requirements.txt against the copy saved after the last install,
REM so a newly added package is always picked up (no stale environment).
set "NEEDDEPS="
if not exist ".venv\requirements.lock" set "NEEDDEPS=1"
if not defined NEEDDEPS fc /b "requirements.txt" ".venv\requirements.lock" >nul 2>&1 || set "NEEDDEPS=1"
if defined NEEDDEPS (
  echo Installing / updating dependencies - this can take a few minutes...
  "%VPY%" -m pip install --upgrade pip
  "%VPY%" -m pip install -r requirements.txt
  if !errorlevel! neq 0 (
    echo.
    echo Dependency installation failed. Check your internet connection and
    echo run this file again. ^(To force a clean reinstall, delete the .venv folder.^)
    pause
    exit /b
  )
  copy /y "requirements.txt" ".venv\requirements.lock" >nul
)

REM ---- Launch ---------------------------------------------------------
echo.
echo Starting ACE Studio - your browser will open automatically once it is ready.
echo (Please wait a few seconds; do not open the page manually yet.)
echo Keep this window open while you use it - close it to stop the app.
REM Open the browser only AFTER the server actually answers, so you never see an error page.
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "$u='http://127.0.0.1:8765'; for($i=0;$i -lt 120;$i++){ try{ $null=Invoke-WebRequest -UseBasicParsing -Uri $u -TimeoutSec 2; Start-Process $u; break }catch{ Start-Sleep -Milliseconds 500 } }"
"%VPY%" -m uvicorn app:app --port 8765

echo.
echo ACE Studio stopped.
pause
