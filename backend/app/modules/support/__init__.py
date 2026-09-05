"""Support module — an in-app issue reporter that forwards to a collector the maintainer hosts.

No secret is baked into the build: the collector URL lives in `support_url.txt` (and an optional
shared nonce in `support_token.txt`) placed next to the exe (frozen) or at the repo root (source).
Until that file exists the reporter reports itself as unconfigured, and the UI offers a copy-report
fallback. The backend attaches app version / OS / (optional) recent log tail so reports are useful.
"""

from __future__ import annotations

import platform
import sys
import json
from datetime import date
from pathlib import Path

from fastapi import APIRouter
from pydantic import BaseModel

from app.core.config import get_settings

PREFIX = "/api/support"
router = APIRouter()


def _cfg(name: str) -> str:
    """Read a config file from: next to the exe (frozen), the data dir, or the repo root (source)."""
    cands: list[Path] = []
    if getattr(sys, "frozen", False):
        cands.append(Path(sys.executable).resolve().parent / name)
    try:
        cands.append(Path(get_settings().data_dir) / name)
    except Exception:
        pass
    cands.append(Path(__file__).resolve().parents[4] / name)   # backend/app/modules/support -> repo root
    for c in cands:
        try:
            if c.exists():
                return c.read_text(encoding="utf-8").strip()
        except Exception:
            pass
    return ""


def _version() -> str:
    try:
        from app.update.service import current_version
        return current_version()
    except Exception:
        try:
            return get_settings().version
        except Exception:
            return "0.0.0"


def _log_tail(limit: int = 6000) -> str:
    bases: list[Path] = []
    if getattr(sys, "frozen", False):
        bases.append(Path(sys.executable).resolve().parent)
    try:
        bases.append(Path(get_settings().data_dir))
    except Exception:
        pass
    for base in bases:
        for name in ("ace.log", "ace_studio.log"):
            try:
                p = base / name
                if p.exists():
                    return p.read_text(encoding="utf-8", errors="replace")[-limit:]
            except Exception:
                pass
    return ""


@router.get("/status")
def status():
    """Whether an issue-reporting collector is configured (so the UI can adapt)."""
    from app.core.device import installation_id
    prefs = _telemetry_prefs()
    return {"configured": bool(_cfg("support_url.txt")), "telemetry_enabled": bool(prefs.get("enabled")),
            "installation": installation_id().split("-")[0]}


def _telemetry_path() -> Path:
    return Path(get_settings().data_dir) / "telemetry.json"


def _telemetry_prefs() -> dict:
    try: return json.loads(_telemetry_path().read_text(encoding="utf-8"))
    except Exception: return {"enabled": False}


class TelemetryPreference(BaseModel):
    enabled: bool


@router.post("/telemetry/preferences")
def telemetry_preferences(req: TelemetryPreference):
    p = _telemetry_prefs(); p["enabled"] = req.enabled
    _telemetry_path().parent.mkdir(parents=True, exist_ok=True)
    _telemetry_path().write_text(json.dumps(p, indent=2), encoding="utf-8")
    return {"ok": True, "enabled": req.enabled}


@router.post("/telemetry/ping")
def telemetry_ping():
    """Opt-in, at-most-daily anonymous installation heartbeat."""
    p, today = _telemetry_prefs(), date.today().isoformat()
    if not p.get("enabled"): return {"ok": True, "sent": False, "reason": "disabled"}
    if p.get("last_sent") == today and p.get("last_version") == _version():
        return {"ok": True, "sent": False, "reason": "already sent"}
    url, token = _cfg("support_url.txt"), _cfg("support_token.txt")
    if not url: return {"ok": False, "sent": False, "error": "Usage counting is not configured."}
    from app.core.device import installation_id
    headers = {"User-Agent": "ace-studio-usage", "Content-Type": "application/json"}
    if token: headers["Authorization"] = f"Bearer {token}"
    try:
        import requests
        r = requests.post(url, json={"kind": "telemetry", "installation_id": installation_id(),
                          "version": _version(), "os": platform.system()}, headers=headers, timeout=10)
        if not 200 <= r.status_code < 300:
            return {"ok": False, "sent": False, "error": f"Collector returned HTTP {r.status_code}."}
        p.update({"last_sent": today, "last_version": _version()})
        _telemetry_path().write_text(json.dumps(p, indent=2), encoding="utf-8")
        return {"ok": True, "sent": True}
    except Exception as e:
        return {"ok": False, "sent": False, "error": str(e).splitlines()[0][:160]}


class ReportReq(BaseModel):
    category: str = "bug"          # bug | idea | question
    message: str
    email: str = ""
    include_logs: bool = False


@router.post("/report")
def report(req: ReportReq):
    if not (req.message or "").strip():
        return {"ok": False, "error": "Write a short description first."}
    url = _cfg("support_url.txt")
    if not url:
        return {"ok": False, "configured": False,
                "error": "The issue reporter isn't set up yet — copy your report and send it to the maintainer."}
    token = _cfg("support_token.txt")
    payload = {
        "category": req.category, "message": req.message.strip(), "email": req.email.strip(),
        "app": getattr(get_settings(), "app_name", "ACE Studio"), "version": _version(),
        "os": f"{platform.system()} {platform.release()}", "python": platform.python_version(),
    }
    if req.include_logs:
        tail = _log_tail()
        if tail:
            payload["logs"] = tail
    headers = {"User-Agent": "ace-studio-support", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        import requests
        r = requests.post(url, json=payload, headers=headers, timeout=15)
        if 200 <= r.status_code < 300:
            return {"ok": True, "configured": True}
        return {"ok": False, "configured": True, "error": f"The collector returned HTTP {r.status_code}."}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "configured": True, "error": str(e).splitlines()[0][:160]}
