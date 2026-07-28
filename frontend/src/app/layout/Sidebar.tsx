import { NavLink } from "react-router-dom";
import { icon } from "../../lib/icons";
import type { NavGroup } from "../types";

export function Sidebar({ nav }: { nav: NavGroup[] }) {
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="mark">A</span>
        <span>ACE <span className="sub">Studio</span></span>
      </div>

      <nav className="sidebar-nav">
        {nav.map((g) => (
          <div key={g.group}>
            <div className="nav-group-label">{g.group}</div>
            {g.items.map((it) => (
              <NavLink
                key={it.id}
                to={it.path}
                end={it.path === "/"}
                className={({ isActive }) =>
                  "nav-link" + (isActive ? " active" : "") + (it.ready ? "" : " soon")
                }
              >
                {icon(it.icon)}
                <span>{it.label}</span>
                {!it.ready && <span className="soon-dot">soon</span>}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>

      <div className="sidebar-foot">
        <span className="lbl"><span className="dot" /> Session</span>
        <b>not connected</b>
      </div>
    </aside>
  );
}
