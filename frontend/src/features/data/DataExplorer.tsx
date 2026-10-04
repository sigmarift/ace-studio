import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useResearch, type Dataset } from "../../lib/store";
import { NumberInput } from "../../lib/NumberInput";
import { useToast } from "../../lib/toast";
import { usePersistentState } from "../../lib/persist";
import "./data.css";

// Delay 0 is a real, valid delay but 0 is falsy — parse without the `|| default` trap.
const intOr = (v: any, d: number) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

// The category tag comes ONLY from the real fetched category (never guessed from the id, which
// doesn't reliably encode it) — better no tag than a wrong one.
const catOf = (d: Dataset) => d.category_id || d.category_name || "";

// Coarse data-nature label (mirrors the backend heuristic) so you can see at a glance whether a
// field is continuous/ratio/count/event/group/vector — and pick operators that fit it.
function fieldNature(f: any): string {
  if (String(f.type).toUpperCase() === "VECTOR") return "vector";
  const d = ((f.description || "") + " " + (f.id || "")).toLowerCase();
  const has = (...ws: string[]) => ws.some((w) => d.includes(w));
  if (has("flag", "indicator", "dummy", "binary", "1 if", "event", "announc", "rating", "recommendation", "upgrade", "downgrade", "surprise", "beat", "miss")) return "event";
  if (has("number of", "count", "# of", "days since", "days to", "days from", "quarters", "how many")) return "count";
  if (has("ratio", "percent", "%", "yield", "margin", "growth", " rate", "per share", "return", "score")) return "ratio";
  if (has("sector", "industry", "country", "currency", "exchange", "classification", "grouping")) return "group";
  return "continuous";
}
function fieldModeEstimate(fields:any[]):number { return Math.max(4,new Set(fields.map(fieldNature)).size*6); }

export function DataExplorer() {
  const R = useResearch();
  const nav = useNavigate();
  const { toast, toastErr } = useToast();
  const [busyDs, setBusyDs] = useState(false);
  const [busyF, setBusyF] = useState(false);
  const [mountProgress,setMountProgress]=useState({done:0,total:0,mounted:0,perDataset:0});
  const [fieldRenderLimit,setFieldRenderLimit]=useState(500);
  const datasetRequest = useRef(0);
  const fieldRequest = useRef(0);
  const [catalogCategories, setCatalogCategories] = useState<string[]>([]);
  const [catalogScope,setCatalogScope]=useState<any>(null);

  // Guided flow: carry a pushed strategy's prompt into Generation once its data is ready.
  function continueToGeneration() {
    localStorage.setItem("ace2:gen:prompt", JSON.stringify(R.flow.promptBody || ""));
    localStorage.setItem("ace2:gen:reqds", JSON.stringify(R.flow.datasets || []));
    R.clearFlow();
    nav("/generate");
  }

  // dataset panel state
  const [dsFilter, setDsFilter] = usePersistentState("data:dataset-filter", "");
  const [dsCat, setDsCat] = usePersistentState("data:dataset-category", "");
  const [dsFieldStatus, setDsFieldStatus] = usePersistentState<"all"|"ready"|"missing">("data:dataset-fields", "all");
  const [covMin, setCovMin] = usePersistentState("data:coverage-min", 0);
  const [valMin, setValMin] = usePersistentState("data:value-min", 0);
  // field panel state
  const [fQuery, setFQuery] = usePersistentState("data:field-filter", "");
  const [fType, setFType] = usePersistentState<"ALL" | "VECTOR" | "MATRIX" | "GROUP">("data:field-type", "ALL");
  const [fVirgin, setFVirgin] = usePersistentState("data:virgin", false);
  const [fPrefix, setFPrefix] = usePersistentState<string[]>("data:prefixes", []);
  const [dateCovMin, setDateCovMin] = usePersistentState("data:date-coverage-min", 0);
  const [alphaMin, setAlphaMin] = usePersistentState("data:alpha-min", 0);
  const [alphaMax, setAlphaMax] = usePersistentState("data:alpha-max", 0);
  const [sampleN, setSampleN] = usePersistentState("data:sample", 50);
  const [compare, setCompare] = useState(false);
  const [collectionName, setCollectionName] = useState("");

  const insts = R.instruments();
  const regions = R.regions(R.ctx.instrument);
  const delays = R.delays(R.ctx.instrument, R.ctx.region);
  const universes = R.universes(R.ctx.instrument, R.ctx.region, R.ctx.delay);
  const contextKey = `${R.ctx.instrument}|${R.ctx.region}|${R.ctx.delay}|${R.ctx.universe}`;

  // SQLite is the durable metadata source. Mount a previously fetched context immediately when
  // the user changes market coordinates, without spending another BRAIN request. The request id
  // prevents a slower response for the previous region from replacing the current region's rows.
  // On-demand catalog: discover an unsynchronized market, or fetch just the selected datasets'
  // fields, instead of waiting for an account-wide crawl.
  const [onDemand,setOnDemand]=useState<{busy:boolean;message:string}>({busy:false,message:""});
  const [datasetsTick,setDatasetsTick]=useState(0);
  const [fieldsTick,setFieldsTick]=useState(0);
  const discoveryTried=useRef(new Set<string>());
  const fieldsTried=useRef(new Set<string>());
  const ctxParams=()=>new URLSearchParams({instrument:R.ctx.instrument,region:R.ctx.region,delay:String(R.ctx.delay),universe:R.ctx.universe});
  async function runEnsure(datasetIds:string[],label:string):Promise<boolean>{
    setOnDemand({busy:true,message:label});
    try{
      const start=await api.post<any>("/catalog/ensure",{instrument:R.ctx.instrument,region:R.ctx.region,delay:R.ctx.delay,universe:R.ctx.universe,dataset_ids:datasetIds,exact:true});
      if(start.error){toastErr(start.error);return false;}
      if(!start.job_id)return true;
      for(;;){
        await new Promise(r=>setTimeout(r,1500));
        const job=await api.get<any>(`/catalog/jobs/${start.job_id}`);
        if(job.error&&!job.status){toastErr(job.error);return false;}
        if(job.message)setOnDemand({busy:true,message:`${label} · ${job.message}`});
        if(["done","error","failed","cancelled","interrupted"].includes(job.status)){
          const ok=job.status==="done"&&job.result?.status!=="incomplete";
          if(!ok)toastErr(job.error||"BRAIN did not return every requested dataset. Select it again to retry.");
          return ok;
        }
      }
    }finally{setOnDemand({busy:false,message:""});}
  }
  async function refreshDatasetStatus(){
    const d=await api.get<{datasets:Dataset[];catalog?:any;error?:string}>(`/catalog/datasets?${ctxParams()}`);
    if(!d.error){setCatalogScope(d.catalog||null);R.setDatasets(d.datasets||[]);}
  }

  useEffect(() => {
    const requestId = ++datasetRequest.current;
    setBusyDs(true);
    R.setFields([]);
    const key=contextKey;
    api.get<{datasets:Dataset[];catalog?:any;error?:string}>(`/catalog/datasets?${ctxParams()}`).then(async (d) => {
      if (requestId !== datasetRequest.current) return;
      setBusyDs(false);
      if (d.error) return;
      setCatalogScope(d.catalog||null);
      R.setDatasets(d.datasets || []);
      const present=new Set((d.datasets||[]).map(x=>x.id));
      R.setSelDatasets(R.selDatasets.filter(id=>present.has(id)));
      // Not discovered yet: one discovery request makes this market browsable in seconds.
      if(!d.catalog?.datasets_ready&&!discoveryTried.current.has(key)){
        discoveryTried.current.add(key);
        if(await runEnsure([],`Discovering datasets for ${R.ctx.region} D${R.ctx.delay} ${R.ctx.universe}`)&&requestId===datasetRequest.current)setDatasetsTick(t=>t+1);
      }
    });
  // setDatasets is a stable React state setter exposed by the shared store.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey,datasetsTick]);

  // Selected datasets without fields here (or with fields reused from a larger universe) are
  // fetched for this exact market automatically, then remounted.
  const pendingFetch=R.selDatasets.filter(id=>{const d=R.datasets.find(x=>x.id===id) as any;return d&&d.field_status!=="ready";});
  async function fetchSelectedFields(ids:string[]){
    if(!ids.length||onDemand.busy)return;
    ids.forEach(id=>fieldsTried.current.add(`${contextKey}|${id}`));
    const ok=await runEnsure(ids,`Fetching fields for ${ids.length} dataset${ids.length===1?"":"s"}`);
    await refreshDatasetStatus();
    if(ok){ids.forEach(id=>mountedFields.current.byDs.delete(id));setFieldsTick(t=>t+1);}
  }
  useEffect(()=>{
    const ids=pendingFetch.filter(id=>!fieldsTried.current.has(`${contextKey}|${id}`));
    if(!ids.length||onDemand.busy||!catalogScope?.datasets_ready)return;
    const timer=window.setTimeout(()=>void fetchSelectedFields(ids),500);
    return()=>window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[pendingFetch.join("|"),contextKey,onDemand.busy,catalogScope?.datasets_ready]);

  useEffect(() => {
    api.get<any>("/catalog/health").then((d) => {
      if (!d.error) setCatalogCategories((d.categories || []).map((x:any) => String(x.category)).filter(Boolean));
    });
  }, []);

  // Change context but always keep delay/universe VALID for the chosen instrument+region, so a
  // fetch never sends a mismatched combination (e.g. JPN with TOP3000).
  function setCtxValid(patch: { instrument?: string; region?: string; delay?: number }) {
    const inst = patch.instrument ?? R.ctx.instrument;
    const region = patch.region ?? R.ctx.region;
    const ds = R.delays(inst, region);
    let delay = patch.delay ?? R.ctx.delay;
    if (ds.length && !ds.includes(delay)) delay = ds[0];
    const us = R.universes(inst, region, delay);
    let universe = R.ctx.universe;
    if (us.length && !us.includes(universe)) universe = us[0];
    R.setCtx({ instrument: inst, region, delay, universe });
  }

  // Once options load, snap any stale/invalid delay+universe (e.g. a persisted JPN + TOP3000) to a
  // real one for the region, so the fetch request itself sends the correct universe.
  useEffect(() => {
    if (!R.options.length) return;
    const ds = R.delays(R.ctx.instrument, R.ctx.region);
    const delay = (ds.length && !ds.includes(R.ctx.delay)) ? ds[0] : R.ctx.delay;
    const us = R.universes(R.ctx.instrument, R.ctx.region, delay);
    const universe = (us.length && !us.includes(R.ctx.universe)) ? us[0] : R.ctx.universe;
    if (delay !== R.ctx.delay || universe !== R.ctx.universe) R.setCtx({ delay, universe });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [R.options.length, R.ctx.instrument, R.ctx.region]);

  // Mount saved fields incrementally, one dataset at a time. Selecting many datasets used to
  // request/deserialize/render every field in one giant response and also serialize the whole array
  // into localStorage, which could freeze the browser tab. SQLite remains authoritative; the client
  // mounts a bounded browsing window while AutoPilot and backend research can still use every field.
  // Mounted fields are tracked per dataset: deselecting a dataset unmounts only its fields (and
  // their selections) immediately, without re-fetching the datasets that stay selected.
  const mountedFields = useRef<{key:string;byDs:Map<string,{limit:number;fields:any[]}>}>({key:"",byDs:new Map()});
  useEffect(() => {
    const requestId=++fieldRequest.current;
    const selected=[...R.selDatasets];
    if(mountedFields.current.key!==contextKey)mountedFields.current={key:contextKey,byDs:new Map()};
    const byDs=mountedFields.current.byDs;
    const keep=new Set(selected);
    const removed=[...byDs.keys()].filter(id=>!keep.has(id));
    if(removed.length){
      const gone=new Set(removed.flatMap(id=>byDs.get(id)!.fields.map((f:any)=>f.id)));
      removed.forEach(id=>byDs.delete(id));
      const still=new Set([...byDs.values()].flatMap(v=>v.fields.map((f:any)=>f.id)));
      const kept=selected.length?R.selFields.filter(id=>!gone.has(id)||still.has(id)):[];
      if(kept.length!==R.selFields.length)R.setSelFields(kept);
    }
    if (!selected.length) { byDs.clear(); R.setFields([]); setBusyF(false); setMountProgress({done:0,total:0,mounted:0,perDataset:0}); return; }
    const CLIENT_FIELD_BUDGET=12000;
    const perDataset=Math.max(25,Math.min(1500,Math.floor(CLIENT_FIELD_BUDGET/Math.max(1,selected.length))));
    // A larger selection lowers the per-dataset budget; trimming the first N rows equals fetching with limit N.
    for(const entry of byDs.values())if(entry.limit>perDataset){entry.fields=entry.fields.slice(0,perDataset);entry.limit=perDataset;}
    const publish=()=>{
      const byId=new Map<string,any>();
      for(const id of selected)for(const f of byDs.get(id)?.fields||[])byId.set(f.id,f);
      R.setFields([...byId.values()]);
      return byId.size;
    };
    const missing=selected.filter(id=>!byDs.has(id));
    const alreadyMounted=selected.length-missing.length;
    const mountedNow=publish();
    setMountProgress({done:alreadyMounted,total:selected.length,mounted:mountedNow,perDataset});
    if(!missing.length){setBusyF(false);return;}
    let cancelled=false;
    setBusyF(true); setFPrefix([]); setFieldRenderLimit(500);
    (async()=>{
      for(let i=0;i<missing.length;i++){
        if(cancelled||requestId!==fieldRequest.current)return;
        const did=missing[i];
        const q = new URLSearchParams({dataset_ids:did,instrument:R.ctx.instrument,region:R.ctx.region,
          delay:String(R.ctx.delay),universe:R.ctx.universe,limit:String(perDataset),offset:"0"});
        const d=await api.get<any>(`/catalog/fields?${q}`);
        if(cancelled||requestId!==fieldRequest.current)return;
        // A failed dataset stays unmounted so the next selection change retries it.
        if(!d.error)byDs.set(did,{limit:perDataset,fields:d.fields||[]});
        // Update once per dataset and yield to the browser so paint/input events are never starved.
        const mounted=publish();
        setMountProgress({done:alreadyMounted+i+1,total:selected.length,mounted,perDataset});
        // Yield for paint; the timer keeps mounting going while the tab is in the background (rAF pauses there).
        await new Promise<void>((resolve)=>{const frame=requestAnimationFrame(()=>resolve());window.setTimeout(()=>{cancelAnimationFrame(frame);resolve();},100);});
      }
      if(!cancelled&&requestId===fieldRequest.current)setBusyF(false);
    })();
    return()=>{cancelled=true};
  // selFields is read only to drop selections of unmounted datasets; it must not trigger remounts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [R.selDatasets.join("|"),contextKey,fieldsTick]);

  // ── dataset list (text filter + category + coverage/value floors) ───────────────────
  const dsCategories = useMemo(() => [...new Set([...catalogCategories, ...R.datasets.map((d) => catOf(d)).filter(Boolean)])].sort(), [R.datasets,catalogCategories]);
  const shownDatasets = R.datasets.filter((x) => {
    const q = dsFilter.toLowerCase();
    const textOk = !q || String(x.id).toLowerCase().includes(q) || String(x.name || "").toLowerCase().includes(q)
      || String(catOf(x)).toLowerCase().includes(q);
    const catOk = !dsCat || catOf(x) === dsCat;
    const covOk = !covMin || (Number(x.coverage) || 0) >= covMin;
    const valOk = !valMin || (Number(x.valueScore) || 0) >= valMin;
    const fieldsOk = dsFieldStatus === "all" || (dsFieldStatus === "ready" ? !!x.fields_ready : !x.fields_ready);
    return textOk && catOk && covOk && valOk && fieldsOk;
  });
  const readyDatasets = R.datasets.filter((d) => d.fields_ready);
  const missingDatasets = R.datasets.filter((d) => !d.fields_ready);
  const toggleDs = (id: string) => {
    const s = new Set(R.selDatasets);
    s.has(id) ? s.delete(id) : s.add(id);
    R.setSelDatasets([...s]);
  };
  const [dsN, setDsN] = usePersistentState("data:dataset-sample", 20);
  const selectAllDs = () => R.setSelDatasets([...new Set([...R.selDatasets, ...shownDatasets.map((d) => d.id)])]);
  const randomDs = () => {
    const pool = shownDatasets.map((d) => d.id).sort(() => Math.random() - 0.5).slice(0, Math.max(1, dsN));
    R.setSelDatasets(pool);
    toast(`Randomly selected ${pool.length} of ${shownDatasets.length} dataset(s).`);
  };

  // ── field faceting (prefix computed against the OTHER filters) ──────────────────────
  const fieldsBase = useMemo(() => R.fields.filter((f) => {
    if (fType !== "ALL" && String(f.type).toUpperCase() !== fType) return false;
    if (fVirgin && !f.is_virgin) return false;
    if (dateCovMin && (Number(f.dateCoverage) || 0) < dateCovMin) return false;
    const ac=Number(f.alphaCount)||0;
    if (alphaMin && ac < alphaMin) return false;
    if (alphaMax && ac > alphaMax) return false;
    const q = fQuery.toLowerCase();
    if (q && !(String(f.id).toLowerCase().includes(q) || String(f.description || "").toLowerCase().includes(q))) return false;
    return true;
  }), [R.fields, fType, fVirgin, fQuery, dateCovMin, alphaMin, alphaMax]);

  const prefixCounts = useMemo(() => {
    const m: Record<string, number> = {};
    fieldsBase.forEach((f) => { const p = (f.prefix || String(f.id).slice(0, 3)).toLowerCase(); if (p) m[p] = (m[p] || 0) + 1; });
    return m;
  }, [fieldsBase]);
  const prefixKeys = Object.keys(prefixCounts).sort((a, b) => prefixCounts[b] - prefixCounts[a] || a.localeCompare(b));

  const shownFields = useMemo(() =>
    fPrefix.length ? fieldsBase.filter((f) => fPrefix.includes((f.prefix || String(f.id).slice(0, 3)).toLowerCase())) : fieldsBase,
    [fieldsBase, fPrefix]);
  const renderedFields=useMemo(()=>shownFields.slice(0,fieldRenderLimit),[shownFields,fieldRenderLimit]);
  useEffect(()=>setFieldRenderLimit(500),[fQuery,fType,fVirgin,fPrefix.join("|"),dateCovMin,alphaMin,alphaMax,R.selDatasets.join("|")]);

  const toggleField = (id: string) => {
    const s = new Set(R.selFields);
    s.has(id) ? s.delete(id) : s.add(id);
    R.setSelFields([...s]);
  };
  const selectShown = () => R.setSelFields([...new Set([...R.selFields, ...shownFields.map((f) => f.id)])]);
  const sample = () => {
    const pool = shownFields.map((f) => f.id).sort(() => Math.random() - 0.5).slice(0, Math.max(1, sampleN));
    R.setSelFields(pool);
    toast(`Sampled ${pool.length} of ${shownFields.length} shown field(s).`);
  };
  // Sample an EQUAL number of fields FROM EACH dataset, so every selected dataset is represented
  // and you can test several datasets at once (not just whichever has the most fields).
  const samplePerDataset = () => {
    const byDs: Record<string, string[]> = {};
    shownFields.forEach((f) => { const d = (f as any).dataset_id || "?"; (byDs[d] = byDs[d] || []).push(f.id); });
    const picked: string[] = [];
    for (const ids of Object.values(byDs))
      picked.push(...ids.sort(() => Math.random() - 0.5).slice(0, Math.max(1, sampleN)));
    if (!picked.length) return toast("No shown fields to sample.", "warn");
    R.setSelFields([...new Set(picked)]);
    toast(`Sampled up to ${sampleN} field(s) from each of ${Object.keys(byDs).length} dataset(s) — ${picked.length} total.`, "ok");
  };
  const stratifiedSample = () => {
    const strata: Record<string, any[]> = {};
    shownFields.forEach((f:any)=>{const key=`${f.dataset_id||"?"}|${f.category||"?"}|${f.type||"?"}|${Number(f.dateCoverage||0)>=.8?"long":"short"}`;(strata[key]=strata[key]||[]).push(f)});
    const target=Math.max(1,sampleN), groups=Object.values(strata), picked:string[]=[];
    let i=0; while(picked.length<target&&groups.some(g=>g.length)){const g=groups[i++%groups.length];if(g.length)picked.push(g.splice(Math.floor(Math.random()*g.length),1)[0].id)}
    R.setSelFields([...new Set(picked)]); toast(`Stratified ${picked.length} fields across dataset, category, type, and history.`,`ok`);
  };
  async function saveCollection(){const selected=R.fields.filter(f=>R.selFields.includes(f.id));if(!selected.length)return toast("Select fields first.","warn");const d=await api.post<any>("/research/collections",{name:collectionName||`Field collection · ${R.ctx.region}`,theme:dsCat,description:`Reusable ${R.ctx.region} D${R.ctx.delay} research data nugget`,fields:selected,context:R.ctx});if(d.error)return toastErr(d.error);setCollectionName("");toast(`Saved ${d.name}.`,`ok`)}

  const nSelV = R.fields.filter((f) => R.selFields.includes(f.id) && String(f.type).toUpperCase() === "VECTOR").length;
  const nSelDs = new Set(R.fields.filter((f) => R.selFields.includes(f.id)).map((f) => (f as any).dataset_id).filter(Boolean)).size;

  return (
    <div className="dx data-page route-workspace">
      {R.flow.goal ? (
        <div className="panel" style={{ padding: "9px 14px", borderColor: "var(--acc)", background: "var(--acc-weak)" }}>
          <div className="dx-head" style={{ margin: 0 }}>
            <b style={{ color: "var(--acc)" }}>Guided · {R.flow.promptName || "Strategy"}</b>
            <span className="mut" style={{ fontSize: 12 }}>
              {R.flow.datasets.length ? <>Fetch {R.flow.datasets.map((d) => <code key={d}>{d}</code>).reduce((a, b) => <>{a}, {b}</>)}, tick them, select fields, then continue.</> : "Fetch data, select fields, then continue."}
            </span>
            <button className="btn sm" style={{ marginLeft: "auto" }} disabled={!R.selFields.length} onClick={continueToGeneration}>Continue To Generation →</button>
            <button className="btn ghost sm" onClick={() => R.clearFlow()}>Dismiss</button>
          </div>
        </div>
      ) : null}
      {/* context bar */}
      <div className="panel dx-ctx">
        <div className="dx-ctx-row">
          <label className="fld"><span>Instrument</span>
            <select value={R.ctx.instrument} onChange={(e) => setCtxValid({ instrument: e.target.value })}>
              {insts.map((i) => <option key={i}>{i}</option>)}
            </select></label>
          <label className="fld"><span>Region</span>
            <select value={R.ctx.region} onChange={(e) => setCtxValid({ region: e.target.value })}>
              {regions.map((r) => <option key={r}>{r}</option>)}
            </select></label>
          <label className="fld"><span>Delay</span>
            <select value={String(R.ctx.delay)} onChange={(e) => setCtxValid({ delay: intOr(e.target.value, 1) })}>
              {delays.map((d) => <option key={d} value={String(d)}>{d}</option>)}
            </select></label>
          <label className="fld"><span>Universe</span>
            <select value={R.ctx.universe} onChange={(e) => R.setCtx({ universe: e.target.value })}>
              {universes.map((u) => <option key={u}>{u}</option>)}
            </select></label>
          <div className={`catalog-source ${catalogScope?.datasets_ready?"ready":"missing"}`}><b>{busyDs?<><span className="spin"/> Loading catalog…</>:onDemand.busy?<><span className="spin"/> {onDemand.message}</>:catalogScope?.datasets_ready?`${R.datasets.length} synchronized datasets`:"Datasets not discovered for this market"}</b>{catalogScope?.errors?.length?<span className="badge bad">sync failed</span>:null}<button className="catalog-open-btn" onClick={()=>nav("/catalog")}>{catalogScope?.datasets_ready?"Manage catalog":"Synchronize market"}<span>→</span></button></div>
        </div>
      </div>

      {/* Post-selection guidance: once fields are picked, tell the user what to do next with
          buttons that route correctly. Hidden during a guided strategy flow (which has its own bar). */}
      {R.selFields.length && !R.flow.goal ? (
        <div className="panel dx-next">
          <div className="dx-next-lead">
            <b>{R.selFields.length} field{R.selFields.length === 1 ? "" : "s"} selected</b>
            <span className="mut">{nSelDs} dataset{nSelDs === 1 ? "" : "s"} · {nSelV}V / {R.selFields.length - nSelV}M · {R.ctx.region} D{R.ctx.delay} — what next?</span>
          </div>
          <div className="dx-next-actions">
            <button className="btn sm" onClick={() => nav("/generate")} title="Research hypotheses and generate alphas from these fields">✦ Alpha Lab →</button>
            <button className="btn ghost sm" onClick={() => nav("/templates")} title="Hand-build {field} templates and expand them over these fields">⛭ Template Studio →</button>
            <button className="btn ghost sm" onClick={() => nav("/strategies")} title="AI + semantic per-field hypotheses & operators for these fields">🧭 Strategy Lab →</button>
            <button className="btn ghost sm" onClick={() => nav("/autopilot")} title="Run autonomous research on the selected datasets/fields">◎ AutoPilot →</button>
          </div>
        </div>
      ) : null}

      <div className="dx-split">
        {/* datasets */}
        <div className="panel dx-panel">
          <div className="dx-head">
            <b>Datasets</b>
            <span className="mut">{R.selDatasets.length} selected</span>
            <input placeholder="filter id / name / category" value={dsFilter}
              onChange={(e) => setDsFilter(e.target.value)} style={{ maxWidth: 180, marginLeft: "auto" }} />
            <span className="mut">{busyF?<><span className="spin"/> Mounting {mountProgress.done}/{mountProgress.total} · {mountProgress.mounted.toLocaleString()} fields</>:mountProgress.total>1?`Lightweight mount · ${mountProgress.mounted.toLocaleString()} fields`:"Local catalog"}</span>
            {pendingFetch.length?<button className="btn ghost sm" disabled={onDemand.busy} title="Fetch these datasets' fields for this exact region, delay and universe" onClick={()=>void fetchSelectedFields(pendingFetch)}>{onDemand.busy?<span className="spin"/>:null}Fetch fields for {pendingFetch.length} selected</button>:null}
          </div>
          <>
            <div className="dx-filters wrap">
              <select value={dsCat} onChange={(e) => setDsCat(e.target.value)} style={{ maxWidth: 150 }} title="Filter by category">
                <option value="">all categories ({dsCategories.length})</option>
                {dsCategories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select value={dsFieldStatus} onChange={(e) => setDsFieldStatus(e.target.value as "all"|"ready"|"missing")} title="Filter datasets by saved field availability"><option value="all">all field states</option><option value="ready">fields ready ({readyDatasets.length})</option><option value="missing">fields missing ({missingDatasets.length})</option></select>
              <label className="inline-score"><span>Coverage ≥</span>
                <NumberInput min={0} fallback={0} step="0.05" value={covMin} onChange={setCovMin} /></label>
              <label className="inline-score"><span>Value score ≥</span>
                <NumberInput min={0} fallback={0} step="1" value={valMin} onChange={(v)=>setValMin(Math.round(v))} /></label>
              <span className="mut" style={{ fontSize: 11, alignSelf: "center" }}>{shownDatasets.length} shown</span>
            </div>
            <div className="dx-filters">
              <button className="btn ghost sm" onClick={selectAllDs}>Select all shown</button>
              <button className="btn ghost sm" onClick={() => R.setSelDatasets(readyDatasets.map(d=>d.id))}>Select fields ready</button>
              <button className="btn ghost sm" onClick={() => R.setSelDatasets(missingDatasets.map(d=>d.id))}>Select fields missing</button>
              <button className="btn ghost sm" onClick={() => R.setSelDatasets([])}>Clear</button>
              <button className="btn ghost sm" onClick={randomDs}>Random</button>
              <NumberInput min={1} fallback={20} value={dsN} onChange={setDsN} style={{ width: 64 }} />
            </div></>
          <div className="panel-scroll">
            {!R.datasets.length ? <div className="empty">This context has not been synchronized. Open Data Catalog to fetch it from BRAIN once.</div> :
              <table><thead><tr><th></th><th>dataset</th><th>value</th><th>alphas</th></tr></thead>
                <tbody>{shownDatasets.map((d) => (
                  <tr key={d.id}>
                    <td><input type="checkbox" checked={R.selDatasets.includes(d.id)} onChange={() => toggleDs(d.id)} /></td>
                    <td title={d.description || d.name || d.id}><code>{d.id}</code>
                      {catOf(d) ? <span className="cat-tag" title="category">{catOf(d)}</span> : null}
                      <span className={`cat-tag ${d.fields_ready?"ready":"missing"}`} title={(d as any).field_status==="inferred"?"Field list verified against a larger universe of this region; exact coverage and alpha counts load when you select it":d.fields_ready?"Saved fields are available for this market context":"Select it to fetch its fields for this market"}>{(d as any).field_status==="inferred"?"fields reused":d.fields_ready?"fields ready":"fields missing"}</span>
                      <div className="mut sub">{(d.name || d.description || "").slice(0, 46)}</div></td>
                    <td>{d.valueScore == null ? "—" : Math.round(Number(d.valueScore))}</td><td>{d.alphaCount ?? "—"}</td>
                  </tr>))}</tbody></table>}
          </div>
        </div>

        {/* fields */}
        <div className="panel dx-panel">
          <div className="dx-head">
            <b>Fields</b>
            <span className="mut">{R.selFields.length} selected · {nSelV}V</span>
          </div>
          <div className="dx-filters dx-field-filterbar">
            <input placeholder="filter id / description" value={fQuery} onChange={(e) => setFQuery(e.target.value)} style={{ flex: 1, minWidth: 90 }} />
            <select aria-label="Data type" title="Filter fields by data type" value={fType} onChange={(e)=>setFType(e.target.value as typeof fType)}>
              <option value="ALL">All data types</option><option value="VECTOR">VECTOR</option><option value="MATRIX">MATRIX</option><option value="GROUP">GROUP</option>
            </select>
            <select aria-label="Field prefix" title="Filter fields by identifier prefix" value={fPrefix[0]||""} onChange={(e)=>setFPrefix(e.target.value?[e.target.value]:[])}>
              <option value="">All prefixes ({prefixKeys.length})</option>{prefixKeys.map((p)=><option value={p} key={p}>{p} · {prefixCounts[p]} fields</option>)}
            </select>
            <select aria-label="Date coverage" title="Prefer fields populated across most of BRAIN's available history" value={dateCovMin} onChange={e=>setDateCovMin(+e.target.value)}>
              <option value="0">Any date coverage</option><option value="0.6">≥ 60% history</option><option value="0.8">≥ 80% history</option><option value="0.9">≥ 90% history</option>
            </select>
            <label className="inline-score" title="Minimum number of existing alphas using the field"><span>Alpha min</span><NumberInput min={0} fallback={0} value={alphaMin} onChange={v=>setAlphaMin(Math.max(0,Math.round(v)))}/></label>
            <label className="inline-score" title="Maximum existing alpha usage; zero means no ceiling"><span>Alpha max</span><NumberInput min={0} fallback={0} value={alphaMax} onChange={v=>setAlphaMax(Math.max(0,Math.round(v)))}/></label>
          </div>
          <div className="dx-filters">
            <button className={"btn ghost sm virgin-filter" + (fVirgin ? " active" : "")} onClick={() => setFVirgin((v) => !v)} title="Show only fields with no existing alpha usage">◇ Virgin only</button>
            <button className="btn ghost sm" onClick={selectShown}>Select shown</button>
            <button className="btn ghost sm" onClick={() => R.setSelFields([])}>Clear</button>
            <button className="btn ghost sm" onClick={sample}>Sample</button>
            <button className="btn ghost sm" onClick={samplePerDataset} title="Sample this many fields from EACH dataset (equal coverage)">Per dataset</button>
            <button className="btn ghost sm" onClick={stratifiedSample}>Stratified</button>
            <button className="btn ghost sm" disabled={R.selFields.length<2} onClick={()=>setCompare(v=>!v)}>Compare</button>
            <NumberInput min={1} fallback={50} value={sampleN} onChange={setSampleN} style={{ width: 64 }} />
          </div>
          <div className="panel-scroll">
            {!R.fields.length ? <div className="empty">Select datasets to mount their fields. Fields not yet stored for this market are fetched automatically when you select a dataset.</div> :
              !shownFields.length ? <div className="empty">No fields match the filter.</div> :
                <table><thead><tr><th></th><th>field</th><th>type / unit</th><th>history / quality</th><th>alphas</th></tr></thead>
                  <tbody>{renderedFields.map((f) => {
                    const t = String(f.type).toUpperCase();
                    return <tr key={f.id}>
                      <td><input type="checkbox" checked={R.selFields.includes(f.id)} onChange={() => toggleField(f.id)} /></td>
                      <td title={f.description || f.id}><code>{f.id}</code><div className="mut sub">{(f.description || "").slice(0, 50)}</div></td>
                      <td><span className={"badge " + (t === "VECTOR" ? "vec" : "mat")}>{t}</span>
                        <span className="badge" style={{ marginLeft: 4, opacity: 0.85 }} title="Data nature — pick operators that fit it">{fieldNature(f)}</span>
                        {f.is_virgin ? <span className="badge virgin">virgin</span> : null}<div className="mut sub">{(f as any).unit||"unit unknown"}</div></td>
                      <td title={(f as any).research_potential||"Fraction of platform history with observations"}>{(f as any).startDate?`${(f as any).startDate} → ${(f as any).endDate||"present"}`:f.dateCoverage==null?"dates unavailable":`${Math.round(Number(f.dateCoverage)*100)}% history`}<div className="mut sub">quality {(f as any).quality_score??Math.round(Number(f.dateCoverage||0)*100)} · {(f as any).reporting_lag||"lag unknown"}</div></td>
                      <td>{f.alphaCount ?? "—"}{(f as any).coverage != null ? <div className="mut sub">{Math.round((Number((f as any).coverage) || 0) * 100)}% cov</div> : null}</td>
                    </tr>;
                  })}</tbody></table>}
            {shownFields.length>renderedFields.length?<div className="dx-render-more"><span className="mut">Rendering {renderedFields.length.toLocaleString()} of {shownFields.length.toLocaleString()} mounted fields to keep the tab responsive.</span><button className="btn ghost sm" onClick={()=>setFieldRenderLimit(v=>Math.min(shownFields.length,v+500))}>Show 500 more</button></div>:null}
          </div>
          {compare?<div className="field-comparison"><b>Selected-field comparison</b>{R.fields.filter(f=>R.selFields.includes(f.id)).slice(0,12).map((f:any)=><div key={f.id}><code>{f.id}</code><span>{f.type} · {f.unit||fieldNature(f)} · {f.dateCoverage==null?"dates unavailable":`${Math.round(Number(f.dateCoverage)*100)}% history`} · {f.alphaCount||0} alphas</span><small>{f.research_potential||f.description}</small></div>)}</div>:null}
          {R.selFields.length?<div className="dx-filters"><input value={collectionName} onChange={e=>setCollectionName(e.target.value)} placeholder="Name this reusable field collection"/><button className="btn ghost sm" onClick={saveCollection}>Save data nugget</button><span className="mut">Estimated hypothesis capacity: {Math.min(999,R.selFields.length*(fieldModeEstimate(R.fields.filter(f=>R.selFields.includes(f.id)))))}</span></div>:null}
        </div>
      </div>
    </div>
  );
}
