import { useEffect, useState } from "react";
import { api } from "../../lib/api";

interface Info { app?: string; version?: string; modules?: string[]; error?: string; }

// The Command Center is the first real screen: it proves the frontend↔backend link and
// previews the KPI layout (success rate, submittable count, diversity, quota) that later
// phases will populate with live data.
export function CommandCenter() {
  const [info, setInfo] = useState<Info | null>(null);
  const [ping, setPing] = useState<string>("…");

  useEffect(() => {
    api.get<Info>("").then(setInfo);
    api.get<{ version?: string; error?: string }>("/health/ping").then((d) =>
      setPing(d.error ? "offline" : `up · v${d.version}`)
    );
  }, []);

  const kpis = [
    { label: "Success rate", value: "—", hint: "verified passes / evaluated" },
    { label: "Submittable", value: "—", hint: "alphas clearing every gate" },
    { label: "Diversity", value: "—", hint: "breadth of ops × fields × regions" },
    { label: "BRAIN quota", value: "—", hint: "simulations available today" },
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1, minHeight: 0 }}>
      <div className="panel" style={{ padding: 16 }}>
        <div style={{ fontSize: 17, fontWeight: 600 }}>Command Center</div>
        <div className="mut" style={{ marginTop: 4 }}>
          Your research at a glance. Backend {info?.error ? "offline" : `online (${ping})`}
          {info?.modules?.length ? ` · modules: ${info.modules.join(", ")}` : ""}.
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14 }}>
        {kpis.map((k) => (
          <div key={k.label} className="panel" style={{ padding: 16 }}>
            <div className="mut" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".5px" }}>
              {k.label}
            </div>
            <div style={{ fontSize: 28, fontWeight: 700, marginTop: 6, color: "var(--acc)" }}>{k.value}</div>
            <div className="mut" style={{ fontSize: 11, marginTop: 4 }}>{k.hint}</div>
          </div>
        ))}
      </div>

      <div className="panel panel-scroll" style={{ padding: 16 }}>
        <div style={{ fontWeight: 600, marginBottom: 8 }}>Next best actions</div>
        <div className="mut">
          Once the data, research and generation modules are wired, this feed will
          recommend the highest-leverage next step for your success rate — an under-used
          dataset, a virgin field, a cross-region idea to replay, or a template family you
          have not explored.
        </div>
      </div>
    </div>
  );
}
