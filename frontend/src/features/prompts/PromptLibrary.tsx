import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";

interface Prompt { id: number; name: string; scope: string; category: string; region: string; body: string; created_at: number; datasets: string[]; }

// Parse a composed prompt body into its "## Section" blocks for structured display.
function sections(body: string): { title: string; content: string }[] {
  if (!body) return [];
  const parts = body.split(/\n(?=##\s)/);
  const out = parts.map((p) => {
    const m = p.match(/^##\s*(.+?)(?:\r?\n([\s\S]*))?$/);   // content is optional
    return m ? { title: m[1].trim(), content: (m[2] || "").trim() } : { title: "", content: p.trim() };
  }).filter((s) => s.title || s.content);
  return out;
}

// The Prompt Library holds structured, reusable prompts composed from the Research Lab and
// Strategy Atlas (role → context → objective → instructions → constraints). Each has a nice
// AI-generated name and an id, and can be opened directly in Generation.
export function PromptLibrary() {
  const { toast, toastErr } = useToast();
  const nav = useNavigate();
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [sel, setSel] = useState<Prompt | null>(null);
  const [q, setQ] = useState("");

  const load = () => api.get<{ prompts: Prompt[] }>("/generate/prompts").then((d) => {
    setPrompts(d.prompts || []);
    setSel((cur) => cur ? (d.prompts || []).find((p) => p.id === cur.id) || null : (d.prompts?.[0] || null));
  });
  useEffect(() => { load(); }, []);

  const view = useMemo(() => prompts.filter((p) =>
    !q || p.name.toLowerCase().includes(q.toLowerCase()) || (p.category || "").toLowerCase().includes(q.toLowerCase())), [prompts, q]);
  const secs = useMemo(() => sel ? sections(sel.body) : [], [sel]);

  async function del(p: Prompt) {
    if (!confirm(`Delete prompt “${p.name}”?`)) return;
    const d = await api.post(`/generate/prompts/${p.id}/delete`);
    if (d.error) return toastErr(d.error);
    setSel(null); toast("Deleted."); load();
  }

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      <div className="panel" style={{ padding: 14, maxWidth: 340 }}>
        <div className="dx-head"><b>Prompts</b><span className="mut">{prompts.length}</span>
          <button className="btn ghost sm" style={{ marginLeft: "auto" }} onClick={load}>Refresh</button></div>
        <input placeholder="filter by name / category" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />
        <div className="panel-scroll">
          {!view.length ? <div className="empty">No saved prompts yet. Run research or explore strategies, then “Push”.</div> :
            view.map((p) => (
              <div key={p.id} onClick={() => setSel(p)}
                style={{ padding: "8px 10px", borderRadius: 8, cursor: "pointer", marginBottom: 4,
                  background: sel?.id === p.id ? "var(--surface-2)" : "transparent", border: "1px solid " + (sel?.id === p.id ? "var(--line)" : "transparent") }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name} <span className="mut" style={{ fontSize: 11 }}>#{p.id}</span></div>
                <div className="mut" style={{ fontSize: 11 }}>
                  <span className="badge" style={{ background: "var(--acc-weak)", color: "var(--acc)" }}>{p.scope}</span>
                  {p.category ? " " + p.category : ""} {p.region ? "· " + p.region : ""}
                </div>
              </div>))}
        </div>
      </div>

      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>{sel ? sel.name : "Prompt"}</b>
          {sel ? <span className="mut">#{sel.id}</span> : null}
          {sel ? <>
            <button className="btn sm" style={{ marginLeft: "auto" }}
              onClick={() => { localStorage.setItem("ace2:gen:prompt", JSON.stringify(sel.body)); localStorage.setItem("ace2:gen:reqds", JSON.stringify(sel.datasets || [])); toast("Loaded into Generation."); nav("/generate"); }}>Open In Generation →</button>
            <button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(sel.body); toast("Copied."); }}>Copy</button>
            <button className="btn ghost sm" style={{ color: "var(--bad)" }} onClick={() => del(sel)}>Delete</button>
          </> : null}
        </div>
        <div className="panel-scroll">
          {!sel ? <div className="empty">Select a prompt to view it.</div> :
            secs.length ?
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {secs.map((s, i) => (
                  <div key={i} className="panel" style={{ padding: "10px 12px", boxShadow: "none" }}>
                    {s.title ? <div className="mut" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".6px", color: "var(--acc)", marginBottom: 4 }}>{s.title}</div> : null}
                    <div style={{ whiteSpace: "pre-wrap", fontSize: 12.5, lineHeight: 1.6 }}>{s.content}</div>
                  </div>))}
              </div> :
              <pre style={{ whiteSpace: "pre-wrap", fontSize: 12.5, margin: 0, lineHeight: 1.6 }}>{sel.body}</pre>}
        </div>
      </div>
    </div>
  );
}
