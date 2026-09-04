import random

from app.generation import service as generation
from app.evolution.service import (_complexity, _deep_values, _dominates, _mutate, _pareto,
                                   _build_unique_population, _coverage_population, _field_variants, _structurally_redundant, import_alpha_seeds,
                                   suggest_direction, suggest_hypothesis)


def individual(**overrides):
    base = {"expression": "rank(close)", "sharpe": 1.0, "fitness": 1.0, "returns": 1.0,
            "margin": 1.0, "stability": 1.0, "novelty": .5, "turnover": .2,
            "drawdown": .2, "correlation": .2, "complexity": 2}
    base.update(overrides)
    return base


def test_pareto_preserves_distinct_tradeoffs():
    performance = individual(expression="rank(close)", sharpe=3.0, fitness=2.0, turnover=.6)
    simplicity = individual(expression="close", sharpe=1.5, fitness=1.1, turnover=.1, complexity=0)
    dominated = individual(expression="rank(volume)", sharpe=.5, fitness=.5, turnover=.8,
                           returns=.5, margin=.5, stability=.5, novelty=.1, drawdown=.8,
                           correlation=.8, complexity=5)
    ranked = _pareto([performance, simplicity, dominated])
    assert performance["pareto_rank"] == 0
    assert simplicity["pareto_rank"] == 0
    assert dominated["pareto_rank"] > 0


def test_dominance_rewards_lower_risk_at_equal_performance():
    safe = individual(turnover=.1, drawdown=.1, correlation=.1, complexity=1)
    risky = individual(turnover=.5, drawdown=.5, correlation=.7, complexity=4)
    assert _dominates(safe, risky)


def test_mutation_never_crosses_a_parent_with_itself():
    parent = "rank(field_a)"
    fields = [{"id": "field_a", "type": "MATRIX"}, {"id": "field_b", "type": "MATRIX"}]
    for seed in range(30):
        child, mutation = _mutate(parent, fields, random.Random(seed), parent)
        assert child != f"add({parent}, {parent})"
        assert not mutation.startswith("crossover")


def test_selected_fields_seed_deterministic_variants():
    fields = [{"id": "field_a", "type": "MATRIX"}, {"id": "field_b", "type": "MATRIX"},
              {"id": "news_vector", "type": "VECTOR"}]
    variants = _field_variants(["rank(field_a)"], fields)
    expressions = {x["expression"] for x in variants}
    assert "rank(field_b)" in expressions
    assert "rank(vec_avg(news_vector))" in expressions


def test_vector_seed_only_substitutes_vector_fields():
    fields = [{"id": "vec_a", "type": "VECTOR"}, {"id": "vec_b", "type": "VECTOR"},
              {"id": "matrix_a", "type": "MATRIX"}]
    variants = _field_variants(["rank(vec_avg(vec_a))"], fields)
    expressions = {x["expression"] for x in variants}
    assert "rank(vec_avg(vec_b))" in expressions
    assert all("matrix_a" not in x for x in expressions)


def test_long_seed_list_does_not_displace_selected_field_coverage():
    fields = [{"id": f"field_{i}", "type": "MATRIX"} for i in range(5)]
    seeds = [f"ts_mean(field_0, {window})" for window in (2, 5, 10, 20, 40, 60, 90)]
    population = _coverage_population(seeds, fields, 5)
    used = {fid for row in population for fid in
            generation._fields_in(row["expression"], {f["id"] for f in fields})}
    assert len(population) == 5
    assert used == {f["id"] for f in fields}


def test_one_seed_builds_a_full_unique_population_without_llm():
    fields = [{"id": f"field_{i}", "type": "MATRIX"} for i in range(8)]
    population = _build_unique_population(["ts_mean(field_0, 20)"], fields, 30, 0, set(), 6, {}, {}, random.Random(7))
    expressions = [x["expression"] for x in population]
    assert len(expressions) == 30
    assert len(set(expressions)) == 30
    used = {fid for expr in expressions for fid in generation._fields_in(expr, {f["id"] for f in fields})}
    assert used == {f["id"] for f in fields}


def test_redundant_shapes_are_rejected_and_calls_are_counted():
    assert _structurally_redundant("rank(rank(field_a))")
    assert _structurally_redundant("add(rank(field_a), rank(field_a))")
    assert not _structurally_redundant("ts_rank(rank(field_a), 20)")
    assert _complexity("ts_rank(rank(field_a), 20)") == 2


def test_direction_restricts_mutation_kind_and_windows():
    fields = [{"id": "field_a", "type": "MATRIX"}, {"id": "field_b", "type": "MATRIX"}]
    direction = {"allowed_mutations": ["window"], "windows": [5, 20]}
    for seed in range(20):
        child, mutation = _mutate("ts_mean(field_a, 10)", fields, random.Random(seed), "rank(field_b)", direction)
        assert mutation.startswith("window")
        assert child in {"ts_mean(field_a, 5)", "ts_mean(field_a, 20)"}


def test_direction_never_uses_forbidden_fallback_or_self_crossover():
    fields = [{"id": "field_a", "type": "MATRIX"}]
    direction = {"allowed_mutations": ["crossover"]}
    child, mutation = _mutate("rank(field_a)", fields, random.Random(2), "rank(field_a)", direction)
    assert child == "rank(field_a)"
    assert mutation == "no permitted mutation available"


def test_nested_alpha_metadata_is_flattened():
    raw = {"settings": {"region": "USA", "delay": 1}, "is": {"sharpe": 2.1, "fitness": 1.4}}
    assert _deep_values(raw, {"region", "delay", "sharpe", "fitness"}) == {
        "region": "USA", "delay": 1, "sharpe": 2.1, "fitness": 1.4}


def test_brain_alpha_import_resolves_vector_fields_and_generates_target_seed(monkeypatch):
    from app.research import service as research
    from app.catalog import service as catalog
    import llm_providers as providers
    import keys
    monkeypatch.setattr(research, "fetch_alpha", lambda aid: {"alpha_id": aid,
        "expression": "rank(vec_avg(news_vector))", "raw": {"settings": {"region": "USA"}, "is": {"sharpe": 2.2}}})
    monkeypatch.setattr(catalog, "local_fields", lambda *a, **k: [{"id": "news_vector", "type": "VECTOR",
        "description": "article sentiment observations", "dataset_id": "news1"}])
    monkeypatch.setattr(keys, "get_preferred", lambda: "fake")
    monkeypatch.setattr(providers, "default_chain", lambda preferred: [object()])
    result = type("Result", (), {"expressions": ["rank(target_field)"], "provider": "fake", "model": "test"})()
    monkeypatch.setattr(providers, "generate_valid", lambda *a, **k: {"valid": result.expressions,
        "provider": result.provider, "model": result.model})
    out = import_alpha_seeds(["abc"], [{"id": "target_field", "type": "MATRIX",
        "description": "forward estimate revision breadth", "dataset_id": "est1"}], "EQUITY", "USA", 1, "TOP3000")
    assert out["sources"][0]["resolved_fields"][0]["type"] == "VECTOR"
    assert out["sources"][0]["metrics"]["sharpe"] == 2.2
    assert out["sources"][0]["generated_seed"] == "rank(target_field)"
    assert out["expressions"] == ["rank(target_field)"]
    assert not out["unresolved_fields"]


def test_llm_direction_is_parsed_into_bounded_protocol(monkeypatch):
    import llm_providers as providers
    import keys
    monkeypatch.setattr(keys, "get_preferred", lambda: "fake")
    monkeypatch.setattr(providers, "default_chain", lambda preferred: [object()])
    result = type("Result", (), {"expressions": ["HYPOTHESIS|||revision persistence", "OBJECTIVE|||lower turnover",
        "MUTATIONS|||window,operator", "WINDOWS|||5,20,999", "OPERATORS|||ts_mean,rank",
        "POPULATION|||500", "GENERATIONS|||3", "MAX_OPERATORS|||5", "MUTATION_RATE|||0.6",
        "RATIONALE|||use stable horizons", "FALSIFICATION|||fails across universes"], "provider": "fake", "model": "test"})()
    monkeypatch.setattr(providers, "MultiLLM", lambda chain: type("Client", (), {"generate_list": lambda self, prompt, n: result})())
    out = suggest_direction(hypothesis="", expressions=["rank(field_a)"], fields=[{"id":"field_a","type":"MATRIX","description":"estimate revisions"}],
        categories={}, region="USA", delay=1, instrument="EQUITY", universes=["TOP3000"], baselines=[])
    assert out["windows"] == [5, 20]
    assert out["population_size"] == 40
    assert out["allowed_mutations"] == ["window", "operator"]


def test_llm_hypothesis_uses_selected_field_context(monkeypatch):
    import llm_providers as providers
    import keys
    monkeypatch.setattr(keys, "get_preferred", lambda: "fake")
    monkeypatch.setattr(providers, "default_chain", lambda preferred: [object()])
    captured = {}
    result = type("Result", (), {"expressions": ["Revision breadth may predict returns; reject if unstable."],
        "provider": "fake", "model": "test"})()
    def generate(self, prompt, **kwargs): captured["prompt"] = prompt; return result
    monkeypatch.setattr(providers, "MultiLLM", lambda chain: type("Client", (), {"generate_list": generate})())
    out = suggest_hypothesis(fields=[{"id":"revision_breadth","type":"MATRIX",
        "description":"Complete untrimmed breadth of analyst estimate revisions"}], instrument="EQUITY",
        region="USA", delay=1, universe="TOP3000", seed_expressions=[])
    assert out["hypothesis"].startswith("Revision breadth")
    assert "Complete untrimmed breadth of analyst estimate revisions" in captured["prompt"]
