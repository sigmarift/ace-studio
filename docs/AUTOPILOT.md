# AutoPilot research protocol

Both editions use the same deterministic AutoPilot engine. Choose an exact catalog scope,
datasets/fields, a candidate count and single/multiple fields per expression. Single means one
distinct field in each expression, while the run explores the selected field pool.

1. Typed Atlas, grammar, enumeration, template and historical generators propose candidates.
   Regional/delay/universe outcome priors influence the mix with an exploration floor. Actual
   contracts, proposals, rejections, seed and configuration settings are frozen in SQLite.
2. Every initial candidate uses the same universe/neutralization baseline. Parsing and validation
   reject duplicate ASTs, invalid signatures, keywords and datatype combinations before simulation.
3. Promising negative candidates (Sharpe <= -1, absolute Fitness >= .8) receive separate negated
   simulations within the budget. Negative metrics are never flipped into positive evidence.
4. Positive candidates advance through quality slots and a diversity reserve. All promoted
   candidates share an alternate context when available. Weak populations need not fill a quota.
5. Finalists receive the selected BRAIN test period (default one year; configurable zero to six),
   PnL/yearly retrieval and optional fresh submission checks. Test-period results are displayed
   separately and do not feed back into promotion. Missing BRAIN test metrics remain unavailable.
6. Results distinguish baseline-only from settings-tested evidence, with a complexity/score Pareto
   flag inside each evidence tier. Missing correlations receive an uncertainty penalty, never zero.

## Budgets and recovery

The default logical configuration cap is twice the candidate count. The advanced controls can
set another cap, no smaller than the baseline count. Network retries, evidence requests and
submission checks are additional API requests; this is not an HTTP-request quota. A reserved
batch counts against the cap before submission. Completed batches are checkpointed. An interrupted
batch resumes through the simulation engine's exact-result cache and evaluation leases; an
external request whose result was never received cannot be guaranteed exactly-once delivery.

Stop safely and use Saved experiments → Resume after stopping, session renewal or backend restart.
Resume uses frozen proposals and settings, skipping completed batches. Failed configurations
remain recorded as failed. Live progress is a sample; the ledger retains all proposals and
validation reasons. Results and ledger pages are bounded in the UI. The database, rather than
localStorage, holds research output.

Export the experiment bundle for settings, field/operator snapshots, lineage, evidence and seed.
It contains private research: share intentionally. `python tools/replay_autopilot.py bundle.json`
recomputes the saved ranking without BRAIN or an LLM. Re-running live simulations can differ as
BRAIN data changes. Use the same code/library versions for numerical reproducibility.

## AI and portfolio review

AI finalist commentary is optional and explicit. It reviews every finalist in bounded batches,
records prompt/provider/model and validates ID coverage. AI cannot override scores, constraints,
submit alphas or apply allocation points. An incomplete review leaves quantitative work saved
for retry; AI can make mistakes.

Only the source edition with Osmosis offers local portfolio-overlap review. It compares saved
daily PnL with eligible submitted alphas in the same region/delay, requiring 120 overlapping
observations. Missing histories stay unknown; no fresh BRAIN requests or point writes occur.
Research candidates are not automatically submitted or eligible for allocation. Review overlap,
then use the allocator's separate eligibility/evidence workflow.

Historical candidate selection and settings exploration can overfit. Settings robustness is not
temporal validation, BRAIN IS/test retention does not prove OS performance, and a local ranking
is not submission approval. Review actual BRAIN checks and history in Results & Analytics.
