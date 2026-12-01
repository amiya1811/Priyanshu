@echo off
cd /d "%~dp0"
echo Starting Priyanshu Nishad Portfolio Server (SQLite Database Mode)...
start "" http://127.0.0.1:8080
python server.py --port 8080
pause
