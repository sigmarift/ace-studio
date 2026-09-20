@echo off
setlocal
cd /d "%~dp0"

echo(
echo   ACE Studio v2
echo   -------------
echo [update] source install detected; automatic source-overlay updates are disabled.
echo          Signed updates are handled by installed/frozen ACE builds.

if not exist "backend\.venv\Scripts\python.exe" (
  echo [setup] creating Python virtual environment...
  python -m venv "backend\.venv" || goto :err
)
set "PY=backend\.venv\Scripts\python.exe"
if not exist "backend\.venv\requirements.lock" goto :install_backend
fc /b backend\requirements.txt backend\.venv\requirements.lock >nul 2>&1
if errorlevel 1 goto :install_backend
goto :frontend

:install_backend
echo [setup] installing backend dependencies...
"%PY%" -m pip install --quiet --upgrade pip
"%PY%" -m pip install --quiet -r backend\requirements.txt || goto :err
copy /y backend\requirements.txt backend\.venv\requirements.lock >nul

:frontend
where npm >nul 2>&1 || (echo [error] npm was not found. Install Node.js 18+ and retry. & goto :err)
if not exist "frontend\node_modules" goto :install_frontend
fc /b frontend\package.json frontend\node_modules\.ace_pkg.lock >nul 2>&1
if errorlevel 1 goto :install_frontend
goto :launch

:install_frontend
echo [setup] installing/updating frontend dependencies...
pushd frontend
call npm install || (popd & goto :err)
popd
copy /y frontend\package.json frontend\node_modules\.ace_pkg.lock >nul 2>&1

:launch
echo [run] starting backend on http://127.0.0.1:8766
start "ACE backend" cmd /c ""%PY%" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8766 --reload"
echo [run] waiting for the backend to come up...
powershell -NoProfile -Command "$n=0; while($n -lt 90){ try{ (Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8766/api/healthz' -TimeoutSec 2) | Out-Null; exit 0 }catch{ Start-Sleep -Milliseconds 800; $n++ } }; exit 1"
if errorlevel 1 (
  echo [error] backend did not start successfully. Review the "ACE backend" window above.
  pause
  exit /b 1
)
echo [run] backend is up.

echo [run] starting frontend on http://localhost:5173
pushd frontend
start "ACE frontend" cmd /c "npm run dev"
popd
timeout /t 4 /nobreak >nul
start "" "http://localhost:5173"
echo(
echo   ACE Studio is starting. Close the backend/frontend windows to stop it.
echo(
goto :eof

:err
echo(
echo [error] setup failed. Make sure Python 3.11+ and Node.js are installed and on PATH.
pause
exit /b 1
