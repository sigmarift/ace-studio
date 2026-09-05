import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useResearch } from "../../lib/store";
import { THEMES, useTheme } from "../../lib/useTheme";
import { HeaderJobs } from "../HeaderJobs";
import { SupportModal } from "../../features/support/SupportModal";
import type { NavGroup } from "../types";

export function Header({ nav }: { nav: NavGroup[] }) {
  const { pathname } = useLocation();
  const nav2 = useNavigate();
  const { ctx,transferStudy,exitTransferStudy } = useResearch();
  const { theme, setTheme } = useTheme();
  const [supportOpen, setSupportOpen] = useState(false);
  const current = nav.flatMap((g) => g.items).find((it) => it.path === pathname)?.label ?? "ACE Studio";

  // Surface an available update in the header (installed builds only); re-check hourly.
  const [upd, setUpd] = useState<{ available?: boolean; latest?: string }>({});
  useEffect(() => {
    const check = () => api.get<any>("/update/check").then((d) => { if (d && d.available) setUpd({ available: true, latest: d.latest }); }).catch(() => {});
    check();
    const t = window.setInterval(check, 3600000);
    return () => window.clearInterval(t);
  }, []);

  return (
    <header className="header">
      <span className="title">{current}</span>
      <div className="spacer" />
      {/* Live research context (edit it on the Data Explorer). */}
      {!transferStudy?<span className="ctx-chip">{ctx.region} · {ctx.universe} · <b>D{ctx.delay}</b> · {ctx.instrument}</span>:null}
      {transferStudy?<span className="ctx-chip transfer-chip" title="This exact shared-field context follows generation, templates, evolution and simulation">
        <button onClick={()=>nav2("/regions")}>Transfer #{transferStudy.id} · {transferStudy.contexts.map(x=>`${x.region} D${x.delay}`).join(" ↔ ")} · {transferStudy.selected_field_ids.length}F</button>
        <button title="Close transfer mode and restore the normal workspace" onClick={exitTransferStudy}>×</button>
      </span>:null}
      {upd.available ? (
        <button className="ctx-chip" onClick={() => nav2("/settings")}
          title="A new version is available — open Settings → Updates to install it"
          style={{ cursor: "pointer", borderColor: "var(--acc)", color: "var(--acc)" }}>
          ⬆ Update {upd.latest}
        </button>
      ) : null}
      <HeaderJobs />
      <label className="eye-theme" title="Choose a calm light, dark, or animated research background">
        <span>◉</span><select value={theme} onChange={e=>setTheme(e.target.value)} aria-label="Protect your eyes theme">
          {THEMES.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </label>
      <button className="icon-btn" onClick={() => setSupportOpen(true)} title="Report an issue" aria-label="Report an issue">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" /><path d="M9.2 9.2a2.8 2.8 0 114.3 2.7c-.9.6-1.5 1-1.5 2.1" /><path d="M12 17h.01" /></svg>
      </button>
      <SupportModal open={supportOpen} onClose={() => setSupportOpen(false)} />
      <button className={"icon-btn" + (pathname === "/settings" ? " active" : "")} onClick={() => nav2("/settings")}
        title="Settings" aria-label="Settings">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
      </button>
    </header>
  );
}
