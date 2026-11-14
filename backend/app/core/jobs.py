"""Persistent local background job controller.

The worker still uses lightweight local daemon threads, but job identity, progress, events,
heartbeats, results and failures are persisted in SQLite. A process restart therefore no longer
erases research history; interrupted jobs are marked recoverable and feature-specific resume
endpoints can restart them from their own checkpoints.
"""
from __future__ import annotations

import atexit
import json
import threading
import time
import traceback
import uuid

_MEMORY_JOB_LIMIT = 64
_PROTECTED_KINDS = {"simulate", "batch-queue", "cross-region-sweep", "walk-forward", "evolution-study", "robustness-plan",
                    "super-search", "research-controller", "catalog-sync", "catalog-global-category", "autopilot", "overnight"}


class _KeepAwake:
    """Ask Windows not to sleep while long BRAIN work runs (overnight simulations used to stop
    when the PC slept). The display may still turn off. Released when the last such job ends."""

    def __init__(self) -> None:
        self._count = 0; self._lock = threading.Lock(); self._thread = None

    def _loop(self) -> None:
        # The execution-state flag belongs to the calling thread, so one helper thread resets the
        # system idle timer for as long as any protected job is active.
        import ctypes, sys
        ES_SYSTEM_REQUIRED = 0x00000001
        while True:
            with self._lock:
                if self._count <= 0:
                    self._thread = None
                    return
            try:
                if sys.platform == "win32":
                    ctypes.windll.kernel32.SetThreadExecutionState(ES_SYSTEM_REQUIRED)
            except Exception:
                pass
            time.sleep(30)

    def acquire(self) -> None:
        with self._lock:
            self._count += 1
            if self._thread is None:
                self._thread = threading.Thread(target=self._loop, daemon=True, name="ace-keep-awake")
                self._thread.start()

    def release(self) -> None:
        with self._lock:
            self._count = max(0, self._count - 1)

    @property
    def active(self) -> bool:
        return self._count > 0


_keep_awake = _KeepAwake()


# How long a job waits in place for the user to log in before it pauses for a manual Resume.
_LOGIN_WAIT_SECONDS = max(0, int(__import__("os").environ.get("ACE_LOGIN_WAIT_SECONDS", str(12 * 3600)) or 0))
_RENEW_AHEAD_SECONDS = 1800      # try a silent renewal this long before expiry
_RESERVE_SECONDS = 600           # below this no new BRAIN work starts until the session is renewed
_tls = threading.local()


class poller_thread:
    """Mark the current thread as polling BRAIN work that is already running.

    While a job waits for login, its main thread stops starting new work, but threads that only
    poll simulations already on BRAIN keep going so their results are not lost.
    """

    def __enter__(self):
        self._prev = getattr(_tls, "poller", False); _tls.poller = True
        return self

    def __exit__(self, *exc):
        _tls.poller = self._prev
        return False


class _SessionGuard:
    """Shared by all jobs: renews once (single-flight, with cooldown) instead of once per job."""

    def __init__(self) -> None:
        self._lock = threading.Lock(); self.last_attempt = 0.0; self.last: dict = {}

    def check(self) -> dict:
        from app.brain import engine
        state = engine.session_status()
        ok = bool(state.get("ok")); remaining = int(state.get("remaining") or 0)
        if ok and remaining >= _RENEW_AHEAD_SECONDS:
            return {"needs_login": False, "remaining": remaining}
        if time.monotonic() - self.last_attempt >= 300 and self._lock.acquire(blocking=False):
            try:
                self.last_attempt = time.monotonic()
                try:
                    self.last = engine.renew_session_for_job() or {}
                except Exception as exc:  # noqa: BLE001
                    self.last = {"state": "error", "message": str(exc)[:200]}
            finally:
                self._lock.release()
            if self.last.get("state") == "done":
                return {"needs_login": False, "renewed": True, "remaining": int(self.last.get("remaining") or 0)}
        return {"needs_login": (not ok) or remaining < _RESERVE_SECONDS, "remaining": remaining,
                "ok": ok, "renewal": dict(self.last)}


_session_guard = _SessionGuard()


class _JobWriter:
    """One background thread owns every job progress/event write.

    Job workers used to open their own SQLite write transaction for each progress snapshot and
    event, so several busy jobs competed for SQLite's single writer lock (up to the 30 s busy
    timeout each).  Now workers only append to an in-memory buffer; this thread merges snapshots
    per job and commits everything in one short transaction every ``interval`` seconds.  Event
    sequence numbers are counted in memory (one lookup per job, ever).
    """

    def __init__(self, interval: float = 0.25) -> None:
        self.interval = interval
        self._cond = threading.Condition()
        self._fields: dict[str, dict] = {}
        self._events: list[tuple] = []
        self._seq: dict[str, int] = {}
        self._queued = 0
        self._written = 0
        self._thread: threading.Thread | None = None

    def put(self, jid: str, fields: dict, event: tuple | None) -> None:
        now = time.time()
        with self._cond:
            merged = self._fields.setdefault(jid, {})
            merged.update(fields)
            merged["updated_at"] = now; merged["heartbeat_at"] = now
            if event is not None:
                self._events.append((jid, *event, now))
            self._queued += 1
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._loop, daemon=True, name="ace-job-writer")
                self._thread.start()
            self._cond.notify_all()

    def flush(self, timeout: float = 10.0) -> bool:
        """Block until everything queued before this call is committed (or ``timeout``)."""
        with self._cond:
            target = self._queued
            end = time.monotonic() + timeout
            while self._written < target:
                left = end - time.monotonic()
                if left <= 0:
                    return False
                self._cond.wait(timeout=min(left, self.interval))
            return True

    def _loop(self) -> None:
        idle = 0
        while True:
            with self._cond:
                if not self._fields and not self._events:
                    self._cond.wait(timeout=5)
                    if not self._fields and not self._events:
                        idle += 1
                        if idle >= 6:            # exit after ~30 s idle; restarted on demand
                            self._thread = None
                            return
                        continue
                idle = 0
            time.sleep(self.interval)            # coalesce a burst into one transaction
            with self._cond:
                fields, self._fields = self._fields, {}
                events, self._events = self._events, []
                upto = self._queued
            try:
                self._write(fields, events)
            except Exception:
                # Keep the data and retry next cycle (e.g. a long external reader).
                with self._cond:
                    for jid, f in fields.items():
                        self._fields[jid] = {**f, **self._fields.get(jid, {})}
                    self._events[:0] = events
                time.sleep(1.0)
                continue
            with self._cond:
                self._written = max(self._written, upto)
                self._cond.notify_all()

    def _write(self, fields: dict[str, dict], events: list[tuple]) -> None:
        from app.db.base import SessionLocal
        from app.db import models as M
        with SessionLocal() as db:
            for jid, f in fields.items():
                row = db.get(M.JobRun, jid)
                if row is None:
                    continue
                for k, v in f.items():
                    if hasattr(row, k):
                        setattr(row, k, v)
            for jid, level, event_type, payload_json, created in events:
                if jid not in self._seq:
                    last = db.query(M.JobEvent.seq).filter_by(job_id=jid).order_by(M.JobEvent.seq.desc()).first()
                    self._seq[jid] = int(last[0]) if last else 0
                self._seq[jid] += 1
                db.add(M.JobEvent(job_id=jid, seq=self._seq[jid], level=level, event_type=event_type,
                                  payload_json=payload_json, created_at=created))
            db.commit()
        if len(self._seq) > 512:
            self._seq.clear()


_writer = _JobWriter()
atexit.register(lambda: _writer.flush(timeout=3))
_LOG_LIMIT = 100
_SNAPSHOT_INTERVAL = 1.5
_EVENT_INTERVAL = 5.0


class JobManager:
    def __init__(self) -> None:
        self._jobs: dict[str,dict] = {}; self._cancels: dict[str,threading.Event] = {}; self._lock=threading.Lock(); self._ready=False

    def _db_ready(self):
        if self._ready:return
        try:
            from app.db.base import init_db, SessionLocal
            from app.db import models as M
            init_db()
            now=time.time()
            with SessionLocal() as db:
                for row in db.query(M.JobRun).filter(M.JobRun.status.in_(["queued","running","cancelling"])).all():
                    row.status="interrupted"
                    resumable = True
                    row.message=(
                        "Backend restarted; resume this AutoPilot experiment from its saved checkpoint."
                        if row.kind == "autopilot"
                        else "Backend restarted; this job can be resumed by its feature."
                    )
                    row.updated_at=now
                    db.add(M.JobEvent(job_id=row.id,seq=self._next_seq(db,M,row.id),level="warning",event_type="interrupted",
                                      payload_json=json.dumps({"reason":"process_restart","recoverable":resumable})))
                db.commit()
            self._ready=True
        except Exception:
            # Persistence must never prevent the application from starting.
            pass

    @staticmethod
    def _next_seq(db,M,jid):
        row=db.query(M.JobEvent).filter_by(job_id=jid).order_by(M.JobEvent.seq.desc()).first(); return int(row.seq+1 if row else 1)

    def _persist(self,jid:str,*,event_type:str|None=None,level="info",payload:dict|None=None,sync:bool=False,**fields):
        """Queue a durable job update for the single writer thread (never blocks on SQLite)."""
        self._db_ready()
        try:
            event=(level,event_type,json.dumps(payload or {},default=str)) if event_type else None
            _writer.put(jid,fields,event)
            if sync:_writer.flush()
        except Exception:
            pass

    def submit(self, kind: str, fn, *, checkpoint:dict|None=None, trace_id:str|None=None) -> str:
        self._db_ready(); jid=uuid.uuid4().hex[:12]; trace_id=trace_id or uuid.uuid4().hex[:16]; ev=threading.Event(); now=time.time()
        job={"id":jid,"trace_id":trace_id,"kind":kind,"status":"running","message":"","total":0,"done":0,"result":None,"error":None,"trace":None,"created":now,"log":[]}
        with self._lock:self._jobs[jid]=job;self._cancels[jid]=ev
        try:
            from app.db.base import SessionLocal
            from app.db import models as M
            with SessionLocal() as db:
                db.add(M.JobRun(id=jid,trace_id=trace_id,kind=kind,status="running",checkpoint_json=json.dumps(checkpoint or {}),created_at=now,updated_at=now,heartbeat_at=now));db.commit()
        except Exception:pass

        last_snapshot=[0.0]; last_event=[0.0]; last_phase=[""]
        def progress(message=None, log=None, total=None, done=None, checkpoint=None, **details):
            # UI progress is always updated in memory immediately. Durable SQLite writes are
            # deliberately coalesced so a fast simulation worker is never throttled by hundreds
            # of tiny progress transactions.
            with self._lock:
                if message is not None:job["message"]=message
                if total is not None:job["total"]=int(total)
                if done is not None:job["done"]=int(done)
                for key,value in details.items():
                    if key in {"generation","generation_total","target_candidates","generated_candidates","rejected_candidates","simulated_candidates","accepted_candidates","strategy","phase","category",
                                "batch_total","batch_complete","batch_active","batch_queued","batch_failed","longest_active_seconds",
                                "inflight_configs","queued_configs","worker_total","worker_active","configs_succeeded","configs_failed","configs_retried","configs_recovered",
                                "throughput_per_min","avg_batch_seconds","effective_batch_size","effective_concurrency","resource_profile","throttle_events","wave_count","retry_limit",
                                "run_id","configuration_budget","configurations_reserved","autopilot_stage","sample","sample_candidates","strategy_allocation","proposal_count","validated_count","survivor_count",
                                "passed_so_far","best_fitness","best_expr","eta_seconds","brain_slots"}:job[key]=value
                if log is not None:
                    job["log"].append({"t":time.time(),"msg":str(log)[:500]});job["log"][:]=job["log"][-_LOG_LIMIT:]
                snapshot={"message":job.get("message", ""),"total":job.get("total",0),"done":job.get("done",0),"status":job.get("status","running")}
            now2=time.time(); phase=str(details.get("phase") or "")
            phase_changed=bool(phase and phase!=last_phase[0])
            need_snapshot=(now2-last_snapshot[0]>=_SNAPSHOT_INTERVAL) or phase_changed or checkpoint is not None
            need_event=phase_changed or (log is not None and now2-last_event[0]>=_EVENT_INTERVAL)
            if not need_snapshot and not need_event:
                return
            last_snapshot[0]=now2
            if checkpoint is not None:snapshot["checkpoint_json"]=json.dumps(checkpoint,default=str)
            event_type="progress" if need_event else None
            payload={"message":message,"log":str(log)[:500] if (log is not None and need_event) else None,"done":done,"total":total,**details}
            self._persist(jid,event_type=event_type,payload=payload,**snapshot)
            if need_event:last_event[0]=now2
            if phase_changed:last_phase[0]=phase

        held_awake=[False]
        def run():
            try:
                # Propagate the durable job trace into every BRAIN call made on this worker thread.
                try:
                    from app.brain import engine as _brain_engine
                    _brain_engine.set_trace_id(trace_id)
                except Exception:
                    pass
                last_session_check=[0.0]; protected=kind in _PROTECTED_KINDS
                if protected:
                    _keep_awake.acquire(); held_awake[0]=True
                login_ok=threading.Event(); login_ok.set(); checker=threading.Lock()

                def wait_for_login(state):
                    """Pause new work in place until the session is valid again (no Resume needed)."""
                    renewal=state.get("renewal") or {}
                    why=("needs biometrics to renew" if renewal.get("state")=="biometrics"
                         else "expired" if not state.get("ok") else "has under 10 minutes left")
                    stamp=time.strftime("%H:%M")
                    with self._lock:job["waiting_login"]=True;job["waiting_since"]=time.time()
                    progress(message=f"Waiting for login since {stamp}: the BRAIN session {why}. "
                                     "Log in and this job continues automatically.",
                             log=f"session guard: waiting for login ({why})",phase="waiting_login")
                    deadline=time.monotonic()+_LOGIN_WAIT_SECONDS
                    while not ev.is_set():
                        if time.monotonic()>=deadline:
                            with self._lock:job["stop_reason"]="session";job["stopped_at"]=time.time()
                            ev.set()
                            progress(message=f"Paused at {time.strftime('%H:%M')}: no login after waiting. "
                                             "Log in, then Resume to finish the remaining work.",
                                     log="session guard stopped this job after the login wait")
                            break
                        ev.wait(min(5.0,max(0.05,deadline-time.monotonic())))
                        if ev.is_set():break
                        try:
                            if not _session_guard.check().get("needs_login"):
                                progress(message="Login confirmed — continuing.",log="session valid again; job continues",phase="resumed")
                                break
                        except Exception:
                            pass
                    with self._lock:job["waiting_login"]=False

                def guarded_cancel():
                    if protected and not ev.is_set():
                        if not login_ok.is_set():
                            if getattr(_tls,"poller",False):
                                return ev.is_set()
                            while not login_ok.is_set() and not ev.is_set():
                                login_ok.wait(1)
                            return ev.is_set()
                        if time.time()-last_session_check[0]>=15 and checker.acquire(blocking=False):
                            try:
                                last_session_check[0]=time.time()
                                state=_session_guard.check()
                                if state.get("renewed"):
                                    progress(log="BRAIN session renewed automatically")
                                if state.get("needs_login") and not getattr(_tls,"poller",False):
                                    login_ok.clear()
                                    try:wait_for_login(state)
                                    finally:login_ok.set()
                            except Exception:
                                login_ok.set()
                            finally:
                                checker.release()
                    return ev.is_set()
                res=fn(progress,guarded_cancel)
                if job.get("stop_reason") and isinstance(res,dict):
                    res={**res,"stopped_reason":job["stop_reason"],"stopped_at":job.get("stopped_at")}
                with self._lock:job["status"]="cancelled" if ev.is_set() else "done";job["result"]=res
                self._persist(jid,event_type=job["status"],payload={"result":res},status=job["status"],result_json=json.dumps(res,default=str),sync=True)
            except Exception as e:
                tr=traceback.format_exc()
                with self._lock:job["status"]="error";job["error"]=str(e) or e.__class__.__name__;job["trace"]=tr
                self._persist(jid,event_type="error",level="error",payload={"error":job["error"]},status="error",error=job["error"],sync=True)
            finally:
                if held_awake[0]:
                    _keep_awake.release()
                try:
                    from app.brain import engine as _brain_engine
                    _brain_engine.set_trace_id("")
                except Exception:
                    pass
                self._prune_memory()
        threading.Thread(target=run,daemon=True,name=f"ace-job-{jid}").start();return jid

    def _prune_memory(self) -> None:
        """Keep only a small hot working set; durable history lives in SQLite."""
        with self._lock:
            terminal=[j for j in self._jobs.values() if j.get("status") not in {"running","queued","cancelling"}]
            terminal.sort(key=lambda x:float(x.get("created") or 0),reverse=True)
            keep={j.get("id") for j in terminal[:_MEMORY_JOB_LIMIT]}
            for old_id in [jid for jid,j in self._jobs.items() if j.get("status") not in {"running","queued","cancelling"} and jid not in keep]:
                self._jobs.pop(old_id,None);self._cancels.pop(old_id,None)

    def get(self,jid:str)->dict:
        with self._lock:
            j=self._jobs.get(jid)
            if j:
                d=dict(j);d["log"]=list(j.get("log",[]));return d
        self._db_ready()
        try:
            from app.db.base import SessionLocal
            from app.db import models as M
            with SessionLocal() as db:
                row=db.get(M.JobRun,jid)
                if not row:return {}
                events=db.query(M.JobEvent).filter_by(job_id=jid).order_by(M.JobEvent.seq.desc()).limit(_LOG_LIMIT).all()[::-1]
                try:result=json.loads(row.result_json or "null")
                except Exception:result=None
                return {"id":row.id,"trace_id":row.trace_id,"kind":row.kind,"status":row.status,"message":row.message,"total":row.total,"done":row.done,"result":result,"error":row.error or None,"created":row.created_at,"log":[{"t":e.created_at,"msg":(json.loads(e.payload_json or "{}").get("log") or json.loads(e.payload_json or "{}").get("message") or e.event_type)} for e in events]}
        except Exception:return {}


    def is_active(self,jid:str)->bool:
        """Return True only when this process still owns a live in-memory worker for the job."""
        with self._lock:
            job=self._jobs.get(jid)
            return bool(job and job.get("status") in {"running","cancelling"} and jid in self._cancels)

    def events(self,jid:str,after:int=0,limit:int=200)->list[dict]:
        self._db_ready()
        try:
            from app.db.base import SessionLocal
            from app.db import models as M
            with SessionLocal() as db:
                rows=db.query(M.JobEvent).filter(M.JobEvent.job_id==jid,M.JobEvent.seq>after).order_by(M.JobEvent.seq.asc()).limit(limit).all()
                out=[]
                for e in rows:
                    try:p=json.loads(e.payload_json or "{}")
                    except Exception:p={}
                    out.append({"seq":e.seq,"time":e.created_at,"level":e.level,"type":e.event_type,"payload":p})
                return out
        except Exception:return []

    def list_recent(self,limit:int=40)->list:
        self._db_ready(); items=[]
        try:
            from app.db.base import SessionLocal
            from app.db import models as M
            with SessionLocal() as db:
                rows=db.query(M.JobRun).order_by(M.JobRun.created_at.desc()).limit(max(limit*2,80)).all()
                items=[{"id":r.id,"trace_id":r.trace_id,"kind":r.kind,"status":r.status,"message":r.message,"total":r.total,"done":r.done,"created":r.created_at} for r in rows]
        except Exception:
            with self._lock:items=[{"id":j["id"],"kind":j["kind"],"status":j["status"],"message":j.get("message",""),"total":j.get("total",0),"done":j.get("done",0),"created":j.get("created",0)} for j in self._jobs.values()]
        # Running jobs: show live in-memory progress (durable rows lag by the writer interval).
        with self._lock:
            live={jid:j for jid,j in self._jobs.items() if j.get("status") in {"running","cancelling"}}
            for it in items:
                j=live.get(it["id"])
                if j:
                    it.update(status=j.get("status"),message=j.get("message",""),total=j.get("total",0),done=j.get("done",0),
                              waiting_login=bool(j.get("waiting_login")),passed_so_far=j.get("passed_so_far"),eta_seconds=j.get("eta_seconds"))
        items.sort(key=lambda j:(j["status"] not in {"running","queued","cancelling"},-j["created"]));return items[:limit]

    def cancel(self,jid:str)->bool:
        with self._lock:
            ev=self._cancels.get(jid);job=self._jobs.get(jid)
            if not ev or not job or job["status"]!="running":return False
            ev.set();job["message"]="cancelling…";job["status"]="cancelling"
        self._persist(jid,event_type="cancelling",status="cancelling",message="cancelling…");return True

    def cancel_kinds(self,kinds:set[str],message:str)->list[str]:
        cancelled=[]
        with self._lock:
            for jid,job in self._jobs.items():
                if job.get("status")=="running" and job.get("kind") in kinds:
                    ev=self._cancels.get(jid)
                    if ev:ev.set();job["message"]=message;job["status"]="cancelling";cancelled.append(jid)
        for jid in cancelled:self._persist(jid,event_type="cancelling",status="cancelling",message=message)
        return cancelled

jobs=JobManager()
