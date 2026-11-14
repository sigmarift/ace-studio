import { useEffect, useState } from "react";

const PROFILE_URL = "https://support.worldquantbrain.com/hc/en-us/profiles/22502863900823";
const DISMISSED_KEY = "ace-creator-bubble-dismissed-at";
const MESSAGES = [
  "Enjoying ACE? Read Fred’s BRAIN posts ✦",
  "Take a research break—see what Fred is exploring.",
  "Found something useful? A post upvote helps a lot!",
];

export function CreatorBubble() {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState(0);

  // Opens only when clicked; it no longer pops up over work on its own.
  useEffect(() => {
    if (!open) return;
    const rotate = window.setInterval(() => setMessage(v => (v + 1) % MESSAGES.length), 9000);
    return () => window.clearInterval(rotate);
  }, [open]);

  function dismiss() {
    localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    setOpen(false);
  }

  function visit() {
    window.open(PROFILE_URL, "_blank", "noopener,noreferrer");
    setOpen(false);
  }

  return <div className={"creator-bubble" + (open ? " open" : "")}>
    {open ? <div className="creator-speech" role="status">
      <button className="creator-dismiss" onClick={dismiss} aria-label="Minimize creator message" title="Close">×</button>
      <span className="creator-label">CREATOR CORNER</span>
      <b>{MESSAGES[message]}</b>
      <div><button onClick={visit}>View posts ↗</button><small>Fred Mwaniki</small></div>
    </div> : null}
    <button className="creator-toon" onClick={() => setOpen(v => !v)} aria-label="Open Creator Corner" title="Creator Corner · Fred Mwaniki">
      <span className="creator-face"><i/><i/><b>⌣</b></span>
      <em>✦</em>
    </button>
  </div>;
}
