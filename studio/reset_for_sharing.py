#!/usr/bin/env python
"""
reset_for_sharing.py — scrub personal / account-specific data so the ACE project
can be shared safely.

Run it (from anywhere) BEFORE zipping or pushing the project:

    python studio/reset_for_sharing.py          # asks for confirmation
    python studio/reset_for_sharing.py --yes     # no prompt

It deletes your local state and scrubs API keys from config.json. After this, when
the person you share with runs the app and logs in with THEIR own WorldQuant BRAIN
account (Settings tab → biometrics), everything — datasets, fields, operators, and
the region / universe / neutralization options — is fetched fresh from THEIR
account. Nothing of yours ships.

Not touched: API keys in ~/secrets/ace_keys.json and BRAIN credentials in
~/secrets/platform-brain.json live OUTSIDE the project, so they are never part of
what you share in the first place.
"""

from __future__ import annotations

import glob
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))          # studio/
ROOT = os.path.dirname(HERE)                                # project root
NB = os.path.join(ROOT, "notebooks")


def _glob(base, pattern):
    # glob.escape() the directory: the project path can contain characters glob
    # treats as wildcards (e.g. a folder literally named "ACE API [Master]" —
    # the "[Master]" would be read as a character class and match nothing).
    return glob.glob(os.path.join(glob.escape(base), pattern))


def _files():
    paths = [
        os.path.join(ROOT, "session.pkl"),        # your authenticated BRAIN session
        os.path.join(ROOT, "ace.log"),            # run logs (may contain expressions / alpha ids)
        os.path.join(HERE, "templates.json"),     # your saved templates
        os.path.join(HERE, "wqb_options.json"),   # cached regions/universes (re-fetched per account)
    ]
    paths += _glob(HERE, "ace_studio.db*")        # dedup + results DB (+ wal/shm)
    paths += _glob(ROOT, "alphas_*.py")           # notebook Python-alpha output
    paths += _glob(NB, "alphas_*.py")
    return [p for p in paths if os.path.exists(p)]


def _dirs():
    out = []
    for base in (ROOT, NB):
        for name in ("simulation_results", "alphas_pnl", "yearly_stats"):
            p = os.path.join(base, name)
            if os.path.isdir(p):
                out.append(p)
    # The private virtual environment is platform-specific and large — never ship
    # it; the recipient's run.bat / run.sh rebuilds it on first launch.
    venv = os.path.join(HERE, ".venv")
    if os.path.isdir(venv):
        out.append(venv)
    return out


# The studio itself has no config file (keys live in ~/secrets/ace_keys.json and
# everything else is fetched per session). Only the notebook workflow is
# config-driven, so that's the one config whose API key we scrub.
CONFIGS = [os.path.join(NB, "config.json")]


def _scrub_config(path):
    try:
        with open(path) as f:
            cfg = json.load(f)
    except Exception:
        return False
    g = cfg.get("gemini")
    if isinstance(g, dict) and g.get("api_key"):
        g["api_key"] = ""
        with open(path, "w") as f:
            json.dump(cfg, f, indent=2)
        return True
    return False


def main():
    yes = "--yes" in sys.argv or "-y" in sys.argv
    files, dirs = _files(), _dirs()

    print("Personal ACE data that will be removed so the project is safe to share:\n")
    for p in files:
        print("  delete file :", p)
    for p in dirs:
        print("  delete dir  :", p)
    for p in CONFIGS:
        if os.path.exists(p):
            print("  scrub key in:", p)
    print("\n  NOT touched: ~/secrets/ace_keys.json and ~/secrets/platform-brain.json "
          "(they live outside the project).")

    if not files and not dirs and not any(os.path.exists(p) for p in CONFIGS):
        print("\nNothing to clean — already shareable.")
        return

    if not yes:
        if input("\nProceed? [y/N] ").strip().lower() not in ("y", "yes"):
            print("Aborted. Nothing was changed.")
            return

    failed = []
    for p in files:
        try:
            os.remove(p)
            print("deleted", p)
        except Exception as e:  # noqa: BLE001
            print("COULD NOT DELETE", p, "->", e)
            failed.append(p)
    for p in dirs:
        try:
            shutil.rmtree(p)
            print("deleted", p)
        except Exception as e:  # noqa: BLE001
            print("COULD NOT DELETE", p, "->", e)
            failed.append(p)
    for p in CONFIGS:
        if _scrub_config(p):
            print("scrubbed api key in", p)

    if failed:
        print(
            "\n⚠  NOT everything was removed — these files are still present:\n"
            + "\n".join("     " + p for p in failed)
            + "\n\n   On Windows a file can't be deleted while a program holds it open. "
            "The ace_studio.db* files are locked by the running ACE Studio server. "
            "Stop the server (Ctrl-C in its terminal, or close the app), then run this "
            "script again. DO NOT share the zip until this reports success."
        )
        sys.exit(1)

    print(
        "\nDone — nothing personal remains. On first run the new user logs in via the "
        "Settings tab (their own biometrics) and everything — datasets, fields, operators, "
        "and region / universe / neutralization options — is fetched from THEIR account. "
        "Their API keys are set in the Settings tab and saved to their own "
        "~/secrets/ace_keys.json."
    )


if __name__ == "__main__":
    main()
