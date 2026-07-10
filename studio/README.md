# ACE Studio

A local web app for building WorldQuant BRAIN alphas — the notebook workflow turned
into a point-and-click pipeline in your browser. It runs entirely on your machine
against your own BRAIN session, and its defining feature is that it **validates every
expression against your live operator list before anything is simulated**, so a single
malformed expression can't waste quota or cancel its multi-simulation siblings.

Two ways to create alphas: **template-based** and **AI-based** (multiple LLMs).

---

## Quick start (no Python knowledge needed)

1. **Unzip** the folder.
2. Open the `studio` folder and start the app:
   - **Windows:** double-click **`run.bat`**
   - **macOS/Linux:** run **`bash run.sh`** (on macOS you can rename it to `run.command` and double-click)
3. A terminal window opens and does everything automatically — installs Python if you
   don't have it, sets up a private environment, installs dependencies, then opens your
   browser at **http://127.0.0.1:8765**.

Keep that window open while you use the app; close it to stop.

> **First-time notes (Windows)**
> - Installing Python may show a permission prompt — click **Yes**.
> - If Python had to be freshly installed, close the window and double-click `run.bat`
>   **once more** so the new Python is picked up.
> - The first launch installs dependencies and takes a few minutes. Later launches
>   reuse the environment and start in seconds.

The launcher is self-maintaining: it reuses the environment if it's there, rebuilds it
if it's missing, and reinstalls dependencies automatically whenever they change.

---

## First run: log in and add a key

Once the app is open, go to the **Settings** tab:

1. **Log in** — the app never logs in on its own. Click **Begin login**, open the
   biometrics link, complete it in your browser, then click **Finish**. Your session is
   saved and reused; you won't be asked again until it expires.
2. **Add an API key** — paste at least one LLM key (Claude / Gemini / OpenAI / DeepSeek /
   Groq / Hugging Face).
   Keys are stored privately on your machine (`~/secrets/ace_keys.json`), never inside
   the project. Pick an **active provider** (the rest act as fallbacks), and optionally
   choose a specific **model per provider** — the dropdown lists exactly what your key
   can use (lite/cheaper models first).

Everything else — datasets, fields, operators, and the region / universe /
neutralization options — is fetched **live from your account**, so nothing is hard-coded.

---

## The pipeline

Work left → right through the tabs in the sidebar:

| Tab | What it does |
|---|---|
| **Overview** | Pipeline status, session, active provider, and recent activity. |
| **Data** | Choose a context (instrument / region / delay / universe) from dropdowns filled from your account, fetch and pick datasets, then fetch and select fields (VECTOR/MATRIX aware, filterable, sample any number). |
| **Generate** | AI generation grounded in your selected fields, dataset names, and category. Choose how many expressions, optionally derive variations from a reference alpha ID, or auto-write the prompt from your data (the model even picks a fitting universe). Every expression is validated and auto-repaired. |
| **Templates** | Write reusable templates with a `{field}` slot; VECTOR fields are auto-reduced with `vec_*`. Let an LLM suggest templates from your data, and use all selected fields or the first N. Toggle **multiple fields** to combine two datafields (`{field}` + `{field2}`, e.g. `ts_corr({field}, {field2}, 60)`) with relaxed validation. |
| **Simulate** | Region dropdown + universe/neutralization pills from your account, every `ace_lib` setting, per-alpha checks, dedup, winner tagging, live progress, an optional run **range** (e.g. the 100th–200th config), and a **Stop** button that still saves results for whatever already ran. |
| **Results** | Top alphas by fitness, plus per-operator insights that feed back into future prompts. |
| **Operators** | Browse your live operator list with parsed signatures. |
| **Settings** | Login, API keys, active provider, and database reset. |

---

## Manual run (if you already have Python)

From inside the `studio/` folder:

```
pip install -r requirements.txt
python -m uvicorn app:app --port 8765
```

Then open http://127.0.0.1:8765

---

## Sharing the app without your data

Everything account-specific is fetched per session, so sharing is just removing your
local state. Run this **before** you zip or push:

```
python reset_for_sharing.py        # add --yes to skip the confirmation
```

It removes your session (`session.pkl`), logs, the local database and caches, the
private `.venv`, and notebook run outputs — and scrubs the API key from
`notebooks/config.json` (the studio itself has no config file). It never touches
`~/secrets/`, which lives outside the project and is never shipped.

When the person you share with runs the app, they log in with **their** BRAIN account
and everything is fetched from **their** session — none of your data goes with it.

---

## Automatic updates (share once, update forever)

So you never have to re-send a zip when you change the code, the launcher can pull the
latest version from a URL on every start.

**One-time setup (you, the developer):**

1. Put the project on **GitHub** (any repo). Your zip URL is:
   `https://github.com/<you>/<repo>/archive/refs/heads/main.zip`
2. In the copy you share, create a file **`update_url.txt`** inside `studio/` containing
   just that URL (one line). Then zip and send it **once**.

**From then on:** you `git push` your changes; each time a recipient double-clicks
`run.bat` (or runs `run.sh`), it downloads that zip and refreshes the code **before**
launching. To ship an update you just push — no re-zipping, no re-sending.

What's preserved on update: the private `.venv`, the local database, cached options,
`session.pkl`, and the launcher scripts themselves are **never** overwritten — only the
app code is refreshed. If there's no internet or the URL is bad, it silently keeps the
current version. A changed `requirements.txt` is picked up automatically on the same run.

> Keep `update_url.txt` **out of your own working copy** (it's git-ignored). Otherwise
> running the launcher on your dev machine would overwrite your local edits with the
> published version. Add it only to the copy you share.

### Private repository

It also works with a **private** repo — you just add a read-only token:

1. Set `update_url.txt` to the **API** zipball URL (not the public codeload one):
   `https://api.github.com/repos/<you>/<repo>/zipball/main`
2. Create a **fine-grained personal access token** (GitHub → Settings → Developer
   settings → Fine-grained tokens) scoped to **only that repo** with **Contents: Read**.
3. Put the token on one line in `studio/update_token.txt`, and include it in the copy
   you share.

The launcher sends the token to authenticate the download. `update_token.txt` is
git-ignored so it's never committed. Anyone you give the zip to can read that repo, so
use a token limited to the single repo (and revoke/rotate it if a recipient leaves).

Prefer git? If your recipients can install git, an equivalent is a one-line `git pull`
at the top of the launcher instead — same idea, incremental downloads.

---

## Folder layout

```
studio/
  run.bat, run.sh           one-click launchers (Windows / macOS-Linux)
  requirements.txt          dependencies (self-contained)
  app.py                    the web server
  session_manager.py, validator.py, llm_providers.py, alpha_store.py,
  jobs.py, keys.py, reset_for_sharing.py
  ui/index.html, ui/favicon.svg
  ace_lib.py, wqb_data.py, wqb_llm.py, helpful_functions.py   (engine copies)
```

The studio is **self-contained** — it carries its own copy of the engine. `session.pkl`
is created next to the `studio/` folder on first login.

---

## Troubleshooting

- **The window closes instantly on Windows** — usually a stale/corrupt `.venv`. Delete
  the `.venv` folder inside `studio/` and run `run.bat` again to rebuild it.
- **"Address already in use" / port 8765** — the app is already running in another
  window. Close it first, then relaunch.
- **A field fetch seems to hang for ~20s** — that's a live call to the BRAIN API, not a
  freeze. Larger datasets take longer.
- **A provider doesn't appear** — its key isn't set. Add it in **Settings**.
- **Force a clean reinstall** — delete `studio/.venv` and launch again.
