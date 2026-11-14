# Changelog

Every ACE Studio release, newest first. (Previously one file per release in this folder.)

## Unreleased - Overnight engine, one-click overnight run, simpler workspace

### Overnight reliability and speed
- **Rolling batches.** A free slot is refilled as soon as a batch finishes; a slow BRAIN batch no longer leaves the other slots idle until it ends. Evidence retrieval overlaps simulation.
- **Saved per batch.** Each finished batch is judged and saved immediately, so a crash, sleep or power cut never loses work BRAIN already completed; Resume reuses it.
- **Shared BRAIN slots.** One limiter for all jobs, halved on throttling and grown back while healthy (Settings → BRAIN slots, or `ACE_BRAIN_SLOTS`).
- **Correlation checks for finalists only.** Only alphas that clear Sharpe and Fitness get the submission check.
- **No more database-lock stalls.** Job progress goes through one background writer; leases are taken and released in bulk; WAL is set once per process.
- **Session renewal and wait-for-login.** Long jobs renew the session with the saved login; when biometrics are needed the job waits in place and continues after login instead of stopping.
- **Server-side Resume.** Stopped runs keep their request on the server; Resume works from any screen or browser.
- Evidence for alphas already finished on BRAIN is kept after Stop.

### One-click overnight run
- New **Overnight Run** home screen: paste ideas, set hours, start. Candidates run in order of promise (from your own results); repeats of structures that already failed in this market are skipped and listed.
- **Morning report:** totals, pass rate, best alphas, failure reasons, and next steps (for example "simulate these negated").

### Less clutter
- Sidebar in four steps (Ideas, Test, Review, Settings) with everything else under a collapsed **Advanced** group.
- Simulation shows expressions, universes, neutralizations, mode and Run; the rest is under **Advanced settings**. New users start on Staged mode, Balanced resources and Prefer-cache.
- Progress shows done, passed, time left and best fitness; detail is one click away.
- Animated background is off by default; the daily quote banner and unused job tray are removed; Creator Corner opens on click only.
- One-page README; developer handoff moved to `docs/DEVELOPER_GUIDE.md`; release notes merged into this changelog.

---

## ACE Studio 2.4.7 - Staged simulation, stop keeps results, new Results view

### Staged simulation (new)

The Simulation panel has a **Manual / Staged (auto)** switch.

- **Stage 1 - screen:** each expression runs once, on the selected universe and neutralization with the
  best track record in your own results for this region and delay (smoothed so thin history is not over-trusted).
- **Stage 2 - broaden:** only promising expressions (passed, or |Sharpe| at or above the bar, or good fitness)
  are tried in the next-best configurations; strongly negative ones are tested negated.
- A budget caps the total; **Preview plan** shows the chosen configuration and the saving versus Manual
  (for example 100 expressions x 12 configurations: about 250-350 simulations instead of 1,200).
- Every result is stored as usual, so the next run's choices improve - research compounds.

### Stopping keeps results

Stop no longer throws away work. No new batches are submitted, but simulations already running on BRAIN
(which BRAIN finishes and charges anyway) are polled to completion and their results are saved. Polling is
abandoned only if they outlive a grace period.

### Results

- The Simulation results panel lists the strongest results first by absolute Sharpe. Strong negatives are
  marked **invert** with a one-click **Test -** that simulates the negated expression.
- Results & Analytics: clickable summary cards (simulated, pass rate, invert leads, near pass, best |Sharpe|,
  holdout pairs), a Sharpe distribution chart, filter and region chips, signed Sharpe bars, "strongest first"
  sorting by default, and **One row per expression** to see each expression's best configuration.

### Updates

- The updater now checks a public, binaries-only release feed first (no access token needed) and falls back
  to the private feed with the install's token. Every build is still verified against the pinned signature.

A normal signed update, signed with the original maintainer key. The public Windows build excludes Osmosis.

---

## ACE Studio 2.4.6 - Overnight reliability, mounted fields, operator panel

### Overnight runs

- Long BRAIN work (Simulation, AutoPilot, catalog and similar jobs) now keeps Windows awake while it runs.
  The display can still turn off. Before, the PC could sleep and the run simply stopped.
- When the BRAIN session expires mid-run, the run pauses safely as before, but now says so: the
  Simulation panel shows "Paused at HH:MM", how many results were saved, and a **Resume** button.
  Resume re-sends the same request preferring exact cached results, so finished configurations are not re-run.
  This also works after you log in again, because the request is remembered.

### Data Explorer and selected fields

- Fields of the selected datasets are now mounted app-wide. They stay loaded when you move between pages
  and after a reload, without opening Data Explorer first.
- Fixed: a dataset selected before its fields were fetched could show as ready while no fields appeared.
  It is now mounted as soon as its fields become available (on-demand fetch or Data Catalog).
- Mounting each dataset uses a lighter readiness check, so large catalogs mount faster.

### Region and universe options

- Once per app start, after login, ACE compares BRAIN's current region/delay/universe options with the
  local copy and replaces it only when something changed. New regions and universes appear without a manual step.

### Template Studio

- Suggestions follow a rotating plan: complex operators (regressions, correlations, projections, decays…)
  are used first, rotating away from operators suggested recently; each template also gets an arithmetic
  or logical mechanism (alternating) and a scaling/normalisation finish.
- New **From operators** panel: pick one or more operators and ACE builds templates from them - nested in
  every order, combined through arithmetic (spread, ratio, product) and logical (gated, conditional)
  mechanisms, and scaled. Only structurally valid templates within the operator limit are shown.
  **Ask AI with these** asks the LLM for suggestions that must use the picked operators.

### Alpha Lab

- When the selected data has changed since your last visit, Alpha Lab opens clean on the Research step.
  With the same data it opens where you left off. Prompts handed over from Strategy Lab, Prompt Library,
  Results or guided flows are kept.

### Updates

- When an install cannot read the update feed, the header now shows **Update check failed** and Settings
  explains why, instead of silently showing nothing.

A normal signed update, signed with the original maintainer key. The public Windows build excludes Osmosis.

---

## ACE Studio 2.4.5 - Template Studio live check and full send

### Template Studio

- **Live structure check.** As you type, every template line is validated on the server with stand-in
  fields: arity, keywords, operator limit and VECTOR handling. The panel shows operators per line, and
  structural errors block Preview before any binding. Literal field names written into a template are
  noted but never block.
- **Preview validates everything, sends back a sample.** All expansions are expanded and validated; the
  page receives totals plus the first 500 rows, and rejections are summarised once per template shape
  (for example "2,256 x divide({field}, {field2}, {field2}): ARITY") instead of thousands of rows.
- **Expand fully on send.** Send to Simulate and Explore variants expand every binding with exactly the
  previewed settings and send all valid expressions.

### Operator limit and VECTOR reducers

- vec_* reducers on VECTOR fields do not count toward max operators, matching the validator. Alpha Lab's
  exact depth and Template Studio's suggestion limit now follow the same rule.

A normal signed update, signed with the original maintainer key. The public Windows build excludes Osmosis.

---

## ACE Studio 2.4.4 - Results fix, full-depth Alpha Lab, fast Template Studio

### Fixed: Results page error "Out of range float values are not JSON compliant: nan"

BRAIN's submission-check table can leave cells empty (for example `competitions`). pandas turns those into
NaN, which was stored with the simulation and then broke every response that included it.

- Submission checks are now stored with empty values as null.
- Every API response converts NaN/Infinity to null, so rows saved by earlier versions load again.

### Alpha Lab uses the operator count you set

With max operators 3, about half of a batch used to have a single operator and 21% reused `ts_delay`.

- Alpha Lab builds candidates with exactly the requested number of operators, adding supporting
  operators from every one-input transform in the catalog, least-used first.
- Two-input operators on a single field use a varied same-field transform (mean, median, decay, min,
  max, backfill, delay) instead of always `ts_delay(x, 5)`.
- Selection takes full-depth candidates across every core operator first and avoids repeated operators.
- The LLM prompt asks for exactly N operators, each changing the signal, with varied supporting operators.
- AutoPilot still treats the maximum as a ceiling and keeps a mix of depths.

### Template Studio: preview and validate in seconds

- Each expansion rebuilt the whole operator catalog from the database to check arity (about 150 ms per
  expression). It is now built once, and each template shape (template plus field type and reducer) is
  validated once and reused. Measured: 9,072 expansions from 60 fields in 0.3 s; 944 used to take 146 s.
- Results are shown 50 per page, and very large previews are no longer written to browser storage.
- LLM template and field suggestions treat max operators as a ceiling: AT MOST N, fewer when cleaner,
  with varied depth. When VECTOR fields are selected one operator is reserved for the vec_* reducer.
  Suggestions over the limit are discarded.

A normal signed update, signed with the original maintainer key. The public Windows build excludes Osmosis.

---

## ACE Studio 2.4.3 — Fast catalog: on-demand fields and cheaper crawls

A full account crawl took hours (one measured run: 1,611 dataset fetches in 189 minutes). Most of that
time was spent on avoidable requests and on BRAIN rate-limit waits that were invisible.

### Data Explorer fetches what you need, when you need it

- Opening a region, delay and universe that has never been synchronized discovers its datasets with one
  request, so every market becomes browsable in seconds.
- Selecting a dataset whose fields are not stored for that market fetches just that dataset's fields
  automatically and mounts them. A **Fetch fields for N selected** button covers retries and bulk selections.
- No full catalog crawl is needed before research.

### Catalog crawls need far fewer requests

- **First page once.** Each dataset's first page of fields was downloaded twice (once for the count, once
  for the rows). Most datasets fit on one page, so this removes roughly 40% of field requests.
- **Universe reuse.** Field lists are fetched first in the largest universe of each region and delay. In the
  other universes a single count request verifies the list; when counts match it is reused instead of paging
  every field again (for example USA's 65,000 fields in TOP1000/2000/500/200). Different counts trigger a
  full fetch. Reused datasets show **fields reused**; selecting one in Data Explorer fetches its exact
  per-universe coverage and alpha counts.
- **Visible throttling.** When BRAIN asks ACE to wait, progress says so and adaptive mode backs off.
- Data Catalog's discovery-only run is now labelled **Discover all markets · datasets only (fast)**.
- Mounting fields continues while the browser tab is in the background.

Existing catalog data remains valid; nothing needs to be re-fetched.

A normal signed update, signed with the original maintainer key. The public Windows build excludes Osmosis.

---

## ACE Studio 2.4.2 — Operator diversity and data-aware AutoPilot

### Alpha Lab: every operator family, no repeats

Large runs could use only a handful of operators. Two local proposal sources were built from a
fixed set of about eight operators (rank, zscore, ts_delta, ts_mean, ts_rank…), and the LLM was asked
for hundreds of expressions in a single call, so it fell back on the same familiar operators.

- A new operator plan assigns each candidate a field and a core operator. Every operator family
  (time-series, cross-sectional, group, arithmetic, logical/conditional, vector) is visited, and no
  operator repeats until every operator suited to that field has been used. The order is fresh each run.
- The LLM now works in batches of 20, up to 4 at a time. Each batch carries its slice of the plan and the
  ideas already produced, so it cannot keep restating the same idea.
- The same idea with different numbers (identical structure and fields) is kept once. Ideas from earlier
  runs are used only after new ones run out.
- The final selection gives every core operator a turn before any gets a second.
- In a 2,000-candidate local pool, distinct operators rose from 7–8 to about 120.
- Fixed: the economic-sense review's minimum score was never applied, because of a missing import.

### AutoPilot: random, but data-aware

Operators are matched to what each field holds and where it comes from:

- **Data nature:** continuous values, ratios, counts, sparse events or flags, vectors. Sparse event
  fields get event operators (decay, days since change, hump, backfill, conditional gating), never
  ts_zscore/ts_rank as if they were continuous.
- **Data family:** analyst, fundamental, price-volume, news/sentiment, options, model/risk. Each family
  has preferred operators and lookback windows, e.g. 63/126/252 days for quarterly fundamentals and
  3–20 days for news.

Choices remain random within those preferences, and the run seed keeps Resume reproducible.

### Test period defaults

- AutoPilot finalists and the Simulation panel now default to a 3-year test period.
  My Alphas reruns also use 3 years.

A normal signed update, signed with the original maintainer key. The public Windows build excludes Osmosis.

---

## ACE Studio 2.4.1 — Data Explorer dataset unmounting

### Data Explorer

- Deselecting a dataset in the left panel immediately unmounts that dataset's fields and removes
  them from the field selection. Datasets that stay selected are not re-fetched.
- Deselecting every dataset (unticking each one or **Clear**) unmounts all fields and clears the
  field selection.
- Newly selected datasets are mounted incrementally, so adding a dataset fetches only that dataset.

2.4.1 is a normal signed update from 2.4.0 and earlier, signed with the original maintainer key
(`ace-712972e45d64064b`). The public Windows build excludes Osmosis.

---

## ACE Studio 2.4.0 — database contention fix and version correction

2.4.0 carries every fix from 2.3.21–2.3.25 and restores forward version ordering.
It supersedes the unpublished 2.3.7 renumbering. No code was reverted.

### Local database contention fix

Catalog and AutoPilot could fail with `QueuePool limit of size 3 overflow 1 reached`.
Four busy database connections prevented unrelated readers from checking progress.
This error concerns the local SQLite database, not BRAIN request quotas or credentials.

- Use short-lived SQLite connections, released at session close, instead of the shared
  four-slot pool. WAL and the existing bounded writer-lock timeout remain enabled.
- Default page cache is 2 MiB per active connection; idle connections retain no cache.
  ACE_SQLITE_CACHE_KIB remains supported. Old pool-size/overflow overrides no longer apply.
- Serialize AutoPilot checkpoints before checkout and parse them after releasing the connection.
- Fetch only request metadata for history and only the final result for result polling.
- Wait for a polling cycle to finish before scheduling the next cycle.
- Add context indexes for Catalog completeness lookups during database initialization.

Existing databases and checkpoints remain compatible. Restart the backend after upgrading.
SQLite still permits only one writer at a time.

### Upgrading

2.4.0 is numerically newer than 2.3.25, so every existing install (2.3.6 and 2.3.21–2.3.25)
receives it through the normal signed updater. It is signed with the original maintainer key
(`ace-712972e45d64064b`).

The public Windows build excludes Osmosis. The separately shared full source ZIP includes it.

---

## ACE Studio 2.3.25 — local database contention fix

Catalog and AutoPilot could fail with `QueuePool limit of size 3 overflow 1 reached`.
Four busy database connections prevented unrelated readers from checking progress.
This error concerns the local SQLite database, not BRAIN request quotas or credentials.

- Use short-lived SQLite connections, released at session close, instead of the shared
  four-slot pool. WAL and the existing bounded writer-lock timeout remain enabled.
- Default page cache is 2 MiB per active connection; idle connections retain no cache.
  ACE_SQLITE_CACHE_KIB remains supported. Old pool-size/overflow overrides no longer apply.
- Serialize AutoPilot checkpoints before checkout and parse them after releasing the connection.
- Fetch only request metadata for history and only the final result for result polling.
- Wait for a polling cycle to finish before scheduling the next cycle.
- Add context indexes for Catalog completeness lookups during database initialization.

Existing databases and checkpoints remain compatible. Restart the backend after upgrading.
This prevents shared-pool exhaustion; SQLite still permits only one writer at a time.
A slow disk, external database writer or exceptionally large transaction can still delay writes.

Regression coverage keeps four connections occupied (including an open writer) and verifies
an independent WAL reader responds, and asserts checkpoint JSON work holds no connection.
The published Windows build excludes Osmosis. The separate full source preview includes it.

---

## ACE Studio v2.3.24 — AutoPilot controls and reproducibility

- Compact left controls and a structured Research protocol disclosure with aligned inputs and check rows.
- Every new Start generates a fresh exploration seed; Resume retains the saved seed and frozen assignments.
- Selected finalist test periods (up to six years) are saved in checkpoints and visible in the evidence ledger.
- Insufficient configuration budgets fail clearly instead of silently skipping requested validation.
- Test-period status distinguishes returned metrics from missing evidence.

This Windows release excludes Osmosis. It retains the established maintainer signing identity and update path.

---

## ACE Studio v2.3.21 — local workspace performance

### Changes

- Database initialization is serialized and runs once per process/engine. Failed migrations remain retryable; explicit legacy Operator Atlas schema repair can force a fresh initialization.
- Research screens load on demand. Shared terminal styling remains available on direct route entry.
- My Alphas and Results render at most 50 ledger rows per page. Filters operate on the full loaded ledger; My Alphas selections survive page changes and navigation, with separate “Select page” and “Select all matches” actions. Results CSV still includes all filtered loaded results.
- My Alphas unmounts when left. Lightweight preferences, selections and sync job ID survive navigation; its backend sync continues and the screen resumes observing it when reopened.
- Research preferences are read once. Writes are debounced and flushed when the tab hides or the provider unmounts. Legacy dataset/field arrays are not retained in the preference snapshot. Header market context no longer subscribes to expression/field-selection updates.
- The workspace shell is memoized so session-countdown updates do not force unrelated research pages to rerender.
- Settings → Workspace includes Low power (15 fps), Balanced (30 fps), Smooth (up to 60 fps), and Off animation choices. Balanced is the default. Render resolution is bounded; idle/hidden backgrounds stop scheduling frames while retaining their canvas. Pixel Blast now cleans up its animation loop and WebGL resources on unmount.

### Scope

BRAIN request policies, authentication semantics and simulation logic are unchanged. Small bounded caches remain useful and have not been removed. Existing research data has not been relocated; deployments under OneDrive can consider a separately planned migration to a nonsynced data directory.

Osmosis remains excluded. Release signing uses the original maintainer identity in `~/.ace_studio_keys`.

### Validation and measurements

- Main production JavaScript fell from approximately 556 kB to 230 kB before gzip (about 59% smaller); individual research screens and animated backgrounds load separately.
- Startup instrumentation recorded one migration invocation; 100 subsequent `init_db()` calls took approximately 0.16 ms combined on the test machine. This is not an end-to-end startup speed claim.
- Browser checks with a synthetic 125-alpha ledger verified 50-row rendering, selection/page persistence across navigation, filter pagination, theme mount/unmount and saved animation preferences without browser exceptions.
- A deterministic animation-loop test verifies zero scheduled work while paused or disposed and no animation-time jump on resume.
- Backend regression run: 226 passed and one clean-import subprocess exceeded its 30-second timeout under concurrent load. The unchanged timeout test passed on isolated rerun, together with the generated API contract and three startup concurrency/retry tests (5 passed). The production frontend build passed. Live BRAIN simulations and LLM calls are outside these local checks.
- The packaged executable passed health, frontend, login-route, AutoPilot-route and database-migration checks. Its frontend assets match the final build, and its runtime modules contain no Osmosis allocator. Independent manifest/signature verification passed using key `ace-712972e45d64064b`.
- Local Windows archive: `ACE-Studio-v2.3.21-win-x64.zip` (approximately 94 MiB). SHA-256: `6183065c51fa1260ec65954751277facf730c424b926195d30dd413ffd900bdc`.

### Release status

Prepared locally for review. Do not push, tag or publish until the maintainer requests it. Publish the signed Windows archive together with this source revision using the existing release process; never replace the original signing identity.

---

## ACE Studio v2.3.20

v2.3.20 is a database-first performance and reliability release. It reduces local overhead around BRAIN work without changing research semantics or pretending remote BRAIN latency can be eliminated.

### Faster simulation start and persistence

- Fresh simulations no longer scan the exact-result cache before submitting new BRAIN work.
- `prefer_cache` and `cache_only` compute all semantic fingerprints once and query cached trials in bounded `IN (...)` batches instead of opening one database session/query per configuration.
- Cache hits write one aggregate audit event per reuse batch instead of one durable audit transaction per result.
- The read-side `sim_results` ledger is inserted in one transaction per completed stats batch.
- Normalized candidate/configuration/trial/metric/audit persistence is atomic in one transaction per trial rather than a sequence of independent commits.
- Operator/field usage counters use SQLite upsert operations rather than read-then-write queries.

### SQLite is the durable source of truth

- WAL remains enabled so readers and the bounded writer can overlap.
- The SQLAlchemy pool is deliberately small (default 3 connections + 1 overflow) because large SQLite pools add page-cache memory and write contention without parallelizing SQLite writes.
- Each pooled connection uses a bounded default SQLite page cache (8 MiB, configurable with `ACE_SQLITE_CACHE_KIB`).
- `busy_timeout` remains 30 seconds for reliability under temporary lock contention.
- WAL autocheckpointing and a journal-size limit bound long-running WAL growth.
- `PRAGMA optimize` runs after migration/schema work so the query planner can refresh statistics efficiently.
- New composite indexes match hot simulation, trial, My Alphas, catalog, and durable-job query shapes.

### Less memory/cache growth

- BRAIN data-field DataFrame caching is a tiny bounded LRU (default four entries) instead of an unbounded process-lifetime dictionary.
- The LLM response cache has a TTL, bounded entry count, and a smaller disk-size limit.
- The in-memory background-job registry keeps a bounded terminal working set while SQLite retains durable job history.
- Job logs are bounded and SQLite progress snapshots/events are coalesced; the UI still receives in-memory progress immediately.

### Faster read-side dashboards

- Overview operator intelligence reads durable aggregate usage rows rather than materializing every simulation result.
- Result-family intelligence analyzes a bounded recent sample while separately reporting the true total result count.
- Field availability filters are pushed into SQLite instead of loading the entire availability table and filtering in Python.

### Legacy database reliability

Migration `20260924_09` adds performance indexes and repairs known compatibility columns. Startup also performs a narrow idempotent compatibility check for historical databases whose migration stamp advanced without actually receiving legacy `sim_results` fields such as `test_period`. It never drops or retypes user data.

### Cache policy semantics

ACE now makes the intended distinction explicit:

- **Fresh** — no exact-cache lookup; submit new BRAIN work as quickly as validation allows.
- **Prefer cache** — bulk exact-cache lookup first, then submit only misses.
- **Cache only** — local/offline exact-cache lookup and no BRAIN session requirement.

Caches are accelerators only. SQLite remains the durable source of truth.

### Windows release integration

- The executable includes Alembic configuration and migration assets, so existing installations receive the database upgrades when launching the packaged app.
- The original maintainer signing identity under `~/.ace_studio_keys` is retained.
- No Osmosis allocator routes, service or UI are included. Empty compatibility migrations preserve the revision chain for existing databases.
- A copy of the previous desktop database upgraded successfully to `20260924_09`, with unchanged existing-table row counts and a clean SQLite integrity check.
- See [the local performance review](LOCAL_PERFORMANCE_REVIEW_2.3.20.md) for the next recommended optimizations.
- Validation: 224 backend tests passed, frontend production build passed, and the packaged executable served the frontend and upgraded its isolated database to `20260924_09`. Live BRAIN simulations and LLM generation were not exercised by these checks.

---

## ACE Studio v2.3.19

### AutoPilot operator-contract hardening

- AutoPilot now performs an independent required-argument/arity validation pass before any candidate reaches simulation.
- The validator no longer relies solely on the same local Operator Atlas signature used by generation, preventing stale/partial metadata from validating malformed expressions.
- Conservative bundled REGULAR signatures provide a minimum arity floor when a locally synchronized operator row incorrectly contains no required parameters.
- Operator-Atlas proposal generation repairs incomplete local contracts before constructing calls.
- Invalid expressions such as `greater_equal()` are rejected before BRAIN submission.
- AutoPilot neutralization `NONE` is hard-excluded. If `NONE` is the only neutralization BRAIN exposes for a region/delay, AutoPilot refuses that context rather than silently using it.
- Existing per-candidate universe/neutralization diversification remains active across all remaining valid neutralizations.

---

## ACE Studio v2.3.18

### AutoPilot context diversification

- Stage 1 assigns candidates across all BRAIN-valid universe/neutralization pairs in a diversity-first balanced schedule.
- No context pair repeats until the valid pair space is exhausted.
- Stage 2 moves every surviving expression to a different context whenever at least two valid pairs exist.
- A one-expression run therefore still receives cross-context validation when BRAIN exposes alternatives.
- Explicit per-expression simulation configurations avoid the Cartesian explosion that would occur if every expression were simulated in every context.
- AutoPilot live sample cards show the assigned universe and neutralization.
- Live telemetry and completed-run summaries report context coverage.
- Existing field/operator diversity, full REGULAR Operator Atlas generation, two-stage robustness ranking, and session safety remain unchanged.

---

## ACE Studio v2.3.17

### Osmosis command-centre UI

- Critical actions are always visible in a compact sticky top-right command cluster: Evaluate, Build Plan, Clear Points, Check Zero, Apply 100k.
- Disabled actions remain visible, so the workflow never hides the next step.
- Removed the full-width workflow/action strips from Osmosis.
- Allocation methods are compact selectors rather than tall cards while preserving all three methods.
- Auto / Fixed / Range controls and funded-count inputs remain visible directly beneath the method row.
- Current plan status is surfaced before the ranking table, including funded count, exact 100,000 total, combined Sharpe, and BRAIN zero-state.
- Ranking and allocation tables use smaller row density and bounded heights so the page fits substantially more information above the fold.
- Existing Smart/Fast/Full evidence modes, scope persistence, ace_lib point clearing, zero readback verification, and exact apply verification are unchanged.

---

## ACE Studio v2.3.16

### Osmosis adaptive evidence funnel

Osmosis no longer needs to fetch every expensive evidence class for every alpha in normal use.

- **Fast**: local screen for every eligible alpha, diverse PnL shortlist, local pairwise correlation and portfolio optimization. No forced live self/prod/PowerPool stage.
- **Smart (default)**: local screen for every alpha, adaptive diverse PnL shortlist, block-bootstrap stability, successive elimination, bounded shortlist expansion when the frontier is unstable, and finalist-only live self/prod/PowerPool/submission validation.
- **Full**: exhaustive historical and live evidence for every eligible alpha.

All modes preserve Auto/Fixed/Range funded-count controls, exact 100,000-point allocation, correlation-as-cost semantics, ace_lib point clearing, zero-state verification, and post-apply readback. Smart/fast plan ledgers still contain every eligible alpha; names stopped by the funnel remain auditable at zero points with their evidence tier recorded.

The Osmosis UI persists evidence depth alongside scope/method/size policy and shows LOCAL, PNL, or FULL evidence tiers in the robustness ranking.

---

## ACE Studio v2.3.15

v2.3.15 is an Osmosis and AutoPilot interaction-reliability release.

### Osmosis

- Allocation method cards and Auto / Fixed / Range controls are visible as soon as a scope is selected, including while Deep Evaluation is still running.
- Users may choose the method and funded-count policy before or during evidence collection; only Build Plan is gated on completed evidence.
- Deep Evaluation no longer resets a user-selected Fixed/Range policy back to Auto.
- Selected Osmosis scope, method, funded-count policy, point cap, and related controls persist across route navigation and reloads.
- Run Deep Evaluation, Build Plan, Clear Points, Check Zero State, and Apply & Verify show explicit loading spinners for the full long-running action state.

### AutoPilot

- Start and Stop actions show explicit loading/spinner feedback for long-running work.
- Research controls are locked while a run is active so the visible configuration cannot diverge from the running payload.
- Research-universe preview exposes an explicit loading state while local fields/context are being validated.

---

## ACE Studio v2.3.14

v2.3.14 makes the Osmosis allocation workflow explicit and reliable after deep evaluation.

- The three allocation methods are always visible immediately after analysis: **2Y PnL · Max Combined Sharpe**, **Historical Quality · Year-by-Year**, and **LLM Quality Analyst**.
- Allocation controls now appear **above** the robustness ledger instead of below a tall table, and remain sticky on wide screens while the ranking is reviewed.
- Portfolio-size policy is explicit with **Auto / Fixed / Range** segmented controls. **Auto is the default**; ten remains only the minimum constraint.
- The workflow rail now reflects the real sequence: Deep evaluate → Choose allocation → Review plan → Clear / Apply / Verify.
- Deep-analysis progress and plan-building/LLM progress are labeled separately.
- Job polling terminates cleanly if a job status becomes unavailable instead of spinning indefinitely.
- Frontend fallbacks keep all three method names/descriptions visible even if method metadata is temporarily unavailable from the scope report.
- Existing clear-through-`ace_lib`, zero-state verification, exact 100,000-point validation, and read-back verification remain unchanged.

---

## ACE Studio v2.3.13

v2.3.13 fixes stale AutoPilot lifecycle state. AutoPilot only displays a running state when the current backend process owns a live worker. Interrupted, cancelled, completed, failed, and orphaned jobs no longer lock the Start button or display “AutoPilot is running”. AutoPilot jobs interrupted by a backend restart are explicitly non-resumable in this release and are presented as historical interrupted runs rather than active work.

---

## ACE Studio v2.3.12

AutoPilot live-workbench release.

### AutoPilot

- Fixed the live progress contract: AutoPilot no longer remains visually stuck on `planning` while BRAIN simulations are active.
- Added a stable nested live progress view containing high-level AutoPilot stage plus the lower-level simulation engine phase.
- Added live generated-candidate samples before a run completes, including proposal source, field count, operator count, and Stage-1 scores when available.
- Added explicit four-stage workflow: Prepare, Screen, Validate, Rank.
- Redesigned configuration controls as sharp segmented/preset buttons for field mode, candidate budget, operator ceiling, and BRAIN concurrency.
- Added live proposal/validation/survivor/worker/queue/completion telemetry and a visible progress bar.
- Stage 1 and Stage 2 status remain stable while the shared simulation engine moves through submit, poll, and stats phases.
- AutoPilot jobs now participate in the BRAIN-session reserve guard because they perform live simulation work.

### Compatibility

The public workspace remains `/autopilot`; the existing `/api/forge` API and `forge:*` persistent settings keys remain compatible.

---

## ACE Studio v2.3.11

### AutoPilot diversity

- AutoPilot adds an Operator-Atlas proposal arm backed by the full available REGULAR operator catalog.
- Candidate ordering rotates primary datafields before reuse when the selected field pool permits it.
- Operator signatures are rotated before reuse, then individual operator reuse is balanced.
- Max operators is a ceiling: a value such as 4 allows candidates with one, two, three, or four operators.
- Operator calls are built from parsed parameter contracts, including keyword parameters and conservative type compatibility.

### Lightweight dataset and field mounting

- Data Explorer mounts selected datasets incrementally instead of requesting and rendering every selected dataset in one large wave.
- Client-side mounted field metadata has a bounded budget and visible mounting progress.
- Field rendering is windowed in 500-row increments.
- Large dataset/field arrays are no longer persisted into localStorage; SQLite remains the durable source of truth.
- Selected datafields can be sent directly to AutoPilot in addition to Alpha Lab, Strategy Lab, and Template Studio.

### System Overview accuracy

- Adds Simulations Left Today, calculated against the 5,000 daily allowance from the authoritative daily activity record.
- Active pyramid scopes no longer count every historical pyramid row that ever contained an alpha; the dashboard queries the current period and counts qualifying formulated scopes.

### Osmosis clearing

- Clearing no longer PATCHes `osmosisPoints: 0`, which BRAIN rejects.
- ACE now uses the vendored `ace_lib.set_alpha_properties(..., osmosis_points=None)` removal contract for zeroing a scope.
- Every clear operation performs a live readback and requires every target alpha in the selected region/delay scope to resolve to zero before Apply is unlocked.

---

## ACE Studio v2.3.10

### AutoPilot

The autonomous symbolic search workspace is now presented as **AutoPilot** throughout the product. The existing internal `/api/forge` contract and persisted `forge:*` browser keys remain compatible, while the product route and navigation use `/autopilot`. Background jobs are labeled `autopilot`.

### System Overview

System Overview is intentionally reduced to a sharp operational dashboard. Recommended Evidence Checks, evidence-allocation panels, research funnels, and the autonomous-controller tab are removed from this page.

The page now reads the real BRAIN account structures verified from `/users/self` and related account endpoints and displays only useful overview data:

- account level / approval state without exposing email, name, phone, or address;
- IS / OS / PROD alpha summary;
- simulation activity for yesterday, current month, previous month, YTD, and total;
- submission activity for the same periods;
- local submitted-alpha ledger count;
- active pyramid scopes and multiplier summary;
- catalog field/context counts;
- canonical background task state from ACE's job registry;
- direct workspace shortcuts, including AutoPilot and Osmosis.

The live overview endpoint uses the already-valid ACE BRAIN session and never initiates authentication. Responses are cached briefly in memory and can be explicitly refreshed from the UI.

Operator/data-field/dataset account-activity cards are deliberately not shown because the corresponding tested BRAIN activity endpoints returned 404 and ACE does not fabricate replacements.

---

## ACE Studio v2.3.9

### Osmosis Allocator

- Deep evaluation is now a separate first phase. ACE refreshes real two-year daily PnL, yearly statistics, self correlation, production correlation, submission checks and available raw IS/OS/train/test evidence for every active REGULAR alpha in the selected region/delay.
- The ranking is robustness-first. Missing OS/train/test evidence remains unknown rather than being fabricated or treated as failure.
- Portfolio size is selected only after the evidence ranking is visible. Fixed, range and automatic sizing can fund any valid count from 10 through the full usable universe.
- The optional LLM method uses sequential batches plus a second-pass critic rather than one shallow request. No artificial delays are introduced.
- Applying a plan is deliberately two-step: clear all existing REGULAR-alpha Osmosis points in the scope to zero and verify read-back, then apply the new 100,000-point plan and verify read-back again.

### Alpha Forge

Alpha Forge is a new autonomous non-evolutionary workflow. After the user selects datasets/fields and starts one run, ACE:

1. reads the locally cataloged fields,
2. builds a grammar-constrained proposal pool from typed grammar, enumeration, templates and historical-neighbor search,
3. uses a Thompson-sampling strategy portfolio to diversify proposal sources,
4. validates operator syntax/parameters locally,
5. automatically chooses BRAIN-valid universe and neutralization contexts for the active region/delay,
6. runs broad first-stage simulations,
7. keeps the strongest candidates, and
8. robustness-tests survivors in a second valid context before final ranking.

This is intentionally separate from Evolution: Alpha Forge does not mutate generations. It spends the BRAIN budget on broad symbolic discovery plus successive evidence filtering.

---

## ACE Studio v2.3.8

v2.3.8 extends the v2.3.7 Osmosis release with portfolio-size intelligence, faster incremental cataloging, and sharper Simulation/Evolution workspaces.

### Osmosis allocation

- Every usable active REGULAR alpha in an eligible region/delay scope is evaluated before funding decisions are made.
- Ten alphas is a minimum constraint, not a target.
- Portfolio-size policy is explicit: **Auto**, **Fixed**, or **Range**.
- Auto can fund any number from the minimum through the complete eligible universe when the combined portfolio remains near the best 2Y Sharpe frontier.
- Rejected candidates remain visible with zero points and a reason.
- The primary allocator remains SciPy SLSQP maximization of combined Sharpe from the latest two years of daily PnL.
- Historical Quality and optional LLM Quality remain separate methods.
- Correlation is a priced risk cost rather than a veto; exceptional robustness/quality may justify correlated capital while a residual correlation penalty always remains.

### Data Catalog

- Regional and account-wide methods now have independent **D1 / D0 / Both** selectors.
- Sync strategy is separate from execution speed: **Incremental**, **Verify & Fill**, or **Full Refresh**.
- Incremental skips complete local dataset/field work and fetches only missing resources.
- Verify & Fill refreshes the cheap dataset index, then fills only missing fields.
- Identical remote catalog requests that overlap in time are coalesced into one HTTP request.
- Local field reuse is conservative: equivalence is used only when the exact target field set already exists and matches a completed donor fingerprint; ACE never assumes two universes are interchangeable.
- Regional planning shows known remote work before starting.
- Universe controls use a responsive content-driven grid and can no longer overflow or sit behind the run bar.
- There is one Resume control; by default it targets the newest resumable job compatible with the currently active regional/global method, region and delay selection, while the dropdown still exposes older resumable jobs.

### Evolution Lab

- Live Evolution concurrency defaults to **3** and can be increased by the user up to 8.
- The backend enforces a minimum concurrency of 3 for Live Evolution requests.
- The `Live Evolution running` state is driven only by canonical backend job states (`running`/`cancelling`). A stale persisted job ID is cleared instead of being presented as active.
- Live diagnostics, progress, research-space intelligence, and run history live in a toggleable fixed right-side sheet.
- The main right workbench is reserved for evolved-alpha results and persisted replay results.

### Simulation

- Reworked into a sharper two-pane execution workbench with a dedicated command bar.
- Configuration, resource policy, gates and run controls are visually separated from results/follow-up studies.
- Results use a stable, scrollable professional pane with sticky headings and stronger execution-state visibility.

### Settings

- Theme selection has been removed from Settings. Theme remains available only from the global header.
- Settings remains a minimal control surface for tags, updates, AI providers/models/keys, and product information.

### Compatibility

- ALL-region simulations continue to use BRAIN alpha type `REGION_AGNOSTIC`; ordinary regions continue to use `REGULAR`.
- Existing v2.3.7 databases and research state remain compatible.

---

## ACE Studio v2.3.7

v2.3.7 is built directly from the v2.3.6 source line and restores Osmosis as an explicit, auditable allocation workspace while tightening simulation/context safety and simplifying the research UI.

### Osmosis allocation

- **Main method — 2Y PnL · Max Combined Sharpe:** downloads/caches the last two years of submitted-alpha daily PnL and uses `scipy.optimize.minimize(..., method="SLSQP")` to maximize the combined portfolio Sharpe under long-only, minimum-holding, concentration and exact-100,000-point constraints.
- **Historical Quality:** a separate non-LLM allocator using core metrics, year-by-year consistency, robustness, efficiency and PnL diversification.
- **LLM Quality Analyst:** an explicitly optional method that adds semantic/economic review to the quantitative evidence. The LLM does not perform the integer point arithmetic.
- Only active submitted **REGULAR** alphas are candidates; decommissioned/inactive/unsubmitted records are excluded.
- Scope is region × delay. A scope must have at least 10 usable active regular alphas; every valid plan funds at least 10 and totals exactly 100,000 points.
- Correlation is treated as a risk cost rather than an automatic veto. Exceptional quality/robustness may earn bounded correlation relief, but measured correlation risk is never removed entirely.
- Apply is explicit: ACE revalidates type/status/scope against BRAIN, snapshots existing points, writes the plan, reads it back, and attempts rollback on failure.

### Simulation type safety

- Simulations whose region is `ALL` are submitted as BRAIN alpha type **`REGION_AGNOSTIC`**.
- Other regions continue to use `REGULAR` for regular FastExpr simulations.
- The rule is enforced centrally in the simulation service so manual runs, queues, reruns and dependent workflows use the same behavior.

### My Alphas

- My Alphas remains mounted after its first visit, preserving loaded rows and UI state while navigating elsewhere.
- Reruns are locked to the alpha's own region. If original settings are unavailable, ACE may substitute only settings that BRAIN exposes for that same region; it never borrows settings from another region.
- The shared/cross-region rerun-settings selector was removed.
- “Send IDs to Portfolio” was removed; **Copy IDs** remains available for any selected set.
- The durable submitted-alpha ledger remains SQLite-backed and is refreshed only by explicit fetch/refresh actions.

### Data Catalog and Data Explorer

- Removed the large speed strip. Safe / Adaptive / Fast controls now live compactly in the catalog header.
- One **Resume** control lives at the top right. It defaults to the most recent interrupted run and a dropdown allows choosing a different run.
- Regional/global method panels are taller and no longer hide their action controls behind clipped overflow.
- Dataset rows now expose `fields ready` / `fields missing` for the active context, with filters and one-click selection for either group.

### Settings and visual system

- Settings is now a flat, minimalist corporate control surface rather than a grid of cards.
- The Data Management section was removed from Settings UI; Workspace, AI & Models, and About remain.
- Primary controls/panels use tighter geometry and reduced radii throughout the site.

### Schema compatibility

Some v2.3.6 databases were previously stamped with experimental Osmosis revision `20260920_07` even after the feature source had been removed. v2.3.7 restores that revision as a compatibility marker and upgrades to `20260922_08`, replacing only obsolete Osmosis-owned tables while preserving alpha, catalog and research data.

---

## ACE Studio v2.3.6 — Session continuity

This release fixes unexpected returns to the landing page during research when a previously verified BRAIN session encounters a temporary probe failure.

- Keep a locally verified session active through transient BRAIN timeouts while its known expiry remains in the future; an explicit unauthorized response still ends it.
- Keep the workspace mounted when a frontend status poll fails temporarily.
- Show session verification before sign-in on startup, with a manual sign-in option if verification remains slow.
- Confirm the local sign-in endpoint accepts POST and returns the biometric challenge state.
- Preserve the established Ed25519 release-signing identity and exclude Osmosis features.

Verification: 201 backend tests passed and the production frontend build completed.

---

## ACE Studio v2.3.5 — Evolution workspace and release identity

v2.3.5 improves Evolution Lab presentation and restores ACE Studio's established release-signing identity.

### Changes

- Restyled the Preview and Live Evolution selector so both research paths are clear and usable.
- Keeps generated Preview candidates prominent in the right-side expression ledger.
- Moves dense Preview and Live intelligence into expandable sections.
- Signs releases exclusively with the verified maintainer key pair under `~/.ace_studio_keys`.
- Rejects alternate signing identities and disables automatic release-key replacement.
- Excludes the experimental Osmosis Allocator from this release.
- Updates all source and interface version markers to 2.3.5.

### Verification

- 198 backend tests passed.
- Frontend production build passed.
- Signed PyInstaller archive independently verified.
- Release contains no Osmosis modules and no private signing material.

---

## ACE Studio v2.3.4 — Creator attribution and Creator Corner

v2.3.4 adds clear, restrained creator attribution without interrupting research work.

- The sign-in landing page identifies Fred Mwaniki as ACE Studio's creator.
- The workspace footer carries a compact creator credit.
- Settings includes an About section describing the creator, product and local-first operating model.
- The header includes an animated Creator Corner with rotating messages and a direct action to read Fred's WorldQuant BRAIN posts.
- Creator Corner can be minimized for seven days, respects reduced-motion preferences and stays out of narrow layouts.
- Product language uses “Alpha Research Lab” consistently instead of “Research OS.”

The release also retains private-update token compatibility introduced in v2.3.3.

---

## ACE Studio v2.3.3 — Destructive Sign Out & Lock

v2.3.3 makes the global **Sign out & lock** action a real authentication teardown rather than a soft in-memory restart.

### Behavior

Before sign out ACE displays an explicit warning that:

- the saved BRAIN session will be deleted from this computer;
- the workspace will lock immediately;
- a fresh BRAIN login is required before ACE can be used again;
- research data, catalogs, templates, settings and API keys are not deleted.

After confirmation ACE safely requests cancellation of BRAIN-dependent jobs, clears the active in-memory session and pending biometric/login state, deletes `~/secrets/session.pkl`, clears cached session/profile metadata, removes recognized legacy `session.pkl` copies that could otherwise be migrated back at startup, and returns the UI to the locked landing page.

The old `/api/session/restart` endpoint remains a soft diagnostic reset and is no longer used by the sign-out button. The user-facing action calls `/api/session/logout`.

### Documentation

The README documentation hub continues to describe the complete system. Session/logout semantics are documented in:

- `docs/ACE_STUDIO_SECURITY_AND_SESSIONS.md`
- `docs/ACE_STUDIO_USER_GUIDE.md`
- this release note

The Documentation Index links the current and historical release notes so implementation history remains discoverable.
### Sharing hotfix: missing-session safety

The shareable v2.3.3 package also includes a narrowly scoped session hardening backport. A missing, empty, unreadable, corrupt, or concurrently removed `~/secrets/session.pkl` is treated as a normal signed-out state rather than a server error. Startup/status polling never creates or resurrects a BRAIN session, legacy project/cwd session files are not migrated into the canonical secrets directory, and authentication begins only after the user explicitly starts the login flow. Sign out also treats an already-missing session file as success.

---

## ACE Studio v2.3.2

### Evolution neutralization policy

Evolution Preview and Live Evolution now exclude `NONE` from the neutralization pool at the UI, API market-space resolver, preview settings generator, live settings scheduler, and resumed-run execution guard.

All remaining BRAIN-valid neutralizations for the active instrument/region/delay have equal prior importance. Neutralization is intentionally removed from the TPE optimizer so historical fitness cannot permanently bias the categorical choice. ACE uses deterministic balanced rotation instead:

- **Preview** distributes generated candidates across the eligible neutralizations with counts differing by at most one.
- **Fast Live Evolution** keeps one BRAIN settings group per generation for speed, but rotates the generation neutralization across the full pool.
- **Balanced Live Evolution** uses up to two settings groups and balances the eligible neutralizations across those groups.
- **Deep Live Evolution** assigns neutralizations candidate-by-candidate with balanced exposure.
- **Robustness promotion** continues to test valid cross-configuration evidence without ever scheduling `NONE`.

This policy changes only Evolution settings allocation. It does not change alpha expressions, BRAIN gates, Fitness, Sharpe, universes, decay, or truncation semantics.

---

## ACE Studio v2.3.1

Branding and My Alphas compatibility update.

- Restores the original `ace-studio.png` mark as favicon, sidebar mark, and landing-page mark.
- Keeps `ACE STUDIO` on one line in sidebar and landing wordmarks.
- Adds Regular/Super Alpha filtering and type badges in My Alphas.
- Historic alpha reruns now validate universes against current BRAIN options; retired universes are replaced by a currently offered universe before live simulation.
- Original-setting My Alphas queue labels disclose universe replacement when it occurs.

---

## ACE Studio v2.3.0 — My Alphas and complete category bootstrapping

### Data Catalog

Selected-category global syncs now perform a complete dataset discovery in every missing account-valid context before category-filtered field downloads are planned. This fixes the half-catalog state where the requested category's fields were downloaded but Data Explorer still refused the region because no complete dataset catalog had been established.

The rule is now:

1. discover and persist the complete dataset index for each missing context;
2. mark that dataset discovery as a complete context catalog;
3. download fields only for the requested category/categories;
4. preserve resumability and missing/stale refresh policies.

### My Alphas

Research Footprint is replaced in the product navigation by **My Alphas**. The underlying historical snapshot table remains the shared local ledger so old footprint data is immediately visible without refetching.

`Fetch / refresh all submitted alphas` queries the full available submitted-alpha history. ACE recursively splits date windows whenever a BRAIN result range is too large for safe offset pagination, removing the old practical 1,000-alpha truncation risk.

My Alphas supports region/delay/universe/status filtering, multi-selection, direct Evolution handoff, Portfolio Lab ID handoff, copy actions, and two Simulation rerun modes.

#### Simulation reruns

- **Shared settings**: all selected expressions use one editable Simulation context.
- **Original settings**: selected alphas are grouped by their stored original instrument, region, delay, universe, neutralization, decay and truncation settings and loaded into the Simulation Batch Queue.
- My Alphas reruns preset `test_period=P2Y0M0D` (two years).

### System Overview

Account activity metrics move out of the alpha-ledger screen and into System Overview. My Alphas remains alpha-focused.

### Resource Policy terminology

Resource Policy is execution geometry only:

- Custom: manual caps;
- Economy: conservative geometry;
- Balanced: normal bounded throughput;
- Aggressive: higher bounded parallelism/retries;
- Adaptive orchestration: geometry may change inside the selected caps based on operational evidence.

It never changes expressions, market settings, gates, Sharpe or Fitness.

---

## ACE Studio v2.2.0 — Full Research OS Release

`v2.2.0` promotes the blueprint-complete release candidate line to the first full source release.

### What changed after RC3

- **Session-independent startup health.** `run.sh` and `run.bat` now wait on `/api/healthz`, a public data-free endpoint that never inspects or validates BRAIN session state. A missing `session.pkl` is a normal signed-out condition; ACE starts and presents the landing page. Authentication begins only after the user explicitly starts the login flow.
- **Research APIs remain locked.** The health endpoint does not weaken the workspace gate; all research/data APIs still require an active BRAIN session.
- **System Overview redesign.** Raw evidence kinds such as `baseline` are translated into human tasks. Baseline/reference evidence is explicitly explained as a zero-fresh-call promotion of an existing completed trial, not a market benchmark. Autonomous controls live in a separate tab.
- **Settings redesign.** User-profile/session controls and the Settings-level sign-out action are removed. Settings is now a fixed-height three-section workspace: Workspace, AI & Models, and Data & Maintenance. The page itself does not scroll on desktop; long lists scroll inside their cards.
- **Canonical ACE mark.** The landing-page `LogoMark` is now the same mark used by the sidebar wordmark, collapsed sidebar and favicon.
- **Launcher parity.** Linux/macOS and Windows source launchers use the same session-independent health contract.

### Authentication behavior

Starting ACE Studio must never trigger an interactive BRAIN login. When no session exists, FastAPI starts normally and the frontend displays the locked landing page. Only the explicit login endpoints can begin authentication.

### Evidence terminology

Internally ACE stores an evidence kind named `baseline`. In product UI this is shown as **reference evidence**: an already-completed normalized trial selected as the reference for later ablation, sensitivity and transfer comparisons. It does not spend a new BRAIN request.

---

## ACE Studio v2.2.0-rc.2

This release candidate is a UX, authentication, and documentation hardening pass over the blueprint-complete v2.2.0-rc.1 architecture.

### Primary changes

- Full frontend and backend session gate. No research shell/API access exists without a BRAIN session.
- New product landing/sign-in experience with a dedicated ACE Studio visual preview.
- Explicit sign-out that returns the product to the locked landing page.
- Data Explorer semantic intelligence moved into compact optional drawers.
- Strong selected-data workflow launcher answering what to do after field selection.
- Portfolio Lab rewritten into four task-oriented workflows.
- Research Graph rewritten into Lineage, Evolution Replay, Research Coverage, and PnL Cluster views.
- Template Studio upgraded with editable research recipes, staged composition, structure diagnostics, clearer binding design, typed variant stage, and output review stage.
- Circular loading indicators fixed globally, including environments that advertise reduced motion.
- Transfer Lab returned to the core cross-region / D0-D1 comparison experience; provider/benchmark configuration is no longer part of its default UI.
- Settings rewritten as compact cards/sections and FRED removed from the user-facing key/provider list.
- New comprehensive documentation index, user guide, workflow guide, feature reference, security/session guide, and UI guide.

### Compatibility

The Research-OS persistence model and blueprint-complete backend services are retained. Advanced/legacy independent-regime backend records remain readable for existing research history, but the default Transfer Lab no longer exposes provider configuration controls.

---

## ACE Studio v2.2.0-rc.3

Hotfix release for the session-gated landing page introduced in rc.2.

### Fixed

- Fixed the Vite dependency-scan failure caused by `LoginGate.tsx` importing a non-existent named `Logo` export.
- `LoginGate.tsx` now uses the canonical `LogoMark` component.
- `Logo.tsx` also exports a backward-compatible `Logo` alias so legacy/new auth surfaces cannot fail on the old symbol.

No research algorithms, persistence semantics, BRAIN request behavior, or API routes changed in this hotfix.

---

## ACE Studio v2.2.0-rc.1 — Research OS Blueprint-Complete Release Candidate

### Status

`v2.2.0-rc.1` is the first ACE Studio build in which the Research-OS blueprint (P0–P10) is **code-complete**. This is a release candidate, not a claim that external live-environment certification has already happened.

Two external gates remain before a fully release-certified tag:
1. a clean supported-machine frontend install/build plus Linux and Windows startup certification;
2. a bounded live-account BRAIN smoke suite.

### Final blueprint closure delivered in this RC

#### Research Graph and replay
- Shared provenance graph for candidates, immutable lineage, Evolution generations, portfolio genomes, hypotheses/revisions, experiments and notebook links.
- Search and deep links from Evolution Lab, Portfolio Lab and Hypothesis Studio.
- Generation filtering/replay controls and a node inspector.
- Search-space coverage/heatmap and explicit measured PnL/correlation clustering in the same analysis workspace.

#### Empirical transfer and clustering
- Transfer ranking distinguishes exact-expression evidence, same-fields/family evidence, broader structural evidence, catalog-only compatibility and incompatibility.
- Ranking is descriptive and makes no hidden BRAIN call.
- PnL/correlation clustering is explicitly user-triggered, supports signed or absolute correlation semantics, blends measured correlation with Alpha-DNA distance, and excludes missing histories rather than imputing them.

#### Hypothesis and notebook closure
- Evidence-to-decision support for continue/refine/retire/inconclusive outcomes.
- New immutable revisions preserve the complete prior hypothesis state; ACE does not silently rewrite a thesis from descriptive evidence.
- Notebook entries can store bounded reference-only links, screenshot references and file references.

#### Evidence-gated higher-order autonomy
- 3+ field research is off by default.
- It becomes executable only after enough usable lower-order multi-field evidence exists in the same region/delay and the learned posterior clears the configured gate.
- Higher-order formulas must genuinely contain every frozen field.
- Shared market context and exact fields/datasets/universe/neutralization are immutable action provenance; no silent field or universe substitution is allowed.

#### Controller audit and reproducibility
- Human-readable controller audit trace shows frozen snapshot, priorities, strategy allocation, exact actions, fields/datasets, market context, fresh budget usage, results and immutable autonomy audit events.
- Any normalized trial now has a generic reproducibility capsule containing its exact candidate/configuration/trial fingerprints, expression, configuration, metrics, Alpha DNA, experiment context and a compatible fresh reproduction request.

#### Release hardening
- SQLite backup uses the online backup API rather than a raw live-file copy and validates the snapshot with `PRAGMA integrity_check`.
- Large-library Research Graph search is bounded and regression-tested.
- External provider destinations remain fixed/allowlisted; the FRED adapter has no arbitrary user-controlled destination URL.
- Archive hygiene rejects runtime databases, secrets, logs, environments, installed dependencies and caches.

### Database and migration

No new schema migration is required in this RC. Alembic remains at:

`20260919_06`

The release keeps the existing startup adoption/migration/recovery behavior. Back up the current ACE database before replacing an older build.

### Upgrade from v2.1.5

1. Stop ACE Studio cleanly.
2. Back up the existing ACE database using the Settings backup action or a known-good external copy.
3. Extract `v2.2.0-rc.1` to a new directory rather than overwriting the old source directory.
4. Carry over only intended runtime configuration/secrets through the supported settings/configuration path; do not copy `.venv`, `node_modules`, caches or old generated build output.
5. Start ACE normally. Schema head remains `20260919_06`.
6. Run a small local smoke flow before using larger simulation budgets.

### Evidence and safety invariants retained

- Missing evidence is never silently converted to zero or failure.
- Runtime/API failure is not alpha failure.
- Alpha PnL never defines independent market regimes.
- Novelty is not predictive fitness.
- Portfolio selection objectives are not fabricated portfolio Sharpe; combined-PnL metrics are reported only when an aligned portfolio PnL path is actually constructed.
- Autonomous work remains previewable, bounded by fresh-call budget, pausable, resumable, branchable, terminable and auditable.
- Region/delay/universe/neutralization/field compatibility is enforced in backend services, not only in the UI.

### External release-certification gates

The RC source can be considered blueprint-complete when its automated checks are green. A final release should not be called fully certified until:

- `npm ci` and `npm run build` pass on a clean supported environment;
- Linux and Windows launchers are smoke-tested on their target operating systems;
- the bounded real-account BRAIN smoke suite described in `ACE_STUDIO_FINALIZATION_CHECKLIST.md` passes without unintended production submission.
