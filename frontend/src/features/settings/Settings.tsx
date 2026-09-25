import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";
import "./settings.css";
import { useAnimationQuality, ANIMATION_QUALITIES } from "../../lib/useAnimationQuality";

const LLM_PROVIDERS: Record<string, string> = {
  claude: "Claude (Anthropic)", openai: "OpenAI", gemini: "Gemini", deepseek: "DeepSeek",
  groq: "Groq", huggingface: "Hugging Face", openrouter: "OpenRouter", mistral: "Mistral",
  together: "Together AI", xai: "xAI (Grok)",
};
type Section = "workspace" | "ai" | "about";

export function Settings() {
  const { toast, toastErr } = useToast();
  const { quality, setQuality } = useAnimationQuality();
  const [section, setSection] = useState<Section>("workspace");
  const [status, setStatus] = useState<Record<string, { set: boolean; hint: string }>>({});
  const [prov, setProv] = useState<{ available: string[]; preferred: string; used: string[] }>({ available: [], preferred: "", used: [] });
  const [keyProv, setKeyProv] = useState("claude"), [keyVal, setKeyVal] = useState("");
  const [modelProv, setModelProv] = useState("gemini");
  const [models, setModels] = useState<{ models: string[]; current: string }>({ models: [], current: "" });
  const [testOut, setTestOut] = useState(""), [testing, setTesting] = useState(false);
  const [tag, setTag] = useState(() => localStorage.getItem("ace2-tag") || "");
  const [winnerTag, setWinnerTag] = useState(() => localStorage.getItem("ace2-winnertag") || "");
  const [upd, setUpd] = useState<any>(null), [updating, setUpdating] = useState(false);

  const loadKeys = () => api.get<any>("/settings/keys").then(d => {
    const raw = d.status || {};
    setStatus(Object.fromEntries(Object.entries(raw).filter(([k]) => k in LLM_PROVIDERS)) as Record<string,{set:boolean;hint:string}>);
  });
  const loadProv = () => api.get<any>("/settings/providers").then(d => {
    const av: string[] = Array.isArray(d?.available) ? d.available.filter((x:string)=>x in LLM_PROVIDERS) : [];
    const pref = d?.preferred ?? "";
    setProv({ available: av, preferred: pref, used: Array.isArray(d?.used) ? d.used : [] });
    if (av.length) setModelProv(m => (pref && av.includes(pref)) ? pref : (av.includes(m) ? m : av[0]));
  });

  useEffect(() => { api.get<any>("/update/check").then(d => { if (!d.error || d.current) setUpd(d); }); void loadKeys(); void loadProv(); }, []);
  useEffect(() => { if (modelProv) api.get<any>(`/settings/providers/${modelProv}/models`).then(d => setModels({ models: Array.isArray(d?.models) ? d.models : [], current: d?.current ?? "" })); }, [modelProv]);

  async function saveKey() { if (!keyVal.trim()) return; const d = await api.post("/settings/keys", { updates: { [keyProv]: keyVal.trim() } }); if (d.error) return toastErr(d.error); setKeyVal(""); toast(`${LLM_PROVIDERS[keyProv]} key saved.`, "ok"); void loadKeys(); void loadProv(); }
  async function deleteKey() { if (!window.confirm(`Delete the ${LLM_PROVIDERS[keyProv]} API key?`)) return; const d = await api.post<any>(`/settings/keys/${keyProv}/delete`); if (d.error) return toastErr(d.error); void loadKeys(); void loadProv(); toast(`${LLM_PROVIDERS[keyProv]} key deleted.`); }
  async function clearAllKeys() { if (!window.confirm("Delete ALL stored AI-provider keys?")) return; const d = await api.post<any>("/settings/keys/clear"); if (d.error) return toastErr(d.error); void loadKeys(); void loadProv(); toast("All AI keys deleted."); }
  async function setPreferred(p: string) { await api.post("/settings/providers", { preferred: p }); void loadProv(); }
  async function setModel(m: string) { await api.post(`/settings/providers/${modelProv}/model`, { model: m }); setModels(s => ({ ...s, current: m })); toast(`${LLM_PROVIDERS[modelProv] || modelProv} → ${m}`); }
  async function testKey() { setTesting(true); setTestOut(""); const r = await api.post<any>(`/settings/providers/${modelProv}/test`); setTesting(false); setTestOut(r.ok ? `Connected · ${r.model}` : `${r.error}${r.raw ? " · " + r.raw : ""}`); }
  function saveTags() { localStorage.setItem("ace2-tag", tag); localStorage.setItem("ace2-winnertag", winnerTag); toast("Simulation tags saved.", "ok"); }
  async function applyUpdate() { if (!window.confirm(`Update to ${upd?.latest}? The app will restart.`)) return; setUpdating(true); const d = await api.post<any>("/update/apply"); if (d.error) { setUpdating(false); return toastErr(d.error); } toast(d.message || "Updating…", "ok"); }

  const keyCount = Object.values(status).filter(x => x.set).length;
  return <div className="settings-workspace route-workspace">
    <header className="settings-title"><div><span className="eyebrow">WORKSPACE PREFERENCES</span><h1>Settings</h1><p>A focused control surface for simulation identity, AI providers, releases and product information.</p></div>{upd?.current?<span className="settings-version">ACE {upd.current}</span>:null}</header>
    <nav className="settings-tabs" aria-label="Settings sections"><button className={section==="workspace"?"on":""} onClick={()=>setSection("workspace")}><b>Workspace</b><small>tags · updates</small></button><button className={section==="ai"?"on":""} onClick={()=>setSection("ai")}><b>AI & Models</b><small>provider · model · keys</small></button><button className={section==="about"?"on":""} onClick={()=>setSection("about")}><b>About</b><small>creator · product · release</small></button></nav>
    <div className="settings-stage">
      {section==="workspace"?<><section className="settings-card"><header><div><small>LOCAL PERFORMANCE</small><h2>Background animation</h2><p>Balanced uses fewer frames. Low power also lowers render resolution. Idle and hidden backgrounds pause automatically.</p></div></header><label className="fld"><span>Animation quality</span><select value={quality} onChange={e=>setQuality(e.target.value)}>{ANIMATION_QUALITIES.map(x=><option key={x.id} value={x.id}>{x.label}</option>)}</select></label></section><section className="settings-card"><header><span className="settings-icon">#</span><div><small>SIMULATION IDENTITY</small><h2>Research tags</h2><p>Optional labels attached to outgoing simulation work.</p></div></header><div className="settings-stack"><label className="fld"><span>Every alpha</span><input value={tag} onChange={e=>setTag(e.target.value)} placeholder="my_news"/></label><label className="fld"><span>Winner tag</span><input value={winnerTag} onChange={e=>setWinnerTag(e.target.value)} placeholder="my_winner"/></label></div><footer><button className="btn" onClick={saveTags}>Save tags</button></footer></section><section className="settings-card"><header><span className="settings-icon">↻</span><div><small>RELEASE</small><h2>ACE Studio updates</h2><p>Source installs stay source-controlled; frozen builds use signed updates.</p></div></header><div className="release-status">{!upd?<><span className="spin"/><b>Checking…</b></>:upd.frozen===false?<><b>Source installation</b><span>Automatic overlay updates are disabled.</span></>:upd.available?<><b>Version {upd.latest} is available</b><span>Signed release update ready.</span></>:<><b>Up to date</b><span>{upd.current ? `Running ${upd.current}` : "Latest release installed"}</span></>}</div>{upd?.available?<footer><button className="btn" onClick={applyUpdate} disabled={updating}>{updating?<><span className="spin"/> Updating…</>:"Update & restart"}</button></footer>:null}</section></>:null}
      {section==="ai"?<><section className="settings-card settings-card-wide"><header><span className="settings-icon">AI</span><div><small>RESEARCH ASSISTANT</small><h2>Provider & model</h2><p>Language models are optional analysis tools. Quantitative evidence remains independent.</p></div><span className="settings-pill">{prov.preferred ? LLM_PROVIDERS[prov.preferred] || prov.preferred : "Automatic"}</span></header><div className="settings-form-grid"><label className="fld"><span>Preferred provider</span><select value={prov.preferred} onChange={e=>setPreferred(e.target.value)}><option value="">Auto · first available</option>{prov.available.map(p=><option key={p} value={p}>{LLM_PROVIDERS[p] || p}</option>)}</select></label><label className="fld"><span>Configure provider</span><select value={modelProv} onChange={e=>setModelProv(e.target.value)}>{Object.keys(LLM_PROVIDERS).map(p=><option key={p} value={p}>{LLM_PROVIDERS[p]}</option>)}</select></label><label className="fld settings-span-2"><span>Model</span><select value={models.current} onChange={e=>setModel(e.target.value)}><option value="">Provider default</option>{models.models.map(m=><option key={m}>{m}</option>)}</select></label></div><footer><button className="btn ghost" onClick={testKey} disabled={testing}>{testing?<><span className="spin"/> Testing…</>:"Test selected provider"}</button>{testOut?<span className={testOut.startsWith("Connected")?"settings-result good":"settings-result bad"}>{testOut}</span>:null}</footer></section><section className="settings-card settings-card-wide"><header><span className="settings-icon">⌁</span><div><small>API KEYS</small><h2>Local AI credentials</h2><p>Keys stay in ACE's local secret store and are sent only to the selected provider.</p></div><span className="settings-pill">{keyCount} configured</span></header><div className="key-workbench"><label className="fld"><span>Provider</span><select value={keyProv} onChange={e=>setKeyProv(e.target.value)}>{Object.entries(LLM_PROVIDERS).map(([k,v])=><option key={k} value={k}>{v}{status[k]?.set?" · configured":""}</option>)}</select></label><label className="fld key-input"><span>API key</span><input type="password" placeholder={status[keyProv]?.set?"Replace existing key…":"Paste API key…"} value={keyVal} onChange={e=>setKeyVal(e.target.value)}/></label><button className="btn" onClick={saveKey} disabled={!keyVal.trim()}>Save key</button></div><footer><span className="settings-note">{status[keyProv]?.set?`Stored · ${status[keyProv]?.hint||"hidden"}`:"No key stored for this provider."}</span><div className="settings-actions"><button className="btn ghost sm" disabled={!status[keyProv]?.set} onClick={deleteKey}>Delete selected</button><button className="text-action danger" onClick={clearAllKeys}>Delete all AI keys</button></div></footer></section></>:null}
      {section==="about"?<><section className="settings-card settings-card-wide creator-card"><header><span className="settings-icon">ACE</span><div><small>CREATOR</small><h2>Created by Fred Mwaniki</h2><p>ACE Studio is a connected local research workspace for WorldQuant BRAIN consultants—from data discovery and economic reasoning to simulation evidence and allocation decisions.</p></div><span className="settings-pill">Independent project</span></header><div className="creator-profile"><div><span>PRODUCT</span><b>ACE Studio</b><small>Alpha Research Lab</small></div><div><span>CREATOR</span><b>Fred Mwaniki</b><small>WorldQuant BRAIN consultant</small></div><div><span>PRINCIPLE</span><b>Research with continuity</b><small>Data → Hypothesis → Evidence → Allocation</small></div></div></section><section className="settings-card settings-card-wide"><header><span className="settings-icon">i</span><div><small>PRODUCT INFORMATION</small><h2>Local-first research software</h2><p>Your research workspace and stored work remain local. ACE connects deliberately to BRAIN, configured AI providers and the signed update service.</p></div>{upd?.current?<span className="settings-pill">Version {upd.current}</span>:null}</header><div className="about-facts"><span><b>Workspace</b>Local research database</span><span><b>Authentication</b>Your BRAIN session</span><span><b>AI</b>Your configured provider keys</span><span><b>Updates</b>Signed ACE Studio releases</span></div></section></>:null}
    </div>
  </div>;
}
