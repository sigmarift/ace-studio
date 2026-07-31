import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useResearch, type Dataset, type Field } from "../../lib/store";
import { NumberInput } from "../../lib/NumberInput";
import { useToast } from "../../lib/toast";
import "./data.css";

// Delay 0 is a real, valid delay but 0 is falsy — parse without the `|| default` trap.
const intOr = (v: any, d: number) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

// The category tag: prefer the fetched category, else derive it from the dataset id prefix
// (ids encode it — analyst4, fundamental6, socialmedia12, pv3, …), so a tag always shows.
const catOf = (d: Dataset) => d.category_id || d.category_name || (String(d.id).match(/^[a-zA-Z]+/)?.[0] || "");

export function DataExplorer() {
  const R = useResearch();
  const { toast, toastErr } = useToast();
  const [busyDs, setBusyDs] = useState(false);
  const [busyF, setBusyF] = useState(false);

  // dataset panel state
  const [dsFilter, setDsFilter] = useState("");
  // field panel state
  const [fQuery, setFQuery] = useState("");
  const [fType, setFType] = useState<"ALL" | "VECTOR" | "MATRIX">("ALL");
  const [fVirgin, setFVirgin] = useState(false);
  const [fPrefix, setFPrefix] = useState<string[]>([]);
  const [sampleN, setSampleN] = useState(50);

  const insts = R.instruments();
  const regions = R.regions(R.ctx.instrument);
  const delays = R.delays(R.ctx.instrument, R.ctx.region);
  const universes = R.universes(R.ctx.instrument, R.ctx.region, R.ctx.delay);

  // Change context but always keep delay/universe VALID for the chosen instrument+region, so a
  // fetch never sends a mismatched combination (e.g. JPN with TOP3000).
  function setCtxValid(patch: { instrument?: string; region?: string; delay?: number }) {
    const inst = patch.instrument ?? R.ctx.instrument;
    const region = patch.region ?? R.ctx.region;
    const ds = R.delays(inst, region);
    let delay = patch.delay ?? R.ctx.delay;
    if (ds.length && !ds.includes(delay)) delay = ds[0];
    const us = R.universes(inst, region, delay);
    let universe = R.ctx.universe;
    if (us.length && !us.includes(universe)) universe = us[0];
    R.setCtx({ instrument: inst, region, delay, universe });
  }

  // Once options load, snap any stale/invalid delay+universe (e.g. a persisted JPN + TOP3000) to a
  // real one for the region, so the fetch request itself sends the correct universe.
  useEffect(() => {
    if (!R.options.length) return;
    const ds = R.delays(R.ctx.instrument, R.ctx.region);
    const delay = (ds.length && !ds.includes(R.ctx.delay)) ? ds[0] : R.ctx.delay;
    const us = R.universes(R.ctx.instrument, R.ctx.region, delay);
    const universe = (us.length && !us.includes(R.ctx.universe)) ? us[0] : R.ctx.universe;
    if (delay !== R.ctx.delay || universe !== R.ctx.universe) R.setCtx({ delay, universe });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [R.options.length, R.ctx.instrument, R.ctx.region]);

  async function fetchDatasets() {
    setBusyDs(true);
    const q = new URLSearchParams({
      region: R.ctx.region || "USA", universe: R.ctx.universe || "TOP3000", delay: String(R.ctx.delay ?? 1),
      instrument_type: R.ctx.instrument || "EQUITY",
    });
    const d = await api.get<{ datasets: Dataset[]; error?: string }>(`/data/datasets?${q}`);
    setBusyDs(false);
    if (d.error) return toastErr(d.error);
    R.setDatasets(d.datasets || []);
    toast(`Loaded ${d.datasets?.length ?? 0} datasets.`);
  }

  async function fetchFields() {
    if (!R.selDatasets.length) return toast("Tick at least one dataset first.", "warn");
    setBusyF(true);
    const d = await api.post<{ fields: Field[]; count: number; vector: number; matrix: number; error?: string }>(
      "/data/datafields",
      { dataset_ids: R.selDatasets, region: R.ctx.region, universe: R.ctx.universe, delay: R.ctx.delay, instrument_type: R.ctx.instrument }
    );
    setBusyF(false);
    if (d.error) return toastErr(d.error);
    R.setFields(d.fields || []);
    setFPrefix([]);
    toast(`Fetched ${d.count} fields (${d.vector}V / ${d.matrix}M).`);
  }

  // ── dataset list ──────────────────────────────────────────────────────────────────
  const shownDatasets = R.datasets.filter((x) => {
    const q = dsFilter.toLowerCase();
    return !q || String(x.id).toLowerCase().includes(q) || String(x.name || "").toLowerCase().includes(q)
      || String(x.category_id || "").toLowerCase().includes(q);
  });
  const toggleDs = (id: string) => {
    const s = new Set(R.selDatasets);
    s.has(id) ? s.delete(id) : s.add(id);
    R.setSelDatasets([...s]);
  };
  const [dsN, setDsN] = useState(20);
  const selectAllDs = () => R.setSelDatasets([...new Set([...R.selDatasets, ...shownDatasets.map((d) => d.id)])]);
  const randomDs = () => {
    const pool = shownDatasets.map((d) => d.id).sort(() => Math.random() - 0.5).slice(0, Math.max(1, dsN));
    R.setSelDatasets(pool);
    toast(`Randomly selected ${pool.length} of ${shownDatasets.length} dataset(s).`);
  };

  // ── field faceting (prefix computed against the OTHER filters) ──────────────────────
  const fieldsBase = useMemo(() => R.fields.filter((f) => {
    if (fType !== "ALL" && String(f.type).toUpperCase() !== fType) return false;
    if (fVirgin && !f.is_virgin) return false;
    const q = fQuery.toLowerCase();
    if (q && !(String(f.id).toLowerCase().includes(q) || String(f.description || "").toLowerCase().includes(q))) return false;
    return true;
  }), [R.fields, fType, fVirgin, fQuery]);

  const prefixCounts = useMemo(() => {
    const m: Record<string, number> = {};
    fieldsBase.forEach((f) => { const p = (f.prefix || String(f.id).slice(0, 3)).toLowerCase(); if (p) m[p] = (m[p] || 0) + 1; });
    return m;
  }, [fieldsBase]);
  const prefixKeys = Object.keys(prefixCounts).sort((a, b) => prefixCounts[b] - prefixCounts[a] || a.localeCompare(b));

  const shownFields = useMemo(() =>
    fPrefix.length ? fieldsBase.filter((f) => fPrefix.includes((f.prefix || String(f.id).slice(0, 3)).toLowerCase())) : fieldsBase,
    [fieldsBase, fPrefix]);

  const togglePrefix = (p: string) => setFPrefix((x) => x.includes(p) ? x.filter((v) => v !== p) : [...x, p]);
  const toggleField = (id: string) => {
    const s = new Set(R.selFields);
    s.has(id) ? s.delete(id) : s.add(id);
    R.setSelFields([...s]);
  };
  const selectShown = () => R.setSelFields([...new Set([...R.selFields, ...shownFields.map((f) => f.id)])]);
  const sample = () => {
    const pool = shownFields.map((f) => f.id).sort(() => Math.random() - 0.5).slice(0, Math.max(1, sampleN));
    R.setSelFields(pool);
    toast(`Sampled ${pool.length} of ${shownFields.length} shown field(s).`);
  };

  const nSelV = R.fields.filter((f) => R.selFields.includes(f.id) && String(f.type).toUpperCase() === "VECTOR").length;

  return (
    <div className="dx">
      {/* context bar */}
      <div className="panel dx-ctx">
        <div className="dx-ctx-row">
          <label className="fld"><span>Instrument</span>
            <select value={R.ctx.instrument} onChange={(e) => setCtxValid({ instrument: e.target.value })}>
              {insts.map((i) => <option key={i}>{i}</option>)}
            </select></label>
          <label className="fld"><span>Region</span>
            <select value={R.ctx.region} onChange={(e) => setCtxValid({ region: e.target.value })}>
              {regions.map((r) => <option key={r}>{r}</option>)}
            </select></label>
          <label className="fld"><span>Delay</span>
            <select value={String(R.ctx.delay)} onChange={(e) => setCtxValid({ delay: intOr(e.target.value, 1) })}>
              {delays.map((d) => <option key={d} value={String(d)}>{d}</option>)}
            </select></label>
          <label className="fld"><span>Universe</span>
            <select value={R.ctx.universe} onChange={(e) => R.setCtx({ universe: e.target.value })}>
              {universes.map((u) => <option key={u}>{u}</option>)}
            </select></label>
          <button className="btn" style={{ alignSelf: "end" }} onClick={fetchDatasets} disabled={busyDs}>
            {busyDs ? <span className="spin" /> : null} Fetch datasets
          </button>
        </div>
      </div>

      <div className="dx-split">
        {/* datasets */}
        <div className="panel dx-panel">
          <div className="dx-head">
            <b>Datasets</b>
            <span className="mut">{R.selDatasets.length} selected</span>
            <input placeholder="filter id / name / category" value={dsFilter}
              onChange={(e) => setDsFilter(e.target.value)} style={{ maxWidth: 180, marginLeft: "auto" }} />
            <button className="btn ghost sm" onClick={fetchFields} disabled={busyF}>
              {busyF ? <span className="spin" /> : null} Fetch fields →
            </button>
          </div>
          {R.datasets.length ?
            <div className="dx-filters">
              <button className="btn ghost sm" onClick={selectAllDs}>Select all shown</button>
              <button className="btn ghost sm" onClick={() => R.setSelDatasets([])}>Clear</button>
              <button className="btn ghost sm" onClick={randomDs}>Random</button>
              <NumberInput min={1} fallback={20} value={dsN} onChange={setDsN} style={{ width: 64 }} />
            </div> : null}
          <div className="panel-scroll">
            {!R.datasets.length ? <div className="empty">Pick a context and fetch datasets.</div> :
              <table><thead><tr><th></th><th>dataset</th><th>value</th><th>alphas</th></tr></thead>
                <tbody>{shownDatasets.map((d) => (
                  <tr key={d.id}>
                    <td><input type="checkbox" checked={R.selDatasets.includes(d.id)} onChange={() => toggleDs(d.id)} /></td>
                    <td><code>{d.id}</code>{catOf(d) ? <span className="cat-tag" title="category">{catOf(d)}</span> : null}
                      <div className="mut sub">{(d.name || d.description || "").slice(0, 46)}</div></td>
                    <td>{d.valueScore ?? "—"}</td><td>{d.alphaCount ?? "—"}</td>
                  </tr>))}</tbody></table>}
          </div>
        </div>

        {/* fields */}
        <div className="panel dx-panel">
          <div className="dx-head">
            <b>Fields</b>
            <span className="mut">{R.selFields.length} selected · {nSelV}V</span>
          </div>
          <div className="dx-filters">
            <input placeholder="filter id / description" value={fQuery} onChange={(e) => setFQuery(e.target.value)} style={{ flex: 1, minWidth: 90 }} />
            {(["ALL", "VECTOR", "MATRIX"] as const).map((t) =>
              <span key={t} className={"pill" + (fType === t ? " on" : "")} onClick={() => setFType(t)}>{t.toLowerCase()}</span>)}
            <span className={"pill" + (fVirgin ? " on" : "")} onClick={() => setFVirgin((v) => !v)}>virgin</span>
          </div>
          {prefixKeys.length > 1 &&
            <div className="dx-filters wrap">
              <span className="mut" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".5px" }}>prefix</span>
              <span className={"pill" + (fPrefix.length ? "" : " on")} onClick={() => setFPrefix([])}>all</span>
              {prefixKeys.slice(0, 10).map((p) =>
                <span key={p} className={"pill" + (fPrefix.includes(p) ? " on" : "")} onClick={() => togglePrefix(p)}>
                  {p} <span className="mut">{prefixCounts[p]}</span></span>)}
            </div>}
          <div className="dx-filters">
            <button className="btn ghost sm" onClick={selectShown}>Select shown</button>
            <button className="btn ghost sm" onClick={() => R.setSelFields([])}>Clear</button>
            <button className="btn ghost sm" onClick={sample}>Sample</button>
            <NumberInput min={1} fallback={50} value={sampleN} onChange={setSampleN} style={{ width: 64 }} />
          </div>
          <div className="panel-scroll">
            {!R.fields.length ? <div className="empty">Select datasets, then fetch fields.</div> :
              !shownFields.length ? <div className="empty">No fields match the filter.</div> :
                <table><thead><tr><th></th><th>field</th><th>type</th><th>alphas</th></tr></thead>
                  <tbody>{shownFields.map((f) => {
                    const t = String(f.type).toUpperCase();
                    return <tr key={f.id}>
                      <td><input type="checkbox" checked={R.selFields.includes(f.id)} onChange={() => toggleField(f.id)} /></td>
                      <td><code>{f.id}</code><div className="mut sub">{(f.description || "").slice(0, 50)}</div></td>
                      <td><span className={"badge " + (t === "VECTOR" ? "vec" : "mat")}>{t}</span>{f.is_virgin ? <span className="badge virgin">virgin</span> : null}</td>
                      <td>{f.alphaCount ?? "—"}</td>
                    </tr>;
                  })}</tbody></table>}
          </div>
        </div>
      </div>
    </div>
  );
}
