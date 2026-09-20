import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";
import { NumberInput } from "../../lib/NumberInput";
import { THEMES, useTheme } from "../../lib/useTheme";
import "./settings.css";

const LLM_PROVIDERS: Record<string, string> = {
  claude: "Claude (Anthropic)", openai: "OpenAI", gemini: "Gemini", deepseek: "DeepSeek",
  groq: "Groq", huggingface: "Hugging Face", openrouter: "OpenRouter", mistral: "Mistral",
  together: "Together AI", xai: "xAI (Grok)",
};
type Section = "workspace" | "ai" | "data" | "about";

export function Settings() {
  const { toast, toastErr } = useToast();
  const { theme, setTheme } = useTheme();
  const [section, setSection] = useState<Section>("workspace");
  const [status, setStatus] = useState<Record<string, { set: boolean; hint: string }>>({});
  const [prov, setProv] = useState<{ available: string[]; preferred: string; used: string[] }>({ available: [], preferred: "", used: [] });
  const [keyProv, setKeyProv] = useState("claude"), [keyVal, setKeyVal] = useState("");
  const [modelProv, setModelProv] = useState("gemini");
  const [models, setModels] = useState<{ models: string[]; current: string }>({ models: [], current: "" });
  const [testOut, setTestOut] = useState(""), [testing, setTesting] = useState(false);
  const [tag, setTag] = useState(() => localStorage.getItem("ace2-tag") || "");
  const [winnerTag, setWinnerTag] = useState(() => localStorage.getItem("ace2-winnertag") || "");
  const [pruneSharpe, setPruneSharpe] = useState(0.5), [pruneFit, setPruneFit] = useState(0.5);
  const [upd, setUpd] = useState<any>(null), [updating, setUpdating] = useState(false);
  const [storage, setStorage] = useState<Record<string, number>>({}), [databaseBytes, setDatabaseBytes] = useState(0);

  const loadStorage = () => api.get<any>("/settings/storage").then(d => { if (!d.error) { setStorage(d.groups || {}); setDatabaseBytes(d.database_bytes || 0); } });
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

  useEffect(() => { api.get<any>("/update/check").then(d => { if (!d.error || d.current) setUpd(d); }); loadStorage(); loadKeys(); loadProv(); }, []);
  useEffect(() => { if (modelProv) api.get<any>(`/settings/providers/${modelProv}/models`).then(d => setModels({ models: Array.isArray(d?.models) ? d.models : [], current: d?.current ?? "" })); }, [modelProv]);

  async function saveKey() { if (!keyVal.trim()) return; const d = await api.post("/settings/keys", { updates: { [keyProv]: keyVal.trim() } }); if (d.error) return toastErr(d.error); setKeyVal(""); toast(`${LLM_PROVIDERS[keyProv]} key saved.`, "ok"); loadKeys(); loadProv(); }
  async function deleteKey() { if (!window.confirm(`Delete the ${LLM_PROVIDERS[keyProv]} API key?`)) return; const d = await api.post<any>(`/settings/keys/${keyProv}/delete`); if (d.error) return toastErr(d.error); loadKeys(); loadProv(); toast(`${LLM_PROVIDERS[keyProv]} key deleted.`); }
  async function clearAllKeys() { if (!window.confirm("Delete ALL stored AI-provider keys?")) return; const d = await api.post<any>("/settings/keys/clear"); if (d.error) return toastErr(d.error); loadKeys(); loadProv(); toast("All AI keys deleted."); }
  async function setPreferred(p: string) { await api.post("/settings/providers", { preferred: p }); loadProv(); }
  async function setModel(m: string) { await api.post(`/settings/providers/${modelProv}/model`, { model: m }); setModels(s => ({ ...s, current: m })); toast(`${LLM_PROVIDERS[modelProv] || modelProv} → ${m}`); }
  async function testKey() { setTesting(true); setTestOut(""); const r = await api.post<any>(`/settings/providers/${modelProv}/test`); setTesting(false); setTestOut(r.ok ? `Connected · ${r.model}` : `${r.error}${r.raw ? " · " + r.raw : ""}`); }
  function saveTags() { localStorage.setItem("ace2-tag", tag); localStorage.setItem("ace2-winnertag", winnerTag); toast("Simulation tags saved.", "ok"); }
  async function applyUpdate() { if (!window.confirm(`Update to ${upd?.latest}? The app will restart.`)) return; setUpdating(true); const d = await api.post<any>("/update/apply"); if (d.error) { setUpdating(false); return toastErr(d.error); } toast(d.message || "Updating…", "ok"); }
  async function maintain() { const d = await api.post<any>("/settings/storage/maintain"); d.error ? toastErr(d.error) : (await loadStorage(), toast("Local database optimized.", "ok")); }
  async function clearStorage(group: string) { if (!window.confirm(`Delete all local ${group.replace(/_/g, " ")} data?`)) return; const d = await api.del<any>(`/settings/storage/${group}`); if (d.error) return toastErr(d.error); await loadStorage(); toast(`Deleted ${d.deleted} ${group.replace(/_/g, " ")} records.`, "ok"); }
  async function pruneResults() { if (!window.confirm("Delete weak result rows using the current floors?")) return; const d = await api.post<any>("/analytics/results/prune", { min_sharpe: pruneSharpe, min_fitness: pruneFit }); d.error ? toastErr(d.error) : (await loadStorage(), toast(`Deleted ${d.deleted} weak result(s).`, "ok")); }
  async function resetAll() { if (!window.confirm("Reset ALL workspace research data? This cannot be undone.")) return; const d = await api.post<any>("/analytics/reset"); d.error ? toastErr(d.error) : (await loadStorage(), toast("Workspace research data reset.", "ok")); }

  const keyCount = Object.values(status).filter(x => x.set).length;
  const storageRows = useMemo(() => Object.entries(storage).sort((a,b)=>b[1]-a[1]), [storage]);

  return <div className="settings-workspace route-workspace">
    <header className="settings-title"><div><span className="eyebrow">WORKSPACE PREFERENCES</span><h1>Settings</h1><p>Keep the research workspace predictable: appearance, AI tools, simulation identity, local data and maintenance.</p></div>{upd?.current?<span className="settings-version">ACE {upd.current}</span>:null}</header>
    <nav className="settings-tabs" aria-label="Settings sections">
      <button className={section==="workspace"?"on":""} onClick={()=>setSection("workspace")}><b>Workspace</b><small>appearance · tags · updates</small></button>
      <button className={section==="ai"?"on":""} onClick={()=>setSection("ai")}><b>AI & Models</b><small>provider · model · keys</small></button>
      <button className={section==="data"?"on":""} onClick={()=>setSection("data")}><b>Data & Maintenance</b><small>backup · storage · cleanup</small></button>
      <button className={section==="about"?"on":""} onClick={()=>setSection("about")}><b>About</b><small>creator · product · release</small></button>
    </nav>

    <div className="settings-stage">
      {section==="workspace"?<>
        <section className="settings-card settings-card-wide"><header><span className="settings-icon">◐</span><div><small>APPEARANCE</small><h2>Choose how ACE feels while you research</h2><p>The active theme is shared across every workspace. You can still switch it from the top bar.</p></div></header><div className="theme-grid">{THEMES.map(t=><button key={t.id} className={theme===t.id?"on":""} onClick={()=>setTheme(t.id)}><i/><span><b>{t.label}</b><small>{t.id.includes("light")?"Light workspace":"Dark workspace"}</small></span>{theme===t.id?<strong>Active</strong>:null}</button>)}</div></section>
        <section className="settings-card"><header><span className="settings-icon">#</span><div><small>SIMULATION IDENTITY</small><h2>Research tags</h2><p>Optional labels attached to outgoing simulation work.</p></div></header><div className="settings-stack"><label className="fld"><span>Every alpha</span><input value={tag} onChange={e=>setTag(e.target.value)} placeholder="my_news"/></label><label className="fld"><span>Winner tag</span><input value={winnerTag} onChange={e=>setWinnerTag(e.target.value)} placeholder="my_winner"/></label></div><footer><button className="btn" onClick={saveTags}>Save tags</button></footer></section>
        <section className="settings-card"><header><span className="settings-icon">↻</span><div><small>RELEASE</small><h2>ACE Studio updates</h2><p>Source installs stay source-controlled; frozen builds use signed updates.</p></div></header><div className="release-status">{!upd?<><span className="spin"/><b>Checking…</b></>:upd.frozen===false?<><b>Source installation</b><span>Automatic overlay updates are disabled.</span></>:upd.available?<><b>Version {upd.latest} is available</b><span>Signed release update ready.</span></>:<><b>Up to date</b><span>{upd.current ? `Running ${upd.current}` : "Latest release installed"}</span></>}</div>{upd?.available?<footer><button className="btn" onClick={applyUpdate} disabled={updating}>{updating?<><span className="spin"/> Updating…</>:"Update & restart"}</button></footer>:null}</section>
      </>:null}

      {section==="ai"?<>
        <section className="settings-card settings-card-wide"><header><span className="settings-icon">AI</span><div><small>RESEARCH ASSISTANT</small><h2>Provider & model</h2><p>Choose the model ACE may use for optional language-assisted research. Quantitative evidence still comes from BRAIN.</p></div><span className="settings-pill">{prov.preferred ? LLM_PROVIDERS[prov.preferred] || prov.preferred : "Automatic"}</span></header><div className="settings-form-grid"><label className="fld"><span>Preferred provider</span><select value={prov.preferred} onChange={e=>setPreferred(e.target.value)}><option value="">Auto · first available</option>{prov.available.map(p=><option key={p} value={p}>{LLM_PROVIDERS[p] || p}</option>)}</select></label><label className="fld"><span>Configure provider</span><select value={modelProv} onChange={e=>setModelProv(e.target.value)}>{Object.keys(LLM_PROVIDERS).map(p=><option key={p} value={p}>{LLM_PROVIDERS[p]}</option>)}</select></label><label className="fld settings-span-2"><span>Model</span><select value={models.current} onChange={e=>setModel(e.target.value)}><option value="">Provider default</option>{models.models.map(m=><option key={m}>{m}</option>)}</select></label></div><footer><button className="btn ghost" onClick={testKey} disabled={testing}>{testing?<><span className="spin"/> Testing…</>:"Test selected provider"}</button>{testOut?<span className={testOut.startsWith("Connected")?"settings-result good":"settings-result bad"}>{testOut}</span>:null}</footer></section>
        <section className="settings-card settings-card-wide"><header><span className="settings-icon">⌁</span><div><small>API KEYS</small><h2>Local AI credentials</h2><p>Keys stay in ACE's local secret store and are sent only to the selected provider.</p></div><span className="settings-pill">{keyCount} configured</span></header><div className="key-workbench"><label className="fld"><span>Provider</span><select value={keyProv} onChange={e=>setKeyProv(e.target.value)}>{Object.entries(LLM_PROVIDERS).map(([k,v])=><option key={k} value={k}>{v}{status[k]?.set?" · configured":""}</option>)}</select></label><label className="fld key-input"><span>API key</span><input type="password" placeholder={status[keyProv]?.set?"Replace existing key…":"Paste API key…"} value={keyVal} onChange={e=>setKeyVal(e.target.value)}/></label><button className="btn" onClick={saveKey} disabled={!keyVal.trim()}>Save key</button></div><footer><span className="settings-note">{status[keyProv]?.set?`Stored · ${status[keyProv]?.hint||"hidden"}`:"No key stored for this provider."}</span><div className="settings-actions"><button className="btn ghost sm" disabled={!status[keyProv]?.set} onClick={deleteKey}>Delete selected</button><button className="text-action danger" onClick={clearAllKeys}>Delete all AI keys</button></div></footer></section>
      </>:null}

      {section==="data"?<>
        <section className="settings-card settings-card-wide storage-card"><header><span className="settings-icon">▣</span><div><small>LOCAL DATA</small><h2>Storage & backup</h2><p>ACE's research ledger is local. Back it up before major experiments or upgrades.</p></div><span className="settings-pill">{(databaseBytes/1048576).toFixed(1)} MB</span></header><div className="storage-layout"><div className="storage-primary"><b>{storageRows.reduce((a,[,n])=>a+n,0).toLocaleString()}</b><span>local records across {storageRows.length} groups</span><div className="settings-actions"><a className="btn" href="/api/settings/storage/backup">Back up database</a><button className="btn ghost" onClick={maintain}>Optimize database</button></div></div><div className="storage-card-list">{storageRows.map(([group,count])=><div key={group}><span><b>{group.replace(/_/g," ")}</b><small>{count.toLocaleString()} records</small></span><button className="text-action" onClick={()=>clearStorage(group)}>Clear</button></div>)}</div></div></section>
        <section className="settings-card"><header><span className="settings-icon">⌫</span><div><small>RESULT CLEANUP</small><h2>Prune weak rows</h2><p>Delete low-metric result rows without changing the underlying candidate definitions.</p></div></header><div className="settings-form-grid"><label className="fld"><span>Sharpe floor</span><NumberInput min={0} fallback={0.5} step="0.1" value={pruneSharpe} onChange={setPruneSharpe}/></label><label className="fld"><span>Fitness floor</span><NumberInput min={0} fallback={0.5} step="0.1" value={pruneFit} onChange={setPruneFit}/></label></div><footer><button className="btn ghost" onClick={pruneResults}>Prune result rows</button></footer></section>
        <section className="settings-card danger-card"><header><span className="settings-icon">!</span><div><small>RESET</small><h2>Reset research workspace</h2><p>Deletes local catalog, results, prompts and research history. API keys are not affected.</p></div></header><div className="danger-copy">This is destructive and cannot be undone. Create a database backup first if you may need the current research state.</div><footer><button className="btn ghost danger" onClick={resetAll}>Reset research data</button></footer></section>
      </>:null}

      {section==="about"?<>
        <section className="settings-card settings-card-wide creator-card"><header><span className="settings-icon">ACE</span><div><small>CREATOR</small><h2>Created by Fred Mwaniki</h2><p>ACE Studio was designed as a connected local research workspace for WorldQuant BRAIN consultants—from data discovery and economic reasoning to simulation evidence and portfolio decisions.</p></div><span className="settings-pill">Independent project</span></header><div className="creator-profile"><div><span>PRODUCT</span><b>ACE Studio</b><small>Alpha Research Lab</small></div><div><span>CREATOR</span><b>Fred Mwaniki</b><small>WorldQuant BRAIN consultant</small></div><div><span>PRINCIPLE</span><b>Research with continuity</b><small>Data → Hypothesis → Evidence → Portfolio</small></div></div><footer><span className="settings-note">Built to help consultants conduct careful, reproducible and locally controlled alpha research.</span></footer></section>
        <section className="settings-card settings-card-wide"><header><span className="settings-icon">i</span><div><small>PRODUCT INFORMATION</small><h2>Local-first research software</h2><p>Your research workspace and stored work remain local. ACE connects deliberately to BRAIN, configured AI providers and the signed update service.</p></div>{upd?.current?<span className="settings-pill">Version {upd.current}</span>:null}</header><div className="about-facts"><span><b>Workspace</b>Local research database</span><span><b>Authentication</b>Your BRAIN session</span><span><b>AI</b>Your configured provider keys</span><span><b>Updates</b>Signed ACE Studio releases</span></div></section>
      </>:null}
    </div>
  </div>;
}
