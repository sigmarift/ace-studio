# ACE Studio — Developer Guide

This is the guide for anyone who wants to **modify** ACE Studio. If you only want to
*run* the app, see the end‑user [README.md](README.md) instead.

ACE Studio is a local, single‑user web app that wraps the WorldQuant BRAIN alpha
workflow. A FastAPI backend talks to BRAIN and to several LLM providers; a single
static HTML page is the whole UI. Everything runs on `http://127.0.0.1:8765`.

---

## 1. Run from source

You do **not** need `run.bat` for development. From the project root:

```bash
python -m uvicorn app:app --app-dir studio --port 8765
```

- Python 3.10+ (the shipped launcher targets 3.12).
- Install deps once: `pip install -r studio/requirements.txt`.
- Open `http://127.0.0.1:8765`.

**Auto‑update is disabled on dev machines.** `run.bat` / `run.sh` skip the updater when a
`.git` folder exists in the studio folder *or its parent* (see `run.bat:15‑16`,
`run.sh:15`). Because you work inside a git clone, your local edits are never overwritten.

There is a `.claude/launch.json` config named `ace-studio` (port 8765) for the preview
tooling; it just runs the uvicorn command above.

---

## 2. Architecture at a glance

```
Browser (studio/ui/index.html — one file: HTML + CSS + vanilla JS)
   │  fetch() JSON
   ▼
FastAPI (studio/app.py)  ── validates, orchestrates, returns JSON
   │            │                 │                  │
   ▼            ▼                 ▼                  ▼
session_    validator.py    llm_providers.py     alpha_store.py
manager.py  (pre‑flight)    (multi‑LLM)          (SQLite results)
   │
   ▼
ace_lib.py  ── the vendored BRAIN engine (HTTP client, auth, simulate)
```

Long operations (generation, simulation, sweeps) do **not** block the request. They are
handed to `jobs.py`, which runs them on background threads and exposes progress via
`GET /api/jobs/{id}`. The UI polls that endpoint.

---

## 3. File map (`studio/`)

| File | Responsibility |
|---|---|
| `app.py` | FastAPI app. All HTTP endpoints, request models (Pydantic), and the glue between the UI and every subsystem. **Start here.** |
| `ace_lib.py` | Vendored BRAIN engine: `SingleSession`, auth, `check_session_timeout`, datafields, simulation. Treat as a library; avoid editing. |
| `session_manager.py` | The **only** place that owns the BRAIN session (`session.pkl`). Login, biometrics, validity probing, soft reset. See §5. |
| `validator.py` | Static pre‑flight validation of FastExpr alphas against your live operator list. Case‑insensitive `OperatorRegistry`. |
| `llm_providers.py` | Provider‑agnostic LLM layer (Claude/Gemini/OpenAI/DeepSeek/Groq/HF). `MultiLLM`, `friendly_error()`, fatal‑vs‑retryable classification. |
| `alpha_store.py` | SQLite store (`ace_studio.db`): dedup + persisted promising alphas and stats. |
| `jobs.py` | Tiny background‑job registry for long tasks. Mirrors start/done/error into the platform log. |
| `keys.py` | Persistent API‑key store. |
| `platform_log.py` | Thread‑safe in‑memory ring buffer surfaced in the **Logs** tab. Categories: `session`, `ace`, `web`, `job`. |
| `wqb_data.py` | Enhanced datafield fetching/analysis helpers. |
| `wqb_llm.py`, `wqb_options.json` | LLM prompt helpers and option metadata. |
| `helpful_functions.py` | Misc BRAIN helpers. |
| `templates.json` | Built‑in alpha templates. |
| `reset_for_sharing.py` | Scrubs personal/account data before sharing. |
| `ui/index.html` | The entire frontend (see §7). `ui/favicon.svg`. |
| `run.bat` / `run.sh` | Launchers: install Python + venv, run the updater, start uvicorn, open the browser once it answers. |
| `_update.ps1` | The auto‑updater (Windows). See §9. |
| `package_for_sharing.bat` | Builds a clean shareable zip on the Desktop. |
| `update_url.txt` | **Committed.** GitHub zipball URL the updater pulls from. |
| `update_token.txt` | **Git‑ignored — never commit.** Read‑only token for a private repo. |

---

## 4. Request lifecycle

1. UI calls a JSON endpoint in `app.py`.
2. Endpoints that touch BRAIN call `_require_session()` / `_session_or_none()` — they
   **read** the session, they never log in.
3. Data is fetched (datasets, fields, operators) and cached in module‑level dicts keyed by
   context (region/universe/delay/instrument type).
4. For generate/expand/simulate, the alpha text is built, then **validated** by
   `validator.py` before any simulation is queued.
5. Anything slow is dispatched to `jobs.py` and the endpoint returns a job id immediately.
6. Errors are caught by the global handler (`_json_errors`, `app.py:87`) which returns a
   clean JSON `{error: ...}` **and** writes a `web` entry to the platform log.

---

## 5. The session invariant (read before touching auth)

`session_manager.py` is the single source of truth for the BRAIN session, and it enforces
one rule above all:

> **Never start a login when a valid session already exists.** Login happens only when
> `session.pkl` is missing or the token has genuinely expired. A valid — or merely
> unreachable — session is never re‑authenticated.

Consequences for contributors:
- Workers call `require_session()`; it raises `SessionExpired` rather than logging in.
- The login flow is two‑step: `begin_login()` → (biometrics in the browser) →
  `complete_login()`. Both persist via atomic `session.pkl` writes under a single‑flight
  lock.
- `soft_reset()` clears the in‑memory session and reloads the pkl **without** killing the
  process — this backs the **Restart Session** button.
- `session_manager` imports `ace_lib as ace`; every engine call must be **`ace.`‑qualified**
  (e.g. `ace.check_session_timeout(s)`). A bare call raises `NameError` at runtime and
  breaks login — check for this class of bug when editing.

---

## 6. Backend API (selected)

All endpoints are in `app.py`. JSON in, JSON out.

| Method + path | Purpose |
|---|---|
| `GET /api/session` | Current session status for the UI. |
| `POST /api/login/begin`, `POST /api/login/complete` | Two‑step login (see §5). |
| `POST /api/session/restart` | Soft reset: clears caches + reloads pkl. |
| `GET /api/settings/options` | Regions/universes/etc., fetched live (`?refresh=1` to bust cache). |
| `GET /api/operators` | Operator list for an alpha type (feeds the validator). |
| `GET /api/datasets`, `POST /api/datafields` | Datasets and (deduped) fields for a context. |
| `POST /api/templates/expand` | Expand a `{field}` / `{field2}` template into concrete alphas. |
| `GET/POST /api/templates`, `POST /api/templates/suggest` | Manage and LLM‑suggest templates. |
| `POST /api/validate` | Pre‑flight a single expression. |
| `POST /api/generate`, `POST /api/generate/prompt` | AI generation grounded in your fields. |
| `POST /api/simulate`, `POST /api/sweep` | Queue simulation / config sweep (returns a job id). |
| `GET /api/jobs`, `GET /api/jobs/{id}`, `POST /api/jobs/{id}/cancel` | Background job control. |
| `GET /api/results`, `GET /api/insights`, `GET /api/sources/best` | Stored results + analytics. |
| `GET/POST /api/keys`, `GET/POST /api/providers`, `.../models`, `.../model` | LLM keys/providers/models. |
| `GET /api/logs`, `POST /api/logs/clear` | Platform log feed (backs the Logs tab). |

---

## 7. Frontend (`ui/index.html`)

The UI is **one self‑contained file** — no build step, no framework, no external CDN.
Plain HTML + CSS + vanilla JS.

- **Tabs** are declared in the `TABS`/icon maps near the top of the script. Each tab is a
  `<section class="page" data-p="…">`. `go(id)` switches the active page.
- **State** lives in a single `S` object.
- **Networking** goes through the `j(url, opts)` helper, which returns parsed JSON; error
  responses come back as `{error: "…"}` — always handle that shape.
- **Toasts:** `toast(msg, type)` where type is `ok | err | warn`. Prefer toasts over
  inline banners for transient feedback.
- **Logs tab** polls `GET /api/logs` every ~1.5s while visible (`startLogPoll` /
  `stopLogPoll`, wired in `go()`), rendering four category panels.

To add a tab: add it to the tab maps, add a `<section data-p="…">`, and (if it needs live
data) start/stop any polling inside `go()`.

---

## 8. Subsystem notes

**Datafields dedup.** BRAIN sometimes lists a field more than once across pagination.
`_dedup_fields()` (`app.py`) drops rows with null/empty `id` then
`drop_duplicates(subset="id")`, and the datafields endpoint reports both `fetched` and the
final `count` plus `duplicates` so the UI can show "N fields · X duplicate(s) removed".
Display and selection **must** use the same deduped set.

**Template expansion & VECTOR fields.** `_expand()` fills `{field}` and (for multi‑field
templates) `{field2}`. VECTOR fields must be reduced by a `vec_*` operator before other
operators accept them, so any VECTOR field is auto‑wrapped (e.g. `vec_avg(field)`). The
expand endpoint fetches the field metadata for the **union** of `field_ids` and
`field2_ids` so the types of both are known. Combine modes control how field × field2 pairs
are produced, with a hard cap on generated alphas.

**Validation.** `validator.py` builds an `OperatorRegistry` from the live operator list and
is **case‑insensitive** (`ts_corr` == `TS_CORR`). Every generated/expanded alpha is validated
before simulation so malformed expressions never spend BRAIN quota.

**LLM layer.** `llm_providers.py` exposes `MultiLLM`. `friendly_error()` maps raw provider
errors to human messages (402 → "insufficient balance", 401 → "invalid key",
429 → "rate limited", …). Fatal errors skip retries; transient ones are retried across
providers, and a failed batch raises a multi‑line, human‑readable `LLMError`. Add a provider
by extending this module and the provider/model endpoints in `app.py`.

**Logging.** Call `platform_log.info|warn|error(category, msg)` with a category of
`session | ace | web | job`. Keep messages user‑facing — they render verbatim in the Logs
tab. The buffer is capped (~800 entries).

---

## 9. Auto‑update mechanism

The goal: share the folder **once**; every later `git push` reaches recipients on their
next launch — no re‑zipping.

- `run.bat` / `run.sh` read `update_url.txt` (a GitHub **zipball** URL) and, if present,
  `update_token.txt` (a **read‑only** token for a private repo). They call `_update.ps1`
  (Windows) or an inline `curl | unzip` block (macOS/Linux) with `-Url`, `-Dest`, `-Token`.
- The updater downloads the repo zip, locates `studio/` (or a root that *is* studio) by
  finding `app.py`, and copies files over the recipient's studio folder.
- **Preserved / never overwritten:** `.venv`, and the launchers themselves —
  `run.bat`, `run.sh`, `run.command`, `_update.ps1` (the skip list in `_update.ps1:12`).
  Local state (`session.pkl`, the SQLite db) is untouched because it isn't in the archive.
- **Docs** (`README.md`, `DEVELOPERS.md`) live at the **repo root** and are copied into the
  recipient's **root** (the folder that *contains* studio), not into studio itself.

**Because the updater is skip‑protected, it never updates itself.** If you change
`_update.ps1`'s behaviour, existing recipients keep their old updater. Two ways to roll out
new updater logic:
1. Re‑package (`package_for_sharing.bat`) and re‑share; or
2. Send the single new `_update.ps1` and have recipients drop it into their `studio/` folder.
   This works because the `run.bat → _update.ps1 (-Url/-Dest/-Token)` interface is stable and
   the script is fully self‑contained.

Everything else (Python modules, the UI, templates) **does** propagate automatically, so a
normal code fix reaches all recipients on their next run.

---

## 10. Gotchas

- **The `[Master]` in the path breaks globbing.** The project lives under a folder named
  `ACE API [Master]`. Python's `glob.glob` treats `[...]` as a character class — use
  `glob.escape()`. In PowerShell, use `-LiteralPath` or `[System.IO.*]` APIs (the updater
  already does this) instead of the globbing cmdlets.
- **Line endings.** `.gitattributes` pins `*.sh` to LF and `*.bat`/`*.ps1` to CRLF. Don't
  "fix" these or the launchers break on their target OS.
- **Secrets never get committed.** `update_token.txt` and `.claude/` are git‑ignored. Do not
  add tokens or API keys to committed files. If a key was ever committed in history, rotate
  it.
- **Qualify engine calls.** Anything from `ace_lib` used inside `session_manager.py` must be
  `ace.`‑prefixed (see §5).
- **One session, one process.** Don't add code paths that log in from a worker or on a valid
  session (see §5).

---

## 11. Verifying a change locally

1. Start the server (§1).
2. Exercise the affected endpoint (`curl` or the UI).
3. Watch the **Logs** tab (or `GET /api/logs`) — `session`/`ace`/`web`/`job` entries tell you
   what happened without reading the console.
4. For UI work, hard‑reload the page; the frontend has no build cache.
5. Syntax‑check touched modules: `python -c "import ast; ast.parse(open('studio/<file>.py').read())"`.

To produce a clean shareable build, run `studio/package_for_sharing.bat` (Windows) which
robocopies studio/ minus `.venv`, caches, and the database to `Desktop\ACE-Studio-Share`
and zips it.
