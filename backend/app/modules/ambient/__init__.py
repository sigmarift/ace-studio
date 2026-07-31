"""Ambient module — free background music to make research fun.

Stations come from the free, NO-KEY radio-browser.info directory (by tag: ambient / lofi /
classical / jazz / nature) so there's genuine variety, with a curated fallback of always-on
streams (SomaFM) so the player still works if the directory is unreachable. The browser plays
the returned stream URL directly in an <audio> element — nothing is proxied or stored.
"""
from __future__ import annotations

import requests
from fastapi import APIRouter

PREFIX = "/api/ambient"
router = APIRouter()

# radio-browser has no single host; these mirrors rotate. We try them in order.
_SERVERS = [
    "https://de1.api.radio-browser.info",
    "https://nl1.api.radio-browser.info",
    "https://at1.api.radio-browser.info",
]

# Reliable, genuinely-free streams as a floor so the player is never empty (SomaFM asks only for
# attribution). Live radio-browser results are added on top for variety.
_CURATED = {
    "ambient": [
        {"name": "SomaFM · Drone Zone", "url": "https://ice1.somafm.com/dronezone-128-mp3"},
        {"name": "SomaFM · Space Station", "url": "https://ice1.somafm.com/spacestation-128-mp3"},
        {"name": "SomaFM · Deep Space One", "url": "https://ice1.somafm.com/deepspaceone-128-mp3"},
    ],
    "lofi": [
        {"name": "SomaFM · Groove Salad", "url": "https://ice1.somafm.com/groovesalad-128-mp3"},
        {"name": "SomaFM · Groove Salad Classic", "url": "https://ice1.somafm.com/gsclassic-128-mp3"},
    ],
    "classical": [
        {"name": "SomaFM · Groove Salad", "url": "https://ice1.somafm.com/groovesalad-128-mp3"},
    ],
    "jazz": [
        {"name": "SomaFM · Sonic Universe", "url": "https://ice1.somafm.com/sonicuniverse-128-mp3"},
    ],
    "nature": [
        {"name": "SomaFM · Drone Zone", "url": "https://ice1.somafm.com/dronezone-128-mp3"},
    ],
}


def _radio_browser(tag: str, limit: int) -> list:
    for base in _SERVERS:
        try:
            r = requests.get(
                f"{base}/json/stations/bytag/{tag}",
                params={"limit": limit, "hidebroken": "true", "order": "clickcount", "reverse": "true"},
                headers={"User-Agent": "ACE-Studio/1.0"}, timeout=6)
            if r.status_code != 200:
                continue
            out = []
            for s in r.json():
                url = (s.get("url_resolved") or s.get("url") or "").strip()
                name = (s.get("name") or "").strip()
                if url and name:
                    out.append({"name": name[:60], "url": url,
                                "codec": s.get("codec", ""), "bitrate": s.get("bitrate", 0)})
            if out:
                return out
        except Exception:
            continue
    return []


@router.get("/stations")
def stations(tag: str = "ambient", limit: int = 15):
    """Stations for a genre tag. Live radio-browser results first (variety), curated always-on
    streams appended so the list is never empty."""
    tag = (tag or "ambient").lower().strip()
    live = _radio_browser(tag, limit)
    floor = _CURATED.get(tag) or _CURATED["ambient"]
    seen, merged = set(), []
    for s in live + floor:
        if s["url"] in seen:
            continue
        seen.add(s["url"])
        merged.append(s)
    return {"tag": tag, "stations": merged[:limit], "source": "radio-browser" if live else "curated"}
