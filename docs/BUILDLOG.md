# Build log

Chronological record of what was built, changed, or edited, and why. One section per milestone; significant mid-milestone changes get their own dated entries. Newest at the bottom.

---

## 2026-08-23 · M0 started — scaffold

- `git init`, monorepo directory tree, root `package.json` (npm workspaces: `packages/core`, `apps/server`, `apps/web`), strict `tsconfig.base.json`, `.gitattributes` (LF everywhere — Windows dev, avoids CRLF churn), `.nvmrc` pinning Node 24 (prebuilds cover better-sqlite3 and sharp, so no native build toolchain needed).
- `.env.example` documenting every key; mock mode deliberately needs zero keys (see D-013).
- `docs/` created: PROJECT.md (vision + MVP definition), DECISIONS.md (seeded D-001…D-015 with everything settled during planning), this file.

## 2026-08-23 · M0 complete — schema, migrations, seed, smoke tests

- `@ftm/core` package: Zod-validated env loader (`config.ts` — boot fails listing exactly the keys missing for the providers selected; mock mode needs none), full Drizzle SQLite schema (16 tables: farmers, buyers, commodities, units, rubrics, lots, demands, matches, contracts, gradings, photos, payments, ledger_entries, lot_events, ussd_sessions, regions), generated SQL migration checked in (`drizzle/0000_*.sql`).
- Domain JSON types behind Zod (`domain/types.ts`): ClockConfig, RubricDoc, PriceTerms (integer pesewas — D-011), score breakdown, grading reasons, `expandPriceTerms` band multipliers.
- i18n layer (`i18n/`): flat `en.json` catalog + `t(locale, key, params)` with English → key fallback; all seed data references `name_key`s, no display strings in the DB (D-012).
- Seed: 16 Ghana regions with centroids (distance fallback for GPS-less farmers), MAIZE/TOMATO/YAM with clock configs (24h/2h/12h offer TTLs), commodity-scoped units incl. informal olonka + basket, full v1 grading rubrics (4–5 criteria each with visual cues + band descriptors), demo buyer.
- Vitest wired at the root (single worker — DB-backed suites serialize); 4 schema/seed smoke tests green.
- **Deviations from plan:** npm resolved newer majors than planned — TypeScript 7, Zod 4, Vitest 4, better-sqlite3 13 — all kept (better-sqlite3 13 ships Windows prebuilds in the tarball; the node-gyp warning during install is a harmless fallback attempt). Zod 4 API used (`code: 'custom'`, exhaustive enum-key records).

## 2026-08-23 · M1 complete — core domain services + REST API

- Domain services in `@ftm/core/domain` (the single implementation both USSD and web adapt over — the feature-parity rule): `farmers.ts` (Ghanaian phone normalization to E.164, registration), `lots.ts` (unit→kg conversion at intake, clock-enforced ready dates — perishables can't forward-list beyond tomorrow, lot codes from an unambiguous alphabet, LOT_REGISTERED trace event in the same transaction), `demands.ts` (window validated against the commodity clock's maxWindowDays, base price expanded to a per-band schedule or explicit priceTerms accepted), `registries.ts`, `buyers.ts`, `trace.ts` (append-only, per-lot monotonic seq, transaction-scoped).
- `DomainError` with stable codes: surfaces map them (REST → HTTP status now; USSD → error line in M2).
- Fastify server (`apps/server`): JWT buyer auth, error handler mapping DomainError/ZodError, routes for auth, registries, farmers, lots (+trace), demands. `runMigrations()` on boot so a fresh checkout needs no manual db step.
- Verified: 17 vitest tests green (unit conversions incl. olonka→kg, phone normalization, price expansion, full API flow: login → farmer → olonka lot → trace shows LOT_REGISTERED → authed demand; clock rejections for perishable forward listing and over-long tomato windows). Live server smoke-tested with Invoke-RestMethod.

## 2026-08-23 · M2 complete — USSD machine, screens, local tester

- `apps/server/src/ussd/machine.ts`: generic screen machine — screens return `{key, params}` i18n texts, the serializer is the only place `t()` runs (D-012 enforced structurally); server-side sessions keyed by the gateway sessionId, last-`*`-segment input parsing (D-008), 5-minute session TTL with restart-at-home, domain errors become terse error lines instead of dead sessions.
- Screens: welcome/register (name → paged region list → district → confirm), home menu with live offer-count badge, sell flow (commodity → commodity-scoped units incl. olonka → quantity → quality band → ready date **gated by the commodity clock**: tomato gets Today/Tomorrow, maize gets Now…1 month → confirm → lot code), my lots (+detail), offers list (empty until M3 matching), payments (empty until M4). All USSD strings added to `en.json` (~60 keys).
- `POST /ussd` route speaking the Africa's Talking wire format exactly (form-encoded in, `CON`/`END` text/plain out) + `public/ussd-tester.html`, a phone-styled page that speaks the same format against the real route — dev needs no tunnel.
- Verified: 23 tests green, including scripted keypress walks (registration with region paging, olonka lot listing checked in the DB at 500kg canonical, perishable ready-choice gating, invalid-input re-render). Live `POST /ussd` + tester page smoke-tested.
- **Deferred to account setup:** one Africa's Talking sandbox simulator session over ngrok (needs the user's AT account; the wire format is already exercised by the tester and tests).
- Fixed while testing: SQLite ASC text sort puts `NORTHERN` before `NORTH_EAST` (underscore > letters) — harmless for users, mattered to the test's keypress script.

## 2026-08-23 · M3 complete — matching engine, offers, contract state machine, sweep

- `state/contractMachine.ts`: the full guarded transition table (OFFERED→…→SETTLED with decline/expiry/funding-failure/dispute/refund paths). Every transition is atomic with its trace event and its lot/demand side effects (reservation release, status moves) in one SQLite transaction. Actor guards: farmers/buyers can only act on their own contracts.
- `domain/matching.ts`: pure scorer (unit-testable) + orchestrator. Weighted score per clock type — perishables weigh distance 0.35 vs storables 0.15; distance via haversine with region-centroid fallback; farmer history Laplace-smoothed from settled vs refunded contracts. Hard filters: commodity, remaining kg, clock compatibility (storables accept pre-harvest forwards, perishables only ±1 day around the window). Greedy allocation with partial lots; quantities reserved at offer time on both sides.
- Matching runs at all three trigger points: demand creation, lot registration, and the 60s sweep (offer expiry per commodity TTL + rematch). `POST /api/dev/sweep {now}` gives tests a deterministic clock.
- Offers ARE contracts in state OFFERED, with the demand's price schedule frozen on (D-015) and hold sized at best band.
- USSD `offer_detail`: buyer, quantity, **price-per-grade table**, pickup window, expiry countdown, accept/decline — accept and decline call the same domain functions any surface would.
- API: demand detail now returns ranked matches with score breakdowns and contract states; `GET /api/contracts/:id` (buyer-guarded) returns contract + lot + farmer + payments + full trace.
- **Design decision while building (extends D-*)**: one shot per (lot, demand) — a declined or expired offer never re-offers the same lot to the same demand; freed quantity flows to other lots. Prevents an offer→expire→identical-offer loop.
- Verified: 31 tests green — scorer fixtures (perishable decay, band scoring, Laplace history, clock hard filter incl. pre-harvest forward), offer lifecycle (reserve→accept / decline-restores / expiry-restores-without-relooping), wrong-farmer guard, USSD end-to-end offer accept with the price table rendered on-screen and the hold amount checked in the DB.

## 2026-08-23 · M4 complete — payments, double-entry ledger, MoMo provider

- `providers/payment/`: `PaymentProvider` interface (hold/status/disburse/status, keyed by our UUID reference); **mock provider** (dev default, configurable settle delay, magic MSISDNs `…0000` fails / `…0001` sticks pending, mirroring MoMo sandbox test numbers); **MoMo sandbox provider** (per-product token caching ~55min, pesewas→decimal-string wire amounts, EUR settlement currency recorded on the contract, 409-duplicate treated as pending for idempotency).
- `domain/ledger.ts`: balanced-journal postings (`postJournal` refuses unbalanced input), account helpers (`external:momo`, `escrow:contract:{id}`, `farmer:{id}:payable`, `buyer:{id}:refunds`), invariant helpers under test: every journal sums to zero, every terminal contract's escrow zeroes.
- `domain/paymentFlow.ts`: hold at acceptance (`acceptOfferAndHold` — the USSD accept now transitions AND initiates the Collections hold); **poll-first** status resolution (`pollPaymentsOnce` is the only place payment status moves contract state — MoMo callbacks just trigger an immediate poll of one reference); failure handling with one fresh-UUID retry then CANCELLED; hold timeout (`PAYMENT_TIMEOUT_MS`); `releaseDuePayments` (dispute window from config) + idempotent `initiateRelease`; `refundHold` posting the full-refund journal atomically with CANCELLED_REFUNDED.
- Ledger postings ride INSIDE the state transition transaction via a new `also(tx)` hook on `transitionContract` — no crash window between state and money.
- USSD machine converted to async `handleInput` (payment initiation needs it; grading will too).
- Server: two sweep lanes (60s expiry/rematch/releases, 5s payment poll), MoMo callback routes (PUT+POST, payload never trusted), `momo-provision.ts` script for the sandbox API-user dance.
- Verified: 35 tests green — hold journal balanced at FUNDS_HELD; magic-MSISDN decline → FUNDING_FAILED → auto-retry → CANCELLED with reservations released and zero escrow; settle path releases graded amount to farmer + refunds the remainder to buyer with escrow zeroing; full-refund path after funding. Test isolation note: fixtures cancel stray open yam demands + withdraw leftover yam lots — cancelled contracts revive their demand and release their lot by design, which is correct in production and noisy in tests.

## 2026-08-23 · M5 complete — photos + AI grading + disputes

- `providers/grading/`: `GradingProvider` interface with a Zod output schema **bound to the rubric** (band must be one of the rubric's bands, criteria must be rubric keys); `extractJson` (fence-stripping, balanced-brace scan, string-aware); **HF provider** via the OpenAI-compatible router — system prompt embeds the rubric verbatim (visual cues + band descriptors) with a literal example JSON, one repair round-trip on invalid output, exponential backoff on 429/503/500; **mock provider** deterministic from image-bytes hash with reasons quoting the real rubric; `gradeWithFallback` drops to mock with confidence capped at 0.4 and the failure recorded — a cold free model can never kill a demo (D-006).
- `domain/photos.ts`: sharp resize ≤1024px JPEG (storage hygiene + HF payload slimming), EXIF rotation respected, posix paths (they become URLs), PHOTO_ADDED trace in-transaction. `domain/gradingFlow.ts`: pickup confirmation, grading gated on ≥1 photo, **rubric version pinned across dispute re-grades**, grade → frozen-price-schedule → final amount, REJECT → immediate full refund, dispute window enforcement, one final re-grade, farmer "agree" for instant release.
- Server: multipart photo upload + `/photos/` static serving, buyer routes for confirm-pickup and run-grading, contract detail now carries photos + gradings with parsed reasons.
- USSD lot detail became the farmer's action center: FUNDS_HELD → "Confirm pickup done"; GRADED → grade + payout + **the model's reason on screen** + Agree (instant payout) / Dispute (final re-grade). The grade is a number she can argue with, on a Nokia.
- Verified: 46 tests green — JSON extraction edge cases; HF repair round-trip + backoff + rubric-bound schema rejection (stubbed fetch); full flow photo→grade→agree→SETTLED with balanced ledger; dispute→re-grade-final with pinned rubric; REJECT→refund with lot back on the market; and the complete USSD parity walk (pickup confirm, grade + reason on screen, agree, payment visible in Payments menu).
- **Deviation:** no `demo-assets/*.jpg` fixture files — tests and the demo generate JPEG buffers with sharp instead; real produce photos are only needed when `GRADING_PROVIDER=hf` is exercised live.
- Gotcha fixed: a test farmer's phone ended `0001` — the mock provider's own "stuck pending" magic MSISDN. Use deliberately, avoid accidentally, exactly as D-009 warned.

## 2026-08-23 · M6 complete — buyer web portal, verified live in a browser

- `apps/web`: Vite + React 19 + React Router + TanStack Query + Tailwind v4 SPA behind a dev proxy (D-005). Pages: login; demands list + **New Demand form** (commodity with clock hint, unit-quantity with live kg conversion, min band, base price expanding into an editable per-band schedule labeled "this full schedule is what the farmer accepts"); demand detail with **explainable ranked matches** (score + distance/quantity/history bars + km); contract detail (state banner, frozen price-per-grade table with final-band highlight, photo upload → confirm pickup → run grading actions, grading card with confidence bar + per-criterion reasons, payments + full ledger lines); lot trace timeline rendered straight from `lot_events`. Contract page polls every 4s so payments/grading move live during a demo.
- Server: contract detail now includes ledger lines; `make-demo-assets.ts` generates placeholder produce JPEGs.
- **Verified by driving the real thing in Chrome** (buyer in the browser, farmer via the USSD webhook): login → posted a 500kg maize demand → instant match (score 0.74, explainable) → farmer accepted on USSD with the full price table on screen → FUNDS_HELD with balanced hold journal visible → photo upload + pickup confirm + grading. The mock grader's hash rolled **REJECT** on the first photo — the system did exactly the right thing live: CANCELLED_REFUNDED, refund journal on screen, lot back on the market. Round two: new demand → accept → hold → grade **B** → farmer saw "Graded Grade B. Pays GHS 2000.00. Reason: slight dullness…" on USSD and pressed Agree → payout settled → contract SETTLED with the six-line ledger (hold 2,275 / payout 2,000 / remainder 275 refunded, escrow zero) → 17-event trace timeline showing the whole story including the REJECT chapter.

## 2026-08-23 · M7 complete — scripted demo, DEMO.md, README. MVP offline-complete.

- `scripts/demo.ts` (`npm run demo`): builds the Fastify app in-process and drives the whole spine through the REAL wire surfaces via `app.inject()` (D-017) — USSD register with region paging, lot listing in 50kg bags, demand via authed API, USSD accept with the price schedule printed, hold to escrow, photo + pickup + grading, USSD agree, settlement — then prints the 9-event trace and the six-line ledger and exits 0 only if SETTLED with zero escrow and balanced journals. REJECT verdicts retry with a fresh lot (max 3), honestly reported. A janitor cancels lingering open maize demands per attempt (refunded contracts revive their demand by design).
- `DEMO.md`: the scripted demo, the two-tab manual walkthrough, real-provider switches, and the AT-sandbox-over-ngrok procedure. `README.md`: quickstart, layout, provider table, pointers into `docs/`.
- Fixed while building: `listUnits` had no ORDER BY — SQLite's index scan returned units alphabetically by code, so USSD menu numbering depended on query-plan luck. Now explicitly ordered (deterministic menus; maize lists BAG_100KG, BAG_50KG, OLONKA).
- Suite: 46 tests green + demo green after the change.
- **MVP status:** criteria 1 (offline demo to SETTLED) and 3 (two-tab manual demo) are met. Criterion 2 (same demo on real HF + MoMo sandbox) is code-complete but needs the user's accounts: HF token, MoMo sandbox subscriptions + `npm run momo:provision`, AT sandbox + ngrok for the USSD leg.

## 2026-08-23 · M8 complete — lifecycle sweeps finished, trace polish

- Two real gaps in the clock story closed: `expireDemands` (delivery window closed → status expired; the state-machine side effects were already guarded against resurrecting expired demands) and `refundMissedPickups` (FUNDS_HELD with no pickup confirmation by window end + 24h grace → full refund via the existing CANCELLED_REFUNDED path, produce back on the market, and it counts against the farmer's matching history — the same Laplace stats the scorer already reads).
- Both wired into the 60s sweep; `POST /api/dev/sweep {now}` reports the new counts for deterministic tests.
- Trace polish: `PAYMENT_RELEASED` now fires when a payout is initiated (distinct from SETTLED — "your money is on the way" vs "done"), and `DISPUTE_RESOLVED` fires when a re-grade closes a dispute. Both event types existed in the enum and the web timeline's styling since M0/M6; they just never fired.
- Verified: 49 tests green — demand expiry, missed-pickup refund honoring the grace period with balanced books, and a full dispute→re-grade→settle run asserting the complete event sequence ends DISPUTE_OPENED → DISPUTE_RESOLVED → PAYMENT_RELEASED → SETTLED.

## 2026-08-23 · M9 complete — commodity expansion: rice, groundnut, pepper, onion, plantain

- Five new commodities seeded — each is exactly what the architecture promised: a clock, a unit list, a rubric. No platform code changed to add them. Highlights: groundnut's mould criterion instructs the grader to reject strictly on visible mould (aflatoxin risk); onion gets an intermediate perishable clock (12h offers, 7-day windows — it stores, but not like maize); rice quotes in 25kg/50kg bags and a lighter 2.2kg olonka; plantain moves in 12kg bunches on a 4h offer clock.
- New `commodities.sort_order` column (migration 0001) — USSD menus and portal dropdowns list most-traded first (maize, tomato, yam, then wave 2) instead of alphabetically, which keeps existing menu keypresses stable and matches how a farmer expects the list to read. Seed upserts sort order on existing DBs.
- **Bug found and fixed:** `npm run db:seed` had been a silent no-op since M0 — `seed.ts` only exports the function; running the file directly executed nothing. New `run-seed.ts` runner applies pending migrations then seeds idempotently. (`db:reset` was never affected — it always called `seed()` properly, which is why every earlier milestone still seeded correctly.)
- New registry-coherence suite: for EVERY commodity — catalog name resolves, ≥1 unit each with catalog label and positive kg, active rubric parses with a label and full band descriptors per criterion, clock consistent with category (perishables never forward, grains always storable). This is the test that keeps "adding cashew or shea means writing a rubric" honest.
- Verified: 82 tests green.

## 2026-08-23 · M10 complete — market price information

- The vision's honest near-term offer instead of unbuildable forecasting: published reference prices per commodity per market, so a farmer knows what her onions fetch in Techiman or Agbogbloshie before she agrees to a number at her gate.
- `market_prices` table (migration 0002): latest-only per (commodity, market) with an upsert entry point (`upsertMarketPrice`) that a real price feed can call later; seeded with reference prices for all 8 commodities across Techiman, Agbogbloshie, Kumasi Central, and Tamale Aboabo (clearly placeholder values, timestamped).
- **USSD: prices are open to everyone — no registration gate on information.** The unregistered welcome screen now offers "2. Market prices" directly; registered farmers get "5. Market prices" on home (Help moved to 6). Commodity list → per-market price list.
- Portal: public `GET /api/market-prices` + a Market prices page (commodity × market grid) linked in the nav — the same numbers the farmer sees.
- Verified: 85 tests green (unregistered USSD browse asserting actual GHS figures, home-menu path, API shape) + live USSD walk on the dev server.

## 2026-08-23 · M11 complete — SMS notification outbox

- "We will text you" has been in the USSD copy since M2 — now it's true. `notifications` outbox (migration 0003): message text resolved into the farmer's locale at queue time (what was promised is what's archived — D-019), delivered by the sweep's fast lane through a `NotifyProvider` — mock offline, **Africa's Talking SMS implemented** and selected by `NOTIFY_PROVIDER=at` when the key lands. Failures recorded per row.
- Hooks at the four moments that matter, plus the honest one: offer made (with kg, commodity, best price, and the shortcode to dial), funds secured (amount + pickup window), graded (band, payout, **the model's reason**, dial-in hint), paid, and rejected (reason + "your lot is listed again").
- The USSD tester page grew an **SMS inbox panel** (via `GET /api/dev/sms`) — the offline two-tab demo now shows the farmer's texts arriving in real time next to the phone.
- `npm run demo` gained an SMS step printing every message that reached the farmer's phone, all `[sent]`.
- **Demo-script bug found by the REJECT retry path:** after a refund restored the first lot, the identical replacement lot tied in scoring and the new offer could land on the OLD lot — while the script blindly pressed "1" for the newest on the USSD list. Fixed twice over: the janitor now parks leftover registered maize lots per attempt, and the keypresses are derived from the contract's actual lot position on the list.
- Verified: 88 tests green + full typecheck + demo run green with a REJECT-free grade-A settle showing the four-line ledger (no refund remainder — the exact-payout case).

## 2026-08-23 · M12 complete — brutalist "paper terminal" redesign (expansion W2)

- Dropped the glossy card aesthetic across the buyer portal and the USSD tester for the flat, high-contrast system in D-020: Tailwind v4 `@theme` tokens (paper/ink/ink-soft/accent + sunlight-safe semantic colors), `ui.tsx` restyled with **frozen APIs** (Card → bordered section with uppercase header strip; StateBadge → flat square chips in five variants incl. the future logistics states; Bar → blocky bordered meter) plus new dense-table exports (`tableCls/thCls/tdCls/numCls` — inverse-ink header rows, zebra `paper-dim`, mono numerals).
- Page sweep left zero `rounded|shadow|bg-stone|bg-amber|…` classes (grep-verified). Trace timeline keeps its structure with square markers on a hard 2px spine; ledger and prices render as proper bordered ledgers.
- `ussd-tester.html` restyled to match (inline CSS only, wire logic untouched); SMS panel became a bordered OUTBOX list.
- Verified: 88 tests green (zero behavior change), web production build clean, visual pass in Chrome of demands table, prices grid, and the tester.

## 2026-08-23 · M13 complete — logistics core (expansion W1 backend)

- Migration 0004: `vehicle_classes` (seeded rate card — tricycle 400kg/GHS20+2.50/km, van 1500kg/GHS40+4/km, light truck 5000kg/GHS80+6/km), `drivers` (phone identity + PIN hash, D-021), `delivery_jobs` (frozen quote/distance/points, `DLV-XXXX` codes), `delivery_job_offers` (one shot per job+driver), nullable `jobId` on payments and ledger entries (D-022), 8 new lot-event types.
- `state/deliveryJobMachine.ts`: guarded job transitions (REQUESTED→ASSIGNED→FUNDS_HELD→PICKED_UP→DELIVERED→PAID with NO_DRIVER/FUNDING_FAILED/CANCELLED/CANCELLED_REFUNDED paths), atomic with lot-trace events and `also(tx)` ledger hooks — a structural clone of the contract machine.
- `domain/logistics.ts`: rate-card quoting (cheapest class that carries the load), sequential nearest-first dispatch with TTL (D-023), fee collection at driver accept (D-024) riding the existing payment poll via the `jobId` branch, pickup auto-confirming the produce contract (D-025), buyer-verified delivery releasing the fee to the driver's MoMo, stale-job cancellation with refunds when the produce contract dies. SMS at the four driver moments (job offer, assigned-to-farmer, paid, cancelled).
- `domain/drivers.ts`: registration (role-collision guard against farmer phones), PIN verify for web login. Sweep gains `expireJobOffers` + `cancelStaleJobs`; `refundMissedPickups` now skips goods-on-a-truck contracts.
- Verified: 96 tests green — rate-card math, nearest-first ladder (decline → next, expire → NO_DRIVER, retry with fresh driver), full job lifecycle with balanced books (escrow zero, driver payable = quote), actor guards, contract-death refunds, in-transit protection, PIN auth + role collision. Full typecheck clean.

## 2026-08-23 · M14 complete — driver surfaces at feature parity

- **USSD**: the machine now resolves the phone's role (farmer → home, driver → driver home, neither → welcome, which gained "2. Register as a driver"; prices moved to 3). New driver screens: registration (name → region → vehicle class → **4-digit PIN** → confirm), driver home with live offer badge, job offers list → detail (kg, commodity, km, **fee on delivery**) → accept/decline, active job (confirm-goods-loaded at FUNDS_HELD, awaiting-buyer status after), payments. ~30 new `ussd.driver.*`/`ussd.jobstatus.*` catalog keys.
- **Web**: driver login (phone + PIN → `kind:'driver'` JWT), Driver Jobs page (offers table with accept/decline, active-job strip with confirm-pickup, history) — born in the paper-terminal system; Layout is role-aware. Buyer's ContractDetail gained the **Transport section**: live rate-card quote with the fee formula spelled out, Request transport, job status strip with driver name/phone, Retry dispatch on NO_DRIVER, and **Confirm delivery received** (the release trigger) at PICKED_UP.
- **Server**: `authBuyer` now rejects non-buyer JWTs (the latent bug from D-021's warning — a driver token previously passed), new `authDriver`, `/auth/driver-login`, and `routes/api/logistics.ts` (buyer: quote/request/status/retry/deliver; driver: jobs/accept/decline/pickup — the same domain calls the USSD screens make).
- Verified: 99 tests green incl. the full driver day over the USSD wire (register → offer badge → accept → fee secured → confirm goods loaded → contract auto-PICKUP_CONFIRMED) and over the web API (role-crossed JWTs 401 both ways; buyer delivery confirmation → PAID). Full typecheck clean.

## 2026-08-23 · M15 complete — buyer notification center (expansion W3a)

- Migration 0005: `buyer_notifications` (D-026 — read/unread semantics, entity refs, message resolved at queue time). Domain: queue/list/unreadCount/markRead, with mark-read scoped to the owning buyer.
- Fan-out hooks in core beside the existing SMS hooks — the buyer now sees the autonomous engine working: offer accepted/declined/expired, escrow secured, graded (with the model's reason) / rejected-refunded, driver assigned, goods in transit, no-driver-available, contract settled with the refund split, driver paid.
- Portal: ALERTS bell in the header (unread count chip, 6s poll), bordered dropdown with latest 15 + MARK ALL READ + contract links — paper-terminal styled.
- **Bug found by the fan-out test:** job payouts share `contractId` on the payments table, so `initiateRelease`'s idempotency check mistook the driver's pending disbursement for the farmer's and silently skipped the farmer's payout; the farmer's USSD payments list had the mirror-image bug (showing driver payouts). Both fixed by excluding `jobId` payments — exactly the class of cross-cutting regression D-022's shared-book design needed a test to catch.
- Verified: 101 tests green (whole-journey fan-out asserting all seven notification kinds + message content; cross-buyer read scoping), full typecheck, web build.

## 2026-08-23 · M16 complete — voice/IVR layer (expansion W4 + W3b)

- Migration 0006: `voice_calls` (flow offer/grade/bridge, per-call node cursor, attempts, provider/session refs, outcome JSON). `VoiceProvider` (mock + **Africa's Talking Voice implemented** — `VOICE_PROVIDER=at` + `AT_VOICE_NUMBER` when keys land); `domain/voiceCalls.ts` queues (deduped per phone+flow+contract), the sweep places pending calls and expires stale ones (one retry → no_answer), outcomes append `VOICE_CALL` trace events. **SMS stays the unconditional fallback.**
- IVR engine per D-027 (`ivr/machine.ts` + flows): the farmer **hears** "500 kilos of your Yam for Accra Fresh Markets, paying up to…, press 1 to accept, press 2 to decline" and the keypress runs the same `acceptOfferAndHold`/`declineOffer` the USSD and web surfaces use; the grade flow reads the band, amount, and the model's reason with agree/dispute. A `guard` hook says-and-hangs-up when the contract already moved on (found by test — the machine originally gathered digits into a dead flow). Bridge flow is an honest stub behind the same queue.
- Wire: `POST /voice/answer` (AT Voice format in, XML out) + `/voice/events`; hooks queue calls beside `sms.newOffer` and `sms.graded`; `POST /api/contracts/:id/call-farmer` + REQUEST CALL button on the contract page; `GET /api/dev/voice-calls` powers **`public/ivr-tester.html`** — a paper-terminal handset that rings, answers with the exact AT callback payloads, renders the `<Say>` text, and offers a keypad.
- Verified: 106 tests green — call queued beside SMS and placed by the sweep; hear-terms → invalid-digit repeats → press-1 accept (contract ACCEPTED, call completed, VOICE_CALL in trace); press-2 decline; already-gone graceful goodbye; unanswered → one retry → no_answer with the SMS already out. Full typecheck + web build.

## 2026-08-23 · M17 complete — the expanded demo. Expansion (M12–M17) done.

- `npm run demo` now tells the whole expanded story through the real wires, offline: farmer AND driver register by USSD → demand → **the farmer's phone rings and she presses 1** (IVR wire) → produce escrow → buyer requests transport (rate-card quote frozen) → driver accepts by USSD → fee escrow → **driver's "goods loaded" auto-confirms the contract pickup** → grade → farmer agrees by USSD, buyer confirms delivery → contract SETTLED **and** job PAID. Exit 0 gated on: journals balanced, contract escrow zero, job escrow zero, driver payable = quote. Output shows the 17-event trace (incl. VOICE_CALL and the six TRANSPORT_* events), both actors' SMS, and the ten-line dual-escrow ledger.
- Demo janitor extended for retry hygiene (parks drivers, cancels orphaned jobs on the rare REJECT retry — dev DB only, noted in code). DEMO.md rewritten as the **three-tab** walkthrough (USSD tester + ringing IVR tester + portal); README updated (surfaces, providers table incl. AT Voice, 106 tests).
- First full run: green on attempt 1 — graded B, farmer GHS 2,000.00, driver GHS 804.80 over 191.2km, buyer refunded GHS 275.00.
- **Expansion status:** all four addendum workstreams are live offline. Waiting only on user accounts: HF token (grading), MoMo sandbox (payments), AT key + shortcode + voice number (USSD/SMS/IVR) — each a documented env-var flip.

## 2026-08-23 · Design reverted to the original soft system (D-028, supersedes D-020)

- User request: undo the paper-terminal look, restore the first design. Done as a skin swap, zero behavior change: pre-redesign files restored verbatim from git where nothing had changed since (index.css, Login, Demands, DemandDetail, Prices, ussd-tester.html — the dark handset with the SMS inbox); hand-merged where features arrived after the redesign (ui.tsx with the pill map extended for job/payment states + soft table exports, Layout with the role-aware nav and a soft Alerts bell, ContractDetail with the transport panel and Request-call button, Trace with the transport/voice event styles); restyled where pages were born after it (DriverLogin, DriverJobs, ivr-tester.html now matching the USSD tester's aesthetic).
- Also fixed en route: the user's `npm run dev` was blocked by Windows' default Restricted execution policy — set CurrentUser to RemoteSigned (registry-verified in a clean shell).
- Verified: zero paper-token classes remain (grep), web typecheck + production build clean, 106 tests green, visual pass in Chrome (demands table and settled contract page back in rounded-card style with the bell, call button, and grade highlight intact).

## 2026-08-23 · M18 complete — driver dashboard, dispatch board, Request Driver quotes

- **Driver dashboard** (web, `/driver/jobs`): vehicle-type selector (display names now "Motor Tricycle / 1.5T Truck / 5T Truck" — codes unchanged), a one-tap **ONLINE/OFFLINE availability toggle** (repurposes `drivers.active`; login no longer requires being online — an offline driver signs in to flip back on), and **regional routes** as region chips (migration 0007: `drivers.route_regions` JSON; empty = serve anywhere). `GET/PUT /api/driver/profile`.
- **Dispatch respects routes**: candidates must be online, right class, and have the pickup's region on their route (or no routes set). The **Logistics Dispatch Board** shows actionable offers (cargo kg, distance km, escrow payout GHS) plus a read-only **dispatch queue** of open requests matching the driver's vehicle+routes — sequential nearest-first dispatch (D-023) unchanged; the board just makes the queue visible.
- **Request Driver** (buyer contract page): the transport section now shows **instant quotes for every vehicle class that fits the load** (cheapest tagged) with a per-class Request Driver button; `requestTransport` accepts an explicit class (capacity-guarded), quote still frozen at request.
- Verified: 108 tests green — multi-class quotes + capacity guard + explicit-class request; route-filtered dispatch (off-route and offline drivers skipped, on-route wins), offline login allowed, dispatch-queue visibility rules, invalid region rejected. Typecheck + web build clean.

## 2026-08-23 · M19 complete — AI Intent & Auto-Matching Engine section

- **Engine page** (`/engine`, buyer nav): the "🤖 AI MATCH FOUND" banner card for the newest open match — match score %, commodity/kg/farmer/lot, route distance from the stored score breakdown, **auto-calculated logistics cost** (cheapest fitting vehicle quote), and actions; below it the **Active Intent Feed** (open buy orders and produce listings side by side, live 5s poll, own demands tagged) and the recent engine matches with the same cards.
- **"Accept Contract" demo action**: `/api/engine/simulate-accept` plays the farmer's "press 1" from the portal — **hard-gated to mock payment mode** (D-029) so the consent model survives any real deployment; button labeled honestly ("demo: farmer presses 1").
- **Voice & SMS Simulation Drawer**: slide-over showing exactly what the matched farmer's basic phone receives — the SMS bubble and the two-line IVR script — with **English/Twi/Ewe/Dagbani tabs** rendered from new machine-drafted catalog subsets (`tw.json`, `ee.json`, `dag.json`, review-flagged in-file and in-UI, English fallback for uncovered keys), plus the REAL delivery statuses pulled from the SMS outbox and voice-call records. `/api/engine/alert-preview` does the rendering server-side through the same `t()` pipeline.
- Verified: 112 tests green — feed shape with score %, distance, and logistics estimate; previews in all four locales with no unfilled `{placeholders}` and the review flag on non-English; simulate-accept transitions the contract in mock mode; English fallback for uncovered keys. Live browser pass: banner card (64% match, 288km route, GHS 1,192.40 logistics est.), Twi drawer showing "Adetɔ foforɔ - wo Bayerɛ kilo 500…" with real SENT/PLACING statuses, and the driver dashboard with vehicle selector, ONLINE toggle, and 16 route chips.

## 2026-08-24 · M20 complete — the owner's Figma design adopted everywhere (D-030)

- The user built the design they want in Figma and handed over its code export; every surface now speaks it. `index.css` carries the tokens (green `#1B4332` / `#14532d`, amber `#D97706`, `#F3F4F6` ground, Inter + JetBrains Mono) and the prototype's animations (`pulse-dot`, `wave-bar`, `step-active` glow, `slide-in`). `ui.tsx` rewritten in-place with frozen APIs — pill badges with pulse on live states and honest labels (FUNDS_HELD → "Escrow Held", PICKED_UP → "En Route"), new `GradeBadge` solid tiles and `Stat` big-number component, gray-band table classes, crop/vehicle emoji maps.
- **Buyer portal:** dark-green header with the amber F2M tile + sub-nav with amber active underline and the restyled Alerts dropdown; Demands table + the grade-selector/price-schedule demand form; DemandDetail's matches as stat rows with score bars; ContractDetail in the Frame-02 grading language (big colored grade tile, confidence ring bar, criterion/observation/band table), price-per-grade chips with the final grade highlighted, the transport section as a stat strip with amber mono fees, and a DR/CR-colored ledger. Trace gained the **six-step transaction-spine stepper** (check circles fill as trace events prove each step; the active step glows). Prices became **Price Intelligence**: four KPI cards (incl. widest-spread arbitrage) and the regional matrix with green-▼/red-▲ pills vs each commodity's cross-market average.
- **Engine page:** the amber-gradient "AI Match Found" banner with the animated SVG score ring and terms chips; the simulation drawer restyled (green SMS bubble, amber IVR lines with waveform bars, locale tabs). **Driver portal:** Frame-05 layout — w-72 sidebar (identity band, ONLINE toggle switch, vehicle cards 🛺🚛🚚 with checkmark, route checklist with amber count) beside the dispatch board's emoji-tile stat rows.
- **Simulators:** both testers are now Nokia-style handsets — dark chassis, `#8B9A3C` LCD with an MTN-GH status bar, T9 keypad (USSD keys feed the reply input; wire logic byte-identical), amber Dial key; the IVR tester spells `<Say>` lines with an animated waveform. Side panels are white cards with dark-green headers matching the app.
- Verified: 112 tests green, web tsc clean, production build clean, live Chrome pass over login (buyer + driver), demands + new-demand form, engine banner (64% ring), Price Intelligence matrix, settled contract (grading table, PAID transport strip, ledger), trace stepper fully lit, driver dispatch board, and both handsets (USSD dial → welcome menu on the LCD).

## 2026-08-24 · M21 complete — the Frame-01 marketplace: browse Active Lots, Place Bid (D-031)

- **`/market` is the buyer's new landing page**: the prototype's browse experience on real data. Filter sidebar (crop checkboxes, perishability, distance-from-you slider, declared-grade toggles), sort (newest/nearest/largest/lowest price), and lot cards — crop-gradient hero with emoji (honest stand-in: USSD farmers have no cameras), SAME-DAY/FORWARD badge from the lot's ready date, declared-grade tile, distance chip, unit line, per-unit price with **✓ Fair Price** vs the cross-market average, location, and View Trace / **Place Bid**.
- **`GET /api/market/lots`** (new, read-only): open lots + farmer/unit/region joins, buyer-relative haversine distance, price = asking price if the lot has one else the market reference average (`priceSource` says which). `GET /auth/me` now returns the buyer's name/company/region.
- **Place Bid = the demand form, pre-filled from the lot** — commodity, unit, remaining units, declared band as min grade, reference price as base. Posting runs the untouched demand → engine → offer → farmer-consent path. Browser-verified end to end: bid on the 1125kg Pepper lot → demand FULFILLED by the engine within one sweep tick.
- **Header completes Frame 01**: working search (routes to `/market?q=`, filters cards live), the language switcher with English active and Twi/Ewe/Dagbani/Hausa disabled pending native review, the real buyer identity chip ("Adjoa Mensah · Verified Buyer · Greater Accra" with initials), and a live "● N lots" pulse in the sub-nav. Buyer nav is now Active Lots / My Demands / Intent Engine / Price Intelligence.
- Fix en route: the demand form's window-end now snaps down to the commodity's perishable clock (pre-filling Pepper surfaced the invalid 3-day default against its 2-day window). `apps/server/scripts/dev-lots.ts` seeds a handful of browsable lots for demos (`npx tsx apps/server/scripts/dev-lots.ts`).
- Verified: 114 tests green (new marketplace suite: card shape, units, market-ref pricing, distance, withdrawn lots vanish, buyer-token gate), server + web tsc clean, production build clean, live Chrome pass over the filters, cards, bid modal, and the posted demand.

## 2026-08-24 · M22 complete — the Seller Dashboard: farmers get the web (D-032)

- **Farmer web login**: phone → 6-digit OTP over the SMS outbox (`login_otps`, migration 0008; bcrypt hash, 10-min TTL, 5 attempts) → `kind:'farmer'` JWT + `authFarmer` guard. Offline demo story: the code lands in the USSD tester's SMS inbox for that phone. New `sms.loginCode` catalog key.
- **`/farmer/dashboard`** (prototype Frame 07): "List a New Lot" sidebar (crop, declared grade, unit+qty, **optional ask price with a live Fair-Price pip** vs the cross-market reference, read-only MoMo payout number), KPI row (active listings / live contracts / total earned), **Incoming Bids** — OFFERED contracts with escrow amount and Accept/Decline running the exact `acceptOfferAndHold`/`declineOffer` the USSD tree calls — My Contracts, My Active Listings (with bid counts), and the Payout History table.
- Server: `routes/api/farmerPortal.ts` (dashboard + list-lot + accept/decline), farmer OTP routes in auth. Web-listed lots carry the ask price straight onto the buyer marketplace (`priceSource: 'asking'`).
- Browser-verified end to end: Asante Farms Ltd requested a code, read it from the SMS outbox, signed in, saw the live yam bid (GHS 1,137.50 escrow), accepted from the web → contract ACCEPTED, KPI ticked.

## 2026-08-24 · M23 complete — Transaction Flow card (Frame 03) on the contract page

- ContractDetail gained the **Mobile Money escrow stepper**: six numbered steps (Accepted → Escrow Funded → Picked Up → AI Graded → MoMo Payout → Settled) lit from the contract's real timestamps, progress line between them, amber glow on the current step.
- When the farmer payout exists, the **MoMo Payout card** renders: dark-green header ("Escrow released to {farmer}", CONFIRMED pill from the real payment status), the MTN MoMo channel tile with the payout number and amount, and an honest Transaction Record — escrow held, farmer payout, refund to buyer, timestamp, payment provider ref — with "View append-only trace" where the prototype had a blockchain-explorer button.

## 2026-08-24 · M24 complete — QR traceability + the public trace page (D-033)

- **`/t/:lotId` is public**: the F2M-branded trace page anyone can open without logging in — lot summary with the AI-certified grade card (band + confidence + model + date), the six-step spine, and the chain of custody. Backed by `GET /api/public/trace/:lotId`, whose payloads are **whitelisted per event type**: no phones, no MoMo numbers, no amounts, ever (tested by string-searching the entire response).
- **`/traceability`** (buyer nav, prototype Frame 09): lot selector across contracted lots, the certification QR card — a **real QR** (`qrcode` lib) encoding the public URL — region/quantity/grade/confidence rows, Copy-link + Open-public-page actions, and the same public chain of custody beside it, so the buyer previews exactly what a scanner sees.
- Trace page internals (`SpineStepper`, `TraceEventLog`) extracted as shared components — the portal trace, buyer traceability, and public page all render one implementation.

## 2026-08-24 · M25 complete — Co-op Consolidation Board (Frame 10, D-034)

- **`/consolidate`** (buyer nav): pick a crop, select farmer lots as cards (checkmark circles, grade tiles, kg + price per unit), against a chosen truck from the real vehicle registry. The capacity bar fills amber → green at 80%+ → red on overload; lots that would overload the truck grey out and refuse selection; the sidebar totals lots, cargo, estimated value (market-ref), a rate-card logistics estimate, and the pool's min grade.
- **"Place Pool Bid"** posts ONE demand for the selected kilograms (min band = lowest selected, window clamped to the tightest perishable clock in the pool). The engine splits it across the lots exactly as it always has — each farmer accepts their own offer; consent, escrow, and dispatch flows untouched.
- Verified across M22–M25: **118 tests green** (farmer OTP + wrong-code rejection + dashboard + web accept parity + web lot listing with ask price; public trace with no-phone/no-amount assertions and per-type payload whitelist), core+server+web tsc clean, production build clean, live Chrome pass over the farmer login (real OTP from the outbox), Seller Dashboard accept, public trace page, QR traceability page, and consolidation mechanics (60% load, overload lock-out).

## 2026-08-24 · M26 complete — buyer IA: 7 tabs → 4, compact layouts (D-035)

- **Nav**: Marketplace · Orders · Contracts · Prices (+ Alerts bell). All old URLs redirect (`/demands`→`/orders`, `/engine`→`/orders`, `/consolidate`→`/market?mode=pool`, `/traceability`→`/contracts`) — deployed links keep working.
- **Marketplace** gained a `Browse Lots | Pool Builder` segmented toggle; the Consolidation Board renders as the pool mode of the same page (`PoolBuilder` component, page heading deduped).
- **Orders** (new) merges My Demands + Intent Engine: AI Match banner on top, compact demands table, "+ New Demand" in a modal, recent matches + produce-listing feed side by side. Engine pieces extracted to `components/engine.tsx`, the demand form to `components/DemandForm.tsx` — both consumed unchanged.
- **Contracts** (new) lists every contract as one compact row (commodity, farmer, lot, grade tile, hold/final amount, state, date) on the already-enriched `GET /api/contracts`.
- **ContractDetail** went from six stacked full-width cards to two columns: main = compact transaction stepper + MoMo payout card, grading, transport, photos; sticky rail = condensed parties/terms with the call button, escrow/final tiles, price-per-grade chips, the **Traceability QR card** (absorbed from the standalone page), and payments with the ledger behind a disclosure.
- Density: `Card` padding and margins tightened globally (p-4/mb-4); duplicate page-title/card-title pairs removed.
- Verified: 118 tests green (server untouched), web tsc + build clean, browser pass over all four tabs, the pool toggle, redirects, and the two-column contract page.

## 2026-08-24 · M27 complete — listings truthful to the two seller types (D-036)

- **`lots.channel`** (migration 0009): `web` from the Seller Dashboard form, `ussd` from the USSD tree (and as the default), `ivr` reserved for the voice pipeline.
- **Listing photos**: the seller form takes up to 3 produce photos (uploaded onto the fresh lot via `POST /api/farmer/lots/:id/photos`); `addLotPhoto` reuses the pickup-photo pipeline (sharp ≤1024px JPEG, trace event) with no contract — `photos.contractId` was already nullable, so no new table. Marketplace card heroes show the real photo; farmer dashboard listings show thumbnails.
- **Call to negotiate**: market rows now carry `channel`, `photoUrl`, and — for non-web listings only — `farmerPhone`. Cards get a `📟 USSD listing` / `🎙 Voice listing` badge, an amber `tel:` call button with the number, and a one-line note that the farmer may not read SMS. Pool-builder cards link the phone inline. Public trace unchanged (still phone-free, D-033).
- Verified: 119 tests green (new: channel stamped per surface, real multipart JPEG upload → card art, phone present on the ussd row and null on the web row), all tsc + build clean, browser pass — both open USSD lots show the badge + call button.

## 2026-08-24 · M28 complete — driver directory, direct hire, seller-arranged delivery (D-037)

- **Directory**: `GET /api/drivers/available` (buyers + farmers) — online drivers with vehicle class/capacity, route regions, phone, and a live busy flag; `listAvailableDrivers` in core.
- **Direct hire**: the buyer's transport section grew a "Choose a driver" panel — Call (`tel:`) and Hire per driver. Hire = `requestTransport(..., preferredDriverId)`: quote prices the driver's own vehicle, the driver gets the first offer (jumping nearest-first exactly once), decline/TTL falls back to the ladder. Offline/busy drivers are refused upfront.
- **Seller-arranged**: the farmer dashboard's FUNDS_HELD contracts gained "🚚 Arrange delivery" → `TRANSPORT_SUGGESTED` trace event + a buyer alert with the cheapest quote; the buyer's transport section shows an amber "{farmer} has asked for a driver" banner and approving is just the normal request. No schema, no money until the buyer acts.
- Verified: 123 tests green (hired driver wins the first offer over a nearer one then the ladder resumes; offline hire refused; directory busy flags live; suggestion → event + notification with no job and no escrow), tsc + build clean, browser pass — hired Kwame Wheels onto the 250kg yam contract at his 1.5T rate.

## 2026-08-24 · M29 complete — the open-ended voice listing pipeline (D-038)

- **The inbound listing line**: `/voice/answer` without a callId prompts "tell us everything you want to sell" and `<Record>`s (AT wire format); the recording callback runs **ASR → MT → parse → `registerLot(channel:'ivr')`**, reads back what went live, and sends the SMS receipt (`sms.listingCreated` — the farmer's only written record). Unregistered callers hear register-first; unparseable speech fails honestly with an SMS pointing to USSD.
- **Providers**: `providers/asr` + `providers/mt` (`ASR_PROVIDER`/`MT_PROVIDER`, mock default, get/set test hooks). Mock ASR returns the wire-supplied transcript (offline demo); mock MT is passthrough. **Khaya AI (GhanaNLP) implementations ship ready** behind `KHAYA_API_KEY` — language day is an env flip.
- **Parser** (`domain/voiceListings.ts`): registry-driven — commodity by name/synonym, quantity by digits/number words, unit by name keywords with a spoken-kg disambiguator and a take-the-smaller-unit tie-break, quality words → declared band (default B). `voice_listings` audit table (migration 0010) records every call end to end.
- **Tester**: the IVR simulator gained the "🎙 Speak Your Listing" card — a textarea drives the real inbound wire.
- Verified: 127 tests green (parser cases incl. synonym, unknown crop, and no-quantity rejections; prompt→record XML; full wire → lot with channel ivr + phone on the marketplace card + SMS receipt; unintelligible → failed row + SMS; unregistered → refusal). Live run: "six baskets of tomatoes, excellent quality" → FTM-2FRF, 150kg grade A, on the marketplace with the 🎙 Voice listing badge and Call-to-negotiate. `npm run demo` still exits 0.

## 2026-08-24 · Impeccable installed; detector clean

- Installed [Impeccable](https://github.com/pbakaus/impeccable) (design guidance for AI coding agents) project-scoped into `.claude/skills/impeccable` — the `/impeccable` command set (`polish`, `audit`, `critique`, `harden`, …) plus the 59-rule deterministic detector. Added the recommended `.gitignore` block; `.impeccable/config.json` is tracked shared config.
- First `npx impeccable detect apps` run found 7 web-app issues → fixed to zero: extracted `rowOnCls`/`rowOffCls` selectable-row constants in `ui.tsx` (Marketplace filters, DriverJobs routes) and a `filePickerCls` const (FarmerDashboard) so state classes stop tripping gray-on-color; the onion crop gradient dropped its purple/fuchsia (the flagged AI tell) for amber→rose red-onion tones. Config ignores, with reasons: Inter (`overused-font`) is the owner's Figma choice (D-030); the two Nokia tester HTMLs imitate a physical handset — 7px keypad glyphs are the prop, not product UI.
- `npx impeccable detect apps` now exits clean. Run `/impeccable init` in a fresh session to write PRODUCT.md/DESIGN.md context; `npx impeccable update` (interactive) can add the edit-time design hook later.

## 2026-08-24 · Full redesign — The Trade Instrument ships (D-039)

- **The world**: banknote paper + intaglio-green ink ramp + bronze-gold value figures + oxide-red stamps (tokens in `index.css`); Cinzel / Public Sans / Courier Prime, self-hosted woff2; certificate frames, ink plates, double ledger rules, guilloché bands, engraved hatch, rubber stamps, double-ring grade seals; all line-engraved iconography in `components/engrave.tsx` (crops, vehicles, glyphs, rosette, the F2M seal, the route spine). One authored motion family: seal-land / route-ink / ember, reduced-motion guarded. Direction contract (seed `222cf785`) embedded in `index.html`.
- **Every surface re-rendered, zero API/copy changes**: masthead + nav (plate, guilloche band, smallcaps tabs), Marketplace (lot certificates with LOT № serials, photo or hatch wells, stamps, call-to-negotiate strip), Pool Builder (waybill manifest), Orders (advice-of-match plate, score ring), Contracts ledger table, ContractDetail (transaction stepper, payout advice plate, grading seals, transport, QR rail), Prices, Trace + public verification certificate, all three logins, Farmer Dashboard, Driver Jobs. `ui.tsx` component APIs frozen; emoji exports removed.
- **Finish review (Impeccable)**: bounded rounds — round 1 forced honest mobile captures (390px probe iframe + headless crops after the zoom/window-clamp traps); round 2 returned 8 material fixes, all applied in one batch: 11px functional-text floor (incl. route-spine labels), mobile filter disclosure, `sellerName`/`placeName` guards over raw voice-parser identity, ink-6 + placeholder contrast, active-language legibility on the plate, `--gold-ink` for gold-on-wash stamps, a seeded real photo lot (FTM-3866) proving the photo path, self-hosted fonts. Verdict pass ran over recaptures of all five review files.
- Verified: 127 tests green, core+server+web tsc clean, production build clean (`index-*.css 34.65 kB`), detector clean over the new world (exit 0), `npm run demo` exit 0.

## 2026-08-24 · M30 — language day: Khaya + multilingual flows (D-040)

- **The gate**: the D-029 review rule moved into `t()` itself — unreviewed catalogs resolve to English on every real surface (SMS/USSD/IVR) no matter what locale a farmer holds; `tDraft()` powers the simulation drawer's preview; `I18N_DRAFT_LOCALES_LIVE=true` is the owner's live-testing escape hatch. Six locales registered: en, tw, ee, dag, **ha**, **kus** (endonyms: Eʋegbe, Dagbanli, Kʋsaal), each carrying `_machineDrafted`/`_reviewed` metadata. `GET /api/i18n/locales` reports reviewed/live per locale.
- **Choosing a language**: new-caller USSD endonym menu (`lang_welcome`, appears only when >1 locale is live — default flow byte-identical), farmer home→7 and driver home→4 (the dead key, filled) `lang_settings` that confirms in the new language, registration persists the session choice, `PATCH /api/farmer/profile` + driver profile `locale` with pickers on both web dashboards (non-live options disabled, "awaiting native review"). New `updateFarmerProfile` mirrors the driver's.
- **Receipts**: `sms.registered` on registration and `sms.lotListed` on USSD listings — the basic-phone farmer's written record, and the instant proof a chosen language works.
- **Khaya providers hardened**: first wire tests for ASR/MT exposed the `.toString()` object-body bug ("[object Object]") — fixed with real parsing; `LOCALE_TO_KHAYA` maps our codes to GhanaNLP's and fails loudly for unmapped languages (Kusaal until Khaya adds it); constructor key injection makes both testable.
- **TTS**: new mock-first `providers/tts` — Khaya synthesis cached by content hash under `STORAGE_DIR/tts`, served at `/tts/`, IVR serializers (unified in `ivr/xml.ts`, deduplicating two copies) emit `<Play url>` when audio exists and fall open to `<Say>` on any failure; `speechLocale()` keeps English fallback text out of local voices.
- **Drafting**: `npm run i18n:draft` machine-drafts full catalogs via Khaya MT with numeral-sentinel placeholder protection (round-trip validated; two sentinel families; failures dropped + reported, falling back to English at runtime), verbatim-copies `region.*` and pure-placeholder templates, probes each language pair live, preserves hand fixes and `_reviewed`.
- Verified: **166 tests green** (39 new: gate semantics, Khaya ASR/MT wire, TTS cache/fail-open, `<Play>` in IVR + record prompts, USSD language flows incl. endonym menu + round-trip + gate-closed regression, driver key 4, receipts + channel gating, farmer PATCH + invalid locale, locales endpoint, placeholder protection), `npm run check` clean, web build clean, demo exit 0 (language menu auto-answered "1" if it ever appears).

## 2026-08-24 · Adapt pass — the ledger works on a phone (audit P1s closed)

- **Contracts tab rethought for phones**: below md the table renders as stacked ledger tickets — crop mark + commodity, grade seal + state stamp, farmer · lot serial · date, gold amount + FINAL/HOLD with kg — the whole ticket is the tap target; the full table stands at md+ inside a scroll frame.
- **Every wide table scrolls in its own frame**: new `TableScroll` (ui.tsx) wraps the seven bare tables (Orders demands, ContractDetail grading/ledger/transport quotes, farmer payouts, driver history) with per-table min-widths, so columns keep breathing room and the page canvas never scrolls sideways. The transaction stepper follows the same rule as its SVG route-spine twin (min-w 600 in an overflow frame) — its six stations collided at 390px.
- **44px touch floor below lg**: `btnCls`/`btnGhostCls`, the Browse/Pool toggle, filter disclosure, call-to-negotiate strips, grade-seal selectors, drawer locale tabs, the alerts bell, and nav links (tap padding grows upward so the gold underline stays on the letterforms). Desktop density unchanged via `lg:` resets.
- **iOS zoom guard**: `inputCls` is 16px below sm (14px from sm up) — Safari no longer zooms the page on input focus.
- Verified: tsc + build clean; batched capture round at true 390px (Contracts tickets, ContractDetail stepper + payout advice, marketplace card CTAs) + 1568px desktop ledger sanity; one bounded fix round (the stepper).

## 2026-08-24 · Harden pass — dialogs, alerts, and labels earn their semantics (audit P1/P2 a11y closed)

- **One dialog behavior for every modal surface**: new `components/Modal.tsx` — `useDialog` hook (Escape closes, focus moves in and returns to the opener, Tab cycles inside the panel, the page behind stops scrolling) + a centered certificate `Modal` shell with `role="dialog"`/`aria-modal`/`aria-label`. The Orders demand modal and Marketplace bid modal ride the shell; the Voice & SMS simulation drawer takes the same hook with its own right-panel layout.
- **`ErrorStamp`** (ui.tsx) replaces all eight clickable-paragraph error dismissals: `role="alert"` announces the error the moment it appears, the whole stamp stays clickable for mouse users, and the engraved cross is a real focusable dismiss button.
- **Named controls**: the distance slider and lot-sort select carry aria-labels; the alerts bell declares `aria-expanded`/`aria-haspopup` and its tray now closes on Escape and outside click.
- Double-submission was already guarded everywhere (`isPending` disables); verified, not changed.
- Verified: tsc + build clean, detector reports no new findings (the three open ones are the polish pass's QrImage/scrollbar items), render smoke at 390px.

## 2026-08-24 · Optimize pass — the phone pays only for the page it opens (audit P2 perf closed)

- **Route-level code splitting** (main.tsx, React.lazy + a smallcaps Suspense interstitial): the critical path dropped from one 479.5 kB chunk (139.1 kB gzip) to a 321.2 kB entry (101.1 kB gzip) — **27% lighter** — plus per-page chunks of 2–20 kB; the QR-carrying contract page is a 47.9 kB chunk that loads only when opened.
- **First-viewport fonts preloaded** (Cinzel-700, Public Sans-400, Courier Prime-400) so the three voices arrive before the CSS asks.
- **Lot photos and pickup thumbnails** carry `loading="lazy" decoding="async"` (fixed-height wells already contained CLS).
- **Named transitions**: the stepper progress fill and pool capacity meter animate `width`/`background-color` explicitly; the driver duty toggle's knob moved from animating `left` (layout) to `transform: translateX` — the one genuinely layout-bound animation in the app.
- **One polling knob**: all fourteen `refetchInterval` literals now read from `src/poll.ts` (live 4s · active 5s · ambient 8s · slow 15s) — the ambient tier eased from 6/10s to 8s, and the whole refresh appetite tunes in one file before a data-billed pilot.
- Verified: tsc + build clean, chunk table measured before/after, smoke captures of the lazy login and marketplace routes at 390px.

## 2026-08-24 · Polish pass — detector zero, the tab wears the seal (audit closed out)

- **QrImage joined the world**: QR modules print in intaglio ink on banknote paper (the token literals, documented — canvas can't read CSS vars) and the loading state is the engraved hatch, square-cornered. The last Figma-era colors in the app are gone.
- **Scrollbar thumb radius** settled onto the documented scale (3px, the stamp radius).
- **The phone pilot gets its identity**: authored `favicon.svg` (the F2M rosette seal — ink disc, paper petals), Cinzel-lettered PNG icons at 512/192/180 rendered from the real self-hosted face, `manifest.webmanifest` (standalone, paper background, ink theme), `theme-color`, and apple-touch-icon — browser chrome and Add-to-Home-Screen now carry the Trade Instrument.
- **Detector: exit 0, zero findings** across the whole repo — the dev capture probe is an honest config ignore (`apps/web/public/probe.html`) beside the two Nokia tester pages.
- Verified: tsc + build clean, the in-world QR captured on the contract rail, icon renders inspected at 512px.

## 2026-08-24 · Provider day — real keys, real wires, two quota walls found (D-041)

- **Verified live**: AT sandbox SMS (201 "Sent to 1/1" — and the host bug it exposed: sandbox keys need the sandbox hosts, now switched by username for SMS + Voice); **real HF AI grading** (`Qwen/Qwen3-VL-30B-A3B-Instruct` after the retired-model swap: provider `hf`, grade A at 95% with genuinely model-authored observations, demo to SETTLED+PAID — MVP criterion 2's grading leg); **Khaya MT** (97 real Twi translations, proving the parse fix, before the free quota wall).
- **The quota walls, honestly**: Khaya free tier exhausted mid-Twi (replenishes in ~23 days); HF free monthly inference credits exhausted the same afternoon (402 — pre-paid credits or PRO for 20×). Twi stands at 148/235 keys (Khaya + Gemma drafts, gated behind `_reviewed`); Ewe/Dagbani/Hausa/Kusaal await headroom.
- **New rail (D-041)**: `MT_PROVIDER=hf` (LLM translation on the router, `MT_MODEL` default Gemma-3-27B) and `ASR_PROVIDER=hf` (Whisper on hf-inference, `ASR_MODEL`) beside Khaya; the draft script switches engines by env and stamps its engine into each catalog. Probed and ruled out for now: NLLB + MMS-TTS on hf-inference.
- **Bug the wire caught**: unquoted `#` in `.env` shortcodes is a comment — every SMS said "Dial *384*7247" with no `#`. Quoted in both env files; tests now pin the full code.
- Verified: **170 tests green** (14 new HF-provider wire tests; locale tests made draft-agnostic), check clean, demo exit 0 on mocks.

## 2026-11-13 · The language Space connects (D-045)

- **`providers/space.ts`**: a small Gradio client (`spaceCall`) plus `LOCALE_TO_SPACE`. Timeouts, one retry for dropped connections only, and readable errors for an asleep Space, a non-2xx, a missing event id and the Space's own error events.
- **Three providers on it**: `SpaceAsrProvider` (base64 WAV in, text out; refuses WebM), `SpaceMtProvider` (`covered:false` is an error, not a translation), `SpaceTtsProvider` (WAV cached by hash, English and failures → `<Say>`, 6 s budget with background completion). Selected with `ASR_PROVIDER` / `MT_PROVIDER` / `TTS_PROVIDER` = `space`; new `SPACE_URL`, `SPACE_TIMEOUT_MS`.
- **Handset simulator** now encodes the recording as 16 kHz mono WAV in the browser; `/voice/upload-recording` keeps `.wav` vs `.webm` as sent.
- **`i18n:draft`** can draft with the Space (`MT_PROVIDER=space`), the only engine that covers Kusaal.
- Verified: typecheck clean; new wire tests (client, ASR, MT, TTS incl. the over-budget case, the upload route) green; live against the Space — a Twi sentence spoken by the Space's own voice, uploaded as WAV through the real server, was heard, translated and listed as 10 bags of maize (grade B). The heard text was not perfect ("a very good doughnut" for "good quality") — the parser's safe rules are what kept it a correct listing.

## 2026-11-14 · Cleanup: unused integrations removed (D-046)

- Deleted: the Khaya ASR/MT/TTS providers, the HF Whisper/LLM speech providers, `local-models/` (the Python service), the MTN MoMo provider with its callback routes and provisioning script, and the six test files that covered them.
- `.env.example` rewritten to only the settings the code reads, grouped by what they switch on; `fly.toml` and `render.yaml` lost the removed settings.
- README, DEMO, PRODUCT and COSTS updated to the current provider set.
- Verified: typecheck clean, 179 tests green (the drop from 199 is the removed providers' own tests), `npm run demo` exit 0.

## 2026-11-14 · Phase 0: real accounts (D-047)

- **Logins:** Supabase phone + password for all three roles; server-side JWKS verification (`packages/core/src/auth/tokens.ts`); `accounts` table and `registerAccount` (links USSD farmers, one role per phone, phone from the token); `GET /api/account/me`, `POST /api/account/register`. Old buyer/farmer-OTP/driver-PIN logins, `login_otps` and the seeded demo buyer removed. Migrations 0011–0012; the migrator now disables foreign keys around a run and checks every reference after.
- **Supabase:** `0001_invite_only_signup.sql` — invite list plus a Before-User-Created hook; `supabase/README.md` rewritten.
- **Web:** one `/login` (sign in / create account → profile step); routes guarded by the account's role; header shows the real name and role, with no "Verified" claim; old login pages, placeholders and the mock auth deleted.
- **Open doors closed:** anonymous farmer/lot creation and phone lookups removed; owner-only full trace; `SIMULATOR_ENABLED` and `CARRIER_WEBHOOK_TOKEN`; demo acceptance locked to simulator + simulated payments.
- **Project health:** `better-sqlite3`'s compile step denied — a clean `npm ci` now works with no compiler (it ships prebuilt binaries); test databases cleaned up after every run; the portal image takes the Supabase settings as build args.
- Verified: typecheck clean, 185 tests green (new: account flow, USSD-farmer linking, role clashes, wrong-role tokens, removed routes, owner-only trace, carrier token, simulator switch), `npm run demo` exit 0, web build clean, clean `npm ci` exit 0. Not yet verified live: a real signup — phone sign-in is still off in the Supabase project.

## 2026-11-14 · Languages live, web interface included (D-049, D-050)

- `I18N_DRAFT_LOCALES_LIVE=true` in `.env.example`, `fly.toml` and `render.yaml`. The code default stays `false` and the tests pin it.
- All five catalogs completed by `npm run i18n:draft` with the Space. One hand fix: Dagbani `sms.paid`, where the brand name pulled the Space into Swahili.
- Web: `useT()` / `t('web.<page>.<name>', 'English')` (`apps/web/src/lib/i18n.tsx`), `GET /api/i18n/web/:locale` (gated like `t()`, English per phrase as fallback), `npm run i18n:extract` collects the phrases into `en.json` and drops translations of changed or removed ones. The dashboard language picker and the header row both switch the screens.

## 2026-11-14 · Phase 1: the two-way marketplace (D-051)

- **Offer threads:** `offers` + `offer_events` (migration 0013) and `packages/core/src/domain/offers.ts`. Covers bids on a listing, a farmer's offer on a buyer request, the engine's bid from a request, counter, accept, reject, withdraw, expiry on the crop's offer clock, and one reminder after 3 h. Accepting creates the contract already ACCEPTED with an exact `agreedTotal`, takes the units off the listing and starts the hold. When a listing sells out, its other bids close at once. A lapse tells both sides, worded by whose turn it was.
- **Money rule until Phase 3:** grading pays `agreedTotal` whatever the grade; REJECT still refunds in full.
- **Listings:** asking price per unit, harvest date, community, landmark, `expiresAt` (`LISTING_TTL_DAYS`, 30) with a warning two days before. `updateLot`, `markLotSold`, `withdrawLot` and `sweepListings` run in the sweep job.
- **Wires:** REST `POST /api/lots/:lotId/bids`, `/api/offers[...]`, `/api/farmer/offers[...]`, `/api/farmer/requests[...]`, `PATCH /api/farmer/lots/:id`, `POST /api/farmer/lots/:id/sold`. The request detail and the engine feed carry offer threads, and the engine preview and simulate endpoints take `offerId`. USSD gets offers with accept, counter and reject, "8. Buyer requests", a price step in the sell flow, and listing management (remove, price, quantity, sold elsewhere). The voice `bid` flow takes 1 to accept and 2 to reject. Bid calls now leave a VOICE_CALL event on the lot's trace.
- **Crops:** cassava (sack, perishable), millet, sorghum, soya beans and cowpea (100kg and 50kg bags, olonka). Each has its own rubric and reference prices from 2025–26 market reports. The voice parser hears "soya" and "soy".
- **Catalogs:** about 70 new SMS, alert, USSD and voice keys; five legacy USSD offer keys removed.
- **Verified:** typecheck clean; 247 tests green (new: 27 domain negotiation tests, 7 wire tests, 4 USSD negotiation walks; about 50 earlier tests moved to offer threads); `npm run demo` exit 0. The farmer lists at her own price, the engine bids, she accepts by voice, it is graded C and paid the agreed GHS 2000.00, both escrows end at 0, and there is no grade-difference refund.

## 2026-11-14 · Phase 2: the farmer on a basic phone (D-052)

- **Call engine:** each step listens in one of four ways: key, number to `#`, speech, or "type it or say it". Calls keep memory between answers (`voice_calls.state`, `direction`; migration 0014). Listing-line calls get a call row. The keys mean the same everywhere: 9 again (`*` on numbers), 0 back. Silence is asked again twice, then the call ends politely. There is a "one moment" `<Redirect>` hold for a voice still being made and for a recording still being heard. Every recording and transcript is kept with the call. Flows share one node registry, so the line's menu hands over to the listing and offer steps.
- **Listing by voice** (`ivr/flows/listing.ts`): one open sentence first, then only the missing or unclear fields are asked. After two misses a field moves to the keypad (crops read four at a time). Two yes/no quality questions are written for each of the 13 crops. Readback, then 1 publish, 2 change, 3 cancel. `saveVoiceListing` keeps the recordings beside the lot. Reached from USSD Sell → 8 (F2M calls back) or the line's menu.
- **Parsing** (`domain/voiceParse.ts`): `parseListingDraft`, `parsePriceAnswer`, `parseCountAnswer`, `parseCounterAnswer`, `findCommodity`. The shared number reader now handles "2,000" and "thousand". A bag-size tie is asked, not guessed, and a bare "good" is no longer read as a grade.
- **Offers by voice:** 3 counters (typed or spoken, quantity, readback), 4 hears it again. On the line, waiting offers come one after another.
- **The listing line** (`ivr/flows/line.ts`): 1 sell, 2 my listings (quantity left, price, ready date, sold elsewhere, remove), 3 offers waiting.
- **USSD:** "2. Ask for transport" on a secured order (farmer-suggested delivery); "5. Change ready date"; Sell → 8 now rings the farmer back.
- **Calls that go quiet:** an answered call is judged by its last step, and a hung-up call is closed, never redialled. Before this, a long call could be reset to pending mid-call and the farmer rung back.
- **Reference data on start:** the server now runs the seed on every start in insert-only mode, so crops added to the seed (Phase 1's five) reach existing databases, including production. Existing prices and the rate card are never overwritten; `db:reset` still refreshes them.
- **Testers:** the server's IVR tester follows callback URLs, number steps, mid-call recordings and redirects. The web handset was updated to the same XML by the UI session.
- **Verified:** typecheck clean; 270 tests green (new: 12 guided-call tests driving the wire, 10 parser tests, 1 start-up seed test); `npm run demo` exit 0. Live, with the Space for ASR, MT and TTS: a Twi listing published correctly (see D-052). Not verifiable without a voice number: Africa's Talking's handling of a mid-call `Record` callback, `GetDigits` then `Record`, and `Redirect`.

## 2026-11-14 · Phase 3: order → delivery → payment (D-057)

- **The owner's rules:** a 30% advance at grading (`FARMER_ADVANCE_PERCENT`); the balance when the buyer confirms receipt; the driver paid on receipt; a delivery confirms itself after 24 h (`RECEIPT_WINDOW_HOURS`); buyer claims with a proposed deduction that the farmer accepts or refuses, and F2M reviews every claim.
- **Order states** `DELIVERED`, `CLAIMED`, `RECEIVED`; the job gains `ARRIVED`. Migration 0016 adds the contract money columns, `payments.kind`, and `order_claims`.
- **`domain/settlement.ts`:** payAdvance, markDelivered, confirmReceipt, fileClaim, answerClaim, resolveClaim, sweepSettlement, retryFarmerPayouts. Each payout is posted to the ledger as it lands, with the refund at `SETTLED`. A deduction can never exceed what is still held. A REJECT re-grade after the advance refunds only the rest. Claims about the transport hold the driver's fee until F2M's review, even when the farmer accepts.
- **Grading:** pays the advance, on a re-grade too (idempotently). An order with no transport job waits out the grade-dispute window before its receipt clock starts.
- **Driver milestones** (at pickup, loaded, set off, arrived) on USSD and REST. The farmer is texted when the driver reaches the pickup and when the produce leaves.
- **Wires:** `POST /api/contracts/:id/receive` and `/claims`; `GET /api/contracts/:id` adds `settlement` and `claims`; `/api/farmer/claims[/:id/answer]`; `/api/jobs/:id/at-pickup|departed|arrived`; simulator-only `/api/dev/claims[/:id/resolve]` as F2M's reviewer until Phase 4. USSD My lots shows delivered, received and claim (1 accept, 2 refuse). New voice flow `claim`. The grade call and SMS now describe the advance and the balance.
- **The deal page** (owner's request, built with the UI session): `GET /api/deals/:id` gives one sale to its buyer, farmer and driver (404 to anyone else). It shows whose move is next (`dealNextStep`, one answer for web, USSD and voice), the money, people and transport, and one timeline that merges offer moves, order and job steps, payouts, claims, and the SMS and calls F2M sent the farmer. The driver sees no prices, money or negotiation; nobody sees a MoMo number; phones show only while the deal is live. `GET /api/deals` lists a party's deals. Covered by 5 wire tests.
- **Verified:** typecheck clean; 392 tests green across 43 files (the price-intelligence session's included). Phase 3 adds 20 settlement domain tests and 6 wire tests. `npm run demo` exit 0: "farmer paid GHS 600.00 at pickup + GHS 1400.00 on receipt = the agreed GHS 2000.00, driver paid GHS 804.80, both escrows empty".

## 2026-11-14 · Vercel + Supabase: the backend on Postgres (D-058)

- **SQLite → Postgres.** Schema on `drizzle-orm/pg-core` in a private `f2m` schema (bigint epoch-ms, double precision, real booleans), with a fresh migration baseline. `db/client.ts` connects postgres-js to Supabase's transaction pooler when `DATABASE_URL` is set, and PGlite otherwise; `db` routes to the open transaction. A codemod (ts-morph) awaited 483 queries and about 1,800 call sites; typecheck and lint did the rest.
- **Fixed on the way:**
  - ledger journals in transition `also` callbacks were not awaited;
  - a voice-line listing change was not awaited;
  - three `filter(async …)` calls always passed;
  - `.map(asyncFn)` returned Promises as `{}` in JSON;
  - Postgres `count(*)` arrives as text;
  - fire-and-forget hold retries became awaited (serverless stops when it answers).
- **Serverless-safe:**
  - registries cached per instance;
  - `vercel-build` migrates and seeds, so cold starts only load registries;
  - a `settings` table for the price-feed clock and background hearings (a "one moment" redirect may land on another instance);
  - `waitUntil` for work after a response;
  - the SSE stream is off on Vercel.
- **Storage:** `storage/index.ts`, disk or a Supabase public bucket, for photos, recordings and voice clips. Media URLs come from the store.
- **The sweep:** `POST /api/cron/sweep` (slow or fast lane) behind `CRON_SECRET`. `supabase/migrations/0003_media_and_sweep.sql` creates the bucket and the two `pg_cron` jobs.
- **Deploy:** `apps/server/vercel.json` (`vercel-build`), `apps/web/vercel.json` rewrites to the server project, and `docs/HOSTING.md` with the step-by-step.
- **Tests:** PGlite in memory, one migrated and seeded snapshot per run (setup time halved). One new test covers a hearing picked up by another instance.
- **Verified:** typecheck clean (core, server); promise lint clean; 403 tests green on Postgres; `npm run demo` exit 0.

## 2026-12-01 · Web: F2M, Apple-style, the system stream (D-060)

- **Design authority:** `apps/web/DESIGN.md` is now the D-060 system (from `data/DESIGN-apple.md`), with the type section rewritten for the owner's system-font override. `PRODUCT.md`'s brand line and `docs/DECISIONS.md` (D-060) point to it.
- **Tokens and type (`index.css`):** Apple's grouped surfaces, solid-hex labels, F2M green as the one tint, status hues with washes, two identical more-contrast blocks (the system setting and the Outdoor contrast switch), a dark preview for S6, and the Dynamic Type ramp at Large and xLarge with the D-048 names repointed. System font stack only (0 KB); SF tracking only on `html.sf`. The unused Hanken Grotesk and Newsreader files are deleted from `public/fonts/`.
- **Primitives and chrome:** buttons, fields, `StateBadge` (now a check on green and a cross on red, refunded in grey), `PageHeader` (the bar title appears once the large title passes under the measured bar height), grouped lists (`list.tsx`), sheets (8px inset, 48px clear at the top, the primary action pinned in the footer, the sheet behind a "Discard changes" question made inert), the sidebar, nav bar and floating tab bar, and the farmer and driver inbox on `/api/messages`.
- **Fixed from review:** the global focus ring moved into `@layer base`, so grouped rows draw it inside themselves and affix inputs hand it to their wrapper; the desk 44px row override now beats the xLarge block; printing keeps a page's own `PageHeader`; one `markNav` (lib/nav.ts); segmented-control segments are 44px.
- **Tests:** `apps/web/src/lib/tokens.test.ts` recomputes every contrast pair DESIGN.md lists from `index.css` (198 checks across light, more contrast and the dark preview, alpha composited and rounded to 8 bits as painted) and scans the source for the known traps. The root vitest config now includes `apps/web/src/**/*.test.ts`.
- **Verified:** `npx tsc --noEmit -p apps/web` clean; `npx vitest run apps/web/src/lib/tokens.test.ts` 198 passed; `npm run build -w @ftm/web` green.

## 2026-12-01 · Web: the Apple restyle lands, clean-up and dark mode (D-060)

The whole web app now follows `apps/web/DESIGN.md` (D-060, which supersedes D-048's visual sections): a grouped grey page, white inset groups, the system font on Apple's Dynamic Type ramp (xLarge in the farmer and driver shells), F2M green as the only tint, and a material only on the bars. No font downloads and no new dependencies. The handset (`components/handset.tsx`) is a frozen prop and is not restyled.

- **Page streams (wave 2):** buyer market, buyer records, deal and driver, farmer and login, and public pages moved to `PageHeader`, grouped lists, status cards in place of the dark plates, money in `--label` `.serial`, and sentence-case section labels. They also wired the server follow-ups that already existed: the farmer and driver inbox on `/api/messages`, `qualityDeclared` shown as "Not yet graded", `late_payment_owed` on the deal timeline, contracts grouped by `nextActor`, the farmer's `paidSoFar`, `transportSuggested`, the demand match's `farmerDistrict`, localised price trends (`?locale=`), and the offer's `REQUEST_CLOSED` / `STATE_CHANGED` answers. Behaviour from the previous pass is kept: the error boundary, the `?next` return path, `ConfirmSheet` on money steps, `MoneyState`, `OfferThread`, i18n, the "payments are simulated" note and the machine-translation flag.
- **Clean-up (S5):**
  - Deleted the D-048 alias tokens (`--paper*`, `--ink*`, `--forest*`, `--gold*`, `--stamp*`, `--info*`, `--transit*`, `--success*`, `--field-border`), the `.plate`, `.plate-inset`, `.on-dark` and `.smallcaps` classes, and the `plateBtnCls` alias. A grep over `apps/web/src` showed no users left.
  - The handset was the last user. Its keys now carry the same colours as literals (`#efe9df`, `#d97a1f`, `#bcbdb1`) and the tracked capitals as utilities, so it looks exactly as before and dark mode can never reach it. The `[class*='#0a1c17']` selector hack is gone.
  - The design-detector rules in `apps/web/.impeccable/design.json` now name `--label-secondary` instead of `--ink-6`.
  - `manifest.webmanifest` still carried the cream `#efe9df`. It is now `#F2F2F7`.
- **Dark mode (S6):**
  - The dark set moved from the `dark-preview` attribute to `@media screen and (prefers-color-scheme: dark)` on `:root:not([data-theme="light"])`, with dark more contrast for both the system setting and the Outdoor contrast switch.
  - `color-scheme: light dark` in the CSS and the meta, plus two `theme-color` metas (`#F2F2F7` / `#000000`).
  - Print is always light: the media query is `screen` only and print sets `color-scheme: light`. Before this, a contract printed from a dark-mode phone would have come out as white text.
  - Three new tokens carry text on fills, because the dark hues are light:
    - `--red-fill`, `#C4001A` / `#D70015`: the badges, the danger button, the record button and the photo-remove hover. White text on the dark `--red` would be 2.67.
    - `--on-hue`, white / black: the glyph on the timeline, price-hint and machine-translation marks.
    - `--tint-fill-hover`: filled buttons used to hover on `--tint-strong`, which is light green in dark mode.
  - The dark `--tint-pressed` is `#0E5C31`, not the spec's `#2BAA68` (white text 2.98).
  - The crop accents became `--crop-<code>-wash` / `--crop-<code>-ink` tokens with dark pairs. The ink holds 3:1 or more on its wash in both modes.
  - The landing's apple.com colours became `--landing-*` tokens with dark pairs.
  - The printed QR label gets an explicit white background.
  - Kept fixed on purpose: the QR tile (white), photos (never dimmed), the handset and the landing's USSD card (device props), the `GradeBadge` fills, the photo capsules (`rgba(0,0,0,.6)`) and the HUD's fixed hues.
- **Tests:** `tokens.test.ts` now runs 384 checks.
  - Every contrast pair in light, light with more contrast, dark, and dark with more contrast; shared pairs cover the new fills, every crop tile and the landing.
  - Structure checks: no dark-only token, a dark pair for every crop and landing colour, shadows off in dark except the tab bar, `color-scheme` and the metas, and light print.
  - Source scans: no alias token or legacy class anywhere in `apps/web/src`, and no white text on a status hue that turns light in dark mode.
- **Verified:** `npx tsc --noEmit -p apps/web` clean; `npx vitest run apps/web/src/lib/tokens.test.ts` 384 passed; `npm run build -w @ftm/web` green.

## 2026-12-08 · Web: back to the Harvest Journal, in light and dark (D-061)

- New values for the same tokens in `index.css`, the two faces restored, the glass removed, a second dark block for the chosen "Dark" (`lib/theme.ts`, `ThemeSwitch.tsx`).
- Shell: top header and pill nav on desk, docked tab bar on phones, the rosette seal.
- Fixed from review: the reviewer desk read "1,250" as 1.25 and an empty box as 0; buyers were shown the amount without the fee, and told to enter a PIN on the manual rail; a cancelled sale's refund left out the fee.
- Verified: `tsc` clean, `tokens.test.ts` 374 passed, web build green, browser check in both modes at desk and 360px.

## 2026-12-08 · Web: privacy screens, refunds and deletion desks

- `/privacy` (public): the notice, and for a signed-in person agreeing to it, downloading their data, and asking for or cancelling deletion. A quiet reminder shows in the app until they agree.
- Reviewer desk: refunds to send (under Payments) and deletion requests (under People); a repeated MoMo reference needs a second, explicit tap.
- Follows the new payment fields (`dueBy`, `overdue`).
- Verified: `tsc`, `tokens.test.ts` 374 passed, build; the privacy page against the dev server, the reviewer screens against stubbed responses (the desk answers 403 until `ADMIN_USER_IDS` is set).

## 2026-12-08 · Web: fixes from the money and privacy review

The refund sheet keeps the amount it opened with and refuses to record it if the sum owed has changed. The claims desk shows accepted claims by default and says when marking one reviewed releases a driver fee. On the manual rail, a sale record says money is owed back until the refund is recorded as sent. Still saying "refunded" too early: the orders list and the sale page, which need a server field (asked for). Open on the server: deleting an account can remove the number an unsent refund is due to.

## 2026-12-08 · Web: independent inspection screens, unsent refunds

The sale page can ask for an inspector and shows the finding, with the inspector judgement and the measured values in separate blocks. Inspectors have their own page at /inspector, reachable by a login with no farmer, buyer or driver profile. The reviewer desk gained an Inspections tab (send, cancel, add inspectors) and findings in the claim sheet. Orders, sales and lot records say money is owed back, not returned, while a manual-rail refund is unsent. Checked in the browser at 360px with stubbed data; not yet run against a real appointed inspector.

## 2026-12-08 · Web: market search on the server, a page for each listing

The marketplace searches every open lot on the server (24 at a time, "Show more lots"), with new filters for region, ready date, smallest lot, highest price per kg and verified sellers, all kept in the URL. Each lot has its own page at /lots/:id: photos, price against recent sales, the seller record, a one-trip transport estimate and similar lots. Also fixed: fast typing in the search box dropped letters, and the phone back label was cut to "M…". Checked in the browser at desk and 360px; "load more", several photos, similar lots and the sold-lot state used stubbed data (the dev market has 4 lots). Pool small lots still reads only the newest 60.

## 2026-12-08 · Web: drivers giving jobs back, return loads, strikes

A driver can give back a funded job before loading ("I cannot make it", with a confirmation that states the cost), sees when new jobs are paused, and sees return loads marked. Buyers read "finding another driver" with the fee still held, not a new payment. Lot histories name the event; the reviewer can see and forgive strikes under People, Drivers. Also fixed from review of the market screens: wrong empty message while a search loads, a failed transport estimate blanking a listing, Back from a lot history, a stale offer sheet, and the smallest-lot box rounding. The public record no longer reads "collected" when a driver only reached the farm. Checked with stubbed data, no real driver; the buyer full-record card was not seen in the browser.

## 2026-12-08 · Web: a buyer can stop a driver search

"Stop looking for a driver", with a confirmation, on the sale page and the full record while no driver has the job. It says whether a held fee is refunded; afterwards the buyer can ask again or collect. A job nobody took is now badged "No driver yet" instead of "Looking for a driver". Checked in the browser with stubbed data, including the buyer full-record card.

## 2026-12-08 · Web: driver location sharing, buyer and farmer distance

A driver can switch "Share my location" on for a funded or on-road job: a fresh position every 30 seconds while F2M stays open, a stop bar on every screen, and off on sign-out, reload or when the server refuses. Buyer and farmer see "about N km from ...", with an old position called out after 3 minutes. No map, so no location goes to a map company. The farm landmark is no longer shown to buyers. Checked with stubbed position and server, not against the real endpoints or a real phone.

## 2026-12-08 · Web: terms draft, and working on a weak signal

- /terms: a draft that only states what the product does, marked as not reviewed by a lawyer, with the unwritten parts listed.
- A service worker (built copies only) keeps the app's own files, never API answers. A driver or inspector also keeps their jobs on the phone, wiped on sign-out.
- With no signal, "at the farm", "set off", "arrived" are saved and sent later, in order, after checking the server does not already have them. "Goods loaded" and the inspector report are not: both can release money. The server records the time it receives a step, not the time it was tapped.
- A login that cannot be renewed offline is no longer treated as signed out.
- Checked: app opens with its server stopped; a saved tap sends when the network returns (stubbed job). Not tried on a real phone.
- First-run help: three steps on the buyer, farmer and driver home pages, put away with "Got it" and remembered on that phone.

## 2026-12-08 · Web: saving the pickup and delivery spots, pilot numbers, review fixes

- "I am at the pickup/delivery place now: save it", with a confirmation; a position rougher than 500 m is refused. A distance can be unknown, and the card then says only that the driver is sharing.
- Reviewer desk, Numbers: orders, claims, deliveries, people and listings from /api/admin/summary.
- From an independent review: reports are never queued (they can move money); sign-out keeps unsent steps for the same login instead of deleting them; a sale taken away from a driver no longer shows from the saved copy; saved copies are tied to the login that made them.

## 2026-12-08 · Following the driver, call recordings, the price check

- Buyers and farmers see how far away the driver is (D-066); farm landmarks go to drivers only. Migration 0011.
- Call prompts are spoken line by line, with recording sheets and import (D-065).
- `GET /api/admin/summary`; repeated driver steps are harmless; the privacy notice is version 2026-12.2.
- Price check on WFP's file: no better than "last month", seasonal line no better than chance, data ends July 2023 (docs/PILOT.md).
- Web: terms draft, offline shell and queued driver steps, first-run help, pilot numbers, location screens.

## 2026-12-08 · Web: honest money line, phone-width pass

- Footers and the public record follow the payment mode (`payments` in /api/public/config): "simulated" only for mock.
- Listing, inspection and grading screens no longer have the grade read out twice.
- At 360px: reviewer tabs stand in two rows; the language row on public pages is one dropdown; the location-sharing pill no longer hides the end of a page or keyboard focus.
- An old driver position no longer says the driver "is sharing".
- Checked headless with made-up data, dark and keyboard. Not yet on a real phone.

## 2026-12-08 · Web: simulation sign-in, driver map, day-by-day prices

- In `npm run sim` the sign-in page lists the made-up people; the choice is kept per tab, with no Supabase and no passwords.
- Driver map with MapLibre on OpenFreeMap tiles (the approach CampusLink uses), repainted light and dark. Loaded only when asked; a map that cannot load never takes the page down.
- Location sharing switches on at "Goods loaded", survives a reload, and ends at arrival; the driver can switch it off and the others are told.
- Reviewer Trips tab: every delivery under way, on one map, with a call link.
- Prices: a day-by-day board with the change since the previous recorded day.
- Looked at in the simulation: sign-in list, buyer map, Trips, price board. A whole trip tapped through by hand is still to do.

## 2026-12-08 · Web: the practice phone speaks and listens

- A call now has sound from the first line: text the server sends is read by the browser, recordings play through one element unlocked by the tap (mobile browsers refuse it otherwise).
- After a spoken question the microphone opens by itself and closes when the speaker stops. A one-key answer is sent as it is pressed. "Call the voice line" sits under the handset.
- Tried in desktop Chrome with a stand-in microphone: join and list maize in Twi, start to finish. Not yet on a real phone.
