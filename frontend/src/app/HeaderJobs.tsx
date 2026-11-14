import { useEffect, useRef, useState } from "react";
import { cancelJob, useRecentJobs } from "../lib/jobs";
import { useToast } from "../lib/toast";
import { useSession } from "../lib/session";
import "./headerjobs.css";

interface Job { id: string; kind: string; status: string; message: string; total: number; done: number; waiting_login?: boolean; passed_so_far?: number | null; }

const ACTIVE = new Set(["running", "cancelling"]);
// A desktop notification reaches the user when the tab is in the background (e.g. overnight).
function notify(title: string, body: string) {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted" || !document.hidden) return;
    new Notification(title, { body, tag: "ace-" + title });
  } catch { /* optional */ }
}

const LABEL: Record<string, string> = {
  generate: "Generation", simulate: "Simulation", research: "Research", strategy: "Strategy Atlas",
  super: "SuperAlpha", super_suggest: "Super suggest", super_sim: "Super sim", selection: "Selection preview",
  rewrite: "Master prompt", "push-prompt": "Save prompt", "knowledge-judge": "AI verify",
  "knowledge-xregion": "Cross-region", "cross-region-sweep": "Cross-region sweep", "batch-queue": "Batch queue",
  "walk-forward": "Walk-forward", "prod-corr": "Prod-corr", correlation: "Correlation",
  "account-research-sync": "Account Metrics Sync", "my-alphas-sync": "My Alphas Sync", "catalog-sync": "Data Catalog Sync",
  evolve: "Evolution Study", evolution: "Evolution Study", overnight: "Overnight Run",
};
const WORDS: Record<string,string> = { ai:"AI", api:"API", llm:"LLM", pnl:"PnL", prod:"Production", corr:"Correlation", d0:"D0", d1:"D1" };
const label = (k: string) => LABEL[k] || String(k || "background-job")
  .trim().split(/[\s_-]+/).filter(Boolean)
  .map((word) => WORDS[word.toLowerCase()] || `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}`)
  .join(" ");

// Background-job indicator living in the HEADER. Shows a spinner + running count when work is in
// flight; click to see per-job progress. Toasts when a job finishes. Hidden when nothing runs.
export function HeaderJobs() {
  const { toast, toastErr } = useToast();
  const { jobs } = useRecentJobs(40);
  const { openLogin } = useSession();
  const waitedFor = useRef<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const prev = useRef<Record<string, string>>({});
  const seeded = useRef(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const userClosed = useRef(false);   // once the user closes it, stay closed until jobs go idle

  useEffect(() => {
    const list=jobs as Job[];
    if (seeded.current) {
      for (const j of list) {
        const was = prev.current[j.id];
        if (was && ACTIVE.has(was) && !ACTIVE.has(j.status)) {
          if (j.status === "done") { toast(`✓ ${label(j.kind)} finished.`, "ok"); notify(`${label(j.kind)} finished`, j.message || ""); }
          else if (j.status === "error") { toastErr(`${label(j.kind)} failed.`); notify(`${label(j.kind)} failed`, j.message || ""); }
        }
      }
    }
    for (const j of list) {
      if (j.waiting_login && !waitedFor.current.has(j.id)) {
        waitedFor.current.add(j.id);
        toastErr(`${label(j.kind)} is waiting for you to log in to BRAIN.`);
        notify("ACE Studio needs a BRAIN login", `${label(j.kind)} continues as soon as you log in.`);
      } else if (!j.waiting_login) waitedFor.current.delete(j.id);
    }
    prev.current = Object.fromEntries(list.map((j) => [j.id, j.status]));
    seeded.current = true;
  }, [jobs]);

  const runningCount = jobs.filter((j) => ACTIVE.has(j.status)).length;

  // Auto-open the dropdown whenever jobs are active — unless the user has closed it. When work
  // finishes (idle), reset so the next batch opens it again.
  useEffect(() => {
    if (runningCount > 0) { if (!userClosed.current) setOpen(true); }
    else { userClosed.current = false; setOpen(false); }
  }, [runningCount]);

  // NOTE: the dropdown intentionally does NOT close on an outside click. Once open it stays
  // open until the user explicitly clicks the ✕ close button (or jobs go idle) — so clicking
  // around the app while jobs run never dismisses the progress panel.
  const close = () => { userClosed.current = true; setOpen(false); };

  const running = (jobs as Job[]).filter((j) => ACTIVE.has(j.status));
  const waiting = running.some((j) => j.waiting_login);
  const cancel=async(id:string)=>{const d=await cancelJob(id);if(d.error)toastErr(d.error);else if(d.cancelled)toast("Stopping job…","warn");};
  if (!running.length) return null;

  return (
    <div className="hjobs" ref={wrap}>
      <button className="hjobs-btn" onClick={() => setOpen((v) => { const nv = !v; userClosed.current = !nv; return nv; })} title={`${running.length} job(s) running`}>
        {waiting ? <b className="hjobs-wait">!</b> : <span className="spin" />} <b>{running.length}</b>
      </button>
      {open ? (
        <div className="hjobs-pop">
          <div className="hjobs-pophead">
            <span>{running.length} running</span>
            <button className="hjobs-close" onClick={close} title="Close" aria-label="Close">✕</button>
          </div>
          {running.map((j) => (
            <div key={j.id} className="hjobs-item">
              <div className="hjobs-itemhead"><div className="hjobs-kind">{label(j.kind)}</div><button className="hjobs-stop" onClick={()=>cancel(j.id)}>Stop</button></div>
              {j.waiting_login
                ? <div className="hjobs-msg hjobs-waiting">Waiting for login — continues by itself after you log in. <button className="hjobs-stop" onClick={openLogin}>Log in</button></div>
                : <div className="hjobs-msg">{j.message || "working…"}</div>}
              {j.total ? <div className="hjobs-bar"><div style={{ width: `${Math.round(100 * (j.done ?? 0) / Math.max(1, j.total))}%` }} /></div> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
