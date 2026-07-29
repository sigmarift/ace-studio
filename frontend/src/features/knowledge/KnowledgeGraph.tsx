import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";

interface Overview {
  datasets: number; fields: number; regions: string[];
  cross_region_concepts: number; categories: { category: string; count: number }[];
}
interface Twin { dataset_id: string; region: string; delay: number; name: string; category: string; exact: boolean; score: number; }

// The Knowledge Graph screen surfaces what the DB has learned across every fetch: how much
// data it knows, and — for any dataset — the same concept in OTHER regions (twins) plus
// related datasets in the SAME region. This is the cross-region intelligence in action.
export function KnowledgeGraph() {
  const R = useResearch();
  const [ov, setOv] = useState<Overview | null>(null);
  const [pick, setPick] = useState("");
  const [twins, setTwins] = useState<Twin[] | null>(null);
  const [similar, setSimilar] = useState<{ dataset_id: string; name: string; score: number }[]>([]);
  const [name, setName] = useState("");

  const refresh = () => api.get<Overview>("/knowledge/overview").then(setOv);
  useEffect(() => { refresh(); }, []);

  async function lookup(id: string) {
    setPick(id);
    if (!id) { setTwins(null); return; }
    const t = await api.get<{ twins: Twin[]; name: string }>(`/knowledge/dataset/${id}/twins?region=${R.ctx.region}&delay=${R.ctx.delay}`);
    setTwins(t.twins || []); setName(t.name || id);
    const s = await api.get<{ similar: any[] }>(`/knowledge/dataset/${id}/similar?region=${R.ctx.region}&delay=${R.ctx.delay}`);
    setSimilar(s.similar || []);
  }

  const quick = R.selDatasets.slice(0, 8);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1, minHeight: 0 }}>
      {/* stats */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 12 }}>
        {[
          { l: "Datasets known", v: ov?.datasets ?? "—" },
          { l: "Fields known", v: ov?.fields ?? "—" },
          { l: "Regions", v: ov?.regions?.length ?? "—" },
          { l: "Cross-region concepts", v: ov?.cross_region_concepts ?? "—" },
        ].map((k) => (
          <div key={k.l} className="panel" style={{ padding: 14 }}>
            <div className="mut" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".5px" }}>{k.l}</div>
            <div style={{ fontSize: 26, fontWeight: 700, color: "var(--acc)", marginTop: 4 }}>{k.v}</div>
          </div>
        ))}
      </div>

      <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
        {/* lookup */}
        <div className="panel" style={{ padding: 14 }}>
          <div className="dx-head"><b>Cross-region twins</b>
            <span className="mut">the same concept in other regions</span></div>
          <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
            <input placeholder="dataset id (e.g. news18)" value={pick}
              onChange={(e) => setPick(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && lookup(pick.trim())} style={{ flex: 1 }} />
            <button className="btn sm" onClick={() => lookup(pick.trim())}>Find twins</button>
          </div>
          {quick.length > 0 &&
            <div className="dx-filters wrap" style={{ marginBottom: 8 }}>
              <span className="mut" style={{ fontSize: 11 }}>selected:</span>
              {quick.map((d) => <span key={d} className="pill" onClick={() => lookup(d)}>{d}</span>)}
            </div>}
          <div className="panel-scroll">
            {twins === null ? <div className="empty">Enter a dataset id (fetch some datasets in Data Explorer first, in one or more regions).</div> :
              !twins.length ? <div className="empty">No twins yet for “{name}”. Fetch datasets in other regions so the DB can link them.</div> :
                <table><thead><tr><th>region</th><th>dataset</th><th>match</th></tr></thead>
                  <tbody>{twins.map((t, i) => (
                    <tr key={i}><td>{t.region}</td>
                      <td><code>{t.dataset_id}</code><div className="mut sub">{(t.name || "").slice(0, 40)}</div></td>
                      <td>{t.exact ? <span className="badge ok">exact</span> : <span className="mut">{t.score}</span>}</td></tr>))}
                  </tbody></table>}
          </div>
        </div>

        {/* similar + categories */}
        <div className="panel" style={{ padding: 14 }}>
          <div className="dx-head"><b>Related in this region</b>
            <span className="mut">spread research across similar data</span></div>
          <div className="panel-scroll">
            {!similar.length ? <div className="empty">Pick a dataset on the left to see related datasets in {R.ctx.region}.</div> :
              <table><thead><tr><th>dataset</th><th>category</th><th>similarity</th></tr></thead>
                <tbody>{similar.map((s, i) => (
                  <tr key={i}><td><code>{s.dataset_id}</code><div className="mut sub">{(s.name || "").slice(0, 38)}</div></td>
                    <td className="mut">{(s as any).category || "—"}</td><td className="mut">{s.score}</td></tr>))}
                </tbody></table>}
            {ov?.categories?.length ? <>
              <div className="dx-head" style={{ marginTop: 12 }}><b>Categories learned</b></div>
              <div className="dx-filters wrap">
                {ov.categories.slice(0, 18).map((c) =>
                  <span key={c.category} className="pill">{c.category} <span className="mut">{c.count}</span></span>)}
              </div>
            </> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
