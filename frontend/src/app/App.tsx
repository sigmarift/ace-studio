import { useEffect, useState } from "react";
import { Routes, Route } from "react-router-dom";
import { Sidebar } from "./layout/Sidebar";
import { Header } from "./layout/Header";
import { CommandCenter } from "../features/command/CommandCenter";
import { Placeholder } from "../features/common/Placeholder";
import { useAutoScale } from "../lib/useAutoScale";
import { api } from "../lib/api";
import type { NavGroup } from "./types";
import "./shell.css";

export function App() {
  useAutoScale();
  const [nav, setNav] = useState<NavGroup[]>([]);

  useEffect(() => {
    api.get<{ nav: NavGroup[] }>("/meta/nav").then((d) => setNav(d.nav ?? []));
  }, []);

  const items = nav.flatMap((g) => g.items);

  return (
    <div className="shell">
      <Sidebar nav={nav} />
      <div className="shell-main">
        <Header nav={nav} />
        <main className="shell-content">
          <Routes>
            <Route path="/" element={<CommandCenter />} />
            {items
              .filter((it) => it.path !== "/")
              .map((it) => (
                <Route
                  key={it.id}
                  path={it.path}
                  element={<Placeholder title={it.label} ready={it.ready} />}
                />
              ))}
            <Route path="*" element={<Placeholder title="Not found" ready={false} />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
