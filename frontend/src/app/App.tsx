import { useEffect, useState, type ComponentType } from "react";
import { Routes, Route } from "react-router-dom";
import { Sidebar } from "./layout/Sidebar";
import { Header } from "./layout/Header";
import { CommandCenter } from "../features/command/CommandCenter";
import { DataExplorer } from "../features/data/DataExplorer";
import { KnowledgeGraph } from "../features/knowledge/KnowledgeGraph";
import { ResearchLab } from "../features/research/ResearchLab";
import { Generation } from "../features/generate/Generation";
import { Simulation } from "../features/simulate/Simulation";
import { ResultsAnalytics } from "../features/results/ResultsAnalytics";
import { Portfolio } from "../features/portfolio/Portfolio";
import { PromptLibrary } from "../features/prompts/PromptLibrary";
import { Placeholder } from "../features/common/Placeholder";
import { useAutoScale } from "../lib/useAutoScale";
import { ResearchProvider } from "../lib/store";
import { ToastProvider } from "../lib/toast";
import { api } from "../lib/api";
import type { NavGroup } from "./types";
import "./shell.css";

const SCREENS: Record<string, ComponentType> = {
  "/": CommandCenter,
  "/data": DataExplorer,
  "/knowledge": KnowledgeGraph,
  "/research": ResearchLab,
  "/generate": Generation,
  "/simulate": Simulation,
  "/results": ResultsAnalytics,
  "/portfolio": Portfolio,
  "/prompts": PromptLibrary,
};

export function App() {
  useAutoScale();
  const [nav, setNav] = useState<NavGroup[]>([]);
  useEffect(() => { api.get<{ nav: NavGroup[] }>("/meta/nav").then((d) => setNav(d.nav ?? [])); }, []);
  const items = nav.flatMap((g) => g.items);

  return (
    <ToastProvider>
      <ResearchProvider>
        <div className="shell">
          <Sidebar nav={nav} />
          <div className="shell-main">
            <Header nav={nav} />
            <main className="shell-content">
              <Routes>
                {items.map((it) => {
                  const Screen = SCREENS[it.path];
                  return (
                    <Route key={it.id} path={it.path}
                      element={Screen ? <Screen /> : <Placeholder title={it.label} ready={it.ready} />} />
                  );
                })}
                <Route path="/" element={<CommandCenter />} />
                <Route path="*" element={<Placeholder title="Not found" ready={false} />} />
              </Routes>
            </main>
          </div>
        </div>
      </ResearchProvider>
    </ToastProvider>
  );
}
