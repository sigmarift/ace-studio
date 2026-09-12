import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api";

// The research context that flows into every screen: market coordinates plus the working
// set of datasets and fields. Persisted to localStorage so a reload never loses the setup.

export interface Ctx { instrument: string; region: string; delay: number; universe: string; }
export interface Dataset {
  id: string; name?: string; description?: string; coverage?: number;
  valueScore?: number; alphaCount?: number; category_id?: string; category_name?: string;
}
export interface Field {
  id: string; description?: string; type?: string; alphaCount?: number;
  is_virgin?: boolean; dataset_id?: string; prefix?: string; coverage?: number; dateCoverage?: number;
}
export interface OptRecord {
  instrument: string; region: string; delay: number; universes: string[]; neutralizations: string[];
}

// A cross-screen guided-workflow handoff (e.g. Strategy Atlas → Data Explorer → Generation).
export interface Flow { goal: string; datasets: string[]; promptName: string; promptBody: string; }
/** @deprecated Compatibility shim for old saved UI state. Market Transfer is removed. */
export interface TransferStudy { id:number; name:string; mode:"regions"|"delays"; instrument:string; status:string; current_stage:string; active_job_id:string; contexts:(Ctx&{neutralizations?:string[]})[]; datasets:Dataset[]; selected_dataset_ids:string[]; fields:Field[]; selected_field_ids:string[]; settings?:Record<string,any>; }


interface Research {
  ctx: Ctx;
  setCtx: (patch: Partial<Ctx>) => void;
  options: OptRecord[];
  datasets: Dataset[]; setDatasets: (d: Dataset[]) => void;
  fields: Field[]; setFields: (f: Field[]) => void;
  selDatasets: string[]; setSelDatasets: (v: string[]) => void;
  selFields: string[]; setSelFields: (v: string[]) => void;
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

const ResearchCtx = createContext<Research>(null as unknown as Research);
export const useResearch = () => useContext(ResearchCtx);

function load(): any {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; }
}

export function ResearchProvider({ children }: { children: ReactNode }) {
  const saved = load();
  const [ctx, setCtxState] = useState<Ctx>({ ...DEFAULT_CTX, ...(saved.ctx || {}) });
  const [options, setOptions] = useState<OptRecord[]>(saved.options || []);
  // Drop a stale cached dataset list that predates category tags (none of the rows carry a
  // category) so it can't hide the category badges — it'll be re-fetched fresh on demand.
  const _rawDs: Dataset[] = saved.datasets || [];
  const _freshDs = _rawDs.length && !_rawDs.some((d: any) => d.category_id || d.category_name) ? [] : _rawDs;
  const [datasets, setDatasets] = useState<Dataset[]>(_freshDs);
  const [fields, setFields] = useState<Field[]>(saved.fields || []);
  const [selDatasets, setSelDatasets] = useState<string[]>(saved.selDatasets || []);
  const [selFields, setSelFields] = useState<string[]>(saved.selFields || []);
  const [pending, setPending] = useState<string[]>(saved.pending || []);
  const [evolutionPending, setEvolutionPending] = useState<string[]>([]);
  const EMPTY_FLOW: Flow = { goal: "", datasets: [], promptName: "", promptBody: "" };
  const [flow, setFlowState] = useState<Flow>(saved.flow || EMPTY_FLOW);

  useEffect(() => {
    api.get<{ records: OptRecord[] }>("/data/options").then((d) => { if(d.records?.length)setOptions(d.records); });
  }, []);

  // SQLite owns dataset/field metadata. Keeping large copies in localStorage made every field
  // selection stringify thousands of rows on the UI thread and could exceed browser quota.
  // Persist only lightweight working state; Data Explorer mounts metadata for the active context.
  useEffect(() => {
    const snap = { ctx, options, selDatasets, selFields, pending, flow };
    try { localStorage.setItem(KEY, JSON.stringify(snap)); } catch {}
  }, [ctx, options, selDatasets, selFields, datasets, fields, pending, flow]);

  const setCtx = (patch: Partial<Ctx>) => setCtxState((c) => ({ ...c, ...patch }));
  const setFlow = (patch: Partial<Flow>) => setFlowState((f) => ({ ...f, ...patch }));
  const clearFlow = () => setFlowState(EMPTY_FLOW);
  const uniq = <T,>(a: T[]) => [...new Set(a)];
  const value = useMemo<Research>(() => ({
    ctx, setCtx, options, datasets, setDatasets, fields, setFields,
    selDatasets, setSelDatasets, selFields, setSelFields, pending, setPending, evolutionPending, setEvolutionPending,
    transferStudy:null,setTransferStudy:()=>{},exitTransferStudy:async()=>{},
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
  }), [ctx, options, datasets, fields, selDatasets, selFields, pending, evolutionPending, flow]);

  return <ResearchCtx.Provider value={value}>{children}</ResearchCtx.Provider>;
}
