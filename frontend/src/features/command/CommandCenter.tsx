import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { terminal, useRecentJobs, type AceJob } from "../../lib/jobs";
import "../workspace.css";

type Any = any;

const fmt = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString() : "—";
};
const jobLabel = (job: AceJob) => String(job.kind || "task").replaceAll("-", " ").replaceAll("_", " ");

export function CommandCenter() {
  const nav = useNavigate();
  const { jobs, refresh: refreshJobs } = useRecentJobs(30);
  const [overview, setOverview] = useState<Any>({});
  const [catalog, setCatalog] = useState<Any>({});
  const [online, setOnline] = useState(false);
  const [loading, setLoading] = useState(false);

  async function load(force = false) {
    setLoading(true);
    const [account, health, ping] = await Promise.all([
      api.get<Any>(`/account-research/overview${force ? "?refresh=true" : ""}`),
      api.get<Any>("/catalog/health"),
      api.get<Any>("/health/ping"),
    ]);
    if (!account.error) setOverview(account);
    if (!health.error) setCatalog(health);
    setOnline(!ping.error);
    await refreshJobs();
    setLoading(false);
  }

  useEffect(() => { load(false); }, []);

  const simulations = overview.simulations || {};
  const submissions = overview.submissions || {};
  const alpha = overview.alpha_summary || {};
  const account = overview.account || {};
  const pyramids = overview.pyramids || {};
  const allowance = overview.simulation_allowance || {};

  const running = useMemo(() => jobs.filter((j) => !terminal(j.status)), [jobs]);
  const failed = useMemo(() => jobs.filter((j) => ["error", "failed", "interrupted"].includes(String(j.status))).slice(0, 6), [jobs]);
  const completed = useMemo(() => jobs.filter((j) => j.status === "done").slice(0, 6), [jobs]);

  const cards = [
    ["ACCOUNT LEVEL", account.level || account.genius_level || "—", account.approved === true ? "Approved BRAIN account" : "BRAIN account"],
    ["IS ALPHAS", fmt(alpha.is), "Account alpha summary"],
    ["OS ALPHAS", fmt(alpha.os), "Account alpha summary"],
    ["SIMULATIONS · YTD", fmt(simulations.ytd?.value), `This month ${fmt(simulations.current?.value)}`],
    ["SIMULATIONS LEFT TODAY", fmt(allowance.remaining), `${fmt(allowance.used)} / ${fmt(allowance.limit || 5000)} used`],
    ["SUBMISSIONS · YTD", fmt(submissions.ytd?.value), `This month ${fmt(submissions.current?.value)}`],
    ["LOCAL SUBMITTED", fmt(overview.local_submitted_alphas), "Synchronized in My Alphas"],
    ["ACTIVE PYRAMID SCOPES", fmt(pyramids.active_scopes), pyramids.period_start ? `Current quarter · ≥${fmt(pyramids.minimum_alphas || 3)} alphas` : `${fmt(pyramids.alpha_total)} alpha placements`],
    ["MAX PYRAMID MULTIPLIER", pyramids.max_multiplier == null ? "—" : `${Number(pyramids.max_multiplier).toFixed(2)}×`, pyramids.average_multiplier == null ? "No multiplier data" : `Average ${Number(pyramids.average_multiplier).toFixed(2)}×`],
  ];

  const actions = [
    ["Data Catalog", "Synchronize datasets and fields", "/catalog"],
    ["AutoPilot", "Run autonomous dataset-to-alpha research", "/autopilot"],
    ["Simulation", "Run and inspect alpha simulations", "/simulate"],
    ["My Alphas", "Review your synchronized alpha ledger", "/my-alphas"],
  ];

  return <div className="system-overview-page route-workspace">
    <header className="system-overview-head">
      <div>
        <span className="eyebrow">ACE STUDIO</span>
        <h1>System Overview</h1>
        <p>Account state, research infrastructure and active work. Nothing else.</p>
      </div>
      <div className="system-overview-status">
        <span className={`system-light ${online ? "online" : ""}`}>{online ? "ONLINE" : "OFFLINE"}</span>
        <button className="btn ghost sm" disabled={loading} onClick={() => load(true)}>{loading ? "Refreshing…" : "Refresh"}</button>
      </div>
    </header>

    <section className="system-card-grid">
      {cards.map(([label, value, note]) => <article className="system-stat-card" key={String(label)}>
        <span>{label}</span><b>{String(value)}</b><small>{String(note)}</small>
      </article>)}
    </section>

    <section className="system-overview-workgrid">
      <article className="system-panel system-activity-panel">
        <header><div><span>ACCOUNT ACTIVITY</span><h2>Current research pace</h2></div></header>
        <div className="system-activity-grid">
          <div><span>Simulations yesterday</span><b>{fmt(simulations.yesterday?.value)}</b></div>
          <div><span>Simulations this month</span><b>{fmt(simulations.current?.value)}</b><small>Previous {fmt(simulations.previous?.value)}</small></div>
          <div><span>Simulations total</span><b>{fmt(simulations.total?.value)}</b></div>
          <div><span>Submissions yesterday</span><b>{fmt(submissions.yesterday?.value)}</b></div>
          <div><span>Submissions this month</span><b>{fmt(submissions.current?.value)}</b><small>Previous {fmt(submissions.previous?.value)}</small></div>
          <div><span>Submissions total</span><b>{fmt(submissions.total?.value)}</b></div>
          <div><span>Catalog fields</span><b>{fmt(catalog.field_concepts)}</b><small>{fmt(catalog.contexts)} contexts</small></div>
          <div><span>PROD alphas</span><b>{fmt(alpha.prod)}</b></div>
        </div>
      </article>

      <article className="system-panel system-tasks-panel">
        <header><div><span>TASKS</span><h2>{running.length ? `${running.length} active task${running.length === 1 ? "" : "s"}` : "No active tasks"}</h2></div></header>
        <div className="system-task-list">
          {running.map((j) => <div className="system-task running" key={j.id}><i className="spin"/><span><b>{jobLabel(j)}</b><small>{j.message || j.status}</small></span><strong>{j.total ? `${j.done || 0}/${j.total}` : "LIVE"}</strong></div>)}
          {!running.length ? <div className="system-task-empty">ACE has no background work running right now.</div> : null}
          {failed.length ? <div className="system-task-section">Recent issues</div> : null}
          {failed.map((j) => <div className="system-task failed" key={j.id}><span><b>{jobLabel(j)}</b><small>{j.error || j.message || j.status}</small></span><strong>FAILED</strong></div>)}
          {!running.length && !failed.length && completed.length ? <><div className="system-task-section">Recently completed</div>{completed.slice(0,4).map((j) => <div className="system-task" key={j.id}><span><b>{jobLabel(j)}</b><small>{j.message || "Completed"}</small></span><strong>DONE</strong></div>)}</> : null}
        </div>
      </article>
    </section>

    <section className="system-panel system-launch-panel">
      <header><div><span>WORKSPACES</span><h2>Continue working</h2></div></header>
      <div className="system-launch-grid">
        {actions.map(([title, note, path]) => <button key={title} onClick={() => nav(path)}><span><b>{title}</b><small>{note}</small></span><strong>→</strong></button>)}
      </div>
    </section>

    <footer className="system-overview-foot">
      <span>{overview.updated_at ? `Account snapshot ${new Date(Number(overview.updated_at) * 1000).toLocaleString()}` : "Account snapshot unavailable"}</span>
      {Object.keys(overview.errors || {}).length ? <span className="warn">Some account metrics were unavailable.</span> : null}
    </footer>
  </div>;
}
