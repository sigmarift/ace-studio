import time

from app.generation import service as g

FIELDS = [{"id": f"fld{i}", "type": "VECTOR" if i % 5 == 0 else "MATRIX", "description": "x", "dataset_id": f"ds{i % 4}"}
          for i in range(60)]
IDS = [f["id"] for f in FIELDS]


def test_large_template_preview_validates_each_shape_once(monkeypatch):
    calls = {"arity": 0}
    real = g._strict_arity_specs

    def counted():
        calls["arity"] += 1
        return real()
    monkeypatch.setattr(g, "_strict_arity_specs", counted)
    started = time.time()
    out = g.expand_templates(["group_neutralize(ts_corr(rank({field}), rank({field2}), 60), subindustry)",
                              "ts_rank(subtract({field}, {field2}), 20)"], IDS, FIELDS,
                             ["vec_avg", "vec_max", "vec_min", "vec_norm"], 4, True, max_combos=0)
    assert out["report"]["total"] > 9000 and out["report"]["valid"] == out["report"]["total"]
    assert calls["arity"] == 1                      # was rebuilt once per expression (~150 ms each)
    assert out["report"]["validated_shapes"] == 50          # 25 field-type/reducer shapes per template
    assert time.time() - started < 30


def test_shape_reuse_keeps_per_expression_verdicts():
    out = g.expand_templates(["ts_rank({field}, 20)", "ts_regression({field}, {field}, 20)", "divide({field}, {field2}, {field2})"],
                             IDS[:6], FIELDS, ["vec_avg"], 4, True, max_combos=0)
    by_template = {}
    for row in out["results"]:
        key = "ts_rank" if row["expr"].startswith("ts_rank") else row["expr"].split("(")[0]
        by_template.setdefault(key, set()).add(row["ok"])
    assert by_template["ts_rank"] == {True} and by_template["divide"] == {False}


def test_template_suggestions_treat_max_operators_as_a_ceiling(monkeypatch):
    prompts = []

    class Result:
        provider, model = "fake", "m"
        expressions = ["rank({field})", "ts_rank(ts_delta({field}, 5), 20)",
                       "group_rank(ts_zscore(ts_delta({field}, 5), 20), industry)",
                       "rank(group_rank(ts_zscore(ts_delta({field}, 5), 20), industry))"]

    class Multi:
        def __init__(self, chain): pass
        def generate_list(self, meta, n=None):
            prompts.append(meta); return Result()

    monkeypatch.setattr(g.L, "default_chain", lambda preferred=None: [object()])
    monkeypatch.setattr(g.L, "MultiLLM", Multi)
    monkeypatch.setattr(g, "operator_summary", lambda: "")
    matrix = [{"id": "close", "type": "MATRIX", "description": "price"}]
    out = g.suggest_templates(region="USA", delay=1, instrument="EQUITY", universe="TOP3000", dataset_names=[],
                              fields=matrix, categories={}, max_operators=3, n=4, multi_field=False, progress=lambda **_: None)
    assert out["templates"] == Result.expressions[:3]                     # 1, 2 and 3 operators kept; 4 dropped
    assert "AT MOST 3 operators" in prompts[0] and "EXACTLY 3 operators" not in prompts[0]
    vector = matrix + [{"id": "iv", "type": "VECTOR", "description": "surface"}]
    out = g.suggest_templates(region="USA", delay=1, instrument="EQUITY", universe="TOP3000", dataset_names=[],
                              fields=vector, categories={}, max_operators=3, n=4, multi_field=False, progress=lambda **_: None)
    assert out["templates"] == Result.expressions[:2] and "AT MOST 2 operators" in prompts[1]
