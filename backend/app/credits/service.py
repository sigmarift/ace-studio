"""Serves the small 'support the maker' payload — decrypted from the sealed blob at runtime.

The sealed JSON holds a "public" object — title/blurb/footer/methods/posts that the UI shows.
Everything lives only inside data.dat (sealed + HMAC-checked), so the frontend bundle never
ships a plaintext link. If the blob is missing or tampered with we fall back to a minimal payload.
"""

from __future__ import annotations

import json
import os

from . import _seal

_DAT = os.path.join(os.path.dirname(__file__), "data.dat")

# Handle-free fallback — no real links here on purpose.
_FALLBACK_PUBLIC = {
    "title": "Buy the maker a coffee ☕",
    "blurb": "ACE Studio is free and every feature stays unlocked. Support options are "
             "temporarily unavailable — thanks for even looking. 💛",
    "footer": "",
    "methods": [],
    "posts": [],
}

_data: dict | None = None


def _load() -> dict:
    global _data
    if _data is not None:
        return _data
    try:
        with open(_DAT, "r", encoding="ascii") as f:
            d = json.loads(_seal.unseal(f.read()).decode("utf-8"))
        if not isinstance(d, dict) or "public" not in d:
            raise ValueError("bad payload shape")
        _data = d
    except Exception:
        _data = {"public": dict(_FALLBACK_PUBLIC)}
    return _data


def info() -> dict:
    """Public display payload — safe to send to the browser."""
    pub = _load().get("public") or dict(_FALLBACK_PUBLIC)
    pub.setdefault("posts", [])
    return pub
