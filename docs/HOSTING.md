# Hosting on Vercel + Supabase, at $0

The owner chose this over a paid server (2026-11-14): no money for Render, so
F2M runs on free plans. Two Vercel projects hold the code; Supabase holds
everything that must last.

| Need | Where |
|---|---|
| Web portal | Vercel project **f2m-web**: root `apps/web`, Vite |
| API, USSD and voice callbacks | Vercel project **f2m-server**: root `apps/server`, Fastify as a function |
| Database | **Supabase Postgres**, schema `f2m` (kept out of Supabase's public REST API), through the session pooler (port 5432) |
| Photos, recordings, voice clips | **Supabase Storage**, public bucket `media` (written only with the server's service key) |
| The sweep (offer expiry, calls, payments, SMS, the 24 h receipt clock…) | **Supabase `pg_cron` + `pg_net`**, calling `POST /api/cron/sweep` every minute (and the fast lane every 20 s) with a secret |
| Logins | Supabase Auth (unchanged) |
| Live screen updates | the web polls (serverless instances share no memory) |

The browser only ever talks to **f2m-web**. Its `vercel.json` passes `/api`, `/ussd`,
`/voice`, `/health` and the tester pages through to f2m-server, so there is one
origin and no cross-origin setup.

Locally nothing changes: `npm run dev` uses **PGlite**, a real Postgres running
in-process, with its data in `data/pglite`. Files go on disk and the sweep runs on
timers. Tests use an in-memory PGlite. No Docker, no cloud account.

## How the code fits serverless

- **Every database call is async** (Postgres). While a transaction is open, `db`
  is that transaction (`db/client.ts`), so helpers called inside one stay inside it.
- **Registries** (regions, crops, units, rubrics) are cached in memory per
  instance (`loadRegistries()`), so crop names cost no round trip.
- **The server is bundled before Vercel sees it.** `vercel-build` runs
  `apps/server/scripts/bundle.mjs` (esbuild): `src/index.ts`, `@ftm/core` and
  the npm packages (all but sharp and PGlite) become one file,
  `dist/server.mjs`. Vercel's module loader cannot `require()` an ES module,
  which some packages do, and left to compile our TypeScript itself it fails
  (no file extensions on imports, TypeScript source in `node_modules`).
- **One plain function, no framework preset.** `apps/server/vercel.json` sets
  `framework: null` and sends every path to `api/server.mjs`, which hands the
  request to the bundled app (Fastify's serverless pattern). The tester pages in
  `public/` are served as static files. Vercel's Fastify preset never found
  the bundled app, and requests hung.
- **Cold starts don't migrate or seed.** The server's build runs `vercel-build`,
  which migrates and adds missing reference data. A cold start loads only the registry cache.
- **Nothing important is kept in memory between requests.** The price-feed clock
  is in the `settings` table, and a recording being heard in the background is
  saved there for whichever instance the "one moment" redirect reaches, kept
  alive by `waitUntil`.

## Deploy, step by step

**1. Supabase** (the project you already use for logins):
- Settings → API: copy the **service_role** key. It's secret; you'll paste it into
  Vercel only, never into the web project or the repo.
- Connect → **Session pooler**: copy the URI (port **5432**, not the transaction
  pooler on 6543, which loses queries from this driver) and put your
  database password in it. That's `DATABASE_URL`.

**2. Vercel: the server first** (New Project → import `NasamuAlhassan/F2M`):
- Root Directory: **`apps/server`**. Framework: leave it; `apps/server/vercel.json`
  overrides it (`framework: null`, one function).
- Environment variables:

  | Name | Value |
  |---|---|
  | `DATABASE_URL` | the session pooler URI from step 1 |
  | `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
  | `SUPABASE_SERVICE_ROLE_KEY` | the service_role key |
  | `STORAGE_PROVIDER` | `supabase` |
  | `CRON_SECRET` | a long random string (32+ characters) |
  | `CARRIER_WEBHOOK_TOKEN` | another long random string |
  | `ADMIN_USER_IDS` | the reviewers' Supabase user ids, comma-separated (who decides refused claims) |
  | `I18N_DRAFT_LOCALES_LIVE` | `true` |
  | `TTS_PROVIDER` | `space` (spoken calls; without it calls are text) |
  | `ASR_PROVIDER` | `space` (hears spoken answers) |
  | `MT_PROVIDER` | `space` (turns what was said into English) |
  | `HF_TOKEN` | a Hugging Face read token (optional). Sent with every call to the language Space, so its GPU time counts against that account: 5 minutes a day on a free account, 2 without a token. Also the key for photo grading on the Hugging Face router, and for the second photo grader below. Never logged |
  | `GRADING_FALLBACK_MODEL` | optional. The second real photo grader, tried once when the first fails, before any stand-in grade. Default: a Qwen vision model on the Hugging Face router, used only when `HF_TOKEN` is set. `off` turns it off; `GRADING_FALLBACK_BASE_URL` and `GRADING_FALLBACK_API_KEY` point it at another host |
  | `PUBLIC_BASE_URL` | leave for now; set in step 4 |

- Deploy. The build creates the tables and reference data. Note the URL, e.g.
  `https://f2m-server.vercel.app`. Check `https://f2m-server.vercel.app/health`.

**3. Point the web at it.** (Done: `https://f2m-server.vercel.app`.) Replace every server address in
`apps/web/vercel.json` with the server's address, then commit and push.

**4. Vercel: the web** (New Project → import the same repo again):
- Root Directory: **`apps/web`** (Vite). **Don't** accept "Services".
- Environment variables: only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
- Deploy, then set the server's `PUBLIC_BASE_URL` to the **web** address
  (e.g. `https://f2m.vercel.app`) and redeploy the server. Callbacks, QR codes
  and clip URLs are built from it.

**5. Supabase SQL editor:** paste `supabase/migrations/0003_media_and_sweep.sql`,
put in the server's sweep address and your `CRON_SECRET`, and run it. It creates
the `media` bucket and the two scheduled jobs.

**Check:** the web address loads, `/api/registries` lists 13 crops, and after a
minute `select * from net._http_response order by created desc limit 3;` in
Supabase shows `200` answers from the sweep.

Then ask the server what is working. One call checks the database, the login
keys, file storage, the sweep, the carrier, the language Space and the model
hosts, each with a small real request, and says what it found in plain words:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://f2m-server.vercel.app/api/cron/diagnostics
```

It answers `200` when nothing failed and `503` when something did, so an
uptime monitor can watch it. `off` in the list means a provider is still the
mock. Locally, `npm run doctor` prints the same report from `.env` (stop
`npm run dev` first: the local database opens for one process at a time).
The server also logs a `[settings]` warning at start for each setting that
will start but not work.

## Before real farmers use it

The steps above give a working test deployment. These are the settings that
separate it from a live one. `diagnostics` reports every one of them.

| Setting | Why |
|---|---|
| `SIMULATOR_ENABLED=false` | While it is `true`, `/ussd` and `/voice` take anyone's word for which phone is calling, `CARRIER_WEBHOOK_TOKEN` is not checked, and `/api/dev` is open: anyone can move the test clock, decide a claim, or read any phone's SMS. |
| `ADMIN_USER_IDS` | The only way to decide a refused claim once `/api/dev` is closed is `GET /api/admin/claims` and `POST /api/admin/claims/:id/resolve`, open to a signed-in login whose Supabase user id is on this list. Empty, a disputed order keeps its money held. |
| `CARRIER_WEBHOOK_TOKEN` on every callback URL | Africa's Talking does not sign its requests. Give it `…/ussd?token=…`, `…/voice/answer?token=…` and `…/voice/events?token=…`. Make a new value when you switch the simulator off: earlier versions put it in voice answers that anyone could get while the simulator was on. |
| `PUBLIC_BASE_URL` = the web address | QR codes, voice callbacks and voice clip URLs are built from it. |
| `NOTIFY_PROVIDER=at`, a live `AT_USERNAME`/`AT_API_KEY`, and `AT_SENDER_ID` | Ghana has no default sender ID. Without an approved one in `AT_SENDER_ID` a live account accepts the request and delivers nothing. |
| `VOICE_PROVIDER=at` with a live username and `AT_VOICE_NUMBER` | Africa's Talking has no working voice sandbox. |
| Supabase: new JWT signing keys | The server checks logins against the project's published keys. A project still on the legacy shared secret publishes none, and every signed-in request is refused. |
| Supabase: "Confirm phone" on once SMS works, or the invite list back on | Signup is open (D-062), so nothing proves a person owns their number: anyone who knows it can open that person's account (`supabase/README.md`). |

Still simulated whatever the settings: **payments**. Holds and payouts run on
the mock provider; no money moves until a licensed provider is added
(`docs/COSTS.md` §6). On serverless the mock also forgets its test numbers
between instances, so the "payment fails" and "payment stuck" test numbers
only behave on a single always-on server.

## Demo mode (stage, booth, judges)

For a live demo on the hosted site. Two settings on the **server** project:

| Name | Value |
|---|---|
| `DEMO_MODE` | `true` |
| `DEMO_PRESENTER_KEY` | a passphrase of 12+ characters, for the presenter panel only |

With `DEMO_MODE=true` the server **refuses to start** unless `PAYMENT_PROVIDER`,
`NOTIFY_PROVIDER` and `VOICE_PROVIDER` are all `mock` and `SIMULATOR_ENABLED=true`:
a demo can never move real money, text a real phone or ring one. If one of them is
changed while running, every demo shortcut switches off and the `[settings]`
warning says why. Then:

- every page shows a green **Simulation** bar that cannot be closed;
- payments, texts and calls go out right after each change instead of at the next sweep
  (set `MOCK_PAYMENT_DELAY_MS=500` to make mock payments settle faster still);
- prices from deals, offers, asks and requests are stored as practice (`sim`) and never
  reach the price board or the price guide;
- `/demo/panel` opens for whoever has the presenter key, and the test clock
  (`/api/dev/sweep`) and claim decisions (`/api/dev/claims/:id/resolve`) need the key
  too (header `x-presenter-key`). Without a key they refuse everyone. The phone
  simulator's own routes stay open.

**Reset scene wipes this database's people.** On the hosted site it deletes every
farmer, buyer, driver, account, listing, order, payment, message, rating, inspector,
price reporter and their reports, verification, consent and deletion request, real or
made up (`apps/server/src/demo/reset.ts` lists every table). It keeps crops, regions,
units, grading rubrics, vehicle rates, published market prices, imported official
prices, forecasts and the switches. Supabase logins stay, without profiles: their owners
sign up again. It only works with `DEMO_MODE=true` and the key.

After the summit set `DEMO_MODE=false` (or remove it) and redeploy. Switching
`SIMULATOR_ENABLED` off as well closes `/api/dev` and `/api/demo` entirely.

## Several instances at once

Serverless means any two requests may run on different instances at the same
moment. What keeps that safe:

- **One sweep at a time.** The minute sweep and the 20-second fast lane share
  one lease, a row in `settings` taken in a single statement
  (`acquireLease`, `jobs/sweep.ts`). Without it both lanes sent the same SMS.
  A fast lane that finds a sweep going skips its turn (`"ran": false` in the
  answer); the minute sweep waits up to 20 s for the lease instead, because the
  two schedules share a beat and a minute sweep that skipped once would skip
  every time. Each SMS is also claimed (`sending`) before it is sent, and each
  step of the sweep runs even if an earlier one failed.
- **A state changes once.** An order or a transport job moves only from the
  state that was just checked; a payment settles only while still pending; a
  claim is answered only while still waiting. The second of two simultaneous
  attempts finds nothing to change and stops, so the ledger is posted once.
  A payment's own status is written in the same transaction as the ledger
  lines it causes (`paymentClaim`, `domain/payments.ts`): if that work fails
  the payment is still pending and the next poll tries again.
- **Lot history numbers** are handed out under a per-lot lock, so two events
  for one lot at the same moment each get their own.
- **The connection limit.** Each instance holds one database connection, and
  Supabase's session pooler allows as many clients as its pool size (15 on the
  smallest plan). More than that many busy instances at once and the extra
  ones wait, then fail. That is the first ceiling a busy pilot would meet;
  raise the pool size in Supabase's Database settings, or move to a larger
  compute, before it does.

## Limits to know

- Vercel's Hobby plan is for **personal, non-commercial** use: fine for the
  prototype and a pilot. Real trading needs Vercel Pro.
- Supabase Free: 500 MB database, 1 GB files, 5 GB transfer a month. A project
  with no database activity for 7 days pauses; the every-minute sweep keeps it active.
- Functions on Hobby run up to 300 s; nothing in F2M runs that long.
- Live updates arrive by polling (every 20–60 s) rather than instantly. An
  unchanged answer costs almost nothing to send: every `GET /api/*` reply
  carries an `ETag`, and the browser gets a bare `304` when it already has it.
- A voice clip not yet made is made in the background and kept for the next
  caller (`waitUntil`); the first caller to hear a new phrase in a language may
  get "one moment" or the carrier's English voice.
