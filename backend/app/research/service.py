"""Research engine.

An LLM research step that is deliberately SEPARATE from generation: the user researches a
category / datasets / region (optionally attaching a research paper), gets structured
hypotheses grounded in the exact fields provided, and only then pushes chosen ideas to
generation or templates. It reuses the studio's provider stack (llm_providers, keys) via
the brain adapter's sys.path, so no LLM code is duplicated.

Output is requested as a JSON array of delimited strings
    idea ||| mechanism ||| expected sign ||| horizon ||| candidate FastExpr
which `extract_list` returns cleanly, and we parse into structured hypotheses. This keeps
one LLM call and avoids relying on nested-object parsing.
"""

from __future__ import annotations

import json

from app.brain import engine  # noqa: F401  — ensures studio/ is importable

import llm_providers as L  # noqa: E402
import keys as keymgr       # noqa: E402

DELIM = "|||"


def providers() -> dict:
    preferred = keymgr.get_preferred()
    return {"available": [p.name for p in L.all_available()],
            "preferred": preferred,
            "used": [p.name for p in L.default_chain(preferred)]}


def _field_summary(fields: list, max_fields: int = 40) -> str:
    lines = []
    for f in fields[:max_fields]:
        t = str(f.get("type", "MATRIX")).upper()
        desc = str(f.get("description", ""))[:70]
        tag = "VECTOR" if t == "VECTOR" else "MATRIX"
        lines.append(f"  [{tag}] {f.get('id')}: {desc}")
    return "\n".join(lines) or "(no fields provided)"


def _prompt(category, region, delay, instrument, dataset_names, fields, goal, paper_text, n) -> str:
    paper_block = ""
    if paper_text:
        paper_block = ("\n=== RESEARCH PAPER EXCERPT (extract the economic mechanism; adapt it to the "
                       "datafields below — do NOT invent fields it mentions but you were not given) ===\n"
                       + paper_text[:6000] + "\n")
    goal_line = f"User goal: {goal}\n" if goal else ""
    return (
        "You are a quantitative researcher designing alpha ideas for the WorldQuant BRAIN platform.\n"
        f"Market context: region {region}, delay {delay}, {instrument}. "
        f"Data category: {category or 'unspecified'}. Datasets: {', '.join(dataset_names) or 'unspecified'}.\n"
        "Think about what actually drives THIS market and region (liquidity, microstructure, "
        "settlement/delay conventions, how information diffuses) and how the fields below capture it.\n"
        + (f"NOTE: delay {delay} — for delay 0, favour ideas whose edge is a strong risk-adjusted return "
           "(Sharpe), since delay-0 alphas are judged on Sharpe.\n" if str(delay) == "0" else "")
        + goal_line + paper_block +
        f"\nPropose {n} DISTINCT, testable hypotheses. Each must exploit a DIFFERENT economic mechanism and a "
        "DIFFERENT operator family; extract signal from the fields in varied ways (arithmetic, time-series, "
        "cross-sectional rank/zscore, group-relative, logical/conditional), not just one shape. Ground every "
        "hypothesis in the specific fields provided and in this region's characteristics.\n"
        "Do NOT use the bucket() operator or any vec_* operator in a candidate (VECTOR fields are reduced "
        "automatically by the system).\n\n"
        f"=== DATAFIELDS (type-tagged) ===\n{_field_summary(fields)}\n\n"
        f"Return ONLY a JSON array of {n} strings. Each string MUST use this exact delimited form:\n"
        f"  idea {DELIM} mechanism (why it predicts returns, region-aware) {DELIM} expected sign {DELIM} "
        f"horizon in days {DELIM} one candidate FastExpr using ONE datafield\n"
    )


def _parse(items: list) -> tuple[list, list]:
    hypotheses, expressions = [], []
    for s in items:
        parts = [p.strip() for p in str(s).split(DELIM)]
        if len(parts) >= 2:
            h = {"idea": parts[0], "mechanism": parts[1],
                 "sign": parts[2] if len(parts) > 2 else "",
                 "horizon": parts[3] if len(parts) > 3 else "",
                 "expression": parts[4] if len(parts) > 4 else ""}
            hypotheses.append(h)
            if h["expression"]:
                expressions.append(h["expression"])
        else:
            hypotheses.append({"idea": str(s), "mechanism": "", "sign": "", "horizon": "", "expression": ""})
    return hypotheses, expressions


def run_research(*, category, region, delay, instrument, dataset_names, fields, goal,
                 paper_text, n, progress) -> dict:
    chain = L.default_chain(keymgr.get_preferred())
    if not chain:
        raise RuntimeError("No LLM providers set up. Add an API key in Settings "
                           "(Claude, Gemini, OpenAI, DeepSeek, Groq, or Hugging Face).")
    progress(message=f"researching with {', '.join(p.name for p in chain)}…")
    meta = _prompt(category, region, delay, instrument, dataset_names, fields, goal, paper_text, n)
    res = L.MultiLLM(chain).generate_list(meta, n=n)
    hypotheses, expressions = _parse(res.expressions)
    progress(message=f"got {len(hypotheses)} hypotheses via {res.provider}")
    return {"hypotheses": hypotheses, "expressions": expressions,
            "provider": res.provider, "model": res.model}


# ── persistence ──────────────────────────────────────────────────────────────────────

def save_session(payload: dict) -> int:
    from app.db.base import SessionLocal
    from app.db import models as M
    with SessionLocal() as db:
        row = M.ResearchSession(
            category=payload.get("category", ""), region=payload.get("region", ""),
            delay=int(payload.get("delay", 1)), goal=payload.get("goal", ""),
            datasets_json=json.dumps(payload.get("dataset_names", [])),
            fields_json=json.dumps([f.get("id") for f in payload.get("fields", [])]),
            provider=payload.get("provider", ""), model=payload.get("model", ""),
            paper_name=payload.get("paper_name", ""),
            hypotheses_json=json.dumps(payload.get("hypotheses", [])),
            expressions_json=json.dumps(payload.get("expressions", [])),
            templates_json=json.dumps(payload.get("templates", [])))
        db.add(row)
        db.commit()
        return row.id


def list_sessions(limit: int = 30) -> list:
    from app.db.base import SessionLocal
    from app.db import models as M
    from sqlalchemy import select
    with SessionLocal() as db:
        rows = db.scalars(select(M.ResearchSession).order_by(M.ResearchSession.created_at.desc()).limit(limit)).all()
        out = []
        for r in rows:
            out.append({"id": r.id, "created_at": r.created_at, "category": r.category,
                        "region": r.region, "delay": r.delay, "goal": r.goal,
                        "provider": r.provider, "paper_name": r.paper_name,
                        "hypotheses": json.loads(r.hypotheses_json or "[]"),
                        "expressions": json.loads(r.expressions_json or "[]")})
        return out


def save_prompt(*, name, scope, category, region, body, dataset_names, research_id=0) -> int:
    from app.db.base import SessionLocal
    from app.db import models as M
    with SessionLocal() as db:
        row = M.Prompt(name=name, scope=scope, category=category, region=region, body=body,
                       datasets_json=json.dumps(dataset_names or []), source_research_id=research_id)
        db.add(row)
        db.commit()
        return row.id


def extract_pdf_text(data: bytes, pages: str = "") -> str:
    """Extract text from a PDF. `pages` is a 1-based spec like '1-3,5' (empty = whole doc)."""
    import io
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data))
    total = len(reader.pages)
    want = _page_set(pages, total)
    chunks = []
    for i in range(total):
        if want is None or (i + 1) in want:
            try:
                chunks.append(reader.pages[i].extract_text() or "")
            except Exception:
                pass
    return "\n".join(chunks).strip()


def _page_set(spec: str, total: int):
    spec = (spec or "").strip()
    if not spec:
        return None
    out = set()
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, _, b = part.partition("-")
            try:
                out.update(range(int(a), int(b) + 1))
            except ValueError:
                pass
        elif part.isdigit():
            out.add(int(part))
    return {p for p in out if 1 <= p <= total} or None
