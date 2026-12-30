@echo off
rem Starts the Powerplay dashboard at http://localhost:8050 (double-click, or run "start.bat" in a terminal).
rem Port 8000 is left free for the TechnoDirect backend.
cd /d "%~dp0backend"
if not exist ".venv\Scripts\python.exe" (
    echo First run: creating the Python environment...
    python -m venv .venv || goto :error
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto :error
)
start "" http://localhost:8050
".venv\Scripts\python.exe" -m uvicorn app:app --host 127.0.0.1 --port 8050
goto :eof

:error
echo.
echo Setup failed. Check that Python is installed, then try again.
pause
