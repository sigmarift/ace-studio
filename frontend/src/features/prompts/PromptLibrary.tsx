import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";

interface Prompt { id: number; name: string; scope: string; category: string; region: string; body: string; created_at: number; datasets: string[]; }

// The Prompt Library holds dataset-focused prompts saved from the Research Lab (and later,
// generation), so a good line of research can be reloaded and reused.
export function PromptLibrary() {
  const { toast, toastErr } = useToast();
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [sel, setSel] = useState<Prompt | null>(null);

  const load = () => api.get<{ prompts: Prompt[] }>("/generate/prompts").then((d) => { setPrompts(d.prompts || []); if (!sel && d.prompts?.length) setSel(d.prompts[0]); });
  useEffect(() => { load(); }, []);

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
        <div className="panel-scroll">
          {!prompts.length ? <div className="empty">No saved prompts yet. Run research in the Research Lab and “Push to Generation”.</div> :
            prompts.map((p) => (
              <div key={p.id} onClick={() => setSel(p)}
                style={{ padding: "8px 10px", borderRadius: 8, cursor: "pointer", marginBottom: 4,
                  background: sel?.id === p.id ? "var(--surface-2)" : "transparent", border: "1px solid " + (sel?.id === p.id ? "var(--line)" : "transparent") }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                <div className="mut" style={{ fontSize: 11 }}>
                  <span className="badge" style={{ background: "var(--acc-weak)", color: "var(--acc)" }}>{p.scope}</span>
                  {p.category ? " " + p.category : ""} {p.region ? "· " + p.region : ""}
                </div>
              </div>))}
        </div>
      </div>

      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>{sel ? sel.name : "Prompt"}</b>
          {sel ? <>
            <button className="btn ghost sm" style={{ marginLeft: "auto" }}
              onClick={() => { navigator.clipboard?.writeText(sel.body); toast("Copied."); }}>Copy</button>
            <button className="btn ghost sm" style={{ color: "var(--bad)" }} onClick={() => del(sel)}>Delete</button>
          </> : null}
        </div>
        <div className="panel-scroll">
          {!sel ? <div className="empty">Select a prompt to view it.</div> :
            <pre style={{ whiteSpace: "pre-wrap", fontSize: 12.5, margin: 0, lineHeight: 1.6 }}>{sel.body}</pre>}
        </div>
      </div>
    </div>
  );
}
