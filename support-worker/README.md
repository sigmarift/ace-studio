# ACE Studio — Support collector (Cloudflare Worker)

Receives in-app issue reports and forwards them to your Telegram. Secrets live on the Worker, never
in the shipped app.

## What's already wired in the app
- `support_url.txt` (repo root) → `https://ace-support.0mwanikifred.workers.dev/`
- `support_token.txt` (repo root, gitignored) → the shared secret the app sends as `Bearer`.
  This must equal the Worker's `SHARED_SECRET`.

## One-time: get your Telegram chat id
1. Open Telegram, find **@acestudbot**, send it any message (e.g. `/start`).
2. Ask the maintainer to fetch it, or open:
   `https://api.telegram.org/bot<TG_TOKEN>/getUpdates` and read `result[].message.chat.id`.

## Deploy (Wrangler)
```bash
npm i -g wrangler          # if needed
cd support-worker
wrangler login             # opens the browser
wrangler secret put TG_TOKEN        # paste the bot token
wrangler secret put TG_CHAT         # paste your numeric chat id
wrangler secret put SHARED_SECRET   # paste the value from ../support_token.txt
wrangler secret put ADMIN_SECRET    # protects the private aggregate usage endpoint
wrangler deploy
```

## Optional anonymous installation count

Create a Workers KV namespace named `ACE_USAGE` and bind it to this Worker with the variable name
`ACE_USAGE` in the Cloudflare dashboard (Settings → Bindings → KV Namespace). Users must opt in
under ACE Settings. The app sends one daily heartbeat containing a random installation UUID, app
version, and OS family. It does not inspect or send MAC addresses, hostnames, BRAIN content,
expressions, sessions, or AI keys.

Read the aggregate count privately:

```bash
curl https://ace-support.0mwanikifred.workers.dev/stats \
  -H "Authorization: Bearer <ADMIN_SECRET>"
```

Or via the **Cloudflare dashboard**: Workers → create `ace-support` → paste `worker.js` → Settings →
Variables → add the three secrets → Deploy.

## Test
```bash
curl -X POST https://ace-support.0mwanikifred.workers.dev/ \
  -H "Authorization: Bearer <SHARED_SECRET>" -H "content-type: application/json" \
  -d '{"category":"bug","message":"hello from curl","version":"2.0.51","os":"test"}'
```
A Telegram message should arrive. In the app: **Report an issue** (header) → send.

## Add email later (optional)
In `worker.js`, after the Telegram send, also POST to an email API (Resend / MailChannels) with the
same `text`. Ask the maintainer to wire it if you want email alongside Telegram.
