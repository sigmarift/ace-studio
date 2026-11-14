"""Meta module — app-wide metadata the frontend shell needs at boot: the navigation
map (so the sidebar/header render from one source of truth) and build info.

The navigation map lives on the backend deliberately: as modules come online they can
contribute or gate screens, and deployment configuration can later hide or unlock
routes without a frontend change.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.core.config import get_settings

router = APIRouter()

# groups the sidebar renders, in order. `ready=False` screens show a "coming soon"
# placeholder until their module lands in a later phase.
# Four steps in the order research happens. Everything else lives under Advanced, collapsed
# by default, so the sidebar shows the workflow rather than every tool. Settings is the gear icon.
NAV = [
    {"group": "Ideas", "items": [
        {"id": "data", "path": "/data", "label": "Data Explorer", "icon": "database", "ready": True},
        {"id": "templates", "path": "/templates", "label": "Template Studio", "icon": "layout", "ready": True},
        {"id": "generate", "path": "/generate", "label": "Alpha Lab", "icon": "flask", "ready": True},
        {"id": "autopilot", "path": "/autopilot", "label": "AutoPilot", "icon": "flask", "ready": True},
    ]},
    {"group": "Test", "items": [
        {"id": "overnight", "path": "/", "label": "Overnight Run", "icon": "play", "ready": True},
        {"id": "simulate", "path": "/simulate", "label": "Simulation", "icon": "play", "ready": True},
    ]},
    {"group": "Review", "items": [
        {"id": "results", "path": "/results", "label": "Results", "icon": "chart", "ready": True},
        {"id": "account", "path": "/my-alphas", "label": "My Alphas", "icon": "footprint", "ready": True},
        {"id": "portfolio", "path": "/portfolio", "label": "Portfolio Lab", "icon": "network", "ready": True},
    ]},
    {"group": "Advanced", "collapsed": True, "items": [
        {"id": "command", "path": "/overview", "label": "System Overview", "icon": "grid", "ready": True},
        {"id": "catalog", "path": "/catalog", "label": "Data Catalog", "icon": "catalog", "ready": True},
        {"id": "strategies", "path": "/strategies", "label": "Strategy Lab", "icon": "share", "ready": True},
        {"id": "prompts", "path": "/prompts", "label": "Prompt Library", "icon": "bookmark", "ready": True},
        {"id": "evolution", "path": "/evolution", "label": "Evolution Lab", "icon": "diff", "ready": True},
        {"id": "super", "path": "/super", "label": "SuperAlpha", "icon": "star", "ready": True},
        {"id": "graph", "path": "/graph", "label": "Research Graph", "icon": "share", "ready": True},
        {"id": "operators", "path": "/operators", "label": "Operator Atlas", "icon": "list", "ready": True},
        {"id": "regions", "path": "/regions", "label": "Transfer Lab", "icon": "globe", "ready": True},
    ]},
]


@router.get("/nav")
def nav():
    return {"nav": NAV}


@router.get("/info")
def info():
    s = get_settings()
    return {"app": s.app_name, "version": s.version}


@router.get("/jobs")
def jobs_list(limit: int = 40):
    """All recent background jobs (running first) for the global job tray."""
    from app.core.jobs import jobs
    return {"jobs": jobs.list_recent(limit)}


@router.get("/jobs/{job_id}")
def job_detail(job_id: str):
    from app.core.jobs import jobs
    row=jobs.get(job_id)
    if not row:
        from fastapi import HTTPException
        raise HTTPException(404,"no such job")
    return row


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    """One cancellation endpoint for the global header tray, regardless of job kind."""
    from app.core.jobs import jobs
    return {"cancelled": jobs.cancel(job_id)}
