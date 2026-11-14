"""Overnight runs: spend a fixed budget on the most promising ideas, then report in the morning.

The overnight run is the staged simulator (screen on the best configuration, broaden only what
looks promising) with three additions, all driven by the user's own stored results:

1. **Priority order.**  Each candidate is scored by how often the operators and fields it uses
   produced a strong result (|Sharpe| >= 1) in this region and delay, smoothed toward the overall
   rate so little history means little effect.  Candidates structurally identical to alphas the
   user already submitted are moved down (they would fail the self-correlation check).  The best
   candidates run first, so a night cut short has still spent its budget well.
2. **Skip repeats of failed ideas.**  A candidate whose parameter skeleton (the expression with
   numeric constants removed) has already been simulated at least twice here without ever reaching
   |Sharpe| 0.5 is skipped.  Skipped candidates are listed in the report, never silently dropped.
3. **Time budget.**  After ``hours`` the run stops softly: nothing new starts, and simulations
   already on BRAIN are collected and saved.

``morning_report`` summarises a finished (or running) overnight job from the saved results.
"""
from __future__ import annotations

import json
import re
import time

from app.db import models as M
from app.db.base import SessionLocal

_NUM = re.compile(r"(?<![A-Za-z_0-9.])\d+(?:\.\d+)?(?![A-Za-z_0-9])")
STRONG_SHARPE = 1.0
DEAD_SHARPE = 0.5
DEAD_MIN_TRIES = 2
_HISTORY_LIMIT = 5000


def skeleton(expression: str) -> str:
    """Expression with whitespace and numeric constants removed: parameter sweeps share one skeleton."""
    text = re.sub(r"\s+", "", str(expression or "")).lower()
    try:
        from app.experiment_core.identity import canonical_expression
        text = canonical_expression(expression).lower()
    except Exception:
        pass
    return _NUM.sub("#", text)


def _tokens(expression: str) -> set[str]:
    from app.generation.service import _leaf_idents, _operators_in
    ops = {f"op:{x}" for x in _operators_in(expression)}
    try:
        fields = {f"f:{x}" for x in _leaf_idents(expression)}
    except Exception:
        fields = set()
    return ops | fields


def _history(region: str, delay: int) -> list[tuple[str, float, bool]]:
    with SessionLocal() as db:
        rows = (db.query(M.SimResult.expression, M.SimResult.sharpe, M.SimResult.passed_gate)
                .filter(M.SimResult.region == region, M.SimResult.delay == int(delay))
                .order_by(M.SimResult.created_at.desc()).limit(_HISTORY_LIMIT).all())
    return [(str(e or ""), float(s) if s is not None else 0.0, bool(p)) for e, s, p in rows]


def _submitted_skeletons(region: str, delay: int) -> set[str]:
    try:
        with SessionLocal() as db:
            rows = (db.query(M.AccountAlphaSnapshot.expression)
                    .filter(M.AccountAlphaSnapshot.region == region, M.AccountAlphaSnapshot.delay == int(delay),
                            M.AccountAlphaSnapshot.status.notin_(["", "UNSUBMITTED"])).limit(5000).all())
        return {skeleton(e) for (e,) in rows if e}
    except Exception:
        return set()


def plan(expressions: list[str], region: str, delay: int, *, skip_dead: bool = True,
         history: list | None = None, submitted: set[str] | None = None) -> dict:
    """Order candidates by expected promise and drop repeats of ideas that already failed here."""
    exprs = list(dict.fromkeys(e.strip() for e in expressions if e and e.strip()))
    hist = _history(region, delay) if history is None else history
    submitted = _submitted_skeletons(region, delay) if submitted is None else submitted

    token_n: dict[str, int] = {}; token_hits: dict[str, int] = {}
    skel_tries: dict[str, int] = {}; skel_best: dict[str, float] = {}
    hits = 0
    for expr, sharpe, passed in hist:
        strong = passed or abs(sharpe) >= STRONG_SHARPE
        hits += int(strong)
        for t in _tokens(expr):
            token_n[t] = token_n.get(t, 0) + 1; token_hits[t] = token_hits.get(t, 0) + int(strong)
        sk = skeleton(expr)
        skel_tries[sk] = skel_tries.get(sk, 0) + 1
        skel_best[sk] = max(skel_best.get(sk, 0.0), abs(sharpe))
    base = (hits + 1) / (len(hist) + 10)
    k = 5.0

    kept, skipped = [], []
    for order, expr in enumerate(exprs):
        sk = skeleton(expr)
        if skip_dead and skel_tries.get(sk, 0) >= DEAD_MIN_TRIES and skel_best.get(sk, 0.0) < DEAD_SHARPE:
            skipped.append({"expression": expr, "reason": f"same structure tried {skel_tries[sk]}× here, best |Sharpe| {skel_best[sk]:.2f}"})
            continue
        toks = _tokens(expr)
        rates = [(token_hits.get(t, 0) + k * base) / (token_n.get(t, 0) + k) for t in toks] or [base]
        score = sum(rates) / len(rates)
        note = ""
        if sk in submitted:
            score *= 0.5; note = "close to an alpha you already submitted"
        kept.append({"expression": expr, "score": round(score, 4), "note": note, "_order": order})
    kept.sort(key=lambda x: (-x["score"], x["_order"]))
    for x in kept:
        x.pop("_order", None)
    return {"ordered": [x["expression"] for x in kept], "ranking": kept[:200], "skipped": skipped,
            "history_size": len(hist), "baseline_rate": round(base, 4)}


def run_overnight(*, simulate, expressions: list[str], region: str, delay: int, universes: list[str],
                  neutralizations: list[str], hours: float = 0, budget: int = 0, broaden: int = 2,
                  bar_sharpe: float = 1.0, bar_fitness: float = .7, test_negations: bool = True,
                  smart_order: bool = True, skip_dead: bool = True,
                  progress=lambda **_: None, should_cancel=lambda: False) -> dict:
    from app.simulation import staged
    started = time.time()
    p = plan(expressions, region, delay, skip_dead=skip_dead) if (smart_order or skip_dead) else \
        {"ordered": list(dict.fromkeys(e.strip() for e in expressions if e.strip())), "ranking": [], "skipped": [],
         "history_size": 0, "baseline_rate": 0}
    ordered = p["ordered"] if smart_order else [e for e in dict.fromkeys(x.strip() for x in expressions if x.strip())
                                                  if e not in {s["expression"] for s in p["skipped"]}]
    if not ordered:
        raise ValueError("Every candidate repeats an idea that already failed here; nothing new to simulate.")
    progress(message=f"Overnight plan: {len(ordered)} candidate(s) in priority order"
                     + (f", {len(p['skipped'])} skipped as repeats of failed ideas" if p["skipped"] else ""),
             log=f"overnight: history={p['history_size']} results · skipped={len(p['skipped'])}", phase="overnight_plan")
    deadline = time.monotonic() + float(hours) * 3600 if hours and float(hours) > 0 else None
    told = [False]

    def stop():
        if should_cancel():
            return True
        if deadline is not None and time.monotonic() >= deadline:
            if not told[0]:
                told[0] = True
                progress(log="time budget reached — no new batches; collecting simulations already on BRAIN")
            return True
        return False

    out = staged.run_staged(simulate=lambda ex, cfgs, stage: simulate(ex, cfgs, stage, stop),
                            expressions=ordered, region=region, delay=delay, universes=universes,
                            neutralizations=neutralizations, budget=budget, broaden=broaden, bar_sharpe=bar_sharpe,
                            bar_fitness=bar_fitness, test_negations=test_negations, progress=progress, should_cancel=stop)
    out["overnight"] = {"started_at": started, "finished_at": time.time(), "hours": hours,
                        "time_budget_reached": bool(told[0]), "candidates": len(ordered),
                        "skipped": p["skipped"][:500], "ranking": p["ranking"][:50],
                        "history_size": p["history_size"]}
    # A deadline is a planned finish, not a user Stop.
    if told[0] and not should_cancel():
        out["cancelled"] = False
    return out


# ── morning report ──────────────────────────────────────────────────────────────────

def _reason_bucket(reason: str) -> str:
    r = reason.lower()
    if r.startswith("sharpe") or r == "no sharpe":
        return "Sharpe below the bar"
    if r.startswith("fitness") or r == "no fitness":
        return "Fitness below the bar"
    if "negative direction" in r:
        return "Strong in the opposite direction"
    if r.startswith("turnover"):
        return "Turnover too high"
    if "is test fail" in r:
        return "Failed IS tests"
    if "corr" in r:
        return "Too correlated"
    if "submission" in r:
        return "Submission check failed"
    if "evidence" in r or "deadline" in r or "cancelled" in r:
        return "Results not retrieved"
    return "Other"


def morning_report(job_id: str = "") -> dict:
    with SessionLocal() as db:
        q = db.query(M.JobRun)
        job = db.get(M.JobRun, job_id) if job_id else \
            q.filter(M.JobRun.kind == "overnight").order_by(M.JobRun.created_at.desc()).first()
        if job is None:
            return {"available": False}
        try:
            checkpoint = json.loads(job.checkpoint_json or "{}")
        except Exception:
            checkpoint = {}
        try:
            result = json.loads(job.result_json or "{}") or {}
        except Exception:
            result = {}
        payload = checkpoint.get("payload") or {}
        start = float(job.created_at or 0)
        running = job.status in {"queued", "running", "cancelling"}
        end = time.time() if running else float(job.updated_at or time.time())
        query = db.query(M.SimResult).filter(M.SimResult.created_at >= start - 1, M.SimResult.created_at <= end + 5)
        if payload.get("region"):
            query = query.filter(M.SimResult.region == payload["region"])
        rows = query.order_by(M.SimResult.created_at.asc()).limit(20000).all()

    passed = [r for r in rows if r.passed_gate]
    ranked = sorted(rows, key=lambda r: (not r.passed_gate, -(r.fitness if r.fitness is not None else -99)))
    top = [{"alpha_id": r.alpha_id, "expression": r.expression, "sharpe": r.sharpe, "fitness": r.fitness,
            "turnover": r.turnover, "self_corr": r.self_corr, "universe": r.universe,
            "neutralization": r.neutralization, "passed": bool(r.passed_gate)} for r in ranked[:10]]
    buckets: dict[str, int] = {}
    negations: list[str] = []
    for r in rows:
        if r.passed_gate:
            continue
        try:
            reasons = json.loads(r.gate_reasons or "[]")
        except Exception:
            reasons = []
        for b in {_reason_bucket(str(x)) for x in reasons} or {"Other"}:
            buckets[b] = buckets.get(b, 0) + 1
        if r.inversion_candidate and r.expression and len(negations) < 50:
            negations.append(f"-({r.expression})")
    hours = max(1e-6, (end - start) / 3600)
    failures = sorted(({"reason": k, "count": v} for k, v in buckets.items()), key=lambda x: -x["count"])

    steps: list[dict] = []
    if passed:
        steps.append({"kind": "review", "text": f"Review the {len(passed)} passing alpha(s) in Results and submit the least correlated."})
    if negations:
        steps.append({"kind": "simulate_negations", "text": f"{len(negations)} alpha(s) were strong in the opposite direction — simulate them negated.",
                      "expressions": negations})
    top_fail = failures[0]["reason"] if failures else ""
    if top_fail == "Turnover too high":
        steps.append({"kind": "tune", "text": "Most failures were turnover: raise decay or add ts_mean / hump smoothing."})
    elif top_fail in {"Sharpe below the bar", "Fitness below the bar"} and not passed:
        steps.append({"kind": "new_ideas", "text": "Ideas were weak overall: generate from different datasets or fields tonight."})
    elif top_fail == "Too correlated":
        steps.append({"kind": "diversify", "text": "Many alphas were too correlated: try other datasets or neutralizations."})
    if result.get("stopped_reason") == "session" or job.status == "interrupted":
        steps.insert(0, {"kind": "resume", "text": "The run stopped early. Resume it to finish the remaining work.", "job_id": job.id})

    return {"available": True, "job_id": job.id, "status": job.status, "running": running,
            "started_at": start, "finished_at": None if running else end, "hours": round(hours, 2),
            "region": payload.get("region"), "delay": payload.get("delay"),
            "simulated": len(rows), "passed": len(passed),
            "pass_rate": round(len(passed) / len(rows), 4) if rows else 0.0,
            "per_hour": round(len(rows) / hours, 1) if rows else 0.0,
            "best_fitness": max((r.fitness for r in rows if r.fitness is not None), default=None),
            "top": top, "failures": failures, "next_steps": steps,
            "skipped": (result.get("overnight") or {}).get("skipped", [])[:50],
            "time_budget_reached": bool((result.get("overnight") or {}).get("time_budget_reached")),
            "errors": (result.get("errors") or [])[:10]}
