"""Market Transfer Lab: exact shared datasets and fields across regions or delays."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.brain import engine
from app.catalog import service as catalog
from app.core.jobs import jobs
from app.db.base import SessionLocal
from app.db import models as M

PREFIX = "/api/regions"
router = APIRouter()


class TransferContext(BaseModel):
    region: str
    delay: int
    universe: str = ""


class CommonReq(BaseModel):
    instrument: str = "EQUITY"
    contexts: list[TransferContext] = Field(min_length=2, max_length=8)
    dataset_ids: list[str] = []
    stage: str = "datasets"  # datasets | fields


def _common_research(req: CommonReq, progress, should_cancel):
    """Fetch and persist each requested context, then return only exact shared IDs."""
    contexts, dataset_maps, field_maps = [], [], []
    for i, raw in enumerate(req.contexts):
        if should_cancel(): break
        region, delay, universe = engine.valid_combo(req.instrument, raw.region, raw.delay, raw.universe or "TOP3000")
        ctx = {"region": region, "delay": delay, "universe": universe}
        contexts.append(ctx)
        progress(total=len(req.contexts), done=i, message=f"datasets · {region} D{delay} · {universe}")
        rows = engine.get_datasets(region=region, universe=universe, delay=delay, instrument_type=req.instrument)
        catalog.ingest_datasets(req.instrument, region, delay, universe, rows)
        dataset_maps.append({str(x.get("id")): x for x in rows if x.get("id")})
        if req.stage == "fields":
            chosen = [x for x in req.dataset_ids if x in dataset_maps[-1]]
            if not chosen: raise RuntimeError(f"None of the selected datasets exists in {region} D{delay}.")
            progress(total=len(req.contexts), done=i, message=f"fields · {region} D{delay} · {universe}")
            df, _ = engine.fetch_fields(chosen, region=region, universe=universe, delay=delay,
                                        instrument_type=req.instrument, data_type="ALL", search="")
            cols = [c for c in ("id", "description", "type", "alphaCount", "dateCoverage", "coverage",
                                "is_virgin", "dataset_id", "startDate", "endDate", "lastUpdated", "frequency") if df is not None and c in df.columns]
            field_rows = engine._json_safe(df[cols].to_dict(orient="records")) if df is not None and not df.empty else []
            by_ds = {}
            for row in field_rows:
                did = str(row.get("dataset_id") or (chosen[0] if len(chosen) == 1 else ""))
                row["dataset_id"] = did; row["prefix"] = str(row.get("id", "")).split("_", 1)[0].lower()
                by_ds.setdefault(did, []).append(row)
            for did, values in by_ds.items(): catalog.ingest_fields(req.instrument, region, delay, universe, did, values)
            field_maps.append({str(x.get("id")): x for x in field_rows if x.get("id")})
        progress(total=len(req.contexts), done=i + 1)
    if len(contexts) != len(req.contexts): return {"cancelled": True, "contexts": contexts}
    common_ds = set.intersection(*(set(x) for x in dataset_maps)) if dataset_maps else set()
    datasets = [{**dataset_maps[0][did], "available_in": contexts} for did in sorted(common_ds)]
    result = {"contexts": contexts, "datasets": datasets, "dataset_count": len(datasets)}
    if req.stage == "fields":
        common_fields = set.intersection(*(set(x) for x in field_maps)) if field_maps else set()
        result["fields"] = [{**field_maps[0][fid], "available_in": contexts} for fid in sorted(common_fields)]
        result["field_count"] = len(common_fields)
    return result


@router.post("/common/start")
def common_start(req: CommonReq):
    if req.stage not in {"datasets", "fields"}: raise HTTPException(400, "stage must be datasets or fields")
    return {"job_id": jobs.submit("market-transfer", lambda progress, should_cancel: _common_research(req, progress, should_cancel))}


@router.get("/jobs/{job_id}")
def common_job(job_id: str):
    job = jobs.get(job_id)
    if not job: raise HTTPException(404, "no such job")
    return job

# Light, hand-written market notes so the atlas is useful even before an LLM pass. These
# are guidance, not hard rules — research should still reason from the data.
NOTES = {
    "USA": "Deep, liquid large-cap market; rich fundamental & news coverage; delay-1 is the norm, delay-0 is competitive and Sharpe-driven.",
    "GLB": "Global cross-section; strong for breadth and regionally-neutral ideas; watch currency and coverage differences.",
    "EUR": "Fragmented across exchanges/currencies; sector rotation and cross-listing effects matter; liquidity thinner than USA.",
    "ASI": "Asia ex-Japan; retail-heavy flow, faster reversals, microstructure and liquidity gating are important.",
    "CHN": "China A-shares; strong retail participation and momentum/reversal regimes; policy and liquidity sensitive.",
    "JPN": "Deep, developed market; sector and value/quality effects; disciplined risk model.",
    "KOR": "Liquid but retail-driven; fast information diffusion and reversals.",
    "IND": "Growing, retail-heavy; liquidity concentrated in large caps; momentum and event effects.",
    "HKG": "Cross-listing with China exposure; liquidity varies; sensitive to flows.",
    "TWN": "Tech-heavy, export-sensitive; liquidity concentrated; momentum regimes.",
    "AMR": "Americas ex-USA; thinner coverage; be careful with breadth and data availability.",
    "MEA": "Middle East / Africa; thinner liquidity and coverage; favour robust, simple signals.",
}


@router.get("/info")
def info():
    opts = engine.get_options().get("records", [])
    # region -> {delays, universes, neutralizations}
    reg: dict = {}
    for r in opts:
        e = reg.setdefault(r["region"], {"delays": set(), "universes": set(), "neutralizations": set()})
        e["delays"].add(r["delay"])
        e["universes"].update(r.get("universes", []))
        e["neutralizations"].update(r.get("neutralizations", []))

    with SessionLocal() as db:
        ds = dict(db.execute(select(M.Dataset.region, func.count()).group_by(M.Dataset.region)).all())
        fl = dict(db.execute(select(M.Field.region, func.count()).group_by(M.Field.region)).all())
        # cross-region concepts a region shares (by shared dataset id) with others
        by_id = db.execute(
            select(M.Dataset.dataset_id, func.count(func.distinct(M.Dataset.region)).label("n"))
            .group_by(M.Dataset.dataset_id)).all()
        shared_ids = {d for d, n in by_id if n > 1}
        region_shared: dict = {}
        if shared_ids:
            rows = db.execute(select(M.Dataset.region, M.Dataset.dataset_id).distinct()).all()
            for region_name, did in rows:
                if did in shared_ids:
                    region_shared[region_name] = region_shared.get(region_name, 0) + 1

    out = []
    for name, e in sorted(reg.items()):
        out.append({
            "region": name,
            "delays": sorted(e["delays"]),
            "universes": sorted(e["universes"]),
            "neutralizations": sorted(e["neutralizations"]),
            "datasets_known": int(ds.get(name, 0)),
            "fields_known": int(fl.get(name, 0)),
            "cross_region_datasets": int(region_shared.get(name, 0)),
            "delay0": 0 in e["delays"],
            "note": NOTES.get(name, "Reason from the data: check coverage, liquidity and delay conventions for this region."),
        })
    return {"regions": out}
