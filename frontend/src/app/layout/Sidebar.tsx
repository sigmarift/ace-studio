import { NavLink } from "react-router-dom";
import { icon } from "../../lib/icons";
import { useSession } from "../../lib/useSession";
import { Wordmark } from "../../lib/Logo";
import type { NavGroup } from "../types";

export function Sidebar({ nav }: { nav: NavGroup[] }) {
  const sess = useSession();
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <Wordmark />
      </div>

      <nav className="sidebar-nav">
        {nav.map((g) => (
          <div key={g.group}>
            <div className="nav-group-label">{g.group}</div>
            {g.items.map((it) => (
              <NavLink key={it.id} to={it.path} end={it.path === "/"}
                className={({ isActive }) =>
                  "nav-link" + (isActive ? " active" : "") + (it.ready ? "" : " soon")}>
                {icon(it.icon)}
                <span>{it.label}</span>
                {!it.ready && <span className="soon-dot">soon</span>}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>

      <div className="sidebar-foot">
        <span className="lbl"><span className={"dot" + (sess.ok ? " ok" : "")} /> Session</span>
        <b>{sess.ok ? (sess.remaining_human || "active") : "not connected"}</b>
      </div>
    </aside>
  );
}
