import { useEffect, useMemo, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { usePersistentState } from "../../lib/persist";
import { useToast } from "../../lib/toast";
import "./forge.css";

type Any = any;

type PhaseKey = "planning" | "stage1" | "stage2" | "complete";

const BUDGET_PRESETS = [60, 120, 250, 500];
const OP_PRESETS = [2, 4, 6, 8];
const CONCURRENCY_PRESETS = [3, 4, 5, 6, 7, 8];

function phaseInfo(raw: string): { key: PhaseKey; title: string; detail: string } {
  const p = String(raw || "planning").toLowerCase();
  if (p === "complete" || p === "done") return { key: "complete", title: "Complete", detail: "Candidates ranked" };
  if (p.includes("stage2") || p.includes("robust")) return { key: "stage2", title: "Stage 2", detail: "Robustness validation" };
  if (p.includes("stage1") || p.includes("screen")) return { key: "stage1", title: "Stage 1", detail: "BRAIN screening" };
  return { key: "planning", title: "Planning", detail: "Building valid candidates" };
}

function pct(done: number, total: number) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, (done / total) * 100));
}

export function AutoPilot({portfolioReview=false}:{portfolioReview?:boolean} = {}) {
  const [portfolio,setPortfolio]=useState<Any>(null);
  const [portfolioBusy,setPortfolioBusy]=useState(false);
  const R = useResearch();
  const nav = useNavigate();
  const mounted = useRef(true);
  useEffect(() => { mounted.current=true; return () => { mounted.current=false; }; }, []);
  const [seed,setSeed] = usePersistentState("forge:seed",731);
  const [configBudget,setConfigBudget] = usePersistentState("forge:config-budget",0);
  const [holdout,setHoldout] = usePersistentState("forge:holdout",1);
  const [verify,setVerify] = usePersistentState("forge:verify",false);
  const [aiReview,setAiReview] = usePersistentState("forge:ai-review",false);
  const [runId,setRunId] = usePersistentState("forge:run-id","");
  const [history,setHistory] = useState<Any[]>([]);
  const [ledger,setLedger] = useState<Any>(null);
  const [page,setPage] = useState(0);
  const [resultPage,setResultPage] = useState(0);
  const [filter,setFilter] = useState("");
  async function reloadHistory() { const d=await api.get<Any>("/forge/runs"); if(mounted.current)setHistory(d.runs||[]); }
  useEffect(()=>{void reloadHistory();},[]);
  useEffect(()=>{
    if(!runId) return;
    let alive=true;
    async function load(){ const d=await api.get<Any>(`/forge/runs/${runId}/ledger?offset=${page*50}&limit=50`); if(alive){setLedger(d);if(d.result)setResult(d.result);} }
    void load(); const timer=window.setInterval(load,4000);
    return ()=>{alive=false;window.clearInterval(timer);};
  },[runId,page]);
  async function resumeRun(id:string) {
    setBusy(true);setRunId(id);setPage(0);setResult(null);
    const d=await api.post<Any>(`/forge/runs/${id}/resume`);
    if(d.error){setBusy(false);return toastErr(d.error);}
    setJobId(d.job_id);void poll(d.job_id);
  }
  function handoff(expression:string) {
    if(R.transferStudy) return toast("Close Transfer mode before handing off this single-scope experiment.","warn");
    R.setCtx({...R.ctx,region:result?.region||R.ctx.region,universe:result?.universe||R.ctx.universe,delay:result?.delay??R.ctx.delay,instrument:result?.instrument||R.ctx.instrument});
    R.setPending([expression]);nav("/simulate");
  }
  const { toast, toastErr } = useToast();
  const [mode, setMode] = usePersistentState<"single" | "multi">("forge:mode", "single");
  const [budget, setBudget] = usePersistentState("forge:budget", 120);
  const [concurrency, setConcurrency] = usePersistentState("forge:concurrency", 3);
  const [maxOps, setMaxOps] = usePersistentState("forge:maxops", 6);
  const [jobId, setJobId] = usePersistentState("forge:job", "");
  const [job, setJob] = useState<Any>(null);
  const [result, setResult] = useState<Any>(null);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<Any>(null);
  const selectedDatasets = R.selDatasets;
  const selectedFields = R.selFields;

  const payload = {
    dataset_ids: selectedDatasets,
    region: R.ctx.region,
    delay: R.ctx.delay,
    universe: R.ctx.universe,
    instrument: R.ctx.instrument,
    mode,
    field_ids: selectedFields,
    candidate_budget: Math.max(12, Number(budget) || 120),
    concurrency: Math.max(3, Math.min(8, Number(concurrency) || 3)),
    max_operators: Math.max(1, Math.min(20, Number(maxOps) || 6)),
    seed, configuration_budget: configBudget, holdout_years: holdout, verify_finalists: verify, ai_review: aiReview,
  };

  async function refreshPreview() {
    if (!selectedDatasets.length) { setPreviewLoading(false); return setPreview(null); }
    setPreviewLoading(true);
    const d = await api.post<Any>("/forge/preview", payload);
    setPreviewLoading(false);
    if (!d.error) setPreview(d);
  }

  useEffect(() => { refreshPreview(); }, [R.ctx.region, R.ctx.delay, R.ctx.universe, selectedDatasets.join("|"), selectedFields.join("|"), mode]);
  useEffect(() => { if (jobId) void poll(jobId); }, []);

  async function start() {
    if (!selectedDatasets.length) return toast("Select at least one dataset first in Data Explorer.", "warn");
    setBusy(true);
    setResult(null);
    setJob(null);
    const d = await api.post<Any>("/forge/run", payload);
    if (d.error || !d.job_id) {
      setBusy(false);
      return toastErr(d.error || "Could not start AutoPilot.");
    }
    setJobId(d.job_id);setRunId(d.run_id);setPage(0);
    poll(d.job_id);
  }

  async function poll(id: string) {
    while (mounted.current) {
      const d = await api.get<Any>(`/forge/jobs/${id}`);
      if (d.error && !d.status) {
        setBusy(false);
        setJobId("");
        setJob(null);
        return;
      }
      if(!mounted.current)return;
      setJob(d);
      const status = String(d.status || "");
      const active = d.active === true && ["running", "cancelling"].includes(status);
      setBusy(active);

      if (!active) {
        setJobId("");
        if (status === "done") {
          setResult(d.result);
          toast(`AutoPilot finished · ${d.result?.results?.length || 0} ranked candidates.`, "ok");
        } else if (["error", "failed"].includes(status)) {
          toastErr(d.error || "AutoPilot failed.");
        }
        void reloadHistory();
        break;
      }
      await new Promise((r) => setTimeout(r, 900));
    }
  }

  async function stop() {
    if (!jobId || stopping) return;
    setStopping(true);
    const d = await api.post<Any>(`/forge/jobs/${jobId}/cancel`);
    setStopping(false);
    if (d.error) return toastErr(d.error);
    if (!d.cancelled) {
      // The backend does not own a live worker anymore. Never leave stale local state
      // presenting this historical job as active.
      setBusy(false);
      setJobId("");
      setJob(null);
      return;
    }
    setJob((prev: Any) => prev ? { ...prev, status: "cancelling", active: true, message: "Stopping AutoPilot safely…" } : prev);
  }

  const live = job?.progress || {};
  const jobActive = job?.active === true && ["running", "cancelling"].includes(String(job?.status || ""));
  const interrupted = String(job?.status || "") === "interrupted";
  const phase = phaseInfo(live.phase || job?.autopilot_stage || job?.phase || (jobActive ? "planning" : result ? "complete" : "planning"));
  const done = Number(live.done ?? job?.done ?? 0);
  const total = Number(live.total ?? job?.total ?? 0);
  const rows = (result?.results || []).filter((r:Any)=>!filter || r.expression.toLowerCase().includes(filter.toLowerCase()));
  const sampleCandidates: Any[] = useMemo(() => {
    const structured = live.sample_candidates || job?.sample_candidates || [];
    if (structured.length) return structured;
    const strings = live.sample || job?.sample || result?.sample || [];
    return strings.slice(0, 12).map((expression: string) => ({ expression }));
  }, [job, result]);

  const activeStep = phase.key === "planning" ? 1 : phase.key === "stage1" ? 2 : phase.key === "stage2" ? 3 : 4;
  const canRun = !!selectedDatasets.length && !!preview?.ready && !busy;

  return <div className="autopilot-page route-workspace">
    <header className="ap-head">
      <div>
        <span className="eyebrow">AUTONOMOUS DATASET → ALPHA RESEARCH</span>
        <h1>AutoPilot</h1>
        <p>Choose the data and research budget. ACE builds valid expressions, screens them in BRAIN, then robustness-tests the strongest candidates automatically.</p>
      </div>
      <div className={`ap-status ${busy ? "is-live" : ""}`}>
        <span className="ap-status-dot" />
        <div><b>{busy ? phase.title : result ? "Last run complete" : "Ready"}</b><small>{R.ctx.region} · D{R.ctx.delay} · {R.ctx.universe}</small></div>
      </div>
    </header>

    <section className="ap-steps" aria-label="AutoPilot workflow">
      {["Prepare", "Screen", "Validate", "Rank"].map((label, i) => <div key={label} className={`ap-step ${activeStep === i + 1 ? "active" : ""} ${activeStep > i + 1 ? "done" : ""}`}><span>{i + 1}</span><b>{label}</b></div>)}
    </section>

    <section className="ap-workbench">
      <div className="ap-data-block">
        <div className="ap-section-head"><div><span>1 · DATA</span><b>Research universe</b></div><button className="btn ghost sm" disabled={busy} onClick={() => location.assign("/data")}>Change data</button></div>
        <div className="ap-data-grid">
          <div><span>DATASETS</span><b>{selectedDatasets.length || 0}</b><small>{selectedDatasets.length ? selectedDatasets.slice(0, 4).join(" · ") + (selectedDatasets.length > 4 ? ` · +${selectedDatasets.length - 4}` : "") : "Select in Data Explorer"}</small></div>
          <div><span>FIELDS AVAILABLE</span><b>{preview?.field_count ?? "—"}</b><small>{selectedFields.length ? `${selectedFields.length} explicitly selected` : "All local fields in selected datasets"}</small></div>
          <div><span>CONTEXT</span><b>{R.ctx.region} · D{R.ctx.delay}</b><small>{R.ctx.universe} · {R.ctx.instrument}</small></div>
        </div>
      </div>

      <div className="ap-controls">
        <div className="ap-control-group">
          <div className="ap-control-title"><span>2 · MODE</span><small>How fields may combine</small></div>
          <div className="ap-segment two">
            <button disabled={busy} className={mode === "single" ? "on" : ""} onClick={() => setMode("single")}><b>Single field</b><small>One primary field per alpha</small></button>
            <button disabled={busy} className={mode === "multi" ? "on" : ""} onClick={() => setMode("multi")}><b>Multi field</b><small>Typed cross-field formulas</small></button>
          </div>
        </div>

        <div className="ap-control-group">
          <div className="ap-control-title"><span>CANDIDATES</span><small>How broad the first search is</small></div>
          <div className="ap-button-row">{BUDGET_PRESETS.map(x => <button key={x} disabled={busy} className={Number(budget) === x ? "on" : ""} onClick={() => setBudget(x)}>{x}</button>)}<input aria-label="Custom candidate budget" type="number" min={12} max={1000} disabled={busy} value={budget} onChange={(e) => setBudget(Math.max(12, Math.min(1000, Number(e.target.value) || 120)))} /></div>
        </div>

        <div className="ap-control-group">
          <div className="ap-control-title"><span>MAX OPERATORS</span><small>Ceiling, not a required depth</small></div>
          <div className="ap-button-row">{OP_PRESETS.map(x => <button key={x} disabled={busy} className={Number(maxOps) === x ? "on" : ""} onClick={() => setMaxOps(x)}>{x}</button>)}<input aria-label="Custom max operators" type="number" min={1} max={20} disabled={busy} value={maxOps} onChange={(e) => setMaxOps(Math.max(1, Math.min(20, Number(e.target.value) || 6)))} /></div>
        </div>

        <div className="ap-control-group">
          <div className="ap-control-title"><span>CONCURRENCY</span><small>Parallel BRAIN work</small></div>
          <div className="ap-button-row compact">{CONCURRENCY_PRESETS.map(x => <button key={x} disabled={busy} className={Number(concurrency) === x ? "on" : ""} onClick={() => setConcurrency(x)}>{x}</button>)}</div>
        </div>
      </div>

      <div className="ap-runbar">
        <div className="ap-run-summary"><b>{previewLoading ? "Checking research universe…" : preview?.ready ? "Ready to research" : selectedDatasets.length ? "Catalog fields required" : "Choose datasets first"}</b><span>{previewLoading ? "Validating local fields and BRAIN context." : preview?.ready ? `${preview.field_count} fields · up to ${budget} candidates · 1–${maxOps} operators` : "AutoPilot uses only locally cataloged fields and BRAIN-valid settings."}</span></div>
        {jobActive ? <button className="btn secondary ap-stop" disabled={stopping} onClick={stop}>{stopping || String(job?.status) === "cancelling" ? <><span className="spin" aria-hidden="true"/>Stopping safely…</> : "Stop safely"}</button> : null}
        <button className="btn ap-run" disabled={!canRun} onClick={start}>{busy ? <><span className="spin" aria-hidden="true"/>{jobActive ? "AutoPilot is running" : "Starting AutoPilot…"}</> : "▶ Start AutoPilot"}</button>
      </div>
    </section>

    <details className="ap-details"><summary>Protocol, budget and reproducibility</summary><div className="ap-options">
      <label>Configuration cap (0 = {Number(budget)*2})<input type="number" min={0} max={10000} disabled={busy} value={configBudget} onChange={e=>setConfigBudget(Number(e.target.value))}/></label>
      <label>Seed<input type="number" disabled={busy} value={seed} onChange={e=>setSeed(Number(e.target.value))}/></label>
      <button className="btn ghost sm" disabled={busy} onClick={()=>setSeed(Math.floor(Math.random()*2147483647))}>New exploration seed</button>
      <label>Finalist test period<select disabled={busy} value={holdout} onChange={e=>setHoldout(Number(e.target.value))}>{[0,1,2,3,4,5,6].map(n=><option key={n} value={n}>{n ? `${n} year(s)` : "No test period"}</option>)}</select></label>
      <label><input type="checkbox" disabled={busy} checked={verify} onChange={e=>setVerify(e.target.checked)}/>Fresh finalist submission checks</label>
      <label><input type="checkbox" disabled={busy} checked={aiReview} onChange={e=>setAiReview(e.target.checked)}/>Optional AI finalist commentary (AI can make mistakes)</label>
    </div><p>{budget} baseline candidates; up to {configBudget||Number(budget)*2} logical configuration evaluations including negations and finalist tests. Network retries and evidence retrieval are additional requests. Resume reuses completed exact configurations.</p></details>
    <details className="ap-details"><summary>Saved experiments / resume</summary>{history.map(h=><div className="ap-history" key={h.id}><span>{h.request.region} D{h.request.delay} · seed {h.seed} · {h.spent}/{h.budget} · {h.status}</span><button className="btn ghost sm" disabled={busy} onClick={()=>{setRunId(h.id);setPage(0);setResult(null);}}>Review</button>{h.status!=="done"?<button className="btn ghost sm" disabled={busy} onClick={()=>resumeRun(h.id)}>Resume</button>:null}</div>)}</details>
    {runId ? <details className="ap-details"><summary>Every candidate / rejection ledger ({ledger?.total||0})</summary><a className="btn ghost sm" href={`/api/forge/runs/${runId}/bundle`} download>Export frozen experiment and evidence</a><p>Includes private research, never credentials. A fixed seed and frozen proposals reproduce the plan; live BRAIN results can change.</p>{(ledger?.items||[]).map((r:Any,i:number)=><div className="ap-ledger-row" key={i}><code>{r.expr}</code><span>{r.ok?"Valid":"Rejected"}</span><small>{(r.issues||[]).map((x:Any)=>x.message||x.code||String(x)).join(" · ")}{r.parent?` · Parent: ${r.parent}`:""}</small></div>)}<button className="btn ghost sm" disabled={!page} onClick={()=>setPage(page-1)}>Previous</button> <span>Page {page+1}</span> <button className="btn ghost sm" disabled={(page+1)*50>=(ledger?.total||0)} onClick={()=>setPage(page+1)}>Next</button></details>:null}
    {interrupted ? <section className="ap-interrupted"><div><span className="eyebrow">PREVIOUS RUN · INTERRUPTED</span><b>{job?.message || "The previous AutoPilot run is no longer active."}</b><small>Resume this experiment from Saved experiments when ready.</small></div><button className="btn ghost sm" onClick={() => setJob(null)}>Dismiss</button></section> : null}

    {jobActive ? <section className="ap-live">
      <div className="ap-live-top">
        <div><span className="eyebrow">LIVE RUN · {phase.title.toUpperCase()}</span><h2>{live.message || job?.message || "Preparing AutoPilot…"}</h2><p>{phase.detail}{live.engine_phase && live.engine_phase !== live.phase ? ` · engine: ${String(live.engine_phase).replaceAll("_", " ")}` : ""}</p></div>
        <div className="ap-live-count"><b>{done}</b><span>/ {total || "—"}</span></div>
      </div>
      <div className="ap-progress-track"><i style={{ width: `${pct(done, total)}%` }} /></div>
      <div className="ap-telemetry">
        <div><span>PROPOSALS</span><b>{live.proposal_count || "—"}</b></div>
        <div><span>VALIDATED</span><b>{live.validated_count || "—"}</b></div>
        <div><span>SURVIVORS</span><b>{live.survivor_count || "—"}</b></div>
        <div><span>ACTIVE</span><b>{live.worker_active || live.inflight_configs || 0}</b></div>
        <div><span>QUEUED</span><b>{live.queued_configs || 0}</b></div>
        <div><span>COMPLETED</span><b>{live.configs_succeeded || 0}</b></div>
        <div><span>CONTEXTS</span><b>{live.context_pairs_used || 0}{live.context_pairs_available ? ` / ${live.context_pairs_available}` : ""}</b></div>
      </div>
    </section> : null}

    {sampleCandidates.length ? <section className="ap-candidates">
      <div className="ap-section-head"><div><span>LIVE SAMPLE</span><b>{phase.key === "stage2" ? "Stage-1 survivors" : "Generated candidates"}</b></div><small>These appear before the full run finishes.</small></div>
      <div className="ap-candidate-grid">{sampleCandidates.slice(0, 12).map((x: Any, i: number) => <article key={`${x.expression}-${i}`} className="ap-candidate-card">
        <div className="ap-candidate-meta"><span>#{i + 1}</span><b>{x.source ? String(x.source).replaceAll("_", " ") : "candidate"}</b>{x.mean_sharpe != null ? <em>Sharpe {Number(x.mean_sharpe).toFixed(2)}</em> : null}</div>
        <code>{x.expression}</code>
        <footer><span>{x.field_count != null ? `${x.field_count} field${x.field_count === 1 ? "" : "s"}` : "generated"}</span><span>{x.operator_count != null ? `${x.operator_count} op${x.operator_count === 1 ? "" : "s"}` : "valid syntax"}</span>{x.context ? <span>{x.context}</span> : null}{x.pass_rate != null ? <span>{Math.round(Number(x.pass_rate) * 100)}% pass</span> : null}</footer>
      </article>)}</div>
    </section> : null}

    {result ? <>
      {portfolioReview?<div className="ap-details"><button className="btn ghost sm" disabled={portfolioBusy} onClick={async()=>{setPortfolioBusy(true);try{const d=await api.get<Any>(`/osmosis/autopilot/${result.run_id}/review`);if(d.error)toastErr(d.error);else setPortfolio(d);}finally{setPortfolioBusy(false);}}}>{portfolioBusy?<span className="spin"/>:null}Review local portfolio overlap</button>{portfolio?<details open><summary>{portfolio.region} D{portfolio.delay} · {portfolio.existing_eligible} allocation-eligible alphas</summary><p>{portfolio.warning}</p>{portfolio.reports?.map((r:Any)=><div className="ap-ledger-row" key={r.expression}><code>{r.expression}</code><span>{r.allocation_eligible?"Eligible":"Research"}</span><small>{r.available_comparisons} comparable histories · {r.nearest?.map((n:Any)=>`${n.alpha_id}: ${n.correlation.toFixed(3)} (${n.observations} days)`).join(" · ")} · {r.next_step}</small></div>)}</details>:null}</div>:null}
      <p>{result.configurations_reserved}/{result.configuration_budget} configurations reserved · {result.reused||0} exact cached results reused. Many historical trials increase overfitting risk. Review test-period and BRAIN checks in Results before drawing conclusions.</p>
      {result.ai?<details className="ap-details"><summary>AI finalist review</summary><p>{result.ai.warning}</p>{result.ai.reviews?.map((r:Any)=><div key={r.expression}><code>{r.expression}</code><p>{r.review}</p></div>)}</details>:null}
      <section className="ap-summary">
        <div><span>GENERATED</span><b>{result.generated}</b></div><div><span>VALID</span><b>{result.validated}</b></div><div><span>FIELDS USED</span><b>{result.diversity?.unique_fields ?? "—"}</b></div><div><span>OPERATORS</span><b>{result.diversity?.unique_operators ?? "—"}</b></div><div><span>CONTEXTS USED</span><b>{result.diversity?.context_pairs_used_total ?? "—"}</b></div><div><span>SURVIVORS</span><b>{result.stage1_survivors}</b></div><div><span>FINAL RANKED</span><b>{rows.length}</b></div>
      </section>
      <section className="ap-results">
        <div className="ap-section-head"><div><span>RESULTS</span><b>Candidate evidence ledger</b></div><input aria-label="Filter results" placeholder="Filter expression" value={filter} onChange={e=>{setFilter(e.target.value);setResultPage(0);}}/></div>
        <table><thead><tr><th>#</th><th>Expression</th><th>Robust</th><th>Pass</th><th>Sharpe</th><th>Fitness</th><th>Contexts</th><th>Evidence / action</th></tr></thead><tbody>{rows.slice(resultPage*50,resultPage*50+50).map((x: Any, i: number) => <tr key={i}><td>{i + 1}</td><td><code>{x.expression}</code></td><td><b>{Number(x.robust_score || 0).toFixed(3)}</b></td><td>{Math.round(Number(x.pass_rate || 0) * 100)}%</td><td>{x.mean_sharpe == null ? "—" : Number(x.mean_sharpe).toFixed(2)}</td><td>{x.mean_fitness == null ? "—" : Number(x.mean_fitness).toFixed(2)}</td><td>{x.contexts}</td><td>{x.evidence_level} · {x.pareto?"Complexity frontier":""}<small>{x.promotion_reason}</small><small>{x.correlation_known?"Numeric prod correlation available":"Prod correlation unknown"} · {x.holdout_available?"Test-period evidence available":"No test-period result"}</small><button className="btn ghost sm" onClick={()=>handoff(x.expression)}>Simulate</button>{x.inversion_candidate?<button className="btn ghost sm" onClick={()=>handoff(x.suggested_expression)}>Test negation</button>:null}</td></tr>)}</tbody></table><button className="btn ghost sm" disabled={!resultPage} onClick={()=>setResultPage(resultPage-1)}>Previous</button> Page {resultPage+1} <button className="btn ghost sm" disabled={(resultPage+1)*50>=rows.length} onClick={()=>setResultPage(resultPage+1)}>Next</button>
      </section>
    </> : null}
  </div>;
}
