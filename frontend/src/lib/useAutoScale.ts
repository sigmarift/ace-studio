import { useEffect } from "react";

// Keeps the whole UI scroll-free by shrinking it when the viewport is smaller than the
// design baseline (e.g. at 125%+ OS zoom, which reduces the CSS pixel viewport). We scale
// DOWN aggressively but never UP past 1, so the layout stays compact on big screens too.
const BASE_W = 1280;
const BASE_H = 760;
const MIN = 0.7;

export function useAutoScale() {
  useEffect(() => {
    const apply = () => {
      const s = Math.min(1, window.innerWidth / BASE_W, window.innerHeight / BASE_H);
      const clamped = Math.max(MIN, Math.round(s * 100) / 100);
      document.documentElement.style.setProperty("--ui-scale", String(clamped));
    };
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, []);
}
