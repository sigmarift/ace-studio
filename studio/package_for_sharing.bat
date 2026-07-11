@echo off
REM Builds a clean, shareable ACE Studio zip on your Desktop.
REM - keeps the launcher + auto-update files (run.bat, _update.ps1, update_url.txt, update_token.txt)
REM - drops the private .venv, caches, database, session and __pycache__ (all rebuilt on the recipient's machine)
setlocal
cd /d "%~dp0"

set "OUTDIR=%USERPROFILE%\Desktop\ACE-Studio-Share"
set "OUTZIP=%USERPROFILE%\Desktop\ACE-Studio-Share.zip"

echo Building a shareable copy...
if exist "%OUTDIR%" rmdir /s /q "%OUTDIR%"
robocopy "." "%OUTDIR%\studio" /E ^
  /XD .venv __pycache__ .ipynb_checkpoints ^
  /XF ace_studio.db ace_studio.db-wal ace_studio.db-shm wqb_options.json templates.json ace.log >nul

powershell -NoProfile -Command "Compress-Archive -Path '%OUTDIR%\studio' -DestinationPath '%OUTZIP%' -Force"

echo.
echo ============================================================
echo  Done. Share this single file with anyone:
echo     %OUTZIP%
echo.
echo  They unzip it, open the 'studio' folder, and double-click
echo  run.bat. It pulls the latest code, installs, and launches.
echo ============================================================
echo.
pause
