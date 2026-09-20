"""Lightweight bootstrap for ACE's vendored runtime modules.

Several vendored modules intentionally keep their historical top-level import names
(`validator`, `ace_lib`, `keys`, ...).  Application modules that need one of those
modules during import must make the vendored directory importable first.  Keeping this
in a tiny helper avoids depending on `app.brain.engine` import order and makes clean
source installs behave the same as the test environment and frozen builds.
"""
from __future__ import annotations

import sys
from pathlib import Path


def vendor_dir() -> Path:
    # backend/app/brain/vendor_path.py -> parents[2] == backend
    return Path(__file__).resolve().parents[2] / "vendor"


def ensure_vendor_path() -> Path:
    path = vendor_dir()
    text = str(path)
    if text not in sys.path:
        sys.path.insert(0, text)
    return path


# Safe and intentionally side-effect-light: this only updates Python's module search path.
ensure_vendor_path()
