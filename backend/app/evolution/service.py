from __future__ import annotations

import json
import math
import random
import re
import time

from sqlalchemy import delete, desc, select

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


def _serialize(node) -> str:
    """Stable FastExpr serialization used for reproducible identity and hashing."""
    if isinstance(node, V.Num): return node.raw
    if isinstance(node, V.Str): return node.raw
    if isinstance(node, V.Ident): return node.name
    if isinstance(node, V.KwArg): return f"{node.name}={_serialize(node.value)}"
    if isinstance(node, V.Call): return f"{node.name}({', '.join(_serialize(x) for x in node.args)})"
    if isinstance(node, V.Unary): return f"{node.op}({_serialize(node.operand)})"
    if isinstance(node, V.BinOp): return f"({_serialize(node.left)} {node.op} {_serialize(node.right)})"
    if isinstance(node, V.Seq): return "; ".join(_serialize(x) for x in node.statements)
    raise TypeError(type(node).__name__)


def canonical(expression: str) -> str:
    return _serialize(V.parse(expression.strip()))


def expression_hash(expression: str) -> str:
    import hashlib
    return hashlib.sha256(canonical(expression).encode("utf-8")).hexdigest()


PRESETS = {
    "quick": {"population_size": 8, "generations": 2, "elite_size": 3, "max_operators": 4,
              "mutation_rate": .65, "robustness": "pilot"},
    "balanced": {"population_size": 12, "generations": 4, "elite_size": 4, "max_operators": 6,
                 "mutation_rate": .80, "robustness": "promote"},
    "robust": {"population_size": 20, "generations": 6, "elite_size": 6, "max_operators": 8,
               "mutation_rate": .90, "robustness": "full"},
}
MUTATION_GRAMMAR_VERSION = "manual-ast-1"
MUTATION_METHODS = {
    "horizon": "Change lookback windows while preserving the operator structure.",
    "field": "Replace a field inside the chosen dataset/category boundary.",
    "operator": "Swap an operator for a compatible operator from the same family.",
    "sign": "Test whether the economic direction is reversed.",
    "group": "Change the grouping level used by a group operation.",
    "normalize": "Add rank, z-score, or scale normalization.",
    "smooth": "Add a mean, median, or decay horizon around the signal.",
    "difference": "Test changes rather than levels with delta or average-difference transforms.",
    "simplify": "Remove a removable outer transform to test a simpler descendant.",
    "crossover": "Combine two validated parents and revalidate the resulting type flow.",
}


def preview(protocol: dict) -> dict:
    preset_name = str(protocol.get("preset", "balanced")).lower()
    preset = dict(PRESETS.get(preset_name, PRESETS["balanced"]))
    fields = protocol.get("fields") or []
    seeds = list(dict.fromkeys(str(x).strip() for x in protocol.get("expressions", []) if str(x).strip()))
    checked = gen.validate_expressions(seeds, fields, preset["max_operators"], multi_field=True)
    valid = [canonical(x["expr"]) for x in checked["results"] if x["ok"]]
    invalid = [{"expression": x["expr"], "issues": x["issues"]} for x in checked["results"] if not x["ok"]]
    candidate_count = max(4, min(int(protocol.get("candidate_count", 30)), 400))
    universes = protocol.get("universes") or [protocol.get("universe", "TOP3000")]
    neutralizations = protocol.get("neutralizations") or ["INDUSTRY"]
    configs = max(1, len(universes) * len(neutralizations))
    promoted = 0
    if preset["robustness"] == "promote" and configs > 1:
        promoted = max(preset["elite_size"], math.ceil(candidate_count / 3))
    elif preset["robustness"] == "full" and configs > 1:
        promoted = max(preset["elite_size"], math.ceil(candidate_count / 2))
    promoted = min(candidate_count, promoted)
    max_configurations = candidate_count + promoted * (configs - 1)
    field_map = {f.get("id"): f for f in fields if f.get("id")}
    seed_profiles = []
    for expression in valid:
        used = [field_map[x] for x in gen._fields_in(expression, set(field_map))]
        datasets = sorted({str(x.get("dataset_id") or "unknown") for x in used})
        cats = sorted({str(x.get("category") or "unknown") for x in used})
        seed_profiles.append({"expression": expression, "fields": [x["id"] for x in used],
            "datasets": datasets, "categories": cats,
            "relationship": "single field" if len(used) == 1 else
                ("same dataset" if len(datasets) == 1 else "different datasets, same category" if len(cats) == 1
                 else "different datasets and categories")})
    relationship_counts: dict[str, int] = {}
    for profile in seed_profiles:
        relationship_counts[profile["relationship"]] = relationship_counts.get(profile["relationship"], 0) + 1
    generated: list[dict] = []
    generated_ids: set[str] = set()
    parents = valid
    rng = random.Random(int(protocol.get("random_seed", 1)))
    if valid:
        planned = min(50, max(preset["generations"], math.ceil(candidate_count / preset["population_size"])))
        for generation in range(planned):
            wanted = min(preset["population_size"], candidate_count - len(generated))
            if wanted <= 0: break
            batch = _build_unique_population(parents, fields, wanted, generation * preset["population_size"],
                generated_ids, preset["max_operators"], protocol.get("categories") or {},
                protocol.get("direction") or {}, rng)
            for row in batch:
                row = dict(row); row["generation"] = generation + 1; row["status"] = "generated"
                row["expression_hash"] = expression_hash(row["expression"])
                row["complexity"] = _complexity(row["expression"])
                generated.append(row); generated_ids.add(row["expression"])
            if not batch: break
            parents = [x["expression"] for x in batch]
    return {"preset": preset_name, "expanded": preset, "valid_seeds": valid, "invalid_seeds": invalid,
            "seed_profiles": seed_profiles[:8], "relationship_counts": relationship_counts,
            "generated_candidates": generated, "generated_count": len(generated),
            "field_count": len(fields), "candidate_count": candidate_count,
            "pilot_configurations": candidate_count, "promoted_candidates": promoted,
            "max_configurations": max_configurations,
            "configurations_per_promoted_candidate": configs,
            "scope": protocol.get("scope", "selected"),
            "diversity": ["field exposure", "operator family", "horizon", "structure"]}


def create_run(protocol: dict) -> int:
    with SessionLocal() as db:
        row = M.EvolutionRun(hypothesis=protocol.get("hypothesis", ""),
                             protocol_json=json.dumps(protocol), status="queued")
        db.add(row); db.commit(); db.refresh(row); return row.id


def _tuple_tree(value):
    return tuple(_tuple_tree(x) for x in value) if isinstance(value, list) else value


def _checkpoint(run_id: int, payload: dict) -> None:
    with SessionLocal() as db:
        row = db.get(M.EvolutionRun, run_id)
        if row:
            row.result_json = json.dumps({"checkpoint": payload})
            row.updated_at = time.time(); db.commit()


def _replace_word(expr: str, old: str, new: str) -> str:
    return re.sub(r"(?<![\w.])" + re.escape(old) + r"(?![\w])", new, expr, count=1)


def _mutate(expr: str, fields: list, rng: random.Random, mate: str = "", direction: dict | None = None) -> tuple[str, str]:
    direction = direction or {}
    requested = direction.get("allowed_mutations", list(MUTATION_METHODS))
    choices = [x for x in requested if x in MUTATION_METHODS and x != "crossover"]
    if mate and mate != expr and "crossover" in requested: choices.append("crossover")
    if not choices: return expr, "no permitted mutation available"
    kind = rng.choice(choices)
    out = expr
    if kind == "horizon":
        nums = list(re.finditer(r"(?<![\w.])(?:2|3|4|5|10|20|40|60|90|120|180|252)(?![\w.])", expr))
        if nums:
            m = rng.choice(nums)
            allowed_windows = [int(x) for x in direction.get("windows", WINDOWS) if int(x) in WINDOWS]
            pool = [x for x in (allowed_windows or WINDOWS) if str(x) != m.group()]
            if not pool: return expr, "window unchanged"
            new = str(rng.choice(pool))
            out = expr[:m.start()] + new + expr[m.end():]
            return out, f"horizon {m.group()}→{new}"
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
    elif kind == "normalize":
        op = rng.choice(["rank", "zscore", "scale"])
        return f"{op}({expr})", f"normalize with {op}"
    elif kind == "smooth":
        op = rng.choice(["ts_mean", "ts_median"]); window = rng.choice(WINDOWS)
        return f"{op}({expr}, {window})", f"smooth with {op} over {window}"
    elif kind == "difference":
        op = rng.choice(["ts_delta", "ts_av_diff"]); window = rng.choice(WINDOWS)
        return f"{op}({expr}, {window})", f"difference with {op} over {window}"
    elif kind == "simplify":
        try:
            root = V.parse(expr)
            if isinstance(root, V.Call):
                positional = [x for x in root.args if not isinstance(x, V.KwArg)]
                if positional: return _serialize(positional[0]), f"simplify by removing {root.name}"
        except Exception: pass
    elif kind == "crossover":
        op = rng.choice(["add", "subtract", "multiply"])
        return f"{op}({expr}, {mate})", f"crossover with {op}"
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
                        f"horizon {match.group()}→{window}")
        for old in gen._operators_in(base):
            for new in OP_ALTERNATIVES.get(old, []):
                add(re.sub(r"(?<![\w.])" + re.escape(old) + r"(?=\s*\()", new, base, count=1),
                    base, f"operator {old}→{new}")
        for old in GROUPS:
            if re.search(r"(?<![\w.])" + old + r"(?![\w])", base):
                for new in GROUPS:
                    if new != old: add(_replace_word(base, old, new), base, f"group {old}→{new}")
        add(f"-({base})", base, "sign inversion")
        for wrapper in ("rank", "zscore", "scale"):
            add(f"{wrapper}({base})", base, f"normalize with {wrapper}")
        for op in ("ts_mean", "ts_median"):
            for window in (5, 20, 60, 120, 252):
                add(f"{op}({base}, {window})", base, f"smooth with {op} over {window}")
        for op in ("ts_delta", "ts_av_diff"):
            for window in (5, 20, 60, 120, 252):
                add(f"{op}({base}, {window})", base, f"difference with {op} over {window}")
        try:
            root = V.parse(base)
            if isinstance(root, V.Call):
                positional = [x for x in root.args if not isinstance(x, V.KwArg)]
                if positional: add(_serialize(positional[0]), base, f"simplify by removing {root.name}")
        except Exception: pass
        if len(out) >= limit: break
    return out


def _build_unique_population(parents: list[str], fields: list[dict], size: int, offset: int,
                             evaluated: set[str], max_ops: int, categories: dict,
                             direction: dict, rng: random.Random) -> list[dict]:
    """Fill a generation with validated, unseen and structurally distinct expressions."""
    allowed = set(direction.get("allowed_mutations", MUTATION_METHODS))
    if "field" in allowed:
        coverage_size = min(size, max(len(parents), min(len(fields), max(2, math.ceil(size / 3)))))
        raw = _coverage_population(parents, fields, coverage_size, offset)
    else:
        raw = [{"expression": x, "parent": "", "mutation": "seed"} for x in parents]
    systematic_fields = fields
    if "field" not in allowed:
        used_ids = {fid for expr in parents for fid in gen._fields_in(expr, {f.get("id") for f in fields})}
        systematic_fields = [f for f in fields if f.get("id") in used_ids]
    systematic = _systematic_variants(parents, systematic_fields, max(size * 30, 300))
    def method(row):
        text = row["mutation"]
        if text.startswith("field "): return "field"
        if text.startswith("horizon "): return "horizon"
        if text.startswith("operator "): return "operator"
        if text.startswith("group "): return "group"
        if text.startswith("sign "): return "sign"
        if text.startswith("normalize "): return "normalize"
        if text.startswith("smooth "): return "smooth"
        if text.startswith("difference "): return "difference"
        if text.startswith("simplify "): return "simplify"
        return "seed"
    systematic = [x for x in systematic if method(x) == "seed" or method(x) in allowed]
    if "crossover" in allowed and len(parents) > 1:
        for i, left in enumerate(parents):
            for right in parents[i + 1:]:
                for op in ("add", "subtract", "multiply"):
                    systematic.append({"expression": f"{op}({left}, {right})", "parent": left,
                        "mutation": f"crossover with {op}"})
    # Interleave method families. A large selected field pool must not crowd every
    # structural method out of the candidate target.
    buckets: dict[str, list[dict]] = {}
    for row in systematic: buckets.setdefault(method(row) if not row["mutation"].startswith("crossover") else "crossover", []).append(row)
    ordered: list[dict] = []
    while any(buckets.values()):
        for name in direction.get("allowed_mutations", list(MUTATION_METHODS)):
            if buckets.get(name): ordered.append(buckets[name].pop(0))
        if buckets.get("seed"): ordered.append(buckets["seed"].pop(0))
    raw.extend(ordered)
    valid = _valid_candidates(raw, fields, max_ops, categories)
    chosen, seen = [], {expression_hash(x) for x in evaluated}
    for row in valid:
        key = expression_hash(row["expression"])
        if key not in seen:
            row["expression"] = canonical(row["expression"]); chosen.append(row); seen.add(key)
        if len(chosen) >= size: return chosen
    attempts = 0
    frontier = [x["expression"] for x in valid] or list(parents)
    while len(chosen) < size and attempts < size * 100 and frontier:
        attempts += 1
        parent = rng.choice(frontier); mate = rng.choice(frontier)
        child, mutation = _mutate(parent, fields, rng, mate, direction)
        try: key = expression_hash(child)
        except Exception: continue
        if key in seen: continue
        row = {"expression": child, "parent": parent, "mutation": mutation}
        checked = _valid_candidates([row], fields, max_ops, categories)
        if checked:
            checked[0]["expression"] = canonical(child)
            chosen.append(checked[0]); frontier.append(child); seen.add(key)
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


def _aggregate(rows: list[dict], expr: str, parent: str, mutation: str) -> dict:
    rr = [r for r in rows if r.get("expr") == expr]
    def vals(k, absolute=False): return [(abs(float(r[k])) if absolute else float(r[k])) for r in rr if r.get(k) is not None]
    mean = lambda xs: sum(xs) / len(xs) if xs else 0.0
    sharpe, fitness = vals("sharpe", True), vals("fitness", True)
    turnover, returns, margin, drawdown = vals("turnover", True), vals("returns"), vals("margin"), vals("drawdown", True)
    corr = vals("prod_corr", True) + vals("self_corr", True)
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
    keys = ("fitness", "sharpe", "stability", "novelty", "turnover", "drawdown", "correlation", "complexity")
    bounds = {k: (min(float(x.get(k, 0)) for x in ranked), max(float(x.get(k, 0)) for x in ranked)) for k in keys}
    def norm(x, k):
        lo, hi = bounds[k]
        return 0.5 if hi == lo else (float(x.get(k, 0)) - lo) / (hi - lo)
    for x in ranked:
        x["selection_score"] = (2 * norm(x, "fitness") + norm(x, "sharpe") + norm(x, "stability") + norm(x, "novelty")
                                - norm(x, "turnover") - norm(x, "drawdown") - norm(x, "correlation") - norm(x, "complexity"))
    return sorted(ranked, key=lambda x: (x["pareto_rank"], -x["selection_score"]))


def _save_generation(run_id: int, generation: int, pop: list[dict], survivors: set[str]):
    with SessionLocal() as db:
        db.execute(delete(M.EvolutionIndividual).where(
            M.EvolutionIndividual.run_id == run_id,
            M.EvolutionIndividual.generation == generation))
        for x in pop:
            db.add(M.EvolutionIndividual(run_id=run_id, generation=generation, expression=x["expression"],
                    parent_expression=x.get("parent", ""), mutation=x.get("mutation", ""),
                    metrics_json=json.dumps(x), pareto_rank=x.get("pareto_rank", 999),
                    survived=x["expression"] in survivors))
        db.commit()


def run_evolution(*, run_id: int, protocol: dict, progress, should_cancel) -> dict:
    """Run a deterministic search with pilot evaluation and preset-based promotion."""
    random_seed = int(protocol.get("random_seed", run_id))
    rng = random.Random(random_seed)
    saved: dict = {}
    with SessionLocal() as db:
        row = db.get(M.EvolutionRun, run_id)
        if row:
            try: saved = json.loads(row.result_json or "{}").get("checkpoint", {})
            except (TypeError, ValueError): saved = {}
            row.status = "running"; row.updated_at = time.time(); db.commit()

    fields = list(protocol["fields"]); max_ops = protocol["max_operators"]
    policy = protocol.get("catalog_policy", "selected")
    if policy != "selected":
        from app.catalog.service import compatible_fields
        expanded = {f.get("id"): f for f in fields}
        for base in list(fields):
            for field in compatible_fields(base.get("id"), protocol["instrument"], protocol["region"],
                    protocol["delay"], protocol["universes"][0], policy,
                    protocol.get("max_catalog_fields", 40)):
                expanded.setdefault(field["id"], field)
        fields = list(expanded.values())[:len(protocol["fields"]) + protocol.get("max_catalog_fields", 40)]

    categories = dict(protocol.get("categories") or {})
    categories.update({f["id"]: f.get("category", "") for f in fields if f.get("category")})
    protocol["categories"] = categories; protocol["effective_field_count"] = len(fields)
    seeds = list(dict.fromkeys(e.strip() for e in protocol["expressions"] if e.strip()))
    checked = gen.validate_expressions(seeds, fields, max_ops, multi_field=True)
    seeds = [canonical(x["expr"]) for x in checked["results"] if x["ok"]]
    if not seeds:
        raise RuntimeError("None of the seed expressions passed validation with the selected fields.")

    pop_size = protocol["population_size"]; elite_n = min(protocol["elite_size"], pop_size)
    candidate_target = int(protocol.get("candidate_count", 30)); budget = int(protocol["max_evaluations"])
    universes = list(protocol["universes"]); neutralizations = list(protocol["neutralizations"])
    pilot_universe, pilot_neutralization = universes[0], neutralizations[0]
    evaluated: set[str] = set(saved.get("evaluated", [])); parents = saved.get("parents") or seeds
    used_budget = int(saved.get("used_budget", 0)); history: list[dict] = saved.get("history", [])
    archive: dict[str, dict] = saved.get("archive", {}); evidence: dict[str, list[dict]] = saved.get("evidence", {})
    lineage: dict[str, dict] = saved.get("lineage", {}); final: list[dict] = saved.get("final", [])
    start_generation = int(saved.get("next_generation", 0))
    if saved.get("rng_state"):
        rng.setstate(_tuple_tree(saved["rng_state"]))

    def simulate(expressions: list[str], universe: str, neutralization: str) -> list[dict]:
        nonlocal used_budget
        if not expressions: return []
        result = sim.run_simulation(expressions=expressions, region=protocol["region"],
            delay=protocol["delay"], instrument=protocol["instrument"], universes=[universe],
            neutralizations=[neutralization], decay=protocol["decay"], truncation=protocol["truncation"],
            test_period="P0Y", pasteurization="ON", unit_handling="VERIFY", nan_handling="OFF",
            max_trade="OFF", visualization=False, concurrency=protocol["concurrency"], limit_of_multi=10,
            max_turnover=.70, min_sharpe=sim.gate_thresholds(protocol["delay"])["sharpe"],
            min_fitness=sim.gate_thresholds(protocol["delay"])["fitness"], max_corr=.70, tag="",
            winner_tag="", winner_color="GREEN", tag_winners_above=1.0,
            check_submission=protocol.get("correlation_checks", False), get_pnl=False, get_stats=False,
            progress=lambda **k: None, should_cancel=should_cancel)
        used_budget += int(result.get("configs", len(expressions)))
        return result.get("results", [])

    try:
        planned_population = list(protocol.get("planned_candidates") or [])
        planned_generations = min(50, max(protocol["generations"], math.ceil(candidate_target / pop_size)))
        for generation in range(start_generation, planned_generations):
            if should_cancel() or len(evaluated) >= candidate_target: break
            wanted = min(pop_size, candidate_target - len(evaluated))
            if planned_population:
                candidates = [dict(x) for x in planned_population
                    if int(x.get("generation", 1)) == generation + 1 and x["expression"] not in evaluated][:wanted]
            else:
                candidates = _build_unique_population(parents, fields, wanted, generation * pop_size,
                    evaluated, max_ops, categories, protocol.get("direction") or {}, rng)
            candidates = [c for c in candidates if c["expression"] not in evaluated][:wanted]
            if not candidates: break
            progress(total=budget, done=used_budget,
                message=f"Pilot generation {generation + 1}: testing {len(candidates)} unique candidates")
            rows = simulate([c["expression"] for c in candidates], pilot_universe, pilot_neutralization)
            for candidate in candidates:
                expr = candidate["expression"]
                evaluated.add(expr); evidence.setdefault(expr, []).extend([r for r in rows if r.get("expr") == expr])
                lineage[expr] = candidate
                archive[expr] = _aggregate(evidence[expr], expr, candidate["parent"], candidate["mutation"])
            combined = list(archive.values())
            for item in combined: item["novelty"] = _novelty(item["expression"], combined)
            final = _pareto(combined); parents = [x["expression"] for x in final[:elite_n]]
            scored = [archive[c["expression"]] for c in candidates]
            _save_generation(run_id, generation, scored, set(parents))
            history.append({"generation": generation + 1, "stage": "pilot", "evaluated": len(scored),
                            "survivors": final[:elite_n]})
            _checkpoint(run_id, {"phase": "pilot", "next_generation": generation + 1,
                "evaluated": sorted(evaluated), "parents": parents, "used_budget": used_budget,
                "history": history, "archive": archive, "evidence": evidence, "lineage": lineage,
                "final": final, "rng_state": rng.getstate()})
            progress(total=budget, done=used_budget,
                log=f"generation {generation + 1}: {len(scored)} new; {len(evaluated)}/{candidate_target} unique candidates")

        preset = PRESETS.get(protocol.get("preset", "balanced"), PRESETS["balanced"])
        remaining_configs = [(u, n) for u in universes for n in neutralizations
                             if (u, n) != (pilot_universe, pilot_neutralization)]
        promote_n = 0
        if remaining_configs and preset["robustness"] == "promote":
            promote_n = max(elite_n, math.ceil(len(evaluated) / 3))
        elif remaining_configs and preset["robustness"] == "full":
            promote_n = max(elite_n, math.ceil(len(evaluated) / 2))
        promoted = [x["expression"] for x in final[:min(len(final), promote_n)]]
        robustness_start = int(saved.get("robustness_index", 0)) if saved.get("phase") == "robustness" else 0
        robustness_done = robustness_start
        for index, (universe, neutralization) in enumerate(remaining_configs):
            if index < robustness_start: continue
            if should_cancel(): break
            progress(total=budget, done=used_budget,
                message=f"Robustness {index + 1}/{len(remaining_configs)}: {universe} · {neutralization}")
            rows = simulate(promoted, universe, neutralization)
            for expr in promoted:
                evidence.setdefault(expr, []).extend([r for r in rows if r.get("expr") == expr])
                meta = lineage[expr]
                archive[expr] = _aggregate(evidence[expr], expr, meta["parent"], meta["mutation"])
            _checkpoint(run_id, {"phase": "robustness", "next_generation": planned_generations,
                "robustness_index": index + 1, "evaluated": sorted(evaluated), "parents": parents,
                "used_budget": used_budget, "history": history, "archive": archive,
                "evidence": evidence, "lineage": lineage, "final": final, "rng_state": rng.getstate()})
            robustness_done = index + 1

        combined = list(archive.values())
        for item in combined: item["novelty"] = _novelty(item["expression"], combined)
        final = _pareto(combined) if combined else []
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
            else:
                robustness = {"skipped": "delay 0 and delay 1 do not share every selected datafield"}

        survivor_ids = {x["expression"] for x in final[:elite_n]}
        promoted_ids = set(promoted)
        for item in archive.values():
            item["stage"] = "robustness" if item["expression"] in promoted_ids else "pilot"
            item["status"] = "survivor" if item["expression"] in survivor_ids else "evaluated"
            item["expression_hash"] = expression_hash(item["expression"])
        evolved = sorted(archive.values(), key=lambda x: (x.get("pareto_rank", 999), -x.get("selection_score", 0)))
        out = {"run_id": run_id, "hypothesis": protocol.get("hypothesis", ""), "evaluations": used_budget,
               "evaluated_expressions": len(evaluated), "target_expressions": candidate_target,
               "budget": budget, "generations": history, "pareto_survivors": final[:elite_n],
               "evolved_expressions": evolved, "search_exhausted": len(evaluated) < candidate_target and not should_cancel(),
               "promotion": {"pilot": len(evaluated), "promoted": len(promoted),
                             "additional_configurations": len(remaining_configs)},
               "robustness": robustness, "cancelled": should_cancel(), "random_seed": random_seed,
               "checkpoint": {"phase": "robustness" if should_cancel() and len(evaluated) >= candidate_target else ("pilot" if should_cancel() else "complete"),
                   "next_generation": planned_generations if len(evaluated) >= candidate_target else len(history),
                   "robustness_index": robustness_done, "evaluated": sorted(evaluated), "parents": parents,
                   "used_budget": used_budget, "history": history, "archive": archive,
                   "evidence": evidence, "lineage": lineage, "final": final, "rng_state": rng.getstate()},
               "reproducibility": {"random_seed": random_seed,
                   "seed_hashes": [expression_hash(x) for x in seeds], "fields": fields,
                   "operator_reference": "runtime", "protocol": protocol}}
        with SessionLocal() as db:
            row = db.get(M.EvolutionRun, run_id)
            row.status = "cancelled" if should_cancel() else "done"; row.updated_at = time.time()
            row.result_json = json.dumps(out); db.commit()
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
