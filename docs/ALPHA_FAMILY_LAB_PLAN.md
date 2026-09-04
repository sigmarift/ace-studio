# Alpha Family Lab replacement plan

## Status

The original Evolution Lab is retired from the application while this replacement is designed. Its SQLite tables remain so existing local history is not destroyed, and Git history retains the implementation.

## Verified BRAIN source

ACE can list the signed-in user's regular alphas directly, without adding a function to `ace_lib` first:

```http
GET https://api.worldquantbrain.com/users/self/alphas
```

Verified query parameters:

- `limit` and `offset` for pagination;
- `status=UNSUBMITTED` for simulated but unsubmitted alphas;
- `status=ACTIVE` for submitted/active alphas;
- `type=REGULAR` to exclude SuperAlphas.

The response is a Django-style page with `count`, `next`, `previous`, and `results`. Each tested result included `id`, `regular`, `settings`, `is`, `os`, `status`, `category`, tags, dates, and other metadata. `regular.code` was present in the sampled results. The implementation should still tolerate missing code and fetch `GET /alphas/{id}` as a fallback.

## Product workflow

The new screen should expose four short steps and keep advanced mechanics in a drawer.

### 1. Sources

The user chooses one source:

- synchronized BRAIN alphas;
- pasted alpha IDs;
- manual FastExpr;
- Alpha Lab candidates;
- Template Studio expansions.

The BRAIN library has Submitted and Unsubmitted tabs plus region, delay, universe, category, dataset, date, tag, metric, and text filters. Nothing is selected automatically. Sync is incremental and local.

### 2. Seed preparation

For every source ACE stores the original response and produces a canonical one-line seed. Deterministic parsing is attempted first. For variable-form code, ACE parses assignments, builds an acyclic dependency graph, removes unused variables, inlines the remaining variables, and serializes one canonical expression.

An LLM is a fallback only when deterministic normalization cannot safely interpret the code. Its output is accepted only when parsing succeeds and a structural audit confirms expected fields, operator compatibility, no undefined identifiers, no timing leakage, and no unexplained sign change. Both source and canonical hashes are retained.

### 3. Family

One seed always forms a valid family. Multiple seeds may share a family only when they have compatible instrument, region/delay, data category, field types, and mechanism. Same-category grouping is the default. Cross-category grouping requires an explicit relationship such as confirmation, conditioning, ratio, spread, scaling, or risk control.

The user sees a plain explanation of why seeds are compatible. The engine keeps incompatible seeds in separate families instead of forcing a crossover.

### 4. Search

The primary controls are:

- Conservative, Balanced, or Exploratory preset;
- candidate-expression budget;
- robustness level;
- Run.

An Advanced drawer contains population size, generations, mutation weights, maximum fields, tree depth, operator count, universes, neutralizations, and evaluation policy.

## Engine design

Expressions are parsed into typed abstract syntax trees. Mutation operates on nodes rather than strings. Types include MATRIX, VECTOR, GROUP, scalar, and Boolean. Operator signatures define valid inputs and outputs.

Mutation families include compatible field replacement, window changes, operator-family replacement, sign tests, group changes, normalization, smoothing, condition introduction, complexity reduction, and compatible crossover. VECTOR fields must be reduced through valid vector operators. Every child records its parent and exact transformation.

Canonical AST serialization supplies the uniqueness key. Formatting differences cannot consume simulation budget twice. A second structural fingerprint supports novelty measurement without confusing cosmetic changes with new ideas.

## Reproducibility contract

Every run saves an immutable specification containing:

- original BRAIN alpha snapshot and response hash;
- canonical seed and hash;
- field and dataset metadata snapshots with full descriptions;
- operator catalogue version;
- application version and Git commit;
- market and simulation settings;
- preset and expanded advanced settings;
- random seed and pseudo-random generator version;
- generated population in order;
- validation, rejection, simulation, and selection records;
- parent-child genealogy.

The same specification and random seed must recreate the same candidate expressions. Metrics are recorded with retrieval timestamps because BRAIN data and platform behavior may change.

## Complexity policy

Complexity is measured using operator count, AST depth, distinct fields, datasets, categories, horizons, conditionals, group operations, and distance from the source. The engine favors the simpler candidate unless added complexity produces robustness improvement across configurations. Presets define ceilings; users do not need to configure each measure.

## Evaluation funnel

1. Canonical duplicate detection.
2. Syntax, type, unit, field, and operator validation.
3. Family and complexity constraints.
4. Primary-configuration pilot simulation.
5. Successive halving of clearly weak candidates.
6. Neutralization and universe robustness for survivors.
7. Correlation checks for finalists.
8. D0/D1 comparison only where the region supports both delays and every field exists in both.
9. Multi-objective selection using a documented Pareto method such as NSGA-II.

The UI separately reports candidate-expression budget and BRAIN configuration budget. It shows generated, pre-simulation rejected, pilot-tested, fully tested, and surviving counts.

## LLM boundary

The search engine does not require an LLM. LLM assistance is limited to variable-code recovery when deterministic inlining fails, thesis extraction, compatibility explanation, family naming, and optional bounded-policy suggestions. LLM output never bypasses parsing or validation and never selects winners from performance metrics.

## Local alpha synchronization

Create a local alpha snapshot table keyed by alpha ID, with remote modification time and content hash. Store status, type, code, settings, metrics, category, tags, dates, and the raw response. A sync cursor records status, offset, last successful page, and request time. Missing and changed records are upserted; unchanged records are skipped. Interrupted sync resumes at its cursor.

Default sync fetches metadata and inline code only. PnL, correlations, checks, and full detail are fetched lazily for selected seeds so catalog sync remains fast and respectful of account limits.

## Delivery order

1. Account-alpha local schema and paginated sync.
2. Alpha library and filters.
3. Deterministic variable inliner and canonical serializer.
4. Seed audit and LLM fallback.
5. Category/mechanism family builder.
6. Typed AST and operator-signature layer.
7. Deterministic mutation and canonical deduplication.
8. Reproducible run specification and cache.
9. Staged evaluator and NSGA-II selection.
10. Simple four-step UI and advanced drawer.
11. Mocked tests, fixed-seed golden tests, then small controlled BRAIN trials.

