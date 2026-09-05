#!/usr/bin/env bash
# ============================================================================
#  ACE Studio v2 launcher for macOS / Linux.
#  Starts the FastAPI backend, waits for it, then the React (Vite) frontend.
#  Double-click on macOS after renaming to run.command, or run:  bash run.sh
# ============================================================================
set -e
cd "$(dirname "$0")"
DEST="$(pwd)"

fail() { echo "[error] $*" >&2; exit 1; }

echo ""
echo "  ACE Studio v2"
echo "  -------------"

# ---- Auto-update (recipients only) --------------------------------------
# On a shared install (no .git) with an update_url.txt, pull the latest code and
# overlay it, keeping local state (data/, .venv, node_modules, session). Skipped
# automatically on a dev machine, where a .git folder is present.
if [ ! -d .git ] && [ -f update_url.txt ]; then
  URL="$(head -n1 update_url.txt | tr -d '[:space:]')"
  TOKEN=""; [ -f update_token.txt ] && TOKEN="$(head -n1 update_token.txt | tr -d '[:space:]')"
  AUTH=(); [ -n "$TOKEN" ] && AUTH=(-H "Authorization: Bearer $TOKEN" -H "User-Agent: ace-studio-updater")
  if [ -n "$URL" ] && command -v curl >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then
    echo "[update] checking for a newer version..."
    TMP="$(mktemp -d)"
    if curl -sfL "${AUTH[@]}" "$URL" -o "$TMP/src.zip" 2>/dev/null && unzip -q -o "$TMP/src.zip" -d "$TMP" 2>/dev/null; then
      # The v2 app root is the extracted folder that contains backend/app/main.py.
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

# ---- Python backend: venv + deps ----------------------------------------
# venv python is bin/python on Linux/macOS, Scripts/python.exe on Windows (Git Bash).
VENV_PY="backend/.venv/bin/python"; [ -x "$VENV_PY" ] || VENV_PY="backend/.venv/Scripts/python.exe"
if [ ! -x "$VENV_PY" ]; then
  [ -d backend/.venv ] && rm -rf backend/.venv
  # Find a REAL Python 3. `command -v python3` can resolve to the Windows Store alias stub, which
  # only prints a message and doesn't run code — so actually execute Python to confirm it's real.
  PY=""
  for c in python3 python python3.14 python3.13 python3.12 python3.11 py; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3,11) else 1)' >/dev/null 2>&1; then
      PY="$c"; break
    fi
  done
  if [ -z "$PY" ]; then
    fail "Python 3.11+ was not found. Install it (plus python3-venv on Debian/Ubuntu) and run again."
  fi
  echo "[setup] creating Python virtual environment ($("$PY" --version 2>&1))..."
  "$PY" -m venv backend/.venv || fail "Could not create the virtual environment. On Debian/Ubuntu install python3-venv."
  VENV_PY="backend/.venv/bin/python"; [ -x "$VENV_PY" ] || VENV_PY="backend/.venv/Scripts/python.exe"
fi
VPY="$VENV_PY"
if ! cmp -s backend/requirements.txt backend/.venv/requirements.lock 2>/dev/null; then
  echo "[setup] installing backend dependencies (can take a few minutes)..."
  "$VPY" -m pip install --quiet --upgrade pip
  "$VPY" -m pip install --quiet -r backend/requirements.txt
  cp backend/requirements.txt backend/.venv/requirements.lock
fi

# ---- Frontend deps ------------------------------------------------------
# Reinstall when node_modules is missing OR an update changed package.json (mirrors the backend
# requirements.lock check), so "update the system" fully refreshes dependencies.
command -v node >/dev/null 2>&1 || fail "Node.js was not found. Install Node.js 18+ and run again."
command -v npm >/dev/null 2>&1 || fail "npm was not found. Install Node.js 18+ with npm and run again."
node -e 'const m=+process.versions.node.split(".")[0]; process.exit(m>=18?0:1)' || fail "Node.js 18 or newer is required."
if [ ! -d frontend/node_modules ] || ! cmp -s frontend/package.json frontend/node_modules/.ace_pkg.lock 2>/dev/null; then
  echo "[setup] installing/updating frontend dependencies..."
  ( cd frontend && npm install --prefer-offline --no-audit --no-fund )
  cp frontend/package.json frontend/node_modules/.ace_pkg.lock 2>/dev/null || true
fi

# ---- Launch: backend FIRST, wait until it answers, then frontend --------
echo "[run] starting backend on http://127.0.0.1:8766"
"$VPY" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8766 --reload &
BACK_PID=$!
# Stop the backend when this script is interrupted or exits.
cleanup() { kill "$BACK_PID" >/dev/null 2>&1 || true; }
trap cleanup INT TERM EXIT

echo "[run] waiting for the backend to come up..."
BACKEND_READY=0
if command -v curl >/dev/null 2>&1; then
  for _ in $(seq 1 90); do
    curl -sf -o /dev/null "http://127.0.0.1:8766/api" 2>/dev/null && { BACKEND_READY=1; break; }
    kill -0 "$BACK_PID" >/dev/null 2>&1 || fail "The backend stopped during startup. Review the error above."
    sleep 0.8
  done
else
  "$VPY" - <<'PY' && BACKEND_READY=1 || true
import time, urllib.request
for _ in range(90):
    try:
        urllib.request.urlopen("http://127.0.0.1:8766/api", timeout=2).read()
        raise SystemExit(0)
    except Exception:
        time.sleep(.8)
raise SystemExit(1)
PY
fi
[ "$BACKEND_READY" -eq 1 ] || fail "The backend did not become ready within 72 seconds. Review the error above."
echo "[run] backend is up."

echo "[run] starting frontend on http://localhost:5173"
# Open the browser once, shortly after Vite starts.
( sleep 4; (open "http://localhost:5173" 2>/dev/null || xdg-open "http://localhost:5173" 2>/dev/null) >/dev/null 2>&1 ) &

echo ""
echo "  ACE Studio is starting. Keep this window open while you use it (Ctrl-C to stop)."
echo ""
( cd frontend && exec npm run dev )
