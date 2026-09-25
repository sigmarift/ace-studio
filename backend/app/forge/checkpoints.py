"""AutoPilot checkpoints reuse the durable optimizer-run store in both editions."""
import json
import time
import uuid
from sqlalchemy import select
from app.db.base import SessionLocal
from app.db.models import OptimizerRun


def create(request):
    identity = "ap_" + uuid.uuid4().hex
    save(identity, {"request": request, "status": "ready", "rows": [], "stages": {}, "spent": 0})
    return identity


def save(identity, state):
    with SessionLocal() as db:
        row = db.scalar(select(OptimizerRun).where(OptimizerRun.public_id == identity))
        if row is None:
            row = OptimizerRun(public_id=identity, strategy="autopilot", version="2")
            db.add(row)
        row.state_json = json.dumps(state, default=str, allow_nan=False)
        row.status = state.get("status", "running")
        row.seed = state.get("request", {}).get("seed", 731)
        row.budget = state.get("configuration_budget", 0)
        row.spent = state.get("spent", 0)
        row.updated_at = time.time()
        db.commit()


def load(identity):
    with SessionLocal() as db:
        row = db.scalar(select(OptimizerRun).where(OptimizerRun.public_id == identity,
                                                 OptimizerRun.strategy == "autopilot"))
        if not row:
            raise ValueError("AutoPilot experiment not found")
        return json.loads(row.state_json)


def recent(limit=20):
    with SessionLocal() as db:
        rows = db.scalars(select(OptimizerRun).where(OptimizerRun.strategy == "autopilot")
                          .order_by(OptimizerRun.id.desc()).limit(limit)).all()
        return [{"id": r.public_id, "status": r.status, "spent": r.spent, "budget": r.budget,
                 "seed": r.seed, "updated_at": r.updated_at,
                 "request": json.loads(r.state_json).get("request", {})} for r in rows]


def priors(arms, scope):
    priors = {a: {"success": 1., "failure": 1., "pulls": 0} for a in arms}
    with SessionLocal() as db:
        runs = db.scalars(select(OptimizerRun).where(OptimizerRun.strategy == "autopilot",
                    OptimizerRun.status == "done").order_by(OptimizerRun.id.desc()).limit(40)).all()
        for run in runs:
            s = json.loads(run.state_json)
            if s.get("scope") != scope:
                continue
            # Baseline-only outcomes: alternative settings must not bias generator priors.
            for row in s.get("rows", []):
                arm = s.get("sources", {}).get(row.get("expr"))
                if row.get("stage") != "baseline" or arm not in priors:
                    continue
                p = priors[arm]; p["pulls"] += 1
                p["success" if row.get("passed") else "failure"] += 1
    return priors
