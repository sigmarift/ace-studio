from __future__ import annotations

import secrets
import hashlib
import json
import time
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from app.core.jobs import jobs
from app.evolution import service
from app import __version__
from app.brain import engine

PREFIX = "/api/evolution"
router = APIRouter()

class StudyReq(BaseModel):
    expressions: list[str]
    fields: list[dict]
    categories: dict[str, str] = Field(default_factory=dict)
    scope: str = "selected"
    field_mode: str = "multiple"
    primary_field_id: str = ""
    mutation_methods: list[str] = Field(default_factory=lambda: list(service.MUTATION_METHODS))
    lookbacks: list[int] = Field(default_factory=lambda: list(service.WINDOWS))
    preset: str = "balanced"
    candidate_count: int = Field(30, ge=4, le=400)
    hypothesis: str = ""
    instrument: str = "EQUITY"
    region: str = "USA"
    delay: int = 1
    universe: str = "TOP3000"
    universes: list[str] = Field(default_factory=list)
    neutralizations: list[str] = Field(default_factory=lambda: ["INDUSTRY"])
    decay: int = Field(4, ge=0, le=100)
    truncation: float = Field(.08, ge=0, le=1)
    correlation_checks: bool = False
    final_walk_forward: bool = False
    random_seed: int | None = None


def _protocol(req: StudyReq) -> dict:
    if req.scope not in {"keep", "preserve", "selected", "same_dataset", "same_category"}: raise HTTPException(400, "Unknown field scope.")
    if req.preset not in service.PRESETS: raise HTTPException(400, "Unknown search preset.")
    if not req.expressions: raise HTTPException(400, "Add at least one seed expression.")
    if not req.fields: raise HTTPException(400, "Select fields in Data Explorer first.")
    if req.field_mode not in {"single", "multiple"}: raise HTTPException(400, "Unknown field mode.")
    unknown = set(req.mutation_methods) - set(service.MUTATION_METHODS)
    if unknown: raise HTTPException(400, f"Unknown mutation methods: {', '.join(sorted(unknown))}")
    if not req.mutation_methods: raise HTTPException(400, "Choose at least one evolution method.")
    lookbacks = sorted({int(x) for x in req.lookbacks if 1 <= int(x) <= 1000})
    if "horizon" in req.mutation_methods and not lookbacks:
        raise HTTPException(400, "Choose at least one lookback for horizon evolution.")
    p = req.model_dump(); expanded = dict(service.PRESETS[req.preset])
    unis = req.universes or [req.universe]
    if req.preset == "quick": unis, neuts = unis[:1], req.neutralizations[:1]
    else: neuts = req.neutralizations
    if not unis or not neuts: raise HTTPException(400, "Select at least one universe and neutralization.")
    configs = len(unis) * len(neuts)
    promoted = 0 if req.preset == "quick" else (
        max(expanded["elite_size"], (req.candidate_count + (2 if req.preset == "balanced" else 1)) //
            (3 if req.preset == "balanced" else 2)) if configs > 1 else 0)
    max_evaluations = req.candidate_count + min(req.candidate_count, promoted) * (configs - 1)
    mutations = list(dict.fromkeys(req.mutation_methods))
    if req.scope in {"keep", "preserve"}:
        mutations = [x for x in mutations if x != "field"]
    resolved_fields = list(req.fields)
    if req.field_mode == "single":
        chosen = req.primary_field_id or str(req.fields[0].get("id") or "")
        resolved_fields = [f for f in req.fields if str(f.get("id") or "") == chosen]
        if not resolved_fields: raise HTTPException(400, "Choose one selected field for single-field evolution.")
    if req.field_mode == "multiple" and req.scope in {"same_dataset", "same_category"}:
        from app.catalog.service import compatible_fields, local_fields
        by_id = {f.get("id"): f for f in resolved_fields}
        if req.scope == "same_dataset":
            additions = [field for base in req.fields for field in compatible_fields(base.get("id"),
                req.instrument, req.region, req.delay, unis[0], "same_dataset", req.candidate_count)]
        else:
            selected_categories = {str(f.get("category") or req.categories.get(str(f.get("id")), ""))
                                   for f in req.fields} - {""}
            additions = [f for f in local_fields([], req.instrument, req.region, req.delay, unis[0])
                         if f.get("category") in selected_categories]
        for field in additions[:req.candidate_count * 2]:
                by_id.setdefault(field["id"], field)
        resolved_fields = list(by_id.values())
    p.update(expanded)
    p["fields"] = resolved_fields
    p["field_mode"] = req.field_mode
    p["primary_field_id"] = resolved_fields[0].get("id") if req.field_mode == "single" else ""
    p["categories"] = {**req.categories,
        **{f["id"]: f.get("category", "") for f in resolved_fields if f.get("id")}}
    atlas = service.operator_atlas_catalog()
    p.update({"universes": unis, "neutralizations": neuts,
        "max_evaluations": max_evaluations,
        "catalog_policy": "selected",
        "max_catalog_fields": req.candidate_count, "economic_review": False,
        "concurrency": 3, "baselines": [], "direction": {"allowed_mutations": mutations,
            "operator_atlas": atlas, "windows": lookbacks or service.WINDOWS},
        "random_seed": req.random_seed if req.random_seed is not None else secrets.randbelow(2**31),
        "specification": {"application_version": __version__, "created_at": time.time(),
            "mutation_grammar": service.MUTATION_GRAMMAR_VERSION,
            "operator_reference_hash": hashlib.sha256(json.dumps(atlas, sort_keys=True).encode("utf-8")).hexdigest(),
            "operator_count": len(atlas)}})
    return p

@router.post("/preview")
def preview(req: StudyReq): return service.preview(_protocol(req))

def _submit(run_id: int, protocol: dict):
    def task(progress, should_cancel):
        return service.run_evolution(run_id=run_id, protocol=protocol, progress=progress, should_cancel=should_cancel)
    return jobs.submit("evolution-study", task)

@router.post("/runs")
def create(req: StudyReq):
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))
    protocol = _protocol(req); report = service.preview(protocol)
    if not report["valid_seeds"]: raise HTTPException(400, "None of the seeds passed validation.")
    protocol["expressions"] = report["valid_seeds"]
    protocol["planned_candidates"] = report["generated_candidates"]
    run_id = service.create_run(protocol)
    return {"run_id": run_id, "job_id": _submit(run_id, protocol), "preview": report}

@router.get("/jobs/{job_id}")
def job(job_id: str):
    out = jobs.get(job_id)
    if not out: raise HTTPException(404, "No such evolution job.")
    return out

@router.post("/runs/{run_id}/cancel")
def cancel(run_id: int, job_id: str): return {"cancelled": jobs.cancel(job_id), "run_id": run_id}

@router.post("/runs/{run_id}/resume")
def resume(run_id: int):
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))
    row = service.get_run(run_id)
    if not row: raise HTTPException(404, "No such evolution run.")
    if row["status"] == "done": return {"run_id": run_id, "status": "done"}
    return {"run_id": run_id, "job_id": _submit(run_id, row["protocol"])}

@router.post("/runs/{run_id}/reproduce")
def reproduce(run_id: int):
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))
    row = service.get_run(run_id)
    if not row: raise HTTPException(404, "No such evolution run.")
    protocol = row["protocol"]; new_id = service.create_run(protocol)
    return {"run_id": new_id, "job_id": _submit(new_id, protocol)}

@router.get("/runs")
def runs(limit: int = 30): return {"runs": service.list_runs(limit)}

@router.get("/runs/{run_id}")
def detail(run_id: int):
    out = service.get_run(run_id)
    if not out: raise HTTPException(404, "No such evolution run.")
    return out
