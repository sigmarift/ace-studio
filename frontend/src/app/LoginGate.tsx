import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useSession } from "../lib/session";
import { useToast } from "../lib/toast";
import { Wordmark } from "../lib/Logo";
import "./login.css";

type LoginFormProps = {
  compact?: boolean;
  onDone: (remaining?: number) => Promise<void>;
  onClose?: () => void;
  renewing?: boolean;
};

/** Full-screen auth surface. The research app is not mounted behind this page. */
export function AuthLanding({ checking = false }: { checking?: boolean }) {
  const { refresh } = useSession();
  const [slow, setSlow] = useState(false);
  const [allowLogin, setAllowLogin] = useState(false);
  useEffect(() => {
    if (!checking) { setSlow(false); setAllowLogin(false); return; }
    const timer = window.setTimeout(() => setSlow(true), 12000);
    return () => window.clearTimeout(timer);
  }, [checking]);
  return (
    <main className="auth-landing">
      <div className="auth-ambient auth-ambient-a" />
      <div className="auth-ambient auth-ambient-b" />
      <section className="auth-copy">
        <div className="auth-brand"><Wordmark markSize={38} fontSize={22} /></div>
        <span className="auth-kicker">ALPHA RESEARCH LAB</span>
        <h1>From research idea<br/>to measured alpha evidence.</h1>
        <p>Explore BRAIN data, compose hypotheses, generate and simulate FastExpr alphas, evolve research families, and build diversified portfolios in one local workspace.</p>
        <div className="auth-capabilities">
          <span><i>01</i> Discover data</span>
          <span><i>02</i> Build hypotheses</span>
          <span><i>03</i> Simulate & evolve</span>
          <span><i>04</i> Analyse & diversify</span>
        </div>
        <div className="auth-trust"><span>●</span> Your research workspace remains locked until a BRAIN session is active.</div>
        <div className="auth-creator"><span>CREATED BY</span><b>Fred Mwaniki</b><small>WorldQuant BRAIN consultant · Independent research software creator</small></div>
      </section>

      <section className="auth-visual" aria-label="ACE Studio product preview">
        <img src="/ace-studio-landing-visual.png" alt="ACE Studio research workspace preview" />
        <div className="auth-visual-glass">
          <span>Research Lab</span><b>Data → Hypothesis → Evidence → Portfolio</b>
          <small>Local-first workspace · BRAIN-authenticated research</small>
        </div>
      </section>

      <aside className="auth-card">
        <header><span>{checking && !allowLogin ? "VERIFYING SESSION" : "SECURE WORKSPACE"}</span><h2>{checking && !allowLogin ? "Checking your BRAIN session…" : "Sign in to continue"}</h2><p>{checking && !allowLogin ? "ACE Studio is verifying the persisted session before loading any research data." : "Authenticate with WorldQuant BRAIN. If biometrics are required, ACE opens the verification page in your browser."}</p></header>
        {checking && !allowLogin ? <div className="auth-checking"><span className="spin"/><b>Verifying</b>{slow ? <><small>BRAIN is responding slowly. Your saved login has not been discarded.</small><button className="btn ghost" onClick={() => { setSlow(false); void refresh(); }}>Retry verification</button><button className="btn ghost" onClick={() => setAllowLogin(true)}>Sign in instead</button></> : null}</div> : <BrainLoginForm onDone={refresh}/>}
        <footer><span>ACE Studio v2.3.14 · Fred Mwaniki</span><span>Session-gated · Local research state</span></footer>
      </aside>
    </main>
  );
}

/** Renewal modal shown only while the authenticated workspace is mounted. */
export function LoginGate() {
  const { s, loginOpen, closeLogin, refresh } = useSession();
  if (!loginOpen || !s.ok) return null;
  return (
    <div className="login-overlay" onClick={closeLogin} role="dialog" aria-modal="true">
      <div className="login-box login-renew" onClick={(e) => e.stopPropagation()}>
        <button className="close-x" onClick={closeLogin} aria-label="Close">×</button>
        <h3>Renew your BRAIN session</h3>
        <div className="sub">Running work was stopped safely because the session is close to expiry. Renew before continuing.</div>
        <BrainLoginForm compact renewing onDone={async (remaining) => { await refresh(remaining); closeLogin(); }} onClose={closeLogin}/>
      </div>
    </div>
  );
}

function BrainLoginForm({ onDone, compact = false, renewing = false }: LoginFormProps) {
  const { toast, toastErr } = useToast();
  const [email, setEmail] = useState("");
  const [pass, setPass] = useState("");
  const [msg, setMsg] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [changeCredentials, setChangeCredentials] = useState(false);

  useEffect(() => { api.get<any>("/settings/login/status").then(r => setSaved(!!r.credentials_saved)); }, []);

  async function begin(force = false) {
    setBusy(true); setMsg("Contacting BRAIN…"); setUrl("");
    const r = await api.post<any>("/settings/login/begin", { email: email || null, password: pass || null, force });
    setBusy(false);
    if (r.job_running && !force) {
      if (window.confirm(`${r.error}\n\nContinue with re-login?`)) return begin(true);
      return;
    }
    if (r.error) { setMsg(""); return toastErr(r.error); }
    if (r.state === "done") {
      setMsg("Authenticated. Opening workspace…"); toast("Logged in.", "ok"); await onDone(Number(r.remaining) || undefined); return;
    }
    if (r.state === "biometrics" && r.url) {
      setUrl(r.url);
      setMsg("Complete biometrics in the browser, then return here and finish login.");
      window.open(r.url, "_blank", "noopener");
      return;
    }
    setMsg(r.message || "Unexpected response. Try again.");
  }

  async function finish() {
    setBusy(true); setMsg("Confirming biometrics…");
    const r = await api.postTimed<any>("/settings/login/complete", {}, 35000);
    setBusy(false);
    if (r.error) { setMsg(""); return toastErr(r.error); }
    if (r.state === "done") { toast("Logged in.", "ok"); await onDone(Number(r.remaining) || undefined); return; }
    setMsg(r.message || "Biometrics are not complete yet.");
  }

  return (
    <div className={compact ? "auth-form compact" : "auth-form"}>
      {saved && !changeCredentials ? (
        <div className="auth-saved">
          <span><b>Saved credentials are ready</b><small>ACE can reuse the locally stored BRAIN login.</small></span>
          <button className="text-action" onClick={() => setChangeCredentials(true)}>Use different credentials</button>
        </div>
      ) : (
        <div className="auth-fields">
          <label className="fld"><span>Email</span><input value={email} onChange={(e) => setEmail(e.target.value)} autoFocus={!compact}/></label>
          <label className="fld"><span>Password</span><input type="password" value={pass} onChange={(e) => setPass(e.target.value)}/></label>
          {saved ? <button className="text-action" onClick={() => { setChangeCredentials(false); setEmail(""); setPass(""); }}>Use saved credentials instead</button> : null}
        </div>
      )}
      <div className="auth-actions">
        <button className="btn auth-primary" onClick={() => begin()} disabled={busy}>{busy ? <span className="spin"/> : null}{renewing ? "Renew session" : "Sign in to BRAIN"}</button>
        {url ? <button className="btn ghost" onClick={finish} disabled={busy}>Finish biometrics</button> : null}
      </div>
      {url ? <a className="auth-bio-link" href={url} target="_blank" rel="noopener">Open biometrics page ↗</a> : null}
      {msg ? <div className="auth-message">{msg}</div> : null}
    </div>
  );
}
