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
    speed_profile: str = "fast"
    concurrency: int = Field(3, ge=3, le=8)
    diversity_policy: str = "balanced"
    novelty_pressure: float = Field(.35, ge=0, le=1)
    memory_policy: str = "adaptive"       # observe | adaptive | avoid_failed
    memory_min_evidence: int = Field(3, ge=1, le=100)
    memory_fail_threshold: float = Field(.80, ge=0, le=1)
    regime_policy: str = "observe"        # off | observe | balanced | complementary
    regime_pressure: float = Field(.30, ge=0, le=1)




def _region_market_space(req: StudyReq) -> tuple[list[str], list[str], dict]:
    """Resolve Evolution settings strictly inside the active BRAIN market context.

    The UI already scopes its choices by region/delay, but saved bundles, stale browser state, or
    direct API calls can still submit settings from another region. This backend guard is the
    authority: keep requested values only when BRAIN says they belong to the current
    instrument/region/delay; if every requested value is stale, fall back to the valid regional pool.
    """
    requested_universes = [str(x) for x in (req.universes or [req.universe]) if str(x)]
    requested_neuts = service._clean_evolution_neutralizations(req.neutralizations)
    valid_universes = engine.valid_universes(req.instrument, req.region, req.delay)
    raw_valid_neuts = sorted(engine.valid_neutralizations(req.instrument, req.region, req.delay))
    valid_neuts = service._clean_evolution_neutralizations(raw_valid_neuts)

    if valid_universes:
        universes = [u for u in requested_universes if u in valid_universes]
        if not universes:
            universes = list(valid_universes)
    else:
        universes = requested_universes

    if raw_valid_neuts:
        # A non-empty BRAIN response is authoritative. If it contains only NONE, Evolution has
        # no usable neutralization and must stop rather than inventing a fallback.
        neutralizations = [n for n in requested_neuts if n in valid_neuts]
        if not neutralizations:
            neutralizations = list(valid_neuts)
    else:
        neutralizations = requested_neuts

    meta = {
        "instrument": req.instrument, "region": req.region, "delay": int(req.delay),
        "available_universes": list(valid_universes),
        "available_neutralizations": list(valid_neuts),
        "requested_universes": requested_universes,
        "requested_neutralizations": requested_neuts,
        "excluded_neutralizations": ["NONE"],
        "neutralization_selection": "equal-priority balanced rotation",
        "source": "brain-region-options" if (valid_universes or valid_neuts) else "request-fallback",
    }
    return universes, neutralizations, meta
def _protocol(req: StudyReq) -> dict:
    if not req.expressions: raise HTTPException(400, "Add at least one seed expression.")
    if not req.fields: raise HTTPException(400, "Select fields in Data Explorer first.")
    # Evolution is intentionally self-configuring. Legacy UI fields remain accepted
    # for saved bundles, but the engine chooses the search depth, mutation grammar,
    # field cardinality and settings space from the actual research context.
    preset = "quick" if req.candidate_count <= 20 else "balanced" if req.candidate_count <= 100 else "robust"
    lookbacks = list(service.WINDOWS)
    p = req.model_dump(); p["preset"] = preset; expanded = dict(service.PRESETS[preset])
    unis, neuts, market_space = _region_market_space(req)
    if not unis or not neuts:
        raise HTTPException(400, f"No valid universe/neutralization settings are available for {req.region} D{req.delay}.")
    configs = len(unis) * len(neuts)
    speed_profile = str(req.speed_profile or "fast").lower()
    if speed_profile not in {"fast", "balanced", "deep"}:
        speed_profile = "fast"
    diversity_policy = str(req.diversity_policy or "balanced").lower()
    if diversity_policy not in {"performance", "balanced", "novelty"}:
        diversity_policy = "balanced"
    memory_policy = str(req.memory_policy or "adaptive").lower()
    if memory_policy not in {"observe", "adaptive", "avoid_failed"}:
        memory_policy = "adaptive"
    regime_policy = str(req.regime_policy or "observe").lower()
    if regime_policy not in {"off", "observe", "balanced", "complementary"}:
        regime_policy = "observe"
    base_robustness_limit = 0 if preset == "quick" else 2 if preset == "balanced" else 4
    # Fast still performs evidence-guided promotion, but caps the expensive cross-configuration
    # phase so the live loop remains responsive. Balanced preserves the previous budget; Deep
    # keeps every configured robustness slot.
    robustness_limit = (min(base_robustness_limit, 1 if preset == "balanced" else 2)
                        if speed_profile == "fast" else base_robustness_limit)
    promoted = 0 if preset == "quick" else (
        max(expanded["elite_size"], (req.candidate_count + (2 if preset == "balanced" else 1)) //
            (3 if preset == "balanced" else 2)) if configs > 1 else 0)
    max_evaluations = req.candidate_count + min(req.candidate_count, promoted) * min(max(0, configs - 1), robustness_limit)
    mutations = list(service.MUTATION_METHODS)
    resolved_fields = list(req.fields)
    field_ids = {str(f.get("id")) for f in resolved_fields if f.get("id")}
    seed_widths = [len(set(service.gen._fields_in(expr, field_ids))) for expr in req.expressions]
    max_fields = 2 if any(width >= 2 for width in seed_widths) else 1
    p.update(expanded)
    p["fields"] = resolved_fields
    p["scope"] = "selected"
    p["field_mode"] = "multiple" if max_fields == 2 else "single"
    p["primary_field_id"] = ""
    p["categories"] = {**req.categories,
        **{f["id"]: f.get("category", "") for f in resolved_fields if f.get("id")}}
    atlas = service.operator_atlas_catalog()
    p.update({"universes": unis, "neutralizations": neuts,
        "max_evaluations": max_evaluations,
        "robustness_config_limit": robustness_limit,
        "catalog_policy": "selected",
        "max_catalog_fields": req.candidate_count, "economic_review": False,
        "speed_profile": speed_profile,
        "diversity_policy": diversity_policy,
        "novelty_pressure": float(req.novelty_pressure),
        "memory_policy": memory_policy,
        "memory_min_evidence": int(req.memory_min_evidence),
        "memory_fail_threshold": float(req.memory_fail_threshold),
        "regime_policy": regime_policy,
        "regime_pressure": float(req.regime_pressure),
        "market_space": market_space,
        "concurrency": max(3, min(8, int(req.concurrency))), "baselines": [], "direction": {"allowed_mutations": mutations,
            "operator_atlas": atlas, "windows": lookbacks or service.WINDOWS,
            "max_fields_per_expression": max_fields,
            "evolve_settings": True,
            "live_search_profile": speed_profile,
            "settings_group_limit": 1 if speed_profile == "fast" else (2 if speed_profile == "balanced" else 0),
            "decay_values": sorted(set([0, 1, 2, 4, 8, 12, 20, req.decay])),
            "truncation_values": sorted(set([.01, .03, .05, .08, .10, req.truncation]))},
        "random_seed": req.random_seed if req.random_seed is not None else secrets.randbelow(2**31),
        "specification": {"application_version": __version__, "created_at": time.time(),
            "mutation_grammar": service.MUTATION_GRAMMAR_VERSION,
            "operator_reference_hash": hashlib.sha256(json.dumps(atlas, sort_keys=True).encode("utf-8")).hexdigest(),
            "operator_count": len(atlas)}})
    return p


class BranchReq(BaseModel):
    generation: int = Field(0, ge=0, le=1000)
    candidate_count: int | None = Field(None, ge=4, le=400)
    speed_profile: str | None = None
    concurrency: int | None = Field(None, ge=3, le=8)
    diversity_policy: str | None = None
    novelty_pressure: float | None = Field(None, ge=0, le=1)
    memory_policy: str | None = None
    memory_min_evidence: int | None = Field(None, ge=1, le=100)
    memory_fail_threshold: float | None = Field(None, ge=0, le=1)
    regime_policy: str | None = None
    regime_pressure: float | None = Field(None, ge=0, le=1)
    hypothesis: str | None = None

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
    protocol = _protocol(req)
    validation = service.validate_seeds(protocol)
    if not validation["valid"]: raise HTTPException(400, "None of the seeds passed validation.")
    # Live Evolution must generate each generation from real observed evidence.  Do not inject the
    # structural Preview population as a fixed planned population; that would turn the live engine
    # into a simulator for Preview instead of an adaptive evolutionary search.
    protocol["expressions"] = validation["valid"]
    protocol.pop("planned_candidates", None)
    run_id = service.create_run(protocol)
    return {"run_id": run_id, "job_id": _submit(run_id, protocol),
            "validation": {"valid_seeds": validation["valid"], "invalid_seeds": validation["invalid"],
                           "search_profile": "live-evidence-guided"}}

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
    protocol = json.loads(json.dumps(row["protocol"])); protocol.pop("experiment_id", None)
    protocol["random_seed"] = row["protocol"].get("random_seed")
    new_id = service.create_run(protocol)
    return {"run_id": new_id, "job_id": _submit(new_id, protocol)}

@router.get("/runs/{run_id}/replay")
def replay(run_id: int):
    out = service.replay_run(run_id)
    if not out: raise HTTPException(404, "No such evolution run.")
    return out

@router.post("/runs/{run_id}/branch")
def branch(run_id: int, req: BranchReq):
    try: engine.require_session_window(600)
    except engine.SessionExpired as e: raise HTTPException(409, str(e))
    try:
        built = service.branch_protocol(run_id, generation=req.generation, overrides=req.model_dump(exclude_none=True))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    if not built: raise HTTPException(404, "No branchable generation exists for this run.")
    protocol, meta = built
    new_id = service.create_run(protocol)
    try:
        from app.experiment_core import repository as xrepo
        xrepo.audit("evolution.branch", experiment_id=protocol.get("experiment_id", ""),
                    payload={**meta, "child_run_id": new_id})
    except Exception:
        pass
    return {"run_id": new_id, "job_id": _submit(new_id, protocol), "branch": meta}

@router.get("/runs")
def runs(limit: int = 30): return {"runs": service.list_runs(limit)}

@router.get("/runs/{run_id}")
def detail(run_id: int):
    out = service.get_run(run_id)
    if not out: raise HTTPException(404, "No such evolution run.")
    return out
