"""
jobs.py — Minimal background-job registry so long tasks (generation, simulation)
survive a browser refresh. Jobs run on daemon threads; the UI polls status.

Tasks receive (progress, should_cancel): call progress(done=, total=, message=)
to report status, and should_cancel() -> bool to cooperatively stop when the
user clicks Stop.
"""

from __future__ import annotations

import threading
import time
import traceback
import uuid


class JobManager:
    def __init__(self):
        self._jobs: dict = {}
        self._cancels: dict = {}          # jid -> threading.Event (kept out of the JSON job dict)
        self._lock = threading.Lock()

    def submit(self, kind: str, fn, *args, **kwargs) -> str:
        jid = uuid.uuid4().hex[:12]
        cancel_event = threading.Event()
        job = {
            "id": jid, "kind": kind, "status": "running",
            "progress": 0, "total": 0, "message": "",
            "result": None, "error": None, "trace": None, "created": time.time(),
            "log": [],
        }
        with self._lock:
            self._jobs[jid] = job
            self._cancels[jid] = cancel_event

        def progress(done=None, total=None, message=None, log=None):
            with self._lock:
                if done is not None:
                    job["progress"] = done
                if total is not None:
                    job["total"] = total
                if message is not None:
                    job["message"] = message
                if log is not None:
                    # timestamped debug line; keep the last 400 so long runs don't grow unbounded
                    job["log"].append({"t": time.time(), "msg": str(log)[:500]})
                    if len(job["log"]) > 400:
                        del job["log"][:len(job["log"]) - 400]

        def should_cancel():
            return cancel_event.is_set()

        def run():
            import platform_log as plog
            progress(log=f"{kind} started")
            plog.info("job", f"{kind} started")
            try:
                res = fn(progress, should_cancel, *args, **kwargs)
                with self._lock:
                    job["status"] = "cancelled" if cancel_event.is_set() else "done"
                    job["result"] = res
                st = "cancelled" if cancel_event.is_set() else "done"
                progress(log=f"{kind} {st}")
                plog.info("job", f"{kind} {st}")
            except Exception as e:  # noqa: BLE001
                with self._lock:
                    job["status"] = "cancelled" if cancel_event.is_set() else "error"
                    if job["status"] == "error":
                        job["error"] = str(e) or e.__class__.__name__   # clean, user-facing
                        job["trace"] = traceback.format_exc()           # full detail (collapsible in UI)
                progress(log=f"ERROR: {str(e)[:300]}")
                if not cancel_event.is_set():
                    plog.error("job", f"{kind} failed: {str(e)[:300]}")

        threading.Thread(target=run, daemon=True).start()
        return jid

    def cancel(self, jid: str) -> bool:
        with self._lock:
            ev = self._cancels.get(jid)
            job = self._jobs.get(jid)
            if ev is None or job is None or job["status"] != "running":
                return False
            ev.set()
            job["message"] = "cancelling…"
            return True

    def get(self, jid: str) -> dict:
        with self._lock:
            j = self._jobs.get(jid)
            if not j:
                return {}
            d = dict(j)
            d["log"] = list(j.get("log", []))   # copy so callers iterate safely
            return d

    def list(self) -> list:
        # the recent-jobs overview doesn't need the full log — strip it to stay small
        with self._lock:
            return [{k: v for k, v in j.items() if k != "log"}
                    for j in sorted(self._jobs.values(), key=lambda j: -j["created"])]
