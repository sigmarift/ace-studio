import random

from app.evolution.service import _complexity, _dominates, _mutate, _pareto, _structurally_redundant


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


def test_redundant_shapes_are_rejected_and_calls_are_counted():
    assert _structurally_redundant("rank(rank(field_a))")
    assert _structurally_redundant("add(rank(field_a), rank(field_a))")
    assert not _structurally_redundant("ts_rank(rank(field_a), 20)")
    assert _complexity("ts_rank(rank(field_a), 20)") == 2
