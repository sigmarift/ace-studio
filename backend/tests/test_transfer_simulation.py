from app.simulation import service


def test_transfer_study_runs_every_verified_context(monkeypatch):
    calls = []

    def fake_run(**kwargs):
        calls.append((kwargs["region"], kwargs["delay"], kwargs["universes"][0], kwargs["transfer_study_id"]))
        return {"simulated": 1, "passed": 1, "errors": [], "results": [{
            "expr": "rank(shared_field)", "region": kwargs["region"], "delay": kwargs["delay"],
            "sharpe": 2.0, "passed": True,
        }]}

    monkeypatch.setattr(service, "run_simulation", fake_run)
    monkeypatch.setattr(service, "_valid_neuts", lambda instrument, region, values: values)
    out = service.run_transfer_study(
        study_id=7, expressions=["rank(shared_field)"], instrument="EQUITY",
        contexts=[{"region": "USA", "delay": 1, "universe": "TOP3000"},
                  {"region": "EUR", "delay": 1, "universe": "TOP2500"}],
        neutralizations=["INDUSTRY"], decay=4, truncation=.08, test_period="P1Y0M0D",
        concurrency=2, limit_of_multi=10, tag="", winner_tag="", check_submission=False,
        progress=lambda **kwargs: None, should_cancel=lambda: False,
    )
    assert calls == [("USA", 1, "TOP3000", 7), ("EUR", 1, "TOP2500", 7)]
    assert out["simulated"] == 2
    assert out["transfer_evidence"][0]["contexts_passed"] == 2
    assert out["transfer_evidence"][0]["direction_consistent"] is True
