import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";

interface Op { name: string; min: number; max: number; params: string[]; }
interface Insight { operator: string; count: number; avg_fitness: number; }

// Operator Atlas: every operator available to the account, with its signature and — laid
// over the top — how much YOU have used it and the fitness it produced, so you can see at
// a glance where to broaden.
export function OperatorAtlas() {
  const [ops, setOps] = useState<Op[]>([]);
  const [use, setUse] = useState<Record<string, Insight>>({});
  const [q, setQ] = useState("");
  const [onlyUnused, setOnlyUnused] = useState(false);

  useEffect(() => {
    api.get<{ operators: Op[] }>("/generate/operators").then((d) => setOps(d.operators || []));
    api.get<{ operator_insights: Insight[] }>("/analytics/summary").then((d) => {
      const m: Record<string, Insight> = {};
      (d.operator_insights || []).forEach((i) => { m[i.operator] = i; });
      setUse(m);
    });
  }, []);

  const view = useMemo(() => ops.filter((o) => {
    if (q && !o.name.toLowerCase().includes(q.toLowerCase())) return false;
    if (onlyUnused && use[o.name]) return false;
    return true;
  }), [ops, q, onlyUnused, use]);

  const usedCount = ops.filter((o) => use[o.name]).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1, minHeight: 0 }}>
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head">
          <b>Operator Atlas</b>
          <span className="mut">{ops.length} operators · {usedCount} used by you</span>
          <input placeholder="filter…" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 220, marginLeft: "auto" }} />
          <span className={"pill" + (onlyUnused ? " on" : "")} onClick={() => setOnlyUnused((v) => !v)}>unused only</span>
        </div>
      </div>
      <div className="panel panel-scroll" style={{ padding: 14 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(230px,1fr))", gap: 8 }}>
          {view.map((o) => {
            const u = use[o.name];
            return (
              <div key={o.name} className="panel" style={{ padding: "9px 11px", boxShadow: "none", borderColor: u ? "var(--acc)" : "var(--line)" }}>
                <div><b style={{ color: "var(--acc)" }}>{o.name}</b>
                  <span className="mut" style={{ fontSize: 11 }}> ({o.params.join(", ")})</span></div>
                <div className="mut" style={{ fontSize: 11, marginTop: 3 }}>
                  {o.min}{o.max === o.min ? "" : "–" + (o.max === -1 ? "∞" : o.max)} args
                  {u ? <> · <span style={{ color: "var(--fg)" }}>used {u.count}×, avg |fit| {u.avg_fitness}</span></> : " · unused"}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
