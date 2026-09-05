@echo off
REM ============================================================================
REM  ACE Studio v2 — one-click launcher (Windows)
REM  Starts the FastAPI backend and the React (Vite) frontend, then opens the app.
REM ============================================================================
setlocal
cd /d "%~dp0"

echo(
echo   ACE Studio v2
echo   -------------

REM ---- Auto-update (recipients only) --------------------------------------
REM  On a shared install (no .git folder) with an update_url.txt, pull the latest
REM  code and overlay it — local state (data\, .venv, node_modules, session) is kept.
REM  Skipped automatically on a dev machine, where a .git folder is present.
REM  Done in a subroutine so the file reads happen BEFORE the vars are used (a
REM  parenthesized block would expand %UPD_URL% at parse time = empty).
if not exist ".git" if exist "update_url.txt" call :do_update

REM ---- Python backend: venv + deps ----------------------------------------
if not exist "backend\.venv\Scripts\python.exe" (
  echo [setup] creating Python virtual environment...
  python -m venv "backend\.venv" || goto :err
)
set "PY=backend\.venv\Scripts\python.exe"
echo [setup] installing backend dependencies...
"%PY%" -m pip install --quiet --upgrade pip
"%PY%" -m pip install --quiet -r backend\requirements.txt || goto :err

REM ---- Frontend deps ------------------------------------------------------
REM npm install is incremental when node_modules is current. Running it here also
REM installs dependencies added by a source update instead of leaving a stale tree.
echo [setup] checking frontend dependencies...
pushd frontend
call npm install --prefer-offline --no-audit --no-fund || (popd & goto :err)
popd

REM ---- Launch: backend FIRST, then wait until it answers, then frontend -----
echo [run] starting backend on http://127.0.0.1:8766
start "ACE backend" cmd /c ""%PY%" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8766 --reload --reload-dir backend"

echo [run] waiting for the backend to come up...
powershell -NoProfile -Command "$n=0; while($n -lt 90){ try{ (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8766/api' -TimeoutSec 2) | Out-Null; exit 0 }catch{ Start-Sleep -Milliseconds 800; $n++ } }; exit 1"
if errorlevel 1 (
  echo [warn] backend did not respond in time. Check the "ACE backend" window for errors.
) else (
  echo [run] backend is up.
)

echo [run] starting frontend on http://localhost:5173
pushd frontend
start "ACE frontend" cmd /c "npm run dev"
popd

REM Open only after Vite can serve the application. A fixed delay races TypeScript/Vite
REM compilation on slower machines and leaves the browser showing a loading shell.
echo [run] waiting for the frontend workspace...
powershell -NoProfile -Command "$n=0; while($n -lt 120){ try{ (Invoke-WebRequest -UseBasicParsing 'http://localhost:5173' -TimeoutSec 2) | Out-Null; exit 0 }catch{ Start-Sleep -Milliseconds 500; $n++ } }; exit 1"
if errorlevel 1 echo [warn] frontend is still compiling. Open http://localhost:5173 when ready.
start "" "http://localhost:5173"

echo(
echo   ACE Studio is starting. Two windows opened (backend + frontend).
echo   Open http://localhost:5173 if the browser did not.
echo   Close those two windows to stop the app.
echo(
goto :eof

REM ---- Auto-update subroutine ---------------------------------------------
:do_update
echo [update] checking for a newer version...
set "UPD_TOKEN="
set "UPD_URL="
if exist "update_token.txt" set /p UPD_TOKEN=<update_token.txt
set /p UPD_URL=<update_url.txt
if not defined UPD_URL (
  echo [update] update_url.txt is empty — skipping.
  goto :eof
)
REM %~dp0 ends in a backslash; passed as -Dest "...\" the trailing \" escapes the closing
REM quote and swallows -Token (leaving it empty -> unauthenticated -> 404). Strip it first.
set "UPD_DEST=%~dp0"
if "%UPD_DEST:~-1%"=="\" set "UPD_DEST=%UPD_DEST:~0,-1%"
powershell -NoProfile -ExecutionPolicy Bypass -File "_update.ps1" -Url "%UPD_URL%" -Dest "%UPD_DEST%" -Token "%UPD_TOKEN%"
goto :eof

:err
echo(
echo [error] setup failed. Make sure Python 3.11+ and Node.js are installed and on PATH.
pause
exit /b 1
