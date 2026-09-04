import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { NumberInput } from "../../lib/NumberInput";
import { usePersistentState } from "../../lib/persist";
import { useResearch } from "../../lib/store";
import { useToast } from "../../lib/toast";

const n = (x: any) => x == null ? "—" : (+x).toFixed(3);

export function GeneticOptimizer() {
  const R = useResearch(); const { toast, toastErr } = useToast();
  const [seeds, setSeeds] = usePersistentState("evolve:seeds", (R.pending || []).join("\n"));
  const [hypothesis, setHypothesis] = usePersistentState("evolve:hypothesis", localStorage.getItem("ace2:evolve:hypothesis") || "");
  const [pop, setPop] = usePersistentState("evolve:population", 12);
  const [gens, setGens] = usePersistentState("evolve:generations", 4);
  const [budget, setBudget] = usePersistentState("evolve:budget", 80);
  const [elite, setElite] = usePersistentState("evolve:elite", 4);
  const [maxOps, setMaxOps] = usePersistentState("evolve:maxops", 6);
  const [mutationRate, setMutationRate] = usePersistentState("evolve:mutation", .8);
  const [decay, setDecay] = usePersistentState("evolve:decay", 4);
  const [trunc, setTrunc] = usePersistentState("evolve:trunc", .08);
  const [econ, setEcon] = usePersistentState("evolve:econ", true);
  const [corr, setCorr] = usePersistentState("evolve:corr", false);
  const [walk, setWalk] = usePersistentState("evolve:walk", false);
  const [catalogPolicy, setCatalogPolicy] = usePersistentState("evolve:catalog-policy", "selected");
  const [catalogFields, setCatalogFields] = usePersistentState("evolve:catalog-fields", 40);
  const [alphaIds, setAlphaIds] = usePersistentState("evolve:alpha-ids", "");
  const [baselines, setBaselines] = usePersistentState<any[]>("evolve:baselines", []);
  const [unresolved, setUnresolved] = usePersistentState<string[]>("evolve:unresolved", []);
  const [direction, setDirection] = usePersistentState<any>("evolve:direction", null);
  const [assistBusy, setAssistBusy] = useState("");
  const [unis, setUnis] = usePersistentState<string[]>("evolve:unis", [R.ctx.universe]);
  const [selectedNeuts, setSelectedNeuts] = usePersistentState<string[]>("evolve:neuts", ["INDUSTRY"]);
  const [job, setJob] = usePersistentState("evolve:job", "");
  const [busy, setBusy] = useState(false); const [status, setStatus] = useState<any>(null);
  const [result, setResult] = usePersistentState<any>("evolve:result", null);
  const [history, setHistory] = useState<any[]>([]); const [detail, setDetail] = useState<any>(null);
  const selected = R.fields.filter((f) => R.selFields.includes(f.id));
  const allowedFields = useMemo(() => { const m = new Map(selected.map((f:any)=>[f.id,f])); baselines.flatMap((b:any)=>b.resolved_fields||[]).forEach((f:any)=>m.set(f.id,f)); return [...m.values()]; }, [selected,baselines]);
  const cats = useMemo(() => { const ds = Object.fromEntries(R.datasets.map((d) => [d.id, d])); const o: Record<string,string> = {};
    selected.forEach((f) => { const c = f.dataset_id && ds[f.dataset_id]?.category_id; if (c) o[f.id] = c; }); return o; }, [R.fields, R.selFields, R.datasets]);
  const neuts = [...new Set(R.options.filter((x) => x.instrument === R.ctx.instrument && x.region === R.ctx.region).flatMap((x) => x.neutralizations))];

  useEffect(() => { const p = (R.pending || []).join("\n"); if (p) setSeeds(p); loadRuns(); if (job) { setBusy(true); poll(job); } }, []);
  async function loadRuns() { const d = await api.get<any>("/evolve/runs"); if (!d.error) setHistory(d.runs || []); }
  async function waitJob(id:string){for(;;){const s:any=await api.get(`/evolve/jobs/${id}`);if(s.status!=="running"){if(s.status!=="done")throw new Error(s.error||s.status);return s.result}await new Promise(r=>setTimeout(r,1000))}}
  async function importIds(ids?:string[]){const list=ids||alphaIds.split(/[\s,]+/).filter(Boolean);if(!list.length)return toast("Enter at least one BRAIN alpha ID.","warn");setAssistBusy("import");try{const start=await api.post<any>("/evolve/seeds/import",{alpha_ids:list,fields:selected,instrument:R.ctx.instrument,region:R.ctx.region,delay:R.ctx.delay,universe:R.ctx.universe});if(start.error)throw new Error(start.error);const d=await waitJob(start.job_id);setBaselines(d.sources||[]);setUnresolved(d.unresolved_fields||[]);setSeeds([...seeds.split("\n").filter(Boolean),...(d.expressions||[])].filter((x,i,a)=>a.indexOf(x)===i).join("\n"));toast(`Imported ${d.sources?.length||0} BRAIN alpha seed(s).`,"ok")}catch(e:any){toastErr(e.message)}finally{setAssistBusy("")}}
  async function loadAvailable(){const d=await api.get<any>("/evolve/seeds/available?limit=30");if(d.error)return toastErr(d.error);const ids=(d.alphas||[]).map((x:any)=>x.alpha_id);setAlphaIds(ids.join("\n"));toast(`${ids.length} locally known BRAIN alpha IDs loaded.`,ids.length?"ok":"warn")}
  async function suggest(){const expressions=seeds.split("\n").map(x=>x.trim()).filter(Boolean);if(!expressions.length||!allowedFields.length)return toast("Add seeds and select fields first.","warn");setAssistBusy("direction");try{const start=await api.post<any>("/evolve/direction",{hypothesis,expressions,fields:allowedFields,categories:cats,instrument:R.ctx.instrument,region:R.ctx.region,delay:R.ctx.delay,universes:unis,baselines});if(start.error)throw new Error(start.error);const d=await waitJob(start.job_id);setDirection(d);if(d.hypothesis)setHypothesis(d.hypothesis);setPop(d.population_size||pop);setGens(d.generations||gens);setMaxOps(d.max_operators||maxOps);setMutationRate(d.mutation_rate||mutationRate);toast(`Evolution direction prepared via ${d.provider}.`,"ok")}catch(e:any){toastErr(e.message)}finally{setAssistBusy("")}}
  async function poll(id: string) { let s: any = {}; for (;;) { s = await api.get(`/evolve/jobs/${id}`); setStatus(s); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    setBusy(false); setJob(""); if (s.status !== "done") return toastErr(s.error || s.status); setResult(s.result); await loadRuns(); toast(`${s.result.evaluations} variants evaluated; ${s.result.pareto_survivors?.length || 0} survivors.`, "ok"); }
  async function run() {
    const expressions = seeds.split("\n").map((x) => x.trim()).filter(Boolean);
    if (!expressions.length) return toast("Add validated seed expressions.", "warn");
    if (!hypothesis.trim()) return toast("State the hypothesis that evolution must preserve.", "warn");
    if (!allowedFields.length) return toast("Select allowed datafields in Data Explorer first.", "warn");
    if (unresolved.length) return toast(`Resolve these imported fields in Data Explorer before running: ${unresolved.join(", ")}`, "warn");
    if (!unis.length || !selectedNeuts.length) return toast("Select a universe and neutralization.", "warn");
    if (budget < pop * unis.length * selectedNeuts.length) return toast("The simulation budget must cover one complete population across the chosen configurations.", "warn");
    setBusy(true); setResult(null); const start = await api.post<any>("/evolve/run", { expressions, hypothesis,
      fields: allowedFields.map((f:any) => ({ id: f.id, type: f.type, description: f.description, dataset_id: f.dataset_id, category:f.category })), categories: cats,
      region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument, universes: unis,
      neutralizations: selectedNeuts, population_size: pop,
      generations: gens, max_evaluations: budget, elite_size: elite, max_operators: maxOps, decay, truncation: trunc,
      mutation_rate: mutationRate, concurrency: 3, economic_review: econ, correlation_checks: corr, final_walk_forward: walk,
      catalog_policy: catalogPolicy, max_catalog_fields: catalogFields, direction:direction||{}, baselines });
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "Could not start optimizer."); }
    setJob(start.job_id); poll(start.job_id);
  }
  async function openRun(id: number) { const d = await api.get<any>(`/evolve/runs/${id}`); if (!d.error) setDetail(d); }
  const survivors = result?.pareto_survivors || [];
  return <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
    <div className="panel" style={{ padding: 14 }}><div className="dx-head"><div><b>Evolution Lab</b><div className="mut" style={{fontSize:11}}>Bounded expression search with an auditable family tree</div></div><span className="badge ok" style={{marginLeft:"auto"}}>LLM optional</span></div>
      <div className="panel-scroll">
        <div className="panel" style={{padding:10,background:"var(--surface-2)",marginBottom:10}}><b>How to run an evolution study</b><div className="form-grid cols-3" style={{marginTop:7}}><div><span className="badge">1</span><div className="mut">Select fields in Data Explorer or import a BRAIN alpha.</div></div><div><span className="badge">2</span><div className="mut">State the fixed thesis. “Suggest once” can prepare boundaries, but is optional.</div></div><div><span className="badge">3</span><div className="mut">Set a hard budget, evolve, then send Pareto survivors to Simulation.</div></div></div></div>
        <details open><summary style={{cursor:"pointer",fontWeight:650}}>Seed source · expressions or BRAIN alpha IDs</summary><div className="form-grid cols-2" style={{marginTop:8}}><label className="fld"><span>BRAIN IDs · simulated or submitted</span><textarea value={alphaIds} onChange={(e)=>setAlphaIds(e.target.value)} style={{minHeight:72}} placeholder="One alpha ID per line"/></label><div><div className="mut" style={{fontSize:11,marginBottom:7}}>The alpha remains an immutable baseline. Its code, settings, metrics and catalog-resolved fields are imported from your BRAIN account.</div><button className="btn sm" disabled={!!assistBusy} onClick={()=>importIds()}>{assistBusy==="import"?<span className="spin"/>:"Fetch alpha seeds"}</button><button className="btn ghost sm" disabled={!!assistBusy} onClick={loadAvailable} style={{marginLeft:6}}>Use locally known IDs</button></div></div>{baselines.map((b:any)=><div className="panel" style={{padding:8,marginTop:6}} key={b.alpha_id}><b>{b.alpha_id}</b> <span className="mut">{b.settings?.region||""} D{b.settings?.delay??"?"} · {b.fields?.length||0} fields</span><code style={{display:"block",wordBreak:"break-all",marginTop:4}}>{b.expression}</code></div>)}{unresolved.length?<div className="badge bad" style={{marginTop:6}}>Fetch/select unresolved fields before evolution: {unresolved.join(", ")}</div>:null}</details>
        <label className="fld"><span>Fixed economic hypothesis</span><textarea value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} style={{ minHeight: 70 }} placeholder="Mechanism, expected sign, horizon and falsification condition…" /></label>
        <label className="fld" style={{ marginTop: 10 }}><span>Validated seed expressions · one per line</span><textarea value={seeds} onChange={(e) => setSeeds(e.target.value)} style={{ minHeight: 110 }} /></label>
        <div className="mut" style={{ fontSize: 11, margin: "6px 0 10px" }}>{selected.length} allowed fields · {R.ctx.region} D{R.ctx.delay} · {R.ctx.universe}. Mutations outside this field set are rejected.</div>
        <div className="panel" style={{padding:10,marginBottom:9}}><div className="dx-head"><b>Optional research direction assistant</b><button className="btn ghost sm" disabled={!!assistBusy} onClick={suggest}>{assistBusy==="direction"?<><span className="spin"/> Designing…</>:"Suggest once with LLM"}</button></div><div className="mut" style={{fontSize:11}}>You can run entirely without an LLM by entering the thesis and settings yourself. This one request only proposes boundaries; deterministic code performs the evolutionary search.</div>{direction?<div style={{marginTop:6}}><b>{direction.objective}</b><div className="dx-filters wrap"><span className="badge">{direction.allowed_mutations?.join(", ")}</span><span className="badge">windows {direction.windows?.join(", ")}</span><span className="badge">{direction.provider}</span></div><div className="mut">{direction.rationale}</div><button className="btn ghost sm" onClick={()=>setDirection(null)} style={{marginTop:5}}>Use manual settings instead</button></div>:null}</div>
        <div className="form-grid cols-2"><label className="fld"><span>Local catalog field policy</span><select value={catalogPolicy} onChange={(e)=>setCatalogPolicy(e.target.value)}><option value="selected">Selected fields only</option><option value="same_dataset">Related fields in selected datasets</option><option value="semantic">Semantically related fields</option><option value="underexplored">Underexplored related fields</option></select></label><label className="fld"><span>Maximum catalog additions</span><NumberInput min={1} max={300} fallback={40} value={catalogFields} onChange={setCatalogFields}/></label></div>
        <label className="fld"><span>Robustness universes</span><div className="dx-filters wrap">{R.universes(R.ctx.instrument, R.ctx.region, R.ctx.delay).map((u) => <span key={u} className={"pill" + (unis.includes(u) ? " on" : "")} onClick={() => setUnis(unis.includes(u) ? unis.filter((x) => x !== u) : [...unis, u])}>{u}</span>)}</div></label>
        <label className="fld" style={{ marginTop: 8 }}><span>Neutralizations</span><div className="dx-filters wrap">{neuts.map((v) => <span key={v} className={"pill" + (selectedNeuts.includes(v) ? " on" : "")} onClick={() => setSelectedNeuts(selectedNeuts.includes(v) ? selectedNeuts.filter((x) => x !== v) : [...selectedNeuts, v])}>{v}</span>)}</div></label>
        <div className="form-grid cols-3">
          <label className="fld"><span>Population</span><NumberInput min={4} max={40} fallback={12} value={pop} onChange={setPop} /></label>
          <label className="fld"><span>Generations</span><NumberInput min={1} max={20} fallback={4} value={gens} onChange={setGens} /></label>
          <label className="fld"><span>Hard eval budget</span><NumberInput min={4} max={400} fallback={80} value={budget} onChange={setBudget} /></label>
          <label className="fld"><span>Pareto survivors</span><NumberInput min={2} max={12} fallback={4} value={elite} onChange={setElite} /></label>
          <label className="fld"><span>Max operators</span><NumberInput min={1} max={20} fallback={6} value={maxOps} onChange={setMaxOps} /></label>
          <label className="fld"><span>Decay</span><NumberInput min={0} max={100} fallback={4} value={decay} onChange={setDecay} /></label>
          <label className="fld"><span>Truncation</span><input type="number" min="0" max="1" step="0.01" value={trunc} onChange={(e) => setTrunc(+e.target.value)} /></label>
          <label className="fld"><span>Mutation rate</span><input type="number" min="0.05" max="1" step="0.05" value={mutationRate} onChange={(e) => setMutationRate(+e.target.value)} /></label>
        </div>
        <div className="dx-filters" style={{ marginTop: 10 }}><span className={"pill" + (econ ? " on" : "")} onClick={() => setEcon((v) => !v)}>Economic pre-screen{econ ? " ✓" : ""}</span>
          <span className={"pill" + (corr ? " on" : "")} onClick={() => setCorr((v) => !v)} title="Adds BRAIN self/production checks to Pareto selection and uses more time">Correlation objectives{corr ? " ✓" : ""}</span>
          <span className={"pill" + (walk ? " on" : "")} onClick={() => setWalk((v) => !v)} title="Only runs when delay 0 and 1 both exist and all fields exist at both delays">Final D0/D1 check{walk ? " ✓" : ""}</span></div>
        <button className="btn" onClick={run} disabled={busy} style={{ width: "100%", marginTop: 12 }}>{busy ? <><span className="spin" /> {status?.message || "Evolving…"} ({status?.done || 0}/{status?.total || budget})</> : "Evolve within protocol"}</button>
        {busy ? <button className="btn ghost sm" onClick={() => api.post(`/evolve/jobs/${job}/cancel`)} style={{ marginTop: 6 }}>Stop after current batch</button> : null}
        <div className="dx-head" style={{ marginTop: 14 }}><b>Run history</b></div>{history.slice(0, 10).map((x) => <button key={x.id} className="btn ghost sm" onClick={() => openRun(x.id)} style={{ margin: "3px 5px 3px 0" }}>#{x.id} · {x.status}</button>)}
      </div>
    </div>
    <div className="panel" style={{ padding: 14 }}><div className="dx-head"><b>Pareto survivors</b><span className="mut">performance · risk · stability · novelty · simplicity</span>
      {survivors.length ? <button className="btn sm" style={{ marginLeft: "auto" }} onClick={() => R.setPending(survivors.map((x: any) => x.expression))}>Keep {survivors.length} for Simulation</button> : null}</div>
      <div className="panel-scroll">{!survivors.length ? <div className="empty">Start from valid Alpha Lab or Template Studio expressions. Every individual records its parent, mutation, generation, metrics and survival decision.</div> : survivors.map((x: any) => <div className="panel" key={x.expression} style={{ padding: 10, marginBottom: 8 }}>
        <div><b>Rank {x.pareto_rank + 1}</b> <span className="badge ok">score {n(x.selection_score)}</span></div><code style={{ display: "block", margin: "6px 0", wordBreak: "break-all" }}>{x.expression}</code>
        <div className="dx-filters"><span className="badge">Sharpe {n(x.sharpe)}</span><span className="badge">Fitness {n(x.fitness)}</span><span className="badge">Turn {n(x.turnover)}</span><span className="badge">Corr {n(x.correlation)}</span><span className="badge">Stability {n(x.stability)}</span><span className="badge">Ops {x.complexity}</span></div>
        {x.baseline?<div className="mut" style={{fontSize:11}}>vs {x.baseline.alpha_id}: Δ Sharpe {n(x.baseline_delta?.sharpe)} · Δ Fitness {n(x.baseline_delta?.fitness)} · Δ Turnover {n(x.baseline_delta?.turnover)}</div>:null}
        <div className="mut" style={{ fontSize: 11 }}>{x.mutation}{x.parent ? ` · parent: ${x.parent}` : ""}</div></div>)}
        {result?.robustness ? <pre style={{ whiteSpace: "pre-wrap", fontSize: 11 }}>{JSON.stringify(result.robustness, null, 2)}</pre> : null}
        {detail ? <details open><summary>Genealogy for run #{detail.id}</summary>{detail.individuals?.map((x: any, i: number) => <div key={i} style={{ borderBottom: "1px solid var(--line)", padding: 6, fontSize: 11 }}><b>G{x.generation + 1} · P{x.pareto_rank + 1}{x.survived ? " · survived" : ""}</b> · {x.mutation}<br/><code>{x.expression}</code></div>)}</details> : null}
      </div>
    </div>
  </div>;
}
