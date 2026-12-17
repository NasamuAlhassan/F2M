# F2M audit brief

Written 2026-12-17 from the repository at commit `4897791` (branch `audit/2026-12-17`). Every statement below was read from the code or config named beside it unless it says "per the docs".

## What it is

F2M (Farm to Market) is a marketplace for farm produce in Ghana. Farmers list produce, buyers post requests, the system proposes matches, and an order then moves through payment, grading, transport, delivery and settlement. It is a prototype: per `docs/OVERVIEW.md` no real farmer, buyer or driver has used it and no real money has moved.

Users and how they reach it:

| Who | Channel | Identity |
| --- | --- | --- |
| Farmers | USSD menu, voice calls (IVR), SMS, web | Phone number |
| Buyers | Web | Supabase login (phone + password) |
| Drivers | Web, USSD | Supabase login; phone on USSD |
| Reviewers (F2M staff) | Web `/admin` | Supabase user id listed in `ADMIN_USER_IDS` |
| Inspectors, price reporters | Web | Supabase login appointed by a reviewer |
| Anyone | Public price pages, QR trace page `/t/:lotId` | None |

## Stack and versions (installed)

- Node 24.22.1, npm 12.2.1, TypeScript 7.0.2, ES modules, npm workspaces.
- **packages/core** (`@ftm/core`): domain logic, database schema, i18n catalogues, providers. drizzle-orm 0.45.2, postgres 3.4.9, @electric-sql/pglite 0.5.16, jose 6.2.17, zod 4.6.7, sharp 0.35.5, bcryptjs 3.0.3.
- **apps/server** (`@ftm/server`): Fastify 5.12.8 with @fastify/static 10.1.11, @fastify/multipart 10.1.1, @fastify/formbody 9.0.0, @vercel/functions 2.2.13. Bundled with esbuild 0.28.2.
- **apps/web** (`@ftm/web`): React 19.2.8, react-router-dom 7.18.7 (browser router only), @tanstack/react-query 5.102.2, @supabase/supabase-js 2.112.4, maplibre-gl 6.19.0, Vite 8.3.8, Tailwind 4.3.3.
- Tests: vitest 4.1.12, 99 test files. No linter and no CI configuration exist in the repository.
- Size: about 80,000 lines of TypeScript, 723 tracked files, 94 commits (first 2026-08-23).

## Architecture

```
Browser ── f2m-web (Vercel, static SPA) ── rewrites /api, /ussd, /voice, /photos, /tts, /recordings ──┐
Carrier (Africa's Talking, not live) ── POST /ussd, /voice/answer, /voice/events ─────────────────────┤
Supabase pg_cron ── POST /api/cron/sweep (Bearer CRON_SECRET) ─────────────────────────────────────────┤
                                                                                                       ▼
                                             f2m-server (Vercel function, Fastify, region dub1, 60 s limit)
                                                                │
                              Supabase Postgres (schema `f2m`, session pooler) + Supabase Storage (`media`)
```

- One Fastify app (`apps/server/src/buildServer.ts`) serves every channel. All business rules live in `packages/core/src/domain`, so web, USSD and voice share them.
- On Vercel the app is a single function (`apps/server/api/server.mjs`); migrations and seeding run in the build (`vercel-build` → `packages/core/src/db/run-setup.ts`). Locally `apps/server/src/index.ts` migrates, seeds, starts sweep timers and listens.
- Database access is through one `db` proxy (`packages/core/src/db/client.ts`) that routes queries onto the open transaction via AsyncLocalStorage. Production uses one Postgres connection per instance; local and tests use PGlite.
- Other deploy files exist for older setups (`Dockerfile`, `Dockerfile.server`, `fly.toml`, `render.yaml`). Their comments still describe SQLite.

### Main data flows

1. **Listing.** A farmer lists a lot by USSD (`apps/server/src/ussd`), by voice (`apps/server/src/ivr`) or on the web (`POST /api/farmer/lots`). All call `registerLot` (`domain/lots.ts`).
2. **Matching and offers.** A buyer posts a request (`POST /api/demands`) or bids on a lot. `runMatching` (`domain/matching.ts`) opens offer threads; the farmer must say yes (`domain/offers.ts`). A yes creates an order (contract).
3. **Money.** The buyer's payment is held (`domain/payments.ts`, `paymentFlow.ts`). Provider is `mock` (simulated) or `manual` (a reviewer records MoMo payments at `/api/admin/payments`). The ledger is double-entry in integer pesewas (`ledger_entries`).
4. **Grading.** Photo grading by a model or a mock, or an independent inspector (`domain/gradingFlow.ts`, `inspections.ts`). A grade pays the farmer a 30% advance; a farmer has `DISPUTE_WINDOW_MINUTES` (10) to dispute.
5. **Transport.** Jobs are dispatched to drivers (`domain/logistics.ts`); drivers accept, pick up, share location, arrive.
6. **Delivery and settlement.** The buyer confirms receipt or files a claim within `RECEIPT_WINDOW_HOURS` (24); silence confirms. `domain/settlement.ts` releases the farmer's balance and the driver's fee, or refunds.
7. **Prices.** Reporters submit market prices; MoFA and WFP files are fetched daily (`domain/priceFetch.ts`); a board, estimates, outlooks and alerts are computed (`priceBoard.ts`, `priceIntel.ts`, `outlook.ts`, `alerts.ts`).
8. **Background sweep.** `apps/server/src/jobs/sweep.ts` expires offers and listings, polls payments, sends SMS, places calls, auto-confirms receipts and refunds missed pickups. On Vercel it runs only when pg_cron calls `/api/cron/sweep`.

## Install, build, run, test

| Step | Command | Notes |
| --- | --- | --- |
| Install | `npm ci` | Node 24 (`.nvmrc`). |
| Type check | `npm run check` | `tsc --noEmit` for core, server, web. |
| Test | `npm test` (`vitest run`) | One worker; in-memory PGlite; every provider pinned to mock in `packages/core/src/testing/setup.ts`. On this Windows machine it must run from PowerShell, not Git Bash. |
| Web build | `npm run build -w @ftm/web` | Vite, output `apps/web/dist`. |
| Server bundle | `node apps/server/scripts/bundle.mjs` | esbuild, output `apps/server/dist/server.mjs`. |
| Run locally | `npm run dev` | Server on 3000 (PGlite under `data/`), web on 5173. Reads the root `.env`. |
| Practice server | `npm run sim` | Own PGlite database, made-up users; blanks `DATABASE_URL`. |
| Deploy build | `npm run vercel-build -w @ftm/server` | **Runs migrations against `DATABASE_URL`.** Not run in this audit. |

There is no lint script and no dependency on a linter.

## Entry points

- **HTTP API:** 185 routes registered in `buildServer.ts` from `apps/server/src/routes/**`. 27 have no route-level guard: public price, outlook, registry, i18n and trace reads; the webhooks below; and `/api/dev/*`.
- **Carrier webhooks:** `POST /ussd`, `POST /voice/answer`, `POST /voice/events`. The caller's phone number is taken from the request body. `carrierRequestAllowed` checks `?token=` against `CARRIER_WEBHOOK_TOKEN` only when the simulator is off.
- **Cron:** `POST /api/cron/sweep`, `GET /api/cron/diagnostics` (Bearer `CRON_SECRET`, constant-time compare; 404 when unset).
- **Partner feed:** `POST /api/feeds/prices` (Bearer `PRICE_INGEST_TOKEN`; 404 when unset).
- **Simulator surfaces** (only when `SIMULATOR_ENABLED=true`, which is the default): `/api/dev/*`, `/voice/upload-recording`, `/ussd-tester.html`, `/ivr-tester.html`, the web `/phone` page.
- **Jobs:** sweep timers locally; pg_cron on the hosted site (`supabase/migrations/0003_media_and_sweep.sql`).
- **CLIs** (`packages/core/package.json`, `apps/server/package.json`): `db:setup`, `db:reset`, `db:seed`, `db:inspect`, `doctor`, `prices:import*`, `prices:check`, `voice:*`, `i18n:*`, `ai:triage`, `demo`, `sim`.

## Data stores

- **Postgres**, schema `f2m`, 56 tables, 22 drizzle migrations (`packages/core/drizzle`). Supabase in production; PGlite locally and in tests.
- **Media:** photos, recordings and voice clips. Disk under `apps/server/storage` locally; in production the **public** Supabase Storage bucket `media`, written with the service-role key (`packages/core/src/storage/index.ts`).
- **Supabase Auth** holds logins (phone + password). F2M's `accounts` table links a Supabase user id to one farmer, buyer or driver.
- **Browser:** the Supabase session in `localStorage`; an offline outbox (`apps/web/src/lib/outbox.ts`).

## Trust boundaries

- **Who a web user is:** the Supabase access token, verified against the project's JWKS with issuer and audience checks (`packages/core/src/auth/tokens.ts`). The phone comes from the token's `phone` claim. Role and record ownership come from `accounts`.
- **Who a phone user is:** the number in the webhook body. Nothing proves it except the carrier token, and that is not checked while the simulator is on.
- **Sign-up is open and phone numbers are unverified** (`supabase/README.md`, D-062): the first login to claim a number is linked to whatever F2M record holds it. This is a recorded owner decision.
- **Reviewers:** Supabase user ids in `ADMIN_USER_IDS`. Inspectors and reporters are appointed rows.
- **Secrets** (environment only; local files `.env` and `.env.vercel-server` are git-ignored): `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `CARRIER_WEBHOOK_TOKEN`, `AT_API_KEY`, `HF_TOKEN`, `LLM_API_KEY`, `GRADING_API_KEY`, `PRICE_FEED_TOKEN`, `PRICE_INGEST_TOKEN`. The browser bundle gets only `VITE_*` values.
- **Outside input:** JSON and form bodies (zod schemas per route), multipart photo uploads (15 MB, 5 files; decoded by sharp), USSD text, DTMF digits, speech recordings, downloaded price files, model output from LLM and speech services.

## External services

| Service | Used for | Where |
| --- | --- | --- |
| Supabase Auth, Postgres, Storage, pg_cron, Vault | Logins, database, media, scheduler | `auth/tokens.ts`, `db/client.ts`, `storage/index.ts`, `supabase/migrations` |
| Vercel | Hosting web and server | `apps/*/vercel.json` |
| Africa's Talking (not live) | SMS, USSD, voice | `providers/`, `routes/ussd.ts`, `routes/voice.ts` |
| Hugging Face Space (owner's) | Speech-to-text, translation, text-to-speech | `providers/asr`, `mt`, `tts` |
| Hugging Face router or Groq (OpenAI-compatible) | Photo grading, text assist | `providers/grading`, `providers/llm` |
| MoFA SRID site, HDX (WFP) | Published price files | `domain/priceFetch.ts` |
| OpenFreeMap tiles | Driver map | `apps/web/src/components/DriverMap.tsx` |

## Where a defect would do the most damage

These decide where the audit goes deep.

1. **Money movement.** Holds, the 30% advance, settlement, refunds, claims, driver fees and the ledger. A defect here pays twice, pays the wrong party, or strands money. Concurrency and repeated requests matter most.
2. **Identity and access.** Phone-number identity shared by USSD, voice and web; open sign-up; the simulator surfaces; role guards and per-record ownership across 185 routes; the reviewer gate. A defect lets one person act as, or read the records of, another.
3. **Carrier webhooks and the phone state machines.** `/ussd` and `/voice` accept a claimed phone number and drive listings, offers and consent. A parsing or session defect commits a farmer to something she did not agree to.
4. **Personal data exposure.** Phone numbers, names, GPS positions, voice recordings and photos, through list endpoints, the public trace page, the public media bucket and logs.
5. **Secrets, configuration and deploy.** The database URL and service-role key bypass every application check. Defaults that fail open (the simulator is on unless switched off) and stale deploy files are part of this.
6. **The background sweep.** Nothing is paid, texted, expired or refunded unless the sweep runs and finishes inside the host's 60-second limit, exactly once.
