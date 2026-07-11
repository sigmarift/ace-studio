# ACE Studio

A local web app for building WorldQuant BRAIN alphas. It turns the notebook workflow
into a point‑and‑click pipeline and **validates every expression against your live
operator list before anything is simulated**, so malformed alphas never waste quota.
Two ways to create alphas: **template‑based** and **AI‑based** (multiple LLMs).

## Run

- **Windows:** open `studio/` and double‑click **`run.bat`**
- **macOS / Linux:** `bash studio/run.sh`

It installs Python if missing, sets up a private environment, installs dependencies,
and opens **http://127.0.0.1:8765**. First launch takes a few minutes; later ones are
instant.

## First use

In the **Settings** tab: complete the biometrics **login** (uses your own BRAIN
session — nothing is stored server‑side), then add at least one **API key**
(Claude / Gemini / OpenAI / DeepSeek / Groq / Hugging Face) and optionally pick a model
per provider. Everything else — datasets, fields, operators, regions/universes — is
fetched live from your account.

## The pipeline

| Tab | What it does |
|---|---|
| **Data** | Pick a context, fetch datasets, select fields (VECTOR/MATRIX aware). |
| **Generate** | AI generation grounded in your fields; every alpha is validated and repaired; feedback‑weighted operators; optional reference alpha. |
| **Templates** | `{field}` templates; multi‑field (`{field2}`, second‑dataset source, combine modes + cap); LLM suggestions; per‑surface max operators. |
| **Simulate** | Full `ace_lib` settings, dedup, live log, Stop button, run ranges; only promising alphas (|Sharpe|≥1, |fitness|≥0.6) are saved. |
| **Results** | Top alphas, operator insights, complexity‑vs‑fitness, config sweep. |
| **Operators / Settings** | Browse operators; manage login, keys, models, database. |

## Sharing + automatic updates

Host the project on GitHub. In the copy you share, `studio/update_url.txt` points at the
repo's zip URL and `studio/update_token.txt` holds a **read‑only** token (private repos).
Then:

1. Run `studio/package_for_sharing.bat` → a clean `ACE-Studio-Share.zip` on your Desktop.
2. Send it once. Recipients unzip and double‑click `run.bat`.
3. From then on, just `git push` — every recipient auto‑updates on next launch.

Your dev machine (a git clone) never auto‑updates. `update_token.txt` is git‑ignored and
never committed.

## Structure

```
studio/            the app + its own copy of the engine + launchers
  app.py, session_manager.py, validator.py, llm_providers.py,
  alpha_store.py, jobs.py, keys.py, ui/index.html
  run.bat, run.sh, _update.ps1, package_for_sharing.bat, reset_for_sharing.py
notebooks/         the manual notebook workflow
```

`session.pkl` (shared login) and `ace.log` live in the project root. To strip personal
data before sharing outside the packager, run `python studio/reset_for_sharing.py`.
