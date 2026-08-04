import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";
import "./support.css";

interface Method { id: string; label: string; icon?: string; kind: "link" | "copy"; value: string; hint?: string; }
interface Post { id: string; label: string; url: string; }
interface Info { title: string; blurb: string; footer?: string; methods: Method[]; posts?: Post[]; }

// When there are more than this many community posts, we stop listing them in the little
// dropdown and open a right-side SHEET instead (which closes on an outside click).
const INLINE_POSTS_MAX = 2;

// A warm "support the maker" DROPDOWN. Deliberately NOT a paywall: every feature stays unlocked.
// Payment handles + post links arrive from the backend at open-time (decrypted from a sealed
// blob), never baked into this bundle.
export function SupportButton() {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if ((open || sheet) && !info) api.get<Info>("/credits/info").then((d) => { if (!d.error) setInfo(d); });
  }, [open, sheet, info]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const onClick = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onClick); };
  }, [open]);

  const copy = async (m: Method) => {
    try { await navigator.clipboard.writeText(m.value); toast(`${m.label} copied.`, "ok"); }
    catch { toast(m.value); }
  };

  const posts = info?.posts || [];
  const openSheet = () => { setOpen(false); setSheet(true); };

  return (
    <div className="sp-wrap" ref={wrap}>
      <button className="icon-btn coffee-btn" onClick={() => setOpen((v) => !v)} title="Support the maker" aria-label="Support">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8h1a3 3 0 0 1 0 6h-1" /><path d="M3 8h15v6a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8z" />
          <path d="M7 2v2M11 2v2M15 2v2" />
        </svg>
      </button>

      {open ? (
        <div className="sp-pop" role="dialog" aria-label="Support the maker">
          {!info ? (
            <div className="sp-loading"><span className="spin" /> loading…</div>
          ) : (
            <>
              <div className="sp-title">{info.title}</div>
              <p className="sp-blurb">{info.blurb}</p>
              <div className="sp-methods">
                {info.methods.map((m) => (
                  <div key={m.id} className="sp-method">
                    <div className="sp-mrow">
                      <span className="sp-ic" aria-hidden>{m.icon || "•"}</span>
                      <div className="sp-mtext">
                        <div className="sp-mlabel">{m.label}</div>
                        {m.hint ? <div className="sp-mhint">{m.hint}</div> : null}
                        {m.kind === "copy" ? <div className="sp-mval">{m.value}</div> : null}
                      </div>
                      {m.kind === "link" ? (
                        <a className="btn sm" href={m.value} target="_blank" rel="noopener noreferrer">Open →</a>
                      ) : (
                        <button className="btn sm" onClick={() => copy(m)}>Copy</button>
                      )}
                    </div>
                  </div>
                ))}
                {!info.methods.length ? <div className="sp-mhint">Support options are unavailable right now.</div> : null}
              </div>

              {posts.length ? (
                <div className="sp-posts">
                  <div className="sp-posts-h">Or just like a post 💛</div>
                  {posts.length <= INLINE_POSTS_MAX ? (
                    posts.map((p) => (
                      <a key={p.id} className="sp-post" href={p.url} target="_blank" rel="noopener noreferrer">
                        <span className="sp-heart">❤</span><span className="sp-post-label">{p.label}</span><span className="sp-go">→</span>
                      </a>
                    ))
                  ) : (
                    <button className="btn sm sp-likeall" onClick={openSheet}>❤ Like my posts ({posts.length})</button>
                  )}
                </div>
              ) : null}

              {info.footer ? <div className="sp-foot">{info.footer}</div> : null}
            </>
          )}
        </div>
      ) : null}

      {sheet ? <PostsSheet posts={posts} onClose={() => setSheet(false)} /> : null}
    </div>
  );
}

// A drawer that slides in from the right listing every community post to "Like". Closes when you
// click the backdrop (outside it) or press Escape.
function PostsSheet({ posts, onClose }: { posts: Post[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="sp-sheet-backdrop" onMouseDown={onClose}>
      <aside className="sp-sheet" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Community posts">
        <div className="sp-sheet-head">
          <span>Like my posts 💛</span>
          <button className="sp-x" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="sp-sheet-sub">A like or a comment helps these reach more researchers — thank you.</p>
        <div className="sp-sheet-list">
          {posts.map((p) => (
            <a key={p.id} className="sp-sheet-item" href={p.url} target="_blank" rel="noopener noreferrer">
              <span className="sp-heart">❤</span>
              <span className="sp-post-label">{p.label}</span>
              <span className="btn ghost sm sp-likebtn">Like →</span>
            </a>
          ))}
          {!posts.length ? <div className="sp-mhint">No posts yet.</div> : null}
        </div>
      </aside>
    </div>
  );
}
