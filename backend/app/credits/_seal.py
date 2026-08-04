"""Tamper-resistant sealing for the small `credits` payload.

Stdlib-only (no extra dependency, so it works in the minimal compiled runtime). A PBKDF2
key is derived from an embedded passphrase; the payload is XORed with a SHA-256 keystream
and stamped with an HMAC so any edit to the ciphertext is detected on load.

HONEST LIMITATION: the passphrase ships with the app, so this is *obfuscation that deters
casual editing*, not real secrecy — a determined person with the source can still re-seal.
The strong guarantee comes from the SIGNED compiled build, where any file change (including
this blob) fails the Ed25519 startup guard. Keep that in mind before treating it as secure.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os

# Embedded passphrase — rotate by re-sealing if it ever leaks. Not a real secret (client-side).
_PASS = b"ace-studio::credits::v1::9f2c7ad1b4e83056c1de44a7f0b9e2d5a6c8f13e7b0d94a2"
_ITERS = 120_000
_SALT_N = 16
_TAG_N = 32


def _key(salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", _PASS, salt, _ITERS, dklen=32)


def _keystream(key: bytes, n: int) -> bytes:
    out = bytearray()
    ctr = 0
    while len(out) < n:
        out += hashlib.sha256(key + ctr.to_bytes(8, "big")).digest()
        ctr += 1
    return bytes(out[:n])


def _xor(data: bytes, stream: bytes) -> bytes:
    return bytes(a ^ b for a, b in zip(data, stream))


def seal(plaintext: bytes) -> str:
    """Return a base64 blob: salt || hmac(salt||ct) || ct."""
    salt = os.urandom(_SALT_N)
    key = _key(salt)
    ct = _xor(plaintext, _keystream(key, len(plaintext)))
    tag = hmac.new(key, salt + ct, hashlib.sha256).digest()
    return base64.b64encode(salt + tag + ct).decode("ascii")


def unseal(blob: str) -> bytes:
    """Reverse seal(); raise ValueError if the blob was tampered with."""
    raw = base64.b64decode(blob.strip().encode("ascii"))
    salt, tag, ct = raw[:_SALT_N], raw[_SALT_N:_SALT_N + _TAG_N], raw[_SALT_N + _TAG_N:]
    key = _key(salt)
    if not hmac.compare_digest(tag, hmac.new(key, salt + ct, hashlib.sha256).digest()):
        raise ValueError("credits blob failed integrity check")
    return _xor(ct, _keystream(key, len(ct)))
