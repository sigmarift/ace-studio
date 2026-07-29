import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { useToast } from "../../lib/toast";

const num = (v: any) => (v == null ? "—" : (+v).toFixed(2));
const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const OWN = /(?<![\w."'])own(?![\w."'])/;

// SuperAlpha — its own separated workspace. Left: build & COUNT selections (a SuperAlpha
// needs >=10 component alphas). Right: combos + settings + run, with the same success gate
// (strict on delay 0). Selections filter your OWN alphas by attributes, not datafields.
export function SuperAlpha() {
  const R = useResearch();
  const { toast, toastErr } = useToast();
  const [own, setOwn] = useState(true);
  const [sel, setSel] = useState("own && turnover < 0.2 && datafield_count <= 3");
  const [combo, setCombo] = useState("1\nstats = generate_stats(alpha); ts_ir(stats.returns, 500)");
  const [tpl, setTpl] = useState("");
  const [vars, setVars] = useState("");
  const [selLimit, setSelLimit] = useState(1000);
  const [cntOut, setCntOut] = useState<any | null>(null);
  const [cntBusy, setCntBusy] = useState(false);
  const [unis, setUnis] = useState<string[]>(["ILLIQUID_MINVOL1M"]);
  const [neuts, setNeuts] = useState<string[]>(["FAST"]);
  const [gate, setGate] = useState({ sharpe: 1.58, fitness: 1.0 });
  const [tag, setTag] = useState(() => localStorage.getItem("ace2-tag") || "");
  const [winnerTag, setWinnerTag] = useState(() => localStorage.getItem("ace2-winnertag") || "");
  const [conc, setConc] = useState(3);
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState("");
  const [res, setRes] = useState<any | null>(null);
  const [view, setView] = useState<"res" | "vars">("res");
  const [vocab, setVocab] = useState<any>({ selection_variables: [], selection_non_variables: [] });
  const jobRef = useRef("");

  const universes = R.universes(R.ctx.instrument, R.ctx.region, R.ctx.delay);
  const neutOpts = useMemo(() => [...new Set((R.options || []).filter((o) => o.instrument === R.ctx.instrument && o.region === R.ctx.region).flatMap((o) => o.neutralizations))], [R.options, R.ctx]);

  useEffect(() => { api.get<any>("/super/vocab").then(setVocab); }, []);
  useEffect(() => { api.get<any>(`/simulate/gate?delay=${R.ctx.delay}`).then((g) => setGate({ sharpe: g.sharpe, fitness: g.fitness })); }, [R.ctx.delay]);

  const applyOwn = (arr: string[]) => own ? arr.map((e) => OWN.test(e) ? e : `own && ${e}`) : arr;
  const toggle = (arr: string[], v: string, set: (x: string[]) => void) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  function parseVars() {
    const out: Record<string, string[]> = {};
    vars.split("\n").forEach((l) => { const i = l.indexOf("="); if (i < 1) return; const name = l.slice(0, i).trim(); const vals = l.slice(i + 1).split(",").map((s) => s.trim()).filter(Boolean); if (name && vals.length) out[name] = vals; });
    return out;
  }
  async function expand() {
    if (!tpl.trim()) return toast("Write a selection template with {name} placeholders.", "warn");
    const d = await api.post<any>("/super/expand", { templates: [tpl], variables: parseVars(), paired: [] });
    if (d.error) return toastErr(d.error);
    setSel([...new Set([...lines(sel), ...applyOwn(d.expressions)])].join("\n"));
    toast(`Added ${d.expressions.length} selection(s).`);
  }
  async function suggest(kind: "selection" | "combo") {
    const start = await api.post<any>("/super/suggest", { kind, region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument, universe: R.ctx.universe, n: 8, own });
    if (start.error || !start.job_id) return toastErr(start.error || "could not start");
    let s: any = {}; for (; ;) { s = await api.get(`/super/jobs/${start.job_id}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    if (s.status !== "done") return toastErr(s.error || s.status);
    const r = s.result || {};
    if (kind === "selection") setSel([...new Set([...lines(sel), ...applyOwn(r.expressions)])].join("\n"));
    else setCombo([...new Set([...lines(combo), ...r.expressions])].join("\n"));
    toast(`${r.expressions.length} ${kind}(s) added via ${r.provider}.`);
  }

  async function count() {
    if (!lines(sel).length) return toast("Write selection expressions first.", "warn");
    setCntBusy(true); setCntOut(null);
    const start = await api.post<any>("/super/selection/preview", { selections: lines(sel), region: R.ctx.region, delay: R.ctx.delay, instrument: R.ctx.instrument, selection_limit: selLimit });
    if (start.error || !start.job_id) { setCntBusy(false); return toastErr(start.error || "could not start"); }
    let s: any = {}; for (; ;) { s = await api.get(`/super/jobs/${start.job_id}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    setCntBusy(false);
    if (s.status !== "done") return toastErr(s.error || s.status);
    setCntOut(s.result);
    toast(`${s.result.usable} of ${s.result.checked} selection(s) can build a SuperAlpha.`, s.result.usable ? "ok" : "warn");
  }
  function keepUsable() {
    const keep = (cntOut?.results || []).filter((r: any) => r.usable).map((r: any) => r.selection);
    if (keep.length) { setSel(keep.join("\n")); toast(`Kept ${keep.length} usable.`); }
  }

  async function run() {
    if (!lines(sel).length || !lines(combo).length) return toast("Need selections and combos.", "warn");
    if (!unis.length || !neuts.length) return toast("Pick a universe and neutralization.", "warn");
    localStorage.setItem("ace2-tag", tag); localStorage.setItem("ace2-winnertag", winnerTag);
    setBusy(true); setRes(null); setView("res"); setProg("starting…");
    const start = await api.post<any>("/super/simulate", {
      selections: lines(sel), combos: lines(combo), region: R.ctx.region, delay: R.ctx.delay,
      instrument: R.ctx.instrument, universes: unis, neutralizations: neuts, selection_limit: selLimit,
      concurrency: conc, min_sharpe: gate.sharpe, min_fitness: gate.fitness, tag, winner_tag: winnerTag,
    });
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "could not start"); }
    jobRef.current = start.job_id;
    let s: any = {}; for (; ;) { s = await api.get(`/super/jobs/${start.job_id}`); if (s.message) setProg(`${s.message}${s.total ? ` · ${s.done}/${s.total}` : ""}`); if (s.status !== "running") break; await new Promise((r) => setTimeout(r, 1400)); }
    setBusy(false); setProg("");
    if (s.status === "error") return toastErr(s.error);
    setRes(s.result);
    const r = s.result || {};
    if (r.passed) toast(`${r.passed}/${r.simulated} passed the gate.`, "ok");
    else toast(`${r.simulated} simulated · ${r.failed || 0} failed · none passed.`, "warn");
  }
  async function stop() { if (jobRef.current) await api.post(`/super/jobs/${jobRef.current}/cancel`); }

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      {/* build & count selections */}
      <div className="panel panel-scroll" style={{ padding: 14 }}>
        <div className="dx-head"><b>1 · Selections</b>
          <span className="mut">which of your alphas take part</span>
          <span className={"pill" + (own ? " on" : "")} style={{ marginLeft: "auto" }}
            onClick={() => { const nv = !own; setOwn(nv); const cur = lines(sel); if (cur.length) setSel([...new Set(nv ? cur.map((e) => OWN.test(e) ? e : `own && ${e}`) : cur.map((e) => e.replace(/^\s*own\s*&&\s*/, "")))].join("\n")); }}>own only</span>
          <a href="#" onClick={(e) => { e.preventDefault(); setView("vars"); }} style={{ fontSize: 12 }}>attributes?</a>
        </div>
        {view === "vars" ?
          <div className="mut" style={{ fontSize: 12 }}>
            <b>Usable attributes:</b> {(vocab.selection_variables || []).join(", ")}.<br /><br />
            <b>Rejected by the platform:</b> {(vocab.selection_non_variables || []).join(", ")} — there is no way to filter on performance.
            <div style={{ marginTop: 8 }}><span className="pill" onClick={() => setView("res")}>← back</span></div>
          </div> :
          <>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <label className="fld"><span>Template ({"{name}"} placeholders)</span><input value={tpl} onChange={(e) => setTpl(e.target.value)} placeholder='in(datacategories,"{cat}") && turnover<{tr}' /></label>
              <label className="fld"><span>Selection limit</span><input type="number" value={selLimit} onChange={(e) => setSelLimit(+e.target.value || 1000)} /></label>
            </div>
            <label className="fld" style={{ marginTop: 6 }}><span>Variables (name = a, b, c per line)</span>
              <textarea value={vars} onChange={(e) => setVars(e.target.value)} style={{ minHeight: 40 }} placeholder="cat = news, analyst&#10;tr = 0.2, 0.3" /></label>
            <div className="dx-filters" style={{ marginTop: 6 }}>
              <button className="btn ghost sm" onClick={expand}>Expand</button>
              <button className="btn ghost sm" onClick={() => suggest("selection")}>✦ Suggest</button>
            </div>
            <label className="fld" style={{ marginTop: 6 }}><span>Selection expressions ({lines(sel).length})</span>
              <textarea value={sel} onChange={(e) => setSel(e.target.value)} style={{ minHeight: 80 }} /></label>
            <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
              <button className="btn" style={{ flex: 1 }} onClick={count} disabled={cntBusy}>{cntBusy ? <><span className="spin" /> counting…</> : "Count selections (need ≥10)"}</button>
            </div>
            {cntOut ?
              <div style={{ marginTop: 8 }}>
                <div className="dx-filters"><span className="badge ok">{cntOut.usable} usable</span><span className="badge bad">{cntOut.checked - cntOut.usable} too few</span>
                  {cntOut.usable ? <button className="btn ghost sm" onClick={keepUsable}>Keep usable</button> : null}</div>
                <table style={{ marginTop: 6 }}><tbody>{(cntOut.results || []).slice(0, 12).map((r: any, i: number) => (
                  <tr key={i}><td><b style={{ color: `var(--${r.usable ? "ok" : "bad"})` }}>{r.count ?? "—"}</b></td><td><code style={{ fontSize: 11 }}>{r.selection.slice(0, 46)}</code></td></tr>))}</tbody></table>
              </div> : null}
          </>}
      </div>

      {/* combos + run + results */}
      <div className="panel panel-scroll" style={{ padding: 14 }}>
        <div className="dx-head"><b>2 · Combo & run</b><span className="mut">how they are weighted</span></div>
        <label className="fld"><span>Combo expressions (1 = equal weight)</span>
          <textarea value={combo} onChange={(e) => setCombo(e.target.value)} style={{ minHeight: 44 }} /></label>
        <div className="dx-filters" style={{ marginTop: 4 }}><button className="btn ghost sm" onClick={() => suggest("combo")}>✦ Suggest combos</button></div>

        <label style={{ fontSize: 11, color: "var(--mut)", marginTop: 8, display: "block" }}>Universes</label>
        <div className="dx-filters wrap">{universes.map((u) => <span key={u} className={"pill" + (unis.includes(u) ? " on" : "")} onClick={() => toggle(unis, u, setUnis)}>{u}</span>)}</div>
        <label style={{ fontSize: 11, color: "var(--mut)" }}>Neutralizations</label>
        <div className="dx-filters wrap">{neutOpts.map((nn) => <span key={nn} className={"pill" + (neuts.includes(nn) ? " on" : "")} onClick={() => toggle(neuts, nn, setNeuts)}>{nn}</span>)}</div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8, marginTop: 8 }}>
          <label className="fld"><span>|Sharpe| ≥ {R.ctx.delay === 0 ? "(D0)" : ""}</span><input type="number" step="0.01" value={gate.sharpe} onChange={(e) => setGate({ ...gate, sharpe: +e.target.value || 0 })} /></label>
          <label className="fld"><span>|Fitness| ≥</span><input type="number" step="0.1" value={gate.fitness} onChange={(e) => setGate({ ...gate, fitness: +e.target.value || 0 })} /></label>
          <label className="fld"><span>Concurrency (≤3)</span><input type="number" min={1} max={3} value={conc} onChange={(e) => setConc(Math.max(1, Math.min(3, +e.target.value || 3)))} /></label>
          <label className="fld"><span>Tag</span><input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="my_super" /></label>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
          <label className="fld"><span>Winner tag</span><input value={winnerTag} onChange={(e) => setWinnerTag(e.target.value)} placeholder="my_super_winner" /></label>
          <label className="fld"><span>Selection limit</span><input type="number" value={selLimit} onChange={(e) => setSelLimit(+e.target.value || 1000)} /></label>
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <button className="btn" style={{ flex: 1 }} onClick={run} disabled={busy}>{busy ? <><span className="spin" /> simulating…</> : "▶ Run SuperAlpha simulation"}</button>
          {busy ? <button className="btn ghost" onClick={stop}>Stop</button> : null}
        </div>
        {prog ? <div className="mut" style={{ fontSize: 12, marginTop: 6 }}><span className="spin" /> {prog}</div> : null}

        {res ?
          <div style={{ marginTop: 10 }}>
            <div className="dx-filters"><span className="badge ok">{res.passed} passed</span><span className="mut">of {res.simulated} · {res.failed || 0} failed</span></div>
            {(res.errors || []).length ? <div className="mut" style={{ fontSize: 11, color: "var(--bad)", margin: "4px 0" }}>{res.errors.slice(0, 2).join("; ")}</div> : null}
            <table style={{ marginTop: 6 }}><thead><tr><th></th><th>alpha</th><th>Sharpe</th><th>Fit</th><th>why not</th></tr></thead>
              <tbody>{(res.results || []).map((r: any, i: number) => (
                <tr key={i}><td>{r.passed ? <span style={{ color: "var(--ok)" }}>✓</span> : <span style={{ color: "var(--bad)" }}>✗</span>}</td>
                  <td>{r.alpha_id ? <a href={`https://platform.worldquantbrain.com/alpha/${r.alpha_id}`} target="_blank" rel="noopener"><code>{r.alpha_id}</code></a> : "—"}
                    <div className="mut" style={{ fontSize: 10 }}>{r.universe} · {r.neutralization}</div></td>
                  <td>{num(r.sharpe)}</td><td>{num(r.fitness)}</td><td className="mut" style={{ fontSize: 11 }}>{(r.reasons || []).slice(0, 1).join(", ")}</td></tr>))}</tbody></table>
          </div> : null}
      </div>
    </div>
  );
}
