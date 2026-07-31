// A curated, on-brand quote bank shown as a daily reminder ribbon. No LLM, no network:
// instant, offline-safe, free, and always in-voice. Selection is DETERMINISTIC per
// (user-seed + calendar day) so a given person sees one stable quote all day, two people
// almost always see different ones, and it rotates on its own each day.

export type QuoteTheme =
  | "boldness" | "choices" | "research" | "teamwork" | "together";

export interface Quote { text: string; author?: string; theme: QuoteTheme; }

// ~70 lines across the themes you asked for: being bold / cold under fire, choices &
// opportunity cost, research rigor, helping each other, and shining together.
export const QUOTES: Quote[] = [
  // ── Boldness / conviction under uncertainty ───────────────────────────────
  { text: "Be cold on the process, warm on the people.", theme: "boldness" },
  { text: "Conviction is what's left after the doubt has had its say.", theme: "boldness" },
  { text: "The market pays for the trade you were brave enough to size.", theme: "boldness" },
  { text: "Fortune favours the prepared mind.", author: "Louis Pasteur", theme: "boldness" },
  { text: "Stay calm when the curve turns red — that's when edge is earned.", theme: "boldness" },
  { text: "Bold is not loud. Bold is doing the hard test anyway.", theme: "boldness" },
  { text: "Risk comes from not knowing what you're doing.", author: "Warren Buffett", theme: "boldness" },
  { text: "A ship in harbour is safe, but that is not what ships are built for.", author: "John A. Shedd", theme: "boldness" },
  { text: "Cold blood, clear head, clean signal.", theme: "boldness" },
  { text: "Courage is grace under pressure.", author: "Ernest Hemingway", theme: "boldness" },
  { text: "The best alpha you'll ever run is the one you didn't flinch on.", theme: "boldness" },
  { text: "Doubt kills more ideas than failure ever will.", theme: "boldness" },

  // ── Choices / opportunity cost ────────────────────────────────────────────
  { text: "Every alpha you run is one you chose over all the others.", theme: "choices" },
  { text: "The cost of any choice is the best idea you set aside for it.", theme: "choices" },
  { text: "Say no on purpose so your yes means something.", theme: "choices" },
  { text: "Ideas are cheap; the discipline to pick one is not.", theme: "choices" },
  { text: "You can do anything, but not everything — choose your one thing today.", theme: "choices" },
  { text: "The right question, chosen early, beats a hundred late answers.", theme: "choices" },
  { text: "Focus is deciding what NOT to research.", theme: "choices" },
  { text: "A good decision made now beats a perfect one made never.", theme: "choices" },
  { text: "Kill your darlings fast; the dataset won't miss them.", theme: "choices" },
  { text: "Simplicity is the ultimate sophistication.", author: "Leonardo da Vinci", theme: "choices" },
  { text: "Choose the hypothesis you can be wrong about cleanly.", theme: "choices" },

  // ── Research rigor / the craft ────────────────────────────────────────────
  { text: "In-sample is a story; out-of-sample is the truth.", theme: "research" },
  { text: "Torture the data long enough and it will confess to anything.", author: "Ronald Coase", theme: "research" },
  { text: "One hypothesis at a time — count every test you run.", theme: "research" },
  { text: "It is the mark of a truly intelligent person to be moved by statistics.", author: "George Bernard Shaw", theme: "research" },
  { text: "The plural of anecdote is not data.", theme: "research" },
  { text: "If it doesn't survive the holdout, it didn't happen.", theme: "research" },
  { text: "Doubt is the origin of wisdom.", author: "René Descartes", theme: "research" },
  { text: "Trust the process — but verify the correlation.", theme: "research" },
  { text: "An approximate answer to the right question is worth more than an exact answer to the wrong one.", author: "John Tukey", theme: "research" },
  { text: "Elegance in an alpha is a signal you understood the data.", theme: "research" },
  { text: "First make it correct, then make it robust, then make it fast.", theme: "research" },
  { text: "The signal is quiet. Turn down the noise, not the standards.", theme: "research" },
  { text: "Overfitting is flattery from your own data.", theme: "research" },
  { text: "Curiosity is the engine of achievement.", author: "Ken Robinson", theme: "research" },

  // ── Teamwork / helping each other ─────────────────────────────────────────
  { text: "Alone we go fast; together we go far.", theme: "teamwork" },
  { text: "Lift as you climb — someone once did it for you.", theme: "teamwork" },
  { text: "Share the idea that failed; it saves a teammate a week.", theme: "teamwork" },
  { text: "None of us is as smart as all of us.", author: "Ken Blanchard", theme: "teamwork" },
  { text: "A rising tide lifts all boats.", theme: "teamwork" },
  { text: "Great research is a relay, not a solo sprint.", theme: "teamwork" },
  { text: "Teach what you just learned while it's still fresh.", theme: "teamwork" },
  { text: "The strength of the team is each member; the strength of each member is the team.", author: "Phil Jackson", theme: "teamwork" },
  { text: "Ask early, ask often — questions are free, blind alleys are not.", theme: "teamwork" },
  { text: "Credit is not a scarce resource. Give it away.", theme: "teamwork" },
  { text: "Help someone else's alpha pass and yours gets sharper too.", theme: "teamwork" },
  { text: "Coming together is a beginning, staying together is progress, working together is success.", author: "Henry Ford", theme: "teamwork" },

  // ── Shine together / collective edge ──────────────────────────────────────
  { text: "Let's shine together. ✦", theme: "together" },
  { text: "Your edge grows when you hand a piece of it to someone else.", theme: "together" },
  { text: "We don't compete for the light — we make more of it.", theme: "together" },
  { text: "Small wins, shared daily, become a culture.", theme: "together" },
  { text: "The best portfolios are built by the best communities.", theme: "together" },
  { text: "Talent wins games, teamwork wins championships.", author: "Michael Jordan", theme: "together" },
  { text: "Be the teammate you wish you had on your first day.", theme: "together" },
  { text: "Progress compounds — yours and everyone's beside you.", theme: "together" },
  { text: "Good work speaks; great work lifts the room.", theme: "together" },
  { text: "Shine bright, then hold the torch for the next researcher.", theme: "together" },
  { text: "The whole team is stronger than the sum of its alphas.", theme: "together" },
  { text: "Happy research — and let's shine together. ✦", theme: "together" },
];

// A stable, per-browser seed. If we ever expose the BRAIN username we can pass it in; until
// then a persistent random id makes the pick "different for different users" on the same day.
export function userSeed(): string {
  const KEY = "ace2:userSeed";
  try {
    let s = localStorage.getItem(KEY);
    if (!s) { s = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem(KEY, s); }
    return s;
  } catch {
    return "anon";
  }
}

// Local calendar day, e.g. "2026-07-31" — the rotation key.
export function todayKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Deterministic 32-bit string hash (FNV-1a style) — same input, same index, no storage.
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// The quote a given user sees on a given day. Stable all day, rotates each day, differs by user.
export function pickDaily(seed = userSeed(), day = todayKey()): Quote {
  return QUOTES[hash(`${seed}|${day}`) % QUOTES.length];
}
