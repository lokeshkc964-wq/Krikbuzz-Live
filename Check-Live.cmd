@echo off
cd /d "%~dp0"
echo Testing your existing Krikbuzz Live deployment with 50 clients.
node check-live.mjs https://krikbuzz-live-wrd0.onrender.com
pause
