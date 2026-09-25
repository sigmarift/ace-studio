from __future__ import annotations

import math
import random
from collections import Counter, defaultdict
from typing import Any

import numpy as np

from app.brain import engine
from app.catalog import service as catalog
from app.generation import service as generation
from app.simulation import service as simulation
from app.experiment_core.algorithms import ThompsonBandit

PREFERRED_NEUTRALIZATIONS = [
    "REVERSION_AND_MOMENTUM", "CROWDING", "INDUSTRY", "SUBINDUSTRY", "SECTOR",
    "SLOW", "FAST", "STATISTICAL", "MARKET",
]


def _context_policy(region: str, delay: int, instrument: str, requested_universe: str = "") -> dict:
    universes = engine.valid_universes(instrument, region, delay)
    if requested_universe and requested_universe in universes:
        universes = [requested_universe] + [x for x in universes if x != requested_universe]
    if not universes and requested_universe:
        universes = [requested_universe]
    # AutoPilot never uses neutralization NONE.  Automatic research should always be evaluated
    # under an actual risk-control transformation; if BRAIN exposes only NONE for a context, the
    # context is rejected instead of silently weakening the research protocol.
    neuts = [str(x) for x in engine.valid_neutralizations(instrument, region, delay)
             if str(x or "").upper() != "NONE"]
    ordered = [x for x in PREFERRED_NEUTRALIZATIONS if x in neuts]
    ordered += sorted(x for x in neuts if x not in ordered)
    return {
        "universes": universes,
        "neutralizations": ordered,
        "primary_universe": universes[0] if universes else requested_universe,
        "primary_neutralization": ordered[0] if ordered else "",
        "excluded_neutralizations": ["NONE"],
    }




def _context_pairs(contexts: dict) -> list[tuple[str, str]]:
    """Return every valid universe/neutralization pair in a diversity-first order.

    The ordering deliberately changes both axes early rather than exhausting every
    neutralization inside one universe first. No pair repeats until the complete
    pair space has been visited.
    """
    universes = [str(x) for x in (contexts.get("universes") or []) if x]
    neutralizations = [str(x) for x in (contexts.get("neutralizations") or []) if x]
    if not universes or not neutralizations:
        return []
    out: list[tuple[str, str]] = []
    seen = set()
    for shift in range(len(neutralizations)):
        for u_index, universe in enumerate(universes):
            pair = (universe, neutralizations[(u_index + shift) % len(neutralizations)])
            if pair not in seen:
                seen.add(pair)
                out.append(pair)
    return out


def _assign_contexts(expressions: list[str], pairs: list[tuple[str, str]],
                     prior: dict[str, tuple[str, str]] | None = None) -> list[dict]:
    """Assign one balanced context to each expression.

    Stage 1 cycles through every pair before reuse. Stage 2 passes `prior`, which
    forces each surviving expression onto a different pair whenever at least two
    valid contexts exist. This means even a one-expression research run receives
    cross-context validation when BRAIN exposes more than one context.
    """
    if not pairs:
        return []
    index = {pair: i for i, pair in enumerate(pairs)}
    out = []
    for i, expr in enumerate(expressions):
        if prior and expr in prior and len(pairs) > 1:
            previous = prior[expr]
            start = (index.get(previous, i % len(pairs)) + 1) % len(pairs)
            pair = pairs[start]
            if pair == previous:
                pair = pairs[(start + 1) % len(pairs)]
        else:
            pair = pairs[i % len(pairs)]
        out.append({"expr": expr, "universe": pair[0], "neutralization": pair[1]})
    return out


def _assignment_map(assignments: list[dict]) -> dict[str, tuple[str, str]]:
    return {str(x.get("expr") or ""): (str(x.get("universe") or ""), str(x.get("neutralization") or ""))
            for x in assignments if x.get("expr")}


def preview(*, dataset_ids: list[str], region: str, delay: int, universe: str, instrument: str = "EQUITY",
            mode: str = "single", field_ids: list[str] | None = None) -> dict:
    fields = catalog.local_fields(dataset_ids, instrument, region, delay, universe, field_ids=field_ids or [])
    contexts = _context_policy(region, delay, instrument, universe)
    return {
        "dataset_ids": dataset_ids,
        "mode": mode,
        "field_count": len(fields),
        "fields_sample": fields[:20],
        "contexts": contexts,
        "ready": bool(fields and contexts.get("primary_universe") and contexts.get("neutralizations")),
    }


def _proposal_pool(fields: list[dict], mode: str, target: int, seed: int, max_operators: int) -> tuple[list[str], dict[str, str], dict[str, int]]:
    rng = random.Random(seed)
    target = max(12, min(int(target), 2000))
    arms = ["operator_atlas", "typed_grammar", "enumeration", "template", "historical_neighbor"]
    priors = generation._proposal_prior(arms, "")
    bandit = ThompsonBandit(arms, priors, seed=seed)
    allocation = {a: 1 for a in arms}
    for _ in range(max(0, target - len(arms))):
        allocation[bandit.choose()] += 1

    pools: dict[str, list[str]] = {
        # The Atlas arm deliberately covers the complete available REGULAR operator catalog and
        # uses the live signatures/keyword metadata. Other arms remain as strong structural priors.
        "operator_atlas": generation._operator_atlas_proposals(
            fields, mode, max_operators, max(target, allocation["operator_atlas"] * 8), seed=seed
        ),
        "typed_grammar": generation._grammar_proposals(fields, mode, max(target, allocation["typed_grammar"] * 6)),
        "enumeration": generation._enumeration_proposals(fields, mode, max(target, allocation["enumeration"] * 8)),
        "template": generation._template_proposals(fields, mode, max_operators, max(target, allocation["template"] * 5)),
        "historical_neighbor": generation._historical_neighbor_proposals(fields, max(target, allocation["historical_neighbor"] * 5)),
    }
    for values in pools.values():
        rng.shuffle(values)
    chosen: list[str] = []
    source: dict[str, str] = {}
    seen = set()
    # Round-robin across search families so one grammar cannot consume the whole budget.
    cursors = {a: 0 for a in arms}
    while len(chosen) < target:
        added = False
        for arm in arms:
            values = pools[arm]
            while cursors[arm] < len(values) and values[cursors[arm]] in seen:
                cursors[arm] += 1
            if cursors[arm] < len(values):
                expr = values[cursors[arm]]; cursors[arm] += 1
                seen.add(expr); chosen.append(expr); source[expr] = arm; added = True
                if len(chosen) >= target:
                    break
        if not added:
            break
    return chosen, source, allocation


def _diverse_candidate_order(expressions: list[str], fields: list[dict], limit: int, seed: int) -> list[str]:
    """Order valid candidates so field/operator reuse happens only after diversity is exhausted.

    Field diversity is a hard first preference: if any remaining candidate uses a field not yet used
    in the current cycle, candidates that repeat an already-used primary field are temporarily
    ignored. Operator signatures receive the same treatment where possible, while individual
    operator usage is balanced with a least-used score. Cycles reset only when no remaining
    candidate can satisfy the unused set.
    """
    rng = random.Random(int(seed or 0) ^ 0xD1A5E)
    field_ids = {str(f.get("id") or "") for f in fields if f.get("id")}
    rows=[]
    for expr in dict.fromkeys(expressions):
        used_fields=generation._fields_in(expr,field_ids)
        ops=generation._operators_in(expr)
        rows.append({"expr":expr,"fields":used_fields,"primary":used_fields[0] if used_fields else "",
                     "ops":ops,"sig":tuple(sorted(ops))})
    selected=[];remaining=list(rows);used_field_cycle=set();used_sig_cycle=set();op_counts=Counter()
    while remaining and len(selected)<max(1,int(limit)):
        fresh_field=[r for r in remaining if r["primary"] and r["primary"] not in used_field_cycle]
        field_pool=fresh_field or remaining
        if not fresh_field: used_field_cycle.clear()
        fresh_sig=[r for r in field_pool if r["sig"] and r["sig"] not in used_sig_cycle]
        pool=fresh_sig or field_pool
        if not fresh_sig: used_sig_cycle.clear()
        rng.shuffle(pool)
        def score(r):
            # Prefer operator sets that have been used least overall. More operators are not
            # inherently better; max_operators remains a ceiling rather than a target.
            op_reuse=sum(op_counts[o] for o in r["ops"])
            return (-op_reuse, len(set(r["ops"])), len(set(r["fields"])))
        pick=max(pool,key=score)
        selected.append(pick["expr"]);remaining.remove(pick)
        if pick["primary"]: used_field_cycle.add(pick["primary"])
        if pick["sig"]: used_sig_cycle.add(pick["sig"])
        for op in pick["ops"]: op_counts[op]+=1
    return selected



def _candidate_samples(expressions: list[str], fields: list[dict], source_of: dict[str, str], scores: dict[str, dict] | None = None, limit: int = 12, context_of: dict[str, tuple[str, str]] | None = None) -> list[dict]:
    """Return lightweight candidate cards for live AutoPilot UI telemetry."""
    field_ids = {str(f.get("id") or "") for f in fields if f.get("id")}
    out=[]
    for expr in expressions[:max(1, int(limit))]:
        ops=generation._operators_in(expr)
        used_fields=generation._fields_in(expr, field_ids)
        row={
            "expression": expr,
            "source": source_of.get(expr, "local"),
            "fields": used_fields[:4],
            "field_count": len(used_fields),
            "operators": ops[:8],
            "operator_count": len(ops),
        }
        if context_of and expr in context_of:
            universe, neutralization = context_of[expr]
            row.update({
                "universe": universe,
                "neutralization": neutralization,
                "context": f"{universe} · {neutralization}",
            })
        if scores and expr in scores:
            score=scores[expr]
            row.update({
                "robust_score": score.get("robust_score"),
                "mean_sharpe": score.get("mean_sharpe"),
                "mean_fitness": score.get("mean_fitness"),
                "pass_rate": score.get("pass_rate"),
            })
        out.append(row)
    return out

def _row_score(row: dict) -> float:
    sh = float(row.get("sharpe") or -5.0)
    fit = float(row.get("fitness") or -5.0)
    turn = abs(float(row.get("turnover") or 0.0))
    dd = abs(float(row.get("drawdown") or 0.0))
    corr = max(abs(float(row.get("self_corr") or 0.0)), abs(float(row.get("prod_corr") or 0.0)), abs(float(row.get("powerpool_corr") or 0.0)))
    passed = 1.0 if row.get("passed") else 0.0
    return 0.34 * sh + 0.30 * fit + 0.22 * passed - 0.08 * turn - 0.04 * dd - 0.12 * corr


def _aggregate(rows: list[dict]) -> list[dict]:
    groups: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        groups[str(row.get("expr") or "")].append(row)
    out = []
    for expr, vals in groups.items():
        scores = [_row_score(v) for v in vals]
        sharpes = [float(v.get("sharpe")) for v in vals if v.get("sharpe") is not None]
        fitness = [float(v.get("fitness")) for v in vals if v.get("fitness") is not None]
        pass_rate = sum(1 for v in vals if v.get("passed")) / max(1, len(vals))
        # Robustness rewards consistency across contexts and explicitly penalizes collapse in one context.
        mean = float(np.mean(scores)) if scores else -9.0
        std = float(np.std(scores)) if len(scores) > 1 else 0.0
        worst = min(scores) if scores else -9.0
        robust = mean - 0.35 * std + 0.15 * worst + 0.35 * pass_rate
        out.append({
            "expression": expr,
            "contexts": len(vals),
            "pass_rate": pass_rate,
            "mean_sharpe": float(np.mean(sharpes)) if sharpes else None,
            "mean_fitness": float(np.mean(fitness)) if fitness else None,
            "robust_score": robust,
            "worst_context_score": worst,
            "rows": vals,
        })
    out.sort(key=lambda x: (-x["robust_score"], -(x["mean_fitness"] if x["mean_fitness"] is not None else -99)))
    return out


def run(*, dataset_ids: list[str], region: str, delay: int, universe: str, instrument: str = "EQUITY",
        mode: str = "single", field_ids: list[str] | None = None, candidate_budget: int = 120,
        concurrency: int = 3, max_operators: int = 6, seed: int = 731,
        progress=lambda **_: None, should_cancel=lambda: False) -> dict:
    if mode not in {"single", "multi"}:
        raise ValueError("mode must be single or multi")
    fields = catalog.local_fields(dataset_ids, instrument, region, delay, universe, field_ids=field_ids or [])
    if not fields:
        raise ValueError("No locally cataloged fields are available for the selected dataset/context. Fetch the dataset fields first.")
    contexts = _context_policy(region, delay, instrument, universe)
    if not contexts["primary_universe"]:
        raise ValueError("No BRAIN universe is available for this region/delay.")
    if not contexts["neutralizations"]:
        raise ValueError("No BRAIN neutralization is available for this region/delay.")
    context_pairs = _context_pairs(contexts)
    if not context_pairs:
        raise ValueError("No valid universe/neutralization context pairs are available for this region/delay.")

    progress(phase="planning", autopilot_stage="planning", total=max(1, int(candidate_budget)), done=0,
             message=f"Planning search · reading {len(fields)} fields and REGULAR operator contracts…")
    proposals, source_of, allocation = _proposal_pool(fields, mode, candidate_budget * 3, seed, max_operators)
    checked = generation.validate_expressions(proposals, fields, max_operators, multi_field=(mode == "multi"))
    valid = [x["expr"] for x in checked["results"] if x.get("ok")]
    # Diversity scheduling is intentionally after validation so invalid Atlas experiments never
    # consume a field/operator slot. Every available field is rotated before reuse where possible;
    # operator signatures and individual operators are likewise balanced before repeating.
    valid = _diverse_candidate_order(valid, fields, min(candidate_budget, len(valid)), seed)
    if not valid:
        raise RuntimeError("The local grammar search produced no valid expressions for these fields.")
    stage1_assignments = _assign_contexts(valid, context_pairs)
    stage1_context_of = _assignment_map(stage1_assignments)
    stage1_pairs_used = len(set(stage1_context_of.values()))
    live_sample = _candidate_samples(valid, fields, source_of, limit=12, context_of=stage1_context_of)
    progress(phase="ready", autopilot_stage="stage1", total=len(valid), done=0,
             message=f"{len(valid)} valid candidates ready · {stage1_pairs_used} context pair(s) scheduled",
             sample=valid[:12], sample_candidates=live_sample, strategy_allocation=allocation,
             proposal_count=len(proposals), validated_count=len(valid), survivor_count=0,
             context_pairs_used=stage1_pairs_used, context_pairs_available=len(context_pairs))
    if should_cancel(): return {"cancelled": True}

    common = dict(region=region, delay=delay, decay=4, truncation=.08, test_period="P0Y0M0D",
                  pasteurization="ON", unit_handling="VERIFY", nan_handling="OFF", max_trade="OFF",
                  visualization=False, concurrency=max(3, min(int(concurrency), 8)), limit_of_multi=10,
                  max_turnover=.70, min_sharpe=1.0, min_fitness=.8, max_corr=.90,
                  tag="", winner_tag="", winner_color="GREEN", tag_winners_above=2.0,
                  check_submission=False, get_pnl=False, get_stats=False, progress=progress,
                  should_cancel=should_cancel, instrument=instrument, randomize=False,
                  resource_profile="balanced", adaptive_orchestration=True)

    # Stage 1: broad exploration with a balanced per-candidate context schedule.
    # Expressions are NOT multiplied across every context; each candidate receives one pair,
    # and the scheduler visits every valid pair before any pair repeats.
    progress(phase="screen", autopilot_stage="stage1", total=len(valid), done=0,
             message=f"Stage 1 · {len(valid)} candidates across {stage1_pairs_used} context pair(s)",
             sample=valid[:12], sample_candidates=live_sample, proposal_count=len(proposals), validated_count=len(valid),
             context_pairs_used=stage1_pairs_used, context_pairs_available=len(context_pairs))
    stage1 = simulation.run_simulation(
        expressions=valid, universes=contexts["universes"], neutralizations=contexts["neutralizations"],
        explicit_configs=stage1_assignments, **common
    )
    rank1 = _aggregate(stage1.get("results") or [])
    keep_n = max(10, min(len(rank1), int(math.ceil(len(rank1) * .35))))
    survivors = [x["expression"] for x in rank1[:keep_n]]
    stage1_scores={str(x.get("expression") or ""):x for x in rank1}
    stage2_assignments = _assign_contexts(survivors, context_pairs, prior=stage1_context_of)
    stage2_context_of = _assignment_map(stage2_assignments)
    stage2_pairs_used = len(set(stage2_context_of.values()))
    survivor_sample=_candidate_samples(survivors, fields, source_of, scores=stage1_scores, limit=12, context_of=stage2_context_of)
    progress(phase="stage1_complete", autopilot_stage="stage2", total=len(survivors), done=0,
             message=f"Stage 1 complete · {len(survivors)} survivors · next contexts diversified",
             sample=survivors[:12], sample_candidates=survivor_sample,
             proposal_count=len(proposals), validated_count=len(valid), survivor_count=len(survivors),
             context_pairs_used=stage2_pairs_used, context_pairs_available=len(context_pairs))
    if should_cancel(): return {"cancelled": True, "stage1": rank1[:50]}

    # Stage 2: every survivor moves to a different context whenever more than one pair exists.
    # Even a one-candidate run therefore receives cross-context validation when possible.
    progress(phase="robustness", autopilot_stage="stage2", total=len(survivors), done=0,
             message=f"Stage 2 · {len(survivors)} survivors across {stage2_pairs_used} alternate context pair(s)",
             sample=survivors[:12], sample_candidates=survivor_sample,
             proposal_count=len(proposals), validated_count=len(valid), survivor_count=len(survivors),
             context_pairs_used=stage2_pairs_used, context_pairs_available=len(context_pairs))
    stage2 = simulation.run_simulation(
        expressions=survivors, universes=contexts["universes"], neutralizations=contexts["neutralizations"],
        explicit_configs=stage2_assignments, **common
    )
    combined = (stage1.get("results") or []) + (stage2.get("results") or [])
    final = _aggregate(combined)
    for row in final:
        row["source"] = source_of.get(row["expression"], "local")
    final_scores={str(x.get("expression") or ""):x for x in final}
    final_sample=_candidate_samples([x["expression"] for x in final], fields, source_of, scores=final_scores, limit=12, context_of=stage2_context_of)
    progress(phase="complete", autopilot_stage="complete", total=len(final), done=len(final),
             message=f"AutoPilot complete · {len(final)} candidates ranked after two-stage validation",
             sample=[x["expression"] for x in final_sample], sample_candidates=final_sample,
             proposal_count=len(proposals), validated_count=len(valid), survivor_count=len(survivors),
             context_pairs_used=len(set(stage1_context_of.values()) | set(stage2_context_of.values())),
             context_pairs_available=len(context_pairs))
    field_id_set = {str(x.get("id") or "") for x in fields if x.get("id")}
    return {
        "region": region, "delay": int(delay), "instrument": instrument, "mode": mode,
        "dataset_ids": dataset_ids, "field_count": len(fields), "candidate_budget": candidate_budget,
        "contexts": contexts, "strategy_allocation": allocation,
        "generated": len(proposals), "validated": len(valid), "stage1_survivors": len(survivors),
        "diversity": {
            "unique_fields": len({f for expr in valid for f in generation._fields_in(expr, field_id_set)}),
            "unique_operators": len({o for expr in valid for o in generation._operators_in(expr)}),
            "operator_signatures": len({tuple(sorted(generation._operators_in(expr))) for expr in valid}),
            "max_operators": int(max_operators),
            "context_pairs_available": len(context_pairs),
            "stage1_context_pairs_used": stage1_pairs_used,
            "stage2_context_pairs_used": stage2_pairs_used,
            "context_pairs_used_total": len(set(stage1_context_of.values()) | set(stage2_context_of.values())),
            "universes_used": sorted({p[0] for p in set(stage1_context_of.values()) | set(stage2_context_of.values())}),
            "neutralizations_used": sorted({p[1] for p in set(stage1_context_of.values()) | set(stage2_context_of.values())}),
            "policy": "rotate fields, operator signatures, universes, neutralizations, and context pairs before reuse where the valid pools permit",
        },
        "stage1": rank1[:200], "results": final[:300], "sample": valid[:20],
        "research_method": "full REGULAR Operator Atlas + grammar-constrained symbolic search + Thompson strategy allocation + balanced per-candidate context diversification + successive-context validation",
    }
