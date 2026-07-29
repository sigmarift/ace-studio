import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { useToast } from "../../lib/toast";

interface Hyp { idea: string; mechanism: string; sign: string; horizon: string; expression: string; }

// The Research Lab: LLM research grounded in the selected datasets/fields and region,
// optionally seeded by a research paper. It produces structured hypotheses (mechanism,
// sign, horizon, candidate expression) that the user then PUSHES to generation — research
// and building are deliberately separate steps.
export function ResearchLab() {
  const R = useResearch();
  const { toast, toastErr } = useToast();
  const [providers, setProviders] = useState<{ available: string[]; used: string[] }>({ available: [], used: [] });
  const [goal, setGoal] = useState("");
  const [n, setN] = useState(6);
  const [paperText, setPaperText] = useState("");
  const [paperName, setPaperName] = useState("");
  const [pages, setPages] = useState("");
  const [busy, setBusy] = useState(false);
  const [hyps, setHyps] = useState<Hyp[]>([]);
  const [meta, setMeta] = useState<{ provider?: string; session_id?: number }>({});
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { api.get<any>("/research/providers").then(setProviders); }, []);

  const selFields = R.fields.filter((f) => R.selFields.includes(f.id));
  const dsNames = R.datasets.filter((d) => R.selDatasets.includes(d.id)).map((d) => d.name || d.id);
  const category = [...new Set(R.datasets.filter((d) => R.selDatasets.includes(d.id)).map((d) => d.category_id).filter(Boolean))].join(", ");

  async function uploadPaper(file: File) {
    const fd = new FormData(); fd.append("file", file); fd.append("pages", pages);
    toast("Reading PDF…");
    const d = await api.upload<{ text: string; chars: number; name: string }>("/research/paper", fd);
    if (d.error) return toastErr(d.error);
    setPaperText(d.text); setPaperName(d.name);
    toast(`Loaded ${d.chars.toLocaleString()} chars from ${d.name}.`);
  }

  async function run() {
    if (!providers.available.length) return toast("No AI provider set up. Add a key in Settings.", "warn");
    if (!selFields.length) return toast("Select datafields in Data Explorer first.", "warn");
    setBusy(true); setHyps([]);
    const start = await api.post<{ job_id: string; error?: string }>("/research/run", {
      category, region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument,
      dataset_names: dsNames, fields: selFields.map((f) => ({ id: f.id, type: f.type, description: f.description })),
      goal, paper_text: paperText, paper_name: paperName, n,
    });
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "could not start"); }
    // poll
    let s: any = {};
    for (;;) {
      s = await api.get(`/research/jobs/${start.job_id}`);
      if (s.status !== "running") break;
      await new Promise((r) => setTimeout(r, 1400));
    }
    setBusy(false);
    if (s.status !== "done") return toastErr(s.error || s.status);
    const r = s.result || {};
    setHyps(r.hypotheses || []); setMeta({ provider: r.provider, session_id: r.session_id });
    toast(`${(r.hypotheses || []).length} hypotheses via ${r.provider}.`);
  }

  function pushToGenerate() {
    if (!hyps.length) return;
    const body = "Explore these researched hypotheses on the selected datafields:\n" +
      hyps.map((h, i) => `${i + 1}. ${h.idea} — ${h.mechanism} (sign ${h.sign}, ~${h.horizon}d). e.g. ${h.expression}`).join("\n");
    api.post("/research/push", {
      name: `${category || "research"} · ${R.ctx.region}`, scope: "generate", category,
      region: R.ctx.region, body, dataset_names: dsNames, research_id: meta.session_id || 0,
    }).then((d) => d.error ? toastErr(d.error) : toast("Saved as a generation prompt (Prompt Library).", "ok"));
  }

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      {/* setup */}
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Research setup</b>
          <span className="mut">{providers.available.length ? `via ${providers.used.join(", ") || providers.available.join(", ")}` : "no AI key"}</span></div>
        <div className="mut" style={{ fontSize: 12, marginBottom: 8 }}>
          {selFields.length} field(s) · {dsNames.length} dataset(s) · {R.ctx.region} D{R.ctx.delay}
          {category ? ` · ${category}` : ""}
          {selFields.length ? "" : " — pick fields in Data Explorer first."}
        </div>

        <label className="fld"><span>Goal (optional)</span>
          <textarea value={goal} onChange={(e) => setGoal(e.target.value)} style={{ minHeight: 46 }}
            placeholder="e.g. short-horizon reaction to negative news in liquid names" /></label>

        <div className="dx-head" style={{ marginTop: 10 }}><b>Research paper</b>
          <span className="mut">optional — extract a mechanism to adapt</span></div>
        <div style={{ display: "flex", gap: 8, alignItems: "end" }}>
          <label className="fld" style={{ width: 120 }}><span>Pages (e.g. 1-3,5)</span>
            <input value={pages} onChange={(e) => setPages(e.target.value)} placeholder="whole doc" /></label>
          <button className="btn ghost sm" onClick={() => fileRef.current?.click()}>Upload PDF</button>
          <input ref={fileRef} type="file" accept="application/pdf" style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadPaper(f); }} />
          {paperName ? <span className="badge ok">{paperName}</span> : null}
        </div>
        <textarea value={paperText} onChange={(e) => setPaperText(e.target.value)} style={{ minHeight: 46, marginTop: 8 }}
          placeholder="…or paste the relevant excerpt here" />

        <div style={{ display: "flex", gap: 8, alignItems: "end", marginTop: 10 }}>
          <label className="fld" style={{ width: 90 }}><span>Hypotheses</span>
            <input type="number" min={1} max={12} value={n} onChange={(e) => setN(Math.max(1, Math.min(12, +e.target.value || 6)))} /></label>
          <button className="btn" onClick={run} disabled={busy} style={{ flex: 1 }}>
            {busy ? <><span className="spin" /> researching…</> : "✦ Run research"}</button>
        </div>
      </div>

      {/* results */}
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Hypotheses</b>
          {meta.provider ? <span className="mut">via {meta.provider}</span> : null}
          {hyps.length ? <button className="btn ghost sm" style={{ marginLeft: "auto" }} onClick={pushToGenerate}>Push to Generation →</button> : null}
        </div>
        <div className="panel-scroll">
          {!hyps.length ? <div className="empty">Set up your research on the left and hit Run. Results are grounded in your selected fields and region, and can be pushed to generation.</div> :
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {hyps.map((h, i) => (
                <div key={i} className="panel" style={{ padding: "10px 12px", boxShadow: "none" }}>
                  <div style={{ fontWeight: 600 }}>{i + 1}. {h.idea}</div>
                  <div className="mut" style={{ fontSize: 12, marginTop: 3 }}>{h.mechanism}</div>
                  <div className="dx-filters" style={{ marginTop: 6, marginBottom: 4 }}>
                    {h.sign ? <span className="badge" style={{ background: "var(--acc-weak)", color: "var(--acc)" }}>sign {h.sign}</span> : null}
                    {h.horizon ? <span className="badge" style={{ background: "var(--faint)", color: "var(--mut)" }}>~{h.horizon}d</span> : null}
                  </div>
                  {h.expression ? <code style={{ display: "block", background: "var(--surface-2)", padding: "6px 8px", borderRadius: 6 }}>{h.expression}</code> : null}
                </div>
              ))}
            </div>}
        </div>
      </div>
    </div>
  );
}
