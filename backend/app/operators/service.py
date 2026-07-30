"""Operator Lab — a DB-backed reference of how each operator is used correctly.

Seeded from the account's own operator definitions (the `definition` column already carries the
canonical signature, e.g. `ts_regression(y, x, d, lag=0, rettype=0)`), enriched with curated
examples/notes for the operators whose USAGE is easy to get wrong (keyword args, bucket-as-group,
densify-on-group, vector wrapping). The user can edit any row in the Operator Atlas; edits are
protected from re-seeding. `reference_block()` injects the important examples into every LLM prompt
so generation follows correct keyword/semantic usage.
"""

from __future__ import annotations

import json
import re
import time

from sqlalchemy import select

from app.db.base import SessionLocal
from app.db import models as M
from app.brain import engine

# Curated (example, note) for operators whose correct usage the LLM most often gets wrong.
CURATED = {
    "keep": ("keep(x, f, period=5)", "period is a KEYWORD argument."),
    "ts_regression": ("ts_regression(y, ts_zscore(x, 60), 120, lag=0, rettype=0)",
                      "x must be a TRANSFORM of / different from y (never identical to y); lag & rettype are keywords."),
    "bucket": ('group_zscore(x, bucket(rank(y), range="0,1,0.1"))',
               "bucket() BUILDS a group — use it ONLY as the group argument of a group_* operator, never as a standalone alpha."),
    "densify": ('densify(bucket(rank(x), range="0,1,0.1"))',
                "densify() applies to a GROUP (e.g. a bucket / group identifier), never to a raw datafield."),
    "vec_avg": ("ts_rank(vec_avg(vector_field), 60)",
                "VECTOR fields MUST be wrapped in a vec_* op before any other operator uses them."),
    "group_zscore": ("group_zscore(x, industry)", "The group is an identifier (industry/subindustry/sector/market), never a number."),
    "group_neutralize": ("group_neutralize(x, industry)", "Group is an identifier, not a number."),
    "trade_when": ("trade_when(condition, alpha, -1)", "Gate an alpha on a boolean condition; -1 holds the previous value."),
    "ts_decay_linear": ("ts_decay_linear(x, 20, dense=false)", "dense is a keyword argument."),
}


def _parse_definition(defn: str) -> list:
    """Split a signature `op(a, b, kw=default)` into typed params."""
    m = re.match(r"\s*[A-Za-z_]\w*\s*\((.*)\)\s*$", (defn or "").strip(), re.S)
    inner = m.group(1) if m else ""
    args, depth, cur = [], 0, ""
    for ch in inner:
        if ch in "([{":
            depth += 1; cur += ch
        elif ch in ")]}":
            depth -= 1; cur += ch
        elif ch == "," and depth == 0:
            args.append(cur); cur = ""
        else:
            cur += ch
    if cur.strip():
        args.append(cur)
    params = []
    for a in args:
        a = a.strip()
        if not a:
            continue
        if "=" in a:
            nm, _, dv = a.partition("=")
            params.append({"name": nm.strip(), "kind": "keyword", "required": False, "default": dv.strip()})
        else:
            params.append({"name": a, "kind": "positional", "required": True, "default": ""})
    return params


def _cols(df):
    name_col = next((c for c in ["name", "id"] if c in df.columns), None)
    def_col = next((c for c in ["definition", "description", "desc"] if c in df.columns), None)
    scope_col = "scope" if "scope" in df.columns else None
    return name_col, def_col, scope_col


def seed() -> dict:
    """(Re)seed the reference from the live operator list. Protects user-edited rows.

    Only REGULAR-scope operators are stored: the same operator name (add, multiply, …) also
    appears under COMBO/SELECTION scope, and since `name` is the primary key, seeding every
    scope collides. The Operator Lab exists to steer regular alpha generation, so REGULAR is
    exactly the right set."""
    ops = engine.operators_df()   # requires a session; cached after first call
    name_col, def_col, scope_col = _cols(ops)
    if not name_col:
        return {"error": "operator list has no name column"}
    added = updated = 0
    seen: set = set()
    with SessionLocal() as db:
        for _, r in ops.iterrows():
            name = str(r[name_col]).strip()
            if not name or name == "nan" or name in seen:
                continue
            scope = str(r[scope_col]).strip() if scope_col else "REGULAR"
            if scope_col and scope.upper() != "REGULAR":
                continue                       # skip COMBO / SELECTION duplicates
            seen.add(name)
            defn = str(r[def_col]).strip() if def_col else ""
            scope = "REGULAR"
            params = _parse_definition(defn)
            example = CURATED.get(name, (None, None))[0] or (defn if "(" in defn else f"{name}(x)")
            notes = CURATED.get(name, (None, None))[1] or ""
            row = db.get(M.OperatorRef, name)
            if row and row.user_edited:
                continue
            if row:
                row.scope, row.signature = scope or row.scope, defn or row.signature
                row.params_json = json.dumps(params)
                # keep an existing curated example/notes; only fill when empty
                row.example = row.example or example
                row.notes = row.notes or notes
                row.updated_at = time.time()
                updated += 1
            else:
                db.add(M.OperatorRef(name=name, scope=scope or "REGULAR", signature=defn,
                                     params_json=json.dumps(params), example=example, notes=notes))
                added += 1
        db.commit()
    return {"seeded": True, "added": added, "updated": updated}


def _ensure_seeded():
    """Populate on first use if empty and a session is available (best-effort)."""
    with SessionLocal() as db:
        n = db.scalar(select(M.OperatorRef).limit(1))
    if n is None:
        try:
            seed()
        except Exception:
            pass


def list_ops(scope: str = "") -> list:
    _ensure_seeded()
    with SessionLocal() as db:
        q = select(M.OperatorRef).order_by(M.OperatorRef.name)
        if scope:
            q = q.where(M.OperatorRef.scope == scope)
        rows = db.scalars(q).all()
        return [{"name": r.name, "scope": r.scope, "signature": r.signature,
                 "params": json.loads(r.params_json or "[]"), "example": r.example,
                 "notes": r.notes, "user_edited": r.user_edited} for r in rows]


def param_spec_map() -> dict:
    """{operator: {"positional": count, "keywords": set(names)}} — drives the validator's
    keyword-argument enforcement."""
    try:
        _ensure_seeded()
        with SessionLocal() as db:
            rows = db.scalars(select(M.OperatorRef)).all()
    except Exception:
        return {}
    out = {}
    for r in rows:
        params = json.loads(r.params_json or "[]")
        pos = sum(1 for p in params if p.get("kind") == "positional")
        kws = {p.get("name") for p in params if p.get("kind") == "keyword"}
        # Only enforce when the signature actually declared keyword params (else too strict).
        if kws:
            out[r.name] = {"positional": pos, "keywords": kws}
    return out


def update_op(name: str, example: str | None = None, notes: str | None = None) -> dict:
    with SessionLocal() as db:
        row = db.get(M.OperatorRef, name)
        if not row:
            return {"error": "no such operator"}
        if example is not None:
            row.example = example
        if notes is not None:
            row.notes = notes
        row.user_edited = True
        row.updated_at = time.time()
        db.commit()
        return {"ok": True, "name": name}


def reference_block(scope: str = "REGULAR", limit: int = 80) -> str:
    """Prompt block of the IMPORTANT operator examples (curated/noted + any user edits). Empty
    if nothing is seeded yet — the caller already lists full signatures separately."""
    try:
        _ensure_seeded()
        with SessionLocal() as db:
            rows = db.scalars(select(M.OperatorRef).where(M.OperatorRef.scope == scope)).all()
    except Exception:
        return ""
    important = [r for r in rows if r.user_edited or (r.notes and r.notes.strip())]
    if not important:
        return ""
    lines = []
    for r in important[:limit]:
        line = f"  {r.example}"
        if r.notes:
            line += f"   # {r.notes}"
        lines.append(line)
    return "=== OPERATOR USAGE EXAMPLES (copy these correct forms exactly) ===\n" + "\n".join(lines) + "\n"
