"""Process-wide BRAIN simulation slots shared by every job.

BRAIN limits concurrent simulations per *account*, not per job.  Before this module each job
used its own concurrency, so two jobs at concurrency 4 put eight batches on BRAIN, both got
throttled, and both backed off — slower than one well-paced job.

Every simulation batch (and its targeted retries) now holds one slot from this limiter.  The
limit adapts AIMD-style, like TCP congestion control:

* a throttle (HTTP 429 / rate limit) halves the limit immediately (never below 1);
* each healthy batch adds ``1 / limit``, so the limit grows by about one slot per round
  of healthy batches, up to ``max_slots``.

``ACE_BRAIN_SLOTS`` sets the ceiling (default 8).  The limiter never decides alpha quality; it
only paces work.
"""
from __future__ import annotations

import os
import threading
from contextlib import contextmanager


def _env_max_slots() -> int:
    try:
        return max(1, min(32, int(os.environ.get("ACE_BRAIN_SLOTS", "8") or 8)))
    except ValueError:
        return 8


class BrainSlots:
    def __init__(self, max_slots: int | None = None) -> None:
        self._cond = threading.Condition()
        self.max_slots = int(max_slots or _env_max_slots())
        self._limit = float(self.max_slots)
        self._in_use = 0
        self.throttles = 0

    # ── introspection ──────────────────────────────────────────────────────────────
    @property
    def limit(self) -> int:
        with self._cond:
            return max(1, int(self._limit))

    @property
    def in_use(self) -> int:
        with self._cond:
            return self._in_use

    def snapshot(self) -> dict:
        with self._cond:
            return {"limit": max(1, int(self._limit)), "max_slots": self.max_slots,
                    "in_use": self._in_use, "throttles": self.throttles}

    def configure(self, max_slots: int) -> None:
        with self._cond:
            self.max_slots = max(1, min(32, int(max_slots)))
            self._limit = min(self._limit, float(self.max_slots)) if self._limit else float(self.max_slots)
            self._cond.notify_all()

    # ── acquisition ────────────────────────────────────────────────────────────────
    def acquire(self, should_cancel=lambda: False, poll: float = 0.25) -> bool:
        """Block until a slot is free. Returns False (holding nothing) if cancelled first."""
        with self._cond:
            while self._in_use >= max(1, int(self._limit)):
                if _cancelled(should_cancel):
                    return False
                self._cond.wait(timeout=poll)
            if _cancelled(should_cancel):
                return False
            self._in_use += 1
            return True

    def release(self) -> None:
        with self._cond:
            self._in_use = max(0, self._in_use - 1)
            self._cond.notify_all()

    @contextmanager
    def slot(self, should_cancel=lambda: False):
        got = self.acquire(should_cancel)
        try:
            yield got
        finally:
            if got:
                self.release()

    # ── feedback ───────────────────────────────────────────────────────────────────
    def report_throttle(self) -> None:
        with self._cond:
            self.throttles += 1
            self._limit = max(1.0, self._limit / 2.0)

    def report_healthy(self) -> None:
        with self._cond:
            self._limit = min(float(self.max_slots), self._limit + 1.0 / max(1.0, self._limit))
            self._cond.notify_all()


def _cancelled(should_cancel) -> bool:
    try:
        return bool(should_cancel and should_cancel())
    except Exception:
        return False


slots = BrainSlots()

