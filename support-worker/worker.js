// ACE Studio — Support collector (Cloudflare Worker).
// Receives issue reports from the app's backend (POST JSON) and forwards them to Telegram.
// The real secrets (bot token, chat id, shared secret) live as Worker secrets — never in the app.
//
// Secrets to set (wrangler secret put NAME, or Dashboard → Settings → Variables):
//   TG_TOKEN       Telegram bot token (from @BotFather)
//   TG_CHAT        your Telegram chat id (numeric; see README to obtain it)
//   SHARED_SECRET  must equal the app's support_token.txt (rejects anything else)

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/stats") {
      const supplied = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
      if (!env.ADMIN_SECRET || supplied !== String(env.ADMIN_SECRET).trim()) return new Response("forbidden", { status: 403 });
      if (!env.ACE_USAGE) return Response.json({ configured: false, unique_installations: 0 });
      let cursor, count = 0;
      do { const page = await env.ACE_USAGE.list({ prefix: "install:", cursor }); count += page.keys.length; cursor = page.list_complete ? undefined : page.cursor; } while (cursor);
      return Response.json({ configured: true, unique_installations: count });
    }
    if (request.method !== "POST") {
      return new Response("ace-support: ok", { status: 200 });
    }

    // Auth: the app sends `Authorization: Bearer <SHARED_SECRET>`. Trim BOTH sides so a trailing
    // newline pasted into the Worker secret (a common mistake) doesn't cause a false 403.
    const provided = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const expected = (env.SHARED_SECRET || "").trim();
    if (!expected || provided !== expected) {
      return new Response("forbidden", { status: 403 });
    }

    let body;
    try { body = await request.json(); } catch { return new Response("bad json", { status: 400 }); }
    if (body?.kind === "telemetry") {
      if (!env.ACE_USAGE) return new Response("usage store not configured", { status: 503 });
      const id = String(body.installation_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) return new Response("bad installation id", { status: 400 });
      await env.ACE_USAGE.put(`install:${id}`, JSON.stringify({ last_seen: new Date().toISOString(), version: String(body.version || "?"), os: String(body.os || "?") }));
      return Response.json({ ok: true });
    }
    const {
      category = "?", message = "", email = "",
      app = "ACE Studio", version = "?", os = "?", python = "?", logs = "",
    } = body || {};
    if (!String(message).trim()) return new Response("empty message", { status: 400 });

    // Plain text (no parse_mode) so code/expressions with special characters can't break formatting.
    let text =
      `🛎 ${app} — ${category}\n` +
      `v${version} · ${os} · py${python}\n` +
      (email ? `reply-to: ${email}\n` : "") +
      `\n${String(message).trim()}` +
      (logs ? `\n\n— logs (tail) —\n${String(logs).slice(-2500)}` : "");
    if (text.length > 4000) text = text.slice(0, 3990) + "\n…(truncated)";

    const tg = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: env.TG_CHAT, text, disable_web_page_preview: true }),
    });
    if (!tg.ok) {
      const detail = await tg.text();
      return new Response("telegram error: " + detail, { status: 502 });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  },
};
