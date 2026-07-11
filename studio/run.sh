#!/usr/bin/env bash
# ACE Studio launcher for macOS / Linux.
# Double-click (macOS: rename to run.command) or run:  bash run.sh
set -e
cd "$(dirname "$0")"
DEST="$(pwd)"

echo "============================================"
echo "   ACE Studio - starting up"
echo "============================================"

# ---- Optional auto-update: pull the latest code before running ------
# If update_url.txt (a GitHub .zip URL) exists, refresh the code so you never
# have to re-share a zip. Local state (.venv, database, session) is preserved.
if { [ ! -d .git ] && [ ! -d ../.git ]; } && [ -f update_url.txt ]; then
  URL="$(head -n1 update_url.txt | tr -d '[:space:]')"
  TOKEN=""
  [ -f update_token.txt ] && TOKEN="$(head -n1 update_token.txt | tr -d '[:space:]')"
  AUTH=(); [ -n "$TOKEN" ] && AUTH=(-H "Authorization: Bearer $TOKEN" -H "User-Agent: ace-studio-updater")
  if [ -n "$URL" ] && command -v curl >/dev/null 2>&1 && command -v unzip >/dev/null 2>&1; then
    echo "Checking for the latest version..."
    TMP="$(mktemp -d)"
    if curl -sfL "${AUTH[@]}" "$URL" -o "$TMP/src.zip" 2>/dev/null && unzip -q -o "$TMP/src.zip" -d "$TMP" 2>/dev/null; then
      SRC="$(find "$TMP" -type d -name studio | head -n1)"
      # fall back to the top-level extracted folder if the repo root IS the studio contents
      [ -n "$SRC" ] && [ ! -f "$SRC/app.py" ] && SRC=""
      [ -z "$SRC" ] && SRC="$(dirname "$(find "$TMP" -type f -name app.py | head -n1)")"
      if [ -n "$SRC" ] && [ -f "$SRC/app.py" ]; then
        ( cd "$SRC" && find . -type f ! -path './.venv/*' \
            ! -name run.bat ! -name run.sh ! -name run.command ! -name _update.ps1 -print0 \
          | while IFS= read -r -d '' f; do
              mkdir -p "$DEST/$(dirname "$f")"; cp -f "$f" "$DEST/$f"
            done )
        # README + dev docs live at the repo root — put them in the recipient ROOT
        # (the folder that contains studio/), not inside studio.
        SRCROOT="$(dirname "$SRC")"; DESTROOT="$(dirname "$DEST")"
        for doc in README.md DEVELOPERS.md; do
          [ -f "$SRCROOT/$doc" ] && cp -f "$SRCROOT/$doc" "$DESTROOT/$doc" 2>/dev/null || true
        done
        echo "  Updated to the latest version."
      fi
    else
      echo "  Update skipped (offline or bad URL). Using the current version."
    fi
    rm -rf "$TMP"
  fi
fi

# ---- Reuse an existing, working environment -------------------------
# If .venv already has a Python, we don't need system Python - just use it.
if [ -x .venv/bin/python ]; then
  echo "Found existing environment (.venv) - reusing it."
else
  # A leftover but broken .venv? remove it so we can rebuild.
  if [ -d .venv ]; then
    echo "Existing .venv is incomplete - rebuilding it..."
    rm -rf .venv
  fi

  # Find Python 3 (needed only to (re)create the environment).
  if command -v python3 >/dev/null 2>&1; then
    PY=python3
  else
    echo "Python 3 was not found."
    if command -v brew >/dev/null 2>&1; then
      echo "Installing Python via Homebrew..."
      brew install python
      PY=python3
    elif command -v apt-get >/dev/null 2>&1; then
      echo "Installing Python via apt (you may be asked for your password)..."
      sudo apt-get update && sudo apt-get install -y python3 python3-venv python3-pip
      PY=python3
    else
      echo "Please install Python 3 from https://www.python.org/downloads/ then run this again."
      (open https://www.python.org/downloads/ 2>/dev/null || xdg-open https://www.python.org/downloads/ 2>/dev/null) || true
      exit 1
    fi
  fi
  echo "Using: $($PY --version)"
  "$PY" -m venv .venv
fi

# ---- Activate the environment ---------------------------------------
# shellcheck disable=SC1091
source .venv/bin/activate
VPY=.venv/bin/python

# ---- Dependencies (first run, or whenever requirements.txt changes) --
# Compare requirements.txt to the copy saved after the last install, so a
# newly added package is always picked up (no stale environment).
if ! cmp -s requirements.txt .venv/requirements.lock 2>/dev/null; then
  echo "Installing / updating dependencies - this can take a few minutes..."
  "$VPY" -m pip install --upgrade pip
  "$VPY" -m pip install -r requirements.txt
  cp requirements.txt .venv/requirements.lock
fi

# ---- Launch ---------------------------------------------------------
echo ""
echo "Starting ACE Studio - your browser will open automatically once it is ready."
echo "Keep this window open while you use it (Ctrl-C to stop)."
URL="http://127.0.0.1:8765"
_open(){ (open "$URL" 2>/dev/null || xdg-open "$URL" 2>/dev/null) >/dev/null 2>&1; }
# Open the browser only AFTER the server actually answers, so no error page shows.
(
  if command -v curl >/dev/null 2>&1; then
    for i in $(seq 1 120); do
      curl -sf -o /dev/null "$URL" 2>/dev/null && { _open; break; }
      sleep 0.5
    done
  else
    sleep 3; _open
  fi
) >/dev/null 2>&1 &
exec "$VPY" -m uvicorn app:app --port 8765
