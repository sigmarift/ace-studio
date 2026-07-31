import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { usePersistentState } from "../lib/persist";
import "./ambient.css";

const GENRES = ["ambient", "lofi", "classical", "jazz", "nature"];
interface Station { name: string; url: string; artist?: string; image?: string; duration?: number; }

// Header ambient-music player. An animated equalizer button opens a popover where the user picks
// a genre and station; audio streams from the free radio-browser.info directory (backend proxy).
// The equalizer bars animate only while something is playing. State persists across navigation.
export function AmbientPlayer() {
  const [open, setOpen] = useState(false);
  const [genre, setGenre] = usePersistentState("ambient:genre", "ambient");
  const [vol, setVol] = usePersistentState("ambient:vol", 0.6);
  const [stations, setStations] = useState<Station[]>([]);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const wrap = useRef<HTMLDivElement | null>(null);

  async function loadGenre(g: string, autoplay = false) {
    setGenre(g); setLoading(true); setErr("");
    const d = await api.get<any>(`/ambient/stations?tag=${encodeURIComponent(g)}`);
    setLoading(false);
    const st: Station[] = d.stations || [];
    setStations(st); setIdx(0);
    if (!st.length) { setErr(d.error || "No tracks found — try again."); return; }
    if (autoplay) play(st, 0);
  }

  function play(st: Station[], i: number) {
    const s = st[i]; const a = audio.current;
    if (!s || !a) return;
    setErr("");
    a.src = s.url; a.volume = vol;
    a.play().then(() => setPlaying(true)).catch(() => { setPlaying(false); setErr("This track wouldn't play — skipping."); });
    setIdx(i);
  }

  function toggle() {
    const a = audio.current; if (!a) return;
    if (playing) { a.pause(); setPlaying(false); }
    else if (stations.length) play(stations, idx);
    else loadGenre(genre, true);
  }
  // Header button: open the panel AND start music on click (unless it's already playing).
  function onButton() {
    const willOpen = !open;
    setOpen(willOpen);
    if (willOpen && !playing) {
      if (stations.length) play(stations, idx);
      else loadGenre(genre, true);
    }
  }
  const next = () => { if (stations.length) play(stations, (idx + 1) % stations.length); };

  useEffect(() => { if (audio.current) audio.current.volume = vol; }, [vol]);
  // Fetch the current genre's stations the first time the popover opens (no autoplay — browsers
  // block sound until a click, which the Play button provides).
  useEffect(() => { if (open && !stations.length) loadGenre(genre); /* eslint-disable-next-line */ }, [open]);
  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  return (
    <div className="amb" ref={wrap}>
      <audio ref={audio} onEnded={next} onError={() => setPlaying(false)} />
      <button className={"amb-btn" + (playing ? " on" : "")} onClick={onButton}
        title={playing ? `Playing: ${stations[idx]?.name || "ambient"}` : "Play ambient music"} aria-label="Ambient music">
        <span className="amb-eq"><i /><i /><i /><i /></span>
      </button>
      {open ? (
        <div className="amb-pop">
          <div className="amb-title">♪ Ambient music<span className="amb-x" onClick={() => setOpen(false)} title="Close">✕</span></div>
          <div className="amb-genres">
            {GENRES.map((g) => <span key={g} className={"pill" + (genre === g ? " on" : "")} onClick={() => loadGenre(g, true)}>{g}</span>)}
          </div>
          <div className="amb-now" title={stations[idx] ? `${stations[idx].name}${stations[idx].artist ? " — " + stations[idx].artist : ""}` : ""}>
            {loading ? <span className="amb-now-txt"><span className="spin" /> finding tracks…</span> : stations[idx] ? <>
              {stations[idx].image ? <img className="amb-art" src={stations[idx].image} alt="" /> : null}
              <span className="amb-now-txt">
                <b>{playing ? "♪ " : ""}{stations[idx].name}</b>
                {stations[idx].artist ? <span className="amb-artist">{stations[idx].artist}</span> : null}
              </span></> : <span className="amb-now-txt">Pick a genre to play</span>}
          </div>
          {err ? <div className="amb-err">{err}</div> : null}
          <div className="amb-controls">
            <button className="btn ghost sm" onClick={toggle}>{playing ? "⏸ Pause" : "▶ Play"}</button>
            <button className="btn ghost sm" onClick={next} disabled={!stations.length}>⏭ Next</button>
            <span className="amb-vol">🔊<input type="range" min={0} max={1} step={0.05} value={vol} onChange={(e) => setVol(+e.target.value)} /></span>
          </div>
          {stations.length ? (
            <div className="amb-list">
              {stations.map((s, i) => (
                <div key={i} className={"amb-item" + (i === idx && playing ? " on" : "")} onClick={() => play(stations, i)} title={`${s.name}${s.artist ? " — " + s.artist : ""}`}>
                  {i === idx && playing ? "▸ " : ""}{s.name}{s.artist ? <span className="amb-item-artist"> · {s.artist}</span> : null}
                </div>))}
            </div>) : null}
          <div className="amb-hint">Royalty-free music via Jamendo</div>
        </div>
      ) : null}
    </div>
  );
}
