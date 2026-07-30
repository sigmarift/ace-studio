"""Strategy Atlas — LLM exploration of the strategy space per data category.

Never hardcodes strategies: for a category/region it asks the model to explore, seeded by
the device so two users get DIFFERENT strategy sets. Each strategy carries a thesis and a
concrete way to build it, and can be pushed to the Research Lab or Generation.
"""

from __future__ import annotations

from app.brain import engine  # noqa: F401 — loads the vendored engine
from app.core.device import device_seed
from app.knowledge import service as knowledge

import llm_providers as L  # noqa: E402
import keys as keymgr       # noqa: E402

DELIM = "|||"


def explore(category: str, region: str, delay: int, instrument: str, n: int, progress) -> dict:
    chain = L.default_chain(keymgr.get_preferred())
    if not chain:
        raise RuntimeError("No LLM providers set up. Add an API key in Settings.")
    seed = device_seed()
    d0 = ("For delay 0, weight strategies whose edge is a strong risk-adjusted return (Sharpe).\n"
          if str(delay) == "0" else "")

    # Explore across ALL datasets catalogued in this category, not a single one.
    ds = knowledge.datasets_in_category(category, region)
    if ds:
        ds_block = "\n".join(f"  - {d['name'] or d['id']}: {(d['description'] or '')[:80]}" for d in ds[:120])
        ds_rule = (f"This category has {len(ds)} datasets (listed below). Explore the WHOLE category: your "
                   "strategies must COLLECTIVELY draw on the range of these datasets, not just the obvious "
                   "one, and each should say which dataset(s) it uses.\n"
                   f"=== DATASETS IN {category.upper()} ===\n{ds_block}\n")
    else:
        ds_rule = "No datasets are catalogued for this category yet — reason from the category name.\n"

    meta = (
        "You are a quant strategist mapping the strategy space for a WorldQuant BRAIN data category.\n"
        f"Category: {category}. Region: {region}, delay {delay}, {instrument}.\n"
        f"Exploration seed: {seed} — let it push you toward LESS obvious, more varied angles than the "
        "textbook ones; be original.\n" + d0 + ds_rule +
        f"Propose {n} DISTINCT strategy archetypes for this category and region. Each must exploit a "
        "DIFFERENT market mechanism and consider what actually drives THIS region (liquidity, "
        "microstructure, how information diffuses). Avoid overfitting-prone combinations.\n"
        f"Return ONLY a JSON array of {n} strings, each in this exact form:\n"
        f"  name {DELIM} economic thesis (why it predicts returns, region-aware) {DELIM} how to build it "
        "(which dataset(s)/datafields/operators to use, at a high level)\n")
    progress(message=f"exploring {category} across {len(ds)} dataset(s)…")
    res = L.MultiLLM(chain).generate_list(meta, n=n)
    strategies = []
    for s in res.expressions:
        parts = [p.strip() for p in str(s).split(DELIM)]
        strategies.append({"name": parts[0] if parts else str(s),
                           "thesis": parts[1] if len(parts) > 1 else "",
                           "build": parts[2] if len(parts) > 2 else ""})
    return {"category": category, "region": region, "strategies": strategies,
            "datasets_explored": len(ds), "provider": res.provider, "model": res.model}
