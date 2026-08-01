import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { usePersistentState } from "../lib/persist";
import "./breathe.css";

// A gentle breathing companion that appears ONLY while a background job is running — turning the
// anxious wait for simulations into a calm, paced-breath moment (4s in · 4s hold · 6s out). It
// discourages the frantic cancel-and-re-fire habit that produces sloppy multiple-testing. Pure
// CSS, no external calls, honours prefers-reduced-motion, and can be turned off in Settings.
const LINES = [
  "Breathe while it runs.",
  "Steady hands, clear head.",
  "Nothing to fix right now — just breathe.",
  "Let the work finish; let your mind settle.",
  "Patience is part of the process.",
  "In through calm, out through doubt.",
];

export function BreatheCompanion() {
  const [enabled] = usePersistentState("breathe:enabled", true);
  const [running, setRunning] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [line, setLine] = useState(LINES[0]);
  const seenIdle = useRef(true);

  // Poll the shared job tray for any running job.
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const tick = async () => {
      const d = await api.get<{ jobs: any[] }>("/meta/jobs");
      if (!alive || d.error) return;
      const anyRunning = (d.jobs || []).some((j) => j.status === "running");
      setRunning(anyRunning);
      // Reset a manual dismissal once things go idle, so it can reappear on the next run.
      if (!anyRunning) { if (!seenIdle.current) setDismissed(false); seenIdle.current = true; }
      else seenIdle.current = false;
    };
    tick();
    const t = window.setInterval(tick, 3000);
    return () => { alive = false; window.clearInterval(t); };
  }, [enabled]);

  // Rotate a soft line while visible.
  useEffect(() => {
    if (!running || dismissed) return;
    setLine(LINES[Math.floor(Math.random() * LINES.length)]);
    const t = window.setInterval(() => setLine(LINES[Math.floor(Math.random() * LINES.length)]), 14000);
    return () => window.clearInterval(t);
  }, [running, dismissed]);

  if (!enabled || !running || dismissed) return null;

  return (
    <div className="breathe" role="status" aria-label="Breathing companion">
      <button className="breathe-x" onClick={() => setDismissed(true)} title="Hide" aria-label="Hide">✕</button>
      <div className="breathe-orb">
        <span className="breathe-phase p-in">in</span>
        <span className="breathe-phase p-hold">hold</span>
        <span className="breathe-phase p-out">out</span>
        <span className="breathe-phase p-still">breathe</span>
      </div>
      <div className="breathe-line">{line}</div>
    </div>
  );
}
