@echo off
setlocal
cd /d "%~dp0..\.."

echo [1/4] Syncing app/ assets to Android...
python devops\tools\sync_android.py
if errorlevel 1 (
    echo Asset sync failed.
    exit /b 1
)

echo [2/4] Packaging the Songbook Key Shift browser extension...
python devops\tools\build_chrome_extension.py
if errorlevel 1 (
    echo Extension packaging failed.
    exit /b 1
)

echo [3/4] Building Android release APK...
pushd devops\android
call .\gradlew.bat assembleRelease
set BUILD_ERR=%errorlevel%
popd
if not "%BUILD_ERR%"=="0" (
    echo Android Gradle build failed.
    exit /b %BUILD_ERR%
)

echo [4/4] Verifying devops\output\songbook-release.apk...
if exist devops\output\songbook-release.apk (
    echo Done! Release APK: devops\output\songbook-release.apk
) else (
    echo Build succeeded, but devops\output\songbook-release.apk was not found.
)
