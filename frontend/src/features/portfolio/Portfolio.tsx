import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";

interface Corr {
  alpha_ids: string[]; threshold: number; days: number;
  matrix: (number | null)[][]; correlated_pairs: { a: string; b: string; correlation: number }[];
  clusters: string[][]; best_set: string[]; missing: string[];
}

// Correlation & Portfolio: pairwise PnL correlation of your passing alphas, and the
// largest mutually-uncorrelated set you can submit together. The studio never submits —
// it just tells you which set is safe; you submit on BRAIN yourself.
export function Portfolio() {
  const { toast, toastErr } = useToast();
  const [ids, setIds] = useState("");
  const [threshold, setThreshold] = useState(0.7);
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState("");
  const [c, setC] = useState<Corr | null>(null);
  const jobRef = useRef("");

  useEffect(() => {
    api.get<{ alpha_ids: string[] }>("/analytics/passed").then((d) => {
      if (d.alpha_ids?.length) setIds(d.alpha_ids.join("\n"));
    });
  }, []);

  const list = ids.split("\n").map((s) => s.trim()).filter(Boolean);

  async function run() {
    if (list.length < 2) return toast("Give at least two alpha ids (passing alphas prefill here).", "warn");
    setBusy(true); setC(null); setProg("starting…");
    const start = await api.post<{ job_id: string; error?: string }>("/analytics/correlation", { alpha_ids: list, threshold });
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "could not start"); }
    jobRef.current = start.job_id;
    let s: any = {};
    for (;;) { s = await api.get(`/analytics/jobs/${start.job_id}`); if (s.message) setProg(s.message); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    setBusy(false); setProg("");
    if (s.status !== "done") return toastErr(s.error || s.status);
    setC(s.result); toast(`Largest uncorrelated set: ${s.result?.best_set?.length ?? 0} alpha(s).`, "ok");
  }

  const cell = (v: number | null) =>
    v == null ? "—" : v.toFixed(2);
  const bg = (v: number | null) => v != null && c && v >= c.threshold ? "#cf4b4b26" : "transparent";

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      <div className="panel" style={{ padding: 14, maxWidth: 320 }}>
        <div className="dx-head"><b>Alphas</b><span className="mut">{list.length}</span></div>
        <div className="mut" style={{ fontSize: 12, marginBottom: 6 }}>Passing alphas are prefilled. One id per line.</div>
        <textarea value={ids} onChange={(e) => setIds(e.target.value)} style={{ flex: 1, minHeight: 200 }} className="panel-scroll" />
        <div style={{ display: "flex", gap: 8, alignItems: "end", marginTop: 8 }}>
          <label className="fld" style={{ width: 100 }}><span>Threshold</span>
            <input type="number" step="0.05" value={threshold} onChange={(e) => setThreshold(+e.target.value || 0.7)} /></label>
          <button className="btn" style={{ flex: 1 }} onClick={run} disabled={busy}>
            {busy ? <><span className="spin" /> {prog}</> : "Find uncorrelated set"}</button>
        </div>
      </div>

      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Correlation</b>{c ? <span className="mut">{c.alpha_ids.length} alphas · {c.days} days</span> : null}</div>
        <div className="panel-scroll">
          {!c ? <div className="empty">Run to see the correlation matrix and the largest set of alphas you can submit together.</div> :
            <>
              <div className="panel" style={{ padding: "10px 12px", boxShadow: "none", background: "var(--acc-weak)", borderColor: "var(--acc)", marginBottom: 10 }}>
                <b style={{ color: "var(--acc)" }}>Largest uncorrelated set: {c.best_set.length}</b>
                {c.best_set.length ? <div className="mut" style={{ fontSize: 12, marginTop: 3 }}>{c.best_set.join(", ")}</div> : null}
                <div className="mut" style={{ fontSize: 11, marginTop: 4 }}>Pairs ≥ {c.threshold} (highlighted) can't be submitted together. Submit this set on BRAIN yourself.</div>
              </div>
              {c.alpha_ids.length <= 14 ?
                <table><thead><tr><th></th>{c.alpha_ids.map((id) => <th key={id}>{id.slice(0, 5)}</th>)}</tr></thead>
                  <tbody>{c.matrix.map((row, i) => (
                    <tr key={i}><th>{c.alpha_ids[i].slice(0, 5)}</th>
                      {row.map((v, j) => <td key={j} style={{ background: bg(v), textAlign: "center" }}>{cell(v)}</td>)}</tr>))}</tbody></table>
                : <div className="mut" style={{ fontSize: 12 }}>Matrix hidden ({c.alpha_ids.length} alphas — too wide). The set above is the takeaway.</div>}
              {c.missing.length ? <div className="mut" style={{ fontSize: 11, marginTop: 8 }}>No PnL for: {c.missing.join(", ")}</div> : null}
            </>}
        </div>
      </div>
    </div>
  );
}
