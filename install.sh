#!/usr/bin/env bash
# One-click installer for Linux / macOS.
#   ./install.sh                 create .venv, install Python + Node deps, run tests
#   ./install.sh --with-ollama   also pull the local Ollama models
#   ./install.sh --skip-tests    skip the pytest verification
set -euo pipefail
cd "$(dirname "$0")"

WITH_OLLAMA=0; SKIP_TESTS=0
for a in "$@"; do
  case "$a" in
    --with-ollama) WITH_OLLAMA=1 ;;
    --skip-tests) SKIP_TESTS=1 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$1"; }

step "1/5 Locate Python >= 3.10"
PY=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'; then
    PY="$c"; break
  fi
done
if [ -z "$PY" ]; then
  echo "Python 3.10+ not found. Install it (apt install python3 python3-venv / brew install python) and re-run." >&2
  exit 1
fi
"$PY" --version

step "2/5 Create virtual environment (.venv)"
[ -x .venv/bin/python ] || "$PY" -m venv .venv

step "3/5 Install Python dependencies"
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt

step "4/5 Node dependencies (FlyAI CLI + browser probes)"
if command -v node >/dev/null 2>&1; then
  echo "Node.js found: $(node --version)"
  (cd tools && npm install --no-audit --no-fund)
else
  echo "Node.js not found. The journal and AI guide still run," >&2
  echo "but destination exploration and nearby lookup cannot reach Fliggy without it." >&2
  echo "Install Node.js 18+ from https://nodejs.org/ and run:  cd tools && npm install" >&2
fi
if [ "$WITH_OLLAMA" = 1 ]; then
  if command -v ollama >/dev/null 2>&1; then
    ollama pull moondream:1.8b
    ollama pull qwen2.5:3b
  else
    echo "Ollama not found. Install it from https://ollama.com/download, then re-run with --with-ollama." >&2
  fi
else
  echo "Skip Ollama. For the cloud model, set DASHSCOPE_API_KEY (Alibaba Cloud Bailian); see docs/AI-TRAVEL-AGENT.md."
fi

step "5/5 Verify"
if [ "$SKIP_TESTS" = 1 ]; then
  echo "Tests skipped."
else
  .venv/bin/python -m pytest tools -q
fi

printf '\nDone. Put your keys in environment variables (never in files):\n'
printf '  FLYAI_API_KEY        https://flyai.open.fliggy.com/\n'
printf '  DASHSCOPE_API_KEY    Alibaba Cloud Bailian\n'
printf 'Then start:  AI_PROVIDER=dashscope ./run_demo.sh    (or: python tools/dev_demo.py)\n'
printf 'Open http://127.0.0.1:4173/\n'
