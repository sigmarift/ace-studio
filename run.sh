#!/usr/bin/env bash
# ACE Studio v2 source launcher for macOS / Linux.
set -euo pipefail
cd "$(dirname "$0")"

echo ""
echo "  ACE Studio v2"
echo "  -------------"
echo "[update] source install detected; automatic source-overlay updates are disabled."
echo "         Signed updates are handled by installed/frozen ACE builds."

VENV_PY="backend/.venv/bin/python"; [ -x "$VENV_PY" ] || VENV_PY="backend/.venv/Scripts/python.exe"
if [ ! -x "$VENV_PY" ]; then
  [ -d backend/.venv ] && rm -rf backend/.venv
  PY=""
  for c in python3 python python3.14 python3.13 python3.12 python3.11 py; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info[0]==3 else 1)' >/dev/null 2>&1; then
      PY="$c"; break
    fi
  done
  if [ -z "$PY" ]; then
    echo "[error] Python 3 was not found. Install Python 3.11+ and run again."
    exit 1
  fi
  echo "[setup] creating Python virtual environment ($("$PY" --version 2>&1))..."
  "$PY" -m venv backend/.venv
  VENV_PY="backend/.venv/bin/python"; [ -x "$VENV_PY" ] || VENV_PY="backend/.venv/Scripts/python.exe"
fi
VPY="$VENV_PY"

if ! cmp -s backend/requirements.txt backend/.venv/requirements.lock 2>/dev/null; then
  echo "[setup] installing backend dependencies (can take a few minutes)..."
  "$VPY" -m pip install --quiet --upgrade pip
  "$VPY" -m pip install --quiet -r backend/requirements.txt
  cp backend/requirements.txt backend/.venv/requirements.lock
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "[error] npm was not found. Install Node.js 18+ and run again."
  exit 1
fi
if [ ! -d frontend/node_modules ] || ! cmp -s frontend/package.json frontend/node_modules/.ace_pkg.lock 2>/dev/null; then
  echo "[setup] installing/updating frontend dependencies..."
  ( cd frontend && npm install )
  cp frontend/package.json frontend/node_modules/.ace_pkg.lock 2>/dev/null || true
fi

BACK_LOG="${TMPDIR:-/tmp}/ace-studio-backend-$$.log"
echo "[run] starting backend on http://127.0.0.1:8766"
"$VPY" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8766 --reload > >(tee "$BACK_LOG") 2>&1 &
BACK_PID=$!
cleanup() { kill "$BACK_PID" >/dev/null 2>&1 || true; }
trap cleanup INT TERM EXIT

echo "[run] waiting for the backend to come up..."
BACK_OK=0
for _ in $(seq 1 90); do
  if ! kill -0 "$BACK_PID" >/dev/null 2>&1; then
    echo "[error] backend process exited during startup."
    echo "[error] last backend output:"
    tail -n 80 "$BACK_LOG" 2>/dev/null || true
    exit 1
  fi
  if command -v curl >/dev/null 2>&1; then
    if curl -sf -o /dev/null "http://127.0.0.1:8766/api/healthz" 2>/dev/null; then BACK_OK=1; break; fi
  else
    "$VPY" - <<'PY' >/dev/null 2>&1 && { BACK_OK=1; break; } || true
import urllib.request
urllib.request.urlopen('http://127.0.0.1:8766/api/healthz', timeout=1).read()
PY
  fi
  sleep 0.8
done
if [ "$BACK_OK" -ne 1 ]; then
  echo "[error] backend did not become healthy at http://127.0.0.1:8766/api/healthz."
  tail -n 80 "$BACK_LOG" 2>/dev/null || true
  exit 1
fi
echo "[run] backend is up."

echo "[run] starting frontend on http://localhost:5173"
( sleep 4; (open "http://localhost:5173" 2>/dev/null || xdg-open "http://localhost:5173" 2>/dev/null) >/dev/null 2>&1 ) &

echo ""
echo "  ACE Studio is starting. Keep this window open while you use it (Ctrl-C to stop)."
echo ""
( cd frontend && exec npm run dev )
