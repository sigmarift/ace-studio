"""Overnight reliability: rolling batches, per-batch saving, shared BRAIN slots, finalist checks."""
import threading
import time

import pandas as pd

from tests.test_research_os_p8 import _wire_sim as _wire_base


def _wire_sim(monkeypatch, sim):
    _wire_base(monkeypatch, sim)
    monkeypatch.setattr(sim, "_valid_universes", lambda instrument, region, delay, universes, progress=None: universes)


def _run(sim, **overrides):
    kwargs = dict(expressions=[f"rank(field_{i})" for i in range(6)], region="USA", delay=1,
        universes=["TOP3000"], neutralizations=["INDUSTRY"], decay=4, truncation=.08, test_period="P0Y0M0D",
        pasteurization="ON", unit_handling="VERIFY", nan_handling="OFF", max_trade="OFF", visualization=False,
        concurrency=2, limit_of_multi=2, max_turnover=.7, min_sharpe=1.58, min_fitness=1.0, max_corr=.7, tag="",
        winner_tag="", winner_color="GREEN", tag_winners_above=2, check_submission=False, get_pnl=False, get_stats=False,
        adaptive_orchestration=False, progress=lambda **kw: None, should_cancel=lambda: False)
    kwargs.update(overrides)
    return sim.run_simulation(**kwargs)


def test_slow_batch_does_not_hold_back_the_next_batch(monkeypatch):
    """With waves, batch 3 waited for slow batch 1. With a rolling pool it starts as soon as batch 2 ends."""
    from app.simulation import service as sim
    _wire_sim(monkeypatch, sim)
    third_started = threading.Event(); waited = []

    def simulate_multi(_s, batch, **kw):
        exprs = [x["regular"] for x in batch]
        if "rank(field_0)" in exprs:
            waited.append(third_started.wait(timeout=5))
        if "rank(field_4)" in exprs:
            third_started.set()
        return [{"alpha_id": f"id-{e}", "simulate_data": x} for e, x in zip(exprs, batch)]
    monkeypatch.setattr(sim.ace, "simulate_multi_alpha", simulate_multi)
    out = _run(sim)
    assert waited == [True]
    assert out["fresh_simulated"] == 6


def test_results_are_saved_as_each_batch_finishes(monkeypatch):
    from app.simulation import service as sim
    _wire_sim(monkeypatch, sim)
    saved = []
    monkeypatch.setattr(sim.xrepo, "record_trial", lambda expr, *a, **k: saved.append(expr) or "trial")
    seen_at_submit = []

    def simulate_multi(_s, batch, **kw):
        seen_at_submit.append(len(saved))
        if seen_at_submit[-1] == 0 and len(seen_at_submit) > 1:
            time.sleep(.2)   # give the evidence worker time; the assertion below is what matters
        return [{"alpha_id": f"id-{x['regular']}", "simulate_data": x} for x in batch]
    monkeypatch.setattr(sim.ace, "simulate_multi_alpha", simulate_multi)
    out = _run(sim, concurrency=1)
    assert out["fresh_simulated"] == 6
    # By the time the last batch was submitted, earlier batches were already durable.
    assert seen_at_submit[-1] >= 2
    assert sorted(saved) == sorted(f"rank(field_{i})" for i in range(6))


def test_submission_check_runs_only_for_finalists(monkeypatch):
    from app.simulation import evidence

    class Resp:
        def __init__(self, data): self._d = data; self.headers = {}; self.status_code = 200
        def json(self): return self._d
        def raise_for_status(self): pass

    calls = []

    class Client:
        def __init__(self): self.headers = {}; self.cookies = {}; self.proxies = {}
        def get(self, url, timeout=None):
            calls.append(url)
            if url.endswith("/check"):
                return Resp({"is": {"checks": [{"name": "SELF_CORRELATION", "result": "PASS", "value": .2}]}})
            sharpe = 2.0 if "/alphas/good" in url else 0.3
            return Resp({"is": {"sharpe": sharpe, "fitness": 1.4, "checks": []}})
        def close(self): pass
    monkeypatch.setattr(evidence.requests, "Session", Client)

    class S:
        headers = {}; cookies = {}; auth = None; proxies = {}; trust_env = True; verify = True; cert = None
    finalist = lambda m: float(m.get("sharpe") or 0) >= 1.58 and float(m.get("fitness") or 0) >= 1.0
    good = evidence.fetch_evidence(S(), "good", {}, base_url="", check_submission=True, check_submission_if=finalist)
    weak = evidence.fetch_evidence(S(), "weak", {}, base_url="", check_submission=True, check_submission_if=finalist)
    assert good.get("submission_checked") is True
    assert weak.get("submission_checked") is False
    assert [c for c in calls if c.endswith("/check")] == ["/alphas/good/check"]


def test_brain_slots_are_shared_and_adapt():
    from app.simulation.slots import BrainSlots
    slots = BrainSlots(max_slots=2)
    assert slots.acquire() and slots.acquire()
    third = []
    t = threading.Thread(target=lambda: third.append(slots.acquire()))
    t.start(); time.sleep(.3)
    assert third == []                       # a third batch waits for a free slot
    slots.release(); t.join(timeout=2)
    assert third == [True]
    slots.release(); slots.release()
    slots.report_throttle()
    assert slots.limit == 1                  # throttling halves the shared limit
    for _ in range(3):
        slots.report_healthy()
    assert slots.limit == 2                  # healthy batches grow it back to the ceiling
    assert slots.acquire(should_cancel=lambda: True) is False


def test_judging_error_does_not_end_the_run(monkeypatch):
    from app.simulation import service as sim
    _wire_sim(monkeypatch, sim)

    class Boom:
        @property
        def empty(self): raise ValueError("malformed BRAIN response")
    monkeypatch.setattr("app.simulation.evidence.fetch_evidence", lambda _s, aid, data, **k: {
        "alpha_id": aid, "simulate_data": data,
        "is_stats": pd.DataFrame([{"sharpe": 1.8, "fitness": 1.2, "turnover": .1}]) if aid != "id-rank(field_1)" else Boom(),
        "is_tests": pd.DataFrame()})
    monkeypatch.setattr(sim.ace, "simulate_multi_alpha", lambda _s, batch, **kw: [
        {"alpha_id": f"id-{x['regular']}", "simulate_data": x} for x in batch])
    out = _run(sim)
    assert out["fresh_simulated"] == 5
    assert any("malformed" in e for e in out["errors"])


def test_bulk_leases_follow_single_lease_rules(monkeypatch, tmp_path):
    from tests.test_new_intelligence import sessions
    from app.experiment_core import repository as repo
    from app.db import models as M
    Session = sessions(tmp_path, "bulk-leases.db")
    monkeypatch.setattr(repo, "SessionLocal", Session)
    now = time.time()
    with Session() as db:
        db.add(M.EvaluationLease(fingerprint="held", owner_job_id="other-job", acquired_at=now, expires_at=now + 900))
        db.add(M.EvaluationLease(fingerprint="expired", owner_job_id="other-job", acquired_at=now, expires_at=now - 1))
        db.add(M.EvaluationLease(fingerprint="legacy", owner_job_id="sim_deadbeef", acquired_at=now, expires_at=now + 900))
        db.add(M.EvaluationLease(fingerprint="dead", owner_job_id="fedcba9876543210", acquired_at=now, expires_at=now + 900))
        db.commit()
    got = repo.acquire_leases(["new", "held", "expired", "legacy", "dead", "new"], "job-a", ttl_seconds=900)
    assert got == {"new", "expired", "legacy", "dead"}
    assert not repo.acquire_lease("new", "job-b", ttl_seconds=60)
    repo.release_leases(["new", "expired"], "job-a")
    assert repo.acquire_lease("new", "job-b", ttl_seconds=60)


def test_job_writer_coalesces_and_numbers_events(monkeypatch, tmp_path):
    from tests.test_new_intelligence import sessions
    from app.core.jobs import _JobWriter
    from app.db import models as M
    import app.db.base as base
    Session = sessions(tmp_path, "writer.db")
    monkeypatch.setattr(base, "SessionLocal", Session)
    with Session() as db:
        db.add(M.JobRun(id="j1", kind="simulate", status="running")); db.commit()
    w = _JobWriter(interval=0.05)
    threads = [threading.Thread(target=lambda i=i: [w.put("j1", {"done": i * 10 + k, "message": "m"},
                                                          ("info", "progress", "{}")) for k in range(10)])
               for i in range(5)]
    for t in threads: t.start()
    for t in threads: t.join()
    w.put("j1", {"status": "done"}, ("info", "done", "{}"))
    assert w.flush(timeout=5)
    with Session() as db:
        seqs = [e.seq for e in db.query(M.JobEvent).filter_by(job_id="j1").order_by(M.JobEvent.seq)]
        row = db.get(M.JobRun, "j1")
    assert seqs == list(range(1, 52))
    assert row.status == "done"


def test_overnight_plan_orders_by_history_and_skips_failed_repeats():
    from app.simulation import overnight
    history = ([("rank(ts_delta(close, 5))", 1.6, False)] * 6 +          # close/ts_delta work well here
               [("rank(volume)", 0.1, False), ("rank(volume)", 0.2, False)] +   # tried twice, never worked
               [("rank(ts_mean(vwap, 3))", 0.3, False)] * 6)
    p = overnight.plan(["rank(vwap)", "rank(ts_delta(close, 20))", "rank(volume)", "rank(ts_delta(close, 20))"],
                       "USA", 1, history=history, submitted=set())
    assert p["ordered"][0] == "rank(ts_delta(close, 20))"     # most promising first
    assert "rank(volume)" not in p["ordered"]
    assert p["skipped"][0]["expression"] == "rank(volume)"     # listed, never silently dropped
    assert overnight.skeleton("ts_mean(x, 5)") == overnight.skeleton("ts_mean(x,20)")
    assert overnight.skeleton("ts_mean(fnd6_x1, 5)") != overnight.skeleton("ts_mean(fnd6_x2, 5)")


def test_overnight_deadline_is_a_soft_planned_finish(monkeypatch):
    from app.simulation import overnight
    monkeypatch.setattr(overnight, "plan", lambda ex, r, d, skip_dead=True: {
        "ordered": list(ex), "ranking": [], "skipped": [], "history_size": 0, "baseline_rate": 0})
    monkeypatch.setattr("app.simulation.staged.config_priors", lambda *a: [
        {"universe": "TOP3000", "neutralization": "INDUSTRY", "evidence": 0}])
    seen = []

    def simulate(exprs, cfgs, stage, stop):
        seen.append(stop())
        return {"results": [{"expr": e, "sharpe": .1, "fitness": .1} for e in exprs], "fresh_simulated": len(exprs)}
    out = overnight.run_overnight(simulate=simulate, expressions=["a", "b"], region="USA", delay=1,
                                  universes=["TOP3000"], neutralizations=["INDUSTRY"], hours=1e-9)
    assert seen == [True]                       # the simulator is told to stop starting new work
    assert out["overnight"]["time_budget_reached"] and out["cancelled"] is False


def test_morning_report_summarises_the_night(monkeypatch, tmp_path):
    from tests.test_new_intelligence import sessions
    from app.simulation import overnight
    from app.db import models as M
    import json as _json
    Session = sessions(tmp_path, "report.db")
    monkeypatch.setattr(overnight, "SessionLocal", Session)
    now = time.time()
    with Session() as db:
        db.add(M.JobRun(id="night", kind="overnight", status="done", created_at=now - 3600, updated_at=now,
                        checkpoint_json=_json.dumps({"endpoint": "/simulate/overnight", "payload": {"region": "USA", "delay": 1}}),
                        result_json=_json.dumps({"overnight": {"skipped": [{"expression": "x", "reason": "r"}]}})))
        db.add(M.SimResult(alpha_id="A", expression="good", region="USA", delay=1, sharpe=2.0, fitness=1.5,
                           passed_gate=True, gate_reasons="[]", created_at=now - 1800))
        db.add(M.SimResult(alpha_id="B", expression="flip", region="USA", delay=1, sharpe=-1.8, fitness=1.2,
                           passed_gate=False, inversion_candidate=True,
                           gate_reasons=_json.dumps(["Sharpe -1.80<1.58", "promising negative direction — simulate the negated expression"]),
                           created_at=now - 1200))
        db.add(M.SimResult(alpha_id="C", expression="old", region="USA", delay=1, sharpe=2.5, fitness=2.0,
                           passed_gate=True, gate_reasons="[]", created_at=now - 99999))
        db.commit()
    rep = overnight.morning_report()
    assert rep["available"] and rep["simulated"] == 2 and rep["passed"] == 1
    assert rep["top"][0]["alpha_id"] == "A"
    assert {"reason": "Strong in the opposite direction", "count": 1} in rep["failures"]
    neg = [s for s in rep["next_steps"] if s["kind"] == "simulate_negations"][0]
    assert neg["expressions"] == ["-(flip)"]
    assert rep["skipped"][0]["expression"] == "x"


def test_resume_uses_the_server_side_checkpoint(monkeypatch, tmp_path):
    from tests.test_new_intelligence import sessions
    import app.modules.simulate as mod
    from app.db import models as M
    import json as _json
    Session = sessions(tmp_path, "resume.db")
    monkeypatch.setattr(mod, "SessionLocal", Session)
    payload = {"expressions": ["rank(close)"], "region": "USA", "cache_policy": "fresh"}
    with Session() as db:
        db.add(M.JobRun(id="old", kind="simulate", status="done", created_at=1, updated_at=1))
        db.add(M.JobRun(id="stopped", kind="simulate", status="cancelled", created_at=2, updated_at=2,
                        checkpoint_json=_json.dumps({"endpoint": "/simulate/run", "payload": payload}),
                        result_json=_json.dumps({"stopped_reason": "session"})))
        db.commit()
    info = mod.resumable()
    assert info["available"] and info["job_id"] == "stopped" and info["expressions"] == 1
    captured = []
    monkeypatch.setattr(mod, "run", lambda req: captured.append(req) or {"job_id": "new"})
    assert mod.resume("stopped") == {"job_id": "new"}
    assert captured[0].cache_policy == "prefer_cache"   # finished configurations are reused
