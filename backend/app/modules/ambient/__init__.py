"""Ambient module — free background music to make research fun.

Primary source: the Jamendo API (free, royalty-free tracks) — a real playlist of songs with
titles, artists and cover art. Only the PUBLIC client_id is used (safe to ship; it's meant for
client apps and is rate-limited). The Jamendo secret is NOT used or stored — track reads don't
need it, and embedding a secret in shared builds would leak it. Set ACE_JAMENDO_CLIENT_ID to
override the id. Falls back to always-on SomaFM streams if Jamendo is unreachable, so the player
is never empty. The browser plays the returned URL directly in an <audio> element.
"""
from __future__ import annotations

import os

import requests
from fastapi import APIRouter

PREFIX = "/api/ambient"
router = APIRouter()

JAMENDO_CLIENT_ID = os.environ.get("ACE_JAMENDO_CLIENT_ID", "b7832282")

# Genre -> Jamendo tag (fuzzytags is forgiving on spelling/synonyms).
_TAGS = {
    "ambient": "ambient",
    "lofi": "lofi",
    "classical": "classical",
    "jazz": "jazz",
    "nature": "relaxation",
}

# Reliable royalty-free streams as a floor so the player always has something (SomaFM asks only
# for attribution). Used only if Jamendo returns nothing.
_CURATED = [
    {"name": "Drone Zone", "artist": "SomaFM", "url": "https://ice1.somafm.com/dronezone-128-mp3", "image": ""},
    {"name": "Groove Salad", "artist": "SomaFM", "url": "https://ice1.somafm.com/groovesalad-128-mp3", "image": ""},
    {"name": "Space Station", "artist": "SomaFM", "url": "https://ice1.somafm.com/spacestation-128-mp3", "image": ""},
]


def _jamendo(tag: str, limit: int) -> list:
    try:
        r = requests.get(
            "https://api.jamendo.com/v3.0/tracks/",
            params={
                "client_id": JAMENDO_CLIENT_ID, "format": "json", "limit": limit,
                "fuzzytags": _TAGS.get(tag, tag), "audioformat": "mp32",
                "include": "musicinfo", "order": "popularity_total", "boost": "popularity_month",
            },
            headers={"User-Agent": "ACE-Studio/1.0"}, timeout=8)
        if r.status_code != 200:
            return []
        out = []
        for t in r.json().get("results", []):
            url = (t.get("audio") or "").strip()
            name = (t.get("name") or "").strip()
            if url and name:
                out.append({
                    "name": name[:60], "artist": (t.get("artist_name") or "").strip()[:40],
                    "url": url, "image": t.get("image") or t.get("album_image") or "",
                    "duration": t.get("duration") or 0,
                })
        return out
    except Exception:
        return []


@router.get("/stations")
def stations(tag: str = "ambient", limit: int = 20):
    """A playlist of tracks for a genre tag from Jamendo; curated streams as a fallback."""
    tag = (tag or "ambient").lower().strip()
    tracks = _jamendo(tag, limit)
    if tracks:
        return {"tag": tag, "stations": tracks, "source": "jamendo"}
    return {"tag": tag, "stations": _CURATED, "source": "curated"}
