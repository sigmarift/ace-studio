import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "./api";

// The research context that flows into every screen: market coordinates plus the working
// set of datasets and fields. Persisted to localStorage so a reload never loses the setup.

export interface Ctx { instrument: string; region: string; delay: number; universe: string; }
export interface Dataset {
  id: string; name?: string; description?: string; coverage?: number;
  valueScore?: number; alphaCount?: number; category_id?: string; category_name?: string; fields_ready?: boolean; field_status?: "ready" | "missing" | "inferred";
}
export interface MountState { busy: boolean; done: number; total: number; mounted: number; perDataset: number; }
export interface Field {
  id: string; description?: string; type?: string; alphaCount?: number;
  is_virgin?: boolean; dataset_id?: string; prefix?: string; coverage?: number; dateCoverage?: number;
}
export interface OptRecord {
  instrument: string; region: string; delay: number; universes: string[]; neutralizations: string[];
}

// A cross-screen guided-workflow handoff (e.g. Strategy Atlas → Data Explorer → Generation).
export interface Flow { goal: string; datasets: string[]; promptName: string; promptBody: string; }
export interface TransferStudy {
  id:number; name:string; mode:"regions"|"delays"; instrument:string; status:string;
  current_stage:string; active_job_id:string; contexts:(Ctx&{neutralizations?:string[]})[]; datasets:Dataset[];
  selected_dataset_ids:string[]; fields:Field[]; selected_field_ids:string[]; settings?:Record<string,any>;
}

interface Research {
  ctx: Ctx;
  setCtx: (patch: Partial<Ctx>) => void;
  options: OptRecord[];
  datasets: Dataset[]; setDatasets: (d: Dataset[]) => void;
  fields: Field[]; setFields: (f: Field[]) => void;
  selDatasets: string[]; setSelDatasets: (v: string[]) => void;
  selFields: string[]; setSelFields: (v: string[]) => void;
  // Fields of the selected datasets are mounted app-wide, so every page sees them and they survive navigation.
  mount: MountState; remountDatasets: (ids: string[]) => void;
  pending: string[]; setPending: (v: string[]) => void;   // expressions handed off to Simulation
  evolutionPending: string[]; setEvolutionPending: (v: string[]) => void;
  transferStudy: TransferStudy|null; setTransferStudy:(v:TransferStudy|null)=>void; exitTransferStudy:()=>Promise<void>;
  flow: Flow; setFlow: (f: Partial<Flow>) => void; clearFlow: () => void;
  // derived option helpers
  regions: (inst: string) => string[];
  delays: (inst: string, region: string) => number[];
  universes: (inst: string, region: string, delay: number) => string[];
  instruments: () => string[];
}

const DEFAULT_CTX: Ctx = { instrument: "EQUITY", region: "USA", delay: 1, universe: "TOP3000" };
const KEY = "ace2-research";
const NORMAL_KEY = "ace2-normal-research";

const ResearchCtx = createContext<Research>(null as unknown as Research);
export const useResearch = () => useContext(ResearchCtx);
const MarketCtx = createContext<Pick<Research, "ctx" | "transferStudy" | "exitTransferStudy">>(null!);
export const useMarketContext = () => useContext(MarketCtx);

function load(): any {
  try {
    const {ctx, selDatasets, selFields, pending, flow} = JSON.parse(localStorage.getItem(KEY) || "{}");
    return {ctx, selDatasets, selFields, pending, flow};
  } catch { return {}; }
}

export function ResearchProvider({ children }: { children: ReactNode }) {
  const [saved] = useState(load);
  const [ctx, setCtxState] = useState<Ctx>({ ...DEFAULT_CTX, ...(saved.ctx || {}) });
  const [options, setOptions] = useState<OptRecord[]>([]);
  // Dataset/field rows can be very large. SQLite is the durable cache, so never hydrate those
  // arrays from localStorage. Persist only lightweight selection/context state and remount rows
  // from the local backend when Data Explorer is opened.
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [fields, setFields] = useState<Field[]>([]);
  const [selDatasets, setSelDatasets] = useState<string[]>(saved.selDatasets || []);
  const [selFields, setSelFields] = useState<string[]>(saved.selFields || []);
  const [pending, setPending] = useState<string[]>(saved.pending || []);
  const [evolutionPending, setEvolutionPending] = useState<string[]>([]);
  const [transferStudy, setTransferStudyState] = useState<TransferStudy|null>(null);
  const EMPTY_FLOW: Flow = { goal: "", datasets: [], promptName: "", promptBody: "" };
  const [flow, setFlowState] = useState<Flow>(saved.flow || EMPTY_FLOW);

  useEffect(() => {
    api.get<{ records: OptRecord[] }>("/data/options").then((d) => { if(d.records?.length)setOptions(d.records); });
    // Once per app start: pick up regions/universes added to the account since the last sync.
    // The backend only replaces the local matrix when BRAIN's differs.
    api.post<{ changed?: boolean; records?: OptRecord[] }>("/data/options/sync").then((d) => {
      if (d.changed && d.records?.length) setOptions(d.records);
    });
    api.get<any>("/regions/studies/active").then((d)=>{
      const study=d.study as TransferStudy|null; if(!study)return;
      setTransferStudyState(study);
      if(study.contexts?.[0])setCtxState(c=>({...c,...study.contexts[0],instrument:study.instrument||c.instrument||"EQUITY"}));
      if(study.datasets?.length)setDatasets(study.datasets);
      if(study.fields?.length)setFields(study.fields);
      setSelDatasets(study.selected_dataset_ids||[]);setSelFields(study.selected_field_ids||[]);
    });
  }, []);

  // Persist only lightweight state. Serializing thousands of dataset/field objects on every
  // selection change was a major source of browser stalls and memory pressure.
  const snapshot = useRef<object | null>(null);
  const dirty = useRef(false);
  const flushResearch = () => {
    if (!dirty.current || !snapshot.current) return;
    try {
      const encoded = JSON.stringify(snapshot.current);
      localStorage.setItem(KEY, encoded);
      localStorage.setItem(NORMAL_KEY, encoded);
      dirty.current = false;
    } catch { /* localStorage is optional; SQLite remains authoritative */ }
  };
  useEffect(() => {
    if (transferStudy) return;
    snapshot.current = { ctx, selDatasets, selFields, pending, flow };
    dirty.current = true;
    const timer = window.setTimeout(flushResearch, 300);
    return () => window.clearTimeout(timer);
  }, [ctx, selDatasets, selFields, pending, flow, transferStudy]);
  useEffect(() => {
    const hide = () => { if (document.hidden) flushResearch(); };
    window.addEventListener("pagehide", flushResearch);
    document.addEventListener("visibilitychange", hide);
    return () => { flushResearch(); window.removeEventListener("pagehide", flushResearch); document.removeEventListener("visibilitychange", hide); };
  }, []);

  const setCtx = (patch: Partial<Ctx>) => setCtxState((c) => ({ ...c, ...patch }));
  const setFlow = (patch: Partial<Flow>) => setFlowState((f) => ({ ...f, ...patch }));
  const clearFlow = () => setFlowState(EMPTY_FLOW);
  const setTransferStudy=(study:TransferStudy|null)=>{
    if(study&&!transferStudy){snapshot.current={ctx,selDatasets,selFields,pending,flow};dirty.current=true;flushResearch();}
    setTransferStudyState(study); if(!study)return;
    if(study.contexts?.[0])setCtxState(c=>({...c,...study.contexts[0],instrument:study.instrument||c.instrument||"EQUITY"}));
    setDatasets(study.datasets||[]);setFields(study.fields||[]);
    setSelDatasets(study.selected_dataset_ids||[]);setSelFields(study.selected_field_ids||[]);
  };
  const exitTransferStudy=async()=>{const closing=transferStudy;if(closing)await api.post(`/regions/studies/${closing.id}/deactivate`);let normal:any={};try{normal=JSON.parse(localStorage.getItem(NORMAL_KEY)||localStorage.getItem(KEY)||"{}")}catch{}setTransferStudyState(null);if(normal.ctx)setCtxState(normal.ctx);setDatasets([]);setFields([]);setSelDatasets(normal.selDatasets||[]);setSelFields(normal.selFields||[]);setPending(normal.pending||[]);if(normal.flow)setFlowState(normal.flow);if(closing)localStorage.removeItem(`ace2-transfer-sim:${closing.id}`)};
  useEffect(()=>{if(transferStudy&&pending.length)api.post(`/regions/studies/${transferStudy.id}/candidates`,{expressions:pending,origin:"research-handoff"})},[pending,transferStudy?.id]);
  useEffect(()=>{if(transferStudy&&evolutionPending.length)api.post(`/regions/studies/${transferStudy.id}/candidates`,{expressions:evolutionPending,origin:"evolution-handoff"})},[evolutionPending,transferStudy?.id]);
  // Keep a transfer comparison alive and synchronized even while the user works on another route.
  // A backend restart loses only the thread; the persisted stage checkpoints are resumed here.
  useEffect(()=>{
    if(!transferStudy?.active_job_id)return;
    let stopped=false;
    const refresh=async()=>{
      const j=await api.get<any>(`/regions/jobs/${transferStudy.active_job_id}`);
      if(stopped)return;
      if(j.error&&j.status===undefined){
        const resumed=await api.post<any>(`/regions/studies/${transferStudy.id}/compare/${transferStudy.current_stage}`);
        if(resumed.job_id)setTransferStudyState(s=>s?{...s,active_job_id:resumed.job_id}:s);
        return;
      }
      if(j.status!=="running"){
        const fresh=await api.get<any>(`/regions/studies/${transferStudy.id}`);
        if(!fresh.error)setTransferStudy(fresh);
      }
    };
    refresh();const timer=window.setInterval(refresh,2000);
    return()=>{stopped=true;window.clearInterval(timer)};
  },[transferStudy?.active_job_id]);

  // -- field mounting (app-wide) --
  // Previously only Data Explorer mounted fields and it cleared them on every visit, so other pages
  // lost them after navigation. Mounting here keeps the selected datasets' fields loaded everywhere.
  // A dataset is cached only once it has rows (or the catalog confirms it has none), so a dataset
  // selected before its fields were fetched is mounted as soon as they become available.
  const [mount, setMount] = useState<MountState>({ busy: false, done: 0, total: 0, mounted: 0, perDataset: 0 });
  const [fieldsTick, setFieldsTick] = useState(0);
  const mounted = useRef<{ key: string; byDs: Map<string, { limit: number; fields: Field[] }> }>({ key: "", byDs: new Map() });
  const mountRequest = useRef(0);
  const selFieldsRef = useRef(selFields); selFieldsRef.current = selFields;
  const remountDatasets = (ids: string[]) => { ids.forEach((id) => mounted.current.byDs.delete(id)); setFieldsTick((t) => t + 1); };
  const ctxKey = `${ctx.instrument}|${ctx.region}|${ctx.delay}|${ctx.universe}`;
  const readyKey = datasets.filter((d) => selDatasets.includes(d.id) && d.fields_ready).map((d) => `${d.id}:${d.field_status || ""}`).join("|");
  useEffect(() => {
    if (transferStudy) return;   // a transfer study supplies its own fields
    const requestId = ++mountRequest.current;
    const selected = [...selDatasets];
    if (mounted.current.key !== ctxKey) mounted.current = { key: ctxKey, byDs: new Map() };
    const byDs = mounted.current.byDs;
    const keep = new Set(selected);
    const removed = [...byDs.keys()].filter((id) => !keep.has(id));
    if (removed.length) {
      const gone = new Set(removed.flatMap((id) => byDs.get(id)!.fields.map((f) => f.id)));
      removed.forEach((id) => byDs.delete(id));
      const still = new Set([...byDs.values()].flatMap((v) => v.fields.map((f) => f.id)));
      const current = selFieldsRef.current;
      const kept = selected.length ? current.filter((id) => !gone.has(id) || still.has(id)) : [];
      if (kept.length !== current.length) setSelFields(kept);
    }
    if (!selected.length) { byDs.clear(); setFields([]); setMount({ busy: false, done: 0, total: 0, mounted: 0, perDataset: 0 }); return; }
    const CLIENT_FIELD_BUDGET = 12000;
    const perDataset = Math.max(25, Math.min(1500, Math.floor(CLIENT_FIELD_BUDGET / Math.max(1, selected.length))));
    // A larger selection lowers the per-dataset budget; trimming the first N rows equals fetching with limit N.
    for (const entry of byDs.values()) if (entry.limit > perDataset) { entry.fields = entry.fields.slice(0, perDataset); entry.limit = perDataset; }
    const publish = () => {
      const byId = new Map<string, Field>();
      for (const id of selected) for (const f of byDs.get(id)?.fields || []) byId.set(f.id, f);
      setFields([...byId.values()]);
      return byId.size;
    };
    const missing = selected.filter((id) => !byDs.has(id));
    const already = selected.length - missing.length;
    setMount({ busy: missing.length > 0, done: already, total: selected.length, mounted: publish(), perDataset });
    if (!missing.length) return;
    let cancelled = false;
    (async () => {
      for (let i = 0; i < missing.length; i++) {
        if (cancelled || requestId !== mountRequest.current) return;
        const did = missing[i];
        const q = new URLSearchParams({ dataset_ids: did, instrument: ctx.instrument, region: ctx.region,
          delay: String(ctx.delay), universe: ctx.universe, limit: String(perDataset), offset: "0" });
        const d = await api.get<any>(`/catalog/fields?${q}`);
        if (cancelled || requestId !== mountRequest.current) return;
        if (!d.error && ((d.fields || []).length || d.catalog?.fields_ready)) byDs.set(did, { limit: perDataset, fields: d.fields || [] });
        setMount({ busy: true, done: already + i + 1, total: selected.length, mounted: publish(), perDataset });
        // Yield for paint; the timer keeps mounting going in a background tab (rAF pauses there).
        await new Promise<void>((resolve) => { const frame = requestAnimationFrame(() => resolve()); window.setTimeout(() => { cancelAnimationFrame(frame); resolve(); }, 100); });
      }
      if (!cancelled && requestId === mountRequest.current) setMount((m) => ({ ...m, busy: false }));
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selDatasets.join("|"), ctxKey, fieldsTick, readyKey, !!transferStudy]);

  const uniq = <T,>(a: T[]) => [...new Set(a)];
  const value = useMemo<Research>(() => ({
    ctx, setCtx, options, datasets, setDatasets, fields, setFields,
    selDatasets, setSelDatasets, selFields, setSelFields, mount, remountDatasets, pending, setPending, evolutionPending, setEvolutionPending,
    transferStudy,setTransferStudy,exitTransferStudy,
    flow, setFlow, clearFlow,
    instruments: () => uniq(options.map((r) => r.instrument)),
    regions: (inst) => uniq(options.filter((r) => !inst || r.instrument === inst).map((r) => r.region)),
    delays: (inst, region) =>
      uniq(options.filter((r) => r.instrument === inst && r.region === region).map((r) => r.delay)).sort((a, b) => a - b),
    universes: (inst, region, delay) => {
      let rr = options.filter((r) => r.instrument === inst && r.region === region && r.delay === delay);
      if (!rr.length) rr = options.filter((r) => r.instrument === inst && r.region === region);
      return uniq(rr.flatMap((r) => r.universes));
    },
  }), [ctx, options, datasets, fields, selDatasets, selFields, mount, pending, evolutionPending, flow,transferStudy]);

  // Header market information does not subscribe to large field/selection/expression updates.
  const exitRef = useRef(exitTransferStudy);
  exitRef.current = exitTransferStudy;
  const market = useMemo(() => ({ctx, transferStudy, exitTransferStudy: () => exitRef.current()}), [ctx, transferStudy]);
  return <MarketCtx.Provider value={market}><ResearchCtx.Provider value={value}>{children}</ResearchCtx.Provider></MarketCtx.Provider>;
}
