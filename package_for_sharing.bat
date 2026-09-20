@echo off
setlocal
cd /d "%~dp0"

REM Secure source-sharing wrapper. The Python packager is the single source of truth.
REM It builds from a positive allowlist and refuses secrets, databases, logs, caches,
REM sessions, private signing material, bearer-token files, and runtime research state.

set "OUTZIP=%USERPROFILE%\Desktop\ACE Studio Enhanced Source.zip"

echo(
echo   Building a security-scanned ACE Studio source archive...
echo(

where py >nul 2>nul
if %errorlevel%==0 (
  py -3 package.py source --out "%OUTZIP%"
) else (
  python package.py source --out "%OUTZIP%"
)
if errorlevel 1 (
  echo(
  echo [error] Secure packaging failed. Nothing should be shared until the reported issue is fixed.
  pause
  exit /b 1
)

echo(
echo ============================================================
echo   Clean archive created:
echo      %OUTZIP%
echo(
echo   No update/support bearer token or private signing key is shipped.
echo   Recipients authenticate with their own BRAIN and LLM credentials.
echo ============================================================
echo(
pause
