import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { AlphaCell } from "../../lib/AlphaCell";
import { useToast } from "../../lib/toast";
import { useResearch } from "../../lib/store";

const num = (v: any) => (v == null ? "—" : (+v).toFixed(3));
const pct = (v: any) => (v == null ? "—" : (v * 100).toFixed(2) + "%");
// BRAIN reports margin as a fraction (0.0012 = 12 bps). Margin is conventionally read in bps.
const bpsNum = (v: any) => (v == null ? null : v * 10000);
const bps = (v: any) => (v == null ? "—" : (v * 10000).toFixed(1) + " bps");
// Positive near misses can be refined directly. Strong negatives are explicit inversion candidates.
const nearMiss = (r: any) => !r.passed && (r.inversion_candidate || ((r.sharpe || 0) > 1 && (r.fitness || 0) > 0.7));
const MARGIN_MIN_BPS = 5;   // "thin margin" flag: alphas earning under ~5 bps per dollar traded

interface Row {
  alpha_id: string; expr: string; region: string; delay: number; universe: string;
  sharpe: number; fitness: number; turnover: number; returns: number; margin: number; drawdown: number;
  self_corr: number; prod_corr: number;
  powerpool_corr: number; tests_failed: number; passed: boolean; reasons: string[]; tag: string;
  test_period: string; inversion_candidate: boolean; suggested_expression: string;
}

// Three-state verdict. "Passed all gates" (green) requires the metric gate AND that the
// production-correlation test has actually been RUN and is below 0.70. If prod-corr was never
// run we can only say the metrics passed — never that it cleared every gate.
type Verdict = "pass" | "metrics" | "fail";
// The verdict AND a human reason, so a row is always explicitly PASSED/FAILED with a why. After
// the prod-corr check runs, the reason names the deciding factor (prod-corr over/under 0.70).
function verdictInfo(r: Row): { state: Verdict; label: string; reason: string } {
  if (!r.passed)
    return { state: "fail", label: "Failed", reason: (r.reasons || []).join(", ") || "failed the metric gate" };
  if (r.prod_corr == null)
    return { state: "metrics", label: "Metrics only", reason: "prod-corr not checked — click Verify prod-corr" };
  if (Math.abs(r.prod_corr) >= 0.7)
    return { state: "fail", label: "Failed", reason: `prod-corr ${(+r.prod_corr).toFixed(3)} ≥ 0.70` };
  return { state: "pass", label: "Passed all gates", reason: `metrics ✓ + prod-corr ${(+r.prod_corr).toFixed(3)} < 0.70` };
}
// An alpha "needs negation" when its raw metrics are negative — the signal works inverted, so
// you'd submit -1 * it. Drawdown/margin/returns of the RAW alpha are meaningless in that case.
const needsNeg = (r: Row) => r.sharpe != null && r.sharpe < 0;

// Eval red-flags — ONLY for alphas that don't need negation (for those we recommend negating
// instead, since the raw drawdown/returns/margin would be misleading).
function evalFlags(r: Row): string[] {
  if (needsNeg(r)) return [];
  const f: string[] = [];
  if (r.drawdown != null && r.returns != null && Math.abs(r.drawdown) > Math.abs(r.returns))
    f.push("drawdown > returns");
  const mbps = bpsNum(r.margin);
  if (mbps != null && Math.abs(mbps) < MARGIN_MIN_BPS)
    f.push("thin margin");
  return f;
}
interface Insight { operator: string; count: number; avg_fitness: number; }

// Results & Analytics: filter/sort/CSV over every stored simulation result with the full
// per-metric verdict, plus the operator-fitness insights that feed generation.
export function ResultsAnalytics() {
  const { toast, toastErr } = useToast();
  const nav = useNavigate();
  const R = useResearch();
  const [rows, setRows] = useState<Row[]>([]);
  const [busyReuse, setBusyReuse] = useState("");
  const [sel, setSel] = useState<Row | null>(null);
  const [pnl, setPnl] = useState<{ points: { date: string; pnl: number }[]; max_drawdown: number } | null>(null);
  const [yearly, setYearly] = useState<any[]>([]);
  const [pnlBusy, setPnlBusy] = useState(false);

  async function openChart(r: Row) {
    if (!r.alpha_id) return toast("This result has no alpha id (didn't simulate on BRAIN).", "warn");
    setSel(r); setPnl(null); setYearly([]); setPnlBusy(true);
    const d = await api.get<any>(`/analytics/alpha/${r.alpha_id}/pnl`);
    setPnlBusy(false);
    if (d.error) return toastErr(d.error);
    setPnl(d.pnl || { points: [], max_drawdown: 0 }); setYearly(d.yearly || []);
  }

  const [prodBusy, setProdBusy] = useState(false);
  // Run BRAIN's production-correlation test (the true submission gate) for the given alphas,
  // then reload so verdicts become authoritative.
  async function runProdCorr(alphaIds: string[]) {
    const ids = [...new Set(alphaIds.filter(Boolean))];
    if (!ids.length) return toast("No metric-passing alphas with an id to check yet.", "warn");
    setProdBusy(true);
    const start = await api.post<any>("/analytics/prodcorr", { alpha_ids: ids, threshold: 0.7 });
    if (start.error || !start.job_id) { setProdBusy(false); return toastErr(start.error || "could not start"); }
    let s: any = {};
    for (; ;) { s = await api.get(`/analytics/jobs/${start.job_id}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1500)); }
    setProdBusy(false);
    if (s.status !== "done") return toastErr(s.error || s.status);
    await load();
    if (sel) { const fresh = (await api.get<any>("/analytics/results?limit=400")).results?.find((x: Row) => x.alpha_id === sel.alpha_id); if (fresh) setSel(fresh); }
    const res: any[] = s.result?.results || [];
    const passed = res.filter((x) => x.submittable).length;
    const failed = res.filter((x) => x.value != null && Math.abs(x.value) >= 0.7).length;
    const pending = res.filter((x) => x.value == null).length;   // BRAIN hasn't computed prod-corr yet
    toast(`Prod-corr checked · ${passed} passed · ${failed} failed${pending ? ` · ${pending} pending on BRAIN` : ""}.`, passed ? "ok" : "warn");
  }

  // Turn a near-miss expression back into a template ({field}/{field2}) and open it in Template
  // Studio, with the retry dataset(s) noted so the user knows which data to select.
  async function reuse(r: Row) {
    setBusyReuse(r.alpha_id || r.expr);
    const d = await api.post<any>("/generate/templatize", { expression: r.expr });   // backend strips vec_*
    setBusyReuse("");
    if (d.error) return toastErr(d.error);
    // Negative Sharpe → the NEGATED alpha is the winner: load the template negated.
    const neg = needsNeg(r);
    let tmpl: string = neg ? `-(${d.template})` : d.template;
    // Append BELOW any existing template (stack multiple reuses), replacing only an untouched example.
    const EX = ["group_zscore(ts_rank({field}, 60), subindustry)", "group_zscore(ts_regression({field}, {field2}, 120), subindustry)"];
    const prev = (() => { try { return String(JSON.parse(localStorage.getItem("ace2:tpl:text") || '""')); } catch { return ""; } })();
    const keep = prev.trim() && !EX.includes(prev.trim());
    localStorage.setItem("ace2:tpl:text", JSON.stringify(keep ? prev.replace(/\s+$/, "") + "\n" + tmpl : tmpl));
    if (!keep) localStorage.setItem("ace2:tpl:multi", JSON.stringify(!!d.multi));
    const prevDs = (() => { try { return JSON.parse(localStorage.getItem("ace2:tpl:retry") || "[]"); } catch { return []; } })();
    localStorage.setItem("ace2:tpl:retry", JSON.stringify([...new Set([...prevDs, ...(d.datasets || [])])]));
    toast(`Template appended${neg ? " (negated)" : ""}${d.datasets?.length ? ` — retry with: ${d.datasets.join(", ")}` : ""}.`, "ok");
    nav("/templates");
  }
  const [rate, setRate] = useState<{ passed: number; total: number; success_rate: number }>({ passed: 0, total: 0, success_rate: 0 });
  const [insights, setInsights] = useState<Insight[]>([]);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState<"all" | "pass" | "fail">("all");
  const [sort, setSort] = useState("fit_desc");
  const [testEvidence, setTestEvidence] = useState<any[]>([]);
  const [corr, setCorr] = useState<any>(null);
  const [corrBusy, setCorrBusy] = useState(false);
  const [corrYears, setCorrYears] = useState(4);
  const [corrThreshold, setCorrThreshold] = useState(0.7);

  const [ledger, setLedger] = useState<any>(null);
  const load = async () => {
    const d = await api.get<any>("/analytics/results?limit=400");
    setRows(d.results || []); setRate({ passed: d.passed, total: d.total, success_rate: d.success_rate });
    const s = await api.get<any>("/analytics/summary");
    setInsights(s.operator_insights || []);
    const l = await api.get<any>("/analytics/ledger");
    if (!l.error) setLedger(l);
    const t = await api.get<any>("/analytics/test-period");
    if (!t.error) setTestEvidence(t.comparisons || []);
  };
  useEffect(() => { load(); }, []);

  const view = useMemo(() => {
    let r = rows.filter((x) => (only === "all" || (only === "pass" ? x.passed : !x.passed)));
    const ql = q.toLowerCase();
    if (ql) r = r.filter((x) => (x.expr || "").toLowerCase().includes(ql) || (x.alpha_id || "").toLowerCase().includes(ql));
    const f = (x: Row) => x.fitness ?? -999;
    r = [...r].sort(sort === "fit_asc" ? (a, b) => f(a) - f(b)
      : sort === "sharpe" ? (a, b) => (b.sharpe ?? -999) - (a.sharpe ?? -999)
        : (a, b) => f(b) - f(a));
    return r;
  }, [rows, only, q, sort]);

  function csv() {
    if (!view.length) return toast("Nothing to export.", "warn");
    const esc = (v: any) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const head = "alpha_id,passed,region,delay,universe,neutralization,sharpe,fitness,turnover,tests_failed,tag,expression";
    const body = view.map((r: any) => [r.alpha_id, r.passed, r.region, r.delay, r.universe, r.neutralization,
      r.sharpe, r.fitness, r.turnover, r.tests_failed, r.tag, r.expr].map(esc).join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([[head, ...body].join("\n")], { type: "text/csv" }));
    a.download = `ace_results_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    toast(`Exported ${view.length} row(s).`, "ok");
  }

  const maxFit = Math.max(1, ...insights.map((i) => i.avg_fitness));

  async function runCandidateCorrelation() {
    const ids = [...new Set(rows.filter((r) => r.alpha_id && (r.passed || r.inversion_candidate)).map((r) => r.alpha_id))];
    if (ids.length < 2) return toast("Need at least two positive or inversion-candidate alphas.", "warn");
    setCorrBusy(true);
    const start = await api.post<any>("/analytics/correlation", { alpha_ids: ids, threshold: corrThreshold, years: corrYears });
    if (start.error || !start.job_id) { setCorrBusy(false); return toastErr(start.error || "Could not start correlation."); }
    let s:any={}; for(;;){s=await api.get(`/analytics/jobs/${start.job_id}`);if(s.status!=="running")break;await new Promise(r=>setTimeout(r,1400))}
    setCorrBusy(false); if(s.status!=="done")return toastErr(s.error||s.status); setCorr(s.result);
  }

  function simulateNegated(r: Row) {
    R.setPending([r.suggested_expression || `-(${r.expr})`]);
    toast("Negated expression queued. Re-simulate it before treating the direction as valid.", "ok");
    nav("/simulate");
  }

  function researchFollowup(r: Row) {
    const direction = r.inversion_candidate ? "Test the negated direction and explain why the original sign failed." : "Preserve the positive direction while improving robustness.";
    localStorage.setItem("ace2:gen:prompt", JSON.stringify(`Evidence-led follow-up for ${r.expr}\nObserved Sharpe ${r.sharpe}, Fitness ${r.fitness}, turnover ${r.turnover}, self correlation ${r.self_corr}, production correlation ${r.prod_corr}, powerpool correlation ${r.powerpool_corr}. ${direction} Generate economically distinct, simple variants using only my selected datafields; vary one mechanism at a time and state the falsification test.`));
    nav("/generate");
  }

  function evolveFromResult(r: Row) {
    R.setEvolutionPending([r.inversion_candidate ? (r.suggested_expression || `-(${r.expr})`) : r.expr]);
    nav("/evolution");
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1, minHeight: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 12 }}>
        {[
          { l: "Success rate", v: `${Math.round(rate.success_rate * 100)}%` },
          { l: "Passed metrics", v: rate.passed },
          { l: "Inversion candidates", v: rows.filter((r) => r.inversion_candidate).length },
          { l: "Holdout comparisons", v: testEvidence.length },
        ].map((k) => (
          <div key={k.l} className="panel" style={{ padding: 12 }}>
            <div className="mut" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".5px" }}>{k.l}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: "var(--acc)", marginTop: 4 }}>{k.v}</div>
          </div>
        ))}
      </div>

      {ledger && ledger.total_simulated > 0 ? (
        <div className="mut" style={{ fontSize: 12, background: "var(--surface-2)", borderRadius: 8, padding: "8px 12px" }}>
          <b>Experiment ledger:</b> {ledger.total_simulated} alphas simulated
          {ledger.by_region?.length ? " · " + ledger.by_region.map((r: any) => `${r.region} ${r.simulated}`).join(" · ") : ""}.
          {ledger.total_simulated >= 200 ? <span style={{ color: "var(--warn)" }}> ⚠ Wide sweep — a single winner here may be multiple-testing overfit; confirm it walks forward across regimes/regions.</span> : null}
        </div>
      ) : null}

      <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
        <div className="panel" style={{ padding: 14 }}>
          <div className="dx-head">
            <b>Results</b>
            <input placeholder="filter expression / id" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 160 }} />
            {(["all", "pass", "fail"] as const).map((o) => <span key={o} className={"pill" + (only === o ? " on" : "")} onClick={() => setOnly(o)}>{o}</span>)}
            <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ width: 120, padding: "4px 6px", fontSize: 12 }}>
              <option value="fit_desc">fitness ↓</option><option value="fit_asc">fitness ↑</option><option value="sharpe">Sharpe ↓</option>
            </select>
            <button className="btn ghost sm" title="Run BRAIN production-correlation for EVERY metric-passing alpha (re-checks included)"
              onClick={() => runProdCorr(rows.filter((r) => r.passed && r.alpha_id).map((r) => r.alpha_id))}
              disabled={prodBusy}>{prodBusy ? <><span className="spin" /> prod-corr…</> : "Verify prod-corr"}</button>
            <button className="btn ghost sm" onClick={csv}>CSV</button>
          </div>
          <div className="panel-scroll">
            {!view.length ? <div className="empty">No results yet — Generate → Simulate.</div> :
              <table><thead><tr><th></th><th>alpha</th><th>Sharpe</th><th>Fit</th><th>Turn</th><th>flags</th><th>verdict · why</th><th>retry</th></tr></thead>
                <tbody>{view.map((r, i) => {
                  const vi = verdictInfo(r); const vd = vi.state;
                  const vc = vd === "pass" ? "var(--ok)" : vd === "metrics" ? "var(--warn)" : "var(--bad)";
                  return (
                  <tr key={i}>
                    <td title={vi.label + " — " + vi.reason}>
                      {vd === "pass" ? <span style={{ color: "var(--ok)" }}>✓</span>
                        : vd === "metrics" ? <span style={{ color: "var(--warn)" }}>◐</span>
                          : <span style={{ color: "var(--bad)" }}>✗</span>}</td>
                    <td>{r.alpha_id ? <a href={`https://platform.worldquantbrain.com/alpha/${r.alpha_id}`} target="_blank" rel="noopener"><code>{r.alpha_id}</code></a> : "—"}
                      <div style={{ fontSize: 11, marginTop: 2 }}><AlphaCell expr={r.expr} max={40} /></div></td>
                    <td>{num(r.sharpe)}</td><td>{num(r.fitness)}</td>
                    <td style={{ color: (r.turnover != null && r.turnover > 0.7) ? "var(--bad)" : undefined }}>{r.turnover == null ? "—" : (r.turnover * 100).toFixed(0) + "%"}</td>
                    <td style={{ fontSize: 10.5, whiteSpace: "nowrap" }}>
                      {needsNeg(r) ? <span className="badge" style={{ color: "var(--warn)" }} title="Metrics are negative — recommend submitting the negated signal (multiply by -1)">↔ negate</span>
                        : evalFlags(r).map((f) => <span key={f} className="badge bad" style={{ marginRight: 3 }} title="Eval red-flag">{f === "drawdown > returns" ? "DD>Ret" : "margin<5bps"}</span>)}</td>
                    <td style={{ fontSize: 11 }}><span style={{ color: vc, fontWeight: 600 }}>{vi.label}</span>
                      <div className="mut" style={{ fontSize: 10.5 }}>{vi.reason}</div></td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {r.alpha_id ? <button className="btn ghost sm" title="Equity curve & yearly stats" onClick={() => openChart(r)}>📈</button> : null}
                      {nearMiss(r) ?
                        <button className="btn ghost sm" title="Has potential — reuse as a template with the same dataset"
                          onClick={() => reuse(r)} disabled={!!busyReuse} style={{ marginLeft: 4 }}>
                          {busyReuse === (r.alpha_id || r.expr) ? <span className="spin" /> : "⟳"}</button>
                        : null}</td>
                  </tr>);})}</tbody></table>}
          </div>
        </div>

        <div className="panel" style={{ padding: 14, minWidth: 420 }}>
          {sel ? (
            <>
              <div className="dx-head"><b>{sel.alpha_id}</b>
                <button className="btn ghost sm" onClick={()=>researchFollowup(sel)}>Alpha Lab follow-up</button>
                <button className="btn ghost sm" onClick={()=>evolveFromResult(sel)}>Evolution study</button>
                <button className="btn ghost sm" style={{ marginLeft: "auto" }} onClick={() => setSel(null)}>← Evidence</button></div>
              <div className="panel-scroll">
                {pnlBusy ? <div className="mut"><span className="spin" /> Loading equity curve…</div> :
                  !pnl?.points?.length ? <div className="empty">No PnL series available for this alpha.</div> :
                    <>
                      {(() => {
                        const pts = pnl.points, n = pts.length;
                        const ys = pts.map((p) => p.pnl), lo = Math.min(...ys), hi = Math.max(...ys), rng = hi - lo || 1;
                        const path = pts.map((p, i) => `${(i / Math.max(1, n - 1)) * 300},${60 - ((p.pnl - lo) / rng) * 56}`).join(" ");
                        return <svg viewBox="0 0 300 60" width="100%" height="90" preserveAspectRatio="none" style={{ background: "var(--surface-2)", borderRadius: 8 }}>
                          <polyline points={path} fill="none" stroke="var(--acc)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
                        </svg>;
                      })()}
                      <div className="mut" style={{ fontSize: 11, marginTop: 4 }}>
                        Cumulative PnL · {pnl.points.length} days · max drawdown {pnl.max_drawdown.toLocaleString()}
                      </div>
                      <div className="dx-head" style={{ marginTop: 12 }}><b>Eval</b>
                        <span className="mut">ret {pct(sel.returns)} · margin {bps(sel.margin)} · maxDD {pct(sel.drawdown)}</span></div>
                      {needsNeg(sel)
                        ? <div style={{ fontSize: 12, color: "var(--warn)" }}>↔ <b>Promising opposite direction</b> — this raw alpha failed because Sharpe is {num(sel.sharpe)}. Negation is a new hypothesis and must be simulated. <button className="btn sm" onClick={()=>simulateNegated(sel)}>Test negated expression</button></div>
                        : evalFlags(sel).length
                          ? <div style={{ fontSize: 12, color: "var(--bad)" }}>⚠ {evalFlags(sel).join(" · ")} — weak risk/reward, review before submitting.</div>
                          : <div style={{ fontSize: 12, color: "var(--ok)" }}>✓ Drawdown within returns and margin healthy.</div>}

                      <div className="dx-head" style={{ marginTop: 12 }}><b>Submission readiness</b>
                        {sel.alpha_id ? <button className="btn ghost sm" style={{ marginLeft: "auto" }} onClick={() => runProdCorr([sel.alpha_id])} disabled={prodBusy}>
                          {prodBusy ? <><span className="spin" /> …</> : sel.prod_corr == null ? "Run prod-corr" : "Re-check prod-corr"}</button> : null}</div>
                      <div className="mut" style={{ fontSize: 12 }}>
                        Prod-corr: {sel.prod_corr == null ? <span style={{ color: "var(--warn)" }}>not checked</span>
                          : <b style={{ color: Math.abs(sel.prod_corr) < 0.7 ? "var(--ok)" : "var(--bad)" }}>{num(sel.prod_corr)}</b>}
                        {sel.prod_corr != null ? (Math.abs(sel.prod_corr) < 0.7 ? " — under 0.70 ✓" : " — ≥ 0.70 ✗") : ""}
                      </div>
                      {(() => {
                        const vi = verdictInfo(sel);
                        const c = vi.state === "pass" ? "var(--ok)" : vi.state === "metrics" ? "var(--warn)" : "var(--bad)";
                        const mark = vi.state === "pass" ? "✓" : vi.state === "metrics" ? "◐" : "✗";
                        return <div style={{ fontSize: 12, marginTop: 4, color: c, fontWeight: 600 }}>
                          {mark} {vi.label}<span style={{ fontWeight: 400 }}> — {vi.reason}</span>
                          {vi.state === "pass" ? <div className="mut" style={{ fontWeight: 400, fontSize: 11 }}>BRAIN takes one submission at a time — submit it there yourself.</div> : null}
                        </div>;
                      })()}
                      {yearly.length ? <>
                        <div className="dx-head" style={{ marginTop: 12 }}><b>Yearly stats</b></div>
                        <table style={{ fontSize: 11 }}><thead><tr>{Object.keys(yearly[0]).filter((k) => k !== "alpha_id").slice(0, 5).map((k) => <th key={k}>{k}</th>)}</tr></thead>
                          <tbody>{yearly.map((y, i) => <tr key={i}>{Object.keys(yearly[0]).filter((k) => k !== "alpha_id").slice(0, 5).map((k) => <td key={k}>{typeof y[k] === "number" ? (+y[k]).toFixed(2) : String(y[k])}</td>)}</tr>)}</tbody></table>
                      </> : null}
                    </>}
              </div>
            </>
          ) : (<>
          <div className="dx-head"><b>Evidence workspace</b><span className="mut">positive performance · robustness · correlation</span></div>
          <div className="panel-scroll">
            <div className="dx-head"><b>Test-period retention</b><span className="mut">same expression and configuration</span></div>
            {!testEvidence.length ? <div className="empty">Run an expression once with no test period and again with a Simulation test-period preset. ACE will compare Sharpe retention here.</div> :
              <table><thead><tr><th>alpha</th><th>period</th><th>base</th><th>test</th><th>retention</th></tr></thead><tbody>{testEvidence.slice(0,12).map((x:any,i:number)=><tr key={i}><td><code>{x.test_alpha_id||"—"}</code></td><td>{x.test_period}</td><td>{num(x.baseline_sharpe)}</td><td>{num(x.test_sharpe)}</td><td><span className={"badge "+(x.assessment.includes("strong")?"ok":x.assessment.includes("failed")?"bad":"")}>{x.sharpe_retention==null?"—":Math.round(x.sharpe_retention*100)+"%"} · {x.assessment}</span></td></tr>)}</tbody></table>}
            <div className="mut" style={{fontSize:11,marginBottom:10}}>This is test-period holdout evidence, not a guarantee of future out-of-sample performance. Prefer stable positive Sharpe with a modest drop over a sign reversal.</div>
            <div className="dx-head"><b>Candidate diversification</b><span className="mut">absolute pairwise PnL correlation</span></div>
            <div className="dx-filters"><label className="fld"><span>Years</span><input type="number" min="1" max="10" value={corrYears} onChange={e=>setCorrYears(+e.target.value||4)}/></label><label className="fld"><span>|corr| limit</span><input type="number" min="0" max="1" step=".05" value={corrThreshold} onChange={e=>setCorrThreshold(+e.target.value||.7)}/></label><button className="btn sm" onClick={runCandidateCorrelation} disabled={corrBusy}>{corrBusy?<><span className="spin"/> Checking…</>:"Build correlation matrix"}</button></div>
            {corr?<><div className="mut" style={{fontSize:11}}>Largest mutually compatible set: <b>{corr.best_set?.join(", ")||"—"}</b> · {corr.days} trading days</div>{corr.alpha_ids?.length<=12?<table><thead><tr><th></th>{corr.alpha_ids.map((x:string)=><th key={x}>{x.slice(0,5)}</th>)}</tr></thead><tbody>{corr.matrix.map((row:any[],i:number)=><tr key={i}><th>{corr.alpha_ids[i].slice(0,5)}</th>{row.map((v:number|null,j:number)=><td key={j} style={{color:v!=null&&Math.abs(v)>=corrThreshold?"var(--bad)":undefined}}>{v==null?"—":v.toFixed(2)}</td>)}</tr>)}</tbody></table>:<div className="mut">Matrix hidden above 12 alphas; use the compatible set.</div>}<div className="mut" style={{fontSize:11}}>Negating an alpha flips correlation signs but does not reduce |correlation|. Signed values are shown so negative relationships remain visible.</div></>:null}
            <div className="dx-head" style={{marginTop:12}}><b>Operator evidence</b><span className="mut">average signed fitness</span></div>
            {!insights.length ? <div className="empty">Not enough data yet (≥2 uses per operator).</div> :
              <table><thead><tr><th>operator</th><th>uses</th><th>avg</th></tr></thead>
                <tbody>{insights.map((o) => (
                  <tr key={o.operator}><td><code>{o.operator}</code></td><td>{o.count}</td>
                    <td><div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <div style={{ height: 6, borderRadius: 3, background: "var(--acc)", width: `${Math.round(60 * o.avg_fitness / maxFit)}px` }} />
                      <span className="mut">{o.avg_fitness}</span></div></td></tr>))}</tbody></table>}
          </div>
          </>)}
        </div>
      </div>
    </div>
  );
}
