# Start the static web server (:4173) and the AI service (:4180). ASCII only on purpose.
#   .\run_demo.ps1                       local Ollama models (default)
#   .\run_demo.ps1 -Provider dashscope   cloud models, needs $env:DASHSCOPE_API_KEY
#   .\run_demo.ps1 -Provider ark         cloud models, needs $env:ARK_KEY
param([string]$Provider = "ollama")
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$py = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $py)) { $py = "python" }

$env:AI_PROVIDER = $Provider
if ($Provider -eq "ollama") {
    if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
        Write-Host "Ollama not found. Install it, then run:" -ForegroundColor Yellow
        Write-Host "  ollama pull moondream:1.8b"
        Write-Host "  ollama pull qwen2.5:3b"
        Write-Host "Or choose a cloud provider: .\run_demo.ps1 -Provider dashscope"
        exit 1
    }
    $running = $false
    try { Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -TimeoutSec 2 | Out-Null; $running = $true } catch { }
    if (-not $running) {
        Start-Process -WindowStyle Hidden -FilePath "ollama" -ArgumentList "serve"
        Start-Sleep -Seconds 3
    }
}

Write-Host "Open http://127.0.0.1:4173/  (Ctrl+C to stop)"
& $py tools/dev_demo.py
