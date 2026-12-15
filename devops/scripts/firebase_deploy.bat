@echo off
setlocal
cd /d "%~dp0..\.."
echo Packaging the Songbook Key Shift browser extension...
python devops\tools\build_chrome_extension.py
if errorlevel 1 (
    echo Extension packaging failed.
    exit /b 1
)

echo Deploying app/ to Firebase Hosting...
call npx -y firebase-tools deploy --only hosting %*
if errorlevel 1 (
    echo Firebase deploy failed.
    exit /b 1
)
echo Firebase deploy complete.
