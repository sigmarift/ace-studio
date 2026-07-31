import { useEffect, useRef, useState } from "react";
import { usePersistentState } from "../lib/persist";
import { pickDaily, todayKey, type Quote } from "../lib/quotes";
import "./dailyquote.css";

// Always-visible top ribbon carrying the day's reminder. The typewriter reveal plays ONCE per
// day (the "reminder" moment); the rest of the day the same line sits there statically. Honours
// prefers-reduced-motion. Deterministic per user+day, so it's steady and personal, not random.
export function DailyQuote() {
  const [quote] = useState<Quote>(() => pickDaily());
  const [seenDay, setSeenDay] = usePersistentState<string>("quoteSeenDate", "");
  const today = todayKey();
  const firstOfDay = seenDay !== today;

  const reduce = typeof window !== "undefined"
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const animate = firstOfDay && !reduce;

  const [shown, setShown] = useState(animate ? "" : quote.text);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    // Stamp today's date once, so the reveal is a once-per-day event.
    if (firstOfDay) setSeenDay(today);
    if (!animate) return;
    let i = 0;
    const step = () => {
      i++;
      setShown(quote.text.slice(0, i));
      if (i < quote.text.length) timer.current = window.setTimeout(step, 34);
    };
    timer.current = window.setTimeout(step, 350);   // small beat before it types
    return () => { if (timer.current) window.clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const typing = animate && shown.length < quote.text.length;

  return (
    <div className={`dq dq-${quote.theme}`} role="status" aria-label="Daily reminder">
      <span className="dq-mark">✦</span>
      <span className="dq-text">
        {shown}
        {typing ? <span className="dq-caret" aria-hidden="true" /> : null}
      </span>
      {quote.author && !typing ? <span className="dq-by">— {quote.author}</span> : null}
    </div>
  );
}
