from app.evolution import service


FIELDS = [
    {"id": "field_a", "type": "MATRIX", "category": "fundamental"},
    {"id": "field_b", "type": "MATRIX", "category": "fundamental"},
    {"id": "field_c", "type": "VECTOR", "category": "analyst"},
]


def test_canonical_hash_ignores_formatting():
    assert service.expression_hash("rank( field_a )") == service.expression_hash("rank(field_a)")


def test_preview_reports_staged_cost_exactly():
    protocol = {
        "preset": "balanced", "candidate_count": 30, "expressions": ["rank(field_a)"],
        "fields": FIELDS, "universes": ["TOP3000", "TOP1000"],
        "neutralizations": ["INDUSTRY", "SECTOR"],
    }
    report = service.preview(protocol)
    assert report["pilot_configurations"] == 30
    assert report["promoted_candidates"] == 10
    assert report["max_configurations"] == 60  # 30 pilot + 10 across three remaining configs


def test_fixed_random_seed_reproduces_unique_population():
    args = (["rank(ts_delta(field_a, 20))"], FIELDS, 20, 0, set(), 6,
            {x["id"]: x["category"] for x in FIELDS},
            {"allowed_mutations": ["window", "field", "operator", "sign", "group"]})
    first = service._build_unique_population(*args, service.random.Random(731))
    second = service._build_unique_population(*args, service.random.Random(731))
    assert [x["expression"] for x in first] == [x["expression"] for x in second]
    assert len({service.expression_hash(x["expression"]) for x in first}) == len(first)
    assert any("field_b" in x["expression"] for x in first)
    assert any("field_c" in x["expression"] for x in first)


def test_keep_fields_never_substitutes_selected_fields():
    rows = service._build_unique_population(
        ["rank(ts_delta(field_a, 20))"], FIELDS, 16, 0, set(), 6,
        {x["id"]: x["category"] for x in FIELDS},
        {"allowed_mutations": ["window", "operator", "sign", "group"]},
        service.random.Random(91),
    )
    assert rows
    assert all("field_b" not in x["expression"] and "field_c" not in x["expression"] for x in rows)


def test_directional_returns_keep_their_sign():
    rows = [{"expr": "rank(field_a)", "sharpe": -1.2, "fitness": -0.5,
             "turnover": 0.2, "returns": -0.08, "margin": -0.01, "drawdown": 0.4}]
    result = service._aggregate(rows, "rank(field_a)", "", "seed")
    assert result["returns"] == -0.08
    assert result["margin"] == -0.01
