"""
app.py — ACE Studio backend (FastAPI).

Wraps the engine (ace_lib, wqb_data, wqb_llm, strategy_logic) plus the new
modules (session_manager, validator, llm_providers, alpha_store) behind a local
web UI that reproduces the full notebook pipeline:

    session -> datasets -> field selection (VECTOR/MATRIX aware) ->
    generate (LLM) or template expansion -> validate/repair -> simulate ->
    results + feedback insights.

Layout:
    <root>/            session.pkl (shared) + ace.log
    <root>/studio/     this app + its own engine copy (ace_lib, wqb_data, wqb_llm, ...) + ui/
    <root>/notebooks/  the manual notebook workflow (config-driven)

Configuration: the studio holds no config file — API keys live in
~/secrets/ace_keys.json (Settings tab) and everything account-specific
(datasets, fields, operators, regions/universes/neutralizations) is fetched
live per session.

Run (from the project root):
    uvicorn app:app --app-dir studio --port 8765     # then open http://127.0.0.1:8765

Invariants honoured:
  - Session is loaded via session_manager and NEVER re-logged-in from a request.
  - Every expression is validated (and repaired) before simulation; VECTOR
    fields are reduced with vec_* operators; already-simulated combos are deduped.
"""

from __future__ import annotations

import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)
# This folder holds its own copy of the engine (ace_lib, wqb_data, wqb_llm,
# helpful_functions) — make it importable regardless of the working
# directory uvicorn is launched from.
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
# session.pkl + ace.log are the shared runtime state, kept in the project root.
os.environ.setdefault("ACE_SESSION_FILE", os.path.join(_ROOT, "session.pkl"))

import json
import math
import re
import time
import traceback
from collections import defaultdict

import pandas as pd
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

import ace_lib as ace
import session_manager as sm
import validator as V
import alpha_store as store_mod
import keys as keymgr
from jobs import JobManager

# In a headless server we must never let ace's internal check_session_and_relogin
# fall into ace.start_session() -> input() (biometrics), which would hang a worker
# thread forever (this is why simulations appeared to "never stop"). Replace it
# with a clean error; the user re-logs in from the Settings tab and retries.
def _no_interactive_login(*_a, **_k):
    raise RuntimeError("BRAIN session expired mid-run. Re-login in the Settings tab, then retry.")


ace.start_session = _no_interactive_login

HERE = _HERE
ROOT = _ROOT
UI_FILE = os.path.join(HERE, "ui", "index.html")
TEMPLATES_FILE = os.path.join(HERE, "templates.json")

app = FastAPI(title="ACE Studio")
jobs = JobManager()
store = store_mod.AlphaStore(os.path.join(HERE, "ace_studio.db"))

_cache: dict = {"ops_df": None, "registries": {}, "fields": {}}


@app.exception_handler(Exception)
async def _json_errors(request: Request, exc: Exception):
    """Always return JSON (never an HTML 'Internal Server Error' page) so the UI
    can surface a clean message instead of failing to parse the response."""
    traceback.print_exc()
    try:
        import platform_log as plog
        plog.error("web", f"{request.method} {request.url.path} → {type(exc).__name__}: {exc}")
    except Exception:
        pass
    return JSONResponse(status_code=500, content={"error": f"{type(exc).__name__}: {exc}"})


# ─────────────────────────────────────────────────────────────────────────────
# helpers
# ─────────────────────────────────────────────────────────────────────────────

# Apply saved API keys (from ~/secrets/ace_keys.json) to the environment.
keymgr.load_into_env()


def _json_safe(x):
    """Recursively convert NaN/inf and numpy scalars to JSON-safe values, so
    DataFrame-derived payloads never break Starlette's JSON serializer."""
    if isinstance(x, float):
        return None if (math.isnan(x) or math.isinf(x)) else x
    if isinstance(x, dict):
        return {k: _json_safe(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_json_safe(v) for v in x]
    if isinstance(x, (str, bytes, bool, int)) or x is None:
        return x
    if hasattr(x, "item"):        # numpy scalar (np.int64, np.float64, ...)
        try:
            return _json_safe(x.item())
        except Exception:
            return str(x)
    return x


def _session_or_none():
    try:
        return sm.get_session(login=False)
    except sm.SessionExpired:
        return None


def _require_session():
    s = _session_or_none()
    if s is None:
        raise HTTPException(409, "No valid session. Create one via a notebook/console "
                                 "(session.pkl), then reload.")
    return s


def _brain_call(what, fn, *args, tries=3, **kwargs):
    """Call a BRAIN data function with a few retries. BRAIN intermittently returns a
    rate-limit / transient error or a non-list body, which makes the vendored helpers
    throw while building a DataFrame (e.g. 'If using all scalar values…'). A short
    retry rides over the blip; a persistent failure surfaces as a clean 503 (never a
    raw pandas traceback)."""
    import platform_log as plog
    last = None
    for attempt in range(tries):
        try:
            return fn(*args, **kwargs)
        except HTTPException:
            raise
        except Exception as e:  # noqa: BLE001
            last = e
            plog.warn("ace", f"{what}: attempt {attempt + 1}/{tries} failed ({e}).")
            if attempt < tries - 1:
                time.sleep(1.2 * (attempt + 1))
    plog.error("ace", f"{what}: failed after {tries} tries — {last}")
    raise HTTPException(503, f"Could not load {what} from BRAIN — it returned a transient error. "
                             f"Please try again in a moment (Restart Session in Settings if it persists).")


def _operators_df():
    if _cache["ops_df"] is None:
        s = _require_session()          # raises 409 (clean) when there is no valid session
        _cache["ops_df"] = _brain_call("operators", ace.get_operators, s)
    return _cache["ops_df"]


def _registry(alpha_type: str) -> V.OperatorRegistry:
    if alpha_type not in _cache["registries"]:
        ops = _operators_df()
        df = ops[ops["scope"] == alpha_type] if (
            "scope" in ops.columns and (ops["scope"] == alpha_type).any()) else ops
        _cache["registries"][alpha_type] = V.OperatorRegistry.from_dataframe(df)
    return _cache["registries"][alpha_type]


def _fields_key(ids, region, universe, delay, itype):
    return f"{itype}|{region}|{universe}|{delay}|{','.join(sorted(ids))}"


def _fetch_fields(ids, region="USA", universe="TOP3000", delay=1, instrument_type="EQUITY",
                  data_type="ALL", search=""):
    if not ids:
        return pd.DataFrame()
    key = _fields_key(ids, region, universe, delay, instrument_type) + f"|{data_type}|{search}"
    if key in _cache["fields"]:
        return _cache["fields"][key]
    import wqb_data
    s = _require_session()              # raises 409 (clean) when there is no valid session
    df = _brain_call("datafields", wqb_data.fetch_datafields, ids, s=s,
                     instrument_type=instrument_type, region=region, delay=delay,
                     universe=universe, data_type=data_type, search=search)
    raw_n = 0 if (df is None or getattr(df, "empty", True)) else len(df)
    df = _dedup_fields(df)          # unique, valid field ids (see helper)
    try:
        df.attrs["raw_count"] = raw_n
    except Exception:
        pass
    _cache["fields"][key] = df
    return df


def _dedup_fields(df):
    """Keep one row per valid field id. BRAIN can return a field id more than once
    (pagination overlap / listed per subcategory) and occasionally with a blank id;
    those are dropped so the visible count equals what can actually be selected."""
    if df is None or getattr(df, "empty", True) or "id" not in df.columns:
        return df
    ids = df["id"].astype(str).str.strip()
    df = df[ids.ne("") & ids.ne("nan") & df["id"].notna()]
    return df.drop_duplicates(subset="id", keep="first").reset_index(drop=True)


def _select_fields(ctx, dataset_ids, field_ids):
    # Always fetch ALL types here so the validator knows each field's VECTOR/MATRIX
    # type, regardless of any data_type filter the user applied when browsing.
    df = _fetch_fields(dataset_ids or [], ctx.region, ctx.universe, ctx.delay,
                       ctx.instrument_type, data_type="ALL", search="")
    if df is None or df.empty:
        return df
    if field_ids:
        df = df[df["id"].astype(str).isin(set(field_ids))]
    return df


def _clamp_max_ops(n) -> int:
    try:
        return max(1, min(20, int(n)))
    except (TypeError, ValueError):
        return 3


def _validator(alpha_type, datafields_df=None, max_operators=3, require_single_field=True,
               ignore_vec_in_count=False, check_unknown_fields=True, enforce_op_cap=True) -> V.Validator:
    known = ftypes = None
    if datafields_df is not None and not getattr(datafields_df, "empty", True) and "id" in datafields_df.columns:
        ids = datafields_df["id"].dropna().astype(str)
        if "type" in datafields_df.columns:
            ftypes = dict(zip(ids, datafields_df["type"].astype(str)))
        # Field TYPES are always used (so vec_* → VECTOR-only is enforced), but the
        # set of KNOWN ids is only enforced when check_unknown_fields is True. Multi-
        # field templates pass check_unknown_fields=False: any field id is allowed,
        # yet a VECTOR-typed one still can't be misused by a vec_* operator.
        if check_unknown_fields:
            known = set(ids)
    # The operator-count cap steers GENERATION/PREVIEW toward simpler alphas; it is
    # NOT a correctness rule. enforce_op_cap=False (used at Simulate) keeps every
    # correctness check but stops re-rejecting already-chosen expressions on count.
    cap = _clamp_max_ops(max_operators) if (require_single_field and enforce_op_cap) else None
    return V.Validator(_registry(alpha_type), known_fields=known, field_types=ftypes,
                       check_unknown_kwargs=True, require_single_field=require_single_field,
                       max_operators=cap,
                       op_count_ignore_prefixes=(("vec_",) if ignore_vec_in_count else ()))


def _operators_in(expr: str) -> list:
    try:
        ast = V.parse(expr)
    except Exception:
        return []
    out, stack = [], [ast]
    while stack:
        n = stack.pop()
        if isinstance(n, V.Call):
            out.append(n.name)
            stack.extend(n.args)
        elif isinstance(n, V.KwArg):
            stack.append(n.value)
        elif isinstance(n, V.Unary):
            stack.append(n.operand)
        elif isinstance(n, V.BinOp):
            stack.extend([n.left, n.right])
    return out


def _insights(region=None):
    """Per-operator average fitness from stored results (Phase 4 feedback).
    When `region` is given and there is data for it, restrict to that region."""
    rows = store.iter_results()
    if region and any((r.get("region") == region) for r in rows):
        rows = [r for r in rows if r.get("region") == region]
    agg = defaultdict(lambda: {"n": 0, "sum": 0.0})
    for row in rows:
        fit = row.get("fitness")
        if fit is None or not row.get("regular") or (isinstance(fit, float) and math.isnan(fit)):
            continue
        for op in set(_operators_in(row["regular"])):
            agg[op]["n"] += 1
            agg[op]["sum"] += abs(float(fit))
    ops = [{"operator": k, "count": v["n"], "avg_fitness": round(v["sum"] / v["n"], 4)}
           for k, v in agg.items() if v["n"] >= 3]
    ops.sort(key=lambda x: -x["avg_fitness"])
    return ops


# ─────────────────────────────────────────────────────────────────────────────
# UI + session + operators
# ─────────────────────────────────────────────────────────────────────────────

# The single-page app must never be cached: after an update the browser was serving a
# stale index.html and only a hard-refresh fixed it. no-store forces a fresh copy every
# load, so what the server has on disk is always what the user sees.
_NO_CACHE = {"Cache-Control": "no-store, must-revalidate", "Pragma": "no-cache", "Expires": "0"}


@app.get("/")
def index():
    return FileResponse(UI_FILE, headers=_NO_CACHE)


# Deep links: /overview, /generate, … serve the same single-page app so a refresh (or a
# bookmark) lands back on the right screen. Only known tab names are accepted.
_PAGES = {"overview", "data", "generate", "templates", "simulate",
          "results", "operators", "logs", "settings", "support", "super"}


@app.get("/{page}")
def page(page: str):
    if page not in _PAGES:
        raise HTTPException(404, "Not found")
    return FileResponse(UI_FILE, headers=_NO_CACHE)


@app.get("/api/session")
def session_status():
    u = sm.ui_session()
    return {"ok": u["ok"], "status": sm.status_line(), "state": u["state"],
            "remaining": u["remaining"], "remaining_human": sm.format_time(u["remaining"])}


_OPTIONS_FILE = os.path.join(HERE, "wqb_options.json")


@app.get("/api/settings/options")
def settings_options(refresh: bool = False):
    """Valid instruments / regions / delays / universes / neutralizations, straight
    from the platform (ace.get_instrument_type_region_delay), cached to disk so the
    UI can offer dropdowns instead of free text."""
    if not refresh and os.path.exists(_OPTIONS_FILE):
        try:
            with open(_OPTIONS_FILE) as f:
                return json.load(f)
        except Exception:
            pass
    s = _require_session()
    df = _brain_call("options", ace.get_instrument_type_region_delay, s)
    records = []
    for _, r in df.iterrows():
        records.append({
            "instrument": str(r["InstrumentType"]),
            "region": str(r["Region"]),
            "delay": int(r["Delay"]),
            "universes": [str(u) for u in (r["Universe"] or [])],
            "neutralizations": [str(n) for n in (r["Neutralization"] or [])],
        })
    data = {"records": records}
    try:
        with open(_OPTIONS_FILE, "w") as f:
            json.dump(data, f, indent=2)
    except Exception:
        pass
    return _json_safe(data)


@app.get("/api/operators")
def operators(alpha_type: str = "REGULAR"):
    reg = _registry(alpha_type)
    out = [{"name": n, "min": s.min_args, "max": s.max_args, "params": s.param_names}
           for n, s in sorted(reg._sigs.items())]
    return {"count": len(out), "operators": out}


@app.get("/api/vec_ops")
def vec_ops(alpha_type: str = "REGULAR"):
    """The vec_* reduction operators available to THIS user (read from their own
    operator list — e.g. vec_avg, vec_sum, vec_count). Falls back to a common set if
    operators can't be fetched (no valid session), so the Templates tab still works."""
    fallback = ["vec_avg", "vec_sum", "vec_max", "vec_min", "vec_norm",
                "vec_stddev", "vec_range", "vec_count"]
    try:
        reg = _registry(alpha_type)
        names = sorted({n for n in reg._sigs if str(n).lower().startswith("vec_")})
        if names:
            return {"vec_ops": names, "source": "account"}
    except Exception as e:  # noqa: BLE001 — includes the clean 409/503 when no session
        import platform_log as plog
        plog.warn("ace", f"Could not list vec operators ({getattr(e, 'detail', e)}); using defaults.")
    return {"vec_ops": fallback, "source": "default"}


# ─────────────────────────────────────────────────────────────────────────────
# datasets + datafields (mirrors the notebook selection flow)
# ─────────────────────────────────────────────────────────────────────────────

@app.get("/api/datasets")
def datasets(region="USA", universe="TOP3000", delay: int = 1, instrument_type="EQUITY",
             theme: bool = False, coverage_min: float = 0.0, value_min: float = 0.0,
             category: str = ""):
    s = _require_session()
    df = _brain_call("datasets", ace.get_datasets, s, instrument_type=instrument_type,
                     region=region, delay=delay, universe=universe, theme=theme)
    if df.empty:
        return {"count": 0, "datasets": []}
    if "coverage" in df.columns and coverage_min > 0:
        df = df[pd.to_numeric(df["coverage"], errors="coerce").fillna(0) >= coverage_min]
    if "valueScore" in df.columns and value_min > 0:
        df = df[pd.to_numeric(df["valueScore"], errors="coerce").fillna(0) >= value_min]
    if category:
        # Several categories may be given (comma or space separated, e.g. "pv, model").
        # Each is matched on its own and the results unioned — never joined into one
        # string like "pv+model", which matches nothing.
        cats = {c.strip().lower() for c in re.split(r"[,\s]+", category) if c.strip()}
        cat_cols = [c for c in ("category_id", "category_name", "category",
                                "subcategory_id", "subcategory_name") if c in df.columns]
        if cats and cat_cols:
            mask = None
            for col in cat_cols:
                m = df[col].astype(str).str.lower().isin(cats)
                mask = m if mask is None else (mask | m)
            df = df[mask]
    if "valueScore" in df.columns:
        df = df.sort_values("valueScore", ascending=False)
    cols = [c for c in ["id", "name", "description", "coverage", "valueScore", "alphaCount",
                        "delay", "category_id", "category_name"] if c in df.columns]
    return _json_safe({"count": len(df), "datasets": df[cols].to_dict(orient="records")})


class Ctx(BaseModel):
    region: str = "USA"
    universe: str = "TOP3000"
    delay: int = 1
    instrument_type: str = "EQUITY"
    max_operators: int = 3        # cap on operators per alpha (validation + prompts)


class FieldsReq(Ctx):
    dataset_ids: list[str]
    limit: int = 1000
    data_type: str = "ALL"
    search: str = ""


@app.post("/api/datafields")
def datafields(req: FieldsReq):
    df = _fetch_fields(req.dataset_ids, req.region, req.universe, req.delay,
                       req.instrument_type, data_type=req.data_type, search=req.search)
    if df is None or df.empty:
        return {"count": 0, "fetched": 0, "duplicates": 0, "vector": 0, "matrix": 0, "fields": []}
    cols = [c for c in ["id", "description", "type", "alphaCount", "dateCoverage",
                        "competition_tier", "coverage_tier", "is_virgin", "dataset_id"]
            if c in df.columns]
    n_vec = int((df["type"].astype(str).str.upper() == "VECTOR").sum()) if "type" in df.columns else 0
    n_mat = int((df["type"].astype(str).str.upper() == "MATRIX").sum()) if "type" in df.columns else 0
    fetched = int(df.attrs.get("raw_count", len(df)))
    return _json_safe({"count": len(df), "fetched": fetched, "duplicates": max(0, fetched - len(df)),
                       "vector": n_vec, "matrix": n_mat,
                       "fields": df[cols].head(req.limit).to_dict(orient="records")})


# ─────────────────────────────────────────────────────────────────────────────
# templates — VECTOR/MATRIX aware expansion (mirrors strategy_logic)
# ─────────────────────────────────────────────────────────────────────────────

_SLOT_RE = re.compile(r"\{(field\d*)(?::([A-Za-z]+))?\}")


def _expand(template, field_ids, fields_df, vec_ops, params, cap=1000,
            combo_mode="all", limit=None, field2_ids=None):
    """Expand a template's field placeholder(s) over the selected fields.

    - One placeholder `{field}`  -> one field per expansion; VECTOR fields fan out
      across every vec_* reduction (original behaviour).
    - Several placeholders `{field}`, `{field2}`, … (multi-field) -> the Cartesian
      product of the selected fields, one field per slot, bounded by `cap`.
    - A placeholder may be TYPED: `{field:vector}` / `{field2:matrix}` restricts that
      slot to fields of that type (falls back to all if none match).
    """
    types = {}
    if fields_df is not None and not fields_df.empty and "type" in fields_df.columns:
        types = dict(zip(fields_df["id"].astype(str), fields_df["type"].astype(str).str.upper()))

    def variants(fid):   # value(s) a field can take in a slot
        if types.get(fid, "MATRIX") == "VECTOR":
            return [f"{op}({fid})" for op in (vec_ops or ["vec_avg"])]
        return [fid]

    # collect distinct slot names and any type hint (last hint wins)
    slot_type = {}
    for name, typ in _SLOT_RE.findall(template):
        if typ:
            slot_type[name] = typ.upper()
        else:
            slot_type.setdefault(name, None)
    names = sorted(slot_type)

    def pool(name):
        # {field2} can draw from a DIFFERENT set of fields (e.g. a second dataset).
        src = field2_ids if (name == "field2" and field2_ids) else field_ids
        wt = slot_type[name]
        if wt == "VECTOR":
            p = [f for f in src if types.get(f, "MATRIX") == "VECTOR"]
        elif wt == "MATRIX":
            p = [f for f in src if types.get(f, "MATRIX") != "VECTOR"]
        else:
            p = list(src)
        return p or list(src) or list(field_ids)

    def fill(mapping):
        out = _SLOT_RE.sub(lambda m: mapping[m.group(1)], template)
        if params:
            try:
                out = out.format(**params)
            except Exception:
                pass
        return out

    if not names:
        return [fill({})]

    if len(names) == 1:
        name, exprs = names[0], []
        for fid in pool(name):
            for v in variants(fid):
                exprs.append(fill({name: v}))
        return exprs

    # ---- multi-field: choose HOW fields are combined + how many to produce ----
    import random
    from itertools import product
    pools = [pool(n) for n in names]
    eff = max(1, min(int(limit) if limit else cap, cap))  # user cap, bounded by hard cap

    def _distinct(combo):
        return len(set(combo)) != 1     # drop degenerate all-same combos, e.g. ts_corr(x, x)

    combos = []
    if combo_mode == "sequential":
        # adjacent pairing: slot k takes field (i+k), so consecutive fields are
        # combined — (f0,f1), (f1,f2), … — far fewer than the full product.
        m = min(len(p) for p in pools)
        for i in range(m):
            c = tuple(pools[k][(i + k) % len(pools[k])] for k in range(len(names)))
            if _distinct(c):
                combos.append(c)
            if len(combos) >= eff:
                break
    elif combo_mode == "anchor":
        # first field of slot 1 combined with every field of the other slot(s)
        anchor = pools[0][0]
        for tail in product(*pools[1:]) if len(pools) > 1 else [()]:
            c = (anchor,) + tail
            if _distinct(c):
                combos.append(c)
            if len(combos) >= eff:
                break
    elif combo_mode == "unique":
        # unordered combinations — (a,b) but not also (b,a); far fewer than the product
        from itertools import combinations
        for c in combinations(pools[0], len(names)):
            combos.append(c)     # combinations never repeat a field, so always distinct
            if len(combos) >= eff:
                break
    elif combo_mode == "sample":
        # random sample of the full product (reservoir over a bounded scan)
        scanned = 0
        for c in product(*pools):
            if not _distinct(c):
                continue
            scanned += 1
            if len(combos) < eff:
                combos.append(c)
            else:
                j = random.randint(0, scanned - 1)
                if j < eff:
                    combos[j] = c
            if scanned >= 20000:
                break
    else:  # "all" — every combination, in order, up to the cap
        for c in product(*pools):
            if not _distinct(c):
                continue
            combos.append(c)
            if len(combos) >= eff:
                break

    return [fill({names[i]: variants(c[i])[0] for i in range(len(names))}) for c in combos]


class ExpandReq(Ctx):
    template: str = ""
    templates: list[str] = []            # one or more templates, each using {field}
    field_ids: list[str]
    dataset_ids: list[str] | None = None
    vec_ops: list[str] = ["vec_avg", "vec_max", "vec_min", "vec_norm"]
    params: dict = {}
    alpha_type: str = "REGULAR"
    multi_field: bool = False            # allow >1 field per template + relaxed validation
    category: str = ""
    combo_mode: str = "all"              # all | unique | sample | sequential | anchor (multi-field)
    max_combos: int = 50                 # cap on alphas produced PER template (multi-field)
    manual_fields: list[str] = []        # extra field ids typed by the user, added to the pool
    field2_ids: list[str] = []           # {field2} draws from these instead (e.g. a 2nd dataset)


@app.post("/api/templates/expand")
def expand_template(req: ExpandReq):
    tmpls = [t for t in (req.templates or ([req.template] if req.template else [])) if t.strip()]
    if not tmpls:
        return JSONResponse(status_code=400, content={"error": "Add at least one template line first."})
    if not req.field_ids and not req.manual_fields:
        return JSONResponse(status_code=400, content={
            "error": "No datafields selected. Open the Data tab, fetch fields, and tick some "
                     "(or type field ids in the multi-field 'Extra Fields' box) before previewing."})
    # Guard: multiple field slots ({field2}, {field3}, …) are only allowed in
    # multi-field mode. Reject early with a clear, actionable message otherwise.
    if not req.multi_field:
        extra = sorted({n for t in tmpls for (n, _typ) in _SLOT_RE.findall(t) if n != "field"})
        if extra:
            return JSONResponse(status_code=400, content={
                "error": "This template uses more than one field slot (" + ", ".join("{" + e + "}" for e in extra)
                         + "). Turn on ‘Multiple Fields’ first, then preview.",
                "need_multi_field": True})
    field2 = [f for f in (req.field2_ids or []) if f] or None
    # Fetch types for BOTH slots' fields (incl. field2's), so VECTOR field2 fields
    # get wrapped with a vec_* operator during expansion instead of being rejected.
    fdf = _select_fields(req, req.dataset_ids, list((req.field_ids or []) + (field2 or [])))
    limit = max(1, min(int(req.max_combos or 50), 1000))
    # Pool the combinations draw from = selected fields + any manual field ids the
    # user typed (so multi-field alphas aren't limited to the selected datasets).
    pool_fields = list(dict.fromkeys((req.field_ids or [])
                                     + [f.strip() for f in (req.manual_fields or []) if f.strip()]))
    exprs, seen, expr_template = [], set(), {}
    try:
        for t in tmpls:
            for e in _expand(t, pool_fields, fdf, req.vec_ops, req.params,
                             combo_mode=req.combo_mode, limit=limit, field2_ids=field2):
                if e not in seen:      # dedup across all templates, preserve order
                    seen.add(e)
                    exprs.append(e)
                    expr_template[e] = t
    except Exception as e:  # noqa: BLE001
        return JSONResponse(status_code=400, content={"error": f"template slot error: {e}"})
    # Multi-field templates use relaxed validation: multiple datafields allowed, no
    # operator cap, and ANY field id accepted (so users can type their own field
    # directly in the template, not only pick from the selected datasets). Operators
    # are still validated. Single-field templates keep the strict checks.
    # Pass fdf for TYPES in both modes (so vec_* → VECTOR-only is always enforced);
    # multi-field just turns off the unknown-field and single-field checks.
    val = _validator(req.alpha_type, fdf, req.max_operators,
                     require_single_field=not req.multi_field, ignore_vec_in_count=True,
                     check_unknown_fields=not req.multi_field)
    results = [{"expr": e, "ok": (r := val.validate(e)).ok, "issues": [i.code for i in r.issues]}
               for e in exprs]
    # Remember which template produced each VALID expansion (best-templates win-rate).
    by_tmpl = defaultdict(list)
    for r in results:
        if r["ok"]:
            by_tmpl[expr_template.get(r["expr"], "")].append(r["expr"])
    for t, es in by_tmpl.items():
        if t:
            try:
                store.record_source("template", t, req.category, es)
            except Exception:
                pass
    return {"expressions": exprs, "report": val.report(exprs), "results": results,
            "templates": len(tmpls), "multi_field": req.multi_field}


def _load_templates():
    try:
        with open(TEMPLATES_FILE) as f:
            return json.load(f)
    except Exception:
        return []


class Template(BaseModel):
    name: str
    template: str


@app.get("/api/templates")
def list_templates():
    return {"templates": _load_templates()}


@app.post("/api/templates")
def add_template(t: Template):
    items = [x for x in _load_templates() if x.get("name") != t.name] + [t.dict()]
    with open(TEMPLATES_FILE, "w") as f:
        json.dump(items, f, indent=2)
    return {"ok": True, "templates": items}


class TplName(BaseModel):
    name: str


@app.post("/api/templates/delete")
def delete_template(req: TplName):
    """Remove one saved template by name. Note: built-in templates shipped in the
    app return on the next auto-update; user-added ones stay gone."""
    items = [x for x in _load_templates() if x.get("name") != req.name]
    with open(TEMPLATES_FILE, "w") as f:
        json.dump(items, f, indent=2)
    return {"ok": True, "templates": items}


@app.post("/api/templates/clear")
def clear_templates():
    """Delete every saved template (empties templates.json)."""
    with open(TEMPLATES_FILE, "w") as f:
        json.dump([], f, indent=2)
    return {"ok": True, "templates": []}


class SuggestReq(Ctx):
    dataset_ids: list[str] | None = None
    field_ids: list[str] | None = None
    category: str = ""
    dataset_names: list[str] = []
    n: int = 6
    multi_field: bool = False            # allow templates that combine multiple fields
    alpha_type: str = "REGULAR"


# Operator-usage rules shared by expression generation AND template suggestion, so an
# LLM writing templates is held to exactly the same signature discipline as one writing
# finished alphas. {slot} is "x" for alphas / "{field}" for templates.
_OPERATOR_RULES = (
    "- Use each operator STRICTLY according to its signature shown above (correct number of arguments).\n"
    "- Do NOT attach a keyword attribute to an operator that does not define it. Attributes like\n"
    "  hump, k, std, constant, dense, factor belong ONLY to the operators whose signature lists them.\n"
    "- Window / lookback / days are POSITIONAL bare integers: ts_rank({slot}, 20), never ts_rank({slot}, d=20).\n"
    "- Groups are POSITIONAL too: group_zscore({slot}, industry), NEVER group_zscore({slot}, group=industry).\n"
    "- A group argument MUST be one of: industry, subindustry, sector, market, exchange, currency — "
    "NEVER a number. group_zscore({slot}, 0) is INVALID and will be discarded.\n"
    "- Any attribute an operator DOES define is passed as keyword=value (e.g. dense=false, std=4);\n"
    "  include every REQUIRED attribute for that operator.\n"
    "- VECTOR fields MUST be reduced with a vec_* operator before any other operator.\n"
    "- vec_* operators may ONLY wrap a RAW VECTOR datafield. NEVER apply vec_* to a MATRIX field, a\n"
    "  number, or another expression — vec_avg(ts_rank({slot}, 5)) is INVALID and will be discarded.\n"
)


def _suggest_templates_prompt(req, fields_df):
    import wqb_llm
    ops = _operators_df()
    ops = ops[ops["scope"] == req.alpha_type] if (
        "scope" in ops.columns and (ops["scope"] == req.alpha_type).any()) else ops
    op_summary = wqb_llm._build_operator_summary(ops)
    fs = (wqb_llm._build_field_summary(fields_df, max_fields=min(30, len(fields_df)))
          if fields_df is not None and not fields_df.empty else "(no fields)")
    names = ", ".join(req.dataset_names) if req.dataset_names else ", ".join(req.dataset_ids or [])
    cat = f"Data category: {req.category}.\n" if req.category else ""
    n_ops = _clamp_max_ops(req.max_operators)
    ops_word = "operator" if n_ops == 1 else "operators"
    if getattr(req, "multi_field", False):
        slot_rule = ("Each template uses the placeholder {field} and MAY ALSO use a second one, {field2}, when "
                     "combining two datafields makes economic sense (e.g. correlation, ratio, spread, "
                     "conditioning) — subtract({field}, {field2}), ts_corr({field}, {field2}, 60). Use {field} "
                     "alone for single-field ideas. The system fills them from the selected fields.\n")
    else:
        slot_rule = "Each template MUST contain the literal placeholder {field} exactly once where a datafield goes.\n"
    # The user sets the operator budget explicitly — honour it exactly rather than "at most".
    ops_rule = (f"use EXACTLY {n_ops} {ops_word} per template (count the operators you write in the template; "
                "the {field} placeholder and the automatic VECTOR reduction the system inserts do NOT count)")
    return (
        "You are designing reusable WorldQuant FastExpr alpha TEMPLATES for the WorldQuant BRAIN platform.\n"
        f"Market context: region {req.region}, universe {req.universe}, delay {req.delay}, {req.instrument_type}.\n"
        f"{cat}Datasets: {names}.\n\n"
        f"Propose {req.n} alpha TEMPLATES suited to this data category and region.\n"
        + slot_rule +
        "DIVERSITY IS THE GOAL: every template must express a DIFFERENT economic ideology (momentum, "
        "mean-reversion, volatility, liquidity, seasonality, cross-sectional ranking, sector-relative value…) "
        "and use a DIFFERENT operator family. Span the families across the set — time-series (ts_*), "
        "cross-sectional (rank, zscore, scale, normalize, winsorize), group-relative (group_*), and "
        "arithmetic/conditional (if_else, signed_power…). NO two templates may repeat the same core operator "
        "or structure, and across the whole set use as MANY DIFFERENT operators as you can — do not lean on a "
        "couple of favourites.\n"
        "=== HARD BANS (a template using either is discarded, so never use them) ===\n"
        "- NEVER use the bucket() operator.\n"
        "- NEVER use any vec_* operator (vec_avg, vec_sum, vec_max, …). VECTOR datafields are reduced to a "
        "scalar AUTOMATICALLY by the system, so a template must contain NO vec_* call at all — just write "
        "{field} and the system wraps it when the field is a VECTOR.\n\n"
        "Rules: use ONLY the operators below (except the banned ones); window/lookback/days AND groups are "
        "POSITIONAL — e.g. group_zscore({field}, industry), ts_rank({field}, 20); a group is ALWAYS a group "
        "identifier (industry, subindustry, sector, market, exchange, currency), NEVER a number like 0; any "
        "other attribute is keyword=value ONLY if\n"
        f"the operator's signature defines it; {ops_rule}.\n"
        "OPERATOR RULES (same discipline as generated alphas — templates violating these are discarded):\n"
        + _OPERATOR_RULES.replace("{slot}", "{field}") + "\n"
        f"=== AVAILABLE OPERATORS ===\n{op_summary}\n\n=== DATAFIELDS (type-tagged, for context) ===\n{fs}\n\n"
        "Return ONLY a JSON array of template strings, each containing {field} (and optionally {field2}), and "
        "NONE containing bucket( or vec_."
    )


@app.post("/api/templates/suggest")
def suggest_templates(req: SuggestReq):
    def task(progress, should_cancel):
        import llm_providers as L
        if not req.field_ids:
            raise RuntimeError("No datafields selected. Open the Data tab, fetch fields, and tick "
                               "some so the model can suggest templates grounded in your data.")
        chain = L.default_chain(keymgr.get_preferred())
        if not chain:
            raise RuntimeError("No LLM providers set up. Add an API key in Settings "
                               "(Claude, Gemini, OpenAI, DeepSeek, Groq, or Hugging Face).")
        fdf = _select_fields(req, req.dataset_ids, req.field_ids) if req.dataset_ids else None
        progress(message="reading data context and suggesting templates…")
        meta = _suggest_templates_prompt(req, fdf)
        res = L.MultiLLM(chain).generate_list(meta, n=req.n)
        # Enforce the ban here too: a template that slips a bucket()/vec_* through the
        # prompt is dropped rather than shown, so the user never has to police it.
        banned = re.compile(r"\bbucket\s*\(|\bvec_[A-Za-z0-9_]*\s*\(", re.IGNORECASE)
        tmpls = [t for t in res.expressions if "{field}" in t and not banned.search(t)]
        return {"templates": tmpls[:max(1, req.n * 2)], "provider": res.provider, "model": res.model}

    return {"job_id": jobs.submit("suggest", task)}


# ─────────────────────────────────────────────────────────────────────────────
# validate + generate
# ─────────────────────────────────────────────────────────────────────────────

class ValidateReq(Ctx):
    expressions: list[str]
    alpha_type: str = "REGULAR"
    dataset_ids: list[str] | None = None
    field_ids: list[str] | None = None


@app.post("/api/validate")
def validate(req: ValidateReq):
    fdf = _select_fields(req, req.dataset_ids, req.field_ids) if req.dataset_ids else None
    val = _validator(req.alpha_type, fdf, req.max_operators)
    results = [{"expr": e, "ok": (r := val.validate(e)).ok,
                "issues": [{"code": i.code, "message": i.message} for i in r.issues]}
               for e in req.expressions]
    return {"report": val.report(req.expressions), "results": results}


def _rich_field_summary(df, max_fields=80):
    """Type-tagged field list enriched with description and crowding, so the model
    can judge each field's economic role (signal / normalizer / conditioner).

    Each line carries its dataset, and when several datasets are selected the fields
    are taken ROUND-ROBIN across them — otherwise a plain head() would spend the whole
    budget on the first dataset and the model would never see the others.
    """
    if df is None or getattr(df, "empty", True):
        return "(no specific datafields provided)"
    desc_col = next((c for c in ["description", "desc", "name"] if c in df.columns), None)
    rows = df
    if "dataset_id" in df.columns and df["dataset_id"].astype(str).nunique() > 1:
        groups = [g for _, g in df.groupby(df["dataset_id"].astype(str), sort=False)]
        picked, i = [], 0
        while len(picked) < max_fields and any(i < len(g) for g in groups):
            for g in groups:
                if i < len(g) and len(picked) < max_fields:
                    picked.append(g.iloc[i])
            i += 1
        rows = pd.DataFrame(picked) if picked else df.head(max_fields)
    else:
        rows = df.head(max_fields)
    lines = []
    for _, r in rows.iterrows():
        fid = r["id"]
        ftype = str(r.get("type", "MATRIX")).upper()
        desc = (str(r[desc_col])[:70] if desc_col and pd.notna(r.get(desc_col)) else "")
        extra = []
        if "alphaCount" in df.columns and pd.notna(r.get("alphaCount")):
            n = int(r["alphaCount"])
            extra.append("crowded" if n > 500 else ("uncrowded" if n < 50 else f"{n} alphas"))
        if "is_virgin" in df.columns and bool(r.get("is_virgin")):
            extra.append("virgin")
        ds = str(r.get("dataset_id") or "").strip() if "dataset_id" in rows.columns else ""
        tag = f"[{'VECTOR' if ftype == 'VECTOR' else 'MATRIX'}{('|' + ds) if ds else ''}]"
        suffix = (" — " + ", ".join(extra)) if extra else ""
        lines.append(f"  {tag} {fid}: {desc}{suffix}" if desc else f"  {tag} {fid}{suffix}")
    return "\n".join(lines)


def _generation_prompt(req, fields_df, ref_expr=""):
    import wqb_llm
    ops = _operators_df()
    ops = ops[ops["scope"] == req.alpha_type] if (
        "scope" in ops.columns and (ops["scope"] == req.alpha_type).any()) else ops
    op_summary = wqb_llm._build_operator_summary(ops)
    field_summary = _rich_field_summary(fields_df)

    head = ""
    if req.n_expressions:
        head += (f"Generate EXACTLY {req.n_expressions} distinct alpha expressions. This number is FIXED — "
                 "if the task description below mentions any other quantity, IGNORE it and produce exactly "
                 f"{req.n_expressions}.\n")
    if req.category:
        head += f"You are researching the '{req.category}' data category.\n"
    if req.dataset_names:
        head += f"Using dataset(s): {', '.join(req.dataset_names)}.\n"

    ref_block = ""
    if ref_expr:
        ref_block = ("\n=== REFERENCE ALPHA (derive NEW, diverse variations — DO NOT copy it) ===\n"
                     f"{ref_expr}\n"
                     "Preserve the underlying economic idea but explore genuinely different operators and\n"
                     "structures; do not simply change a window length.\n")

    insights_txt = ""
    if req.use_insights:
        ins = _insights(req.region)
        if ins:
            best = ", ".join(f"{o['operator']} ({o['avg_fitness']})" for o in ins[:8])
            worst = ", ".join(o["operator"] for o in ins[-6:] if o["avg_fitness"] <= 0)
            insights_txt = (f"\n=== FEEDBACK (historical |fitness| for {req.region}) ===\n"
                            f"PREFER these operators — they have produced the best alphas on this data: {best}.\n"
                            + (f"Use these sparingly (historically weak): {worst}.\n" if worst else "")
                            + "Bias your choices toward the preferred operators while still diversifying.\n")
    rules = (
        "=== RULES (follow EXACTLY — invalid expressions are discarded) ===\n"
        + (f"- Output EXACTLY {req.n_expressions} expressions.\n" if req.n_expressions else "")
        + "- FIELD ROLES: first read each field's description/type above and classify its economic role —\n"
        "  SIGNAL (the predictive quantity), NORMALIZER (deflates/scales it, e.g. cap, volume, assets), or\n"
        "  CONDITIONER (a regime/gate, e.g. volatility, liquidity). Compose each alpha so the roles fit:\n"
        "  a signal, optionally normalized by a transform of the SAME field, optionally gated by a condition.\n"
        "- EXACTLY ONE raw datafield per expression — this is MANDATORY. NEVER combine two different\n"
        "  datafields in one expression (multi-field expressions are rejected).\n"
        "- Operators that take two or more inputs must use the SAME datafield with DIFFERENT transformations\n"
        "  for the other inputs — e.g. subtract(ts_mean(x, 5), ts_mean(x, 60)), divide(x, ts_mean(x, 20)),\n"
        "  ts_corr(x, ts_delay(x, 5), 60) — never subtract(x, y) with two raw fields x and y.\n"
        "- Use each operator STRICTLY according to its signature shown above (correct number of arguments).\n"
        "- Do NOT attach a keyword attribute to an operator that does not define it. Attributes like\n"
        "  hump, k, std, constant, dense, factor belong ONLY to the specific operators whose signature\n"
        "  lists them — e.g. `hump=` is valid on hump(x, hump=...) but INVALID on ts_rank or ts_delta.\n"
        "- Window / lookback / days are POSITIONAL bare integers: ts_rank(x, 20), never ts_rank(x, d=20).\n"
        "- Groups are POSITIONAL too: group_zscore(x, industry), NEVER group_zscore(x, group=industry).\n"
        "- A group argument MUST be one of the valid group identifiers below — NEVER a number. "
        "group_zscore(x, 0), group_rank(x, 1) etc. are INVALID and will be discarded.\n"
        "- Any attribute an operator DOES define is passed as keyword=value (e.g. dense=false, std=4);\n"
        "  include every REQUIRED attribute for that operator.\n"
        "- VECTOR fields MUST be reduced with a vec_* operator before any other operator.\n"
        "- vec_* operators may ONLY wrap a RAW VECTOR datafield — e.g. vec_avg(a_vector_field). NEVER apply\n"
        "  vec_* to a MATRIX field, to a number, or to another expression/operator (vec_avg(ts_rank(x, 5)) is\n"
        "  INVALID and will be discarded). If you need a scalar from a vector, reduce the vector field FIRST,\n"
        "  then apply other operators to the result.\n"
        "- Valid groups: industry, subindustry, sector, market, exchange, currency. Use only operators listed above.\n"
        f"- Use AT MOST {_clamp_max_ops(req.max_operators)} operators per expression "
        "(expressions with more are discarded). Keep them simple.\n"
        "- DIVERSIFY — this is critical. Every expression must express a DIFFERENT economic idea AND use a\n"
        "  DIFFERENT operator family. Draw across ALL families: time-series (ts_*), cross-sectional\n"
        "  (rank, zscore, scale, normalize, winsorize), group-relative (group_*), vector (vec_*), and\n"
        "  arithmetic/conditional (if_else, signed_power, ...). NO two expressions may repeat the same core\n"
        "  operator or the same structure. Span ideologies: momentum, mean-reversion, volatility, liquidity,\n"
        "  seasonality, cross-sectional ranking, sector-relative value. Repetitive/near-duplicate alphas are rejected.\n"
        "- COVER THE WHOLE DATA. The DATAFIELDS list below is the COMPLETE set you may use, and you must\n"
        "  spread the batch across it. Any field or operator NAMED in the instructions above is only an\n"
        "  EXAMPLE to illustrate the idea — it is NOT a restriction, and you must NOT build most of the\n"
        "  alphas from those few. Prefer using as many DIFFERENT datafields as there are expressions.\n"
        "- If the datafields come from SEVERAL datasets (the dataset is shown per field), every dataset MUST\n"
        "  contribute at least one alpha — spread them roughly evenly rather than favouring one dataset.\n"
        "Return ONLY a JSON array of expression strings."
    )
    return (f"{head}{ref_block}\n{req.prompt}\n\n=== AVAILABLE OPERATORS ===\n{op_summary}\n\n"
            f"=== DATAFIELDS (type-tagged) ===\n{field_summary}\n\n{rules}{insights_txt}")


class GenerateReq(Ctx):
    prompt: str
    alpha_type: str = "REGULAR"
    dataset_ids: list[str] | None = None
    field_ids: list[str] | None = None
    repair_rounds: int = 2
    use_insights: bool = True
    n_expressions: int = 20
    category: str = ""
    dataset_names: list[str] = []
    reference_alpha_id: str = ""


@app.post("/api/generate")
def generate(req: GenerateReq):
    def task(progress, should_cancel):
        import llm_providers as L
        if not req.field_ids:
            raise RuntimeError("No datafields selected. Open the Data tab, fetch fields for your "
                               "dataset(s), and tick the ones you want — then generate.")
        chain = L.default_chain(keymgr.get_preferred())
        if not chain:
            raise RuntimeError("No LLM providers set up. Add an API key in Settings "
                               "(Claude, Gemini, OpenAI, DeepSeek, Groq, or Hugging Face).")
        progress(message=f"providers: {', '.join(p.name for p in chain)}")
        fdf = _select_fields(req, req.dataset_ids, req.field_ids) if req.dataset_ids else None
        val = _validator(req.alpha_type, fdf, req.max_operators)
        ref_expr = ""
        if req.reference_alpha_id:
            import wqb_llm
            progress(message=f"fetching reference alpha {req.reference_alpha_id}…")
            ref_expr = wqb_llm.fetch_alpha_expression(_require_session(), req.reference_alpha_id) or ""
        full_prompt = _generation_prompt(req, fdf, ref_expr)
        multi = L.MultiLLM(chain)
        progress(message="generating…")
        out = L.generate_valid(multi, val, full_prompt, repair_rounds=req.repair_rounds)
        # Remember the prompt → its valid expressions, so promising results later
        # credit this prompt (hypothesis library win-rate).
        if req.prompt and out.get("valid"):
            try:
                store.record_source("prompt", req.prompt.strip(), req.category, out["valid"])
            except Exception:
                pass
        return out

    return {"job_id": jobs.submit("generate", task)}


# ─────────────────────────────────────────────────────────────────────────────
# simulate (validate -> dedup -> run -> tag winners)
# ─────────────────────────────────────────────────────────────────────────────

class SimulateReq(Ctx):
    expressions: list[str]
    alpha_type: str = "REGULAR"
    multi_field: bool = False           # opt-in: allow expressions with 2+ raw datafields
    universes: list[str] = ["TOP3000"]
    neutralizations: list[str] = ["INDUSTRY"]
    decay: int = 4
    truncation: float = 0.08
    pasteurization: str = "ON"
    unit_handling: str = "VERIFY"
    nan_handling: str = "OFF"
    max_trade: str = "OFF"
    test_period: str = "P0Y"
    visualization: bool = False
    lookback: int = 20                 # PYTHON alphas only
    concurrency: int = 3               # limit_of_concurrent_simulations (1-8)
    limit_of_multi: int = 10           # limit_of_multi_simulations (2-10)
    tag_winners_above: float = 1.0
    range_start: int = 0               # simulate only configs[range_start:range_end]
    range_end: int | None = None       # (lets you run e.g. the 100th–200th, then resume)
    # Only PROMISING alphas are saved/shown: |sharpe| and |fitness| above these
    # (magnitudes — a negative alpha is just the negated positive one).
    min_sharpe: float = 1.58
    min_abs_fitness: float = 1.0
    max_turnover: float = 0.70          # keep only alphas that turn over < 70%
    # simulation_config toggles (passed to get_specified_alpha_stats)
    get_pnl: bool = False
    get_stats: bool = False
    check_self_corr: bool = False
    check_prod_corr: bool = False
    check_submission: bool = False
    dataset_ids: list[str] | None = None
    field_ids: list[str] | None = None


@app.post("/api/simulate")
def simulate(req: SimulateReq):
    def task(progress, should_cancel):
        from functools import partial
        from multiprocessing.pool import ThreadPool

        s = _require_session()
        fdf = _select_fields(req, req.dataset_ids, req.field_ids) if req.dataset_ids else None
        val = _validator(req.alpha_type, fdf, req.max_operators,
                         require_single_field=not req.multi_field,
                         ignore_vec_in_count=req.multi_field,
                         check_unknown_fields=not req.multi_field,
                         enforce_op_cap=False)   # Simulate: keep correctness checks, drop the op-count cap
        valid, rejected = val.partition(req.expressions)
        progress(message=f"{len(valid)} valid · {len(rejected)} rejected by validator")
        progress(log=f"validated {len(req.expressions)} expressions → {len(valid)} valid, {len(rejected)} rejected")
        for e, issues in rejected[:20]:
            progress(log=f"  rejected: {e[:80]} [{', '.join(i.code for i in issues)}]")

        alpha_list = [
            ace.generate_alpha(
                expr, alpha_type=req.alpha_type, region=req.region, universe=u, delay=req.delay,
                decay=req.decay, neutralization=n, truncation=req.truncation,
                pasteurization=req.pasteurization, test_period=req.test_period,
                unit_handling=req.unit_handling, nan_handling=req.nan_handling,
                max_trade=req.max_trade, visualization=req.visualization,
                lookback=(req.lookback if req.alpha_type == "PYTHON" else None),
            )
            for expr in valid for u in req.universes for n in req.neutralizations
        ]
        total_configs = len(alpha_list)
        # Optional range: simulate only a slice of the config list, so a large run
        # can be done in chunks (e.g. 100th–200th now, resume from 200 later).
        if req.range_start or req.range_end is not None:
            alpha_list = alpha_list[req.range_start:req.range_end]
            hi = req.range_end if req.range_end is not None else total_configs
            progress(message=f"range {req.range_start}–{hi} of {total_configs} configs "
                             f"({len(alpha_list)} selected)")
        fresh = store.filter_new(alpha_list)
        if not fresh:
            return {"validated": len(valid), "rejected": len(rejected), "configs": len(alpha_list),
                    "simulated": 0, "winners": 0, "concurrency": req.concurrency,
                    "in_flight": 0, "results": []}

        conc = max(1, min(8, req.concurrency))
        multi = max(2, min(10, req.limit_of_multi))
        batches = [fresh[i:i + multi] for i in range(0, len(fresh), multi)]
        in_flight = conc * multi
        progress(total=len(fresh),
                 message=f"{len(fresh)} alphas · {len(batches)} batches ×{multi} · "
                         f"concurrency {conc} (≈{in_flight} in flight)")
        progress(log=f"{len(alpha_list)} configs, {len(fresh)} fresh (rest deduped) → "
                     f"{len(batches)} batches ×{multi}, concurrency {conc}, region {req.region}")

        # Mirror simulate_alpha_list_multi but stream progress per completed batch,
        # so the UI/header shows how many alphas have finished while it runs — and
        # so the Stop button can terminate it promptly.
        import multiprocessing
        flat, done, cancelled, errors, nbatch = [], 0, False, [], 0
        with ThreadPool(conc) as pool:
            it = pool.imap_unordered(partial(ace.simulate_multi_alpha, s), batches)
            while True:
                if should_cancel():
                    cancelled = True
                    progress(log="STOP requested — terminating remaining batches")
                    pool.terminate()
                    break
                try:
                    res = it.next(timeout=1)
                except StopIteration:
                    break
                except multiprocessing.TimeoutError:
                    continue
                except Exception as e:  # noqa: BLE001 — one batch failed; keep the rest going
                    msg = str(e).strip().splitlines()[0][:180] if str(e).strip() else type(e).__name__
                    if msg not in errors:
                        errors.append(msg)
                    progress(message=f"a batch failed ({len(errors)} error type(s)); continuing…",
                             log=f"BATCH ERROR: {msg}")
                    continue
                nbatch += 1
                progress(log=f"batch {nbatch}/{len(batches)} ok · +{len(res)} alphas ({done + len(res)}/{len(fresh)})")
                flat.extend(res)
                done += len(res)
                progress(done=done)

        # Whether we finished normally OR the user hit Stop, every alpha already
        # submitted to the platform (in `flat`) has a real alpha_id — we ALWAYS
        # fetch its stats and persist the result, so nothing simulated is lost and
        # it shows up in the Results tab.
        sim_cfg = {
            "get_pnl": req.get_pnl, "get_stats": req.get_stats,
            "check_submission": req.check_submission,
            "check_self_corr": req.check_self_corr, "check_prod_corr": req.check_prod_corr,
        }

        def _base(**extra):
            out = {"validated": len(valid), "rejected": len(rejected), "configs": len(alpha_list),
                   "simulated": len(flat), "concurrency": conc, "in_flight": in_flight,
                   "cancelled": cancelled, "errors": errors[:20]}
            out.update(extra)
            return out

        if not flat:
            return _json_safe(_base(winners=0, results=[]))

        progress(message=(f"stopped — retrieving results for the {len(flat)} alpha(s) already simulated…"
                          if cancelled else
                          f"simulations complete ({len(flat)}); fetching stats…"),
                 log=f"{'stopped — ' if cancelled else ''}fetching stats for {len(flat)} simulated alpha(s)")

        def fetch_stats(x):
            # Never let one alpha's stats error abort the whole batch — return a
            # null-stats row so results for every successful alpha still come back.
            try:
                return ace.get_specified_alpha_stats(s, x["alpha_id"], x["simulate_data"], **sim_cfg)
            except Exception:
                return {"alpha_id": x.get("alpha_id"), "simulate_data": x.get("simulate_data"),
                        "is_stats": None, "pnl": None, "stats": None, "is_tests": None,
                        "train": None, "test": None}

        # NOTE: no should_cancel() abort here — once alphas are submitted we want
        # their results regardless of the Stop click.
        stats_list, done_stats = [], 0
        with ThreadPool(3) as pool:
            it = pool.imap(fetch_stats, flat)
            while done_stats < len(flat):
                try:
                    stats_list.append(it.next(timeout=30))
                    done_stats += 1
                    if done_stats % 5 == 0 or done_stats == len(flat):
                        progress(message=f"fetching stats {done_stats}/{len(flat)}…")
                except multiprocessing.TimeoutError:
                    break
        result = ace._delete_duplicates_from_result(stats_list)
        progress(message="done — building results")

        def _num(v):
            return None if (isinstance(v, float) and (math.isnan(v) or math.isinf(v))) else v

        rows, winners, kept = [], 0, 0
        for r in result:
            aid = r.get("alpha_id")
            cfg = r.get("simulate_data", {}) or {}
            fitness = sharpe = None
            stats = r.get("is_stats")
            row = {"alpha_id": aid, "expr": store_mod.display_expr(cfg)}

            turnover = None
            if isinstance(stats, pd.DataFrame) and not stats.empty:
                d = stats.iloc[0].to_dict()
                fitness = _num(d.get("fitness"))
                sharpe = _num(d.get("sharpe"))
                turnover = _num(d.get("turnover"))
                for k in ("fitness", "sharpe", "turnover", "returns"):
                    if k in d:
                        row[k] = _num(d[k])

            # Promising = strong on magnitude (a negative alpha is just the negated
            # positive one) AND tradeable (turnover under the cap). Only these are
            # saved and returned — weak / high-churn alphas are dropped.
            # Turnover from BRAIN may be a fraction (0.42) or a percent (42) — accept both.
            turn_ok = True
            if turnover is not None:
                t = abs(turnover)
                turn_ok = (t / 100.0 if t > 1.5 else t) < req.max_turnover
            promising = (fitness is not None and sharpe is not None
                         and abs(fitness) >= req.min_abs_fitness
                         and abs(sharpe) >= req.min_sharpe
                         and turn_ok)
            if not promising:
                continue

            expr = cfg.get("regular")
            store.save_result(aid, cfg, passed=True, fitness=fitness,
                              n_ops=len(_operators_in(expr or "")), region=req.region)
            store.credit_promising(expr)   # bump the template/prompt that produced it
            kept += 1
            if aid and abs(fitness) >= req.tag_winners_above:
                try:
                    ace.set_alpha_properties(s, aid, color="GREEN", tags=["ace_winner"])
                    winners += 1
                except Exception:
                    pass
            rows.append(row)

        # Best first, by |fitness|.
        rows.sort(key=lambda x: -abs(x.get("fitness") or 0))
        progress(log=f"finished: {len(flat)} simulated · {kept} promising (|Sharpe|≥{req.min_sharpe}, "
                     f"|fitness|≥{req.min_abs_fitness}, turnover<{req.max_turnover:.0%}) · "
                     f"{winners} tagged · {len(errors)} error type(s)")
        return _json_safe(_base(winners=winners, kept=kept, results=rows))

    return {"job_id": jobs.submit("simulate", task)}


# ─────────────────────────────────────────────────────────────────────────────
# config sweep — try one expression across a small grid of decay/neut/truncation
# ─────────────────────────────────────────────────────────────────────────────

class SweepReq(Ctx):
    expression: str
    alpha_type: str = "REGULAR"
    decays: list[int] = [0, 2, 4, 8]
    neutralizations: list[str] = ["INDUSTRY", "SUBINDUSTRY", "MARKET"]
    truncations: list[float] = [0.02, 0.08]
    pasteurization: str = "ON"
    unit_handling: str = "VERIFY"
    nan_handling: str = "OFF"
    max_trade: str = "OFF"
    test_period: str = "P0Y"
    concurrency: int = 4
    limit_of_multi: int = 8


@app.post("/api/sweep")
def sweep(req: SweepReq):
    def task(progress, should_cancel):
        from functools import partial
        from multiprocessing.pool import ThreadPool
        import multiprocessing
        s = _require_session()
        combos = [(d, n, t) for d in req.decays for n in req.neutralizations for t in req.truncations]
        alpha_list = [
            ace.generate_alpha(
                req.expression, alpha_type=req.alpha_type, region=req.region, universe=req.universe,
                delay=req.delay, decay=d, neutralization=n, truncation=t,
                pasteurization=req.pasteurization, test_period=req.test_period,
                unit_handling=req.unit_handling, nan_handling=req.nan_handling, max_trade=req.max_trade,
            )
            for (d, n, t) in combos
        ]
        conc = max(1, min(8, req.concurrency))
        multi = max(2, min(10, req.limit_of_multi))
        batches = [alpha_list[i:i + multi] for i in range(0, len(alpha_list), multi)]
        progress(total=len(alpha_list), message=f"sweeping {len(alpha_list)} configs…")
        flat, done = [], 0
        with ThreadPool(conc) as pool:
            it = pool.imap_unordered(partial(ace.simulate_multi_alpha, s), batches)
            while True:
                if should_cancel():
                    pool.terminate()
                    break
                try:
                    res = it.next(timeout=1)
                except StopIteration:
                    break
                except multiprocessing.TimeoutError:
                    continue
                except Exception:  # noqa: BLE001
                    continue
                flat.extend(res)
                done += len(res)
                progress(done=done)

        def fetch_stats(x):
            try:
                return ace.get_specified_alpha_stats(s, x["alpha_id"], x["simulate_data"])
            except Exception:
                return {"alpha_id": x.get("alpha_id"), "simulate_data": x.get("simulate_data"), "is_stats": None}

        progress(message="fetching stats…")
        stats_list = []
        with ThreadPool(3) as pool:
            for r in pool.imap(fetch_stats, flat):
                stats_list.append(r)
        result = ace._delete_duplicates_from_result(stats_list)

        def _num(v):
            return None if (isinstance(v, float) and (math.isnan(v) or math.isinf(v))) else v

        rows = []
        for r in result:
            cfg = r.get("simulate_data", {}) or {}
            settings = cfg.get("settings", {}) if isinstance(cfg.get("settings"), dict) else {}
            st = r.get("is_stats")
            fit = sh = None
            if isinstance(st, pd.DataFrame) and not st.empty:
                d = st.iloc[0].to_dict()
                fit, sh = _num(d.get("fitness")), _num(d.get("sharpe"))
            rows.append({"alpha_id": r.get("alpha_id"), "decay": settings.get("decay"),
                         "neutralization": settings.get("neutralization"),
                         "truncation": settings.get("truncation"),
                         "fitness": fit, "sharpe": sh})
        rows.sort(key=lambda x: -(abs(x["fitness"]) if isinstance(x["fitness"], (int, float)) else 0))
        return _json_safe({"expression": req.expression, "count": len(rows),
                           "best": rows[0] if rows else None, "results": rows})

    return {"job_id": jobs.submit("sweep", task)}


# ─────────────────────────────────────────────────────────────────────────────
# jobs, results, insights (Phase 4)
# ─────────────────────────────────────────────────────────────────────────────

@app.get("/api/jobs/{jid}")
def job_status(jid: str):
    j = jobs.get(jid)
    if not j:
        raise HTTPException(404, "no such job")
    return j


@app.get("/api/jobs")
def job_list():
    return {"jobs": jobs.list()}


@app.post("/api/jobs/{jid}/cancel")
def job_cancel(jid: str):
    return {"cancelled": jobs.cancel(jid)}


@app.get("/api/store")
def store_stats():
    return store.stats()


@app.get("/api/results")
def results(limit: int = 50):
    return _json_safe({"top": store.top_results(limit), "stats": store.stats()})


@app.get("/api/insights")
def insights(region: str | None = None):
    ops = _insights(region)
    return _json_safe({"operators": ops, "best": ops[:8],
                       "worst": [o for o in ops[-8:] if o["avg_fitness"] <= 0],
                       "complexity": store.complexity_stats()})


@app.get("/api/sources/best")
def best_sources(kind: str = "template", category: str | None = None, limit: int = 10):
    """Top templates or prompts by how many promising alphas they produced."""
    if kind not in ("template", "prompt"):
        raise HTTPException(400, "kind must be 'template' or 'prompt'")
    return _json_safe({"kind": kind, "sources": store.best_sources(kind, category or None, limit)})


# ─────────────────────────────────────────────────────────────────────────────
# API keys + providers
# ─────────────────────────────────────────────────────────────────────────────

class KeysReq(BaseModel):
    updates: dict


@app.get("/api/keys")
def get_keys():
    return {"status": keymgr.status()}


@app.post("/api/keys")
def post_keys(req: KeysReq):
    return {"status": keymgr.set_keys(req.updates)}


@app.post("/api/keys/clear")
def clear_keys():
    """Remove every saved API key (from ~/secrets and the process environment)."""
    updates = {name: keymgr.CLEAR for name in keymgr.PROVIDERS}
    return {"status": keymgr.set_keys(updates)}


@app.get("/api/providers")
def providers():
    # all_available() (not default_chain) so the picker lists EVERY provider with a
    # key — default_chain now narrows to just the pinned one for generation.
    import llm_providers as L
    preferred = keymgr.get_preferred()
    return {"available": [p.name for p in L.all_available()],
            "preferred": preferred,
            "used": [p.name for p in L.default_chain(preferred)]}


class PreferReq(BaseModel):
    preferred: str = ""


@app.post("/api/providers")
def set_provider(req: PreferReq):
    keymgr.set_preferred(req.preferred)
    import llm_providers as L
    pref = keymgr.get_preferred()
    return {"available": [p.name for p in L.all_available()],
            "preferred": pref,
            "used": [p.name for p in L.default_chain(pref)]}


@app.post("/api/providers/{provider}/test")
def provider_test(provider: str):
    """Live connectivity check for one provider — makes a single tiny call and reports
    whether it succeeded, surfacing the provider's OWN error verbatim. Lets a user with
    an 'invalid API key' complaint confirm the 401 comes from the vendor, not this app."""
    import llm_providers as L
    return _json_safe(L.test_provider(provider))


@app.get("/api/providers/{provider}/models")
def provider_models(provider: str):
    """Model IDs the user's key can actually use for a provider (live), plus the
    active one. Falls back to a known list when no key or the live query fails."""
    import llm_providers as L
    if provider not in L.PROVIDER_KEY_ENV:
        raise HTTPException(404, f"unknown provider {provider!r}")
    return {"provider": provider,
            "models": L.list_models(provider),
            "current": L.provider_model(provider),
            "default": L.provider_default(provider)}


class ModelReq(BaseModel):
    model: str = ""


@app.post("/api/providers/{provider}/model")
def set_provider_model(provider: str, req: ModelReq):
    import llm_providers as L
    if provider not in L.PROVIDER_KEY_ENV:
        raise HTTPException(404, f"unknown provider {provider!r}")
    keymgr.set_provider_model(provider, req.model)
    return {"provider": provider, "current": L.provider_model(provider)}


class ResetReq(BaseModel):
    seen: bool = True
    results: bool = True


@app.post("/api/store/reset")
def store_reset(req: ResetReq):
    return store.reset(seen=req.seen, results=req.results)


# ─────────────────────────────────────────────────────────────────────────────
# Web login (biometrics) — begin/complete
# ─────────────────────────────────────────────────────────────────────────────

class LoginReq(BaseModel):
    email: str | None = None
    password: str | None = None


@app.post("/api/login/begin")
def login_begin(req: LoginReq):
    return sm.begin_login(req.email, req.password)


@app.post("/api/login/complete")
def login_complete():
    return sm.complete_login()


# ─────────────────────────────────────────────────────────────────────────────
# platform log + soft restart
# ─────────────────────────────────────────────────────────────────────────────

@app.get("/api/logs")
def get_logs(category: str | None = None, since: int = 0, limit: int = 400):
    import platform_log as plog
    rows = plog.entries(category or None, since=since, limit=limit)
    return {"entries": rows, "last": plog.last_id()}


class LogClearReq(BaseModel):
    category: str | None = None


@app.post("/api/logs/clear")
def clear_logs(req: LogClearReq):
    import platform_log as plog
    plog.clear(req.category or None)
    return {"ok": True}


@app.post("/api/session/restart")
def session_restart():
    """Soft restart: drop in-memory session/caches and reload the pkl — no process
    kill (the window stays open). Fixes a stuck/stale session."""
    import platform_log as plog
    _cache["ops_df"] = None
    _cache["fields"].clear()
    _cache["registries"].clear()
    plog.info("session", "Restart requested — clearing cached operators/fields.")
    return sm.soft_reset()


@app.post("/api/cache/clear")
def cache_clear():
    """Drop cached datasets / fields / operators (and the on-disk options cache) so the
    next fetch comes fresh from BRAIN. The session (session.pkl) is NEVER touched — you
    stay logged in."""
    import platform_log as plog
    n_fields = len(_cache["fields"])
    n_reg = len(_cache["registries"])
    had_ops = _cache["ops_df"] is not None
    _cache["ops_df"] = None
    _cache["fields"].clear()
    _cache["registries"].clear()
    opts = False
    try:
        if os.path.exists(_OPTIONS_FILE):
            os.remove(_OPTIONS_FILE)
            opts = True
    except Exception:
        pass
    plog.info("web", f"Cache cleared — {n_fields} field set(s), {n_reg} registr(ies), "
                     f"operators{', options' if opts else ''}. Session untouched.")
    return {"ok": True, "fields": n_fields, "registries": n_reg,
            "operators": had_ops, "options": opts}


# ─────────────────────────────────────────────────────────────────────────────
# Support — file a bug/question straight to the project's GitHub issues
# ─────────────────────────────────────────────────────────────────────────────

class SupportReq(BaseModel):
    category: str = "bug"          # bug | error | question | feature
    subject: str = ""
    message: str = ""
    contact: str = ""              # optional name / email so the owner can reply
    include_logs: bool = True


def _support_repo():
    """(owner, repo) parsed from update_url.txt so support issues land in the same repo."""
    try:
        # utf-8-sig so a BOM (Notepad on Windows adds one) doesn't corrupt parsing.
        url = open(os.path.join(HERE, "update_url.txt"), encoding="utf-8-sig").read().strip()
        m = re.search(r"/repos/([^/]+)/([^/]+)/", url)
        if m:
            return m.group(1), m.group(2)
    except Exception:
        pass
    return None, None


@app.get("/api/support/status")
def support_status():
    """Whether this copy can file issues (a support token is present)."""
    owner, repo = _support_repo()
    tok_path = os.path.join(HERE, "support_token.txt")
    return {"ready": bool(owner and repo and os.path.exists(tok_path)),
            "repo": (f"{owner}/{repo}" if owner and repo else None)}


@app.post("/api/support")
def support(req: SupportReq):
    import urllib.request
    import platform_log as plog
    if not (req.message or "").strip():
        return JSONResponse(status_code=400, content={"error": "Please describe the issue before sending."})
    words = len((req.message or "").split())
    if words > 100:
        return JSONResponse(status_code=400, content={
            "error": f"Please shorten your description to 100 words or fewer (currently {words})."})
    subject = (req.subject or "").strip() or "(no subject)"
    cat = (req.category or "bug").lower()
    body_lines = [f"**Category:** {cat}", f"**Contact:** {(req.contact or '').strip() or '—'}",
                  "", (req.message or "").strip()]
    if req.include_logs:
        try:
            rows = plog.entries(None, since=0, limit=40)
            if rows:
                tail = "\n".join(f"{r['t']} [{r['category']}/{r['level']}] {r['msg']}" for r in rows[-40:])
                body_lines += ["", "<details><summary>Recent logs (last 40)</summary>", "",
                               "```", tail, "```", "</details>"]
        except Exception:
            pass
    body = "\n".join(body_lines)

    owner, repo = _support_repo()
    tok = ""
    try:
        p = os.path.join(HERE, "support_token.txt")
        if os.path.exists(p):
            # utf-8-sig strips a BOM if the file was saved by Notepad, so the token
            # (which str.strip() would NOT clean of a leading BOM) stays valid.
            tok = open(p, encoding="utf-8-sig").read().strip()
    except Exception:
        tok = ""
    if not (owner and repo and tok):
        return JSONResponse(status_code=503, content={
            "error": "Support isn't connected on this copy yet (no GitHub token). Your message is "
                     "ready below — please copy it to the app owner.",
            "fallback": True, "composed": f"{subject}\n\n{body}"})

    payload = json.dumps({"title": f"[{cat}] {subject}", "body": body,
                          "labels": ["support", cat]}).encode()
    api = f"https://api.github.com/repos/{owner}/{repo}/issues"
    request = urllib.request.Request(api, data=payload, method="POST", headers={
        "Authorization": f"Bearer {tok}", "Accept": "application/vnd.github+json",
        "User-Agent": "ace-studio-support", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=25) as resp:
            data = json.loads(resp.read().decode())
        plog.info("web", f"Support request filed as issue #{data.get('number')}: {subject!r}")
        return {"ok": True, "url": data.get("html_url"), "number": data.get("number")}
    except Exception as e:  # noqa: BLE001
        plog.error("web", f"Support request failed: {e}")
        return JSONResponse(status_code=502, content={
            "error": f"Couldn't reach GitHub to file the report ({e}). Try again, or send the message "
                     f"to the app owner directly.", "composed": f"{subject}\n\n{body}"})


# ─────────────────────────────────────────────────────────────────────────────
# Auto-write a generation prompt from the selected datasets' descriptions
# ─────────────────────────────────────────────────────────────────────────────

class AutoPromptReq(Ctx):
    dataset_ids: list[str] | None = None
    field_ids: list[str] | None = None
    alpha_type: str = "REGULAR"
    goal: str = ""
    dataset_names: list[str] = []
    category: str = ""
    reference_alpha_id: str = ""         # if set, fold its idea in as an extra hypothesis


def _universes_for(instrument, region, delay):
    """Universes available for a context, read from the cached platform options."""
    try:
        with open(_OPTIONS_FILE) as f:
            recs = json.load(f).get("records", [])
    except Exception:
        return []
    exact = [r for r in recs if r.get("instrument") == instrument and r.get("region") == region
             and str(r.get("delay")) == str(delay)]
    if not exact:
        exact = [r for r in recs if r.get("instrument") == instrument and r.get("region") == region]
    out = []
    for r in exact:
        for u in (r.get("universes") or []):
            if u not in out:
                out.append(u)
    return out


def _autoprompt_meta(req, fields_df, universes=None, ref_expr="", best_prompt=""):
    have_df = fields_df is not None and not fields_df.empty
    fs = _rich_field_summary(fields_df) if have_df else "(no fields selected)"
    # Prefer human dataset names: those passed from the UI, else the DataFrame's
    # 'dataset_name' column, else fall back to ids.
    names = list(req.dataset_names or [])
    if not names and have_df and "dataset_name" in fields_df.columns:
        names = sorted(set(fields_df["dataset_name"].dropna().astype(str)))
    ds = ", ".join(names) if names else ", ".join(req.dataset_ids or [])

    # Richer context: market, category, and the field mix (VECTOR/MATRIX, virgin).
    mix = ""
    if have_df and "type" in fields_df.columns:
        t = fields_df["type"].astype(str).str.upper()
        mix = f"Field mix: {int((t == 'VECTOR').sum())} VECTOR, {int((t == 'MATRIX').sum())} MATRIX. "
    if have_df and "is_virgin" in fields_df.columns:
        mix += f"{int(fields_df['is_virgin'].fillna(False).astype(bool).sum())} virgin (uncrowded) fields. "
    context = (f"Market context: region {req.region}, universe {req.universe}, delay {req.delay}, "
               f"{req.instrument_type}. "
               + (f"Data category: {req.category}. " if req.category else "")
               + mix)
    goal_line = f"Research goal from the user: {req.goal}\n\n" if req.goal else ""
    best_block = ""
    if best_prompt:
        best_block = ("\n=== BEST PAST PROMPT FOR THIS CATEGORY (it produced promising alphas) ===\n"
                      f"{best_prompt[:1200]}\n"
                      "Learn from what worked here, but write a FRESH, improved prompt for the current fields — "
                      "do not copy it verbatim.\n")
    # A reference alpha's idea, folded in as an extra hypothesis to explore.
    ref_block = ""
    ref_instr = ""
    if ref_expr:
        ref_block = ("\n=== REFERENCE ALPHA (existing alpha the user liked) ===\n"
                     f"{ref_expr}\n")
        ref_instr = ("Additionally, infer the ECONOMIC HYPOTHESIS behind the reference alpha above (what "
                     "market inefficiency it exploits) and include that as ONE extra hypothesis, instructing "
                     "the generator to explore genuinely different expressions of that same idea (different "
                     "operators/horizons, not a copy). ")
    # Let the model choose the universe that best fits this data/strategy.
    uni_block = ""
    uni_instr = ""
    uni_return = ""
    if universes:
        uni_block = ("\nAvailable universes for this region (pick the SINGLE best fit for this data and the "
                     f"strategy you have in mind): {', '.join(universes)}.\n")
        uni_instr = ("FIRST decide which of the available universes suits this data best (e.g. a liquid "
                     "large-cap universe for slow fundamental signals, a broad one for breadth). ")
        uni_return = ("Begin the string with a first line exactly 'UNIVERSE: <one of the available "
                      "universes>', then a blank line, then the research prompt. ")
    return (
        "You are designing an alpha-research task for the WorldQuant BRAIN platform. Based ONLY on the "
        "market context, datasets, datafields, and available universes below, "
        + uni_instr +
        "then write ONE DETAILED, specific research prompt that instructs an LLM to generate FastExpr alpha "
        "expressions that EXTRACT PREDICTIVE SIGNAL from these exact fields and their economic meaning.\n"
        "Make the prompt rich and actionable. It MUST:\n"
        "1. Explain what each key field (or field family) economically MEASURES and WHY it could predict "
        "future returns (the mechanism / market inefficiency).\n"
        "2. Lay out several DISTINCT, concrete economic hypotheses spanning different ideologies (momentum, "
        "mean-reversion, volatility, liquidity, seasonality, cross-sectional ranking, sector-relative value…), "
        "each naming the field(s), the expected SIGN of the effect, and a sensible time horizon (days). "
        "Tell the generator to produce MANY diverse alphas exploring EACH hypothesis.\n"
        "3. Give guidance on turning raw fields into signals: appropriate transformations (ts_* smoothing/"
        "differencing, cross-sectional rank/zscore for comparability, group_* for sector-relative views, "
        "winsorize/normalize to tame outliers) and typical lookback windows.\n"
        + ref_instr +
        "4. Instruct that each generated alpha explore a DIFFERENT idea and a DIFFERENT operator family "
        "(time-series, cross-sectional, group-relative, vector, arithmetic/conditional) with NO two alphas "
        "repeating the same core operator or structure. State explicitly that vec_* operators may ONLY wrap a "
        "raw VECTOR datafield — never a MATRIX field, a number, or another expression.\n"
        "4b. State EXPLICITLY, in the prompt you write, that any datafield or operator you name in the "
        "descriptions or hypotheses is only an ILLUSTRATIVE EXAMPLE — the generator must explore the FULL "
        "datafield and operator lists it is given, not just the ones mentioned, and should use as many "
        "different datafields as there are expressions. Where the fields span SEVERAL datasets, require that "
        "EVERY dataset contributes at least one alpha, spread roughly evenly.\n"
        f"5. Require AT MOST {_clamp_max_ops(req.max_operators)} operators per alpha; EXACTLY ONE datafield per "
        "expression (operators needing 2+ inputs must reuse the SAME field with a different transformation, "
        "never two raw fields); VECTOR fields reduced with a vec_* operator first; windows/lookbacks and "
        "groups POSITIONAL; groups a valid identifier (industry/sector/…), never a number; no invented "
        "datafields or operators.\n"
        "IMPORTANT: the prompt MUST NOT state any specific NUMBER of alphas/expressions to generate "
        "(e.g. do not write 'generate 6 alphas') — the quantity is configured separately by the user. "
        "Just describe the ideas, fields, and rules.\n"
        "Do NOT write any alpha expressions yourself — only the prompt.\n\n"
        f"=== CONTEXT ===\n{context}\nDatasets: {ds}\n{uni_block}{ref_block}{best_block}\n{goal_line}"
        f"=== DATAFIELDS (type-tagged) ===\n{fs}\n\n"
        "Return ONLY a JSON array containing exactly one string element: " + uni_return + "the research prompt."
    )


@app.post("/api/generate/prompt")
def generate_prompt(req: AutoPromptReq):
    def task(progress, should_cancel):
        import llm_providers as L
        if not req.field_ids:
            raise RuntimeError("No datafields selected. Open the Data tab, fetch fields, and tick "
                               "some — the prompt is written from the fields you choose.")
        chain = L.default_chain(keymgr.get_preferred())
        if not chain:
            raise RuntimeError("No LLM providers set up. Add an API key in Settings "
                               "(Claude, Gemini, OpenAI, DeepSeek, Groq, or Hugging Face).")
        fdf = _select_fields(req, req.dataset_ids, req.field_ids) if req.dataset_ids else None
        progress(message="reading dataset descriptions…")
        ref_expr = ""
        if req.reference_alpha_id:
            import wqb_llm
            progress(message=f"reading reference alpha {req.reference_alpha_id}…")
            ref_expr = wqb_llm.fetch_alpha_expression(_require_session(), req.reference_alpha_id) or ""
        universes = _universes_for(req.instrument_type, req.region, req.delay)
        best = store.best_sources("prompt", req.category, limit=1)
        best_prompt = best[0]["label"] if (best and best[0]["promising"] > 0) else ""
        meta = _autoprompt_meta(req, fdf, universes=universes, ref_expr=ref_expr, best_prompt=best_prompt)
        res = L.MultiLLM(chain).generate_list(meta)
        text = max(res.expressions, key=len) if res.expressions else ""
        # Pull the model's chosen universe off the first line, if present.
        chosen = ""
        m = re.match(r"\s*UNIVERSE:\s*([A-Za-z0-9_]+)\s*\n?", text)
        if m:
            chosen = m.group(1)
            text = text[m.end():].lstrip()
        if chosen and universes and chosen not in universes:
            chosen = ""   # ignore a hallucinated universe
        return {"prompt": text, "universe": chosen, "provider": res.provider, "model": res.model}

    return {"job_id": jobs.submit("autoprompt", task)}


# ─────────────────────────────────────────────────────────────────────────────
# SuperAlpha — selection + combo (notebook §5–7)
#
# A SuperAlpha combines alphas you ALREADY have on the platform. It is defined by
# two expressions, neither of which is FastExpr over datafields:
#   selection  which of your alphas take part   (filters on alpha attributes)
#   combo      how they are weighted            (1 = equal weight, or a stats expr)
# So this whole section deliberately bypasses the datafield machinery (dataset
# picking, VECTOR reduction, single-field rule) that the REGULAR pipeline is built
# around — see validator.build_super_validator.
#
# Two platform constraints shape the code below:
#   - SUPER alphas CANNOT be multi-simulated; each runs on its own, and BRAIN
#     rejects more than 3 concurrent super simulations.
#   - A SuperAlpha needs >= 10 component alphas, so selections are counted with
#     run_selection BEFORE anything is simulated (the expensive mistake to avoid).
# ─────────────────────────────────────────────────────────────────────────────

SUPER_MAX_CONCURRENCY = 3       # platform limit for super simulations
SUPER_MIN_COMPONENTS = 10       # platform minimum for a SuperAlpha

# `own` as a standalone condition token (not part of a longer word like "owner",
# and not inside a quoted string). Used to tell whether a selection is already
# restricted to the user's own alphas.
_HAS_OWN = re.compile(r'(?<![\w."\'])own(?![\w."\'])')


def _simulate_super_one(s, cfg: dict) -> dict:
    """Simulate ONE SuperAlpha, keeping the platform's failure message.

    ace.simulate_single_alpha collapses every failure to {'alpha_id': None} and
    sends the reason only to ace.log, which leaves the UI able to say nothing
    beyond "it failed" — useless when the cause is a fixable expression error
    like 'Attempted to use unknown variable "sharpe"'. This mirrors that
    function's polling but returns the message alongside the id.
    """
    try:
        resp = ace.start_simulation(s, cfg)
    except Exception as e:  # noqa: BLE001
        return {"alpha_id": None, "simulate_data": cfg, "error": str(e).splitlines()[0][:200]}

    if resp.status_code // 100 != 2:
        detail = (resp.text or "").strip()[:200]
        if resp.status_code == 429 and "CONCURRENT_SIMULATION_LIMIT" in detail:
            detail = ("BRAIN's concurrent-simulation limit was hit. Lower Concurrency, or wait for "
                      "your other simulations to finish.")
        return {"alpha_id": None, "simulate_data": cfg, "error": detail or f"HTTP {resp.status_code}"}

    try:
        url = resp.headers["Location"]
    except KeyError:
        return {"alpha_id": None, "simulate_data": cfg, "error": "platform did not return a progress URL"}

    last = {}
    while True:
        pr = s.get(url)
        if pr.status_code // 100 != 2:
            return {"alpha_id": None, "simulate_data": cfg,
                    "error": f"progress check failed (HTTP {pr.status_code})"}
        if not float(pr.headers.get("Retry-After", 0) or 0):
            last = pr.json()
            break
        time.sleep(float(pr.headers["Retry-After"]))

    if last.get("status", "ERROR") == "ERROR" or not last.get("alpha"):
        # BRAIN puts the useful part in `message`, and `location.property` says
        # WHICH expression is at fault (selection vs combo) — both worth keeping.
        msg = re.sub(r"<[^>]+>", "", str(last.get("message") or "simulation failed")).strip()
        where = (last.get("location") or {}).get("property")
        return {"alpha_id": None, "simulate_data": cfg,
                "error": f"{where}: {msg}" if where else msg}

    result = ace.get_simulation_result_json(s, last["alpha"])
    if not result:
        return {"alpha_id": None, "simulate_data": cfg, "error": "no result returned for the alpha"}
    return {"alpha_id": result["id"], "simulate_data": cfg}


def _super_validator(kind: str) -> V.Validator:
    """Validator for SELECTION / COMBO, built from the user's live operator list
    narrowed to that scope (`_registry` already filters on the `scope` column)."""
    return V.build_super_validator(_registry(kind.upper()))


def _super_validator_or_none(kind: str):
    """As above, but None when the operator list can't be fetched (no session).

    Expanding a selection template is pure string work, so it must not require a
    live session just to show the user what their template produces — the
    expressions come back unvalidated instead of the whole call failing."""
    try:
        return _super_validator(kind)
    except Exception as e:  # noqa: BLE001 — includes the clean 409/503
        import platform_log as plog
        plog.warn("ace", f"No {kind} operator list ({getattr(e, 'detail', e)}); skipping validation.")
        return None


@app.get("/api/super/vocab")
def super_vocab():
    """Everything the Super tab needs to offer real choices instead of free text:
    the SELECTION and COMBO operators available to THIS account, plus the alpha
    attributes a selection can filter on. Degrades to the documented attribute
    list when there is no session, so the tab still renders."""
    out = {"selection_variables": V.SELECTION_VARIABLES,
           "selection_non_variables": V.SELECTION_NON_VARIABLES,
           "combo_variables": V.COMBO_VARIABLES,
           "min_components": SUPER_MIN_COMPONENTS,
           "max_concurrency": SUPER_MAX_CONCURRENCY,
           "selection_ops": [], "combo_ops": [], "source": "default"}
    try:
        for kind, key in (("SELECTION", "selection_ops"), ("COMBO", "combo_ops")):
            reg = _registry(kind)
            out[key] = sorted(reg._sigs.keys())
        out["source"] = "account"
    except Exception as e:  # noqa: BLE001 — clean 409/503 when no session
        import platform_log as plog
        plog.warn("ace", f"Could not list super operators ({getattr(e, 'detail', e)}).")
    return out


# ---- selection templates ----------------------------------------------------

_VAR_RE = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")


class SuperExpandReq(BaseModel):
    """Expand a selection TEMPLATE over named variable lists — the notebook's
    category × turnover-range sweep, generalised."""
    template: str = ""
    templates: list[str] = []
    variables: dict[str, list] = {}      # {"category": ["news", ...], "turnover_l": [0.5, ...]}
    paired: list[list[str]] = []         # groups of vars stepped TOGETHER, not crossed
    max_expressions: int = 500


@app.post("/api/super/expand")
def super_expand(req: SuperExpandReq):
    """Cartesian product of the template's {variables}, with support for PAIRED
    variables — the notebook zips turnover_l with turnover_r so bands come out as
    [0.50,0.51), [0.51,0.52)… rather than every left bound against every right
    bound (which would emit nonsense like turnover>=0.60 && turnover<0.51).
    """
    from itertools import product

    tmpls = [t.strip() for t in (req.templates or ([req.template] if req.template else [])) if t.strip()]
    if not tmpls:
        return JSONResponse(status_code=400, content={"error": "Add at least one selection template first."})

    cap = max(1, min(int(req.max_expressions or 500), 5000))
    # Variables named in a `paired` group advance in lockstep; every other variable
    # is crossed with everything else.
    paired_groups = [[v for v in g if v in req.variables] for g in (req.paired or [])]
    paired_groups = [g for g in paired_groups if len(g) > 1]
    grouped = {v for g in paired_groups for v in g}

    exprs, seen, truncated = [], set(), False
    for t in tmpls:
        used = set(_VAR_RE.findall(t))
        if not used:
            if t not in seen:
                seen.add(t)
                exprs.append(t)
            continue
        missing = sorted(u for u in used if u not in req.variables)
        if missing:
            return JSONResponse(status_code=400, content={
                "error": f"Template uses {{{missing[0]}}} but no values were given for it. "
                         f"Add a value list for: {', '.join(missing)}."})

        # axes: one per paired group (zipped) + one per free variable
        axes, axis_vars = [], []
        for g in paired_groups:
            g = [v for v in g if v in used]
            if len(g) < 2:
                continue
            n = min(len(req.variables[v]) for v in g)
            axes.append([tuple(req.variables[v][i] for v in g) for i in range(n)])
            axis_vars.append(g)
        for v in sorted(used - grouped):
            axes.append([(x,) for x in req.variables[v]])
            axis_vars.append([v])

        for combo in product(*axes) if axes else [()]:
            mapping = {}
            for names, vals in zip(axis_vars, combo):
                mapping.update(dict(zip(names, vals)))
            e = _VAR_RE.sub(lambda m: str(mapping.get(m.group(1), m.group(0))), t)
            if e not in seen:
                seen.add(e)
                exprs.append(e)
            if len(exprs) >= cap:
                truncated = True
                break
        if truncated:
            break

    val = _super_validator_or_none("SELECTION")
    if val is None:
        return {"expressions": exprs, "results": [{"expr": e, "ok": True, "issues": []} for e in exprs],
                "report": {"total": len(exprs), "valid": len(exprs), "rejected": 0, "by_code": {}},
                "validated": False, "truncated": truncated, "templates": len(tmpls)}
    results = [{"expr": e, "ok": (r := val.validate(e)).ok, "issues": [i.code for i in r.issues]}
               for e in exprs]
    return {"expressions": exprs, "results": results, "report": val.report(exprs),
            "validated": True, "truncated": truncated, "templates": len(tmpls)}


class SuperValidateReq(BaseModel):
    selections: list[str] = []
    combos: list[str] = []


@app.post("/api/super/validate")
def super_validate(req: SuperValidateReq):
    """Static check of selection/combo expressions against the live operator list
    for their own scope — catches invented operators and wrong arity without
    spending a simulation."""
    def check(exprs, kind):
        val = _super_validator(kind)
        return {"report": val.report(exprs),
                "results": [{"expr": e, "ok": (r := val.validate(e)).ok,
                             "issues": [{"code": i.code, "message": i.message} for i in r.issues]}
                            for e in exprs]}
    return {"selection": check(req.selections, "SELECTION"),
            "combo": check(req.combos, "COMBO")}


# ---- selection preflight (how many alphas does each selection actually pick?) ----

class SelectionPreviewReq(BaseModel):
    selections: list[str]
    region: str = "USA"
    delay: int = 1
    instrument_type: str = "EQUITY"
    selection_limit: int = 1000
    selection_handling: str = "POSITIVE"
    min_count: int = SUPER_MIN_COMPONENTS


@app.post("/api/super/selection/preview")
def selection_preview(req: SelectionPreviewReq):
    """Count the alphas each selection expression would pick, via run_selection.

    This is the single most valuable step in the SuperAlpha flow: a selection that
    matches fewer than 10 alphas cannot become a SuperAlpha, and finding that out
    from a failed simulation is expensive. run_selection sleeps ~2s per call, so
    this runs as a cancellable job with per-selection progress.
    """
    def task(progress, should_cancel):
        s = _require_session()
        sels = [e.strip() for e in req.selections if e.strip()]
        if not sels:
            raise RuntimeError("No selection expressions given.")
        val = _super_validator("SELECTION")
        valid, rejected = val.partition(sels)
        progress(total=len(valid),
                 message=f"checking {len(valid)} selection(s)"
                         + (f" · {len(rejected)} rejected by validator" if rejected else ""),
                 log=f"validated {len(sels)} selection(s) → {len(valid)} valid, {len(rejected)} rejected")
        for e, issues in rejected[:20]:
            progress(log=f"  rejected: {e[:90]} [{', '.join(i.code for i in issues)}]")

        rows = []
        for i, sel in enumerate(valid):
            if should_cancel():
                progress(log="STOP requested — returning the counts gathered so far")
                break
            data = ace.construct_selection_expression(
                sel, instrument_type=req.instrument_type, region=req.region, delay=req.delay,
                selection_limit=req.selection_limit, selection_handling=req.selection_handling)
            try:
                res = ace.run_selection(s, data)
                count, msg = res.get("selected_alphas_count"), res.get("message") or ""
            except Exception as e:  # noqa: BLE001 — one bad selection must not kill the sweep
                count, msg = None, f"error: {str(e).splitlines()[0][:140]}"
            usable = isinstance(count, int) and count >= req.min_count
            rows.append({"selection": sel, "count": count, "message": msg, "usable": usable})
            progress(done=i + 1,
                     message=f"{i + 1}/{len(valid)} checked · "
                             f"{sum(1 for r in rows if r['usable'])} usable",
                     log=f"{count if count is not None else '?'} alphas · {sel[:80]}"
                         + (f" — {msg[:60]}" if msg else ""))

        rows.sort(key=lambda r: -(r["count"] or 0))
        usable = [r for r in rows if r["usable"]]
        progress(log=f"finished: {len(usable)}/{len(rows)} selection(s) match ≥{req.min_count} alphas")
        return {"checked": len(rows), "usable": len(usable), "min_count": req.min_count,
                "rejected": [{"expr": e, "issues": [i.code for i in iss]} for e, iss in rejected],
                "results": rows}

    return {"job_id": jobs.submit("selection", task)}


# ---- LLM suggestion of selections / combos ----------------------------------

_SUPER_RULES = (
    "- Use ONLY the operators listed above, each STRICTLY per its signature (right number of args).\n"
    "- These are NOT FastExpr alpha expressions: they do NOT reference datafields, and vec_*/ts_* "
    "alpha operators do not apply unless they appear in the operator list above.\n"
)


def _scoped_ops_df(scope: str):
    """The operator DataFrame narrowed to one scope (REGULAR / SELECTION / COMBO),
    falling back to the full list when the account's operator table has no `scope`
    column or no rows for that scope."""
    ops = _operators_df()
    if "scope" in ops.columns and (ops["scope"] == scope).any():
        return ops[ops["scope"] == scope]
    return ops


def _selection_prompt(req, categories):
    import wqb_llm
    op_summary = wqb_llm._build_operator_summary(_scoped_ops_df("SELECTION"))
    cats = ", ".join(categories) if categories else "(unknown — do not filter on category)"
    own_rule = (
        "EVERY selection MUST begin with the bare token `own &&` so that ONLY the user's own alphas are "
        "selected — e.g. own && turnover < 0.2 && sharpe > 1. `own` takes no arguments and no comparison; "
        "it is written on its own as a condition.\n"
        if req.own else "")
    return (
        "You are writing SELECTION expressions for a WorldQuant BRAIN SuperAlpha. A selection expression "
        "filters the user's EXISTING alpha pool down to the components a SuperAlpha will combine. It is a "
        "boolean expression over ALPHA ATTRIBUTES — not over datafields.\n\n"
        f"Market context: region {req.region}, delay {req.delay}, {req.instrument_type}.\n"
        f"Available data categories for this region: {cats}.\n"
        # Spelling out the exact syntax per attribute — and naming the plausible
        # ones BRAIN rejects — is what stops the model reaching for `sharpe`.
        "The ONLY attributes that exist, with the syntax each one takes:\n"
        + "".join(f"  {k} — {u}\n" for k, u in V.SELECTION_VARIABLES.items())
        + "These do NOT exist and will be rejected by the platform, however natural they look: "
        + ", ".join(V.SELECTION_NON_VARIABLES)
        + ". There is NO way to filter on an alpha's performance (sharpe, fitness, returns) "
          "in a selection expression — do not try.\n\n"
        f"Propose {req.n} DIVERSE selection expressions.\n"
        + own_rule +
        f"CRITICAL: a SuperAlpha needs AT LEAST {SUPER_MIN_COMPONENTS} component alphas, so each selection "
        "must be BROAD enough to match a reasonable number of alphas — do not over-constrain. Prefer two or "
        "three conditions, not six.\n"
        "Each selection must slice the pool along a DIFFERENT axis: data category, turnover band, "
        "complexity (datafield_count / operator_count), out-of-sample age (os_start_date), quality "
        "(sharpe / fitness), or neutralization. No two may be near-duplicates.\n"
        "Syntax: conditions joined with && ; string values in DOUBLE quotes "
        '(e.g. in(datacategories, "news"), os_start_date > "2020-01-01"); numeric comparisons bare '
        "(turnover >= 0.3, datafield_count <= 3).\n"
        + _SUPER_RULES +
        f"\n=== AVAILABLE SELECTION OPERATORS ===\n{op_summary}\n\n"
        "Return ONLY a JSON array of selection expression strings."
    )


def _combo_prompt(req):
    import wqb_llm
    op_summary = wqb_llm._build_operator_summary(_scoped_ops_df("COMBO"))
    return (
        "You are writing COMBO expressions for a WorldQuant BRAIN SuperAlpha. A combo expression decides "
        "HOW the selected component alphas are WEIGHTED when combined. It is evaluated per component alpha; "
        "the value it returns is that alpha's weight.\n\n"
        f"Propose {req.n} DIVERSE combo expressions.\n"
        "Reference forms:\n"
        "  1                                                  — equal weight\n"
        "  stats = generate_stats(alpha); ts_ir(stats.returns, 500)   — weight by information ratio "
        "over the last 500 trading days\n"
        "`alpha` is the component alpha; `generate_stats(alpha)` returns a stats object whose members "
        "(.returns, .pnl, .sharpe, .turnover) you can read with a dot. Several statements may be chained "
        "with `;`, the LAST one being the weight.\n"
        "Span DIFFERENT weighting ideologies: equal weight, risk/volatility weighting, "
        "performance weighting over various horizons, drawdown- or turnover-aware weighting.\n"
        + _SUPER_RULES +
        f"\n=== AVAILABLE COMBO OPERATORS ===\n{op_summary}\n\n"
        "Return ONLY a JSON array of combo expression strings."
    )


class SuperSuggestReq(BaseModel):
    kind: str = "selection"          # selection | combo
    region: str = "USA"
    delay: int = 1
    instrument_type: str = "EQUITY"
    universe: str = "TOP3000"
    n: int = 8
    own: bool = True             # restrict selections to the user's own alphas


@app.post("/api/super/suggest")
def super_suggest(req: SuperSuggestReq):
    """LLM-written selection or combo expressions, validated against the live
    operator list for that scope before being returned (same discipline the
    REGULAR generator is held to)."""
    kind = (req.kind or "selection").lower()
    if kind not in ("selection", "combo"):
        raise HTTPException(400, "kind must be 'selection' or 'combo'")

    def task(progress, should_cancel):
        import llm_providers as L
        chain = L.default_chain(keymgr.get_preferred())
        if not chain:
            raise RuntimeError("No LLM providers set up. Add an API key in Settings "
                               "(Claude, Gemini, OpenAI, DeepSeek, Groq, or Hugging Face).")
        progress(message=f"providers: {', '.join(p.name for p in chain)}")
        if kind == "selection":
            # Ground the model in the categories that actually exist for this region.
            cats = []
            try:
                s = _require_session()
                df = _brain_call("datasets", ace.get_datasets, s, instrument_type=req.instrument_type,
                                 region=req.region, delay=req.delay, universe=req.universe)
                if "category_id" in df.columns:
                    cats = sorted({str(c) for c in df["category_id"].dropna()})
            except Exception:  # noqa: BLE001 — suggestion still works without them
                pass
            progress(message="writing selection expressions…")
            meta = _selection_prompt(req, cats)
        else:
            progress(message="writing combo expressions…")
            meta = _combo_prompt(req)

        res = L.MultiLLM(chain).generate_list(meta, n=req.n)
        exprs = [e.strip() for e in res.expressions if e.strip()]
        if kind == "selection" and req.own:
            # Belt and braces: the prompt demands `own &&`, but a model that drops it
            # would silently select from the WHOLE platform's alphas instead of the
            # user's, so it is enforced here rather than trusted.
            exprs = [e if _HAS_OWN.search(e) else f"own && {e}" for e in exprs]
        val = _super_validator(kind.upper())
        valid, rejected = val.partition(exprs)
        progress(log=f"{len(valid)} valid, {len(rejected)} rejected by the {kind} validator")
        return {"kind": kind, "expressions": valid,
                "rejected": [{"expr": e, "issues": [i.code for i in iss]} for e, iss in rejected],
                "provider": res.provider, "model": res.model}

    return {"job_id": jobs.submit("super_suggest", task)}


# ---- super simulation -------------------------------------------------------

class SuperSimulateReq(BaseModel):
    selections: list[str]
    combos: list[str] = ["1"]
    region: str = "USA"
    # Like the REGULAR path, SuperAlphas sweep several universes AND neutralizations:
    # every selection × combo × universe × neutralization becomes one SuperAlpha.
    # `universe`/`neutralization` (singular) are kept as fallbacks for older callers.
    universes: list[str] = ["TOP3000"]
    neutralizations: list[str] = ["FAST"]
    universe: str = "TOP3000"
    neutralization: str = "FAST"
    delay: int = 1
    instrument_type: str = "EQUITY"
    decay: int = 10
    truncation: float = 0.08
    pasteurization: str = "ON"
    unit_handling: str = "VERIFY"
    nan_handling: str = "OFF"
    max_trade: str = "OFF"
    test_period: str = "P0Y"
    visualization: bool = False
    selection_limit: int = 1000
    selection_handling: str = "POSITIVE"
    concurrency: int = SUPER_MAX_CONCURRENCY
    # SuperAlphas are only tagged/coloured when |fitness| exceeds this — 5 by
    # default, so only genuinely strong SuperAlphas are marked on the platform.
    tag_winners_above: float = 5.0
    min_sharpe: float = 1.58
    min_abs_fitness: float = 1.0
    max_turnover: float = 0.70
    get_pnl: bool = False
    get_stats: bool = False
    check_self_corr: bool = False
    check_prod_corr: bool = False
    check_submission: bool = False


@app.post("/api/super/simulate")
def super_simulate(req: SuperSimulateReq):
    """Simulate selection × combo as SuperAlphas.

    Unlike /api/simulate this never batches: the platform forbids multi-simulation
    for SUPER, so each config goes through simulate_single_alpha, capped at 3
    concurrent. Everything else mirrors the REGULAR path — validate, dedup against
    the store, stream progress, and keep only promising results.
    """
    def task(progress, should_cancel):
        from functools import partial
        from multiprocessing.pool import ThreadPool
        import multiprocessing

        s = _require_session()
        sel_val, combo_val = _super_validator("SELECTION"), _super_validator("COMBO")
        sels = [e.strip() for e in req.selections if e.strip()]
        combos = [e.strip() for e in req.combos if e.strip()] or ["1"]
        good_sel, bad_sel = sel_val.partition(sels)
        good_combo, bad_combo = combo_val.partition(combos)
        for e, issues in (bad_sel + bad_combo)[:20]:
            progress(log=f"  rejected: {e[:90]} [{', '.join(i.code for i in issues)}]")
        def _why(rejected):
            """The validator's own messages — far more actionable than 'invalid'."""
            seen, out = set(), []
            for _e, issues in rejected:
                for i in issues:
                    if i.message not in seen:
                        seen.add(i.message)
                        out.append(i.message)
            return " ".join(out[:3])

        if not good_sel:
            raise RuntimeError("No valid selection expression. " + (_why(bad_sel) or
                               "Check the Selection box (and run Count selections first)."))
        if not good_combo:
            raise RuntimeError("No valid combo expression. " + (_why(bad_combo) or
                               "'1' (equal weight) always works."))
        universes = [u for u in (req.universes or []) if u] or [req.universe]
        neutralizations = [n for n in (req.neutralizations or []) if n] or [req.neutralization]
        progress(message=f"{len(good_sel)} selection(s) × {len(good_combo)} combo(s) × "
                         f"{len(universes)} universe(s) × {len(neutralizations)} neutralization(s) "
                         f"· {len(bad_sel) + len(bad_combo)} rejected")

        alpha_list = [
            ace.generate_alpha(
                alpha_type="SUPER", selection=sel, combo=combo,
                region=req.region, universe=u, delay=req.delay,
                decay=req.decay, neutralization=n, truncation=req.truncation,
                pasteurization=req.pasteurization, test_period=req.test_period,
                unit_handling=req.unit_handling, nan_handling=req.nan_handling,
                max_trade=req.max_trade, visualization=req.visualization,
                selection_limit=req.selection_limit, selection_handling=req.selection_handling,
            )
            for sel in good_sel for combo in good_combo
            for u in universes for n in neutralizations
        ]
        # SUPER never dedups. A SuperAlpha is cheap to iterate and the whole point of
        # the tab is to try the same selection under new combos/settings and re-run it
        # freely — silently skipping a config because an identical one ran before (which
        # is what filter_new did) made the Run button look broken. Every valid config is
        # always simulated; results are still recorded so Results/insights stay populated.
        fresh = alpha_list

        # Hard cap at 3: BRAIN errors on more concurrent SUPER simulations.
        conc = max(1, min(SUPER_MAX_CONCURRENCY, req.concurrency))
        progress(total=len(fresh),
                 message=f"{len(fresh)} SuperAlpha(s) · concurrency {conc} (no multi-simulation for SUPER)",
                 log=f"{len(alpha_list)} configs, {len(fresh)} fresh (rest deduped) → "
                     f"single simulations, concurrency {conc}, region {req.region}")

        flat, done, cancelled, errors = [], 0, False, []
        with ThreadPool(conc) as pool:
            it = pool.imap_unordered(partial(_simulate_super_one, s), fresh)
            while True:
                if should_cancel():
                    cancelled = True
                    progress(log="STOP requested — terminating remaining simulations")
                    pool.terminate()
                    break
                try:
                    res = it.next(timeout=1)
                except StopIteration:
                    break
                except multiprocessing.TimeoutError:
                    continue
                except Exception as e:  # noqa: BLE001 — one failure must not sink the run
                    msg = str(e).strip().splitlines()[0][:180] if str(e).strip() else type(e).__name__
                    if msg not in errors:
                        errors.append(msg)
                    progress(log=f"SIM ERROR: {msg}")
                    continue
                flat.append(res)
                done += 1
                aid, why = res.get("alpha_id"), res.get("error")
                if why and why not in errors:
                    errors.append(why)
                progress(done=done, log=f"{done}/{len(fresh)} · "
                                        f"{'alpha ' + aid if aid else 'FAILED — ' + (why or 'no reason given')}")

        ok = [x for x in flat if x.get("alpha_id")]
        failed = [x for x in flat if not x.get("alpha_id")]

        def _base(**extra):
            out = {"configs": len(alpha_list), "simulated": len(ok), "failed": len(failed),
                   "rejected": len(bad_sel) + len(bad_combo), "concurrency": conc,
                   "cancelled": cancelled, "errors": errors[:20],
                   # Failed configs are returned so the UI can offer a one-click retry,
                   # which is the notebook's failed_super_alpha_list step.
                   "failed_configs": [{"selection": c["simulate_data"].get("selection"),
                                       "combo": c["simulate_data"].get("combo"),
                                       "error": c.get("error")} for c in failed]}
            out.update(extra)
            return out

        if not ok:
            progress(log=f"no SuperAlpha completed ({len(failed)} failed)")
            return _json_safe(_base(winners=0, kept=0, results=[]))

        sim_cfg = {"get_pnl": req.get_pnl, "get_stats": req.get_stats,
                   "check_submission": req.check_submission,
                   "check_self_corr": req.check_self_corr, "check_prod_corr": req.check_prod_corr}
        progress(message=f"fetching stats for {len(ok)} SuperAlpha(s)…",
                 log=f"{'stopped — ' if cancelled else ''}fetching stats for {len(ok)} SuperAlpha(s)")

        def fetch_stats(x):
            try:
                return ace.get_specified_alpha_stats(s, x["alpha_id"], x["simulate_data"], **sim_cfg)
            except Exception:  # noqa: BLE001
                return {"alpha_id": x.get("alpha_id"), "simulate_data": x.get("simulate_data"),
                        "is_stats": None, "pnl": None, "stats": None, "is_tests": None,
                        "train": None, "test": None}

        stats_list = []
        with ThreadPool(3) as pool:
            for r in pool.imap(fetch_stats, ok):
                stats_list.append(r)
        result = ace._delete_duplicates_from_result(stats_list)

        def _num(v):
            return None if (isinstance(v, float) and (math.isnan(v) or math.isinf(v))) else v

        rows, winners, kept = [], 0, 0
        for r in result:
            aid = r.get("alpha_id")
            cfg = r.get("simulate_data", {}) or {}
            stats = r.get("is_stats")
            settings = cfg.get("settings", {}) if isinstance(cfg.get("settings"), dict) else {}
            fitness = sharpe = turnover = None
            row = {"alpha_id": aid, "selection": cfg.get("selection"), "combo": cfg.get("combo"),
                   "universe": settings.get("universe"), "neutralization": settings.get("neutralization"),
                   "expr": store_mod.display_expr(cfg)}
            if isinstance(stats, pd.DataFrame) and not stats.empty:
                d = stats.iloc[0].to_dict()
                fitness, sharpe, turnover = _num(d.get("fitness")), _num(d.get("sharpe")), _num(d.get("turnover"))
                for k in ("fitness", "sharpe", "turnover", "returns"):
                    if k in d:
                        row[k] = _num(d[k])
            # IS test failures matter more for SuperAlphas than for regular alphas
            # (notebook §6 filters on them before check_submission), so surface the count.
            tests = r.get("is_tests")
            if isinstance(tests, pd.DataFrame) and not tests.empty and "result" in tests.columns:
                row["tests_failed"] = int((tests["result"] == "FAIL").sum())

            turn_ok = True
            if turnover is not None:
                t = abs(turnover)
                turn_ok = (t / 100.0 if t > 1.5 else t) < req.max_turnover
            promising = (fitness is not None and sharpe is not None
                         and abs(fitness) >= req.min_abs_fitness
                         and abs(sharpe) >= req.min_sharpe and turn_ok)
            if not promising:
                continue
            store.save_result(aid, cfg, passed=True, fitness=fitness, n_ops=None, region=req.region)
            kept += 1
            if aid and abs(fitness) >= req.tag_winners_above:
                try:
                    ace.set_alpha_properties(s, aid, color="GREEN", tags=["ace_winner", "ace_super"])
                    winners += 1
                except Exception:  # noqa: BLE001
                    pass
            rows.append(row)

        rows.sort(key=lambda x: -abs(x.get("fitness") or 0))
        progress(log=f"finished: {len(ok)} simulated · {len(failed)} failed · {kept} promising · "
                     f"{winners} tagged")
        return _json_safe(_base(winners=winners, kept=kept, results=rows))

    return {"job_id": jobs.submit("super", task)}
