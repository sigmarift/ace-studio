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
if not exist "frontend\node_modules" (
  echo [setup] installing frontend dependencies ^(first run only^)...
  pushd frontend
  call npm install || (popd & goto :err)
  popd
)

REM ---- Launch both --------------------------------------------------------
echo [run] starting backend on http://127.0.0.1:8765
start "ACE backend" cmd /c ""%PY%" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8765 --reload"

echo [run] starting frontend on http://localhost:5173
pushd frontend
start "ACE frontend" cmd /c "npm run dev"
popd

REM give Vite a moment, then open the browser
timeout /t 4 /nobreak >nul
start "" "http://localhost:5173"

echo(
echo   ACE Studio is starting. Two windows opened (backend + frontend).
echo   Open http://localhost:5173 if the browser did not.
echo   Close those two windows to stop the app.
echo(
goto :eof

:err
echo(
echo [error] setup failed. Make sure Python 3.11+ and Node.js are installed and on PATH.
pause
exit /b 1
