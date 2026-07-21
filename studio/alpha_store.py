"""
alpha_store.py — SQLite dedup + results store for ACE Studio.

Every (expression + settings) combination is hashed, so the same alpha is never
simulated twice across runs. Given your universes × neutralizations cross-product
(one run turned 502 expressions into 3,012 configs), this alone saves a large
amount of simulation quota.

Usage:
    store = AlphaStore("ace_studio.db")
    fresh = store.filter_new(alpha_list)      # drops already-simulated configs
    result = ace.simulate_alpha_list_multi(s, fresh, ...)
    for row in result:
        store.save_result(row["alpha_id"], row["simulate_data"])
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import time


def alpha_key(cfg: dict) -> str:
    """Stable hash of an alpha config (from ace.generate_alpha)."""
    payload = {
        "regular": cfg.get("regular"),
        "selection": cfg.get("selection"),
        "combo": cfg.get("combo"),
        "settings": cfg.get("settings", {}),
    }
    blob = json.dumps(payload, sort_keys=True, default=str)
    return hashlib.sha1(blob.encode("utf-8")).hexdigest()


def display_expr(cfg: dict) -> str:
    """The human-readable expression for an alpha config.

    REGULAR/PYTHON alphas carry `regular`; a SUPER alpha has no `regular` at all —
    its identity is the selection + combo pair, so it is rendered as
    "selection -> combo". Without this a SuperAlpha would be stored (and shown in
    Results) with a blank expression.

    Kept strictly ASCII: this string is printed to the console and written to
    ace.log, and Windows' default cp1252 codec raises UnicodeEncodeError on the
    nicer arrow glyphs.
    """
    if cfg.get("regular"):
        return cfg["regular"]
    sel, combo = cfg.get("selection"), cfg.get("combo")
    if sel or combo:
        return f"{sel or '-'} -> {combo or '-'}"
    return ""


class AlphaStore:
    def __init__(self, path: str = "ace_studio.db"):
        self.path = path
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._init_schema()

    def _init_schema(self):
        with self._conn:
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS seen (
                    key        TEXT PRIMARY KEY,
                    regular    TEXT,
                    settings   TEXT,
                    created_at REAL
                )
                """
            )
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS results (
                    key        TEXT,
                    alpha_id   TEXT,
                    regular    TEXT,
                    passed     INTEGER,
                    fitness    REAL,
                    is_stats   TEXT,
                    created_at REAL
                )
                """
            )
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_results_key ON results(key)"
            )
            # migrate older DBs that predate later columns
            cols = {r[1] for r in self._conn.execute("PRAGMA table_info(results)")}
            for col, decl in (("regular", "TEXT"), ("fitness", "REAL"),
                              ("n_ops", "INTEGER"), ("region", "TEXT")):
                if col not in cols:
                    self._conn.execute(f"ALTER TABLE results ADD COLUMN {col} {decl}")
            # Provenance: which template / prompt produced an expression, so we can
            # credit "best templates" and the "hypothesis library" win-rates.
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS sources (
                    id         TEXT PRIMARY KEY,
                    kind       TEXT,      -- 'template' | 'prompt'
                    label      TEXT,      -- the template string / the prompt text
                    category   TEXT,
                    total      INTEGER DEFAULT 0,   -- expressions created from it
                    promising  INTEGER DEFAULT 0,   -- how many turned out promising
                    created_at REAL,
                    used_at    REAL
                )
                """
            )
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS provenance (
                    expr      TEXT PRIMARY KEY,
                    source_id TEXT
                )
                """
            )

    # -- dedup --------------------------------------------------------------
    def is_new(self, cfg: dict) -> bool:
        key = alpha_key(cfg)
        with self._lock:
            row = self._conn.execute(
                "SELECT 1 FROM seen WHERE key = ?", (key,)
            ).fetchone()
        return row is None

    def mark_seen(self, cfg: dict) -> None:
        key = alpha_key(cfg)
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT OR IGNORE INTO seen (key, regular, settings, created_at) VALUES (?, ?, ?, ?)",
                (key, cfg.get("regular"), json.dumps(cfg.get("settings", {}), sort_keys=True), time.time()),
            )

    def filter_new(self, alpha_list: list, mark: bool = True) -> list:
        """Return only configs not seen before (also deduped within the input).
        When mark=True, the returned configs are recorded as seen."""
        fresh, batch_keys = [], set()
        with self._lock:
            for cfg in alpha_list:
                key = alpha_key(cfg)
                if key in batch_keys:
                    continue
                seen = self._conn.execute(
                    "SELECT 1 FROM seen WHERE key = ?", (key,)
                ).fetchone()
                if seen is not None:
                    continue
                batch_keys.add(key)
                fresh.append(cfg)
            if mark and fresh:
                with self._conn:
                    self._conn.executemany(
                        "INSERT OR IGNORE INTO seen (key, regular, settings, created_at) VALUES (?, ?, ?, ?)",
                        [
                            (
                                alpha_key(c),
                                c.get("regular"),
                                json.dumps(c.get("settings", {}), sort_keys=True),
                                time.time(),
                            )
                            for c in fresh
                        ],
                    )
        return fresh

    # -- results ------------------------------------------------------------
    def save_result(self, alpha_id, cfg: dict, passed=None, is_stats=None, fitness=None,
                    n_ops=None, region=None) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO results (key, alpha_id, regular, passed, fitness, is_stats, "
                "n_ops, region, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    alpha_key(cfg),
                    alpha_id,
                    display_expr(cfg),
                    None if passed is None else int(bool(passed)),
                    None if fitness is None else float(fitness),
                    None if is_stats is None else json.dumps(is_stats, default=str),
                    None if n_ops is None else int(n_ops),
                    region,
                    time.time(),
                ),
            )

    def iter_results(self, limit: int = 5000) -> list:
        """Rows for feedback/insights."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT regular, fitness, passed, alpha_id, n_ops, region FROM results "
                "ORDER BY created_at DESC LIMIT ?", (limit,)
            ).fetchall()
        return [{"regular": r[0], "fitness": r[1], "passed": r[2], "alpha_id": r[3],
                 "n_ops": r[4], "region": r[5]} for r in rows]

    def complexity_stats(self, min_count: int = 2) -> dict:
        """Avg fitness grouped by operator count, plus the count that maximises it."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT n_ops, COUNT(*), AVG(fitness) FROM results "
                "WHERE n_ops IS NOT NULL AND fitness IS NOT NULL GROUP BY n_ops ORDER BY n_ops"
            ).fetchall()
        buckets = [{"n_ops": r[0], "count": r[1], "avg_fitness": round(r[2], 4)} for r in rows]
        eligible = [b for b in buckets if b["count"] >= min_count]
        best = max(eligible, key=lambda b: b["avg_fitness"])["n_ops"] if eligible else None
        return {"buckets": buckets, "suggested_max_ops": best}

    # -- provenance / sources (best templates + hypothesis library) ---------
    @staticmethod
    def _source_id(kind: str, label: str) -> str:
        return hashlib.sha1(f"{kind}\n{label}".encode("utf-8")).hexdigest()[:16]

    def record_source(self, kind: str, label: str, category: str, exprs: list) -> str:
        """Remember that `exprs` were produced by a template/prompt, so promising
        results can later be credited back to it."""
        sid = self._source_id(kind, label)
        now = time.time()
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO sources (id, kind, label, category, total, promising, created_at, used_at) "
                "VALUES (?, ?, ?, ?, 0, 0, ?, ?) "
                "ON CONFLICT(id) DO UPDATE SET used_at=excluded.used_at, category=excluded.category",
                (sid, kind, label, category or "", now, now),
            )
            self._conn.execute("UPDATE sources SET total = total + ? WHERE id = ?", (len(exprs), sid))
            self._conn.executemany(
                "INSERT OR REPLACE INTO provenance (expr, source_id) VALUES (?, ?)",
                [(e, sid) for e in exprs],
            )
        return sid

    def credit_promising(self, expr: str) -> None:
        """A promising result — bump the promising count of whatever produced it."""
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT source_id FROM provenance WHERE expr = ?", (expr,)
            ).fetchone()
            if row:
                self._conn.execute(
                    "UPDATE sources SET promising = promising + 1 WHERE id = ?", (row[0],))

    def best_sources(self, kind: str, category: str = None, limit: int = 10) -> list:
        q = ("SELECT label, category, total, promising FROM sources WHERE kind = ? "
             + ("AND category = ? " if category else "")
             + "AND total > 0 ORDER BY promising DESC, "
             "(CAST(promising AS REAL)/total) DESC, used_at DESC LIMIT ?")
        args = [kind] + ([category] if category else []) + [limit]
        with self._lock:
            rows = self._conn.execute(q, args).fetchall()
        return [{"label": r[0], "category": r[1], "total": r[2], "promising": r[3],
                 "win_rate": round((r[3] / r[2]) if r[2] else 0, 3)} for r in rows]

    def top_results(self, limit: int = 50) -> list:
        with self._lock:
            rows = self._conn.execute(
                "SELECT alpha_id, regular, fitness, passed FROM results "
                "WHERE fitness IS NOT NULL ORDER BY fitness DESC LIMIT ?", (limit,)
            ).fetchall()
        return [{"alpha_id": r[0], "regular": r[1], "fitness": r[2], "passed": r[3]} for r in rows]

    def reset(self, seen: bool = True, results: bool = True) -> dict:
        """Clear the dedup (seen) and/or results tables. Returns fresh stats."""
        with self._lock, self._conn:
            if seen:
                self._conn.execute("DELETE FROM seen")
            if results:
                self._conn.execute("DELETE FROM results")
                self._conn.execute("DELETE FROM sources")
                self._conn.execute("DELETE FROM provenance")
        return self.stats()

    def stats(self) -> dict:
        with self._lock:
            seen = self._conn.execute("SELECT COUNT(*) FROM seen").fetchone()[0]
            results = self._conn.execute("SELECT COUNT(*) FROM results").fetchone()[0]
        return {"seen": seen, "results": results, "db": self.path}

    def close(self):
        with self._lock:
            self._conn.close()
