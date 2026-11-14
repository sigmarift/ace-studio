# ACE Studio

A local-first research workspace for WorldQuant BRAIN consultants: find data, turn ideas into FastExpr alphas, simulate them on your own BRAIN account, and review what passed.

> ACE Studio assists research. Its gates do not guarantee that BRAIN will accept an alpha, and repeated in-sample search is not independent evidence.

## Start

Install Python 3.11+ and a current Node.js LTS, clone the repository, then:

```powershell
.\run.bat          # Windows
```

```bash
bash run.sh         # macOS / Linux
```

The launcher installs dependencies, starts the backend on port 8766 and opens the app at `http://localhost:5173`. Sign in to BRAIN from the landing page.

## Use it in four steps

The sidebar follows the research order. Rarely used tools sit under **Advanced**.

1. **Ideas** · Data Explorer, Template Studio, Alpha Lab, AutoPilot. Find fields and produce expressions.
2. **Test** · **Overnight Run** (the home screen) or Simulation for fine control.
3. **Review** · Results, My Alphas, Portfolio Lab.
4. **Settings** (gear icon) · tags, AI providers, overnight reliability.

## Overnight in one click

Paste expressions on **Overnight Run**, set the hours, press **Start overnight run**. ACE:

- runs the most promising ideas first (scored from your own results) and skips repeats of ideas that already failed in this market;
- screens each idea on your best configuration and broadens only promising ones;
- keeps every BRAIN slot busy, shares slots across jobs and backs off when throttled;
- saves each result as it arrives, so nothing is lost if the PC sleeps or the app restarts;
- renews the BRAIN session with your saved login while the run is going (turn this off in Settings). If BRAIN asks for biometrics, the run waits and continues by itself after you log in;
- checks correlation only for finalists.

In the morning the same screen shows the report: what ran, what passed, the best alphas, why the rest failed, and the next step (for example "simulate these negated").

## Documentation

| Document | Use it for |
|---|---|
| [User Guide](docs/ACE_STUDIO_USER_GUIDE.md) | Every screen and what to do next |
| [Research Workflows](docs/ACE_STUDIO_RESEARCH_WORKFLOWS.md) | End-to-end workflows |
| [Developer Guide](docs/DEVELOPER_GUIDE.md) | Architecture, setup, testing, distribution, troubleshooting |
| [Security and Sessions](docs/ACE_STUDIO_SECURITY_AND_SESSIONS.md) | Session gate, keys, local data, privacy |
| [Changelog](docs/CHANGELOG.md) | Every release |
| [Index](docs/INDEX.md) | All other guides |

## Develop

```bash
PYTHONPATH=backend/vendor python -m pytest        # backend tests
cd frontend && npm run typecheck                    # frontend types
```

See the [Developer Guide](docs/DEVELOPER_GUIDE.md) before changing the backend, schema or release tooling.
