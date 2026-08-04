"""credits — the 'support the maker' payload endpoint (deliberately low-key name).

/info returns the warm support copy + checkout methods + community-post links, decrypted at
request time from the sealed blob. No plaintext handles live in source or the frontend bundle.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.credits import service

PREFIX = "/api/credits"
router = APIRouter()


@router.get("/info")
def info():
    return service.info()
