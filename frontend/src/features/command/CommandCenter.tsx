import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { cancelJob, waitForJob } from "../../lib/jobs";
import { useToast } from "../../lib/toast";
import "../workspace.css";

type Any = any;
type View = "overview" | "controller";

const EVIDENCE_LABELS: Record<string,{title:string;short:string}> = {
  baseline:{title:"Establish reference evidence",short:"Use an already completed simulation as the reference point for later robustness checks. No new BRAIN call."},
  ablation:{title:"Compare with the parent",short:"Measure whether the child actually improved on its direct parent under the same settings."},
  settings_sensitivity:{title:"Check nearby settings",short:"See whether the result survives small decay/truncation changes."},
  sensitivity_matrix:{title:"Map local sensitivity",short:"Measure a compact neighborhood of settings, market choices and lookbacks."},
  temporal_holdout:{title:"Add temporal evidence",short:"Check whether the signal survives an independent time slice."},
  delay_transfer:{title:"Compare D0 / D1",short:"Measure retention across delays where both are supported."},
  region_transfer:{title:"Test another region",short:"Measure whether the mechanism transfers instead of fitting one market only."},
  correlation:{title:"Measure redundancy",short:"Compare the alpha with self, production and related signals."},
  regime_analysis:{title:"Inspect temporal stability",short:"Review year-by-year behavior without inventing market-regime labels."},
  market_regime_analysis:{title:"Measure independent regimes",short:"Align alpha PnL with a configured independent benchmark regime source."},
  expression_debugger:{title:"Debug the expression",short:"Evaluate eligible scalar subexpressions to locate where signal quality appears or disappears."},
  pnl_statistics:{title:"Add PnL statistics",short:"Compute uncertainty and distribution statistics when PnL history is available."},
  hypothesis_research:{title:"Research an underexplored field",short:"Create a bounded, auditable hypothesis from real catalog coverage debt."},
};
const humanEvidence = (a:Any) => EVIDENCE_LABELS[a.kind||a.action_type] || {title:String(a.kind||a.action_type||"Research action").replaceAll("_"," "),short:a.reason||"Acquire the next missing piece of measured evidence."};

export function CommandCenter(){
  const nav=useNavigate(),{toast,toastErr}=useToast();
  const [view,setView]=useState<View>("overview");
  const [summary,setSummary]=useState<Any>({}),[health,setHealth]=useState<Any>({}),[intel,setIntel]=useState<Any>({}),[online,setOnline]=useState(false),[accountMetrics,setAccountMetrics]=useState<Any>({});
  const [budget,setBudget]=useState(10),[runningPlan,setRunningPlan]=useState(false),[planStatus,setPlanStatus]=useState<Any>(null);
  const [preview,setPreview]=useState<Any>(null),[autoRuns,setAutoRuns]=useState<Any[]>([]),[activeJob,setActiveJob]=useState("");
  const [region,setRegion]=useState(""),[delay,setDelay]=useState(""),[seed,setSeed]=useState(17);
  const [autonomyMode,setAutonomyMode]=useState("evidence_only"),[hypothesisLimit,setHypothesisLimit]=useState(3),[candidatesPerHypothesis,setCandidatesPerHypothesis]=useState(4);
  const [auditView,setAuditView]=useState<Any>(null),[auditBusy,setAuditBusy]=useState("");
  const [multiFieldHypothesisLimit,setMultiFieldHypothesisLimit]=useState(2),[pairScope,setPairScope]=useState("cross_dataset");
  const [higherOrderPolicy,setHigherOrderPolicy]=useState("off"),[higherOrderHypothesisLimit,setHigherOrderHypothesisLimit]=useState(0);
  const [priorities,setPriorities]=useState<Any>({evidence:1,coverage:.8,novelty:.7,regime:.8,failure_avoidance:.8,user:1});

  async function load(){const [s,h,i,p,r,m]=await Promise.all([api.get<Any>("/analytics/summary"),api.get<Any>("/catalog/health"),api.get<Any>("/insights/overview"),api.get<Any>("/health/ping"),api.get<Any>("/experiments/control/runs?limit=10"),api.get<Any>("/my-alphas/metrics")]);if(!s.error)setSummary(s);if(!h.error)setHealth(h);if(!i.error)setIntel(i);if(!r.error)setAutoRuns(r.runs||[]);if(!m.error)setAccountMetrics(m);setOnline(!p.error)}
  useEffect(()=>{load()},[]);
  const controlPayload=()=>({fresh_budget:budget,action_limit:50,region,delay:delay===""?null:Number(delay),seed,strategy_slots:20,priorities,user_fields:[],user_datasets:[],autonomy_mode:autonomyMode,hypothesis_limit:hypothesisLimit,candidates_per_hypothesis:candidatesPerHypothesis,multi_field_hypothesis_limit:multiFieldHypothesisLimit,pair_scope:pairScope,higher_order_policy:higherOrderPolicy,higher_order_hypothesis_limit:higherOrderHypothesisLimit});
  async function previewPlan(){const out=await api.post<Any>("/experiments/control/plan",controlPayload());if(out.error)return toastErr(out.error);setPreview(out);toast("Frozen research plan prepared. No BRAIN calls were spent.","ok")}
  async function executePlan(resumeRunId=""){
    setRunningPlan(true);setPlanStatus(null);let start:Any;
    if(resumeRunId)start=await api.post<Any>(`/experiments/control/${resumeRunId}/resume`);else start=await api.post<Any>("/experiments/control/run",controlPayload());
    if(start.error||!start.job_id){setRunningPlan(false);return toastErr(start.error||"Could not start research controller")}
    if(start.plan)setPreview(start.plan);setActiveJob(start.job_id);window.dispatchEvent(new Event("ace-job-started"));
    const done=await waitForJob(start.job_id,{onUpdate:j=>setPlanStatus(j),interval:1800});setRunningPlan(false);setActiveJob("");
    if(done.status==="done")toast(`Controller spent ${done.result?.fresh_spent||0} fresh BRAIN calls across ${done.result?.actions_executed||0} actions.`,"ok");else if(done.status==="cancelled")toast("Controller paused safely. Resume keeps the same frozen plan.","warn");else toastErr(done.error||done.status);await load();
  }
  async function pausePlan(){if(!activeJob)return;const out=await cancelJob(activeJob);if(out.error)toastErr(out.error);else toast("Pausing after the current safe action…","warn")}
  async function branchRun(runId:string,startIndex:number){setRunningPlan(true);const out=await api.post<Any>(`/experiments/control/${runId}/branch`,{fresh_budget:budget,start_index:startIndex});setRunningPlan(false);if(out.error)return toastErr(out.error);toast(`Branched ${out.run_id||"controller run"}.`,"ok");await load()}
  async function terminateRun(runId:string){const out=await api.post<Any>(`/experiments/control/${runId}/terminate`);if(out.error)return toastErr(out.error);toast(`Controller run ${runId} terminated.`,"warn");await load()}
  async function openAudit(runId:string){setAuditBusy(runId);const out=await api.get<Any>(`/experiments/control/${runId}/audit`);setAuditBusy("");if(out.error)return toastErr(out.error);setAuditView(out)}

  const jobs=intel.jobs||[],running=jobs.filter((x:Any)=>x.status==="running"),failed=jobs.filter((x:Any)=>x.status==="error"),f=intel.funnel||summary.funnel||{},ei=intel.experiment_intelligence||{};
  const recommendations=(preview?.actions||intel.next_actions||[]).slice(0,10);
  const allocation=preview?.strategy_allocation?.allocation||{};
  const quickPaths=[["Explore data","Choose grounded datasets and fields","/data"],["Develop a mechanism","Create falsifiable hypotheses","/strategies"],["Build candidates","Generate typed expressions","/generate"],["Review evidence","Inspect measured results and robustness","/results"]];
  const measuredUseful=Number(f.useful||0), completed=Number(ei.completed_trials||f.simulations||0), yieldRate=completed?Math.round(100*measuredUseful/completed):0;
  const activitySum=(rows:any)=>Array.isArray(rows)?rows.reduce((n:number,x:any)=>n+Number(x?.[1]||0),0):null;
  const brainAlphaSummary=accountMetrics.alpha_summary||{};
  const alphaSummaryText=brainAlphaSummary?.unavailable?"Unavailable":brainAlphaSummary?.is!=null||brainAlphaSummary?.os!=null||brainAlphaSummary?.prod!=null?`IS ${brainAlphaSummary.is??0} · OS ${brainAlphaSummary.os??0} · PROD ${brainAlphaSummary.prod??0}`:"Not synchronized";
  const kpis=useMemo(()=>[
    ["Catalog fields",health.field_concepts??0,`${health.contexts||0} synchronized market contexts`],
    ["Candidates",ei.unique_candidates??f.expressions??0,"unique normalized expressions"],
    ["Measured trials",ei.completed_trials??f.simulations??0,`${ei.cache_hits??0} cache reuse events`],
    ["Useful results",measuredUseful,completed?`${yieldRate}% of measured trials passed the stored gate`:"No measured trials yet"],
  ],[health,ei,f,measuredUseful,completed,yieldRate]);

  return <div className="overview-page route-workspace">
    <header className="overview-hero"><div><span className="eyebrow">RESEARCH CONTROL PLANE</span><h1>System Overview</h1><p>See what ACE knows, what evidence is still missing, and where to go next. Advanced autonomous controls stay in their own workspace.</p></div><div className="overview-status"><span className={`system-light ${online?"online":""}`}>{online?"ONLINE":"OFFLINE"}</span><button className="btn ghost sm" onClick={()=>load()}>Refresh</button></div></header>
    <nav className="overview-tabs"><button className={view==="overview"?"on":""} onClick={()=>setView("overview")}><b>Research overview</b><small>state · next evidence · navigation</small></button><button className={view==="controller"?"on":""} onClick={()=>setView("controller")}><b>Autonomous controller</b><small>budget · scope · frozen plans</small></button></nav>

    {view==="overview"?<div className="overview-stage">
      <section className="overview-kpis">{kpis.map(([a,b,c])=><article key={String(a)}><small>{a}</small><b>{String(b)}</b><span>{c}</span></article>)}</section>
      <section className="overview-flow"><div><span>01</span><b>Fields</b><strong>{f.fields??0}</strong></div><i>→</i><div><span>02</span><b>Hypotheses</b><strong>{f.hypotheses??0}</strong></div><i>→</i><div><span>03</span><b>Expressions</b><strong>{f.expressions??0}</strong></div><i>→</i><div><span>04</span><b>Measured trials</b><strong>{f.simulations??0}</strong></div><i>→</i><div><span>05</span><b>Useful</b><strong>{f.useful??0}</strong></div></section>
      <div className="overview-main-grid">
        <section className="overview-card next-evidence"><header><div><small>WHAT ACE NEEDS NEXT</small><h2>Recommended evidence checks</h2><p>These are missing measurements on candidates you already researched—not necessarily new alpha ideas.</p></div><button className="text-action" onClick={()=>nav("/results")}>Open Results</button></header><div className="evidence-list">{recommendations.map((a:Any,i:number)=>{const h=humanEvidence(a);return <article key={`${a.candidate_fingerprint||a.field||i}-${a.kind||a.action_type}`}><span className="evidence-index">{String(i+1).padStart(2,"0")}</span><div><b>{h.title}</b><p>{h.short}</p><small>{a.action_type==="hypothesis_research"?`${(a.fields||[a.field]).filter(Boolean).join(" × ")||"field"} · ${(a.datasets||[a.dataset]).filter(Boolean).join(" + ")||"dataset"}`:`Candidate ${String(a.candidate_fingerprint||"").slice(0,10)||"measured"} · fitness ${Number(a.fitness||0).toFixed(2)}`} · estimated fresh cost {a.cost??0}</small></div><span className={(a.cost||0)===0?"cost free":"cost"}>{(a.cost||0)===0?"NO NEW CALL":`${a.cost} CALL${a.cost===1?"":"S"}`}</span></article>})}{!recommendations.length?<div className="terminal-empty">No normalized evidence debt yet. Run a simulation or Evolution search to create measured candidates.</div>:null}</div><footer className="baseline-explainer"><b>What does “reference evidence” mean?</b><span>ACE calls this <em>baseline</em> internally: an existing completed trial is promoted to the comparison reference used by ablation, sensitivity and transfer checks. It does not mean a market benchmark and it costs no new BRAIN call.</span></footer></section>
        <aside className="overview-side">
          <section className="overview-card"><header><div><small>RESEARCH ATTENTION</small><h2>Measured evidence allocation</h2><p>Descriptive attention based on what is missing—not a performance recommendation.</p></div></header><div className="allocation-bars">{(intel.allocation||[]).map((x:Any)=><div key={x.stage}><span>{String(x.stage).replaceAll("_"," ")}</span><i><b style={{width:`${x.share}%`}}/></i><strong>{x.share}%</strong></div>)}</div></section>
          <section className="overview-card quick-paths"><header><div><small>CONTINUE RESEARCH</small><h2>Choose the next workspace</h2></div></header>{quickPaths.map(([a,b,p],i)=><button key={a} onClick={()=>nav(p)}><i>{String(i+1).padStart(2,"0")}</i><span><b>{a}</b><small>{b}</small></span><strong>→</strong></button>)}</section>
          <section className="overview-card account-metrics-card"><header><div><small>BRAIN ACCOUNT</small><h2>Account activity</h2><p>Account-wide activity belongs here; My Alphas stays focused on the alpha ledger.</p></div><button className="text-action" onClick={()=>nav("/my-alphas")}>My Alphas</button></header><div className="account-metric-grid"><div><span>Submitted alphas indexed</span><b>{accountMetrics.submitted_alphas_local??0}</b></div><div><span>Recent simulations</span><b>{activitySum(accountMetrics.simulations)??"—"}</b></div><div><span>Recent submissions</span><b>{activitySum(accountMetrics.submissions)??"—"}</b></div><div><span>Account alpha summary</span><b className="small-value">{alphaSummaryText}</b></div></div><small className="mut">{accountMetrics.available&&accountMetrics.updated_at?`Last activity sync ${new Date(accountMetrics.updated_at*1000).toLocaleString()}`:"Activity metrics synchronize after login when BRAIN exposes them."}</small></section>
          {(running.length||failed.length)?<section className="overview-card compact"><header><div><small>ACTIVITY</small><h2>Background work</h2></div></header>{running.map((j:Any)=><div className="activity-row" key={j.id}><span className="spin"/><b>{j.kind}</b><small>{j.message||"running"}</small></div>)}{failed.slice(0,3).map((j:Any)=><div className="activity-row bad" key={j.id}><b>{j.kind}</b><small>{j.error||j.message||"failed"}</small></div>)}</section>:null}
        </aside>
      </div>
    </div>:null}

    {view==="controller"?<div className="controller-stage">
      <section className="controller-config overview-card"><header><div><small>BOUNDED AUTONOMY</small><h2>Define the research envelope</h2><p>Preview freezes scope and order before ACE spends anything. Nothing here runs until you press Run frozen plan.</p></div></header><div className="controller-groups">
        <fieldset><legend>Budget & scope</legend><div className="settings-form-grid"><label className="fld"><span>Fresh-call budget</span><input type="number" min={0} max={500} value={budget} onChange={e=>setBudget(Math.max(0,Number(e.target.value)||0))}/></label><label className="fld"><span>Seed</span><input type="number" value={seed} onChange={e=>setSeed(Number(e.target.value)||17)}/></label><label className="fld"><span>Region</span><input value={region} onChange={e=>setRegion(e.target.value.toUpperCase())} placeholder="USA"/></label><label className="fld"><span>Delay</span><input type="number" min={0} max={1} value={delay} onChange={e=>setDelay(e.target.value)} placeholder="catalog chooses"/></label></div></fieldset>
        <fieldset><legend>Research breadth</legend><div className="settings-form-grid"><label className="fld"><span>Mode</span><select value={autonomyMode} onChange={e=>setAutonomyMode(e.target.value)}><option value="evidence_only">Evidence only</option><option value="closed_loop">Authorized closed loop</option></select></label><label className="fld"><span>Candidates / hypothesis</span><input type="number" min={1} max={12} value={candidatesPerHypothesis} onChange={e=>setCandidatesPerHypothesis(Math.max(1,Math.min(12,Number(e.target.value)||1)))}/></label><label className="fld"><span>Single-field hypotheses</span><input type="number" min={0} max={20} value={hypothesisLimit} onChange={e=>setHypothesisLimit(Math.max(0,Math.min(20,Number(e.target.value)||0)))}/></label><label className="fld"><span>Multi-field hypotheses</span><input type="number" min={0} max={20} value={multiFieldHypothesisLimit} onChange={e=>setMultiFieldHypothesisLimit(Math.max(0,Math.min(20,Number(e.target.value)||0)))}/></label><label className="fld"><span>Pair scope</span><select value={pairScope} onChange={e=>setPairScope(e.target.value)}><option value="off">Off</option><option value="cross_dataset">Cross-dataset only</option><option value="same_and_cross">Same + cross-dataset</option></select></label><label className="fld"><span>3+ field research</span><select value={higherOrderPolicy} onChange={e=>setHigherOrderPolicy(e.target.value)}><option value="off">Off</option><option value="evidence_gated">Evidence-gated</option></select></label><label className="fld"><span>3+ field hypotheses</span><input type="number" min={0} max={10} value={higherOrderHypothesisLimit} onChange={e=>setHigherOrderHypothesisLimit(Math.max(0,Math.min(10,Number(e.target.value)||0)))}/></label></div></fieldset>
        <fieldset><legend>Priority weights</legend><div className="priority-grid">{Object.entries(priorities).map(([k,v])=><label className="fld" key={k}><span>{k.replaceAll("_"," ")}</span><input type="number" min={0} max={2} step={.1} value={Number(v)} onChange={e=>setPriorities((p:Any)=>({...p,[k]:Math.max(0,Math.min(2,Number(e.target.value)||0))}))}/></label>)}</div></fieldset>
      </div><footer className="controller-actions"><button className="btn ghost" disabled={runningPlan} onClick={previewPlan}>Preview frozen plan</button><button className="btn" disabled={runningPlan} onClick={()=>executePlan()}>{runningPlan?<><span className="spin"/> {planStatus?.message||"Researching…"}</>:"Run frozen plan"}</button>{runningPlan?<button className="btn ghost" onClick={pausePlan}>Pause safely</button>:null}</footer></section>
      <aside className="controller-output">
        <section className="overview-card"><header><div><small>FROZEN PLAN</small><h2>{preview?`${(preview.actions||[]).length} planned action(s)`:"Preview before running"}</h2><p>{preview?`Snapshot ${String(preview.snapshot_fingerprint||"").slice(0,16)}… · ${preview.autonomy_mode||"evidence_only"}`:"ACE will show the exact evidence scope, allocation and action order here without spending BRAIN calls."}</p></div></header>{preview?<div className="plan-list">{(preview.actions||[]).slice(0,12).map((a:Any,i:number)=>{const h=humanEvidence(a);return <div key={i}><span>{String(i+1).padStart(2,"0")}</span><p><b>{h.title}</b><small>{a.reason||h.short}</small></p><strong>{a.cost??0}</strong></div>})}<div className="plan-summary">Coverage debt {preview.coverage_debt==null?"—":Number(preview.coverage_debt).toFixed(3)} · family concentration {Number(preview.family_concentration||0).toFixed(3)} · allocation {Object.entries(allocation).map(([k,v])=>`${k} ${v}`).join(" · ")||"—"}</div></div>:<div className="controller-empty">Preview creates a deterministic plan. It is safe to inspect and discard.</div>}</section>
        <section className="overview-card runs-card"><header><div><small>CONTROLLER HISTORY</small><h2>Recent runs</h2></div></header><div className="run-list">{autoRuns.slice(0,6).map((r:Any)=><div key={r.run_id}><span><b>{r.run_id}</b><small>{r.status} · {r.spent}/{r.budget} fresh · {r.next_index}/{r.actions}</small></span><div>{["paused","budget_exhausted","interrupted"].includes(r.status)?<button className="text-action" disabled={runningPlan} onClick={()=>executePlan(r.run_id)}>Resume</button>:null}<button className="text-action" disabled={runningPlan} onClick={()=>branchRun(r.run_id,Number(r.next_index||0))}>Branch</button><button className="text-action" disabled={auditBusy===r.run_id} onClick={()=>openAudit(r.run_id)}>{auditBusy===r.run_id?"Loading…":"Audit"}</button>{!["done","terminated"].includes(r.status)?<button className="text-action danger" disabled={runningPlan} onClick={()=>terminateRun(r.run_id)}>Terminate</button>:null}</div></div>)}{!autoRuns.length?<div className="controller-empty">No autonomous controller runs yet.</div>:null}</div></section>
        {auditView?<section className="overview-card audit-card"><header><div><small>AUDIT TRACE</small><h2>{auditView.run_id}</h2></div><button className="text-action" onClick={()=>setAuditView(null)}>Close</button></header><div className="audit-list">{(auditView.actions||[]).map((a:Any)=><div key={a.index}><b>{a.index+1}. {humanEvidence(a).title}</b><span>{a.status} · score {a.score==null?"—":Number(a.score).toFixed(2)} · fresh {a.fresh_spent||0}</span><small>{a.reason||""}</small></div>)}</div></section>:null}
      </aside>
    </div>:null}
  </div>;
}
