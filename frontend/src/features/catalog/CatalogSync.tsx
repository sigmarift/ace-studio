import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { NumberInput } from "../../lib/NumberInput";
import { usePersistentState } from "../../lib/persist";
import { useResearch } from "../../lib/store";
import { useToast } from "../../lib/toast";

const toggle = (xs: string[], x: string) => xs.includes(x) ? xs.filter((v) => v !== x) : [...xs, x];

export function CatalogSync() {
  const R=useResearch(); const {toast,toastErr}=useToast();
  const allRegions=useMemo(()=>[...new Set(R.options.map((x)=>x.region))],[R.options]);
  const allInst=useMemo(()=>[...new Set(R.options.map((x)=>x.instrument))],[R.options]);
  const allUnis=useMemo(()=>[...new Set(R.options.flatMap((x)=>x.universes))],[R.options]);
  const [regions,setRegions]=usePersistentState<string[]>("catalog:regions",[]);
  const [inst,setInst]=usePersistentState<string[]>("catalog:inst",[]);
  const [delays,setDelays]=usePersistentState<number[]>("catalog:delays",[]);
  const [unis,setUnis]=usePersistentState<string[]>("catalog:unis",[]);
  const [categories,setCategories]=usePersistentState("catalog:categories","");
  const [fields,setFields]=usePersistentState("catalog:fields",true);
  const [mode,setMode]=usePersistentState("catalog:mode","missing");
  const [stale,setStale]=usePersistentState("catalog:stale",30);
  const [budget,setBudget]=usePersistentState("catalog:budget",100);
  const [coverage,setCoverage]=usePersistentState("catalog:coverage",0);
  const [valueScore,setValueScore]=usePersistentState("catalog:value-score",0);
  const [runs,setRuns]=useState<any[]>([]); const [health,setHealth]=useState<any>({});
  const [plan,setPlan]=useState<any>(null); const [job,setJob]=usePersistentState("catalog:job","");
  const [busy,setBusy]=useState(false); const [progress,setProgress]=useState<any>(null);
  const contexts=R.options.filter((x)=>(!inst.length||inst.includes(x.instrument))&&(!regions.length||regions.includes(x.region))&&(!delays.length||delays.includes(x.delay)))
    .reduce((n,x)=>n+x.universes.filter((u)=>!unis.length||unis.includes(u)).length,0);
  async function load(){const [h,r]=await Promise.all([api.get<any>("/catalog/health"),api.get<any>("/catalog/runs")]);if(!h.error)setHealth(h);if(!r.error)setRuns(r.runs||[])}
  useEffect(()=>{load();if(job){setBusy(true);poll(job)}},[]);
  async function poll(id:string){let s:any={};for(;;){s=await api.get(`/catalog/jobs/${id}`);setProgress(s);if(s.status!=="running")break;await new Promise((r)=>setTimeout(r,1200))}setBusy(false);setJob("");await load();if(s.status==="done")toast(`Catalog sync ${s.result?.status||"finished"}: ${s.result?.requests_used||0}/${s.result?.budget||0} requests used.`,"ok");else toastErr(s.error||s.status)}
  async function create(){const d=await api.post<any>("/catalog/plan",{instruments:inst,regions,delays,universes:unis,categories:categories.split(/[,\n]+/).map(x=>x.trim()).filter(Boolean),include_fields:fields,coverage_min:coverage,value_min:valueScore,request_budget:budget,refresh_mode:mode,stale_days:stale});if(d.error)return toastErr(d.error);setPlan(d);toast(`Plan #${d.run_id}: ${d.contexts} valid contexts, ${d.initial_requests} initial requests.`,"ok")}
  async function start(id=plan?.run_id,resume=false){if(!id)return;setBusy(true);const d=await api.post<any>(resume?`/catalog/runs/${id}/resume?additional_requests=${budget}`:`/catalog/runs/${id}/start`);if(d.error){setBusy(false);return toastErr(d.error)}setJob(d.job_id);poll(d.job_id)}
  async function restore(file?:File){if(!file)return;try{const payload=JSON.parse(await file.text());const d=await api.post<any>("/catalog/import",{payload});if(d.error)return toastErr(d.error);await load();toast(`Catalog backup merged: ${Object.values(d.merged||{}).reduce((a:any,b:any)=>+a + +b,0)} records.`,"ok")}catch(e:any){toastErr(e?.message||"Invalid catalog backup.")}}
  async function reset(){if(!confirm("Reset the local data catalog and sync history to zero? Research projects, templates and simulation results will remain."))return;const d=await api.del<any>("/catalog/reset");if(d.error)return toastErr(d.error);setPlan(null);await load();toast(`Catalog reset: ${d.deleted?.datasets||0} datasets and ${d.deleted?.fields||0} fields removed.`,"ok")}
  function chooseAll(kind:string){if(kind==="regions")setRegions(allRegions);if(kind==="inst")setInst(allInst);if(kind==="unis")setUnis(allUnis)}
  function recommended(scope:"current"|"all"){
    setMode("missing");setFields(true);setCoverage(0);setValueScore(0);setCategories("");
    if(scope==="current"){setInst([R.ctx.instrument]);setRegions([R.ctx.region]);setDelays([R.ctx.delay]);setUnis([R.ctx.universe]);setBudget(100)}
    else{setInst([]);setRegions([]);setDelays([]);setUnis([]);setBudget(300)}
    setPlan(null);toast(scope==="current"?"Recommended region-first scope applied. Review the plan before syncing.":"All-account missing-only scope applied. A request ceiling keeps the run bounded.","ok")
  }
  return <div className="dx-split" style={{flex:1,minHeight:0}}>
    <div className="panel" style={{padding:14}}><div className="dx-head"><div><b>Build the local research catalog</b><div className="mut" style={{fontSize:11}}>Choose scope → review cost → run or resume</div></div><span className="badge ok" style={{marginLeft:"auto"}}>SQLite · private to this device</span></div><div className="panel-scroll">
      <div style={{padding:10,border:"1px solid var(--acc)",borderRadius:8,background:"var(--acc-weak)",marginBottom:9}}><b>Suggested starting point</b><div className="mut" style={{fontSize:12}}>Sync one working region with “missing only”, explore it in Data Explorer, then widen the catalog when you need cross-region transfer. Existing records are reused.</div><div className="dx-filters"><button className="btn sm" onClick={()=>recommended("current")}>Use {R.ctx.region} · D{R.ctx.delay}</button><button className="btn ghost sm" onClick={()=>recommended("all")}>Prepare all available contexts</button></div></div>
      <div className="panel" style={{padding:11,background:"var(--surface-2)"}}><b>1 · Coverage scope</b><div className="mut" style={{fontSize:12,lineHeight:1.5}}>Blank selections mean every option available to this BRAIN account. Metadata is cached; market observations are never copied.</div>
      <Facet title="Instruments" values={allInst} selected={inst} set={setInst} all={()=>chooseAll("inst")}/><Facet title="Regions" values={allRegions} selected={regions} set={setRegions} all={()=>chooseAll("regions")}/>
      <Facet title="Delays" values={["0","1"]} selected={delays.map(String)} set={(x)=>setDelays(x.map(Number))}/><Facet title="Universes" values={allUnis} selected={unis} set={setUnis} all={()=>chooseAll("unis")}/>
      <label className="fld" style={{marginTop:8}}><span>Categories · blank means all</span><input value={categories} onChange={(e)=>setCategories(e.target.value)} placeholder="analyst, news, fundamentals"/></label></div>
      <div className="panel" style={{padding:11,marginTop:9,background:"var(--surface-2)"}}><b>2 · Refresh and request guard</b>
      <div className="form-grid cols-3" style={{marginTop:8}}><label className="fld"><span>Refresh policy</span><select value={mode} onChange={(e)=>setMode(e.target.value)}><option value="missing">Missing only</option><option value="stale">Stale only</option><option value="all">Refresh all</option></select></label>
        <label className="fld"><span>Stale after days</span><NumberInput min={0} fallback={30} value={stale} onChange={setStale}/></label><label className="fld"><span>Request ceiling</span><NumberInput min={1} max={10000} fallback={100} value={budget} onChange={setBudget}/></label></div>
      <div className="form-grid cols-2"><label className="fld"><span>Minimum coverage</span><input type="number" min="0" max="1" step="0.01" value={coverage} onChange={(e)=>setCoverage(+e.target.value)}/></label><label className="fld"><span>Minimum value score</span><NumberInput min={0} fallback={0} value={valueScore} onChange={setValueScore}/></label></div>
      <div className="dx-filters" style={{marginTop:8}}><span className={"pill"+(fields?" on":"")} onClick={()=>setFields(v=>!v)}>Include datafields{fields?" ✓":""}</span><span className="badge">{contexts} valid contexts</span></div></div>
      <div style={{display:"flex",gap:8,marginTop:10}}><button className="btn ghost" onClick={create} disabled={busy}>Review plan</button><button className="btn" onClick={()=>start()} disabled={busy||!plan}>{busy?<><span className="spin"/> {progress?.message||"Syncing…"}</>:"Start approved plan"}</button>{busy?<button className="btn ghost" onClick={()=>api.post(`/catalog/jobs/${job}/cancel`)}>Pause</button>:null}</div>
      {plan?<div className="panel" style={{padding:10,marginTop:8}}><b>Plan #{plan.run_id}</b><div className="mut">{plan.contexts} contexts · {plan.initial_requests} dataset requests · field requests are added as datasets are discovered · ceiling {plan.budget}</div></div>:null}
    </div></div>
    <div className="panel" style={{padding:14}}><div className="dx-head"><div><b>Catalog health and history</b><div className="mut" style={{fontSize:11}}>What is reusable locally right now</div></div><label className="btn ghost sm" style={{marginLeft:"auto"}}>Restore<input type="file" accept="application/json,.json" hidden onChange={(e)=>restore(e.target.files?.[0])}/></label><button className="btn ghost sm" onClick={()=>window.open("/api/catalog/export","_blank")}>Export</button><button className="btn ghost sm" style={{color:"var(--bad)"}} onClick={reset} disabled={busy}>Reset catalog</button></div><div className="panel-scroll">
      <div className="kpi-grid"><K label="Datasets" v={health.dataset_concepts}/><K label="Fields" v={health.field_concepts}/><K label="Contexts" v={health.contexts}/><K label="D0/D1 fields" v={health.d0_d1_fields}/><K label="Stale datasets" v={health.stale_datasets_30d}/><K label="Stale fields" v={health.stale_fields_30d}/></div>
      <div className="dx-head" style={{marginTop:12}}><b>Persistent runs</b></div>{runs.map((x)=><div className="panel" key={x.id} style={{padding:10,marginBottom:7}}><div style={{display:"flex",gap:8}}><b>#{x.id} · {x.status}</b><span className="mut">{x.requests_used}/{x.budget} requests</span>{["paused","error","planned"].includes(x.status)?<button className="btn sm" style={{marginLeft:"auto"}} onClick={()=>start(x.id,true)}>Resume +{budget}</button>:null}</div><div className="dx-filters wrap" style={{marginTop:5}}>{Object.entries(x.tasks||{}).map(([k,v])=><span className="badge" key={k}>{k} {String(v)}</span>)}</div>{x.errors?.map((e:any,i:number)=><div className="mut" key={i} style={{fontSize:11,color:"var(--bad)"}}>{e.context} {e.target}: {e.error}</div>)}</div>)}
      <div className="dx-head"><b>Categories</b></div><div className="dx-filters wrap">{(health.categories||[]).map((x:any)=><span className="chip" key={x.category}>{x.category} · {x.datasets}</span>)}</div>
    </div></div>
  </div>
}
function Facet({title,values,selected,set,all}:{title:string;values:string[];selected:string[];set:(x:string[])=>void;all?:()=>void}){return <div style={{marginTop:9}}><div className="mut" style={{fontSize:11}}>{title} · empty means all {all?<button className="btn ghost sm" onClick={all}>all</button>:null}</div><div className="dx-filters wrap">{values.map(x=><span key={x} className={"pill"+(selected.includes(x)?" on":"")} onClick={()=>set(toggle(selected,x))}>{x}</span>)}</div></div>}
function K({label,v}:{label:string;v:any}){return <div className="panel" style={{padding:10}}><div className="mut">{label}</div><b style={{fontSize:20}}>{v||0}</b></div>}
