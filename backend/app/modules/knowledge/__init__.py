"""Knowledge module — the cross-region intelligence surface.

Read-only queries over the knowledge DB (which is populated automatically by the data
module on every fetch). `on_startup` ensures the schema exists.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.db.base import init_db
from app.knowledge import service

PREFIX = "/api/knowledge"
router = APIRouter()


def on_startup():
    init_db()


@router.get("/overview")
def overview():
    return service.overview()


@router.get("/dataset/{dataset_id}/twins")
def dataset_twins(dataset_id: str, region: str = "USA", delay: int = 1):
    return service.dataset_twins(dataset_id, region, delay)


@router.get("/dataset/{dataset_id}/similar")
def similar(dataset_id: str, region: str = "USA", delay: int = 1):
    return {"dataset_id": dataset_id, "similar": service.similar_datasets(dataset_id, region, delay)}


@router.get("/field/{field_id}/equivalents")
def field_equivalents(field_id: str, region: str = "USA", delay: int = 1):
    return service.field_equivalents(field_id, region, delay)
