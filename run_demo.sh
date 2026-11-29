#!/usr/bin/env bash
# Start the static web server (:4173) and the AI service (:4180).
#   ./run_demo.sh                  local Ollama models (default)
#   AI_PROVIDER=dashscope DASHSCOPE_API_KEY=... ./run_demo.sh
set -euo pipefail
cd "$(dirname "$0")"
PY=.venv/bin/python
[ -x "$PY" ] || PY=python3
export AI_PROVIDER="${AI_PROVIDER:-ollama}"
echo "Open http://127.0.0.1:4173/  (Ctrl+C to stop)"
exec "$PY" tools/dev_demo.py
