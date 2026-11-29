@echo off
cd /d "%~dp0"
if "%AI_PROVIDER%"=="" set AI_PROVIDER=ollama
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" tools\dev_demo.py
) else (
  python tools\dev_demo.py
)
pause
