import { useLocation } from "react-router-dom";
import { useResearch } from "../../lib/store";
import type { NavGroup } from "../types";

export function Header({ nav }: { nav: NavGroup[] }) {
  const { pathname } = useLocation();
  const { ctx } = useResearch();
  const current = nav.flatMap((g) => g.items).find((it) => it.path === pathname)?.label ?? "ACE Studio";

  return (
    <header className="header">
      <span className="title">{current}</span>
      <div className="spacer" />
      {/* Live research context (edit it on the Data Explorer). */}
      <span className="ctx-chip">{ctx.region} · {ctx.universe} · <b>D{ctx.delay}</b> · {ctx.instrument}</span>
      <span className="cmdk">Search / run <kbd>⌘K</kbd></span>
    </header>
  );
}
