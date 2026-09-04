import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { NumberInput } from "../../lib/NumberInput";
import { useResearch } from "../../lib/store";
import { useToast } from "../../lib/toast";

const metric=(x:any)=>x==null?"—":Number(x).toFixed(3);
const METHODS=[
 ["horizon","Horizons","Change lookback windows"], ["field","Field substitution","Use fields allowed by scope"],
 ["operator","Operator family","Swap compatible operators"], ["normalize","Normalization","Rank, z-score, or scale"],
 ["smooth","Smoothing","Mean or median horizons"], ["difference","Change signals","Delta or average difference"],
 ["sign","Direction","Test the opposite sign"], ["group","Group level","Industry, sector, or market"],
 ["simplify","Simplification","Remove an outer transform"], ["crossover","Crossover","Combine two valid parents"],
];
const SCOPES=[
 ["preserve","Preserve seed fields","Best for testing structure without changing the economic inputs."],
 ["selected","Selected pool","Use exactly the fields selected in Data Explorer, including controlled cross-category pairs."],
 ["same_dataset","Same datasets","Expand to compatible fields stored locally in each seed field's dataset."],
 ["same_category","Same categories","Expand across locally stored datasets while retaining the selected categories."],
];
export function EvolutionLab(){
 const R=useResearch(), nav=useNavigate(), {toast,toastErr}=useToast();
 const [seeds,setSeeds]=useState(""); const [scope,setScope]=useState("selected"); const [preset,setPreset]=useState("balanced");
 const [methods,setMethods]=useState<string[]>(METHODS.map(x=>x[0])); const [count,setCount]=useState(30);
 const [hypothesis,setHypothesis]=useState(""); const [advanced,setAdvanced]=useState(false);
 const [unis,setUnis]=useState<string[]>([R.ctx.universe]); const [neuts,setNeuts]=useState<string[]>(["INDUSTRY"]);
 const [decay,setDecay]=useState(4); const [trunc,setTrunc]=useState(.08); const [corr,setCorr]=useState(false); const [walk,setWalk]=useState(false);
 const [randomSeed,setRandomSeed]=useState(()=>Math.floor(Math.random()*2147483647)); const [preview,setPreview]=useState<any>(null);
 const [job,setJob]=useState(""); const [runId,setRunId]=useState(0); const [status,setStatus]=useState<any>(null);
 const [result,setResult]=useState<any>(null); const [history,setHistory]=useState<any[]>([]); const [busy,setBusy]=useState(false);
 const [filter,setFilter]=useState(""); const [stage,setStage]=useState("all"); const [chosen,setChosen]=useState<string[]>([]);
 const fields=useMemo(()=>R.fields.filter(f=>R.selFields.includes(f.id)),[R.fields,R.selFields]);
 const neutralizations=useMemo(()=>[...new Set(R.options.filter(x=>x.instrument===R.ctx.instrument&&x.region===R.ctx.region).flatMap(x=>x.neutralizations))],[R.options,R.ctx]);
 useEffect(()=>{if(R.evolutionPending.length){setSeeds(R.evolutionPending.join("\n"));R.setEvolutionPending([])}loadHistory()},[]);
 const payload=()=>({expressions:seeds.split("\n").map(x=>x.trim()).filter(Boolean),fields,categories:Object.fromEntries(fields.map((f:any)=>[f.id,f.category||""])),scope,mutation_methods:methods,preset,candidate_count:count,hypothesis,instrument:R.ctx.instrument,region:R.ctx.region,delay:R.ctx.delay,universe:R.ctx.universe,universes:unis,neutralizations:neuts,decay,truncation:trunc,correlation_checks:corr,final_walk_forward:walk,random_seed:randomSeed});
 async function loadHistory(){const d=await api.get<any>("/evolution/runs?limit=12");if(!d.error)setHistory(d.runs||[])}
 async function doPreview(){if(!seeds.trim())return toast("Add at least one seed expression.","warn");if(!fields.length)return toast("Select fields in Data Explorer first.","warn");if(!methods.length)return toast("Choose at least one evolution method.","warn");const d=await api.post<any>("/evolution/preview",payload());if(d.error)return toastErr(d.error);setPreview(d);return d}
 async function poll(id:string){for(;;){const d=await api.get<any>(`/evolution/jobs/${id}`);setStatus(d);if(d.status!=="running"){setBusy(false);setJob("");if(d.status==="done"){setResult(d.result);setChosen((d.result.pareto_survivors||[]).map((x:any)=>x.expression));const short=d.result.evaluated_expressions<d.result.target_expressions;toast(short?`${d.result.evaluated_expressions} candidates tested; the valid search space ended before ${d.result.target_expressions}.`:`${d.result.evaluated_expressions} unique candidates evaluated.`,short?"warn":"ok");loadHistory()}else toastErr(d.error||d.status);break}await new Promise(r=>setTimeout(r,1200))}}
 async function run(){const p=await doPreview();if(!p?.valid_seeds?.length)return;setBusy(true);setResult(null);const d=await api.post<any>("/evolution/runs",payload());if(d.error){setBusy(false);return toastErr(d.error)}setJob(d.job_id);setRunId(d.run_id);poll(d.job_id)}
 function toggle(xs:string[],x:string,set:(v:string[])=>void){set(xs.includes(x)?xs.filter(v=>v!==x):[...xs,x])}
 function toggleMethod(x:string){setMethods(v=>v.includes(x)?v.filter(y=>y!==x):[...v,x]);setPreview(null)}
 const all=result?.evolved_expressions||[], survivors=result?.pareto_survivors||[];
 const shown=all.filter((x:any)=>(stage==="all"||x.stage===stage||x.status===stage)&&`${x.expression} ${x.mutation} ${x.parent}`.toLowerCase().includes(filter.toLowerCase()));
 return <main className="evolution-workspace">
  <header className="evolution-title"><div><span className="eyebrow">DETERMINISTIC RESEARCH SEARCH</span><h1>Evolution Lab</h1><p>Start with defensible expressions, define what may change, then test a reproducible family.</p></div><div className="evolution-context"><b>{R.ctx.region} · {R.ctx.universe} · D{R.ctx.delay}</b><span>{fields.length} selected fields</span><span className="badge ok">LLM independent</span></div></header>
  <div className="evolution-grid">
   <aside className="evolution-controls">
    <section><div className="section-title"><b>1 · Starting expressions</b><span>{seeds.split("\n").filter(x=>x.trim()).length} seeds</span></div><textarea value={seeds} onChange={e=>{setSeeds(e.target.value);setPreview(null)}} placeholder="One FastExpr expression per line"/><div className="source-links"><button className="text-action" onClick={()=>nav("/generate")}>← Alpha Lab</button><button className="text-action" onClick={()=>nav("/templates")}>← Template Studio</button><button className="text-action" onClick={()=>nav("/data")}>Edit field pool →</button></div></section>
    <section><div className="section-title"><b>2 · Field relationship</b><span>maximum two categories</span></div><div className="scope-list">{SCOPES.map(([v,l,d])=><button key={v} className={scope===v?"active":""} onClick={()=>{setScope(v);setPreview(null)}}><i/ ><span><b>{l}</b><small>{d}</small></span></button>)}</div></section>
    <section><div className="section-title"><b>3 · Evolution methods</b><button className="text-action" onClick={()=>setMethods(methods.length===METHODS.length?[]:METHODS.map(x=>x[0]))}>{methods.length===METHODS.length?"Clear all":"Select all"}</button></div><div className="method-grid">{METHODS.map(([v,l,d])=><button title={d} key={v} className={methods.includes(v)?"active":""} onClick={()=>toggleMethod(v)}><span>{methods.includes(v)?"✓":"+"}</span><b>{l}</b></button>)}</div></section>
    <section className="run-design"><div><label>Search depth<select value={preset} onChange={e=>{setPreset(e.target.value);setPreview(null)}}><option value="quick">Quick pilot</option><option value="balanced">Balanced promotion</option><option value="robust">Robust promotion</option></select></label><label>Unique candidates<NumberInput min={4} max={400} fallback={30} value={count} onChange={v=>{setCount(v);setPreview(null)}}/></label></div><button className="text-action" onClick={()=>setAdvanced(v=>!v)}>{advanced?"Hide":"Show"} research settings</button>
     {advanced?<div className="advanced-flat"><label>Research note<textarea value={hypothesis} onChange={e=>setHypothesis(e.target.value)} placeholder="Mechanism or falsification rule"/></label><div><label>Decay<NumberInput min={0} max={100} fallback={4} value={decay} onChange={setDecay}/></label><label>Truncation<input type="number" min="0" max="1" step=".01" value={trunc} onChange={e=>setTrunc(+e.target.value)}/></label><label>Random seed<NumberInput min={0} fallback={1} value={randomSeed} onChange={setRandomSeed}/></label></div><div className="choice-line"><b>Universes</b>{R.universes(R.ctx.instrument,R.ctx.region,R.ctx.delay).map(x=><button key={x} className={unis.includes(x)?"on":""} onClick={()=>toggle(unis,x,setUnis)}>{x}</button>)}</div><div className="choice-line"><b>Neutralization</b>{neutralizations.map(x=><button key={x} className={neuts.includes(x)?"on":""} onClick={()=>toggle(neuts,x,setNeuts)}>{x}</button>)}</div><div className="choice-line"><button className={corr?"on":""} onClick={()=>setCorr(v=>!v)}>Final correlation</button><button className={walk?"on":""} onClick={()=>setWalk(v=>!v)}>Eligible D0/D1</button></div></div>:null}
    </section>
    {preview?<section className="cost-readout"><b>{preview.valid_seeds.length} valid seeds · {preview.field_count} eligible fields</b>{preview.seed_profiles?.map((x:any)=><span key={x.expression}>{x.fields.join(" + ")} · {x.relationship}</span>)}<strong>{preview.candidate_count} pilot + {preview.promoted_candidates} promoted = ≤ {preview.max_configurations} configurations</strong>{preview.invalid_seeds?.map((x:any,i:number)=><em key={i}>{x.expression}: {(x.issues||[]).join(", ")}</em>)}</section>:null}
    <footer className="evolution-run"><button className="btn ghost" disabled={busy} onClick={doPreview}>Validate & price</button><button className="btn" disabled={busy} onClick={run}>{busy?<><span className="spin"/> {status?.message||"Running"}</>:`Run ${count} candidates`}</button>{busy?<button className="btn ghost" onClick={()=>api.post(`/evolution/runs/${runId}/cancel?job_id=${job}`)}>Stop</button>:null}</footer>
   </aside>
   <section className="evolution-output">
    <div className="output-toolbar"><div><b>Expression ledger</b><span>{all.length?`${all.length} generated and evaluated`:"Every generated expression will appear here"}</span></div>{busy?<div className="run-progress"><span style={{width:`${Math.min(100,100*(status?.done||0)/Math.max(1,status?.total||1))}%`}}/></div>:null}{chosen.length?<button className="btn sm" onClick={()=>{R.setPending(chosen);nav("/simulate")}}>Send {chosen.length} to Simulation</button>:null}</div>
    {survivors.length?<div className="survivor-strip"><b>{survivors.length} Pareto survivors</b>{survivors.map((x:any,i:number)=><button key={x.expression} className={chosen.includes(x.expression)?"on":""} onClick={()=>toggle(chosen,x.expression,setChosen)}>#{i+1} · S {metric(x.sharpe)} · F {metric(x.fitness)}</button>)}</div>:null}
    <div className="ledger-tools"><input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Search expression, parent, or mutation"/><div>{[["all","All"],["survivor","Survivors"],["pilot","Pilot only"],["robustness","Promoted"]].map(([v,l])=><button key={v} className={stage===v?"on":""} onClick={()=>setStage(v)}>{l}</button>)}</div></div>
    <div className="expression-ledger"><div className="ledger-head"><span>#</span><span>Expression and lineage</span><span>Stage</span><span>Sharpe</span><span>Fitness</span><span>Turnover</span><span>Score</span></div>{!shown.length?<div className="ledger-empty">{busy?status?.message||"Generating the first population…":"Validate the seeds to inspect their field relationship, then run the study."}</div>:shown.map((x:any,i:number)=><article key={x.expression} className={x.status==="survivor"?"survived":""}><span>{i+1}</span><div><code>{x.expression}</code><small>{x.mutation}{x.parent?` · from ${x.parent}`:" · original seed"}</small><small className="hash">{x.expression_hash?.slice(0,12)} · complexity {x.complexity} · {x.configs} configuration(s)</small></div><span className="stage-mark">{x.status==="survivor"?"survivor":x.stage}</span><span>{metric(x.sharpe)}</span><span>{metric(x.fitness)}</span><span>{metric(x.turnover)}</span><span>{metric(x.selection_score)}</span></article>)}</div>
    <div className="run-history"><b>Run history</b>{history.slice(0,6).map(x=><div key={x.id}><span>#{x.id} · {x.status} · seed {x.protocol?.random_seed??"—"}</span><button className="text-action" onClick={async()=>{const d=await api.get<any>(`/evolution/runs/${x.id}`);if(!d.error){setResult(d.result);setChosen((d.result?.pareto_survivors||[]).map((v:any)=>v.expression))}}}>Open</button>{x.status!=="done"?<button className="text-action" onClick={async()=>{const d=await api.post<any>(`/evolution/runs/${x.id}/resume`);if(d.job_id){setBusy(true);setRunId(x.id);setJob(d.job_id);poll(d.job_id)}}}>Resume</button>:null}<button className="text-action" onClick={async()=>{const d=await api.post<any>(`/evolution/runs/${x.id}/reproduce`);if(d.job_id){setBusy(true);setRunId(d.run_id);setJob(d.job_id);poll(d.job_id)}}}>Reproduce</button></div>)}</div>
   </section>
  </div>
 </main>
}
