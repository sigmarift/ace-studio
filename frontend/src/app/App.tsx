import { useEffect, useState, type ComponentType } from "react";
import { Routes, Route, useLocation } from "react-router-dom";
import { ErrorBoundary } from "./ErrorBoundary";
import { Sidebar } from "./layout/Sidebar";
import { Header } from "./layout/Header";
import { useTheme } from "../lib/useTheme";
import { Placeholder } from "../features/common/Placeholder";
import { useAutoScale } from "../lib/useAutoScale";
import { ResearchProvider } from "../lib/store";
import { ToastProvider } from "../lib/toast";
import { SessionProvider, useSession } from "../lib/session";
import { AuthLanding, LoginGate } from "./LoginGate";
import { DailyQuote } from "./DailyQuote";
import { api } from "../lib/api";
import { useButtonBusyFeedback } from "../lib/useButtonBusyFeedback";
import type { NavGroup } from "./types";
import "./shell.css";
import { ResearchBackground } from "../components/ResearchBackground";
import { CommandCenter } from "../features/command/CommandCenter";
import { DataExplorer } from "../features/data/DataExplorer";
import { Generation } from "../features/generate/Generation";
import { Simulation } from "../features/simulate/Simulation";
import { EvolutionLab } from "../features/evolve/EvolutionLab";
import { ResultsAnalytics } from "../features/results/ResultsAnalytics";
import { Portfolio } from "../features/portfolio/Portfolio";
import { PromptLibrary } from "../features/prompts/PromptLibrary";
import { SuperAlpha } from "../features/super/SuperAlpha";
import { OperatorAtlas } from "../features/operators/OperatorAtlas";
import { Settings } from "../features/settings/Settings";
import { ResearchGraph } from "../features/graph/ResearchGraph";
import { StrategyLab } from "../features/strategy/StrategyLab";
import { TemplateStudio } from "../features/templates/TemplateStudio";
import { CatalogSync } from "../features/catalog/CatalogSync";
import { MyAlphas } from "../features/account/MyAlphas";
import { RegionAtlas } from "../features/regions/RegionAtlas";

const SCREENS: Record<string, ComponentType> = {
  "/": CommandCenter,
  "/data": DataExplorer,
  "/catalog": CatalogSync,
  "/my-alphas": MyAlphas,
  "/regions": RegionAtlas,
  "/generate": Generation,
  "/simulate": Simulation,
  "/evolution": EvolutionLab,
  "/results": ResultsAnalytics,
  "/graph": ResearchGraph,
  "/portfolio": Portfolio,
  "/prompts": PromptLibrary,
  "/super": SuperAlpha,
  "/operators": OperatorAtlas,
  "/settings": Settings,
  "/strategies": StrategyLab,
  "/templates": TemplateStudio,
};

/**
 * App-level authentication boundary.
 *
 * The old shell mounted every research screen and then painted a login modal over it. That was
 * visually confusing and still allowed the shell/store to issue local research requests before
 * authentication. The new boundary mounts *only* the session observer until BRAIN confirms a
 * session. No sidebar, store, navigation map or research screen exists behind the landing page.
 */
export function App() {
  useAutoScale();
  useButtonBusyFeedback();
  return (
    <ToastProvider>
      <SessionProvider>
        <AuthenticatedApplication />
      </SessionProvider>
    </ToastProvider>
  );
}

function AuthenticatedApplication() {
  const { s, loading } = useSession();
  // A persisted session file can contain an expired or otherwise unusable token. Keep the sign-in
  // surface available while the backend checks it; only a confirmed `ok` response may mount the
  // research workspace. This avoids presenting file existence as active authentication.
  if (!s.ok) return <AuthLanding checking={loading || s.state === "unknown" || s.state === "loading"} />;
  return (
    <ResearchProvider>
      <WorkspaceShell />
    </ResearchProvider>
  );
}

function WorkspaceShell() {
  const { theme } = useTheme();
  const [navRaw, setNav] = useState<NavGroup[]>([]);
  const { pathname } = useLocation();

  useEffect(() => {
    api.get<{ nav: NavGroup[] }>("/meta/nav").then((d) => setNav(d.nav ?? []));
  }, []);

  const nav = navRaw
    .map((g) => ({ ...g, items: g.items.filter((it) => it.path in SCREENS) }))
    .filter((g) => g.items.length);
  const items = nav.flatMap((g) => g.items);

  return (
    <>
      <ResearchBackground mode={theme} />
      <div className="shell">
        <Sidebar nav={nav} />
        <div className="shell-main">
          <Header nav={nav} />
          <DailyQuote />
          {/* This modal is now renewal-only. A missing session unmounts the shell entirely. */}
          <LoginGate />
          <main className="shell-content">
            <ErrorBoundary key={pathname}>
              <Routes>
                {items.map((it) => {
                  const Screen = SCREENS[it.path];
                  return (
                    <Route
                      key={it.id}
                      path={it.path}
                      element={Screen ? <Screen /> : <Placeholder title={it.label} ready={it.ready} />}
                    />
                  );
                })}
                <Route path="/" element={<CommandCenter />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Placeholder title="Not found" ready={false} />} />
              </Routes>
            </ErrorBoundary>
          </main>
          <footer className="shell-foot">
            <span>ACE Studio</span><span className="sep">·</span>
            <span>Created by <b>Fred Mwaniki</b></span><span className="sep">·</span>
            <span>Local Alpha Research Lab</span>
            <span className="right">Happy Research ✦ · Let's Shine Together!</span>
          </footer>
        </div>
      </div>
    </>
  );
}
