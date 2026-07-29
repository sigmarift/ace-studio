import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";

// Support: compose a clear report and copy it (no server dependency), with live
// diagnostics attached so the app owner can help without asking a dozen questions.
export function Support() {
  const { toast } = useToast();
  const [category, setCategory] = useState("bug");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [diag, setDiag] = useState("");

  useEffect(() => {
    Promise.all([api.get<any>(""), api.get<any>("/session/status"), api.get<any>("/analytics/summary")])
      .then(([info, sess, sum]) => {
        setDiag([
          `app: ${info.app} v${info.version}`,
          `modules: ${(info.modules || []).join(", ")}`,
          `session: ${sess.ok ? "active (" + (sess.remaining_human || "") + ")" : "none"}`,
          `results: ${sum.total} simulated, ${sum.passed} passed (${Math.round((sum.success_rate || 0) * 100)}%)`,
        ].join("\n"));
      });
  }, []);

  const composed = `[${category}] ${subject || "(no subject)"}\n\n${message}\n\n--- diagnostics ---\n${diag}`;

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Report an issue</b></div>
        <div className="dx-filters">
          {["bug", "error", "question", "feature"].map((c) =>
            <span key={c} className={"pill" + (category === c ? " on" : "")} onClick={() => setCategory(c)}>{c}</span>)}
        </div>
        <label className="fld" style={{ marginTop: 8 }}><span>Subject</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="short summary" /></label>
        <label className="fld" style={{ marginTop: 8 }}><span>What happened?</span>
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} style={{ minHeight: 150 }}
            placeholder="Describe the issue and the steps to reproduce it." /></label>
        <div className="dx-filters" style={{ marginTop: 8 }}>
          <button className="btn" onClick={() => { navigator.clipboard?.writeText(composed); toast("Copied — send it to the app owner."); }}>Copy report</button>
        </div>
      </div>
      <div className="panel" style={{ padding: 14 }}>
        <div className="dx-head"><b>Diagnostics</b><span className="mut">attached automatically</span></div>
        <div className="panel-scroll">
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 12.5, margin: 0, lineHeight: 1.7 }}>{diag || "…"}</pre>
        </div>
      </div>
    </div>
  );
}
