import {useEffect,useMemo,useState} from "react";
import {api} from "../../lib/api";
import {usePersistentState} from "../../lib/persist";
import {useToast} from "../../lib/toast";

const toggle=(a:string[],x:string)=>a.includes(x)?a.filter(v=>v!==x):[...a,x];

type SyncSpeed="safe"|"adaptive"|"fast";

export function CatalogSync(){
 const {toast,toastErr}=useToast();
 const [matrix,setMatrix]=useState<any>({regions:[]});
 const [runs,setRuns]=useState<any[]>([]);
 const [globalPreview,setGlobalPreview]=useState<any>(null);
 const [globalMode,setGlobalMode]=usePersistentState<"all"|"selected">("catalog:global-mode","all");
 const [selectedCategories,setSelectedCategories]=usePersistentState<string[]>("catalog:global-categories",[]);
 const [categoryFilter,setCategoryFilter]=useState("");
 const [syncSpeed,setSyncSpeed]=usePersistentState<SyncSpeed>("catalog:sync-speed","adaptive");
 const [active,setActive]=usePersistentState("catalog:region","USA");
 const [selected,setSelected]=usePersistentState<string[]>("catalog:contexts",[]);
 const [job,setJob]=usePersistentState("catalog:job","");
 const [busy,setBusy]=useState(false);
 const [progress,setProgress]=useState<any>(null);

 const load=async()=>{
  const [m,r]=await Promise.all([api.get<any>("/catalog/matrix"),api.get<any>("/catalog/runs")]);
  if(!m.error)setMatrix(m);
  if(!r.error)setRuns(r.runs||[]);
  const g=await api.get<any>("/catalog/global-category/preview?refresh_mode=missing&stale_days=30");
  if(!g.error)setGlobalPreview(g);
 };
 useEffect(()=>{load();if(job){setBusy(true);poll(job)}},[]);
 const region=useMemo(()=>(matrix.regions||[]).find((x:any)=>x.region===active)||(matrix.regions||[])[0],[matrix,active]);
 useEffect(()=>{if(region&&region.region!==active)setActive(region.region)},[region?.region]);
 const chooseRegion=(name:string)=>{setActive(name);setSelected([])};

 async function poll(id:string){
  let s:any={};
  for(;;){
   s=await api.get<any>(`/catalog/jobs/${id}`);
   setProgress(s);
   if(s.status!=="running"&&s.status!=="cancelling")break;
   await new Promise(r=>setTimeout(r,1200));
  }
  setBusy(false);setJob("");await load();
  if(s.status==="done")toast(s.kind==="catalog-global-category"?"Global category sync complete. All discovered regions and universes are now available locally.":"Regional catalog sync complete. Datasets and datafields are ready locally.","ok");
  else if(s.status==="cancelled")toast("Catalog sync paused.","warn");
  else toastErr(s.error||s.status);
 }

 async function sync(){
  if(!selected.length)return toast("Select at least one universe and delay.","warn");
  setBusy(true);
  const plan=await api.post<any>("/catalog/plan",{contexts:selected,categories:[],include_fields:true,coverage_min:0,value_min:0,request_budget:0,refresh_mode:"missing",stale_days:30,sync_speed:syncSpeed});
  if(plan.error){setBusy(false);return toastErr(plan.error)}
  const d=await api.post<any>(`/catalog/runs/${plan.run_id}/start`);
  if(d.error){setBusy(false);return toastErr(d.error)}
  setProgress({kind:"catalog-sync",message:"Starting selected regional scopes…",sync_speed:syncSpeed});setJob(d.job_id);poll(d.job_id);
 }

 async function startGlobal(discoverOnly=false){
  let preview=globalPreview;
  if(!preview){
   preview=await api.get<any>("/catalog/global-category/preview?refresh_mode=missing&stale_days=30");
   if(preview.error)return toastErr(preview.error);
   setGlobalPreview(preview);
  }
  if(!preview.contexts)return toast("No account-valid catalog scopes are available. Connect or renew your BRAIN session first.","warn");
  const categories=discoverOnly||globalMode==="all"?[]:selectedCategories;
  if(!discoverOnly&&globalMode==="selected"&&!categories.length)return toast("Choose at least one category, or switch to Fetch everything.","warn");
  const known=Number(preview.known_minimum_requests||0).toLocaleString();
  const label=discoverOnly?"discover categories only":globalMode==="selected"?`fetch ${categories.length} selected categor${categories.length===1?"y":"ies"}`:"fetch every category";
  const selection=globalMode==="selected"&&categories.length?`\nSelected: ${categories.join(", ")}`:"";
  const speedText=syncSpeed==="safe"?"SAFE (1 worker)":syncSpeed==="adaptive"?"ADAPTIVE (up to 4 workers, automatic backoff)":"FAST (up to 6 workers, automatic backoff)";
  const ok=confirm(
   `${discoverOnly?"Discover categories across the full account":"Start account-wide category fetch"}?\n\n`+
   `ACE will scan ${preview.contexts} valid scopes across ${preview.regions} regions and ${label}.${selection} `+
   `At least ${known} requests are currently known; the exact total depends on discovery.\n\n`+
   `Shared sync speed: ${speedText}.\n\n`+
   `${discoverOnly?"No datafields will be downloaded in discovery-only mode.":"This may take a long time for accounts with many datasets."} The run is resumable and completed work is skipped. Continue?`
  );
  if(!ok)return;
  setBusy(true);setProgress({kind:"catalog-global-category",phase:"discovery",message:discoverOnly?"Discovering categories across all account scopes…":"Preparing account-wide category discovery…",sync_speed:syncSpeed});
  const d=await api.post<any>("/catalog/global-category/start",{refresh_mode:"missing",stale_days:30,coverage_min:0,value_min:0,include_uncategorized:true,categories,discover_only:discoverOnly,sync_speed:syncSpeed});
  if(d.error){setBusy(false);return toastErr(d.error)}
  setJob(d.job_id);poll(d.job_id);
 }

 async function resume(id:number){
  setBusy(true);const d=await api.post<any>(`/catalog/runs/${id}/resume`);
  if(d.error){setBusy(false);return toastErr(d.error)}
  setJob(d.job_id);poll(d.job_id);
 }
 async function reset(){
  if(!confirm("Clear the complete local catalog and its sync history?"))return;
  const d=await api.del<any>("/catalog/reset");
  d.error?toastErr(d.error):(setSelected([]),await load(),toast("Local catalog reset.","ok"));
 }

 const all=(region?.contexts||[]).map((c:any)=>c.key);
 const knownCategories=(globalPreview?.known_categories||[]);
 const knownCats=knownCategories.slice(0,6);
 const filteredCategories=knownCategories.filter((x:any)=>String(x.category||"").toLowerCase().includes(categoryFilter.trim().toLowerCase()));

 return <div className="catalog-terminal">
  <header className="terminal-title compact-title">
   <div><span className="eyebrow">LOCAL RESEARCH DATA</span><h1>Data Catalog</h1><p>Choose a targeted regional sync or an account-wide category crawl. Both use the same speed policy below.</p></div>
   <div className="catalog-actions"><button className="btn ghost sm" onClick={()=>window.open("/api/catalog/export","_blank")}>Export</button><button className="btn ghost sm danger" onClick={reset}>Reset catalog</button></div>
  </header>

  <section className="catalog-speed-global">
   <div className="catalog-speed-copy"><span className="eyebrow">SHARED SYNC POLICY</span><h3>One speed setting for both catalog methods</h3><p><b>Adaptive</b> is recommended. ACE increases parallel work while BRAIN is healthy and automatically backs off when throttling or transient instability appears. Changing this setting applies to both panels.</p></div>
   <div className="catalog-speed-picker shared" role="group" aria-label="Catalog synchronization speed">
    <button className={syncSpeed==="safe"?"active":""} disabled={busy} onClick={()=>setSyncSpeed("safe")}><b>Safe</b><small>1 worker · maximum caution</small></button>
    <button className={syncSpeed==="adaptive"?"active":""} disabled={busy} onClick={()=>setSyncSpeed("adaptive")}><b>Adaptive</b><small>up to 4 · automatic backoff</small></button>
    <button className={syncSpeed==="fast"?"active":""} disabled={busy} onClick={()=>setSyncSpeed("fast")}><b>Fast</b><small>up to 6 · automatic backoff</small></button>
   </div>
  </section>

  {busy?<section className="catalog-active-progress"><div><span className="eyebrow">ACTIVE CATALOG JOB</span><b>{progress?.kind==="catalog-global-category"?"Global category catalog":"Regional catalog"}</b><small>{progress?.message||"Synchronizing…"}</small></div><div>{progress?.category?<span>Category: {progress.category}</span>:null}{progress?.workers?<span>{progress.workers} worker{progress.workers===1?"":"s"}</span>:null}<button className="btn ghost sm" onClick={()=>api.post(`/catalog/jobs/${job}/cancel`)}>Pause safely</button></div></section>:null}

  <div className="catalog-methods">
   <section className="catalog-method-card regional">
    <header className="catalog-method-head"><div><span className="eyebrow">METHOD 1 · TARGETED</span><h2>Catalog by Region</h2><p>Use this when you want precise control over a region and its universe/delay scopes. Safe, Adaptive, and Fast all work here—including parallel dataset discovery and parallel field downloads.</p></div><div className="catalog-how"><b>How to use</b><span>1. Choose a region</span><span>2. Select universe / delay scopes</span><span>3. Click Sync selected regional data</span><span>Completed scopes are skipped automatically</span></div></header>
    <div className="catalog-workspace method-workspace">
     <aside className="catalog-regions"><div className="section">1 · Select a region</div><p className="mut">ACE parallelizes safe work inside the selected scopes according to the shared speed policy.</p>{(matrix.regions||[]).map((r:any)=><button key={r.region} className={active===r.region?"active":""} onClick={()=>chooseRegion(r.region)}><b>{r.region}</b><span>{r.ready?"available locally":"choose scopes"}</span><i/></button>)}</aside>
     <main className="catalog-scope">
      <div className="catalog-scope-head"><div><span className="eyebrow">2 · SELECT UNIVERSES AND DELAYS</span><h2>{region?.region||"Choose a region"}</h2></div><span className="catalog-speed-chip">{syncSpeed.toUpperCase()}</span></div>
      <div className="catalog-universes">
       <div className="dx-head"><b>Available account scopes</b><span className="mut">Each selected scope includes datasets and datafields.</span><button className="text-action" onClick={()=>setSelected(all)}>Select all in region</button><button className="text-action" onClick={()=>setSelected([])}>Clear</button></div>
       {region?.contexts?.map((c:any)=><button key={c.key} onClick={()=>setSelected(toggle(selected,c.key))} className={`${selected.includes(c.key)?"selected ":""}${c.fields_ready?"ready":c.errors?.length?"failed":""}`}><span>D{c.delay}</span><b>{c.universe}</b><small>{c.fields_ready?"datasets + fields ready":c.datasets_ready?"finishing fields":c.errors?.length?"retry available":"not synchronized"}</small><i>{selected.includes(c.key)?"selected":""}</i></button>)}
      </div>
      <footer className="catalog-runbar"><span>{selected.length} universe/delay scope{selected.length===1?"":"s"} selected in {region?.region}</span><button className="btn catalog-sync-primary" onClick={sync} disabled={busy||!selected.length}>{busy&&progress?.kind!=="catalog-global-category"?<><span className="spin"/> {progress?.message||"Synchronizing datasets and fields…"}</>:"Sync selected regional data"}</button></footer>
      <div className="catalog-plan">Regional sync is resumable. You may leave this screen; progress remains in the job menu and already-complete scopes are not downloaded again.</div>
     </main>
    </div>
   </section>

   <section className="catalog-method-card global">
    <header className="catalog-method-head"><div><span className="eyebrow">METHOD 2 · ACCOUNT-WIDE</span><h2>Global Category Catalog</h2><p>Use this when you want ACE to discover the account once, then fetch selected categories—or every category—across every region and universe where each category exists.</p></div><div className="catalog-how"><b>How to use</b><span>1. Discover categories on a fresh catalog</span><span>2. Choose Everything or Selected</span><span>3. Start the account-wide crawl</span><span>ACE processes category-by-category and resumes safely</span></div></header>
    <div className="catalog-global-sync redesigned">
     <div className="catalog-global-copy">
      <div className="catalog-global-stats">
       <span><b>{globalPreview?.regions??"–"}</b> regions</span><span><b>{globalPreview?.contexts??"–"}</b> valid scopes</span><span><b>{globalPreview?.known_category_count??"–"}</b> known categories</span><span><b>{globalPreview?.known_dataset_contexts??"–"}</b> known dataset/scopes</span><span><b>{globalPreview?.known_minimum_requests??"–"}</b> minimum known requests</span>
      </div>
      {knownCats.length?<div className="catalog-category-preview">{knownCats.map((x:any)=><span key={x.category}>{x.category} <i>{x.dataset_contexts}</i></span>)}{(globalPreview?.known_category_count||0)>knownCats.length?<span>+{globalPreview.known_category_count-knownCats.length} more</span>:null}</div>:null}
      <div className="catalog-global-warning"><b>Potentially long-running.</b> Exact request volume depends on your account. For missing regional catalogs, ACE first saves the complete dataset index so the region becomes usable, then limits field downloads to the chosen categories. The crawl is resumable, rate/session guarded, uses <b>{syncSpeed}</b> speed, and skips completed work.</div>
     </div>
     <div className="catalog-global-action">
      <div className="catalog-fetch-mode" role="group" aria-label="Global catalog fetch mode"><button className={globalMode==="all"?"active":""} disabled={busy} onClick={()=>setGlobalMode("all")}><b>Everything</b><small>Every discovered category</small></button><button className={globalMode==="selected"?"active":""} disabled={busy} onClick={()=>setGlobalMode("selected")}><b>Selected categories</b><small>Bootstrap missing region indexes, then fetch only these fields</small></button></div>
      {globalMode==="selected"?<div className="catalog-category-picker"><input value={categoryFilter} onChange={e=>setCategoryFilter(e.target.value)} placeholder="Filter categories…"/><div className="catalog-category-list">{filteredCategories.length?filteredCategories.map((x:any)=>{const name=String(x.category);const chosen=selectedCategories.includes(name);return <label key={name} className={chosen?"selected":""}><input type="checkbox" checked={chosen} onChange={()=>setSelectedCategories(toggle(selectedCategories,name))}/><span>{name}</span><i>{x.dataset_contexts}</i></label>}):<p>{knownCategories.length?"No matching categories.":"No categories are known locally yet. Use Discover categories first."}</p>}</div><div className="catalog-category-picker-foot"><span>{selectedCategories.length} selected</span><button className="text-action" onClick={()=>setSelectedCategories(knownCategories.map((x:any)=>String(x.category)))}>Select all known</button><button className="text-action" onClick={()=>setSelectedCategories([])}>Clear</button></div></div>:null}
      <button className="btn catalog-sync-primary" disabled={busy||!globalPreview?.contexts||(globalMode==="selected"&&!selectedCategories.length)} onClick={()=>startGlobal(false)}>{busy&&progress?.kind==="catalog-global-category"?<><span className="spin"/> {progress?.category?`Fetching ${progress.category}${progress?.workers>1?` · ${progress.workers} parallel`:""}…`:progress?.message||"Global sync running…"}</>:globalMode==="selected"?`Fetch ${selectedCategories.length||"selected"} categor${selectedCategories.length===1?"y":"ies"} everywhere`:"Fetch everything everywhere"}</button>
      <button className="btn ghost sm" disabled={busy||!globalPreview?.contexts} onClick={()=>startGlobal(true)}>Discover categories only</button>
      <small>{globalPreview?.scale?`${globalPreview.scale} crawl based on currently known local data`:"Previewing account scope…"}</small>
     </div>
    </div>
   </section>
  </div>

  {runs.some(x=>["paused","error","planned","incomplete"].includes(x.status))?<details className="catalog-history shared-history"><summary>Resume an interrupted catalog sync</summary>{runs.filter(x=>["paused","error","planned","incomplete"].includes(x.status)).map(x=><div key={x.id}><b>#{x.id} {x.scope?.global_category_sync?"global categories · ":"regional · "}{x.status}</b><span>{x.requests_used} requests completed</span><button className="text-action" disabled={busy} onClick={()=>resume(x.id)}>Resume</button></div>)}</details>:null}
 </div>;
}
