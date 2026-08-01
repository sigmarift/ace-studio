#!/usr/bin/env python3
"""One-time migrator: replace this SOURCE install with the signed COMPILED build, then purge the
source - so no one keeps running from .py / frontend source.

It downloads the latest release from the project's GitHub, verifies it is signed by the TRUSTED
key (embedded below), overlays it (keeping data/, .env, session, token), and runs the shipped
cleanup. Self-contained: stdlib only + a tiny embedded Ed25519 verify, so it runs on a bare Python
without the source venv. Best-effort: if it cannot download/verify, it leaves the current app
runnable and retries on the next launch (so a transient network hiccup never bricks anyone).

The run script relaunches into the compiled build after this succeeds; the compiled build itself
requires Python 3.13 and will say so clearly if it's missing.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RELEASES_API = "https://api.github.com/repos/ngari-qds/ace-studio/releases/latest"
TRUSTED_PUBKEY_HEX = "5fe777bd5cdd20e50ace71bd0b03fd947ab08e485895d3ee0cafd1928cb59b35"

# Local runtime state to preserve, and the launchers - which we must NOT overwrite while they are
# the currently-running script (that's the classic self-modifying-batch hazard on Windows). The
# source launcher stays put and simply detects the compiled build and runs it.
KEEP_TOP = {"data", ".venv", "session.pkl", ".env", "update_token.txt",
            "run.bat", "run.sh", "run.command"}


# ── Ed25519 verify - cryptography if present, else a compact pure-python fallback ────────
def _verify(pub: bytes, sig: bytes, msg: bytes) -> bool:
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        Ed25519PublicKey.from_public_bytes(pub).verify(sig, msg)
        return True
    except Exception:
        pass
    try:
        return _pp_verify(pub, sig, msg)
    except Exception:
        return False


_q = 2 ** 255 - 19
_L = 2 ** 252 + 27742317777372353535851937790883648493


def _H(m): return hashlib.sha512(m).digest()
def _inv(x): return pow(x, _q - 2, _q)
_d = (-121665 * _inv(121666)) % _q
_I = pow(2, (_q - 1) // 4, _q)


def _xrec(y):
    xx = (y * y - 1) * _inv(_d * y * y + 1)
    x = pow(xx, (_q + 3) // 8, _q)
    if (x * x - xx) % _q != 0:
        x = (x * _I) % _q
    if x % 2 != 0:
        x = _q - x
    return x


_By = (4 * _inv(5)) % _q
_B = [_xrec(_By) % _q, _By % _q]


def _edw(P, Q):
    x1, y1 = P; x2, y2 = Q
    x3 = (x1 * y2 + x2 * y1) * _inv(1 + _d * x1 * x2 * y1 * y2)
    y3 = (y1 * y2 + x1 * x2) * _inv(1 - _d * x1 * x2 * y1 * y2)
    return [x3 % _q, y3 % _q]


def _smul(P, e):
    if e == 0:
        return [0, 1]
    Q = _smul(P, e // 2); Q = _edw(Q, Q)
    if e & 1:
        Q = _edw(Q, P)
    return Q


def _bit(h, i): return (h[i // 8] >> (i % 8)) & 1
def _decint(s): return sum(2 ** i * _bit(s, i) for i in range(256))


def _decpt(s):
    y = sum(2 ** i * _bit(s, i) for i in range(255)); x = _xrec(y)
    if x & 1 != _bit(s, 255):
        x = _q - x
    P = [x, y]
    if (-x * x + y * y - 1 - _d * x * x * y * y) % _q != 0:
        raise ValueError("bad point")
    return P


def _enc(P):
    x, y = P
    bits = [(y >> i) & 1 for i in range(255)] + [x & 1]
    return bytes(sum(bits[i * 8 + j] << j for j in range(8)) for i in range(32))


def _Hint(m):
    h = _H(m); return sum(2 ** i * _bit(h, i) for i in range(512))


def _pp_verify(pk: bytes, sig: bytes, m: bytes) -> bool:
    if len(sig) != 64 or len(pk) != 32:
        return False
    R = _decpt(sig[:32]); A = _decpt(pk); S = _decint(sig[32:])
    h = _Hint(_enc(R) + pk + m)
    return _smul(_B, S) == _edw(R, _smul(A, h))


def _canonical(m: dict) -> bytes:
    return json.dumps(m, sort_keys=True, separators=(",", ":")).encode()


# ── download + apply ────────────────────────────────────────────────────────────────────
def _open(url: str, token: str, accept: str):
    req = urllib.request.Request(url, headers={"User-Agent": "ace-studio-migrate"})
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if accept:
        req.add_header("Accept", accept)
    return urllib.request.urlopen(req, timeout=60)


def main() -> None:
    if (ROOT / "serve.py").exists():
        return  # already the compiled build

    token = ""
    if (ROOT / "update_token.txt").exists():
        try:
            token = (ROOT / "update_token.txt").read_text().strip()
        except Exception:
            pass

    tmp = Path(tempfile.mkdtemp(prefix="ace_mig_"))
    try:
        print("[migrate] switching this install to the signed compiled build...")
        with _open(RELEASES_API, token, "application/vnd.github+json") as r:
            rel = json.load(r)
        assets = [a for a in rel.get("assets", []) if str(a.get("name", "")).lower().endswith(".zip")]
        if not assets:
            print("[migrate] no compiled release published yet - keeping the current version."); return
        zp = tmp / "rel.zip"
        with _open(assets[0]["url"], token, "application/octet-stream") as r, open(zp, "wb") as f:
            shutil.copyfileobj(r, f)
        with zipfile.ZipFile(zp) as z:
            z.extractall(tmp / "x")
        roots = [p.parent for p in (tmp / "x").rglob("MANIFEST.json")]
        if not roots:
            print("[migrate] downloaded package isn't a signed release - skipping."); return
        newroot = roots[0]

        manifest = json.loads((newroot / "MANIFEST.json").read_text())
        sig = bytes.fromhex((newroot / "MANIFEST.sig").read_text().strip())
        relpub = (newroot / "public_key.hex").read_text().strip()
        if relpub != TRUSTED_PUBKEY_HEX:
            print("[migrate] release is signed by a DIFFERENT key - aborting for safety."); return
        if not _verify(bytes.fromhex(TRUSTED_PUBKEY_HEX), sig, _canonical(manifest)):
            print("[migrate] release signature is INVALID - aborting."); return

        # Overlay every release file, preserving local runtime state.
        for dirpath, _dirs, files in os.walk(newroot):
            for fn in files:
                src = Path(dirpath) / fn
                rel_ = src.relative_to(newroot)
                if rel_.parts and rel_.parts[0] in KEEP_TOP:
                    continue
                dst = ROOT / rel_
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)

        # Purge the source with the freshly-overlaid cleanup.
        try:
            sys.path.insert(0, str(ROOT))
            import cleanup  # noqa
            cleanup.run()
        except Exception as e:  # noqa: BLE001
            print(f"[migrate] cleanup skipped: {e}")

        print("[migrate] upgraded to the compiled build. Relaunching...")
    except Exception as e:  # noqa: BLE001
        print(f"[migrate] upgrade skipped ({type(e).__name__}: {e}) - using the current version, will retry next launch.")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
