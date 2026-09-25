from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.core.jobs import jobs
from app.forge import service

PREFIX = "/api/forge"
router = APIRouter()


class ForgeReq(BaseModel):
    dataset_ids: list[str]
    region: str = "USA"
    delay: int = 1
    universe: str = "TOP3000"
    instrument: str = "EQUITY"
    mode: str = "single"
    field_ids: list[str] = []
    candidate_budget: int = Field(120, ge=12, le=1000)
    concurrency: int = Field(3, ge=3, le=8)
    max_operators: int = Field(6, ge=1, le=20)
    seed: int = 731


@router.post("/preview")
def preview(req: ForgeReq):
    try:
        return service.preview(dataset_ids=req.dataset_ids, region=req.region, delay=req.delay,
                               universe=req.universe, instrument=req.instrument, mode=req.mode,
                               field_ids=req.field_ids)
    except Exception as exc:
        raise HTTPException(400, str(exc))


@router.post("/run")
def run(req: ForgeReq):
    def task(progress, should_cancel):
        return service.run(dataset_ids=req.dataset_ids, region=req.region, delay=req.delay,
                           universe=req.universe, instrument=req.instrument, mode=req.mode,
                           field_ids=req.field_ids, candidate_budget=req.candidate_budget,
                           concurrency=req.concurrency, max_operators=req.max_operators,
                           seed=req.seed, progress=progress, should_cancel=should_cancel)
    return {"job_id": jobs.submit("autopilot", task)}


@router.get("/jobs/{jid}")
def job(jid: str):
    row = jobs.get(jid)
    if not row:
        raise HTTPException(404, "no such AutoPilot job")
    # JobManager progress is intentionally flat because Simulation/Evolution share it.
    # AutoPilot exposes a stable nested view as well so the UI never has to guess where
    # live phase/sample/worker telemetry lives. Keep the flat fields for compatibility.
    status = str(row.get("status") or "")
    active = bool(jobs.is_active(jid)) and status in {"running", "cancelling"}
    if status in {"queued", "running", "cancelling"} and not active:
        # Defensive reconciliation: persisted job rows are history, not proof that a worker
        # still exists in this backend process. AutoPilot has no resume endpoint today.
        status = "interrupted"
        row["status"] = status
        row["message"] = "This AutoPilot run is no longer active. Start a new run."
    row["active"] = active
    row["recoverable"] = False
    high_level = row.get("autopilot_stage") or row.get("phase") or ("planning" if active else "complete")
    row["progress"] = {
        "message": row.get("message") or "",
        "phase": high_level,
        "engine_phase": row.get("phase") or "planning",
        "done": int(row.get("done") or 0),
        "total": int(row.get("total") or 0),
        "sample": row.get("sample") or [],
        "sample_candidates": row.get("sample_candidates") or [],
        "strategy_allocation": row.get("strategy_allocation") or {},
        "proposal_count": int(row.get("proposal_count") or 0),
        "validated_count": int(row.get("validated_count") or 0),
        "survivor_count": int(row.get("survivor_count") or 0),
        "worker_total": int(row.get("worker_total") or 0),
        "worker_active": int(row.get("worker_active") or 0),
        "queued_configs": int(row.get("queued_configs") or 0),
        "inflight_configs": int(row.get("inflight_configs") or 0),
        "configs_succeeded": int(row.get("configs_succeeded") or 0),
        "configs_failed": int(row.get("configs_failed") or 0),
        "throughput_per_min": row.get("throughput_per_min"),
        "context_pairs_used": int(row.get("context_pairs_used") or 0),
        "context_pairs_available": int(row.get("context_pairs_available") or 0),
    }
    return row


@router.post("/jobs/{jid}/cancel")
def cancel(jid: str):
    return {"cancelled": jobs.cancel(jid)}
