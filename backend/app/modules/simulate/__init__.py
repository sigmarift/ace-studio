"""Simulate module — run alphas across universes/neutralizations, judge them against the
success gate, tag with the user's own tags, and store results. The gate thresholds default
by delay (delay 0 is strict on Sharpe/Fitness) but the caller may override."""

from __future__ import annotations

import math

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.core.jobs import jobs
from app.simulation import service
from app.brain import engine
from app.db.base import SessionLocal
from app.db import models as M
import json, hashlib, re, time
from sqlalchemy import select

PREFIX = "/api/simulate"
router = APIRouter()


@router.get("/gate")
def gate(delay: int = 1):
    """The default gate thresholds for a delay — the UI shows these and lets the user edit."""
    t = service.gate_thresholds(delay)
    return {"delay": delay, "sharpe": t["sharpe"], "fitness": t["fitness"],
            "max_turnover": 0.70, "max_corr": 0.70}


class SimulationReq(BaseModel):
    expressions: list[str]
    region: str = "USA"
    delay: int = 1
    instrument: str = "EQUITY"
    universes: list[str] = ["TOP3000"]
    neutralizations: list[str] = ["INDUSTRY"]
    decay: int = 4
    truncation: float = 0.08
    test_period: str = "P0Y"
    pasteurization: str = "ON"
    unit_handling: str = "VERIFY"
    nan_handling: str = "OFF"
    max_trade: str = "OFF"
    visualization: bool = False
    concurrency: int = 3
    limit_of_multi: int = 10
    max_turnover: float = 0.70
    max_corr: float = 0.70
    # thresholds — default by delay when not supplied
    min_sharpe: float | None = None
    min_fitness: float | None = None
    # user-chosen tags (nothing hardcoded)
    tag: str = ""
    winner_tag: str = ""
    winner_color: str = "GREEN"
    tag_winners_above: float = 1.0
    # optional deeper checks (correlations live in the submission check)
    check_submission: bool = False
    get_pnl: bool = False
    get_stats: bool = False
    # Config-level sampling: randomize ALL configs (expr×universe×neutralization) then take a range.
    randomize: bool = False
    range_from: int = 0
    range_to: int = 0        # 0 = to the end
    random_seed: int | None = None
    # Exact-cache policy is explicit. Legacy booleans remain accepted for saved clients.
    cache_policy: str = "fresh"   # fresh | prefer_cache | cache_only
    reuse_cache: bool = False      # legacy alias for prefer_cache
    force_refresh: bool = False    # legacy hard override to fresh
    # P8 orchestration is a policy layer over the same simulator. Custom preserves the manual
    # concurrency/batch controls; Economy/Balanced/Aggressive choose bounded adaptive caps.
    resource_profile: str = "custom"   # custom | economy | balanced | aggressive
    adaptive_orchestration: bool = True


@router.post("/estimate")
def estimate(req: SimulationReq):
    """Explain exact semantic cache reuse before consuming BRAIN capacity."""
    out=service.estimate_exact_cache(
        expressions=req.expressions,region=req.region,delay=req.delay,instrument=req.instrument,
        universes=req.universes or ["TOP3000"],neutralizations=req.neutralizations or ["INDUSTRY"],
        decay=req.decay,truncation=req.truncation,test_period=req.test_period,pasteurization=req.pasteurization,
        unit_handling=req.unit_handling,nan_handling=req.nan_handling,max_trade=req.max_trade,visualization=req.visualization,
        check_submission=req.check_submission,get_pnl=req.get_pnl,get_stats=req.get_stats)
    resource=service.orchestration.estimate_plan(fresh_configurations=out["fresh"],profile=req.resource_profile,
        requested_concurrency=req.concurrency,requested_batch_size=req.limit_of_multi,adaptive=req.adaptive_orchestration)
    return {"expressions":len(set(x.strip() for x in req.expressions if x.strip())),
            "configurations":out["configurations"],"reusable":out["cache_hits"],
            "new_configurations":out["fresh"],"batches":resource["initial_batches"],
            "resource_plan":resource,"queue":out["queue"][:1000]}


@router.post("/run")
def run(req: SimulationReq):
    if not req.expressions:
        raise HTTPException(400, "No expressions to simulate.")
    policy = str(req.cache_policy or "").lower().strip()
    if req.force_refresh:
        policy = "fresh"
    elif policy not in {"fresh", "prefer_cache", "cache_only"}:
        policy = "prefer_cache" if req.reuse_cache else "fresh"
    # Fresh simulation is the normal path and must start immediately: do not scan the local exact
    # cache when the caller explicitly requested new BRAIN work. Prefer/cache-only modes still get
    # one bulk local estimate so we know whether a BRAIN session is needed.
    cache_est = None
    if policy != "fresh":
        cache_est=service.estimate_exact_cache(expressions=req.expressions,region=req.region,delay=req.delay,instrument=req.instrument,
            universes=req.universes or ["TOP3000"],neutralizations=req.neutralizations or ["INDUSTRY"],decay=req.decay,truncation=req.truncation,
            test_period=req.test_period,pasteurization=req.pasteurization,unit_handling=req.unit_handling,nan_handling=req.nan_handling,
            max_trade=req.max_trade,visualization=req.visualization,check_submission=req.check_submission,get_pnl=req.get_pnl,get_stats=req.get_stats)
    # Fresh always needs BRAIN. Prefer-cache needs BRAIN only for misses. Cache-only never contacts
    # BRAIN and may therefore be used while the session is offline.
    needs_brain = policy == "fresh" or (policy == "prefer_cache" and bool(cache_est and cache_est["fresh"] > 0))
    if needs_brain:
        try: engine.require_session_window(600)
        except engine.SessionExpired as e: raise HTTPException(409, str(e))
    t = service.gate_thresholds(req.delay)
    min_sharpe = req.min_sharpe if req.min_sharpe is not None else t["sharpe"]
    min_fitness = req.min_fitness if req.min_fitness is not None else t["fitness"]

    def task(progress, should_cancel):
        return service.run_simulation(
            expressions=req.expressions, region=req.region, delay=req.delay, instrument=req.instrument,
            universes=req.universes or ["TOP3000"], neutralizations=req.neutralizations or ["INDUSTRY"],
            decay=req.decay, truncation=req.truncation, test_period=req.test_period,
            pasteurization=req.pasteurization, unit_handling=req.unit_handling, nan_handling=req.nan_handling,
            max_trade=req.max_trade, visualization=req.visualization, concurrency=req.concurrency,
            limit_of_multi=req.limit_of_multi, max_turnover=req.max_turnover, min_sharpe=min_sharpe,
            min_fitness=min_fitness, max_corr=req.max_corr, tag=req.tag, winner_tag=req.winner_tag,
            winner_color=req.winner_color, tag_winners_above=req.tag_winners_above,
            check_submission=req.check_submission, get_pnl=req.get_pnl, get_stats=req.get_stats,
            randomize=req.randomize, range_from=req.range_from, range_to=req.range_to, random_seed=req.random_seed,
            reuse_cache=req.reuse_cache, force_refresh=req.force_refresh, cache_policy=policy,
            resource_profile=req.resource_profile, adaptive_orchestration=req.adaptive_orchestration,
            progress=progress, should_cancel=should_cancel)

    return {"job_id": jobs.submit("simulate", task, checkpoint={"endpoint": "/simulate/run", "payload": req.model_dump()})}


class StagedSimReq(SimulationReq):
    budget: int = 0              # max simulations; 0 = automatic from the staged estimate
    broaden: int = 2             # extra configurations for each promising expression
    bar_sharpe: float = 1.0      # promote when |Sharpe| reaches this (negatives are retried negated)
    bar_fitness: float = 0.7
    test_negations: bool = True


@router.post("/staged/plan")
def staged_plan(req: StagedSimReq):
    """Preview: configurations ranked by the user's own history, and manual vs staged cost."""
    from app.simulation import staged
    priors = staged.config_priors(req.region, req.delay, req.universes or ["TOP3000"], req.neutralizations or ["INDUSTRY"])
    n = len({x.strip() for x in req.expressions if x.strip()})
    return {"priors": priors, "expressions": n, **staged.estimate(n, len(priors), req.broaden)}


@router.post("/staged/run")
def staged_run(req: StagedSimReq):
    """Auto-configured run: screen on the best configuration, broaden only promising expressions."""
    from app.simulation import staged
    if not req.expressions:
        raise HTTPException(400, "No expressions to simulate.")
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))
    t = service.gate_thresholds(req.delay)
    min_sharpe = req.min_sharpe if req.min_sharpe is not None else t["sharpe"]
    min_fitness = req.min_fitness if req.min_fitness is not None else t["fitness"]

    def task(progress, should_cancel):
        def simulate(expressions, explicit_configs, stage):
            return service.run_simulation(
                expressions=expressions, region=req.region, delay=req.delay, instrument=req.instrument,
                universes=list(dict.fromkeys(c["universe"] for c in explicit_configs)),
                neutralizations=list(dict.fromkeys(c["neutralization"] for c in explicit_configs)),
                explicit_configs=explicit_configs, decay=req.decay, truncation=req.truncation, test_period=req.test_period,
                pasteurization=req.pasteurization, unit_handling=req.unit_handling, nan_handling=req.nan_handling,
                max_trade=req.max_trade, visualization=req.visualization, concurrency=req.concurrency,
                limit_of_multi=req.limit_of_multi, max_turnover=req.max_turnover, min_sharpe=min_sharpe,
                min_fitness=min_fitness, max_corr=req.max_corr, tag=req.tag, winner_tag=req.winner_tag,
                winner_color=req.winner_color, tag_winners_above=req.tag_winners_above,
                check_submission=req.check_submission, get_pnl=req.get_pnl, get_stats=req.get_stats,
                cache_policy="prefer_cache", resource_profile=req.resource_profile,
                adaptive_orchestration=req.adaptive_orchestration, progress=progress, should_cancel=should_cancel)
        return staged.run_staged(simulate=simulate, expressions=req.expressions, region=req.region, delay=req.delay,
                                 universes=req.universes or ["TOP3000"], neutralizations=req.neutralizations or ["INDUSTRY"],
                                 budget=req.budget, broaden=req.broaden, bar_sharpe=req.bar_sharpe,
                                 bar_fitness=req.bar_fitness, test_negations=req.test_negations,
                                 progress=progress, should_cancel=should_cancel)

    return {"job_id": jobs.submit("simulate", task, checkpoint={"endpoint": "/simulate/staged/run", "payload": req.model_dump()})}


class OvernightReq(StagedSimReq):
    hours: float = 8.0           # time budget; 0 = until the simulation budget is spent
    smart_order: bool = True     # most promising candidates first (from your own history)
    skip_dead: bool = True       # skip repeats of ideas that already failed here
    resource_profile: str = "aggressive"
    limit_of_multi: int = 10


@router.post("/overnight/plan")
def overnight_plan(req: OvernightReq):
    """Preview what tonight's run will do: order, skipped repeats and the staged cost."""
    from app.simulation import overnight, staged
    p = overnight.plan(req.expressions, req.region, req.delay, skip_dead=req.skip_dead)
    n = len(p["ordered"])
    priors = staged.config_priors(req.region, req.delay, req.universes or ["TOP3000"], req.neutralizations or ["INDUSTRY"])
    return {**p, "ordered": p["ordered"][:200], "candidates": n, **staged.estimate(n, len(priors), req.broaden)}


@router.post("/overnight")
def overnight_run(req: OvernightReq):
    """One button: smart order, staged screening, time budget, auto-renewed session, morning report."""
    from app.simulation import overnight, staged
    if not req.expressions:
        raise HTTPException(400, "No expressions to simulate.")
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))
    t = service.gate_thresholds(req.delay)
    min_sharpe = req.min_sharpe if req.min_sharpe is not None else t["sharpe"]
    min_fitness = req.min_fitness if req.min_fitness is not None else t["fitness"]

    def task(progress, should_cancel):
        def simulate(expressions, explicit_configs, stage, stop):
            return service.run_simulation(
                expressions=expressions, region=req.region, delay=req.delay, instrument=req.instrument,
                universes=list(dict.fromkeys(c["universe"] for c in explicit_configs)),
                neutralizations=list(dict.fromkeys(c["neutralization"] for c in explicit_configs)),
                explicit_configs=explicit_configs, decay=req.decay, truncation=req.truncation, test_period=req.test_period,
                pasteurization=req.pasteurization, unit_handling=req.unit_handling, nan_handling=req.nan_handling,
                max_trade=req.max_trade, visualization=req.visualization, concurrency=req.concurrency,
                limit_of_multi=req.limit_of_multi, max_turnover=req.max_turnover, min_sharpe=min_sharpe,
                min_fitness=min_fitness, max_corr=req.max_corr, tag=req.tag, winner_tag=req.winner_tag,
                winner_color=req.winner_color, tag_winners_above=req.tag_winners_above,
                check_submission=req.check_submission, get_pnl=req.get_pnl, get_stats=req.get_stats,
                cache_policy="prefer_cache", resource_profile=req.resource_profile,
                adaptive_orchestration=True, progress=progress, should_cancel=stop)
        return overnight.run_overnight(simulate=simulate, expressions=req.expressions, region=req.region, delay=req.delay,
                                       universes=req.universes or ["TOP3000"], neutralizations=req.neutralizations or ["INDUSTRY"],
                                       hours=req.hours, budget=req.budget, broaden=req.broaden, bar_sharpe=req.bar_sharpe,
                                       bar_fitness=req.bar_fitness, test_negations=req.test_negations,
                                       smart_order=req.smart_order, skip_dead=req.skip_dead,
                                       progress=progress, should_cancel=should_cancel)

    return {"job_id": jobs.submit("overnight", task, checkpoint={"endpoint": "/simulate/overnight", "payload": req.model_dump()})}


@router.get("/report")
def report(job_id: str = ""):
    """Morning report for the latest overnight run (or a given job)."""
    from app.simulation import overnight
    return overnight.morning_report(job_id)


_RESUMABLE_KINDS = ["simulate", "overnight"]


def _resumable_row(db, job_id: str = ""):
    q = db.query(M.JobRun).filter(M.JobRun.kind.in_(_RESUMABLE_KINDS))
    if job_id:
        return q.filter(M.JobRun.id == job_id).first()
    for row in q.order_by(M.JobRun.created_at.desc()).limit(10).all():
        if row.status in {"running", "queued", "cancelling"} and jobs.is_active(row.id):
            return None                     # newest work is still running; nothing to resume
        if row.status == "interrupted":
            return row
        if row.status == "cancelled":
            try:
                res = json.loads(row.result_json or "{}") or {}
            except Exception:
                res = {}
            return row if res.get("stopped_reason") == "session" else None
        if row.status in {"done", "error"}:
            return None
    return None


@router.get("/resumable")
def resumable():
    """The latest simulation stopped by a session problem or a restart, if any (server-side)."""
    with SessionLocal() as db:
        row = _resumable_row(db)
        if row is None:
            return {"available": False}
        try:
            cp = json.loads(row.checkpoint_json or "{}")
        except Exception:
            cp = {}
        if not cp.get("endpoint"):
            return {"available": False}
        n = len((cp.get("payload") or {}).get("expressions") or [])
        return {"available": True, "job_id": row.id, "kind": row.kind, "status": row.status,
                "stopped_at": row.updated_at, "endpoint": cp["endpoint"], "expressions": n, "message": row.message}


@router.post("/resume/{job_id}")
def resume(job_id: str):
    """Restart a stopped simulation from its saved request; finished configurations are reused."""
    with SessionLocal() as db:
        row = _resumable_row(db, job_id)
        cp = json.loads(row.checkpoint_json or "{}") if row is not None else {}
    endpoint = cp.get("endpoint"); payload = dict(cp.get("payload") or {})
    if not endpoint or not payload:
        raise HTTPException(404, "Nothing to resume for this job.")
    if endpoint == "/simulate/run":
        payload["cache_policy"] = "prefer_cache"; payload["force_refresh"] = False
        return run(SimulationReq(**payload))
    if endpoint == "/simulate/staged/run":
        return staged_run(StagedSimReq(**payload))
    if endpoint == "/simulate/overnight":
        return overnight_run(OvernightReq(**payload))
    raise HTTPException(400, f"Cannot resume {endpoint}.")


class TransferSimReq(BaseModel):
    study_id: int
    expressions: list[str]
    neutralizations: list[str] = ["INDUSTRY"]
    decay: int = 4
    truncation: float = .08
    test_period: str = "P0Y0M0D"
    concurrency: int = 3
    limit_of_multi: int = 10
    tag: str = ""
    winner_tag: str = ""
    check_submission: bool = False
    context_settings: list[dict] = Field(default_factory=list)
    pasteurization: str = "ON"
    unit_handling: str = "VERIFY"
    nan_handling: str = "OFF"
    max_trade: str = "OFF"
    visualization: bool = False
    max_turnover: float = .70
    max_corr: float = .70
    min_sharpe: float | None = None
    min_fitness: float | None = None
    randomize: bool = False
    range_from: int = 0
    range_to: int = 0


def _transfer_row(study_id:int):
    with SessionLocal() as db:
        row=db.get(M.TransferStudy,study_id)
        if not row or not row.active: raise HTTPException(404,"Active transfer study not found.")
        contexts=json.loads(row.contexts_json or "[]")
        if row.status!="ready" or not json.loads(row.selected_fields_json or "[]"):
            raise HTTPException(409,"Finish the shared-field comparison before simulation.")
        return row.instrument,contexts,set(json.loads(row.selected_fields_json or "[]"))


def _transfer_contexts(instrument:str, saved:list[dict], requested:list[dict], fallback_neuts:list[str]):
    """Expand each verified region/delay into the universes chosen on the Simulation screen."""
    choices={(str(x.get("region")),int(x.get("delay",1))):x for x in requested}
    expanded=[]
    for base in saved:
        region,delay=str(base["region"]),int(base["delay"])
        picked=choices.get((region,delay),{})
        universes=list(dict.fromkeys(str(x) for x in (picked.get("universes") or [base.get("universe")]) if x))
        neutralizations=list(dict.fromkeys(str(x) for x in (picked.get("neutralizations") or base.get("neutralizations") or fallback_neuts or ["INDUSTRY"]) if x))
        for universe in universes:
            valid_region,valid_delay,valid_universe=engine.valid_combo(instrument,region,delay,universe)
            if valid_region!=region or int(valid_delay)!=delay or valid_universe!=universe:
                raise HTTPException(400,f"{region} D{delay} does not offer universe {universe}.")
            expanded.append({"region":region,"delay":delay,"universe":universe,"neutralizations":neutralizations})
    return expanded


@router.post("/transfer/estimate")
def transfer_estimate(req:TransferSimReq):
    instrument,saved,_=_transfer_row(req.study_id)
    contexts=_transfer_contexts(instrument,saved,req.context_settings,req.neutralizations)
    expressions=list(dict.fromkeys(x.strip() for x in req.expressions if x.strip()))
    configurations=sum(max(1,len(x.get("neutralizations") or req.neutralizations or ["INDUSTRY"])) for x in contexts)
    return {"study_id":req.study_id,"expressions":len(expressions),"contexts":contexts,
            "context_configurations":configurations,
            "configurations":len(expressions)*configurations}


@router.post("/transfer/run")
def transfer_run(req:TransferSimReq):
    if not req.expressions: raise HTTPException(400,"No expressions to simulate.")
    instrument,saved_contexts,_allowed_fields=_transfer_row(req.study_id)
    contexts=_transfer_contexts(instrument,saved_contexts,req.context_settings,req.neutralizations)
    try: engine.require_session_window(600)
    except engine.SessionExpired as exc: raise HTTPException(409,str(exc))
    with SessionLocal() as db:
        for expression in dict.fromkeys(x.strip() for x in req.expressions if x.strip()):
            fp=hashlib.sha256(re.sub(r"\s+","",expression).lower().encode()).hexdigest()
            if not db.scalar(select(M.TransferCandidate).where(M.TransferCandidate.study_id==req.study_id,M.TransferCandidate.fingerprint==fp)):
                db.add(M.TransferCandidate(study_id=req.study_id,expression=expression,fingerprint=fp,origin="simulation"))
        study=db.get(M.TransferStudy,req.study_id); study.status="simulating"; study.updated_at=time.time(); db.commit()
    def task(progress,should_cancel):
        try:
            return service.run_transfer_study(study_id=req.study_id,expressions=req.expressions,contexts=contexts,
                instrument=instrument,neutralizations=req.neutralizations,decay=req.decay,truncation=req.truncation,
                test_period=req.test_period,concurrency=req.concurrency,limit_of_multi=req.limit_of_multi,
                tag=req.tag,winner_tag=req.winner_tag,check_submission=req.check_submission,
                pasteurization=req.pasteurization,unit_handling=req.unit_handling,nan_handling=req.nan_handling,
                max_trade=req.max_trade,visualization=req.visualization,max_turnover=req.max_turnover,
                max_corr=req.max_corr,min_sharpe=req.min_sharpe,min_fitness=req.min_fitness,
                randomize=req.randomize,range_from=req.range_from,range_to=req.range_to,
                progress=progress,should_cancel=should_cancel)
        finally:
            with SessionLocal() as db:
                study=db.get(M.TransferStudy,req.study_id)
                if study: study.status="ready"; study.updated_at=time.time(); db.commit()
    return {"job_id":jobs.submit("transfer-simulation",task)}


class SweepReq(BaseModel):
    expressions: list[str]
    regions: list[str]
    delay: int = 1
    instrument: str = "EQUITY"
    neutralizations: list[str] = ["INDUSTRY"]
    decay: int = 4
    truncation: float = 0.08
    concurrency: int = 3
    limit_of_multi: int = 10
    tag: str = ""
    winner_tag: str = ""
    home_region: str = ""   # where the alpha was built — ground truth for its datafields


@router.post("/sweep")
def sweep(req: SweepReq):
    """Cross-region auto-sweep: run the same expressions across several regions (per-region valid
    universe + gate)."""
    if not req.expressions:
        raise HTTPException(400, "No expressions to sweep.")
    if not req.regions:
        raise HTTPException(400, "Pick at least one region.")
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))

    def task(progress, should_cancel):
        return service.run_cross_region_sweep(
            expressions=req.expressions, regions=req.regions, delay=req.delay, instrument=req.instrument,
            neutralizations=req.neutralizations, decay=req.decay, truncation=req.truncation,
            concurrency=req.concurrency, limit_of_multi=req.limit_of_multi, tag=req.tag,
            winner_tag=req.winner_tag, home_region=req.home_region,
            progress=progress, should_cancel=should_cancel)

    return {"job_id": jobs.submit("cross-region-sweep", task)}


class BatchReq(BaseModel):
    batches: list[dict]                 # [{label, expressions:[...]}]
    region: str = "USA"
    delay: int = 1
    universes: list[str] = ["TOP3000"]
    neutralizations: list[str] = ["INDUSTRY"]
    decay: int = 4
    truncation: float = 0.08
    concurrency: int = 3
    limit_of_multi: int = 10
    test_period: str = "P0Y0M0D"
    min_sharpe: float | None = None
    min_fitness: float | None = None
    tag: str = ""
    winner_tag: str = ""


@router.post("/batch")
def batch(req: BatchReq):
    """Queue several expression batches to run sequentially, unattended, in one background job."""
    if not req.batches:
        raise HTTPException(400, "The queue is empty.")
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))

    def task(progress, should_cancel):
        return service.run_batch(
            batches=req.batches, region=req.region, delay=req.delay, universes=req.universes,
            neutralizations=req.neutralizations, decay=req.decay, truncation=req.truncation, test_period=req.test_period,
            concurrency=req.concurrency, limit_of_multi=req.limit_of_multi, min_sharpe=req.min_sharpe, min_fitness=req.min_fitness,
            tag=req.tag, winner_tag=req.winner_tag, progress=progress, should_cancel=should_cancel)

    return {"job_id": jobs.submit("batch-queue", task)}


@router.post("/walkforward")
def walkforward(req: SweepReq):
    """Walk-forward robustness: run the expressions at both delay 1 and delay 0 in one region."""
    if not req.expressions:
        raise HTTPException(400, "No expressions.")
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))
    region = req.regions[0] if req.regions else "USA"

    def task(progress, should_cancel):
        return service.run_walk_forward(
            expressions=req.expressions, region=region, instrument=req.instrument,
            neutralizations=req.neutralizations, decay=req.decay, truncation=req.truncation,
            concurrency=req.concurrency, limit_of_multi=req.limit_of_multi, tag=req.tag,
            winner_tag=req.winner_tag, progress=progress, should_cancel=should_cancel)

    return {"job_id": jobs.submit("walk-forward", task)}


@router.get("/jobs/{jid}")
def job(jid: str):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404, "no such job")
    return j


@router.post("/jobs/{jid}/cancel")
def cancel(jid: str):
    return {"cancelled": jobs.cancel(jid)}


@router.get("/results")
def results(limit: int = 200):
    return service.list_results(limit)
