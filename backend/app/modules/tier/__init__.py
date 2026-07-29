"""Success & Donation module — the device's tier plus the live success scorecard that the
donation ask is tied to. The studio invites support only after it has demonstrably helped."""

from __future__ import annotations

from fastapi import APIRouter

from app.entitlement import service as ent
from app.analytics import service as analytics

PREFIX = "/api/tier"
router = APIRouter()


@router.get("/status")
def status():
    s = ent.status()
    summary = analytics.summary()
    s["success"] = {"total": summary["total"], "passed": summary["passed"],
                    "success_rate": summary["success_rate"]}
    return s
