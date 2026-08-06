import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { usePersistentState } from "../../lib/persist";
import { NumberInput } from "../../lib/NumberInput";
import { useToast } from "../../lib/toast";

// Generation v2: deep single-field extraction or ≤2-category multi-field, both LLM-driven,
// validated/repaired server-side, and steered by the personal diversity engine. Setup and
// results persist across navigation and reloads; a running job reconnects.
export function Generation() {
  const R = useResearch();
  const nav = useNavigate();
  const { toast, toastErr } = useToast();
  const [mode, setMode] = usePersistentState<"single" | "multi">("gen:mode", "single");
  const [econ, setEcon] = usePersistentState("gen:econ", true);   // economic-sense filter
  const [expl, setExpl] = useState<Record<number, string>>({});   // per-expression explanation
  const [explBusy, setExplBusy] = useState<number | null>(null);
  const [prompt, setPrompt] = usePersistentState("gen:prompt", "");
  const [maxOps, setMaxOps] = usePersistentState("gen:maxops", 4);
  const [n, setN] = usePersistentState("gen:n", 12);
  const [valid, setValid] = usePersistentState<string[]>("gen:valid", []);
  const [rejected, setRejected] = usePersistentState<{ expr: string; issues: string[] }[]>("gen:rejected", []);
  const [meta, setMeta] = usePersistentState<{ provider?: string; used?: string[]; fields?: string[] }>("gen:meta", {});
  const [seen, setSeen] = usePersistentState<string[]>("gen:seen", []);   // dedup across runs
  const [jobId, setJobId] = usePersistentState<string>("gen:job", "");
  const [busy, setBusy] = useState(false);
  const [rewriteBusy, setRewriteBusy] = useState(false);
  const [libPrompts, setLibPrompts] = useState<{ id: number; name: string; body: string; datasets?: string[] }[]>([]);
  const [reqDatasets, setReqDatasets] = usePersistentState<string[]>("gen:reqds", []);

  useEffect(() => { api.get<any>("/generate/prompts?scope=generate").then((d) => setLibPrompts(d.prompts || [])); }, []);
  // Reconnect a running generation job on return / reload.
  useEffect(() => { if (jobId) { setBusy(true); poll(jobId); } /* eslint-disable-next-line */ }, []);

  async function poll(id: string) {
    let s: any = {};
    for (; ;) { s = await api.get(`/generate/jobs/${id}`); if (s.error && s.status === undefined) break; if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    setBusy(false); setJobId("");
    if (s.status !== "done") { if (s.error) toastErr(s.error); return; }
    const r = s.result || {};
    // Dedup against everything generated before — only keep genuinely new expressions.
    const all: string[] = r.valid || [];
    const fresh = all.filter((e) => !seen.includes(e));
    const dups = all.length - fresh.length;
    setValid(fresh); setRejected(r.rejected || []);
    setSeen([...new Set([...seen, ...all])].slice(-2000));
    setMeta({ provider: r.provider, used: r.operators_used, fields: r.fields_used });
    toast(`${fresh.length} new via ${r.provider}${dups ? ` · ${dups} duplicate(s) skipped` : ""} · ${r.operators_used?.length || 0} operators.`);
  }

  const selFields = R.fields.filter((f) => R.selFields.includes(f.id));
  const dsById = Object.fromEntries(R.datasets.map((d) => [d.id, d]));
  const fieldCategory: Record<string, string> = {};
  selFields.forEach((f) => { const c = f.dataset_id && dsById[f.dataset_id]?.category_id; if (c) fieldCategory[f.id] = c; });
  const dsNames = R.datasets.filter((d) => R.selDatasets.includes(d.id)).map((d) => d.name || d.id);
  const nCats = new Set(Object.values(fieldCategory)).size;

  // Which datasets (by id) a saved strategy prompt needs but that aren't fetched yet.
  const fetchedIds = R.datasets.map((d) => d.id.toLowerCase());
  const missingDs = reqDatasets.filter((d) => !fetchedIds.includes(d.toLowerCase()));

  const fieldPayload = () => selFields.map((f) => ({ id: f.id, type: f.type, description: f.description, dataset_id: f.dataset_id }));

  async function autoRewrite() {
    if (!selFields.length) return toast("Select datafields in the Data Explorer first.", "warn");
    setRewriteBusy(true);
    const start = await api.post<any>("/generate/rewrite", {
      prompt, region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument, universe: R.ctx.universe,
      dataset_names: dsNames, fields: fieldPayload(), categories: fieldCategory, max_operators: maxOps, n,
    });
    if (start.error || !start.job_id) { setRewriteBusy(false); return toastErr(start.error || "Could not start."); }
    let s: any = {}; for (; ;) { s = await api.get(`/generate/jobs/${start.job_id}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    setRewriteBusy(false);
    if (s.status !== "done") return toastErr(s.error || s.status);
    if (s.result?.prompt) { setPrompt(s.result.prompt); toast("Rewrote into a rich instruction — the datasets & operators are added automatically at generation.", "ok"); }
  }

  async function explainOne(i: number, e: string) {
    if (expl[i]) { setExpl((m) => { const c = { ...m }; delete c[i]; return c; }); return; }  // toggle off
    setExplBusy(i);
    const r = await api.post<any>("/generate/explain", {
      expression: e, fields: fieldPayload(), region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument });
    setExplBusy(null);
    if (r.error) return toastErr(r.error);
    setExpl((m) => ({ ...m, [i]: r.explanation || "(no explanation)" }));
  }

  async function run() {
    if (!selFields.length) return toast("Select datafields in the Data Explorer first.", "warn");
    if (missingDs.length) return toast(`Fetch the required dataset(s) first: ${missingDs.join(", ")}.`, "warn");
    setBusy(true); setValid([]); setRejected([]);
    const start = await api.post<{ job_id: string; error?: string }>("/generate/run", {
      mode, prompt, region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument,
      universe: R.ctx.universe, dataset_names: dsNames, fields: fieldPayload(),
      categories: fieldCategory, max_operators: maxOps, n, economic_review: econ,
    });
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "Could not start."); }
    setJobId(start.job_id); poll(start.job_id);
  }

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      {/* setup */}
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Generation</b>
          <span className="mut">{selFields.length} field(s) · {nCats} categor{nCats === 1 ? "y" : "ies"} · {R.ctx.region} D{R.ctx.delay}</span></div>

        <div className="dx-filters" style={{ marginBottom: 8 }}>
          <span className={"pill" + (mode === "single" ? " on" : "")} onClick={() => setMode("single")}>Single Field (Deep Extraction)</span>
          <span className={"pill" + (mode === "multi" ? " on" : "")} onClick={() => setMode("multi")}>Multi Field (≤2 Categories)</span>
          <span className={"pill" + (econ ? " on" : "")} onClick={() => setEcon((v) => !v)}
            title="Before showing results, an LLM reviews each expression against what its datafields actually measure and drops ones with no economic sense — so you don't waste simulations. Reasons are shown under Rejected.">Economic-sense filter{econ ? " ✓" : ""}</span>
        </div>
        {mode === "multi" && nCats > 2 &&
          <div className="mut" style={{ fontSize: 12, color: "var(--warn)", marginBottom: 8 }}>
            {nCats} categories selected — expressions will be restricted to at most 2 per expression.</div>}

        <label className="fld"><span>Instruction (Optional — Research Lab Pushes Land Here)</span>
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} style={{ minHeight: 90 }}
            placeholder="Describe the economic ideas to explore, or leave blank for grounded auto-generation." /></label>

        {libPrompts.length > 0 &&
          <div className="dx-filters wrap" style={{ marginTop: 8 }}>
            <span className="mut" style={{ fontSize: 11 }}>From Library:</span>
            {libPrompts.slice(0, 8).map((p) => <span key={p.id} className="pill" title={p.name}
              onClick={() => { setPrompt(p.body); setReqDatasets(p.datasets || []); toast(`Loaded “${p.name}” (#${p.id}).`); }}>
              {p.name.length > 22 ? p.name.slice(0, 22) + "…" : p.name} <span className="mut">#{p.id}</span></span>)}
          </div>}
        {missingDs.length ? <div className="mut" style={{ fontSize: 12, color: "var(--warn)", marginTop: 8 }}>
          ⚠ This strategy needs data you haven't fetched: <b>{missingDs.join(", ")}</b>. Fetch it in the Data Explorer and select its fields before generating.
        </div> : null}

        <div className="dx-filters" style={{ marginTop: 8 }}>
          <button className="btn ghost sm" onClick={autoRewrite} disabled={rewriteBusy || busy}>
            {rewriteBusy ? <><span className="spin" /> Rewriting…</> : "✦ Auto-Rewrite Instruction"}</button>
          <span className="mut" style={{ fontSize: 11 }}>datasets & operators are added automatically</span>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "end", marginTop: 10 }}>
          <label className="fld" style={{ width: 84 }}><span>Max Ops</span>
            <NumberInput min={1} max={12} fallback={4} value={maxOps} onChange={setMaxOps} /></label>
          <label className="fld" style={{ width: 84 }}><span>Count</span>
            <NumberInput min={1} fallback={12} value={n} onChange={setN} /></label>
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
            onClick={() => { R.setPending(valid); nav("/simulate"); }}>Send {valid.length} To Simulate →</button> : null}
          {valid.length ? <button className="btn ghost sm"
            onClick={() => { navigator.clipboard?.writeText(valid.join("\n")); toast("Copied."); }}>Copy</button> : null}
        </div>
        {(meta.used?.length || meta.fields?.length) ? (
          <div className="dx-filters wrap" style={{ marginBottom: 6, fontSize: 11 }}>
            <span className="badge" style={{ background: "var(--acc-weak)", color: "var(--acc)" }}>{meta.used?.length || 0} operators</span>
            <span className="badge" style={{ background: "var(--acc-weak)", color: "var(--acc)" }}>{meta.fields?.length || 0} fields</span>
            <span className="badge" style={{ background: "var(--faint)", color: "var(--mut)" }}>{seen.length} seen total</span>
            <span className="mut" title={meta.used?.join(", ")}>{(meta.used || []).slice(0, 10).join(", ")}{(meta.used?.length || 0) > 10 ? "…" : ""}</span>
          </div>
        ) : null}
        <div className="panel-scroll">
          {!valid.length && !rejected.length ? <div className="empty">Pick fields, choose a mode, and Generate. Single-field extracts signal from one field every way; multi-field combines up to two categories.</div> :
            <>
              {valid.map((e, i) => <div key={i} style={{ borderBottom: "1px solid var(--line)", padding: "6px 8px" }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                  <code style={{ flex: 1, wordBreak: "break-all" }}>{e}</code>
                  <button className="btn ghost sm" style={{ flex: "0 0 auto" }} onClick={() => explainOne(i, e)} disabled={explBusy === i}
                    title="Explain the economic idea of this alpha">{explBusy === i ? <span className="spin" /> : (expl[i] ? "Hide" : "Explain")}</button>
                </div>
                {expl[i] ? <div className="mut" style={{ fontSize: 12, lineHeight: 1.5, marginTop: 4 }}>{expl[i]}</div> : null}
              </div>)}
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
