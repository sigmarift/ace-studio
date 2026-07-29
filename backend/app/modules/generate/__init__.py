"""Generation module — deep single-field / ≤2-category multi-field LLM generation, static
validation, the operator list (for autocomplete + checks), and the Prompt Library."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.jobs import jobs
from app.generation import service

PREFIX = "/api/generate"
router = APIRouter()


class GenReq(BaseModel):
    mode: str = "single"                 # single | multi
    prompt: str = ""
    region: str = "USA"
    delay: int = 1
    instrument: str = "EQUITY"
    universe: str = "TOP3000"
    dataset_names: list[str] = []
    fields: list[dict] = []
    categories: dict[str, str] = {}      # field_id -> category
    max_operators: int = 4
    n: int = 12
    repair_rounds: int = 2
    region_note: str = ""


@router.post("/run")
def run(req: GenReq):
    if not req.fields:
        raise HTTPException(400, "Select datafields first — generation is grounded in your data.")

    def task(progress, should_cancel):
        return service.run_generation(
            mode=req.mode, prompt=req.prompt, region=req.region, delay=req.delay,
            instrument=req.instrument, universe=req.universe, dataset_names=req.dataset_names,
            fields=req.fields, categories=req.categories, max_operators=req.max_operators,
            n=req.n, repair_rounds=req.repair_rounds, region_note=req.region_note, progress=progress)

    return {"job_id": jobs.submit("generate", task)}


@router.get("/jobs/{jid}")
def job(jid: str):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404, "no such job")
    return j


class ValidateReq(BaseModel):
    expressions: list[str]
    fields: list[dict] = []
    max_operators: int = 4
    multi_field: bool = False


@router.post("/validate")
def validate(req: ValidateReq):
    return service.validate_expressions(req.expressions, req.fields, req.max_operators, req.multi_field)


@router.get("/operators")
def operators():
    try:
        ops = service.operators_list()
    except Exception as e:  # noqa: BLE001 — clean message if no session
        raise HTTPException(409, str(e))
    return {"count": len(ops), "operators": ops}


# ── prompt library ───────────────────────────────────────────────────────────────────

@router.get("/prompts")
def prompts(scope: str = ""):
    return {"prompts": service.list_prompts(scope)}


@router.post("/prompts/{pid}/delete")
def delete_prompt(pid: int):
    service.delete_prompt(pid)
    return {"ok": True}
