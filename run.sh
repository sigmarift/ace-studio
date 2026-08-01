#!/usr/bin/env bash
# ============================================================================
#  ACE Studio launcher (macOS / Linux)
#  Runs the signed COMPILED build. A legacy SOURCE install migrates itself to
#  the compiled build on launch (migrate.py), then never uses source again.
# ============================================================================
set -e
cd "$(dirname "$0")"
DEST="$(pwd)"

run_compiled() {
  local PY=""
  for c in python3.13 python3 python; do command -v "$c" >/dev/null 2>&1 && PY="$c" && break; done
  [ -z "$PY" ] && { echo "Python 3.13 is required. Install it from https://www.python.org/downloads/"; exit 1; }
  if [ ! -x ".venv/bin/python" ]; then
    echo "[setup] creating virtual environment..."; "$PY" -m venv .venv
  fi
  local VPY=".venv/bin/python"
  echo "[setup] installing dependencies..."
  "$VPY" -m pip install --quiet --upgrade pip
  "$VPY" -m pip install --quiet -r backend/requirements.txt
  [ -f update.py ] && "$VPY" update.py || true
  exec "$VPY" serve.py
}

echo ""
echo "  ACE Studio"
echo "  ----------"

# Already the compiled build? Run it and stop.
[ -f serve.py ] && run_compiled

# ---- Source auto-update: pull the latest run.sh + migrate.py ----------------
if [ ! -d .git ] && [ -f update_url.txt ]; then
  URL="$(head -n1 update_url.txt | tr -d '[:space:]')"
  TOKEN=""; [ -f update_token.txt ] && TOKEN="$(head -n1 update_token.txt | tr -d '[:space:]')"
  AUTH=(); [ -n "$TOKEN" ] && AUTH=(-H "Authorization: Bearer $TOKEN" -H "User-Agent: ace-studio-updater")
  if [ -n "$URL" ] && command -v curl >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then
    echo "[update] checking for a newer version..."
    TMP="$(mktemp -d)"
    if curl -sfL "${AUTH[@]}" "$URL" -o "$TMP/src.zip" 2>/dev/null && unzip -q -o "$TMP/src.zip" -d "$TMP" 2>/dev/null; then
      MAIN="$(find "$TMP" -type f -path '*/backend/app/main.py' | head -n1)"
      SRC=""; [ -n "$MAIN" ] && SRC="$(cd "$(dirname "$MAIN")/../.." && pwd)"
      if [ -n "$SRC" ] && [ -f "$SRC/backend/app/main.py" ]; then
        ( cd "$SRC" && find . -type f \
            ! -path '*/.git/*' ! -path '*/.venv/*' ! -path '*/node_modules/*' \
            ! -path '*/__pycache__/*' ! -path '*/dist/*' ! -path './data/*' \
            ! -name run.bat ! -name run.sh ! -name run.command ! -name _update.ps1 \
            ! -name update_token.txt ! -name support_token.txt \
            ! -name session.pkl ! -name ace.log ! -name licence.json -print0 \
          | while IFS= read -r -d '' f; do
              mkdir -p "$DEST/$(dirname "$f")"; cp -f "$f" "$DEST/$f"
            done )
        echo "  Updated to the latest version."
      fi
    else
      echo "  Update skipped (offline or bad URL). Using the current version."
    fi
    rm -rf "$TMP"
  fi
fi

# ---- Migrate a SOURCE install to the signed compiled build (one-time, strict) ----
if [ -f migrate.py ]; then
  echo "[migrate] checking for the compiled build..."
  ( python3 migrate.py || python migrate.py ) || true
fi
[ -f serve.py ] && run_compiled

# ---- SOURCE fallback (used only until migration succeeds) -------------------
if [ ! -x backend/.venv/bin/python ]; then
  [ -d backend/.venv ] && rm -rf backend/.venv
  if command -v python3 >/dev/null 2>&1; then PY=python3; else
    echo "Python 3 was not found. Install it from https://www.python.org/downloads/ and run again."
    exit 1
  fi
  echo "[setup] creating Python virtual environment ($($PY --version))..."
  "$PY" -m venv backend/.venv
fi
VPY=backend/.venv/bin/python
if ! cmp -s backend/requirements.txt backend/.venv/requirements.lock 2>/dev/null; then
  echo "[setup] installing backend dependencies (can take a few minutes)..."
  "$VPY" -m pip install --quiet --upgrade pip
  "$VPY" -m pip install --quiet -r backend/requirements.txt
  cp backend/requirements.txt backend/.venv/requirements.lock
fi
if [ ! -d frontend/node_modules ]; then
  echo "[setup] installing frontend dependencies (first run only)..."
  ( cd frontend && npm install )
fi

echo "[run] starting backend on http://127.0.0.1:8766"
"$VPY" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8766 --reload &
BACK_PID=$!
cleanup() { kill "$BACK_PID" >/dev/null 2>&1 || true; }
trap cleanup INT TERM EXIT

echo "[run] waiting for the backend to come up..."
if command -v curl >/dev/null 2>&1; then
  for _ in $(seq 1 90); do
    curl -sf -o /dev/null "http://127.0.0.1:8766/api" 2>/dev/null && { echo "[run] backend is up."; break; }
    sleep 0.8
  done
else
  sleep 4
fi

echo "[run] starting frontend on http://localhost:5173"
( sleep 4; (open "http://localhost:5173" 2>/dev/null || xdg-open "http://localhost:5173" 2>/dev/null) >/dev/null 2>&1 ) &

echo ""
echo "  ACE Studio is starting. Keep this window open while you use it (Ctrl-C to stop)."
echo ""
( cd frontend && exec npm run dev )
