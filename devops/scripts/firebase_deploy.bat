@echo off
setlocal
cd /d "%~dp0..\.."
echo Deploying app/ to Firebase Hosting...
call npx -y firebase-tools deploy --only hosting %*
if errorlevel 1 (
    echo Firebase deploy failed.
    exit /b 1
)
echo Firebase deploy complete.
