import { useLocation } from "react-router-dom";
import { useResearch } from "../../lib/store";
import type { NavGroup } from "../types";

export function Header({ nav, onSearch }: { nav: NavGroup[]; onSearch: () => void }) {
  const { pathname } = useLocation();
  const { ctx } = useResearch();
  const current = nav.flatMap((g) => g.items).find((it) => it.path === pathname)?.label ?? "ACE Studio";

  return (
    <header className="header">
      <span className="title">{current}</span>
      <div className="spacer" />
      {/* Live research context (edit it on the Data Explorer). */}
      <span className="ctx-chip">{ctx.region} · {ctx.universe} · <b>D{ctx.delay}</b> · {ctx.instrument}</span>
      <span className="cmdk" onClick={onSearch} title="Search this app (screens & actions)">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4-4" /></svg>
        Search <kbd>⌘K</kbd>
      </span>
    </header>
  );
}
