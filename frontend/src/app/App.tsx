import { lazy, memo, Suspense, useEffect, useState, type ComponentType } from "react";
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
import { api } from "../lib/api";
import { useButtonBusyFeedback } from "../lib/useButtonBusyFeedback";
import type { NavGroup } from "./types";
import "./shell.css";
// Shared terminal styles must also be present when entering a lazy route directly.
import "../features/workspace.css";
import "../features/data/data.css";
import { ResearchBackground } from "../components/ResearchBackground";
const CommandCenter = lazy(() => import("../features/command/CommandCenter").then(m => ({ default: m.CommandCenter })));
const DataExplorer = lazy(() => import("../features/data/DataExplorer").then(m => ({ default: m.DataExplorer })));
const Generation = lazy(() => import("../features/generate/Generation").then(m => ({ default: m.Generation })));
const AutoPilot = lazy(() => import("../features/forge/AlphaForge").then(m => ({ default: m.AutoPilot })));
const Simulation = lazy(() => import("../features/simulate/Simulation").then(m => ({ default: m.Simulation })));
const EvolutionLab = lazy(() => import("../features/evolve/EvolutionLab").then(m => ({ default: m.EvolutionLab })));
const ResultsAnalytics = lazy(() => import("../features/results/ResultsAnalytics").then(m => ({ default: m.ResultsAnalytics })));
const Portfolio = lazy(() => import("../features/portfolio/Portfolio").then(m => ({ default: m.Portfolio })));
const PromptLibrary = lazy(() => import("../features/prompts/PromptLibrary").then(m => ({ default: m.PromptLibrary })));
const SuperAlpha = lazy(() => import("../features/super/SuperAlpha").then(m => ({ default: m.SuperAlpha })));
const OperatorAtlas = lazy(() => import("../features/operators/OperatorAtlas").then(m => ({ default: m.OperatorAtlas })));
const Settings = lazy(() => import("../features/settings/Settings").then(m => ({ default: m.Settings })));
const ResearchGraph = lazy(() => import("../features/graph/ResearchGraph").then(m => ({ default: m.ResearchGraph })));
const StrategyLab = lazy(() => import("../features/strategy/StrategyLab").then(m => ({ default: m.StrategyLab })));
const TemplateStudio = lazy(() => import("../features/templates/TemplateStudio").then(m => ({ default: m.TemplateStudio })));
const CatalogSync = lazy(() => import("../features/catalog/CatalogSync").then(m => ({ default: m.CatalogSync })));
const MyAlphas = lazy(() => import("../features/account/MyAlphas").then(m => ({ default: m.MyAlphas })));
const Overnight = lazy(() => import("../features/overnight/Overnight").then(m => ({ default: m.Overnight })));
const RegionAtlas = lazy(() => import("../features/regions/RegionAtlas").then(m => ({ default: m.RegionAtlas })));

const SCREENS: Record<string, ComponentType> = {
  "/": Overnight,
  "/overview": CommandCenter,
  "/data": DataExplorer,
  "/catalog": CatalogSync,
  "/my-alphas": MyAlphas,
  "/regions": RegionAtlas,
  "/generate": Generation,
  "/autopilot": AutoPilot,
  "/forge": AutoPilot,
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

const WorkspaceShell = memo(function WorkspaceShell() {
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
          {/* This modal is now renewal-only. A missing session unmounts the shell entirely. */}
          <LoginGate />
          <main className="shell-content">
            <ErrorBoundary key={pathname}>
              <Suspense fallback={<div className="route-loading" role="status"><span className="spin"/> Opening screen…</div>}><Routes>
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
                <Route path="/forge" element={<AutoPilot />} />
                <Route path="/" element={<Overnight />} />
                <Route path="/overview" element={<CommandCenter />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Placeholder title="Not found" ready={false} />} />
              </Routes></Suspense>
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
});
