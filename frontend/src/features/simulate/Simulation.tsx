import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { usePersistentState } from "../../lib/persist";
import { useToast } from "../../lib/toast";

const intOr = (v: any, d: number) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const num = (v: any) => (v == null ? "—" : (+v).toFixed(3));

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
  const [gate, setGate] = usePersistentState("sim:gate", { sharpe: 1.58, fitness: 1.0, max_turnover: 0.7, max_corr: 0.7 });
  const [winAbove, setWinAbove] = usePersistentState("sim:winabove", 2.0);
  const [checkSub, setCheckSub] = usePersistentState("sim:checksub", false);
  const [rangeFrom, setRangeFrom] = usePersistentState("sim:rangefrom", 1);
  const [rangeTo, setRangeTo] = usePersistentState("sim:rangeto", 0);   // 0 = to the end
  // engine settings — every one is toggleable and persisted
  const [pasteur, setPasteur] = usePersistentState("sim:pasteur", "ON");
  const [nanH, setNanH] = usePersistentState("sim:nan", "OFF");
  const [maxTrade, setMaxTrade] = usePersistentState("sim:maxtrade", "OFF");
  // tags live in Settings' localStorage keys (shared)
  const [tag, setTag] = useState(() => localStorage.getItem("ace2-tag") || "");
  const [winnerTag, setWinnerTag] = useState(() => localStorage.getItem("ace2-winnertag") || "");

  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<{ done: number; total: number; msg: string } | null>(null);
  const [res, setRes] = usePersistentState<any | null>("sim:res", null);
  const [jobId, setJobId] = usePersistentState<string>("sim:job", "");
  const jobRef = useRef<string>(jobId);
  jobRef.current = jobId;

  const universes = R.universes(R.ctx.instrument, R.ctx.region, R.ctx.delay);
  const neutOpts = useMemo(() => {
    const recs = (R.options || []).filter((o) => o.instrument === R.ctx.instrument && o.region === R.ctx.region);
    return [...new Set(recs.flatMap((o) => o.neutralizations))];
  }, [R.options, R.ctx]);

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

  // Reconnect to a job that's still running (survives navigation + reload).
  useEffect(() => {
    if (jobId) { setBusy(true); poll(jobId); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = (arr: string[], v: string, set: (x: string[]) => void) =>
    set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const flip = (v: string, on: string, off: string) => (v === on ? off : on);

  const allExprs = expr.split("\n").map((s) => s.trim()).filter(Boolean);
  // Simulate only a slice (1-based, inclusive); rangeTo 0 means "to the end".
  const from = Math.max(1, rangeFrom);
  const to = rangeTo > 0 ? rangeTo : allExprs.length;
  const exprs = allExprs.slice(from - 1, to);

  async function poll(id: string) {
    let s: any = {};
    for (; ;) {
      s = await api.get(`/simulate/jobs/${id}`);
      if (s.error && s.status === undefined) break;   // job gone (e.g. backend restarted)
      if (s.total || s.done) setProg({ done: s.done || 0, total: s.total || 0, msg: s.message || "" });
      if (s.status !== "running") break;
      await new Promise((r) => setTimeout(r, 1400));
    }
    setBusy(false); setProg(null); setJobId("");
    if (s.status === "error") return toastErr(s.error);
    if (!s.result) return;   // job vanished; nothing to show
    setRes(s.result);
    if (s.result.passed) toast(`${s.result.passed} of ${s.result.simulated} passed the gate · ${s.result.tagged || 0} tagged.`, "ok");
    else toast(`${s.result.simulated} simulated · none passed the gate yet.`, "warn");
  }

  async function run() {
    if (!exprs.length) return toast("Add expressions (from Generation, or paste).", "warn");
    if (!unis.length || !neuts.length) return toast("Pick at least one universe and neutralization.", "warn");
    localStorage.setItem("ace2-tag", tag); localStorage.setItem("ace2-winnertag", winnerTag);
    setBusy(true); setRes(null); setProg({ done: 0, total: 0, msg: "starting…" });
    const start = await api.post<{ job_id: string; error?: string }>("/simulate/run", {
      expressions: exprs, region: R.ctx.region, delay: R.ctx.delay, universes: unis, neutralizations: neuts,
      decay, truncation: trunc, concurrency: conc, limit_of_multi: multi,
      pasteurization: pasteur, nan_handling: nanH, max_trade: maxTrade, unit_handling: "VERIFY",
      min_sharpe: gate.sharpe, min_fitness: gate.fitness,
      max_turnover: gate.max_turnover, max_corr: gate.max_corr, tag, winner_tag: winnerTag,
      tag_winners_above: winAbove, check_submission: checkSub,
    });
    if (start.error || !start.job_id) { setBusy(false); return toastErr(start.error || "Could not start."); }
    setJobId(start.job_id);
    poll(start.job_id);
  }

  async function stop() { if (jobRef.current) await api.post(`/simulate/jobs/${jobRef.current}/cancel`); }

  const Pill = ({ on, label, onClick, title }: { on: boolean; label: string; onClick: () => void; title?: string }) =>
    <span className={"pill" + (on ? " on" : "")} onClick={onClick} title={title}>{label}</span>;

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      {/* settings */}
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Simulation</b>
          <span className="mut">{R.ctx.region} · D{R.ctx.delay} · {exprs.length}{exprs.length !== allExprs.length ? ` of ${allExprs.length}` : ""} expr</span>
          {busy ? <span className="badge ok" style={{ marginLeft: "auto" }}>running</span> : null}</div>
        <label className="fld"><span>Expressions (One Per Line — From Generation)</span>
          <textarea value={expr} onChange={(e) => setExpr(e.target.value)} style={{ minHeight: 92 }} /></label>

        <label style={{ fontSize: 11, color: "var(--mut)", marginTop: 8, display: "block" }}>Universes</label>
        <div className="dx-filters wrap">{universes.map((u) =>
          <span key={u} className={"pill" + (unis.includes(u) ? " on" : "")} onClick={() => toggle(unis, u, setUnis)}>{u}</span>)}</div>
        <label style={{ fontSize: 11, color: "var(--mut)" }}>Neutralizations</label>
        <div className="dx-filters wrap">{neutOpts.map((nu) =>
          <span key={nu} className={"pill" + (neuts.includes(nu) ? " on" : "")} onClick={() => toggle(neuts, nu, setNeuts)}>{nu}</span>)}</div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8, marginTop: 8 }}>
          <label className="fld"><span>Decay</span><input type="number" value={decay} onChange={(e) => setDecay(intOr(e.target.value, 4))} /></label>
          <label className="fld"><span>Truncation</span><input type="number" step="0.01" value={trunc} onChange={(e) => setTrunc(+e.target.value || 0.08)} /></label>
          <label className="fld"><span>Concurrency (1–8)</span><input type="number" min={1} max={8} value={conc} onChange={(e) => setConc(Math.max(1, Math.min(8, intOr(e.target.value, 3))))} /></label>
          <label className="fld"><span>Multi-batch (2–10)</span><input type="number" min={2} max={10} value={multi} onChange={(e) => setMulti(Math.max(2, Math.min(10, intOr(e.target.value, 10))))} /></label>
          <label className="fld"><span>|Sharpe| ≥ {R.ctx.delay === 0 ? "(D0)" : ""}</span><input type="number" step="0.01" value={gate.sharpe} onChange={(e) => setGate({ ...gate, sharpe: +e.target.value || 0 })} /></label>
          <label className="fld"><span>|Fitness| ≥</span><input type="number" step="0.1" value={gate.fitness} onChange={(e) => setGate({ ...gate, fitness: +e.target.value || 0 })} /></label>
        </div>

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
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8 }}>
          <label className="fld"><span>Tag Every Alpha</span><input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="e.g. my_news" /></label>
          <label className="fld"><span>Winner Tag</span><input value={winnerTag} onChange={(e) => setWinnerTag(e.target.value)} placeholder="e.g. my_winner" /></label>
          <label className="fld"><span>Winner |fit| ≥</span><input type="number" step="0.1" value={winAbove} onChange={(e) => setWinAbove(+e.target.value || 2)} style={{ width: 80 }} /></label>
        </div>
        <div className="dx-filters" style={{ marginTop: 8 }}>
          <span className={"pill" + (checkSub ? " on" : "")} onClick={() => setCheckSub((v) => !v)}
            title="Runs BRAIN's submission checks so self/prod/powerpool correlations join the gate. Slower.">Correlation & Submission Checks</span>
        </div>

        <div className="section" style={{ fontSize: 11, color: "var(--mut)", textTransform: "uppercase", letterSpacing: ".5px", marginTop: 10 }}>Simulate A Range (Of {allExprs.length})</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 8, alignItems: "end" }}>
          <label className="fld"><span>From (1-based)</span><input type="number" min={1} value={rangeFrom} onChange={(e) => setRangeFrom(Math.max(1, intOr(e.target.value, 1)))} /></label>
          <label className="fld"><span>To (0 = end)</span><input type="number" min={0} value={rangeTo} onChange={(e) => setRangeTo(Math.max(0, intOr(e.target.value, 0)))} /></label>
          <button className="btn ghost sm" onClick={() => { setRangeFrom(1); setRangeTo(0); }}>All</button>
        </div>

        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <button className="btn" style={{ flex: 1 }} onClick={run} disabled={busy}>
            {busy ? <><span className="spin" /> Simulating…</> : "▶ Run Simulation"}</button>
          {busy ? <button className="btn ghost" onClick={stop}>Stop</button> : null}
        </div>
        {prog ? <div className="mut" style={{ fontSize: 12, marginTop: 8 }}>
          <span className="spin" /> {prog.msg} {prog.total ? `· ${prog.done}/${prog.total}` : ""}</div> : null}
      </div>

      {/* results */}
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Results</b>
          {res ? <span className="mut">{res.passed}/{res.simulated} passed the gate</span> : null}</div>
        <div className="panel-scroll">
          {!res ? <div className="empty">Run a simulation. Each alpha is judged against every gate metric; a green ✓ means it passed all of them.</div> :
            !res.results?.length ? <div className="empty">Nothing simulated (check the log / session).</div> :
              <table><thead><tr><th></th><th>Alpha</th><th>Sharpe</th><th>Fit</th><th>Turn</th><th>Uni / Neut</th><th>Why Not</th></tr></thead>
                <tbody>{res.results.map((r: any, i: number) => (
                  <tr key={i}>
                    <td>{r.passed ? <span style={{ color: "var(--ok)" }}>✓</span> : <span style={{ color: "var(--bad)" }}>✗</span>}</td>
                    <td>{r.alpha_id ? <a href={`https://platform.worldquantbrain.com/alpha/${r.alpha_id}`} target="_blank" rel="noopener"><code>{r.alpha_id}</code></a> : "—"}
                      <div className="mut sub">{(r.expr || "").slice(0, 40)}</div></td>
                    <td>{num(r.sharpe)}</td><td>{num(r.fitness)}</td><td>{r.turnover == null ? "—" : (r.turnover * 100).toFixed(0) + "%"}</td>
                    <td className="mut" style={{ fontSize: 11 }}>{r.universe}<br />{r.neutralization}</td>
                    <td className="mut" style={{ fontSize: 11 }}>{(r.reasons || []).join(", ")}</td>
                  </tr>))}</tbody></table>}
        </div>
      </div>
    </div>
  );
}
