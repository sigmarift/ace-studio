import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { useToast } from "../../lib/toast";

type Any = Record<string, any>;

type RerunMode = "same" | "original";

export function MyAlphas(){
  const nav=useNavigate(),R=useResearch(),{toast,toastErr}=useToast();
  const [data,setData]=useState<Any>({alphas:[],regions:[]}),[busy,setBusy]=useState(false);
  const [query,setQuery]=useState(""),[alphaType,setAlphaType]=useState("all"),[region,setRegion]=useState("all"),[delay,setDelay]=useState("all"),[universe,setUniverse]=useState("all"),[status,setStatus]=useState("all");
  const [selected,setSelected]=useState<string[]>([]),[rerunMode,setRerunMode]=useState<RerunMode>("same");

  const load=async()=>{const d=await api.get<Any>("/my-alphas");if(d.error)return toastErr(d.error);setData(d)};
  useEffect(()=>{load()},[]);
  async function syncAll(){setBusy(true);const d=await api.post<Any>("/my-alphas/sync",{mode:"all"});if(d.error){setBusy(false);return toastErr(d.error)};for(;;){const j=(await api.get<Any>("/meta/jobs")).jobs?.find((x:Any)=>x.id===d.job_id);if(j&&j.status!=="running"){setBusy(false);if(j.status==="done"){await load();toast(`My Alphas updated · ${j.result?.fetched||0} submitted alpha(s) in the local ledger.`,"ok")}else toastErr(j.error||j.status);break}await new Promise(r=>setTimeout(r,1200))}}

  const alphas=(data.alphas||[]) as Any[];
  const regions=useMemo(()=>[...new Set(alphas.map(x=>x.region).filter(Boolean))].sort(),[alphas]);
  const delays=useMemo(()=>[...new Set(alphas.filter(x=>region==="all"||x.region===region).map(x=>Number(x.delay)))].sort(),[alphas,region]);
  const universes=useMemo(()=>[...new Set(alphas.filter(x=>(region==="all"||x.region===region)&&(delay==="all"||Number(x.delay)===Number(delay))).map(x=>x.universe).filter(Boolean))].sort(),[alphas,region,delay]);
  const statuses=useMemo(()=>[...new Set(alphas.map(x=>x.status).filter(Boolean))].sort(),[alphas]);
  const rows=useMemo(()=>alphas.filter(x=>(alphaType==="all"||String(x.type||"").toUpperCase()===alphaType)&&(region==="all"||x.region===region)&&(delay==="all"||Number(x.delay)===Number(delay))&&(universe==="all"||x.universe===universe)&&(status==="all"||x.status===status)&&`${x.id} ${x.type||""} ${x.expression} ${x.region} ${x.universe} ${x.status} ${(x.fields||[]).join(" ")}`.toLowerCase().includes(query.toLowerCase())),[alphas,alphaType,region,delay,universe,status,query]);
  const chosen=alphas.filter(x=>selected.includes(x.id));
  const rerunnable=chosen.filter(x=>x.expression);
  const toggle=(id:string)=>setSelected(s=>s.includes(id)?s.filter(x=>x!==id):[...s,id]);
  const selectVisible=()=>setSelected([...new Set([...selected,...rows.map(x=>x.id)])]);
  const availableUniverses=(instrument:string,reg:string,d:number)=>R.universes(String(instrument||"EQUITY").toUpperCase(),String(reg||"").toUpperCase(),Number(d));
  const resolveUniverse=(requested:string,instrument:string,reg:string,d:number)=>{const available=availableUniverses(instrument,reg,d);return available.includes(requested)?requested:(available[0]||requested)};
  const resolveNeutralization=(requested:string,instrument:string,reg:string,d:number)=>{const recs=(R.options||[]).filter(o=>o.instrument===String(instrument||"EQUITY").toUpperCase()&&o.region===String(reg||"").toUpperCase()&&Number(o.delay)===Number(d));const available=[...new Set(recs.flatMap(o=>(o.neutralizations||[]).map(String)))];return available.includes(requested)?requested:(available.includes("INDUSTRY")?"INDUSTRY":available[0]||requested)};

  function toSimulation(){
    if(!rerunnable.length)return toast("Select at least one alpha with a rerunnable expression.","warn");
    const first=rerunnable[0];
    if(rerunMode==="same"){
      const onlyRegions=[...new Set(rerunnable.map(x=>x.region).filter(Boolean))];
      if(onlyRegions.length===1){const inst=first.settings?.instrument||"EQUITY",d=Number(first.delay??R.ctx.delay),u=resolveUniverse(first.universe||R.ctx.universe,inst,first.region,d);R.setCtx({instrument:inst,region:first.region,delay:d,universe:u})}
      sessionStorage.setItem("ace2:my-alphas-sim-handoff",JSON.stringify({mode:"same",test_period:"P2Y0M0D",alpha_ids:rerunnable.map(x=>x.id)}));
      R.setPending(rerunnable.map(x=>x.expression));
    }else{
      const groups=new Map<string,Any>();
      for(const alpha of rerunnable){const s=alpha.settings||{},instrument=s.instrument||"EQUITY",reg=s.region||alpha.region,d=Number(s.delay??alpha.delay??1),requestedUniverse=s.universe||alpha.universe||"",resolvedUniverse=resolveUniverse(requestedUniverse,instrument,reg,d),requestedNeut=s.neutralization||"INDUSTRY",resolvedNeut=resolveNeutralization(requestedNeut,instrument,reg,d);const settings={instrument,region:reg,delay:d,universes:[resolvedUniverse].filter(Boolean),neutralizations:[resolvedNeut].filter(Boolean),decay:Number(s.decay??4),truncation:Number(s.truncation??.08),pasteurization:s.pasteurization||"ON",nan_handling:s.nan_handling||"OFF",unit_handling:s.unit_handling||"VERIFY",max_trade:s.max_trade||"OFF",test_period:"P2Y0M0D"};const key=JSON.stringify(settings);const changed=requestedUniverse&&resolvedUniverse&&requestedUniverse!==resolvedUniverse;const g=groups.get(key)||{label:`${settings.region} D${settings.delay} · ${changed?`${requestedUniverse} → ${resolvedUniverse}`:(settings.universes[0]||"available universe")}`,expressions:[],alpha_ids:[],settings};g.expressions.push(alpha.expression);g.alpha_ids.push(alpha.id);groups.set(key,g)}
      sessionStorage.setItem("ace2:my-alphas-sim-handoff",JSON.stringify({mode:"original",test_period:"P2Y0M0D",queue:[...groups.values()]}));
      R.setPending(rerunnable.map(x=>x.expression));
    }
    nav("/simulate");
  }
  function toEvolution(){if(!rerunnable.length)return toast("Select rerunnable alphas first.","warn");R.setEvolutionPending(rerunnable.map(x=>x.expression));nav("/evolution")}
  function toPortfolio(){if(!chosen.length)return toast("Select alphas first.","warn");sessionStorage.setItem("ace2:portfolio-import",JSON.stringify(chosen.map(x=>x.id)));nav("/portfolio")}
  async function copyIds(){if(!chosen.length)return toast("Select alphas first.","warn");await navigator.clipboard.writeText(chosen.map(x=>x.id).join("\n"));toast(`Copied ${chosen.length} alpha id(s).`,"ok")}

  return <div className="my-alphas-page route-workspace">
    <header className="my-alphas-hero"><div><span className="eyebrow">YOUR SUBMITTED BRAIN RESEARCH</span><h1>My Alphas</h1><p>One local ledger for your submitted alphas across the full available history. Filter by market, select a research family, then rerun, evolve, or send it to Portfolio Lab.</p></div><div className="my-alphas-sync"><span><b>{data.count||0}</b> locally indexed</span><small>{data.last_sync?.updated_at?`Last full fetch ${new Date(data.last_sync.updated_at*1000).toLocaleString()}`:"Full history not fetched yet"}</small><button className="btn" disabled={busy} onClick={syncAll}>{busy?<><span className="spin"/> Fetching all…</>:"Fetch / refresh all submitted alphas"}</button></div></header>

    <section className="my-alphas-toolbar">
      <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search alpha id, expression, field…"/>
      <select value={alphaType} onChange={e=>setAlphaType(e.target.value)}><option value="all">Regular + Super</option><option value="REGULAR">Regular alphas</option><option value="SUPER">Super alphas</option></select>
      <select value={region} onChange={e=>{setRegion(e.target.value);setDelay("all");setUniverse("all")}}><option value="all">All regions</option>{regions.map(x=><option key={x}>{x}</option>)}</select>
      <select value={delay} onChange={e=>{setDelay(e.target.value);setUniverse("all")}}><option value="all">All delays</option>{delays.map(x=><option key={x} value={String(x)}>D{x}</option>)}</select>
      <select value={universe} onChange={e=>setUniverse(e.target.value)}><option value="all">All universes</option>{universes.map(x=><option key={x}>{x}</option>)}</select>
      <select value={status} onChange={e=>setStatus(e.target.value)}><option value="all">All submitted statuses</option>{statuses.map(x=><option key={x}>{x}</option>)}</select>
      <span className="my-alphas-visible">{rows.length} visible</span>
    </section>

    <section className="my-alphas-actions">
      <div><b>{selected.length} selected</b><small>{rerunnable.length} have expressions that ACE can rerun</small></div>
      <button className="btn ghost sm" onClick={selectVisible}>Select visible</button><button className="btn ghost sm" onClick={()=>setSelected([])}>Clear</button>
      <label><span>Rerun settings</span><select value={rerunMode} onChange={e=>setRerunMode(e.target.value as RerunMode)}><option value="same">One shared region/settings context</option><option value="original">Each alpha's original settings</option></select></label>
      <button className="btn" onClick={toSimulation} disabled={!rerunnable.length}>Rerun in Simulation · 2-year test</button>
      <button className="btn ghost" onClick={toEvolution} disabled={!rerunnable.length}>Send to Evolution</button>
      <button className="btn ghost" onClick={toPortfolio} disabled={!chosen.length}>Send IDs to Portfolio</button>
      <button className="btn ghost sm" onClick={copyIds} disabled={!chosen.length}>Copy IDs</button>
    </section>

    <section className="my-alphas-table-wrap"><table className="my-alphas-table"><thead><tr><th><input type="checkbox" checked={!!rows.length&&rows.every(x=>selected.includes(x.id))} onChange={e=>e.target.checked?selectVisible():setSelected(s=>s.filter(id=>!rows.some(x=>x.id===id)))}/></th><th>Alpha</th><th>Type</th><th>Market</th><th>Status</th><th>Sharpe</th><th>Fitness</th><th>Turnover</th><th>Created</th><th></th></tr></thead><tbody>{rows.map(x=><tr key={x.id} className={selected.includes(x.id)?"selected":""}><td><input type="checkbox" checked={selected.includes(x.id)} onChange={()=>toggle(x.id)}/></td><td><b>{x.id}</b><code title={x.expression}>{x.expression||`${x.type||"alpha"} · expression unavailable`}</code><small>{(x.datasets||[]).slice(0,3).join(" · ")}</small></td><td><span className={"badge alpha-type "+(String(x.type).toUpperCase()==="SUPER"?"super":"regular")}>{String(x.type||"unknown").toUpperCase()}</span></td><td><b>{x.region||"—"}</b><small>D{x.delay} · {x.universe||"—"}</small></td><td><span className="badge">{x.status||"submitted"}</span></td><td>{fmt(x.metrics?.sharpe)}</td><td>{fmt(x.metrics?.fitness)}</td><td>{fmt(x.metrics?.turnover)}</td><td>{x.created_at?new Date(x.created_at*1000).toLocaleDateString():"—"}</td><td><button className="text-action" disabled={!x.expression} onClick={()=>{setSelected([x.id]);R.setPending([x.expression]);sessionStorage.setItem("ace2:my-alphas-sim-handoff",JSON.stringify({mode:"same",test_period:"P2Y0M0D",alpha_ids:[x.id]}));{const inst=x.settings?.instrument||"EQUITY",reg=x.region||R.ctx.region,d=Number(x.delay??R.ctx.delay),u=resolveUniverse(x.universe||R.ctx.universe,inst,reg,d);R.setCtx({instrument:inst,region:reg,delay:d,universe:u})};nav("/simulate")}}>Rerun</button></td></tr>)}</tbody></table>{!rows.length?<div className="terminal-empty">No locally indexed submitted alphas match these filters. Use <b>Fetch / refresh all submitted alphas</b> to populate the complete ledger.</div>:null}</section>
  </div>
}
function fmt(v:any){return v==null?"—":Number(v).toFixed(3)}
