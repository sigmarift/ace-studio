import { useLocation } from "react-router-dom";
import type { NavGroup } from "../types";

export function Header({ nav }: { nav: NavGroup[] }) {
  const { pathname } = useLocation();
  const current =
    nav.flatMap((g) => g.items).find((it) => it.path === pathname)?.label ?? "ACE Studio";

  return (
    <header className="header">
      <span className="title">{current}</span>
      <div className="spacer" />
      {/* Global research context — becomes editable chips in a later phase. */}
      <span className="ctx-chip">USA · TOP3000 · <b>D1</b></span>
      <span className="cmdk">Search / run <kbd>⌘K</kbd></span>
    </header>
  );
}
