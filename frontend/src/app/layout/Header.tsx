import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useMarketContext } from "../../lib/store";
import { useSession } from "../../lib/session";
import { THEMES, useTheme } from "../../lib/useTheme";
import { HeaderJobs } from "../HeaderJobs";
import { SupportModal } from "../../features/support/SupportModal";
import { CreatorBubble } from "../CreatorBubble";
import type { NavGroup } from "../types";

export function Header({ nav }: { nav: NavGroup[] }) {
  const { pathname } = useLocation(), navigate = useNavigate();
  const { ctx, transferStudy, exitTransferStudy } = useMarketContext();
  const { s: session, openLogin, refresh } = useSession();
  const { theme, setTheme } = useTheme();
  const [supportOpen,setSupportOpen]=useState(false),[profileOpen,setProfileOpen]=useState(false);
  const [upd,setUpd]=useState<{available?:boolean;latest?:string;error?:string}>({});
  const current=nav.flatMap(g=>g.items).find(it=>it.path===pathname)?.label??"ACE Studio";
  useEffect(()=>{const check=()=>api.get<any>("/update/check").then(d=>{if(d?.available)setUpd({available:true,latest:d.latest});else if(d?.frozen&&d?.error)setUpd({error:String(d.error)});else setUpd({})}).catch(()=>{});check();const t=window.setInterval(check,3600000);return()=>window.clearInterval(t)},[]);
  return <header className="header">
    <span className="title">{current}</span><div className="spacer"/>
    {!transferStudy ? <span className="ctx-chip">{ctx.region} · {ctx.universe} · <b>D{ctx.delay}</b> · {ctx.instrument}</span> :
      <span className="ctx-chip transfer-chip" title="This shared-field context follows your research and simulations">
        <button onClick={()=>navigate("/regions")}>Transfer #{transferStudy.id} · {transferStudy.contexts.map(x=>`${x.region} D${x.delay}`).join(" ↔ ")} · {transferStudy.selected_field_ids.length}F</button>
        <button title="Close transfer mode and restore the normal workspace" onClick={exitTransferStudy}>×</button>
      </span>}
    {upd.available?<button className="ctx-chip" onClick={()=>navigate("/settings")} style={{cursor:"pointer",borderColor:"var(--acc)",color:"var(--acc)"}}>⬆ Update {upd.latest}</button>:upd.error?<button className="ctx-chip" onClick={()=>navigate("/settings")} title={upd.error} style={{cursor:"pointer",opacity:.8}}>Update check failed</button>:null}
    <HeaderJobs/>
    <label className="eye-theme" title="Choose a calm research background"><span>◉</span><select value={theme} onChange={e=>setTheme(e.target.value)}>{THEMES.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
    <CreatorBubble/>
    <button className="icon-btn" onClick={()=>setSupportOpen(true)} title="Report an issue" aria-label="Report an issue">?</button>
    <SupportModal open={supportOpen} onClose={()=>setSupportOpen(false)}/>
    <div className="profile-menu">
      <button className={"profile-trigger"+(profileOpen?" active":"")} onClick={()=>setProfileOpen(v=>!v)} title={session.user_id||"Profile"}><span className={"dot "+(session.ok?"ok":"")}/><b>{session.user_id||"No Session"}</b><i>⌄</i></button>
      {profileOpen?<div className="profile-popover"><header><span>BRAIN ACCOUNT</span><b>{session.display_name||session.user_id||"No active session"}</b>{session.user_id?<code>{session.user_id}</code>:null}</header><button onClick={()=>{setProfileOpen(false);navigate("/my-alphas")}}>My Alphas</button><button onClick={()=>{setProfileOpen(false);navigate("/settings")}}>Settings</button>{session.ok?<button className="danger" onClick={async()=>{
        setProfileOpen(false);
        const confirmed=window.confirm(
          "Sign out of ACE Studio?\n\nThis will delete the saved BRAIN session from this computer and lock the workspace. You will have to log in to BRAIN again before using ACE Studio.\n\nYour research database, catalogs, templates, settings, and API keys will not be deleted."
        );
        if(!confirmed)return;
        const out=await api.post<any>("/session/logout");
        if(!out?.ok){
          window.alert(out?.message||"ACE could not remove the saved BRAIN session. Sign out was not completed.");
          return;
        }
        await refresh();
        window.location.assign("/");
      }}>Sign out & lock</button>:<button onClick={()=>{setProfileOpen(false);openLogin()}}>Log in</button>}</div>:null}
    </div>
  </header>;
}
