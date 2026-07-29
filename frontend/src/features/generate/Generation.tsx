import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { useToast } from "../../lib/toast";

// Generation v2: deep single-field extraction or ≤2-category multi-field, both LLM-driven,
// validated/repaired server-side, and steered by the personal diversity engine.
export function Generation() {
  const R = useResearch();
  const nav = useNavigate();
  const { toast, toastErr } = useToast();
  const [mode, setMode] = useState<"single" | "multi">("single");
  const [prompt, setPrompt] = useState("");
  const [maxOps, setMaxOps] = useState(4);
  const [n, setN] = useState(12);
  const [busy, setBusy] = useState(false);
  const [valid, setValid] = useState<string[]>([]);
  const [rejected, setRejected] = useState<{ expr: string; issues: string[] }[]>([]);
  const [meta, setMeta] = useState<{ provider?: string; used?: string[] }>({});
  const [libPrompts, setLibPrompts] = useState<{ id: number; name: string; body: string }[]>([]);

  useEffect(() => { api.get<any>("/generate/prompts?scope=generate").then((d) => setLibPrompts(d.prompts || [])); }, []);

  const selFields = R.fields.filter((f) => R.selFields.includes(f.id));
  const dsById = Object.fromEntries(R.datasets.map((d) => [d.id, d]));
  const fieldCategory: Record<string, string> = {};
  selFields.forEach((f) => { const c = f.dataset_id && dsById[f.dataset_id]?.category_id; if (c) fieldCategory[f.id] = c; });
  const dsNames = R.datasets.filter((d) => R.selDatasets.includes(d.id)).map((d) => d.name || d.id);
  const nCats = new Set(Object.values(fieldCategory)).size;

  async function run() {
    if (!selFields.length) return toast("Select datafields in Data Explorer first.", "warn");
    setBusy(true); setValid([]); setRejected([]);
    const start = await api.post<{ job_id: string; error?: string }>("/generate/run", {
      mode, prompt, region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument,
      universe: R.ctx.universe, dataset_names: dsNames,
      fields: selFields.map((f) => ({ id: f.id, type: f.type, description: f.description })),
      categories: fieldCategory, max_operators: maxOps, n,
    });
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "could not start"); }
    let s: any = {};
    for (;;) { s = await api.get(`/generate/jobs/${start.job_id}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    setBusy(false);
    if (s.status !== "done") return toastErr(s.error || s.status);
    const r = s.result || {};
    setValid(r.valid || []); setRejected(r.rejected || []);
    setMeta({ provider: r.provider, used: r.operators_used });
    toast(`${(r.valid || []).length} valid via ${r.provider} · ${r.operators_used?.length || 0} distinct operators.`);
  }

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      {/* setup */}
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Generation</b>
          <span className="mut">{selFields.length} field(s) · {nCats} categor{nCats === 1 ? "y" : "ies"} · {R.ctx.region} D{R.ctx.delay}</span></div>

        <div className="dx-filters" style={{ marginBottom: 8 }}>
          <span className={"pill" + (mode === "single" ? " on" : "")} onClick={() => setMode("single")}>Single field (deep extraction)</span>
          <span className={"pill" + (mode === "multi" ? " on" : "")} onClick={() => setMode("multi")}>Multi field (≤2 categories)</span>
        </div>
        {mode === "multi" && nCats > 2 &&
          <div className="mut" style={{ fontSize: 12, color: "var(--warn)", marginBottom: 8 }}>
            {nCats} categories selected — expressions will be restricted to at most 2 per expression.</div>}

        <label className="fld"><span>Instruction (optional — Research Lab pushes land here)</span>
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} style={{ minHeight: 90 }}
            placeholder="Describe the economic ideas to explore, or leave blank for grounded auto-generation." /></label>

        {libPrompts.length > 0 &&
          <div className="dx-filters wrap" style={{ marginTop: 8 }}>
            <span className="mut" style={{ fontSize: 11 }}>from library:</span>
            {libPrompts.slice(0, 6).map((p) => <span key={p.id} className="pill" onClick={() => setPrompt(p.body)}>{p.name.slice(0, 22)}</span>)}
          </div>}

        <div style={{ display: "flex", gap: 8, alignItems: "end", marginTop: 10 }}>
          <label className="fld" style={{ width: 84 }}><span>Max ops</span>
            <input type="number" min={1} max={12} value={maxOps} onChange={(e) => setMaxOps(Math.max(1, Math.min(12, +e.target.value || 4)))} /></label>
          <label className="fld" style={{ width: 84 }}><span>Count</span>
            <input type="number" min={1} max={40} value={n} onChange={(e) => setN(Math.max(1, Math.min(40, +e.target.value || 12)))} /></label>
          <button className="btn" onClick={run} disabled={busy} style={{ flex: 1 }}>
            {busy ? <><span className="spin" /> generating…</> : "✦ Generate"}</button>
        </div>
        {meta.used?.length ? <div className="mut" style={{ fontSize: 11, marginTop: 8 }}>operators this batch: {meta.used.join(", ")}</div> : null}
      </div>

      {/* results */}
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Expressions</b>
          {valid.length ? <span className="mut">{valid.length} valid · {rejected.length} rejected</span> : null}
          {valid.length ? <button className="btn sm" style={{ marginLeft: "auto" }}
            onClick={() => { R.setPending(valid); nav("/simulate"); }}>Send {valid.length} to Simulate →</button> : null}
          {valid.length ? <button className="btn ghost sm"
            onClick={() => { navigator.clipboard?.writeText(valid.join("\n")); toast("Copied."); }}>Copy</button> : null}
        </div>
        <div className="panel-scroll">
          {!valid.length && !rejected.length ? <div className="empty">Pick fields, choose a mode, and Generate. Single-field extracts signal from one field every way; multi-field combines up to two categories.</div> :
            <>
              {valid.map((e, i) => <code key={i} style={{ display: "block", padding: "6px 8px", borderBottom: "1px solid var(--line)" }}>{e}</code>)}
              {rejected.length > 0 && <>
                <div className="dx-head" style={{ marginTop: 10 }}><span className="mut">Rejected ({rejected.length})</span></div>
                {rejected.slice(0, 8).map((r, i) => (
                  <div key={i} style={{ padding: "4px 8px", fontSize: 12 }}>
                    <code className="mut">{r.expr.slice(0, 60)}</code> <span style={{ color: "var(--bad)" }}>{r.issues.join(", ")}</span></div>))}
              </>}
            </>}
        </div>
      </div>
    </div>
  );
}
