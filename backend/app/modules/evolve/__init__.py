from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.core.jobs import jobs
from app.evolution import service

PREFIX = "/api/evolve"
router = APIRouter()


class EvolveReq(BaseModel):
    expressions: list[str]
    hypothesis: str = ""
    fields: list[dict] = []
    categories: dict[str, str] = {}
    region: str = "USA"
    delay: int = 1
    instrument: str = "EQUITY"
    universes: list[str] = ["TOP3000"]
    neutralizations: list[str] = ["INDUSTRY"]
    population_size: int = Field(12, ge=4, le=40)
    generations: int = Field(4, ge=1, le=20)
    max_evaluations: int = Field(80, ge=4, le=400)
    elite_size: int = Field(4, ge=2, le=12)
    max_operators: int = Field(6, ge=1, le=20)
    mutation_rate: float = Field(0.8, ge=0.05, le=1.0)
    decay: int = 4
    truncation: float = 0.08
    concurrency: int = 3
    economic_review: bool = True
    correlation_checks: bool = False
    final_walk_forward: bool = False
    catalog_policy: str = "selected"  # selected|same_dataset|semantic|underexplored
    max_catalog_fields: int = Field(40, ge=1, le=300)
    direction: dict = {}
    baselines: list[dict] = []


class AlphaSeedReq(BaseModel):
    alpha_ids: list[str]
    fields: list[dict] = []
    instrument: str = "EQUITY"
    region: str = "USA"
    delay: int = 1
    universe: str = "TOP3000"


class DirectionReq(BaseModel):
    hypothesis: str = ""
    expressions: list[str]
    fields: list[dict]
    categories: dict[str, str] = {}
    instrument: str = "EQUITY"
    region: str = "USA"
    delay: int = 1
    universes: list[str] = ["TOP3000"]
    baselines: list[dict] = []


class HypothesisReq(BaseModel):
    fields: list[dict]
    instrument: str = "EQUITY"
    region: str = "USA"
    delay: int = 1
    universe: str = "TOP3000"
    seed_expressions: list[str] = []


@router.post("/seeds/import")
def import_seeds(req: AlphaSeedReq):
    if not req.alpha_ids: raise HTTPException(400, "Enter at least one BRAIN alpha ID.")
    if not req.fields: raise HTTPException(400, "Select target datafields in Data Explorer first.")
    def task(progress, should_cancel):
        return service.import_alpha_seeds(req.alpha_ids, req.fields, req.instrument, req.region,
                                          req.delay, req.universe, progress)
    return {"job_id": jobs.submit("import-alpha-seeds", task)}


@router.get("/seeds/available")
def available_seeds(limit: int = 100): return {"alphas": service.available_alpha_seeds(limit)}


@router.post("/direction")
def direction(req: DirectionReq):
    if not req.expressions: raise HTTPException(400, "Add or import at least one seed expression.")
    if not req.fields: raise HTTPException(400, "Select target fields in Data Explorer first.")
    def task(progress, should_cancel):
        progress(total=1, done=0, message="designing one bounded evolution protocol…")
        out = service.suggest_direction(**req.model_dump())
        progress(total=1, done=1, message="evolution protocol ready")
        return out
    return {"job_id": jobs.submit("suggest-evolution-direction", task)}


@router.post("/hypothesis")
def hypothesis(req: HypothesisReq):
    if not req.fields: raise HTTPException(400, "Select fields in Data Explorer first.")
    def task(progress, should_cancel):
        progress(total=1, done=0, message="drafting a data-grounded hypothesis…")
        out = service.suggest_hypothesis(**req.model_dump())
        progress(total=1, done=1, message="hypothesis ready")
        return out
    return {"job_id": jobs.submit("suggest-evolution-hypothesis", task)}


@router.post("/run")
def run(req: EvolveReq):
    if not req.expressions: raise HTTPException(400, "Add at least one seed expression.")
    if req.economic_review and not req.hypothesis.strip():
        raise HTTPException(400, "State a hypothesis before enabling LLM economic review.")
    if not req.fields: raise HTTPException(400, "Select the datafields allowed in this experiment.")
    if not req.universes or not req.neutralizations:
        raise HTTPException(400, "Select at least one universe and neutralization.")
    if req.catalog_policy not in {"selected", "same_dataset", "semantic", "underexplored"}:
        raise HTTPException(400, "Unknown catalog mutation policy.")
    run_id = service.create_run(req.model_dump())
    def task(progress, should_cancel):
        return service.run_evolution(run_id=run_id, protocol=req.model_dump(), progress=progress,
                                     should_cancel=should_cancel)
    return {"job_id": jobs.submit("genetic-optimizer", task), "run_id": run_id}


@router.get("/jobs/{jid}")
def job(jid: str):
    j = jobs.get(jid)
    if not j: raise HTTPException(404, "no such job")
    return j


@router.post("/jobs/{jid}/cancel")
def cancel(jid: str):
    return {"cancelled": jobs.cancel(jid)}


@router.get("/runs")
def runs(limit: int = 30):
    return {"runs": service.list_runs(limit)}


@router.get("/runs/{run_id}")
def run_detail(run_id: int):
    out = service.get_run(run_id)
    if not out: raise HTTPException(404, "no such evolution run")
    return out
