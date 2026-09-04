from __future__ import annotations

import json
import math
import random
import re
import time

from sqlalchemy import desc, select

from app.brain import engine
from app.db import models as M
from app.db.base import SessionLocal
from app.generation import service as gen
from app.simulation import service as sim
import validator as V


WINDOWS = [2, 5, 10, 20, 40, 60, 90, 120, 180, 252]
GROUPS = ["subindustry", "industry", "sector", "market"]
OP_ALTERNATIVES = {
    "rank": ["zscore", "scale"], "zscore": ["rank", "scale"], "scale": ["rank", "zscore"],
    "ts_rank": ["ts_zscore", "ts_scale", "ts_delta"],
    "ts_zscore": ["ts_rank", "ts_scale", "ts_delta"],
    "ts_scale": ["ts_rank", "ts_zscore", "ts_delta"],
    "ts_mean": ["ts_median", "ts_sum"], "ts_median": ["ts_mean"], "ts_sum": ["ts_mean"],
    "ts_std_dev": ["ts_av_diff"], "ts_av_diff": ["ts_std_dev"],
    "group_rank": ["group_zscore", "group_scale"],
    "group_zscore": ["group_rank", "group_scale"], "group_scale": ["group_rank", "group_zscore"],
    "vec_avg": ["vec_sum", "vec_norm", "vec_max", "vec_min"],
    "vec_sum": ["vec_avg", "vec_norm"], "vec_max": ["vec_avg", "vec_min"], "vec_min": ["vec_avg", "vec_max"],
}


def create_run(protocol: dict) -> int:
    with SessionLocal() as db:
        row = M.EvolutionRun(hypothesis=protocol.get("hypothesis", ""),
                             protocol_json=json.dumps(protocol), status="running")
        db.add(row); db.commit(); db.refresh(row); return row.id


def _replace_word(expr: str, old: str, new: str) -> str:
    return re.sub(r"(?<![\w.])" + re.escape(old) + r"(?![\w])", new, expr, count=1)


def _mutate(expr: str, fields: list, rng: random.Random, mate: str = "", direction: dict | None = None) -> tuple[str, str]:
    direction = direction or {}
    requested = direction.get("allowed_mutations", ["window", "field", "operator", "sign", "group"])
    choices = [x for x in requested if x in {"window", "field", "operator", "sign", "group"}]
    if mate and mate != expr and (not direction or "crossover" in requested): choices.append("crossover")
    if not choices: return expr, "no permitted mutation available"
    kind = rng.choice(choices)
    out = expr
    if kind == "window":
        nums = list(re.finditer(r"(?<![\w.])(?:2|3|4|5|10|20|40|60|90|120|180|252)(?![\w.])", expr))
        if nums:
            m = rng.choice(nums)
            allowed_windows = [int(x) for x in direction.get("windows", WINDOWS) if int(x) in WINDOWS]
            pool = [x for x in (allowed_windows or WINDOWS) if str(x) != m.group()]
            if not pool: return expr, "window unchanged"
            new = str(rng.choice(pool))
            out = expr[:m.start()] + new + expr[m.end():]
            return out, f"window {m.group()}→{new}"
    elif kind == "field":
        types = {f.get("id"): str(f.get("type", "MATRIX")).upper() for f in fields}
        used = gen._fields_in(expr, set(types))
        if used:
            forbidden = set(direction.get("forbidden_fields", []))
            old = rng.choice(used); pool = [f for f, t in types.items() if t == types.get(old) and f != old and f not in forbidden]
            if pool:
                new = rng.choice(pool); return _replace_word(expr, old, new), f"field {old}→{new}"
    elif kind == "operator":
        used = [o for o in gen._operators_in(expr) if o in OP_ALTERNATIVES]
        if used:
            old = rng.choice(used)
            allowed_ops = set(direction.get("operators", []))
            pool = [x for x in OP_ALTERNATIVES[old] if not allowed_ops or x in allowed_ops]
            if not pool: return expr, "operator unchanged"
            new = rng.choice(pool)
            return re.sub(r"(?<![\w.])" + re.escape(old) + r"(?=\s*\()", new, expr, count=1), f"operator {old}→{new}"
    elif kind == "sign":
        return f"-({expr})" if not expr.startswith("-(") else expr[2:-1], "invert expected sign"
    elif kind == "group":
        present = [g for g in GROUPS if re.search(r"(?<![\w.])" + g + r"(?![\w])", expr)]
        if present:
            old = rng.choice(present); new = rng.choice([g for g in GROUPS if g != old])
            return _replace_word(expr, old, new), f"group {old}→{new}"
    elif kind == "crossover":
        return f"add({expr}, {mate})", "crossover: combine two same-thesis parents"
    if direction:
        return expr, "no permitted mutation available"
    return f"rank({expr})", "cross-sectional normalization"


def _field_variants(expressions: list[str], fields: list[dict], offset: int = 0) -> list[dict]:
    """Create deterministic field substitutions before random mutations.

    A single-field seed otherwise leaves field exploration to chance. Matrix inputs may be
    replaced by a VECTOR after scalarizing it; VECTOR-to-MATRIX substitution is avoided because
    the surrounding vec_* operator would no longer type-check.
    """
    ids = {str(f.get("id")): str(f.get("type") or "MATRIX").upper() for f in fields if f.get("id")}
    targets = list(ids)
    if targets: targets = targets[offset % len(targets):] + targets[:offset % len(targets)]
    out: list[dict] = []
    for expr in expressions:
        used = gen._fields_in(expr, set(ids))
        for old in used:
            for new in targets:
                if new == old: continue
                old_type, new_type = ids.get(old, "MATRIX"), ids.get(new, "MATRIX")
                if old_type == "VECTOR" and new_type != "VECTOR": continue
                replacement = new if old_type == new_type else f"vec_avg({new})"
                child = _replace_word(expr, old, replacement)
                out.append({"expression": child, "parent": expr,
                            "mutation": f"field {old}→{replacement} (selected pool)"})
    return out


def _coverage_population(expressions: list[str], fields: list[dict], size: int, offset: int = 0) -> list[dict]:
    """Build a population that covers selected fields before adding redundant seed shapes."""
    ids = {str(f.get("id")): str(f.get("type") or "MATRIX").upper() for f in fields if f.get("id")}
    targets = list(ids)
    if targets: targets = targets[offset % len(targets):] + targets[:offset % len(targets)]
    population: list[dict] = []
    seen: set[str] = set()
    for index, target in enumerate(targets):
        for seed in expressions[index % len(expressions):] + expressions[:index % len(expressions)]:
            used = gen._fields_in(seed, set(ids))
            if not used: continue
            if target in used:
                child, mutation = seed, "seed selected for field coverage"
            else:
                old = next((x for x in used if ids.get(x) != "VECTOR" or ids[target] == "VECTOR"), None)
                if not old: continue
                replacement = target if ids.get(old) == ids[target] else f"vec_avg({target})"
                child, mutation = _replace_word(seed, old, replacement), f"field {old}→{replacement} (selected pool)"
            if child not in seen:
                population.append({"expression": child, "parent": "" if child == seed else seed, "mutation": mutation})
                seen.add(child)
                break
        if len(population) >= size: return population
    for seed in expressions:
        if seed not in seen:
            population.append({"expression": seed, "parent": "", "mutation": "seed"})
            seen.add(seed)
        if len(population) >= size: return population
    for variant in _field_variants(expressions, fields, offset):
        if variant["expression"] not in seen:
            population.append(variant); seen.add(variant["expression"])
        if len(population) >= size: break
    return population


def _systematic_variants(expressions: list[str], fields: list[dict], limit: int = 1000) -> list[dict]:
    """Enumerate useful one-step mutations before relying on random sampling.

    This keeps a one-seed study from collapsing when random mutation repeatedly selects an
    unavailable operation.  The caller validates every returned expression, so this function can
    generate broadly while remaining safe for BRAIN.
    """
    out: list[dict] = []; seen = set(expressions)
    def add(expr: str, parent: str, mutation: str):
        if expr and expr not in seen and len(out) < limit:
            seen.add(expr); out.append({"expression": expr, "parent": parent, "mutation": mutation})
    bases = list(expressions)
    field_rows = _field_variants(expressions, fields)
    for row in field_rows:
        add(row["expression"], row["parent"], row["mutation"])
    bases += [x["expression"] for x in field_rows]
    for base in bases:
        for match in list(re.finditer(r"(?<![\w.])(?:2|3|4|5|10|20|40|60|90|120|180|252)(?![\w.])", base)):
            for window in WINDOWS:
                if str(window) != match.group():
                    add(base[:match.start()] + str(window) + base[match.end():], base,
                        f"window {match.group()}→{window}")
        for old in gen._operators_in(base):
            for new in OP_ALTERNATIVES.get(old, []):
                add(re.sub(r"(?<![\w.])" + re.escape(old) + r"(?=\s*\()", new, base, count=1),
                    base, f"operator {old}→{new}")
        for old in GROUPS:
            if re.search(r"(?<![\w.])" + old + r"(?![\w])", base):
                for new in GROUPS:
                    if new != old: add(_replace_word(base, old, new), base, f"group {old}→{new}")
        add(f"-({base})", base, "invert expected sign")
        for wrapper in ("rank", "zscore", "scale"):
            add(f"{wrapper}({base})", base, f"add {wrapper} normalization")
        for op in ("ts_rank", "ts_zscore", "ts_mean", "ts_delta"):
            for window in (5, 20, 60, 120, 252):
                add(f"{op}({base}, {window})", base, f"add {op} horizon {window}")
        if len(out) >= limit: break
    return out


def _build_unique_population(parents: list[str], fields: list[dict], size: int, offset: int,
                             evaluated: set[str], max_ops: int, categories: dict,
                             direction: dict, rng: random.Random) -> list[dict]:
    """Fill a generation with validated, unseen and structurally distinct expressions."""
    raw = _coverage_population(parents, fields, size, offset)
    raw.extend(_systematic_variants(parents, fields, max(size * 30, 300)))
    valid = _valid_candidates(raw, fields, max_ops, categories)
    chosen, seen = [], set(evaluated)
    for row in valid:
        if row["expression"] not in seen:
            chosen.append(row); seen.add(row["expression"])
        if len(chosen) >= size: return chosen
    attempts = 0
    frontier = [x["expression"] for x in valid] or list(parents)
    while len(chosen) < size and attempts < size * 100 and frontier:
        attempts += 1
        parent = rng.choice(frontier); mate = rng.choice(frontier)
        child, mutation = _mutate(parent, fields, rng, mate, direction)
        if child in seen: continue
        row = {"expression": child, "parent": parent, "mutation": mutation}
        checked = _valid_candidates([row], fields, max_ops, categories)
        if checked:
            chosen.append(checked[0]); frontier.append(child); seen.add(child)
    return chosen


def _valid_candidates(candidates: list[dict], fields: list, max_ops: int, categories: dict | None = None) -> list[dict]:
    multi = any(len(set(gen._fields_in(c["expression"], {f.get("id") for f in fields}))) > 1 for c in candidates)
    checked = gen.validate_expressions([c["expression"] for c in candidates], fields, max_ops, multi)
    out = [c for c, verdict in zip(candidates, checked["results"])
           if verdict["ok"] and not _structurally_redundant(c["expression"])]
    if categories:
        ids = {f.get("id") for f in fields}
        out = [c for c in out if len({categories.get(fid) for fid in gen._fields_in(c["expression"], ids)
                                      if categories.get(fid)}) <= 2]
    return out


def _structurally_redundant(expression: str) -> bool:
    """Reject algebraic/idempotent shapes that pass syntax checks but add no information."""
    try: root = V.parse(expression)
    except Exception: return True
    stack = [root]
    idempotent = {"rank", "zscore", "scale"}
    while stack:
        node = stack.pop()
        if isinstance(node, V.Call):
            pos = [x for x in node.args if not isinstance(x, V.KwArg)]
            if node.name in idempotent and pos and isinstance(pos[0], V.Call) and pos[0].name == node.name:
                return True
            if node.name in {"add", "subtract", "multiply", "divide"} and len(pos) >= 2 and repr(pos[0]) == repr(pos[1]):
                return True
            stack.extend(node.args)
        elif isinstance(node, V.KwArg): stack.append(node.value)
        elif isinstance(node, V.Unary): stack.append(node.operand)
        elif isinstance(node, V.BinOp):
            if node.op in {"-", "/"} and repr(node.left) == repr(node.right): return True
            stack.extend([node.left, node.right])
        elif isinstance(node, V.Seq): stack.extend(node.statements)
    return False


def _complexity(expression: str) -> int:
    try: return V._count_calls(V.parse(expression), ignore_prefixes=("vec_",))
    except Exception: return 999


def _thesis_review(candidates: list[dict], hypothesis: str, fields: list, chain) -> list[dict]:
    """Keep only mutations that still test the declared thesis; syntax validity alone cannot
    detect a semantic mutation that silently changes the research question."""
    if not candidates: return []
    field_text = gen._field_summary(fields, {}, max_fields=80)
    lines = "\n".join(f"{i}|||{c['expression']}" for i, c in enumerate(candidates))
    prompt = ("You are the semantic boundary of a genetic alpha experiment. Decide whether each candidate still "
              "tests the FIXED hypothesis using fields whose descriptions support the mechanism. DROP blind field "
              "substitution, changed economic sign without justification, timing leakage, redundant crossover, "
              "and transformations that change the thesis. Be conservative.\nFIXED HYPOTHESIS:\n" + hypothesis +
              "\nFIELDS:\n" + field_text + "\nCANDIDATES:\n" + lines +
              "\nReturn ONLY a JSON array with one string per candidate: index|||KEEP or DROP|||short reason")
    import llm_providers as L
    res = L.MultiLLM(chain).generate_list(prompt, n=len(candidates))
    keep = set(); parsed = 0
    for item in res.expressions:
        parts = [x.strip() for x in str(item).split("|||")]
        if len(parts) >= 2 and parts[0].isdigit() and parts[1].upper() in {"KEEP", "DROP"}:
            parsed += 1
            if parts[1].upper() == "KEEP": keep.add(int(parts[0]))
    return [c for i, c in enumerate(candidates) if i in keep] if parsed else candidates


def _aggregate(rows: list[dict], expr: str, parent: str, mutation: str) -> dict:
    rr = [r for r in rows if r.get("expr") == expr]
    def vals(k): return [abs(float(r[k])) for r in rr if r.get(k) is not None]
    mean = lambda xs: sum(xs) / len(xs) if xs else 0.0
    sharpe, fitness, turnover, returns, margin, drawdown = vals("sharpe"), vals("fitness"), vals("turnover"), vals("returns"), vals("margin"), vals("drawdown")
    corr = vals("prod_corr") + vals("self_corr")
    complexity = _complexity(expr)
    stability = 1.0 / (1.0 + (max(fitness) - min(fitness) if len(fitness) > 1 else 0.0))
    return {"expression": expr, "parent": parent, "mutation": mutation,
            "sharpe": mean(sharpe), "fitness": mean(fitness), "turnover": mean(turnover),
            "returns": mean(returns), "margin": mean(margin), "drawdown": mean(drawdown), "stability": stability,
            "correlation": max(corr) if corr else 0.0,
            "complexity": complexity, "passed_configs": sum(1 for r in rr if r.get("passed")),
            "configs": len(rr), "alpha_ids": [r.get("alpha_id") for r in rr if r.get("alpha_id")]}


def _novelty(expr: str, population: list[dict]) -> float:
    a = set(gen._operators_in(expr) + gen._leaf_idents(expr))
    others = [set(gen._operators_in(x["expression"]) + gen._leaf_idents(x["expression"])) for x in population if x["expression"] != expr]
    if not others: return 1.0
    sims = [len(a & b) / max(1, len(a | b)) for b in others]
    return 1.0 - max(sims)


def _dominates(a: dict, b: dict) -> bool:
    maximize = ("sharpe", "fitness", "returns", "margin", "stability", "novelty")
    minimize = ("turnover", "drawdown", "correlation", "complexity")
    no_worse = all(a[k] >= b[k] for k in maximize) and all(a[k] <= b[k] for k in minimize)
    better = any(a[k] > b[k] for k in maximize) or any(a[k] < b[k] for k in minimize)
    return no_worse and better


def _pareto(pop: list[dict]) -> list[dict]:
    remaining = list(pop); ranked = []; rank = 0
    while remaining:
        front = [x for x in remaining if not any(_dominates(y, x) for y in remaining if y is not x)]
        for x in front: x["pareto_rank"] = rank
        ranked.extend(front); remaining = [x for x in remaining if x not in front]; rank += 1
    for x in ranked:
        x["selection_score"] = (x["fitness"] * 2 + x["sharpe"] + x["stability"] + x["novelty"]
                                - x["turnover"] - x["drawdown"] - x["correlation"] - 0.08 * x["complexity"])
    return sorted(ranked, key=lambda x: (x["pareto_rank"], -x["selection_score"]))


def _save_generation(run_id: int, generation: int, pop: list[dict], survivors: set[str]):
    with SessionLocal() as db:
        for x in pop:
            db.add(M.EvolutionIndividual(run_id=run_id, generation=generation, expression=x["expression"],
                    parent_expression=x.get("parent", ""), mutation=x.get("mutation", ""),
                    metrics_json=json.dumps(x), pareto_rank=x.get("pareto_rank", 999),
                    survived=x["expression"] in survivors))
        db.commit()


def _deep_values(value, keys: set[str], out=None):
    if out is None: out = {}
    if isinstance(value, dict):
        for k, v in value.items():
            if str(k).lower() in keys and not isinstance(v, (dict, list)) and str(k).lower() not in out:
                out[str(k).lower()] = v
            _deep_values(v, keys, out)
    elif isinstance(value, list):
        for v in value: _deep_values(v, keys, out)
    return out


def import_alpha_seeds(alpha_ids: list[str], fields: list[dict], instrument: str, region: str,
                       delay: int, universe: str, progress=lambda **k: None) -> dict:
    import llm_providers as L, keys as keymgr
    from app.research.service import fetch_alpha
    ids = list(dict.fromkeys(str(x).strip() for x in alpha_ids if str(x).strip()))
    target_fields = [f for f in fields if f.get("id")]
    if not target_fields:
        raise RuntimeError("Select target datafields in Data Explorer before importing alpha IDs.")
    chain = L.default_chain(keymgr.get_preferred())
    if not chain:
        raise RuntimeError("No LLM providers set up. Add an API key in Settings.")
    multi = L.MultiLLM(chain)
    selected = {f.get("id"): f for f in fields}
    try:
        from app.catalog.service import local_fields
        catalog = {f["id"]: f for f in local_fields([], instrument, region, delay, universe)}
    except Exception:
        catalog = {}
    sources, generated, seed_errors = [], [], []
    group_ids = {"market", "sector", "industry", "subindustry", "country", "exchange"}
    for i, aid in enumerate(ids):
        progress(total=len(ids), done=i, message=f"fetching BRAIN alpha {aid}…")
        source = fetch_alpha(aid); expr = source.get("expression", "")
        leaves = [x for x in gen._leaf_idents(expr) if x.lower() not in group_ids]
        resolved = [selected.get(x) or catalog.get(x) for x in leaves]
        unresolved = [x for x, f in zip(leaves, resolved) if not f]
        raw = source.get("raw", {})
        settings = _deep_values(raw, {"region", "delay", "universe", "neutralization", "decay", "truncation", "pasteurization", "nanhandling"})
        metrics = _deep_values(raw, {"sharpe", "fitness", "turnover", "returns", "margin", "drawdown"})
        source_fields = [f for f in resolved if f]
        source_row = {"alpha_id": aid, "expression": expr, "fields": leaves, "resolved_fields": source_fields,
                      "unresolved_fields": unresolved, "settings": settings, "metrics": metrics}
        progress(total=len(ids), done=i, message=f"generating a target-field seed for {aid}…")
        target_context = gen._field_summary(target_fields, {}, max_fields=len(target_fields))
        source_context = gen._field_summary(source_fields, {}, max_fields=len(source_fields)) if source_fields else "(metadata unavailable; infer cautiously from identifiers)"
        prompt = (
            "You are translating one existing WorldQuant BRAIN alpha into a NEW research seed. "
            "Preserve only the defensible mathematical and economic mechanism; do not copy the source formula, "
            "fit to its reported metrics, or substitute fields merely because their names look similar. Read every "
            "full field description. Return ONLY a JSON array containing 4 distinct FastExpr candidate strings. "
            "Each candidate must use one or two IDs from TARGET FIELDS only, use valid positional arguments, contain "
            "at most 8 operators, and scalarize every VECTOR with a vec_* operator before time-series or cross-sectional operators. "
            "Candidates should vary the implementation while retaining the source mechanism so validation can choose one.\n"
            f"Target market: {instrument} {region} D{delay} {universe}.\n"
            f"Source alpha ID: {aid}\nSource expression (reference only): {expr}\n"
            f"Source settings: {json.dumps(settings, ensure_ascii=False)}\nSource metrics (context, never an optimization target): {json.dumps(metrics, ensure_ascii=False)}\n"
            f"Source field metadata:\n{source_context}\nTARGET FIELDS:\n{target_context}"
        )
        validator = gen._validator(target_fields, 8, True)
        try:
            out = L.generate_valid(multi, validator, prompt, repair_rounds=2, base_context="Use TARGET FIELDS only.")
            target_ids = {f["id"] for f in target_fields}
            valid = [e for e in out["valid"] if target_ids.intersection(gen._leaf_idents(e))]
            if not valid:
                raise RuntimeError("the LLM returned no expression that passed target-field validation")
            seed = valid[0]
            source_row.update({"generated_seed": seed, "seed_provider": out["provider"], "seed_model": out["model"]})
            generated.append(seed)
        except Exception as exc:
            seed_errors.append({"alpha_id": aid, "error": str(exc)})
        sources.append(source_row)
    if seed_errors:
        detail = "; ".join(f"{x['alpha_id']}: {x['error']}" for x in seed_errors)
        raise RuntimeError("Could not create a validated LLM seed for every alpha ID. " + detail)
    progress(total=len(ids), done=len(ids), message=f"created {len(generated)} validated alpha-derived seed(s)")
    return {"sources": sources, "expressions": generated, "unresolved_fields": [],
            "unresolved_source_fields": sorted({f for x in sources for f in x["unresolved_fields"]})}


def available_alpha_seeds(limit: int = 100) -> list[dict]:
    """Previously simulated/passed alpha IDs are a quick picker; arbitrary submitted IDs remain importable."""
    with SessionLocal() as db:
        rows = db.scalars(select(M.SimResult).where(M.SimResult.alpha_id != "")
            .order_by(desc(M.SimResult.passed_gate), desc(M.SimResult.created_at)).limit(max(1, min(limit, 500)))).all()
    return [{"alpha_id": x.alpha_id, "expression": x.expression, "region": x.region, "delay": x.delay,
             "universe": x.universe, "neutralization": x.neutralization, "sharpe": x.sharpe,
             "fitness": x.fitness, "turnover": x.turnover, "passed": x.passed_gate} for x in rows]


def suggest_direction(*, hypothesis: str, expressions: list[str], fields: list[dict], categories: dict,
                      region: str, delay: int, instrument: str, universes: list[str], baselines: list[dict]) -> dict:
    import llm_providers as L, keys as keymgr
    chain = L.default_chain(keymgr.get_preferred())
    if not chain: raise RuntimeError("No LLM providers set up. Add an API key in Settings.")
    prompt = ("You are designing ONE bounded genetic-search protocol for WorldQuant BRAIN FastExpr alphas. "
        "Preserve the economic thesis and reduce wasted simulations. Use field descriptions and source-alpha metrics. "
        "Do not optimize toward one historical metric or recommend blind field substitution. Return ONLY a JSON array "
        "of strings using KEY|||VALUE. Required keys: HYPOTHESIS, OBJECTIVE, MUTATIONS (comma list from window,field,operator,sign,group,crossover), "
        "WINDOWS (comma-separated values chosen from 2,5,10,20,40,60,90,120,180,252), OPERATORS (comma list), "
        "FORBIDDEN_FIELDS (comma list), POPULATION, GENERATIONS, MAX_OPERATORS, MUTATION_RATE, RATIONALE, FALSIFICATION.\n"
        f"Context: {instrument} {region} D{delay}; universes={universes}.\nCurrent thesis: {hypothesis or '(derive from source mechanism)'}.\n"
        f"Seeds: {json.dumps(expressions)}\nBaselines: {json.dumps(baselines)[:12000]}\nFields:\n"
        + gen._field_summary(fields, categories, max_fields=100))
    res = L.MultiLLM(chain).generate_list(prompt, n=12)
    raw = {}
    for item in res.expressions:
        parts = str(item).split("|||", 1)
        if len(parts) == 2: raw[parts[0].strip().upper()] = parts[1].strip()
    csv = lambda key: [x.strip() for x in raw.get(key, "").split(",") if x.strip()]
    def number(key, default, cast=float):
        try: return cast(raw.get(key, default))
        except (TypeError, ValueError): return default
    direction = {"hypothesis": raw.get("HYPOTHESIS", hypothesis), "objective": raw.get("OBJECTIVE", "balanced robustness"),
        "allowed_mutations": csv("MUTATIONS") or ["window", "field", "operator", "group"],
        "windows": [int(x) for x in csv("WINDOWS") if x.isdigit() and int(x) in WINDOWS] or WINDOWS,
        "operators": csv("OPERATORS"), "forbidden_fields": csv("FORBIDDEN_FIELDS"),
        "population_size": max(4, min(40, number("POPULATION", 12, int))),
        "generations": max(1, min(20, number("GENERATIONS", 4, int))),
        "max_operators": max(1, min(20, number("MAX_OPERATORS", 6, int))),
        "mutation_rate": max(.05, min(1.0, number("MUTATION_RATE", .8))),
        "rationale": raw.get("RATIONALE", ""), "falsification": raw.get("FALSIFICATION", ""),
        "provider": res.provider, "model": res.model}
    return direction


def suggest_hypothesis(*, fields: list[dict], instrument: str, region: str, delay: int,
                       universe: str, seed_expressions: list[str]) -> dict:
    """Draft one testable thesis from full selected-field metadata; never generate expressions."""
    import llm_providers as L, keys as keymgr
    chain = L.default_chain(keymgr.get_preferred())
    if not chain: raise RuntimeError("No LLM providers set up. Add an API key in Settings.")
    prompt = (
        "Draft ONE concise, falsifiable economic hypothesis for a WorldQuant BRAIN alpha evolution study. "
        "Ground it only in the supplied field descriptions. State: economic mechanism, expected direction or "
        "conditional relationship, plausible horizon, and a clear rejection condition. Do not claim causality, "
        "invent unavailable data, mention Sharpe targets, or output an alpha formula. Return ONLY a JSON array "
        "containing the hypothesis as one plain string.\n"
        f"Market: {instrument} {region} D{delay} {universe}\n"
        f"Existing manual seeds (context only): {json.dumps(seed_expressions, ensure_ascii=False)}\n"
        f"Selected fields:\n{gen._field_summary(fields, {}, max_fields=len(fields))}"
    )
    result = L.MultiLLM(chain).generate_list(prompt, n=1, max_tokens=1200)
    if not result.expressions: raise RuntimeError("The LLM returned no hypothesis.")
    return {"hypothesis": str(result.expressions[0]).strip(), "provider": result.provider, "model": result.model}


def run_evolution(*, run_id: int, protocol: dict, progress, should_cancel) -> dict:
    rng = random.Random(run_id)
    fields = list(protocol["fields"]); max_ops = protocol["max_operators"]
    policy = protocol.get("catalog_policy", "selected")
    if policy != "selected":
        try:
            from app.catalog.service import compatible_fields
            expanded = {f.get("id"): f for f in fields}
            for base in list(fields):
                p = "semantic" if policy == "underexplored" else policy
                for f in compatible_fields(base.get("id"), protocol["instrument"], protocol["region"],
                    protocol["delay"], protocol["universes"][0], p, protocol.get("max_catalog_fields", 40)):
                    expanded.setdefault(f["id"], f)
            fields = list(expanded.values())[:len(protocol["fields"]) + protocol.get("max_catalog_fields", 40)]
            if policy == "underexplored": fields.sort(key=lambda f: int(f.get("alphaCount") or 0))
        except Exception: pass
    categories = dict(protocol.get("categories") or {})
    categories.update({f["id"]: f.get("category", "") for f in fields if f.get("category")})
    protocol["categories"] = categories
    protocol["effective_field_count"] = len(fields)
    seeds = list(dict.fromkeys(e.strip() for e in protocol["expressions"] if e.strip()))
    checked = gen.validate_expressions(seeds, fields, max_ops, multi_field=True)
    seeds = [x["expr"] for x in checked["results"] if x["ok"]]
    if not seeds: raise RuntimeError("None of the seed expressions passed validation with the selected fields.")
    pop_size = protocol["population_size"]; elite_n = min(protocol["elite_size"], pop_size)
    budget = protocol["max_evaluations"]; evaluated: set[str] = set(); parents = seeds
    configs_per_expression = max(1, len(protocol["universes"]) * len(protocol["neutralizations"]))
    used_budget = 0
    history = []; final = []; archive: dict[str, dict] = {}; economic_flags = 0
    try:
        expression_capacity = budget // configs_per_expression
        planned_generations = min(20, max(protocol["generations"], math.ceil(expression_capacity / pop_size)))
        for generation in range(planned_generations):
            if should_cancel() or used_budget >= budget: break
            # Selected-field coverage takes precedence over a long seed list. The offset rotates
            # pools larger than the population across later generations.
            candidates = _build_unique_population(parents, fields, pop_size, generation * pop_size,
                evaluated, max_ops, protocol.get("categories") or {}, protocol.get("direction") or {}, rng)
            remaining_exprs = max(0, (budget - used_budget) // configs_per_expression)
            candidates = [c for c in candidates if c["expression"] not in evaluated][:remaining_exprs]
            if not candidates: break
            # The economic critic is an additional pre-simulation screen. A provider failure does not
            # destroy the run; deterministic validation remains authoritative.
            if protocol.get("economic_review"):
                try:
                    import llm_providers as L, keys as keymgr
                    chain = L.default_chain(keymgr.get_preferred())
                    if chain:
                        kept, _ = gen._economic_review([c["expression"] for c in candidates], fields,
                            protocol["region"], protocol["delay"], protocol["instrument"], chain,
                            progress=lambda **k: None)
                        keep = set(kept)
                        approved = _thesis_review([c for c in candidates if c["expression"] in keep],
                                                  protocol["hypothesis"], fields, chain)
                        approved_ids = {c["expression"] for c in approved}
                        flagged = [c for c in candidates if c["expression"] not in approved_ids]
                        economic_flags += len(flagged)
                        # The review ranks the batch but never silently collapses an explicitly
                        # budgeted population. BRAIN evidence decides which candidates survive.
                        for c in flagged: c["mutation"] += "; economic review flagged"
                        candidates = approved + flagged
                except Exception: pass
            if not candidates: break
            progress(total=budget, done=used_budget, message=f"generation {generation + 1}: simulating {len(candidates)} valid mutations…")
            result = sim.run_simulation(expressions=[c["expression"] for c in candidates],
                region=protocol["region"], delay=protocol["delay"], instrument=protocol["instrument"],
                universes=protocol["universes"], neutralizations=protocol["neutralizations"],
                decay=protocol["decay"], truncation=protocol["truncation"], test_period="P0Y",
                pasteurization="ON", unit_handling="VERIFY", nan_handling="OFF", max_trade="OFF",
                visualization=False, concurrency=protocol["concurrency"], limit_of_multi=10,
                max_turnover=.70, min_sharpe=sim.gate_thresholds(protocol["delay"])["sharpe"],
                min_fitness=sim.gate_thresholds(protocol["delay"])["fitness"], max_corr=.70,
                tag="", winner_tag="", winner_color="GREEN", tag_winners_above=1.0,
                check_submission=protocol.get("correlation_checks", False), get_pnl=False, get_stats=False,
                progress=lambda **k: None, should_cancel=should_cancel)
            evaluated.update(c["expression"] for c in candidates)
            used_budget += int(result.get("configs", len(candidates) * configs_per_expression))
            scored = [_aggregate(result.get("results", []), c["expression"], c["parent"], c["mutation"]) for c in candidates]
            for x in scored: x["novelty"] = _novelty(x["expression"], scored)
            archive.update({x["expression"]: x for x in scored})
            combined = list(archive.values())
            for x in combined: x["novelty"] = _novelty(x["expression"], combined)
            final = _pareto(combined); parents = [x["expression"] for x in final[:elite_n]]
            survivors = set(parents); _save_generation(run_id, generation, scored, survivors)
            history.append({"generation": generation, "evaluated": len(scored), "survivors": final[:elite_n]})
            progress(total=budget, done=used_budget, log=f"generation {generation + 1}: {len(scored)} new, {len(parents)} Pareto survivors from {len(archive)} total")
        robustness = None
        if protocol.get("final_walk_forward") and final:
            ids = {f.get("id") for f in fields if f.get("id")}
            _, d0, u0 = engine.valid_combo(protocol["instrument"], protocol["region"], 0, "TOP3000")
            _, d1, u1 = engine.valid_combo(protocol["instrument"], protocol["region"], 1, "TOP3000")
            common = ids if d0 == 0 and d1 == 1 else set()
            if common:
                common &= engine.datafields_present(protocol["region"], 0, u0, protocol["instrument"], ids)
                common &= engine.datafields_present(protocol["region"], 1, u1, protocol["instrument"], ids)
            if common == ids:
                robustness = sim.run_walk_forward(expressions=[x["expression"] for x in final[:elite_n]],
                    region=protocol["region"], instrument=protocol["instrument"],
                    neutralizations=protocol["neutralizations"], decay=protocol["decay"],
                    truncation=protocol["truncation"], concurrency=protocol["concurrency"], limit_of_multi=10,
                    tag="", winner_tag="", progress=lambda **k: None, should_cancel=should_cancel)
            else: robustness = {"skipped": "delay 0 and delay 1 do not share every selected datafield"}
        baselines = protocol.get("baselines", [])
        for survivor in final[:elite_n]:
            base = next((b for b in baselines if b.get("expression") == survivor.get("expression")), baselines[0] if baselines else None)
            if base:
                metrics = base.get("metrics", {})
                survivor["baseline"] = {"alpha_id": base.get("alpha_id"), "expression": base.get("expression"), "metrics": metrics}
                survivor["baseline_delta"] = {k: survivor.get(k, 0) - float(metrics.get(k) or 0)
                    for k in ("sharpe", "fitness", "turnover", "returns", "margin", "drawdown")}
        evolved = sorted(archive.values(), key=lambda x: (x.get("pareto_rank", 999), -x.get("selection_score", 0)))
        out = {"run_id": run_id, "hypothesis": protocol["hypothesis"], "evaluations": used_budget,
               "evaluated_expressions": len(evaluated), "economic_review_flags": economic_flags,
               "budget": budget, "generations": history, "pareto_survivors": final[:elite_n],
               "evolved_expressions": evolved, "search_exhausted": used_budget < budget and not should_cancel(),
               "robustness": robustness, "cancelled": should_cancel()}
        with SessionLocal() as db:
            row = db.get(M.EvolutionRun, run_id); row.status = "cancelled" if should_cancel() else "done"
            row.updated_at = time.time(); row.result_json = json.dumps(out); db.commit()
        return out
    except Exception:
        with SessionLocal() as db:
            row = db.get(M.EvolutionRun, run_id)
            if row: row.status = "error"; row.updated_at = time.time(); db.commit()
        raise


def list_runs(limit=30) -> list:
    with SessionLocal() as db:
        rows = db.scalars(select(M.EvolutionRun).order_by(desc(M.EvolutionRun.created_at)).limit(limit)).all()
        return [{"id": r.id, "created_at": r.created_at, "status": r.status, "hypothesis": r.hypothesis,
                 "protocol": json.loads(r.protocol_json or "{}"), "result": json.loads(r.result_json or "{}")} for r in rows]


def get_run(run_id: int) -> dict | None:
    with SessionLocal() as db:
        run = db.get(M.EvolutionRun, run_id)
        if not run: return None
        inds = db.scalars(select(M.EvolutionIndividual).where(M.EvolutionIndividual.run_id == run_id)
                          .order_by(M.EvolutionIndividual.generation, M.EvolutionIndividual.pareto_rank)).all()
        return {"id": run.id, "status": run.status, "hypothesis": run.hypothesis,
                "protocol": json.loads(run.protocol_json or "{}"), "result": json.loads(run.result_json or "{}"),
                "individuals": [{"generation": x.generation, "expression": x.expression,
                    "parent": x.parent_expression, "mutation": x.mutation, "pareto_rank": x.pareto_rank,
                    "survived": x.survived, "metrics": json.loads(x.metrics_json or "{}")} for x in inds]}
