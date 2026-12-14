@echo off
setlocal
cd /d "%~dp0..\.."
python -u devops\tools\server.py %*
