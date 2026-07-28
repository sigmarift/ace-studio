"""Meta module — app-wide metadata the frontend shell needs at boot: the navigation
map (so the sidebar/header render from one source of truth) and build info.

The navigation map lives on the backend deliberately: as modules come online they can
contribute or gate screens, and the tier/entitlement system can later hide or unlock
routes without a frontend change.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.core.config import get_settings

router = APIRouter()

# groups the sidebar renders, in order. `ready=False` screens show a "coming soon"
# placeholder until their module lands in a later phase.
NAV = [
    {"group": "Overview", "items": [
        {"id": "command", "path": "/", "label": "Command Center", "icon": "grid", "ready": True},
    ]},
    {"group": "Research", "items": [
        {"id": "data", "path": "/data", "label": "Data Explorer", "icon": "database", "ready": False},
        {"id": "knowledge", "path": "/knowledge", "label": "Knowledge Graph", "icon": "share", "ready": False},
        {"id": "research", "path": "/research", "label": "Research Lab", "icon": "flask", "ready": False},
        {"id": "strategies", "path": "/strategies", "label": "Strategy Atlas", "icon": "compass", "ready": False},
        {"id": "prompts", "path": "/prompts", "label": "Prompt Library", "icon": "bookmark", "ready": False},
    ]},
    {"group": "Build", "items": [
        {"id": "templates", "path": "/templates", "label": "Template Studio", "icon": "layout", "ready": False},
        {"id": "generate", "path": "/generate", "label": "Generation", "icon": "sparkles", "ready": False},
    ]},
    {"group": "Run", "items": [
        {"id": "simulate", "path": "/simulate", "label": "Simulation", "icon": "play", "ready": False},
        {"id": "super", "path": "/super", "label": "SuperAlpha", "icon": "star", "ready": False},
    ]},
    {"group": "Analyse", "items": [
        {"id": "results", "path": "/results", "label": "Results & Analytics", "icon": "chart", "ready": False},
        {"id": "portfolio", "path": "/portfolio", "label": "Correlation & Portfolio", "icon": "grid2", "ready": False},
        {"id": "operators", "path": "/operators", "label": "Operator Atlas", "icon": "list", "ready": False},
        {"id": "regions", "path": "/regions", "label": "Region & Universe Atlas", "icon": "globe", "ready": False},
    ]},
    {"group": "System", "items": [
        {"id": "tier", "path": "/tier", "label": "Success & Donation", "icon": "heart", "ready": False},
        {"id": "settings", "path": "/settings", "label": "Settings", "icon": "settings", "ready": False},
        {"id": "support", "path": "/support", "label": "Support", "icon": "help", "ready": False},
    ]},
]


@router.get("/nav")
def nav():
    return {"nav": NAV}


@router.get("/info")
def info():
    s = get_settings()
    return {"app": s.app_name, "version": s.version}
