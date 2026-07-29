import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useToast } from "../../lib/toast";

interface Tier {
  device_id: string; tier: string; is_supporter: boolean; features: string[];
  donate_url: string; min_donation: number;
  success: { total: number; passed: number; success_rate: number };
}

// Success & Donation: the studio is free and never limits good research. When your verified
// success rate is high, you're invited to support from a small amount; a donating device
// unlocks scale/convenience. Entitlement is bound to this device by a signed licence.
export function SuccessDonation() {
  const { toast } = useToast();
  const [t, setT] = useState<Tier | null>(null);
  useEffect(() => { api.get<Tier>("/tier/status").then(setT); }, []);

  const rate = t ? Math.round(t.success.success_rate * 100) : 0;
  const strong = rate >= 40 && (t?.success.passed ?? 0) >= 3;

  return (
    <div className="dx-split" style={{ flex: 1, minHeight: 0 }}>
      <div className="panel panel-scroll" style={{ padding: 16 }}>
        <div className="dx-head"><b>Your success</b></div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 12, marginTop: 4 }}>
          {[
            { l: "Success rate", v: `${rate}%` },
            { l: "Passed the gate", v: t?.success.passed ?? "—" },
            { l: "Simulated", v: t?.success.total ?? "—" },
          ].map((k) => (
            <div key={k.l} className="panel" style={{ padding: 14, boxShadow: "none" }}>
              <div className="mut" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".5px" }}>{k.l}</div>
              <div style={{ fontSize: 26, fontWeight: 700, color: "var(--acc)", marginTop: 4 }}>{k.v}</div>
            </div>))}
        </div>
        <div className="mut" style={{ fontSize: 13, lineHeight: 1.7, marginTop: 14 }}>
          A verified success means an alpha cleared <b>every</b> gate metric — Sharpe, Fitness, turnover,
          in-sample tests, and (with the submission check) self / prod / powerpool correlation below 0.70 —
          in absolute value, with delay-0 held to Sharpe 2.69 / Fitness 1.5. The app never limits your
          research; these numbers just reflect how it's actually helping you.
        </div>
      </div>

      <div className="panel panel-scroll" style={{ padding: 16 }}>
        <div className="dx-head"><b>{t?.is_supporter ? "Supporter" : "Support ACE Studio"}</b>
          {t ? <span className="badge" style={{ background: t.is_supporter ? "var(--ok-weak)" : "var(--faint)", color: t.is_supporter ? "var(--ok)" : "var(--mut)", marginLeft: "auto" }}>{t.tier}</span> : null}</div>

        {t?.is_supporter ?
          <div className="mut" style={{ fontSize: 13, lineHeight: 1.7 }}>
            Thank you — this device is a supporter. Unlocked: {t.features.join(", ")}.
          </div> :
          <>
            <div style={{ fontSize: 13, lineHeight: 1.7 }}>
              {strong
                ? <>You're getting a <b>high success rate</b> — if the studio has earned it, you can support it from <b>${t?.min_donation}</b>. Donating unlocks scale &amp; convenience (bigger sweeps, batch cross-region, more) on this device — never the ability to do good research, which stays free.</>
                : <>The studio is <b>free and fully capable</b>. Once your verified success rate is high, you'll be invited to support it from just <b>${t?.min_donation}</b> — only if it has genuinely helped.</>}
            </div>
            <div className="dx-filters" style={{ marginTop: 12 }}>
              <a className="btn" href={t?.donate_url || "#"} target="_blank" rel="noopener" style={{ textDecoration: "none" }}>Donate from ${t?.min_donation}</a>
              <button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(t?.device_id || ""); toast("Device id copied — include it when you donate to unlock this device."); }}>Copy device id</button>
            </div>
          </>}

        <div className="dx-head" style={{ marginTop: 16 }}><b>This device</b></div>
        <div className="mut" style={{ fontSize: 12, lineHeight: 1.7 }}>
          Device id: <code>{t?.device_id ?? "…"}</code><br />
          Entitlement is bound to this device by a signed licence and verified offline — no account, no
          personal data. (A local unlock can ultimately be bypassed by anyone who controls the machine, so
          this runs on goodwill: a small ask, only after it's helped.)
        </div>
      </div>
    </div>
  );
}
