@echo off
REM ============================================================================
REM  ACE Studio launcher (Windows)
REM  Runs the signed COMPILED build. A legacy SOURCE install migrates itself to
REM  the compiled build on launch (migrate.py), then never uses source again.
REM ============================================================================
setlocal
cd /d "%~dp0"

echo(
echo   ACE Studio
echo   ----------

REM Already the compiled build? Run it and stop (skip source setup + zipball update).
if exist "serve.py" goto :run_compiled

REM ---- Auto-update (source recipients): pull the latest run.bat + migrate.py ----
if not exist ".git" if exist "update_url.txt" call :do_update

REM ---- Migrate a SOURCE install to the signed compiled build (one-time, strict) ----
if exist "migrate.py" (
  echo [migrate] checking for the compiled build...
  python migrate.py
)
if exist "serve.py" goto :run_compiled

REM ---- SOURCE fallback (used only until migration succeeds) --------------------
if not exist "backend\.venv\Scripts\python.exe" (
  echo [setup] creating Python virtual environment...
  python -m venv "backend\.venv" || goto :err
)
set "PY=backend\.venv\Scripts\python.exe"
echo [setup] installing backend dependencies...
"%PY%" -m pip install --quiet --upgrade pip
"%PY%" -m pip install --quiet -r backend\requirements.txt || goto :err
if not exist "frontend\node_modules" (
  echo [setup] installing frontend dependencies ^(first run only^)...
  pushd frontend
  call npm install || (popd & goto :err)
  popd
)
echo [run] starting backend on http://127.0.0.1:8766
start "ACE backend" cmd /c ""%PY%" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8766 --reload"
echo [run] waiting for the backend to come up...
powershell -NoProfile -Command "$n=0; while($n -lt 90){ try{ (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8766/api' -TimeoutSec 2) | Out-Null; exit 0 }catch{ Start-Sleep -Milliseconds 800; $n++ } }; exit 1"
echo [run] starting frontend on http://localhost:5173
pushd frontend
start "ACE frontend" cmd /c "npm run dev"
popd
timeout /t 4 /nobreak >nul
start "" "http://localhost:5173"
echo(
echo   ACE Studio is starting. Close the two windows to stop.
echo(
goto :eof

REM ---- Compiled build launcher -------------------------------------------------
:run_compiled
if not exist ".venv\Scripts\python.exe" (
  echo [setup] creating Python virtual environment...
  py -3.13 -m venv ".venv" 2>nul || python -m venv ".venv" || goto :err
)
set "CPY=.venv\Scripts\python.exe"
echo [setup] installing dependencies...
"%CPY%" -m pip install --quiet --upgrade pip
"%CPY%" -m pip install --quiet -r backend\requirements.txt || goto :err
if exist "update.py" "%CPY%" update.py
"%CPY%" serve.py
goto :eof

REM ---- Source auto-update subroutine (GitHub zipball) --------------------------
:do_update
echo [update] checking for a newer version...
set "UPD_TOKEN="
set "UPD_URL="
if exist "update_token.txt" set /p UPD_TOKEN=<update_token.txt
set /p UPD_URL=<update_url.txt
if not defined UPD_URL goto :eof
set "UPD_DEST=%~dp0"
if "%UPD_DEST:~-1%"=="\" set "UPD_DEST=%UPD_DEST:~0,-1%"
if exist "_update.ps1" powershell -NoProfile -ExecutionPolicy Bypass -File "_update.ps1" -Url "%UPD_URL%" -Dest "%UPD_DEST%" -Token "%UPD_TOKEN%"
goto :eof

:err
echo(
echo [error] setup failed. Install Python 3.13 (from https://www.python.org/downloads/) and try again.
pause
exit /b 1
