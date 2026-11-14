import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { usePersistentState } from "../../lib/persist";
import { NumberInput } from "../../lib/NumberInput";
import { AlphaCell } from "../../lib/AlphaCell";
import { useToast } from "../../lib/toast";
import "./overnight.css";

type Any = any;
const n2 = (v: Any) => (v == null || !Number.isFinite(+v) ? "—" : (+v).toFixed(2));
const time = (sec?: number | null) => sec ? new Date(sec * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "—";
const fmtEta = (sec: number) => sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.round((sec % 3600) / 60)}m` : `${Math.max(1, Math.round(sec / 60))} min`;

// Overnight: paste ideas, choose how long, press one button. ACE orders the ideas by your own
// history, skips repeats of ideas that already failed, screens on the best configuration,
// renews the session, and the morning report below says what happened and what to do next.
export function Overnight() {
  const R = useResearch();
  const nav = useNavigate();
  const { toast, toastErr } = useToast();
  const [expr, setExpr] = usePersistentState("overnight:expr", (R.pending || []).join("\n"));
  const [hours, setHours] = usePersistentState("overnight:hours", 8);
  const [budget, setBudget] = usePersistentState("overnight:budget", 0);
  const [unis, setUnis] = usePersistentState<string[]>("overnight:unis", [R.ctx.universe]);
  const [neuts, setNeuts] = usePersistentState<string[]>("overnight:neuts", ["INDUSTRY", "SUBINDUSTRY"]);
  const [checkSub, setCheckSub] = usePersistentState("overnight:checksub", true);
  const [plan, setPlan] = useState<Any>(null);
  const [report, setReport] = useState<Any>(null);
  const [live, setLive] = useState<Any>(null);
  const [resumable, setResumable] = useState<Any>(null);
  const [starting, setStarting] = useState(false);

  const universes: string[] = R.universes(R.ctx.instrument, R.ctx.region, R.ctx.delay) as string[];
  const neutOpts = useMemo<string[]>(() => {
    const recs = (R.options || []).filter((o: Any) => o.instrument === R.ctx.instrument && o.region === R.ctx.region);
    return [...new Set<string>(recs.flatMap((o: Any) => (o.neutralizations || []).map(String)))];
  }, [R.options, R.ctx]);
  useEffect(() => { setUnis((p) => { const k = p.filter((u) => universes.includes(u)); return k.length ? k : [universes[0] || "TOP3000"]; }); }, [R.ctx.region, universes.length]);
  useEffect(() => { if (neutOpts.length) setNeuts((p) => { const k = p.filter((x) => neutOpts.includes(x)); return k.length ? k : [neutOpts.includes("INDUSTRY") ? "INDUSTRY" : neutOpts[0]]; }); }, [neutOpts]);

  const exprs = expr.split("\n").map((s) => s.trim()).filter(Boolean);
  const toggle = (arr: string[], v: string, set: (x: string[]) => void) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const body = () => ({ expressions: exprs, region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument,
    universes: unis, neutralizations: neuts, hours, budget, check_submission: checkSub });

  // One reader for the report and the live job. While a run is going, refresh every 5 s;
  // otherwise once a minute (cheap: one local query).
  async function refresh() {
    const [rep, res] = await Promise.all([api.get<Any>("/simulate/report"), api.get<Any>("/simulate/resumable")]);
    if (!rep.error) setReport(rep);
    setResumable(res?.available ? res : null);
    if (rep?.running && rep.job_id) {
      const j = await api.get<Any>(`/meta/jobs/${rep.job_id}`);
      setLive(j.error ? null : j);
    } else setLive(null);
  }
  useEffect(() => {
    void refresh();
    const t = window.setInterval(() => void refresh(), report?.running ? 5000 : 60000);
    const wake = () => void refresh();
    window.addEventListener("ace-job-started", wake);
    return () => { window.clearInterval(t); window.removeEventListener("ace-job-started", wake); };
  }, [report?.running]);

  async function preview() {
    if (!exprs.length) return toast("Paste expressions first (one per line).", "warn");
    const d = await api.post<Any>("/simulate/overnight/plan", body());
    if (d.error) return toastErr(d.error);
    setPlan(d);
  }
  async function start() {
    if (!exprs.length) return toast("Paste expressions first (one per line).", "warn");
    if (!unis.length || !neuts.length) return toast("Pick at least one universe and neutralization.", "warn");
    setStarting(true);
    // Ask once, on this click, so a login request or the finish can reach you while the tab is hidden.
    try { if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission(); } catch { /* optional */ }
    const d = await api.post<Any>("/simulate/overnight", body());
    setStarting(false);
    if (d.error || !d.job_id) return toastErr(d.error || "Could not start.");
    window.dispatchEvent(new CustomEvent("ace-job-started", { detail: d.job_id }));
    toast(`Overnight run started for ${hours ? `${hours} h` : "the full budget"}. You can close this screen.`, "ok");
    setPlan(null); void refresh();
  }
  async function resume() {
    if (!resumable) return;
    const d = await api.post<Any>(`/simulate/resume/${resumable.job_id}`);
    if (d.error || !d.job_id) return toastErr(d.error || "Could not resume.");
    window.dispatchEvent(new CustomEvent("ace-job-started", { detail: d.job_id }));
    toast("Resumed — finished configurations are reused.", "ok"); void refresh();
  }
  async function stop() {
    if (!report?.job_id) return;
    const d = await api.post<Any>(`/meta/jobs/${report.job_id}/cancel`);
    if (d.cancelled) toast("Stopping — simulations already on BRAIN are still collected.", "warn");
  }
  function act(step: Any) {
    if (step.kind === "simulate_negations" && step.expressions?.length) { setExpr(step.expressions.join("\n")); toast("Negated expressions loaded — start a run when ready."); }
    else if (step.kind === "review") nav("/results");
    else if (step.kind === "resume") void resume();
    else if (step.kind === "new_ideas") nav("/generate");
  }

  const running = !!report?.running;
  const pct = live?.total ? Math.round(100 * (live.done || 0) / Math.max(1, live.total)) : 0;

  return (
    <div className="overnight-page">
      <section className="panel overnight-launch">
        <header><span className="eyebrow">ONE BUTTON</span><h1>Overnight run</h1>
          <p>Paste ideas, choose how long, start. ACE runs the most promising first, skips repeats of ideas that already failed, renews the session and saves every result as it arrives.</p></header>

        {resumable && !running ? <div className="cost-readout" role="alert"><b>A run stopped at {time(resumable.stopped_at)} ({resumable.status === "interrupted" ? "the app restarted" : "no BRAIN login"}).</b>
          <span>Resume finishes it; completed configurations are reused.</span><span><button className="btn sm" onClick={() => void resume()}>Resume</button></span></div> : null}

        {running ? <div className="overnight-live">
          <div className="overnight-live-head">{live?.waiting_login ? <b className="warn">Waiting for login — the run continues by itself after you log in.</b> : <><span className="spin" /> <b>Running since {time(report.started_at)}</b></>}
            <button className="btn ghost sm" onClick={() => void stop()}>Stop</button></div>
          <div className="hjobs-bar"><div style={{ width: `${pct}%` }} /></div>
          <div className="mut overnight-stats">
            <span><b>{report.simulated}</b> simulated</span><span><b>{report.passed}</b> passed</span>
            {live?.eta_seconds ? <span>stage ends in about <b>{fmtEta(live.eta_seconds)}</b></span> : null}
            {live?.best_fitness != null ? <span>best fitness <b>{n2(live.best_fitness)}</b></span> : null}
          </div>
          <div className="mut overnight-msg">{live?.message || "working…"}</div>
        </div> : null}

        <label className="fld"><span>Ideas · one expression per line ({exprs.length})</span>
          <textarea value={expr} onChange={(e) => { setExpr(e.target.value); setPlan(null); }} rows={8} placeholder="rank(ts_delta(close, 5))" /></label>
        <div className="overnight-row">
          <label className="fld"><span>Hours</span><NumberInput min={0} step="0.5" fallback={8} value={hours} onChange={setHours} /></label>
          <label className="fld"><span>Max simulations (0 = auto)</span><NumberInput min={0} fallback={0} value={budget} onChange={setBudget} /></label>
          <label className="fld"><span>Market</span><input value={`${R.ctx.region} · D${R.ctx.delay}`} readOnly title="Change the market in the header" /></label>
        </div>
        <div className="mut overnight-label">Universes</div>
        <div className="dx-filters wrap">{universes.map((u) => <span key={u} className={"pill" + (unis.includes(u) ? " on" : "")} onClick={() => toggle(unis, u, setUnis)}>{u}</span>)}</div>
        <div className="mut overnight-label">Neutralizations</div>
        <div className="dx-filters wrap">{neutOpts.map((x) => <span key={x} className={"pill" + (neuts.includes(x) ? " on" : "")} onClick={() => toggle(neuts, x, setNeuts)}>{x}</span>)}</div>
        <div className="dx-filters"><span className={"pill" + (checkSub ? " on" : "")} onClick={() => setCheckSub((v) => !v)}
          title="Correlation and submission checks for alphas that already clear Sharpe and Fitness (finalists only).">Check finalists for correlation</span></div>

        {plan ? <div className="cost-readout"><b>{plan.candidates} candidate(s) · about {plan.staged_estimate} simulations ({plan.saving_pct}% fewer than every configuration)</b>
          {plan.skipped?.length ? <span>{plan.skipped.length} skipped as repeats of ideas that already failed here: {plan.skipped.slice(0, 3).map((x: Any) => <code key={x.expression}>{x.expression}</code>)}{plan.skipped.length > 3 ? " …" : ""}</span> : <span>No repeats of failed ideas.</span>}
          {plan.ranking?.length ? <span>First up: <code>{plan.ranking[0].expression}</code>{plan.ranking[0].note ? ` (${plan.ranking[0].note})` : ""}</span> : null}</div> : null}

        <div className="overnight-actions">
          <button className="btn ghost" onClick={() => void preview()} disabled={!exprs.length}>Preview</button>
          <button className="btn simulation-run-primary" onClick={() => void start()} disabled={starting || running || !exprs.length}>
            {starting ? <><span className="spin" /> Starting…</> : running ? "Running…" : "▶ Start overnight run"}</button>
        </div>
        <p className="mut overnight-note">Keep the computer on. ACE keeps Windows awake, shares BRAIN slots across jobs and backs off when BRAIN throttles. Fine control lives in Simulation.</p>
      </section>

      <section className="panel overnight-report">
        <header className="dx-head"><b>Morning report</b>{report?.available ? <span className="mut">{report.region} · D{report.delay} · {time(report.started_at)} → {report.running ? "now" : time(report.finished_at)}</span> : null}</header>
        {!report?.available ? <div className="mut overnight-empty">No overnight run yet. Start one on the left; the report appears here.</div> : <div className="panel-scroll">
          <div className="overnight-kpis">
            <div><span>Simulated</span><b>{report.simulated}</b></div>
            <div><span>Passed</span><b className={report.passed ? "ok" : ""}>{report.passed}</b></div>
            <div><span>Pass rate</span><b>{(100 * (report.pass_rate || 0)).toFixed(1)}%</b></div>
            <div><span>Per hour</span><b>{report.per_hour}</b></div>
          </div>
          {report.next_steps?.length ? <><h3>Next steps</h3><ul className="overnight-steps">
            {report.next_steps.map((s: Any, i: number) => <li key={i}><span>{s.text}</span>{["simulate_negations", "review", "resume", "new_ideas"].includes(s.kind) ? <button className="btn ghost sm" onClick={() => act(s)}>{s.kind === "simulate_negations" ? "Load" : s.kind === "resume" ? "Resume" : "Open"}</button> : null}</li>)}
          </ul></> : null}
          {report.top?.length ? <><h3>Best alphas</h3><div className="overnight-tablewrap"><table className="overnight-table"><thead><tr><th>Expression</th><th>Sharpe</th><th>Fitness</th><th>Turnover</th><th>Self corr</th><th>Setup</th></tr></thead>
            <tbody>{report.top.map((r: Any) => <tr key={r.alpha_id + r.universe + r.neutralization} className={r.passed ? "pass" : ""}>
              <td><AlphaCell expr={r.expression} max={60} /></td><td>{n2(r.sharpe)}</td><td>{n2(r.fitness)}</td><td>{r.turnover == null ? "—" : `${Math.round(100 * r.turnover)}%`}</td><td>{n2(r.self_corr)}</td><td className="mut">{r.universe} / {r.neutralization}</td></tr>)}</tbody></table></div></> : null}
          {report.failures?.length ? <><h3>Why the rest failed</h3><ul className="overnight-fails">{report.failures.map((f: Any) => <li key={f.reason}><span>{f.reason}</span><b>{f.count}</b></li>)}</ul></> : null}
          {report.skipped?.length ? <details><summary className="mut">{report.skipped.length} idea(s) skipped as repeats of failed ideas</summary>
            <ul className="overnight-fails">{report.skipped.map((x: Any) => <li key={x.expression}><code>{x.expression}</code><span className="mut">{x.reason}</span></li>)}</ul></details> : null}
          {report.errors?.length ? <details><summary className="mut">{report.errors.length} BRAIN error message(s)</summary><ul>{report.errors.map((e: string, i: number) => <li key={i} className="mut">{e}</li>)}</ul></details> : null}
        </div>}
      </section>
    </div>
  );
}
