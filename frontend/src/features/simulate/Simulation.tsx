import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { usePersistentState } from "../../lib/persist";
import { NumberInput } from "../../lib/NumberInput";
import { AlphaCell } from "../../lib/AlphaCell";
import { useToast } from "../../lib/toast";

const num = (v: any) => (v == null ? "—" : (+v).toFixed(3));
type TransferConfig={universes:string[];neutralizations:string[]};

// Simulation + the success gate. Alphas run across the chosen universes/neutralizations;
// each is judged against every gate metric (delay 0 is strict on Sharpe/Fitness). Tags are
// the user's own. Correlations require the (optional) submission check.
//
// All configuration is persisted, so leaving the screen and returning (or a full reload)
// keeps every setting — it never resets to the data-fetch context. A running job is
// reconnected on mount so its live progress reappears instead of vanishing.
export function Simulation() {
  const R = useResearch();
  const { toast, toastErr } = useToast();

  const [expr, setExpr] = usePersistentState("sim:expr", (R.pending || []).join("\n"));
  const [unis, setUnis] = usePersistentState<string[]>("sim:unis", [R.ctx.universe]);
  const [neuts, setNeuts] = usePersistentState<string[]>("sim:neuts", ["INDUSTRY"]);
  const [decay, setDecay] = usePersistentState("sim:decay", 4);
  const [trunc, setTrunc] = usePersistentState("sim:trunc", 0.08);
  const [conc, setConc] = usePersistentState("sim:conc", 3);
  const [multi, setMulti] = usePersistentState("sim:multi", 10);
  const [resourceProfile, setResourceProfile] = usePersistentState<"custom"|"economy"|"balanced"|"aggressive">("sim:resource-profile", "custom");
  const [adaptiveOrchestration, setAdaptiveOrchestration] = usePersistentState("sim:adaptive-orchestration", true);
  const [testPeriod, setTestPeriod] = usePersistentState("sim:testperiod:v3", "P3Y0M0D");
  const [gate, setGate] = usePersistentState("sim:gate", { sharpe: 1.58, fitness: 1.0, max_turnover: 0.7, max_corr: 0.7 });
  const [winAbove, setWinAbove] = usePersistentState("sim:winabove", 2.0);
  const [checkSub, setCheckSub] = usePersistentState("sim:checksub", false);
  // Exact simulation-cache policy is explicit: fresh BRAIN work, reuse exact hits + simulate misses,
  // or cache-only inspection with zero BRAIN calls.
  const [cachePolicy, setCachePolicy] = usePersistentState<"fresh"|"prefer_cache"|"cache_only">("sim:cache-policy", "fresh");
  const [rangeFrom, setRangeFrom] = usePersistentState("sim:rangefrom-zero-based", 0);
  const [rangeTo, setRangeTo] = usePersistentState("sim:rangeto", 0);   // 0 = to the end
  const [rnd, setRnd] = usePersistentState("sim:rnd", false);           // randomize configs before range
  // engine settings — every one is toggleable and persisted
  const [pasteur, setPasteur] = usePersistentState("sim:pasteur", "ON");
  const [nanH, setNanH] = usePersistentState("sim:nan", "OFF");
  const [maxTrade, setMaxTrade] = usePersistentState("sim:maxtrade", "OFF");
  // tags live in Settings' localStorage keys (shared). Read on mount (picks up Settings edits when
  // navigating here) and written back on change, so Settings and Simulation stay in sync and the
  // saved tag is always what's applied on simulate.
  const [tag, setTag] = useState(() => localStorage.getItem("ace2-tag") || "");
  const [winnerTag, setWinnerTag] = useState(() => localStorage.getItem("ace2-winnertag") || "");
  useEffect(() => { localStorage.setItem("ace2-tag", tag); }, [tag]);
  useEffect(() => { localStorage.setItem("ace2-winnertag", winnerTag); }, [winnerTag]);

  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<{ done: number; total: number; msg: string; batchTotal?:number; batchComplete?:number; batchActive?:number; batchQueued?:number; batchFailed?:number; longestActive?:number; inflightConfigs?:number; queuedConfigs?:number; workerTotal?:number; workerActive?:number; configsSucceeded?:number; configsFailed?:number; configsRetried?:number; configsRecovered?:number; throughput?:number; avgBatchSeconds?:number; effectiveBatchSize?:number; effectiveConcurrency?:number; resourceProfile?:string; throttleEvents?:number; waveCount?:number } | null>(null);
  const [res, setRes] = usePersistentState<any | null>("sim:res", null);
  const [jobId, setJobId] = usePersistentState<string>("sim:job", "");
  const [estimate,setEstimate]=useState<any>(null);
  const transferStudy=R.transferStudy;
  const [transferChoices,setTransferChoices]=useState<Record<string,TransferConfig>>({});
  const [transferOptions,setTransferOptions]=useState<any[]>([]);
  const [transferSheetOpen,setTransferSheetOpen]=useState(false);
  const jobRef = useRef<string>(jobId);
  jobRef.current = jobId;

  const universes: string[] = R.universes(R.ctx.instrument, R.ctx.region, R.ctx.delay) as string[];
  const neutOpts = useMemo<string[]>(() => {
    const recs = (R.options || []).filter((o) => o.instrument === R.ctx.instrument && o.region === R.ctx.region);
    return [...new Set<string>(recs.flatMap((o) => (o.neutralizations || []).map(String)))];
  }, [R.options, R.ctx]);
  useEffect(()=>{if(transferStudy)api.get<any>("/regions/info").then(d=>setTransferOptions(d.options||[]))},[transferStudy?.id]);
  const optionRecords=useMemo(()=>{const merged=new Map<string,any>();for(const raw of [...R.options,...transferOptions]){const instrument=String(raw.instrument||"").trim().toUpperCase(),region=String(raw.region||"").trim().toUpperCase(),delay=Number(raw.delay),key=`${instrument}|${region}|${delay}`,old=merged.get(key)||{instrument,region,delay,universes:[],neutralizations:[]};merged.set(key,{...old,universes:[...new Set([...(old.universes||[]),...(raw.universes||[])])],neutralizations:[...new Set([...(old.neutralizations||[]),...(raw.neutralizations||[])])]})}return[...merged.values()]},[R.options,transferOptions]);
  const transferKey=(region:string,delay:number)=>`${region}|${delay}`;
  const contextUniverses=(region:string,delay:number):string[]=>[...new Set<string>(optionRecords.filter(o=>o.instrument===String(transferStudy?.instrument||R.ctx.instrument).trim().toUpperCase()&&o.region===String(region).trim().toUpperCase()&&Number(o.delay)===delay).flatMap(o=>(o.universes||[]).map(String)))];
  const contextNeuts=(region:string,delay:number):string[]=>[...new Set<string>(optionRecords.filter(o=>o.instrument===String(transferStudy?.instrument||R.ctx.instrument).trim().toUpperCase()&&o.region===String(region).trim().toUpperCase()&&Number(o.delay)===delay).flatMap(o=>(o.neutralizations||[]).map(String)))];
  useEffect(()=>{if(!transferStudy||!optionRecords.length)return;let stored:Record<string,TransferConfig>={};try{stored=JSON.parse(localStorage.getItem(`ace2-transfer-sim:${transferStudy.id}`)||"{}")}catch{}const next:Record<string,TransferConfig>={};for(const ctx of transferStudy.contexts){const key=transferKey(ctx.region,ctx.delay),availableU=contextUniverses(ctx.region,ctx.delay),availableN=contextNeuts(ctx.region,ctx.delay),old=stored[key];const universes=(old?.universes||[ctx.universe]).filter(x=>availableU.includes(x));const neutralizations=(old?.neutralizations||ctx.neutralizations||[]).filter(x=>availableN.includes(x));next[key]={universes:universes.length?universes:[availableU.includes(ctx.universe)?ctx.universe:availableU[0]].filter(Boolean),neutralizations:neutralizations.length?neutralizations:[availableN.includes("INDUSTRY")?"INDUSTRY":availableN[0]].filter(Boolean)}}setTransferChoices(next)},[transferStudy?.id,optionRecords.length]);
  useEffect(()=>{if(transferStudy&&Object.keys(transferChoices).length)localStorage.setItem(`ace2-transfer-sim:${transferStudy.id}`,JSON.stringify(transferChoices))},[transferStudy?.id,transferChoices]);
  const toggleTransfer=(ctxKey:string,kind:keyof TransferConfig,value:string)=>setTransferChoices(prev=>{const row=prev[ctxKey]||{universes:[],neutralizations:[]},current=row[kind],next=current.includes(value)?current.filter(x=>x!==value):[...current,value];return{...prev,[ctxKey]:{...row,[kind]:next}}});
  const transferSettings=transferStudy?.contexts.map(ctx=>({region:ctx.region,delay:ctx.delay,...(transferChoices[transferKey(ctx.region,ctx.delay)]||{universes:[ctx.universe],neutralizations:ctx.neutralizations||[]})}))||[];

  // Gate defaults follow delay (2.69/1.5 at delay 0) — but only re-fetch when the delay
  // actually CHANGES, so a persisted custom gate isn't clobbered on every mount.
  const gateDelay = useRef<number | null>(null);
  useEffect(() => {
    if (gateDelay.current === R.ctx.delay) return;
    gateDelay.current = R.ctx.delay;
    api.get<any>(`/simulate/gate?delay=${R.ctx.delay}`).then((g) =>
      setGate({ sharpe: g.sharpe, fitness: g.fitness, max_turnover: g.max_turnover, max_corr: g.max_corr }));
  }, [R.ctx.delay]);

  // Apply a handoff from Template Studio / Generation ONLY when it actually changes — never
  // re-overwrite the user's edits on a plain remount.
  const lastPending = useRef<string>("");
  useEffect(() => {
    const key = (R.pending || []).join("\n");
    if (key && key !== lastPending.current) { lastPending.current = key; setExpr(key); }
  }, [R.pending]);

  // Keep chosen universes valid for the current region without wiping the user's selection:
  // drop any that no longer exist; if none remain, fall back to the context universe.
  useEffect(() => {
    setUnis((prev) => {
      const keep = prev.filter((u) => universes.includes(u));
      return keep.length ? keep : [universes.includes(R.ctx.universe) ? R.ctx.universe : (universes[0] || "TOP3000")];
    });
  }, [R.ctx.region]);

  // Same for neutralizations: a persisted choice like COUNTRY carries over when you switch to a
  // region that doesn't offer it (e.g. USA), and BRAIN then rejects the whole batch with a 400.
  // Drop any neutralization not offered by the current region/instrument so it can NEVER be sent.
  useEffect(() => {
    if (!neutOpts.length) return;                 // options not loaded yet — don't wipe the choice
    setNeuts((prev) => {
      const keep = prev.filter((n) => neutOpts.includes(n));
      return keep.length ? keep : [neutOpts.includes("INDUSTRY") ? "INDUSTRY" : neutOpts[0]];
    });
  }, [neutOpts]);

  // Reconnect to a job that's still running (survives navigation + reload).
  useEffect(() => {
    if (jobId) { setBusy(true); poll(jobId); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = (arr: string[], v: string, set: (x: string[]) => void) =>
    set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const flip = (v: string, on: string, off: string) => (v === on ? off : on);

  const allExprs = expr.split("\n").map((s) => s.trim()).filter(Boolean);
  const exprs = allExprs;   // range now applies at the CONFIG level (backend), not to expressions
  const transferConfigCount = transferSettings.reduce((sum,x)=>sum+x.universes.length*x.neutralizations.length,0);
  const totalConfigs = allExprs.length * Math.max(1, transferStudy?transferConfigCount:unis.length*Math.max(1,neuts.length));
  const previousTotal=useRef(0);
  useEffect(()=>{const before=previousTotal.current;if(totalConfigs>0&&(rangeTo<=0||rangeTo===before))setRangeTo(totalConfigs);previousTotal.current=totalConfigs},[totalConfigs]);

  // A run stopped by the session guard (expired overnight) can be resumed after login: the same
  // request is re-sent preferring exact cached results, so finished configurations are not re-run.
  const [paused, setPaused] = usePersistentState<{ at: number; endpoint: string; payload: any; results: number } | null>("sim:paused", null);
  async function resumePaused() {
    if (!paused) return;
    const payload = paused.endpoint === "/simulate/run" ? { ...paused.payload, cache_policy: "prefer_cache" } : paused.payload;
    setBusy(true); setRes(null); setProg({ done: 0, total: 0, msg: "resuming…" });
    const start = await api.post<{ job_id: string; error?: string }>(paused.endpoint, payload);
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "Could not resume."); }
    rememberRun({ endpoint: paused.endpoint, payload: paused.payload });
    setPaused(null); setJobId(start.job_id); jobRef.current = start.job_id;
    window.dispatchEvent(new CustomEvent("ace-job-started", { detail: start.job_id }));
    poll(start.job_id);
  }
  // Persisted so a run that pauses while the workspace is signed out can still be resumed after login.
  const lastRun = useRef<{ endpoint: string; payload: any } | null>((() => { try { return JSON.parse(localStorage.getItem("ace2:sim:last-run") || "null"); } catch { return null; } })());
  const rememberRun = (run: { endpoint: string; payload: any }) => { lastRun.current = run; try { localStorage.setItem("ace2:sim:last-run", JSON.stringify(run)); } catch { /* optional */ } };

  async function poll(id: string) {
    let s: any = {};
    for (; ;) {
      s = await api.get(`/simulate/jobs/${id}`);
      if (s.error && s.status === undefined) break;   // job gone (e.g. backend restarted)
      if (s.total || s.done || s.message) setProg({
        done: s.done || 0, total: s.total || 0, msg: s.message || "working…",
        batchTotal:s.batch_total, batchComplete:s.batch_complete, batchActive:s.batch_active,
        batchQueued:s.batch_queued, batchFailed:s.batch_failed, longestActive:s.longest_active_seconds,
        inflightConfigs:s.inflight_configs, queuedConfigs:s.queued_configs,
        workerTotal:s.worker_total, workerActive:s.worker_active, configsSucceeded:s.configs_succeeded,
        configsFailed:s.configs_failed, configsRetried:s.configs_retried, configsRecovered:s.configs_recovered,
        throughput:s.throughput_per_min, avgBatchSeconds:s.avg_batch_seconds,
        effectiveBatchSize:s.effective_batch_size, effectiveConcurrency:s.effective_concurrency,
        resourceProfile:s.resource_profile, throttleEvents:s.throttle_events, waveCount:s.wave_count,
      });
      if (s.status !== "running") break;
      await new Promise((r) => setTimeout(r, 1400));
    }
    setBusy(false); setProg(null); setJobId("");
    if (s.status === "error") return toastErr(s.error);
    if (!s.result) return;   // job vanished; nothing to show
    setRes(s.result);
    if (autoEvolve && !transferStudy) {
      const winners = [...new Set((s.result.results || []).filter((r: any) => r.passed).map((r: any) => String(r.expr || "")).filter(Boolean))] as string[];
      if (winners.length) { R.setEvolutionPending(winners); toast(`${winners.length} passing alpha${winners.length === 1 ? "" : "s"} queued for Evolution variants.`, "ok"); }
    }
    if (s.result.stopped_reason === "session" && lastRun.current) {
      setPaused({ at: Number(s.result.stopped_at || Date.now() / 1000), ...lastRun.current, results: Number(s.result.completed_results ?? (s.result.results || []).length) });
      toastErr("Simulation paused: the BRAIN session expired. Log in, then press Resume — finished configurations are kept.");
    }
    const fresh=Number(s.result.fresh_simulated ?? s.result.simulated ?? 0), reused=Number(s.result.reused ?? 0), coalesced=Number(s.result.coalesced ?? 0), misses=Number(s.result.cache_misses ?? 0);
    const detail=`${fresh} fresh BRAIN simulation${fresh===1?"":"s"}${reused?` · ${reused} reused`:""}${coalesced?` · ${coalesced} joined`:""}${misses?` · ${misses} cache miss${misses===1?"":"es"}`:""}`;
    if (s.result.passed) toast(`${s.result.passed} passed · ${detail}.`, "ok");
    else toast(`${detail} · none passed the gate yet.`, "warn");
  }

  // Staged mode: ACE screens each expression on the configuration with the best track record in
  // your history, then broadens only promising ones (and tests strong negatives negated).
  const [simMode, setSimMode] = usePersistentState<"manual" | "staged">("sim:mode", "manual");
  const [stagedBudget, setStagedBudget] = usePersistentState("sim:staged-budget", 0);
  const [stagedBroaden, setStagedBroaden] = usePersistentState("sim:staged-broaden", 2);
  const [stagedBar, setStagedBar] = usePersistentState("sim:staged-bar", 1.0);
  const [stagedPlan, setStagedPlan] = useState<any | null>(null);
  // Auto follow-up: passing alphas get a test-period check in the same job, and can be queued for Evolution.
  const [followUp, setFollowUp] = usePersistentState("sim:follow-up", true);
  const [followUpMax, setFollowUpMax] = usePersistentState("sim:follow-up-max", 10);
  const [autoEvolve, setAutoEvolve] = usePersistentState("sim:auto-evolve", false);
  const followUpParams = () => (followUp ? { follow_up_test_period: "P3Y0M0D", follow_up_max: followUpMax } : {});
  const stagedParams = () => ({ budget: stagedBudget, broaden: stagedBroaden, bar_sharpe: stagedBar, bar_fitness: .7, test_negations: true });
  async function previewStaged() {
    if (!exprs.length) return toast("Add expressions first.", "warn");
    const d = await api.post<any>("/simulate/staged/plan", { expressions: exprs, region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument,
      universes: unis, neutralizations: neuts, ...stagedParams() });
    if (d.error) return toastErr(d.error);
    setStagedPlan(d);
  }

  // Results ranked by absolute strength: a strongly negative alpha is a candidate after negation,
  // so it belongs next to strong positive ones rather than at the bottom.
  const [resultSort, setResultSort] = usePersistentState<"strength" | "passed" | "run">("sim:result-sort", "strength");
  const strength = (r: any) => Math.abs(Number(r.sharpe) || 0) * 10 + Math.abs(Number(r.fitness) || 0);
  const sortedResults = (() => {
    const rows = [...(res?.results || [])];
    if (resultSort === "strength") rows.sort((a, b) => strength(b) - strength(a));
    else if (resultSort === "passed") rows.sort((a, b) => Number(!!b.passed) - Number(!!a.passed) || strength(b) - strength(a));
    return rows;
  })();
  const negate = (expr: string) => `-(${expr})`;

  function retryFailed() {
    const failed = [...new Set((res?.results || []).filter((r: any) => !r.passed).map((r: any) => String(r.expr || "")).filter(Boolean))] as string[];
    if (!failed.length) return toast("No failed configs to retry.", "warn");
    setExpr(failed.join("\n"));
    run(failed);
  }
  async function estimateRun(){if(!exprs.length)return toast("Add expressions first.","warn");if(transferStudy&&transferSettings.some(x=>!x.universes.length||!x.neutralizations.length))return toast("Select at least one universe and neutralization for every transfer context.","warn");const path=transferStudy?"/simulate/transfer/estimate":"/simulate/estimate";const payload=transferStudy?{study_id:transferStudy.id,expressions:exprs,context_settings:transferSettings,neutralizations:neuts,decay,truncation:trunc,test_period:testPeriod,concurrency:conc,limit_of_multi:multi}:{expressions:exprs,region:R.ctx.region,delay:R.ctx.delay,instrument:R.ctx.instrument,universes:unis,neutralizations:neuts,decay,truncation:trunc,test_period:testPeriod,concurrency:conc,limit_of_multi:multi,resource_profile:resourceProfile,adaptive_orchestration:adaptiveOrchestration};const d=await api.post<any>(path,payload);if(d.error)return toastErr(d.error);setEstimate(d)}

  async function run(override?: string[]) {
    const list = override && override.length ? override : exprs;
    if (!list.length) return toast("Add expressions (from Generation, or paste).", "warn");
    if (!transferStudy&&(!unis.length || !neuts.length)) return toast("Pick at least one universe and neutralization.", "warn");
    if (transferStudy&&transferSettings.some(x=>!x.universes.length||!x.neutralizations.length)) return toast("Pick at least one universe and neutralization for every transfer context.","warn");
    // Quota estimate: configs = expr × universes × neutralizations, then the config range/randomize.
    const total = list.length * Math.max(1,transferStudy?transferConfigCount:unis.length*neuts.length);
    const eff = Math.max(0, Math.min(rangeTo > 0 ? rangeTo : total, total) - Math.max(0, rangeFrom));
    if(!eff)return toast("The config range is empty. Set To above From.","warn");
    if (eff > 300 && !window.confirm(`This will run about ${eff} simulations (of ${total} configs${rnd ? ", randomized" : ""}). That can take a while and use BRAIN quota. Continue?`)) return;
    localStorage.setItem("ace2-tag", tag); localStorage.setItem("ace2-winnertag", winnerTag);
    setBusy(true); setRes(null); setProg({ done: 0, total: 0, msg: "starting…" });
    const staged = simMode === "staged" && !transferStudy;
    const endpoint=transferStudy?"/simulate/transfer/run":staged?"/simulate/staged/run":"/simulate/run";
    const payload=transferStudy?{study_id:transferStudy.id,expressions:list,context_settings:transferSettings,neutralizations:neuts,decay,truncation:trunc,test_period:testPeriod,concurrency:conc,limit_of_multi:multi,randomize:rnd,range_from:rangeFrom,range_to:rangeTo,pasteurization:pasteur,nan_handling:nanH,max_trade:maxTrade,unit_handling:"VERIFY",min_sharpe:gate.sharpe,min_fitness:gate.fitness,max_turnover:gate.max_turnover,max_corr:gate.max_corr,tag,winner_tag:winnerTag,check_submission:checkSub}:{expressions:list,region:R.ctx.region,delay:R.ctx.delay,instrument:R.ctx.instrument,universes:unis,neutralizations:neuts,decay,truncation:trunc,test_period:testPeriod,concurrency:conc,limit_of_multi:multi,randomize:rnd,range_from:rangeFrom,range_to:rangeTo,pasteurization:pasteur,nan_handling:nanH,max_trade:maxTrade,unit_handling:"VERIFY",min_sharpe:gate.sharpe,min_fitness:gate.fitness,max_turnover:gate.max_turnover,max_corr:gate.max_corr,tag,winner_tag:winnerTag,tag_winners_above:winAbove,check_submission:checkSub,cache_policy:cachePolicy,resource_profile:resourceProfile,adaptive_orchestration:adaptiveOrchestration};
    const body = transferStudy ? payload : { ...payload, ...followUpParams(), ...(staged ? stagedParams() : {}) };
    const start = await api.post<{ job_id: string; error?: string }>(endpoint,body);
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "Could not start."); }
    rememberRun({ endpoint, payload: body }); setPaused(null);
    setJobId(start.job_id);
    jobRef.current=start.job_id;
    window.dispatchEvent(new CustomEvent("ace-job-started",{detail:start.job_id}));
    poll(start.job_id);
  }

  async function stop() { const id=jobRef.current||jobId;if(id){const d=await api.post<any>(`/meta/jobs/${id}/cancel`);if(d.error)toastErr(d.error);else toast("Stopping simulation…","warn");} }

  // ── cross-region sweep ──────────────────────────────────────────────────────────────
  const allRegions = R.regions(R.ctx.instrument);
  // Walk-forward runs the SAME region at delay 1 AND delay 0, so it's only meaningful when this
  // region actually offers both delays.
  const regionDelays = R.delays(R.ctx.instrument, R.ctx.region);
  const hasBothDelays = regionDelays.includes(0) && regionDelays.includes(1);
  const [sweepRegions, setSweepRegions] = usePersistentState<string[]>("sim:sweepregions", []);
  const [transferContexts,setTransferContexts]=useState<any[]>([]);
  const [sweepBusy, setSweepBusy] = useState(false);
  const [sweepProg, setSweepProg] = useState("");
  const [sweepRes, setSweepRes] = usePersistentState<any[] | null>("sim:sweepres", null);
  useEffect(()=>{const q=`dataset_ids=${encodeURIComponent(R.selDatasets.join(","))}&field_ids=${encodeURIComponent(R.selFields.join(","))}&instrument=${encodeURIComponent(R.ctx.instrument)}`;api.get<any>(`/catalog/transfer?${q}`).then(d=>!d.error&&setTransferContexts(d.contexts||[]))},[R.selDatasets.join("|"),R.selFields.join("|"),R.ctx.instrument]);
  const compatibleRegions=[...new Set(transferContexts.map((x:any)=>x.region))].filter(x=>x!==R.ctx.region) as string[];

  async function runSweep() {
    if (!exprs.length) return toast("Add expressions to sweep.", "warn");
    if (!sweepRegions.length) return toast("Pick target regions to sweep.", "warn");
    setSweepBusy(true); setSweepRes(null); setSweepProg("starting…");
    const start = await api.post<any>("/simulate/sweep", {
      expressions: exprs, regions: sweepRegions, delay: R.ctx.delay, instrument: R.ctx.instrument,
      neutralizations: neuts, decay, truncation: trunc, concurrency: conc, limit_of_multi: multi, tag, winner_tag: winnerTag,
      home_region: R.ctx.region,
    });
    if (start.error || !start.job_id) { setSweepBusy(false); return toastErr(start.error || "Could not start."); }
    let s: any = {};
    for (; ;) { s = await api.get(`/simulate/jobs/${start.job_id}`); if (s.message) setSweepProg(`${s.message}${s.total ? ` · ${s.done}/${s.total}` : ""}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1600)); }
    setSweepBusy(false); setSweepProg("");
    if (s.status !== "done") return toastErr(s.error || s.status);
    setSweepRes(s.result?.regions || []);
    const passed = (s.result?.regions || []).reduce((a: number, r: any) => a + (r.passed || 0), 0);
    toast(`Swept ${sweepRegions.length} region(s) · ${passed} passed the gate.`, passed ? "ok" : "warn");
  }

  // ── batch queue (run several expression sets sequentially, unattended) ───────────────
  const [queue, setQueue] = usePersistentState<{ label: string; expressions: string[]; alpha_ids?: string[]; settings?: Record<string,any> }[]>("sim:queue", []);
  const [queueBusy, setQueueBusy] = useState(false);
  const [queueRes, setQueueRes] = usePersistentState<any[] | null>("sim:queueres", null);
  const [myAlphasImport,setMyAlphasImport]=useState<any>(null);
  useEffect(()=>{
    const raw=sessionStorage.getItem("ace2:my-alphas-sim-handoff"); if(!raw)return;
    sessionStorage.removeItem("ace2:my-alphas-sim-handoff");
    try{const h=JSON.parse(raw);setMyAlphasImport(h);setTestPeriod(h.test_period||"P3Y0M0D");
      if(h.mode==="original"&&Array.isArray(h.queue)&&h.queue.length){setQueue(h.queue);setQueueRes(null);toast(`Loaded ${h.queue.length} region-safe setting group(s) from My Alphas. Run the Batch Queue to preserve each alpha's own-region settings.`,"ok")}
      else toast(`Loaded ${Array.isArray(h.alpha_ids)?h.alpha_ids.length:0} alpha(s) from My Alphas. Shared settings are editable below; test period is preset to 2 years.`,"ok");
    }catch{}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  function enqueue() {
    if (!exprs.length) return toast("Nothing to queue.", "warn");
    setQueue((q) => [...q, { label: `${R.ctx.region} · ${exprs.length} expr · #${q.length + 1}`, expressions: exprs }]);
    toast("Added to the batch queue.");
  }
  async function runQueue() {
    if (!queue.length) return toast("The queue is empty.", "warn");
    setQueueBusy(true); setQueueRes(null);
    const start = await api.post<any>("/simulate/batch", {
      batches: queue, region: R.ctx.region, delay: R.ctx.delay, universes: unis, neutralizations: neuts,
      decay, truncation: trunc, test_period:testPeriod, concurrency: conc, limit_of_multi: multi, min_sharpe: gate.sharpe, min_fitness: gate.fitness, tag, winner_tag: winnerTag,
    });
    if (start.error || !start.job_id) { setQueueBusy(false); return toastErr(start.error || "Could not start."); }
    let s: any = {}; for (; ;) { s = await api.get(`/simulate/jobs/${start.job_id}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 2000)); }
    setQueueBusy(false);
    if (s.status !== "done") return toastErr(s.error || s.status);
    setQueueRes(s.result?.batches || []);
    toast("Batch queue complete.", "ok");
  }

  const [wfBusy, setWfBusy] = useState(false);
  const [wfRes, setWfRes] = usePersistentState<any[] | null>("sim:wfres", null);
  async function runWalkForward() {
    if (!exprs.length) return toast("Add expressions first.", "warn");
    setWfBusy(true); setWfRes(null);
    const start = await api.post<any>("/simulate/walkforward", {
      expressions: exprs, regions: [R.ctx.region], instrument: R.ctx.instrument, neutralizations: neuts,
      decay, truncation: trunc, concurrency: conc, limit_of_multi: multi, tag, winner_tag: winnerTag,
    });
    if (start.error || !start.job_id) { setWfBusy(false); return toastErr(start.error || "Could not start."); }
    let s: any = {}; for (; ;) { s = await api.get(`/simulate/jobs/${start.job_id}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1600)); }
    setWfBusy(false);
    if (s.status !== "done") return toastErr(s.error || s.status);
    setWfRes(s.result?.delays || []);
    toast("Walk-forward complete (delay 1 & 0).", "ok");
  }

  const Pill = ({ on, label, onClick, title }: { on: boolean; label: string; onClick: () => void; title?: string }) =>
    <span className={"pill" + (on ? " on" : "")} onClick={onClick} title={title}>{label}</span>;

  return (
    <div className="simulation-workspace route-workspace">
      <header className="simulation-commandbar"><div><span className="eyebrow">BRAIN EXECUTION WORKBENCH</span><h1>Simulation</h1><p>Define market settings, resource policy and evidence gates on the left. Results and follow-up studies stay isolated on the right.</p></div><div className="simulation-command-actions"><span><b>{exprs.length}</b> expressions</span><span><b>{R.ctx.region}</b> · D{R.ctx.delay}</span><button className="btn ghost sm" onClick={estimateRun}>Estimate & inspect queue</button></div></header>
      {/* settings */}
      <div className="panel simulation-control-pane">
        <div className="dx-head simulation-pane-head"><b>Configuration</b>
          <span className="mut">{transferStudy?`${transferStudy.contexts.length}-context transfer study`: `${R.ctx.region} · D${R.ctx.delay}`} · {exprs.length}{exprs.length !== allExprs.length ? ` of ${allExprs.length}` : ""} expr</span>
          {busy ? <span className="badge ok" style={{ marginLeft: "auto" }}>running</span> : null}</div>
        {myAlphasImport?<div className="sim-import-banner"><b>My Alphas rerun</b><span>{myAlphasImport.mode==="original"?`${queue.length} own-region setting group(s) loaded. Use Batch Queue to rerun each only with settings available in its original region.`:"All imported expressions use the shared settings you choose on this screen."}</span><strong>Test period · 2 years</strong></div>:null}
        {transferStudy?<div className="cost-readout"><b>{transferStudy.mode==="regions"?"Cross-region":"D0/D1"} automatic mode · {transferStudy.contexts.length} contexts · {transferStudy.selected_field_ids.length} common fields</b><span>Choose the simulation universes and neutralizations independently below. The shared fields remain fixed.</span></div>:null}
        {paused&&!busy?<div className="cost-readout" role="alert"><b>Paused at {new Date(paused.at*1000).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}: the BRAIN session expired. {paused.results} result{paused.results===1?"":"s"} saved.</b><span>Log in from the session badge, then Resume. Finished configurations are reused from the local cache; only the rest go to BRAIN.</span><span><button className="btn sm" onClick={()=>void resumePaused()}>Resume</button> <button className="btn ghost sm" onClick={()=>setPaused(null)}>Dismiss</button></span></div>:null}
        {estimate?<div className="cost-readout"><b>{estimate.expressions} expressions × {transferStudy?estimate.context_configurations:`${unis.length} universes × ${neuts.length} neutralizations`} = {estimate.configurations} configurations</b><span>{estimate.new_configurations??0} not cached · {estimate.reusable??0} exact local matches · cache policy {cachePolicy.replace("_"," ")}</span></div>:null}
        <label className="fld"><span>Expressions (One Per Line — From Generation)</span>
          <textarea value={expr} onChange={(e) => setExpr(e.target.value)} style={{ minHeight: 92 }} /></label>

        {!transferStudy?<><label style={{ fontSize: 11, color: "var(--mut)", marginTop: 8, display: "block" }}>Universes</label><div className="dx-filters wrap">{universes.map((u) => <span key={u} className={"pill" + (unis.includes(u) ? " on" : "")} onClick={() => toggle(unis, u, setUnis)}>{u}</span>)}</div><label style={{ fontSize: 11, color: "var(--mut)" }}>Neutralizations</label><div className="dx-filters wrap">{neutOpts.map((nu) =><span key={nu} className={"pill" + (neuts.includes(nu) ? " on" : "")} onClick={() => toggle(neuts, nu, setNeuts)}>{nu}</span>)}</div></>:<><div className="transfer-config-summary"><div>{transferSettings.map(x=><button type="button" key={transferKey(x.region,x.delay)} onClick={()=>setTransferSheetOpen(true)} title={`Configure ${x.region} D${x.delay}`}><b>{x.region} D{x.delay}</b>{x.universes.length}U × {x.neutralizations.length}N <i>›</i></button>)}</div><button className="btn sm" onClick={()=>setTransferSheetOpen(true)}>Configure all markets ({transferStudy.contexts.length})</button></div>{transferSheetOpen?<div className="transfer-sheet-backdrop" onMouseDown={()=>setTransferSheetOpen(false)}><aside className="transfer-sheet" onMouseDown={e=>e.stopPropagation()}><header><div><b>Transfer simulation configurations</b><span>Select one or more universes and neutralizations for every region or delay. Choices save automatically.</span></div><button className="btn ghost sm" onClick={()=>setTransferSheetOpen(false)}>Done</button></header><div className="transfer-sim-grid">{transferStudy.contexts.map((ctx:any,i:number)=>{const key=transferKey(ctx.region,ctx.delay),choice=transferChoices[key]||{universes:[ctx.universe],neutralizations:ctx.neutralizations||[]},availableU=contextUniverses(ctx.region,ctx.delay),availableN=contextNeuts(ctx.region,ctx.delay);return <section key={key}><header><i>{i+1}</i><b>{ctx.region} · D{ctx.delay}</b><span>{choice.universes.length*choice.neutralizations.length} configs / expression</span></header><label>Universes</label><div className="sheet-select-actions"><button onClick={()=>setTransferChoices(v=>({...v,[key]:{...choice,universes:availableU}}))}>All</button><button onClick={()=>setTransferChoices(v=>({...v,[key]:{...choice,universes:[ctx.universe]}}))}>Reference only</button></div><div className="dx-filters wrap">{availableU.map(u=><span key={u} className={"pill"+(choice.universes.includes(u)?" on":"")} onClick={()=>toggleTransfer(key,"universes",u)}>{u}</span>)}</div><label>Neutralizations</label><div className="sheet-select-actions"><button onClick={()=>setTransferChoices(v=>({...v,[key]:{...choice,neutralizations:availableN}}))}>All</button></div><div className="dx-filters wrap">{availableN.map(n=><span key={n} className={"pill"+(choice.neutralizations.includes(n)?" on":"")} onClick={()=>toggleTransfer(key,"neutralizations",n)}>{n}</span>)}</div>{!availableU.length||!availableN.length?<small className="bad">Account options are unavailable for this context. Refresh the BRAIN session and reopen this sheet.</small>:null}</section>})}</div></aside></div>:null}</>}

        <div className="simulation-parameter-grid">
          <label className="fld"><span>Decay</span><NumberInput min={0} fallback={4} value={decay} onChange={setDecay} /></label>
          <label className="fld"><span>Truncation</span><NumberInput step="0.01" min={0} fallback={0.08} value={trunc} onChange={setTrunc} /></label>
          <label className="fld"><span>Concurrency (1–8)</span><NumberInput min={1} max={8} fallback={3} value={conc} onChange={setConc} /></label>
          <label className="fld"><span>Multi-batch (2–10)</span><NumberInput min={2} max={10} fallback={10} value={multi} onChange={setMulti} /></label>
          <label className="fld" title="In-sample test period. Accepts P0Y0M0D, shorthand like P1Y or P0Y6M, or a bare number as years (1 → P1Y0M0D).">
            <span>Test period</span>
            <select value={testPeriod} onChange={(e) => setTestPeriod(e.target.value)}><option value="P0Y0M0D">Full period (baseline)</option><option value="P1Y0M0D">Hold out 1 year</option><option value="P2Y0M0D">2-year test period</option><option value="P3Y0M0D">Hold out 3 years</option><option value="P4Y0M0D">Hold out 4 years</option><option value="P5Y0M0D">Hold out 5 years</option><option value="P6Y0M0D">Hold out 6 years</option></select></label>
          <label className="fld"><span>Sharpe ≥ {R.ctx.delay === 0 ? "(D0)" : ""}</span><NumberInput step="0.01" min={0} fallback={0} value={gate.sharpe} onChange={(v) => setGate({ ...gate, sharpe: v })} /></label>
          <label className="fld"><span>Fitness ≥</span><NumberInput step="0.1" min={0} fallback={0} value={gate.fitness} onChange={(v) => setGate({ ...gate, fitness: v })} /></label>
        </div>

        {!transferStudy ? <><div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 10 }}>Resource Policy · How ACE Sends Work</div>
        <div className="dx-filters wrap">
          {(["custom","economy","balanced","aggressive"] as const).map(p=><span key={p} className={"pill"+(resourceProfile===p?" on":"")} onClick={()=>setResourceProfile(p)} title={p==="custom"?"Use the manual concurrency and batch-size controls exactly as caps.":p==="economy"?"Lower concurrency and smaller batches; conservative retries.":p==="balanced"?"Moderate adaptive concurrency/batching for normal research.":"Higher bounded concurrency with a larger retry budget; uses more BRAIN capacity."}>{p[0].toUpperCase()+p.slice(1)}</span>)}
          <span className={"pill"+(adaptiveOrchestration?" on":"")} onClick={()=>setAdaptiveOrchestration(v=>!v)} title="When enabled, ACE may cautiously grow or shrink batch size/concurrency inside the selected policy based on measured latency, failures and throttling. It never exceeds the policy cap.">Adaptive orchestration{adaptiveOrchestration?" ✓":""}</span>
        </div>
        <div className="sim-resource-help"><b>What this means</b><span><strong>Custom</strong> uses your manual concurrency and multi-batch caps. <strong>Economy</strong> is the gentlest. <strong>Balanced</strong> is the normal choice. <strong>Aggressive</strong> allows more parallel work and transient retries.</span><small>Resource policy changes batching, concurrency and retry behavior only. It never changes expressions, market settings, gates, Sharpe or Fitness.</small></div>
        {estimate?.resource_plan ? <div className="mut" style={{fontSize:11,marginTop:5}}>Estimated fresh work: <b>{estimate.resource_plan.fresh_configurations}</b> unique configs · initial <b>{estimate.resource_plan.initial_batches}</b> batches / <b>{estimate.resource_plan.initial_waves}</b> wave(s) · batch ×{estimate.resource_plan.initial_batch_size} · conc {estimate.resource_plan.initial_concurrency}</div>:null}</>:null}

        <div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 10 }}>Engine Settings</div>
        <div className="dx-filters wrap">
          <Pill on={pasteur === "ON"} label={`Pasteurization: ${pasteur}`} onClick={() => setPasteur((v) => flip(v, "ON", "OFF"))}
            title="Aligns each alpha to the universe used at simulation time." />
          <Pill on={nanH === "ON"} label={`NaN handling: ${nanH}`} onClick={() => setNanH((v) => flip(v, "ON", "OFF"))}
            title="ON treats NaN as 0; OFF leaves gaps as missing." />
          <Pill on={maxTrade === "ON"} label={`Max trade: ${maxTrade}`} onClick={() => setMaxTrade((v) => flip(v, "ON", "OFF"))}
            title="Caps per-instrument trading when ON." />
          <span className="pill on" style={{ cursor: "default" }} title="Unit handling is always VERIFY (enforces dimensional consistency).">Unit handling: VERIFY</span>
        </div>

        <div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 10 }}>Tags (Your Own) & Checks</div>
        <div className="simulation-tag-grid">
          <label className="fld"><span>Tag Every Alpha</span><input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="e.g. my_news" /></label>
          <label className="fld"><span>Winner Tag</span><input value={winnerTag} onChange={(e) => setWinnerTag(e.target.value)} placeholder="e.g. my_winner" /></label>
          <label className="fld"><span>Winner |fit| ≥</span><NumberInput step="0.1" min={0} fallback={2} value={winAbove} onChange={setWinAbove} style={{ width: 80 }} /></label>
        </div>
        <div className="dx-filters" style={{ marginTop: 8 }}>
          <span className={"pill" + (checkSub ? " on" : "")} onClick={() => setCheckSub((v) => !v)}
            title="Runs BRAIN's submission checks so self/prod/powerpool correlations join the gate. Slower.">Correlation & Submission Checks</span>
          {!transferStudy?<><span className={"pill" + (cachePolicy === "fresh" ? " on" : "")} onClick={() => setCachePolicy("fresh")}
            title="Always send the selected configurations to BRAIN. Existing exact local trials are not reused.">Cache: Fresh</span>
          <span className={"pill" + (cachePolicy === "prefer_cache" ? " on" : "")} onClick={() => setCachePolicy("prefer_cache")}
            title="Reuse exact completed trials and send only cache misses to BRAIN.">Cache: Prefer</span>
          <span className={"pill" + (cachePolicy === "cache_only" ? " on" : "")} onClick={() => setCachePolicy("cache_only")}
            title="Never contact BRAIN. Return only exact completed local trials and report missing configurations.">Cache: Only</span></>:null}
        </div>

        <div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 10 }}>
          Simulate A Range Of Configs (Of {totalConfigs} = {allExprs.length} expr × {transferStudy?`${transferConfigCount} transfer settings`:`${unis.length} univ × ${neuts.length} neut`})</div>
        <div className="simulation-range-grid">
          <label className="fld"><span>From index (0-based)</span><NumberInput min={0} fallback={0} value={rangeFrom} onChange={setRangeFrom} /></label>
          <label className="fld"><span>To index (exclusive)</span><NumberInput min={1} max={Math.max(1,totalConfigs)} fallback={Math.max(1,totalConfigs)} value={rangeTo||totalConfigs} onChange={setRangeTo} /></label>
          <button className="btn ghost sm" onClick={() => { setRangeFrom(0); setRangeTo(totalConfigs); }}>All</button>
        </div>
        <div className="dx-filters" style={{ marginTop: 6 }}>
          <span className={"pill" + (rnd ? " on" : "")} onClick={() => setRnd((v) => !v)}
            title="Shuffle ALL configs (expr × universe × neutralization) before applying the range — so the range is a RANDOM sample of the whole config space, not the first N in order.">Randomize configs{rnd ? " ✓" : ""}</span>
        </div>

        {!transferStudy ? <div className="cost-readout">
          <b>Simulation mode</b>
          <span className="dx-filters" style={{ margin: "4px 0" }}>
            <span className={"pill" + (simMode === "manual" ? " on" : "")} onClick={() => setSimMode("manual")} title="Every expression × every selected universe × neutralization">Manual</span>
            <span className={"pill" + (simMode === "staged" ? " on" : "")} onClick={() => setSimMode("staged")} title="ACE chooses configurations from your results history and broadens only promising expressions">Staged (auto)</span>
          </span>
          {simMode === "staged" ? <>
            <span>Stage 1 screens each expression on the selected universe/neutralization with the best track record in your history. Stage 2 tries promising ones (passed, or |Sharpe| ≥ bar) in the next-best configurations and tests strong negatives negated. Every result improves the next run's choices.</span>
            <span className="dx-filters" style={{ alignItems: "center", gap: 8 }}>
              <label className="mut" style={{ fontSize: 11 }}>Budget <NumberInput min={0} fallback={0} value={stagedBudget} onChange={setStagedBudget} placeholder="auto" style={{ width: 70 }} /></label>
              <label className="mut" style={{ fontSize: 11 }}>Broaden to <NumberInput min={0} max={10} fallback={2} value={stagedBroaden} onChange={setStagedBroaden} style={{ width: 50 }} /> more configs</label>
              <label className="mut" style={{ fontSize: 11 }}>Promote at |Sharpe| ≥ <NumberInput min={0} fallback={1} value={stagedBar} onChange={setStagedBar} style={{ width: 55 }} /></label>
              <button className="btn ghost sm" onClick={() => void previewStaged()}>Preview plan</button>
            </span>
            {stagedPlan ? <span>Screen on <b>{stagedPlan.priors?.[0]?.universe} / {stagedPlan.priors?.[0]?.neutralization}</b> ({stagedPlan.priors?.[0]?.evidence ?? 0} prior results) · about <b>{stagedPlan.staged_estimate}</b> simulations instead of {stagedPlan.manual} manual ({stagedPlan.saving_pct}% fewer)</span> : null}
          </> : null}
        </div> : null}
        {!transferStudy ? <div className="dx-filters" style={{ alignItems: "center", gap: 10, margin: "4px 0" }}>
          <label className="mut" style={{ fontSize: 11 }} title="After the run, the strongest passing alphas are re-simulated with a 3-year test period in the same job"><input type="checkbox" checked={followUp} onChange={(e) => setFollowUp(e.target.checked)} /> Follow up passing alphas with a 3-year test period (up to <NumberInput min={1} max={100} fallback={10} value={followUpMax} onChange={setFollowUpMax} style={{ width: 50 }} />)</label>
          <label className="mut" style={{ fontSize: 11 }}><input type="checkbox" checked={autoEvolve} onChange={(e) => setAutoEvolve(e.target.checked)} /> Queue passing alphas for Evolution</label>
        </div> : null}
        <div className="simulation-runbar">
          <button className="btn simulation-run-primary" onClick={() => run()} disabled={busy}>
            {busy ? <><span className="spin" /> Simulating…</> : simMode === "staged" && !transferStudy ? "▶ Run Staged Simulation" : "▶ Run Simulation"}</button>
          {busy ? <button className="btn ghost" onClick={stop}>Stop</button> : null}
        </div>
        {prog ? <div className="simulation-progress-card">
          <div className="mut" style={{ fontSize: 12 }}><span className="spin" /> {prog.msg}</div>
          {prog.batchTotal ? <div className="mut" style={{ fontSize: 11, marginTop: 5, display: "flex", gap: 10, flexWrap: "wrap" }}>
            <span><b>{prog.batchComplete ?? 0}/{prog.batchTotal}</b> batches complete</span>
            <span><b>{prog.batchActive ?? 0}</b> active{prog.inflightConfigs != null ? ` (${prog.inflightConfigs} sims in flight)` : ""}</span>
            <span><b>{prog.batchQueued ?? 0}</b> queued{prog.queuedConfigs != null ? ` (${prog.queuedConfigs} sims)` : ""}</span>
            {prog.batchFailed ? <span style={{ color: "var(--bad)" }}><b>{prog.batchFailed}</b> failed</span> : null}
            <span><b>{prog.done}/{prog.total}</b> completed results</span>
            {prog.longestActive ? <span title="Wall-clock time since the currently longest-running active BRAIN batch was submitted. This is not an ETA and not seconds per alpha.">longest active <b>{prog.longestActive}s</b></span> : null}
          </div> : (prog.total ? <div className="mut" style={{ fontSize: 11, marginTop: 4 }}>{prog.done}/{prog.total} terminal configs</div> : null)}
          {(prog.effectiveConcurrency||prog.configsRetried||prog.throughput) ? <div style={{display:"grid",gridTemplateColumns:"repeat(4,minmax(0,1fr))",gap:6,marginTop:7,fontSize:11}}>
            <div className="panel" style={{padding:"6px 8px"}}><span className="mut">Workers</span><br/><b>{prog.workerActive??0}/{prog.workerTotal??prog.effectiveConcurrency??0}</b></div>
            <div className="panel" style={{padding:"6px 8px"}}><span className="mut">Geometry</span><br/><b>×{prog.effectiveBatchSize??multi} · C{prog.effectiveConcurrency??conc}</b></div>
            <div className="panel" style={{padding:"6px 8px"}}><span className="mut">Throughput</span><br/><b>{prog.throughput??0}/min</b></div>
            <div className="panel" style={{padding:"6px 8px"}}><span className="mut">Recovery</span><br/><b>{prog.configsRetried??0}</b> retries · <b>{prog.configsRecovered??0}</b> recovered</div>
          </div>:null}
        </div> : null}
      </div>

      {/* results */}
      <div className="panel simulation-results-pane">
        <div className="dx-head simulation-pane-head"><b>Results</b>
          {res ? <span className="mut">{res.passed} passed · {res.fresh_simulated ?? res.simulated ?? 0} fresh{res.reused ? ` · ${res.reused} reused` : ""}{res.coalesced ? ` · ${res.coalesced} joined` : ""}</span> : null}
          {res && res.results?.some((r: any) => !r.passed) ?
            <button className="btn ghost sm" style={{ marginLeft: "auto" }} onClick={retryFailed} disabled={busy}>
              Retry {[...new Set(res.results.filter((r: any) => !r.passed).map((r: any) => r.expr))].length} failed</button> : null}
          {res ? <button className="btn ghost sm" style={res.results?.some((r: any) => !r.passed) ? undefined : { marginLeft: "auto" }}
            onClick={() => { setRes(null); toast("Cleared the results panel."); }} disabled={busy}
            title="Clear these results from this panel only — nothing on BRAIN or your saved data is touched">Clear</button> : null}
          {res?.results?.length ? <select aria-label="Sort results" value={resultSort} onChange={(e) => setResultSort(e.target.value as any)} style={{ fontSize: 11 }}>
            <option value="strength">Strongest first (|Sharpe|)</option><option value="passed">Passed first</option><option value="run">Run order</option></select> : null}</div>
        <div className="panel-scroll">
          {res?.follow_up ? <div className="cost-readout" style={{ marginBottom: 8 }}><b>Follow-up · {res.follow_up.held_up} of {res.follow_up.tested} passing alpha(s) held up with a {String(res.follow_up.test_period).replace("P","").replace("Y0M0D"," year")} test period</b>
            <span>{(res.follow_up.results || []).slice(0, 5).map((r: any) => `${r.passed ? "✓" : "✗"} ${String(r.expr || "").slice(0, 40)} (Sharpe ${num(r.sharpe)})`).join(" · ")}</span></div> : null}
          {res?.staged ? <div className="cost-readout" style={{ marginBottom: 8 }}><b>Staged run · {res.staged.simulations} simulations instead of {res.staged.manual_equivalent} ({res.staged.saved} saved)</b>
            <span>Screened {res.staged.screened} on {res.staged.anchor?.universe} / {res.staged.anchor?.neutralization} · broadened {res.staged.broadened} · {res.staged.negations} negation test(s)</span></div> : null}
          {res?.orchestration ? <div style={{fontSize:11,background:"var(--bg2)",border:"1px solid var(--line)",borderRadius:7,padding:"7px 9px",marginBottom:8,display:"flex",gap:10,flexWrap:"wrap"}}>
            <span><b>{String(res.orchestration.profile||"custom")}</b> orchestration</span>
            <span>{res.orchestration.waves??0} wave(s)</span>
            <span>{res.orchestration.submitted_batches??0} BRAIN batch(es)</span>
            <span>{res.orchestration.retried_configs??0} retry attempt(s)</span>
            <span>{res.orchestration.recovered_configs??0} recovered</span>
            {res.orchestration.throughput_per_min!=null?<span>{res.orchestration.throughput_per_min} configs/min</span>:null}
          </div>:null}
          {res && res.errors?.length ? (
            <div style={{ fontSize: 11, color: "var(--bad)", background: "var(--bad-weak)", borderRadius: 6, padding: "8px 10px", marginBottom: 8 }}>
              <b>{res.configs && res.completed_results != null ? Math.max(0,res.configs-res.completed_results) : res.errors.length} config(s) did not produce a result.</b>
              {res.failure_summary && Object.keys(res.failure_summary).length ? <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:5}}>{Object.entries(res.failure_summary).map(([kind,n]:any)=><span className="badge bad" key={kind} title={res.failure_examples?.[kind]||kind}>{String(kind).replaceAll("_"," ")}: {n}</span>)}</div>:null}
              <div style={{marginTop:5}}>Representative reasons:</div>
              <ul style={{ margin: "3px 0 0 16px", padding: 0 }}>
                {res.errors.slice(0, 6).map((e: string, i: number) => <li key={i}>{e}</li>)}
              </ul>
            </div>) : null}
          {!res ? <div className="empty">Run a simulation. Each alpha is judged against every gate metric; a green ✓ means it passed all of them.</div> :
            !res.results?.length ? <div className="empty">Nothing simulated (check the log / session).</div> :
              <table><thead><tr><th></th><th>Alpha</th><th>Sharpe</th><th>Fit</th><th>Turn</th><th>Uni / Neut</th><th>Why Not</th></tr></thead>
                <tbody>{sortedResults.map((r: any, i: number) => (
                  <tr key={i}>
                    <td>{r.passed ? <span style={{ color: "var(--ok)" }}>✓</span> : <span style={{ color: "var(--bad)" }}>✗</span>}
                      {!r.passed && Number(r.sharpe) <= -1 ? <div><span className="badge warn" title="Strong in the opposite direction: test the negated expression">invert</span>
                        <button className="btn ghost sm" style={{ marginTop: 2 }} disabled={busy} onClick={() => { setExpr(negate(r.expr)); run([negate(r.expr)]); }}>Test −</button></div> : null}</td>
                    <td>{r.alpha_id ? <a href={`https://platform.worldquantbrain.com/alpha/${r.alpha_id}`} target="_blank" rel="noopener"><code>{r.alpha_id}</code></a> : "—"}
                      <div className="sub" style={{ marginTop: 2 }}><AlphaCell expr={r.expr} max={44} /></div></td>
                    <td>{num(r.sharpe)}</td><td>{num(r.fitness)}</td><td>{r.turnover == null ? "—" : (r.turnover * 100).toFixed(0) + "%"}</td>
                    <td className="mut" style={{ fontSize: 11 }}>{r.universe}<br />{r.neutralization}</td>
                    <td className="mut" style={{ fontSize: 11 }}>{(r.reasons || []).join(", ")}</td>
                  </tr>))}</tbody></table>}
          {res?.transfer_evidence?.length?<><div className="section" style={{marginTop:12}}>Transferability evidence</div><table><thead><tr><th>Expression</th><th>Contexts</th><th>Passed</th><th>Direction</th><th>Sharpe range</th></tr></thead><tbody>{res.transfer_evidence.map((x:any)=><tr key={x.expression}><td><AlphaCell expr={x.expression} max={42}/></td><td>{x.contexts_tested}/{transferStudy?.contexts.length}</td><td>{x.contexts_passed}</td><td className={x.direction_consistent?"good":"bad"}>{x.direction_consistent?"consistent":"sign changed"}</td><td>{num(x.min_sharpe)} → {num(x.max_sharpe)}</td></tr>)}</tbody></table></>:null}

          {!transferStudy?<>
          <div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 14 }}>Cross-Region Sweep</div>
          <div className="mut" style={{ fontSize: 12, marginBottom: 6 }}>Run the same {exprs.length} expression(s) across other regions to diversify fast. Each region first has its <b>datafields verified against BRAIN</b> (in a valid universe); regions missing a field are skipped, not guessed.</div>
          {compatibleRegions.length?<div className="dx-head" style={{marginBottom:6}}><span className="badge ok">{compatibleRegions.length} catalog-compatible region(s)</span><button className="btn ghost sm" onClick={()=>setSweepRegions(compatibleRegions)}>Select compatible</button></div>:<div className="mut" style={{fontSize:11,marginBottom:6}}>Sync the selected datasets and fields in other regions to identify exact local transfer candidates.</div>}
          <div className="dx-filters wrap">
            {allRegions.filter((rg) => rg !== R.ctx.region).map((rg) =>
              <span key={rg} title={compatibleRegions.includes(rg)?"Selected datasets and fields exist here in the local catalog":"BRAIN will verify fields before simulation"} className={"pill" + (sweepRegions.includes(rg) ? " on" : "")} onClick={() => setSweepRegions((x) => x.includes(rg) ? x.filter((y) => y !== rg) : [...x, rg])}>{rg}{compatibleRegions.includes(rg)?" ✓":""}</span>)}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button className="btn ghost sm" onClick={runSweep} disabled={sweepBusy || busy}>{sweepBusy ? <><span className="spin" /> Sweeping…</> : "▶ Run Cross-Region Sweep"}</button>
          </div>
          {sweepProg ? <div className="mut" style={{ fontSize: 12, marginTop: 6 }}><span className="spin" /> {sweepProg}</div> : null}
          {sweepRes ? <table style={{ marginTop: 8 }}><thead><tr><th>Region</th><th>Universe / neutralization</th><th>Passed</th><th>Simulated</th></tr></thead>
            <tbody>{sweepRes.map((rg: any, i: number) => (
              <tr key={i}><td><b>{rg.region}</b></td><td className="mut">{rg.universe || "—"}<br/>{(rg.neutralizations||[]).join(", ")}</td>
                <td style={{ color: rg.passed ? "var(--ok)" : undefined }}>{rg.error || rg.skipped ? "—" : rg.passed}</td>
                <td className="mut" style={{ fontSize: 11 }}>
                  {rg.error ? <span style={{ color: "var(--bad)" }}>{rg.error}</span>
                    : rg.skipped ? <span style={{ color: "var(--warn)" }}>skipped · missing {(rg.missing || []).join(", ")}</span>
                      : rg.simulated}</td></tr>))}</tbody></table> : null}

          </>:null}
          <div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 14 }}>Batch Queue (Run Sequentially, Unattended)</div>
          <div className="dx-filters">
            <button className="btn ghost sm" onClick={enqueue}>+ Add Current ({exprs.length})</button>
            <button className="btn ghost sm" onClick={() => { setQueue([]); setQueueRes(null); }} disabled={!queue.length}>Clear Queue</button>
            <button className="btn sm" onClick={runQueue} disabled={queueBusy || busy || !queue.length}>{queueBusy ? <><span className="spin" /> Running…</> : `▶ Run Queue (${queue.length})`}</button>
          </div>
          {queue.length ? <div className="mut" style={{ fontSize: 11, marginTop: 4 }}>{queue.map((b, i) => <div key={i}>{i + 1}. {b.label}</div>)}</div> : null}
          {queueRes ? <table style={{ marginTop: 6 }}><thead><tr><th>Batch</th><th>Passed</th><th>Simulated</th></tr></thead>
            <tbody>{queueRes.map((b: any, i: number) => (
              <tr key={i}><td>{b.label}</td><td style={{ color: b.passed ? "var(--ok)" : undefined }}>{b.error || b.skipped ? "—" : b.passed}</td>
                <td className="mut">{b.error ? <span style={{ color: "var(--bad)", fontSize: 11 }}>{b.error}</span> : b.skipped || b.simulated}</td></tr>))}</tbody></table> : null}

          {!transferStudy&&hasBothDelays ? <>
          <div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 14 }}>Walk-Forward (Both Delays)</div>
          <div className="mut" style={{ fontSize: 12, marginBottom: 6 }}>Run the expressions at delay 1 AND delay 0 in {R.ctx.region} — an alpha that passes both is far more robust.</div>
          <button className="btn ghost sm" onClick={runWalkForward} disabled={wfBusy || busy}>{wfBusy ? <><span className="spin" /> Running…</> : "▶ Walk-Forward Check"}</button>
          {wfRes ? <table style={{ marginTop: 8 }}><thead><tr><th>Delay</th><th>Universe</th><th>Passed</th><th>Simulated</th></tr></thead>
            <tbody>{wfRes.map((d: any, i: number) => (
              <tr key={i}><td><b>D{d.delay}</b></td><td className="mut">{d.universe || "—"}</td>
                <td style={{ color: d.passed ? "var(--ok)" : undefined }}>{d.error || d.skipped ? "—" : d.passed}</td>
                <td className="mut">{d.error ? <span style={{ color: "var(--bad)", fontSize: 11 }}>{d.error}</span> : d.skipped ? <span style={{ fontSize: 11 }}>{d.skipped}</span> : d.simulated}</td></tr>))}</tbody></table> : null}
          </> : null}
        </div>
      </div>
    </div>
  );
}
