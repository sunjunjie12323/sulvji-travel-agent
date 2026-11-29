# One-click installer for Windows (PowerShell 5.1+). ASCII only on purpose.
#   .\install.ps1                  create .venv, install Python + Node deps, run tests
#   .\install.ps1 -WithOllama      also pull the local Ollama models
#   .\install.ps1 -SkipTests       skip the pytest verification
param(
    [switch]$WithOllama,
    [switch]$SkipTests
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }

Step "1/5 Locate Python >= 3.10"
$py = $null
foreach ($cand in @(@("py", "-3"), @("python"))) {
    if (-not (Get-Command $cand[0] -ErrorAction SilentlyContinue)) { continue }
    $extra = @($cand | Select-Object -Skip 1)
    $ver = & $cand[0] @extra -c "import sys;print('%d.%d' % sys.version_info[:2])" 2>$null
    if ($LASTEXITCODE -eq 0 -and [version]$ver -ge [version]"3.10") { $py = $cand; break }
}
if (-not $py) {
    Write-Host "Python 3.10+ not found. Install it from https://www.python.org/downloads/ and re-run." -ForegroundColor Red
    exit 1
}
$pyExe = $py[0]
$pyArgs = @($py | Select-Object -Skip 1)
Write-Host ("Using: " + (& $pyExe @pyArgs --version))

Step "2/5 Create virtual environment (.venv)"
if (-not (Test-Path ".venv\Scripts\python.exe")) {
    & $pyExe @pyArgs -m venv .venv
}
$venvPy = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"

Step "3/5 Install Python dependencies"
& $venvPy -m pip install --upgrade pip
& $venvPy -m pip install -r requirements.txt

Step "4/5 Node dependencies (FlyAI CLI + browser probes)"
if (Get-Command node -ErrorAction SilentlyContinue) {
    Write-Host ("Node.js found: " + (node --version))
    Push-Location tools
    npm install --no-audit --no-fund
    Pop-Location
} else {
    Write-Host "Node.js not found. The journal and AI guide still run," -ForegroundColor Yellow
    Write-Host "but destination exploration and nearby lookup cannot reach Fliggy without it." -ForegroundColor Yellow
    Write-Host "Install Node.js 18+ from https://nodejs.org/ and run:  cd tools; npm install" -ForegroundColor Yellow
}
if ($WithOllama) {
    if (Get-Command ollama -ErrorAction SilentlyContinue) {
        ollama pull moondream:1.8b
        ollama pull qwen2.5:3b
    } else {
        Write-Host "Ollama not found. Install it from https://ollama.com/download, then re-run with -WithOllama." -ForegroundColor Yellow
    }
} else {
    Write-Host "Skip Ollama. For the cloud model, set DASHSCOPE_API_KEY (Alibaba Cloud Bailian); see docs/AI-TRAVEL-AGENT.md."
}

Step "5/5 Verify"
if ($SkipTests) {
    Write-Host "Tests skipped."
} else {
    & $venvPy -m pytest tools -q
    if ($LASTEXITCODE -ne 0) { Write-Host "Tests failed." -ForegroundColor Red; exit $LASTEXITCODE }
}

Write-Host "`nDone. Put your keys in environment variables (never in files):" -ForegroundColor Green
Write-Host "  FLYAI_API_KEY        https://flyai.open.fliggy.com/"
Write-Host "  DASHSCOPE_API_KEY    Alibaba Cloud Bailian"
Write-Host "Then start:  .\run_demo.ps1 -Provider dashscope    (or: python tools\dev_demo.py)"
Write-Host "Open http://127.0.0.1:4173/"
