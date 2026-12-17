# Findings register

Audit of F2M at `4897791`, branch `audit/2026-12-17`, started 2026-12-17.

**Status values:** suspected (reported, not yet checked a second time) · confirmed (reproduced, or traced a second time independently) · fixed (change committed) · verified (fix committed and its test and the full suite pass) · needs decision · won't fix.

**Severity:** Critical = full compromise, admin takeover, or major data loss or exposure. High = serious security or reliability impact. Medium = a real weakness under specific conditions. Low = minor.

**Prefixes:** ACC access control · AUTH authentication and staff routes · MON money · FLOW trade workflow · PHN phone channels · INP input handling · PRIV personal data · WEB web client and API contract · REL sweep and reliability · CFG secrets, configuration, deploy, dependencies · K known before this audit.

## Summary

| ID | Severity | Status | Title |
| --- | --- | --- | --- |
| K1 | High | needs decision | The phone simulator is on by default and on the hosted site |
| K2 | High | needs decision | Sign-up is open and phone numbers are not verified |
| CFG-1 | Medium | fixed (7cdce03; rule traced, Docker not installed here) | `.dockerignore` lets `.env.*` files, including production secrets, into the Docker image |
| CFG-2 | Medium | confirmed | Buyer and inspector photos are uploaded at full size and cannot pass the host's 4.5 MB request limit |
| CFG-3 | Low | needs decision | Four deploy files describe a retired setup and ship with the simulator on |
| CFG-4 | Low | fixed (5a9a296) | `supabase/README.md` says the service-role key is never needed; the code requires it |
| CFG-5 | Low | confirmed | On Vercel the two tester pages bypass the simulator switch and the security headers |
| CFG-6 | Low | confirmed | No linter and no CI: nothing checks a push before it deploys |
| CFG-7 | Low | fixed (d027b74) | `semver` 7.8.5 has a published advisory (production dependency) |
| CFG-8 | Low | won't fix | `esbuild` advisory reached only through `drizzle-kit` development tooling |
| CFG-9 | Low | needs decision | Ten empty `pg_*` folders in the repository root |
| CFG-10 | Low | confirmed | `CARRIER_WEBHOOK_TOKEN` has no minimum length |
| FLOW-1 | High | verified in part (cf43b01: stand-in grade refused when money is real); first-REJECT rule needs decision | The buyer alone controls grading, and a first REJECT refunds the order at once with no step for the farmer (same as ACC-1) |
| FLOW-2 | Medium | confirmed | On USSD, key 1 can accept a changed offer when the farmer meant to withdraw her own |
| FLOW-3 | Low | fixed (1f1429c) | A driver can load an order that was cancelled and refunded moments earlier |
| FLOW-4 | Medium | confirmed | A transport job with a driver is never closed when the order is collected without that driver |
| FLOW-5 | Medium | confirmed | USSD "My lots" reaches only the newest order on a listing sold in parts |
| FLOW-6 | Medium | confirmed (partly) | Three order states have no clock and no move the farmer can make |
| FLOW-7 | Medium | confirmed | Any farmer can take a buyer's request off the market with one offer at any price, repeatedly |
| FLOW-8 | Low | suspected | The no-show rule stops for good on the driver's own "at pickup" tap or any open inspection request |
| FLOW-9 | Medium | fixed (2c42e23) | An offer on a request can be accepted after the request's delivery window has closed |
| FLOW-10 | Low | suspected | Every refunded order counts as the farmer's default in match ranking, whoever caused it |
| ACC-1 | Medium | see FLOW-1 | Duplicate of FLOW-1 (reported independently by a second auditor) |
| ACC-2 | Medium | confirmed | Any buyer can work out the exact position of a pinned farm from request distances |
| ACC-3 | Low | confirmed (narrower) | A driver whose job was cancelled can still open the deal page and read both phone numbers |
| ACC-4 | Low | suspected | Two checks answer, and one acts, before the caller is shown to own the record |
| AUTH-1 | High | verified (5cfdf23); token rotation needs the owner | The carrier secret is handed to anonymous callers while the simulator is on |
| AUTH-2 | Low | suspected | A reviewer's claim decision sent without `deduction` is recorded as "deduct nothing", finally |
| AUTH-3 | Low | see CFG-10 | Duplicate of CFG-10 (carrier token has no minimum length) |
| AUTH-4 | Low | suspected | Completing an account deletion leaves the same person's inspector appointment, name and number |
| AUTH-5 | Medium | fixed (875ab74) | A failure to fetch Supabase's signing keys is answered as "not signed in" and logged nowhere |
| AUTH-6 | Low | fixed (d33a0dd) | The price feed's token check throws on a same-length non-ASCII header and answers 500 |
| AUTH-7 | Low | see CFG-5 | Duplicate of CFG-5, plus: the tester-page block can be passed with a percent-encoded address |
| AUTH-8 | Low | needs decision | A login holding a reporter's number is linked when staff appoint by phone (known; follows from K2) |
| INP-1 | High | verified (f1fb99e, 986ccf8) | One buyer request with a huge base price stops matching for everyone and makes every new listing report failure |
| INP-2 | Medium | verified (cf43b01) | The stand-in grader can cancel and refund a real order, and stays active with manual payments (related to FLOW-1) |
| INP-3 | Medium | fixed in part (f1bb4dd: control characters; name validation recommended) | Web sign-up names are free text, so a buyer or driver can put their own sentences into F2M's SMS, voice calls and USSD screens |
| INP-4 | Low | suspected | The grading model's free text is copied, unbounded, into the farmer's SMS and voice call |
| INP-5 | Low | confirmed | With the simulator off, the voice webhook fetches whatever "recording" address it is given |
| INP-6 | Low | suspected | `scrubPii` misses the common ways a Ghanaian number is written |
| INP-7 | Low | suspected | A price feed can name itself after a reserved dataset |
| INP-8 | Low | suspected | A future-dated row in a downloaded price file is stored and hides that source's older figures |

| REL-1 | Medium | confirmed | A delivered job whose payout row was never written is never paid |
| REL-2 | Medium | confirmed (partly) | An SMS the carrier refuses or times out on is marked failed for good, and nothing reports it |
| REL-3 | Low | confirmed (partly) | A slow sweep pass has no deadline, and its lease outlives the function that holds it |
| REL-4 | Low | confirmed (partly; demo only) | The simulator's test clock is written into the real schedule and the risk-flag purge, and runs outside the sweep lease |
| REL-5 | Low | suspected | What follows a commit runs once, in memory, so a stop there loses the farmer's notice and the advance |
| REL-6 | Low | fixed (8953dfd) | The fast sweep lane stops at its first failing step |
| REL-7 | Low | suspected | Six outbound requests have no time limit |
| REL-8 | Low | suspected | Account deletion can leave a recording in the public bucket and transcripts in `settings` |
| REL-9 | Low | suspected | Three background failures leave no trace |

| PHN-1 | High | see AUTH-1 | Duplicate of AUTH-1 (reported independently by a second auditor) |
| PHN-2 | Medium | see INP-3 | Duplicate of INP-3 (reported independently by a second auditor) |
| PHN-3 | Medium | needs decision (D15; fix reverted) | Nothing caps the texts and calls a buyer can make F2M send to a farmer, and calls are placed for offers already closed |
| PHN-4 | Medium | confirmed | On the listing line a spoken price is applied to a live listing at once, with no read-back |
| PHN-5 | Low | suspected | On the listing line the key that opens an offer is the same key that accepts it |
| PHN-6 | Low | suspected | A "one moment" hold drops the one-off message that says what just happened |
| PHN-7 | Low | suspected | The driver PIN is asked for and stored but never checked |
| PHN-8 | Low | see INP-5 | Duplicate of INP-5 |
| MON-1 | Medium | fixed (9f63b24) | After a switch from mock to manual payments, orders funded with simulated money produce real "send" tasks |
| MON-2 | High | see FLOW-1 | Duplicate of FLOW-1 and INP-2 (fourth independent report of the grading problem) |
| MON-3 | Medium | confirmed (driver fee); advance part Low | Duplicate of REL-1, plus: a farmer's advance cut off after grading is never sent (REL-5) |
| MON-4 | Medium | confirmed | Duplicate of FLOW-4, plus: an order whose driver never taps "arrived" has no receipt clock |
| MON-5 | Medium | confirmed (partly) | Duplicate of FLOW-6 for `DISPUTED`, plus: on a fixed-price order a dispute can only cost the farmer |
| MON-6 | Low | suspected | Manual rail: money that arrives after the app has given up cannot be recorded; reviewer inputs with no guard |
| MON-7 | Low | suspected | Manual rail: a cancelled order keeps asking the buyer to pay; combined-order parts expire on a timer |
| MON-8 | Low | needs decision | Reviewing a transport claim always releases the driver's whole fee |
| MON-9 | Low | suspected | Driver payouts are created by check-then-insert with no lock |
| PRIV-1 | Medium | see ACC-2 | Duplicate of ACC-2 (reported independently by a second auditor) |
| PRIV-2 | Low | confirmed (partly) | A completed deletion leaves the person's name, phone, photos and recordings in places the documents say are cleared |
| PRIV-3 | Low | suspected | The public trace page shows every order's event history on a lot |
| PRIV-4 | Low | suspected | Group invitations tell any farmer login whether a phone number is a registered farmer |
| PRIV-5 | Low | suspected | A failed database query is logged with its full parameter values |
| PRIV-6 | Low | suspected | Abandoned phone sessions and call records keep personal data with no time limit |
| PRIV-7 | Low | suspected | The buyer's transport route returns the driver's phone in every job state |
| PRIV-8 | Low | suspected | The data copy leaves out several kinds of data F2M holds about the person |
| WEB-1 | High | verified (a4fee6f) | `/probe.html` runs any script passed in its `path` parameter on the web app's own origin |
| WEB-2 | Medium | suspected | "Log out" with no signal and an expired token leaves the login on the device |
| WEB-3 | Medium | suspected | A login the server could not verify for a moment is answered 401 and treated as gone (server half is AUTH-5) |
| WEB-4 | Medium | confirmed | Posting a buyer request has no duplicate protection |
| WEB-5 | Low | suspected | The sign-in library accepts a login from the page address |
| WEB-6 | Low | suspected | The automatic sign-out path keeps the previous person's cached screens |
| WEB-7 | Low | fixed (dfc5304; Vercel's acceptance of the pattern not assessed) | The header rules skip every path that merely starts with `ussd`, `ivr-tester` or `health` |
| WEB-8 | Low | suspected | Pool Builder reads only the first 60 lots on the market |
| WEB-9 | Low | fixed (18209c7) | Buyer alerts are sent without `templateKey`, so the "Owed back to you" mark never shows |

All nine area reports are in (ACC, FLOW, AUTH, INP, REL, PHN, MON, PRIV, WEB). A row marked "suspected" is one auditor's reading of the code. Second-pass results change the row's status and are recorded in the "Verification" section at the end of this file.

---

## Known before this audit

### K1: The phone simulator is on by default and on the hosted site
- **Severity:** High. Anyone who can reach the server can act as any phone number on USSD and voice and can read any number's text messages, which defeats every identity check for phone users.
- **Status:** needs decision (recorded owner decision for the demo; `docs/plans/overnight-backend.md`, decision 1).
- **Location:** `packages/core/src/config.ts:159` (`SIMULATOR_ENABLED` defaults to `'true'`), `packages/core/src/domain/carrier.ts:21`, `apps/server/src/buildServer.ts` (registers `/api/dev/*` when on), `fly.toml`, `render.yaml`.
- **Evidence:** `carrierRequestAllowed` returns `true` before looking at the token when the simulator is on. `/api/dev/sms?phone=` and `/api/dev/voice-calls?phone=` have no guard.
- **How to trigger:** `POST /ussd` with any `phoneNumber`; `GET /api/dev/sms?phone=<number>`.
- **Root cause:** the switch fails open: an unset variable means "on". `configWarnings` only logs a warning when the simulator is on together with a live carrier or manual payments.
- **Fix (not applied, owner's call):** keep it on for the demo, but make the server refuse to start when `SIMULATOR_ENABLED=true` is combined with `PAYMENT_PROVIDER=manual` or a live carrier, and default to `false` when `NODE_ENV=production` unless set.

### K2: Sign-up is open and phone numbers are not verified
- **Severity:** High. The first web login to claim a number is linked to the farmer, buyer or driver record that already holds it, so a farmer who registered by USSD can have her account taken by anyone who knows her number.
- **Status:** needs decision (recorded owner decision D-062; `supabase/README.md`).
- **Location:** `packages/core/src/domain/accounts.ts:47-70`, `supabase/README.md`, `supabase/migrations/0001_invite_only_signup.sql`.
- **Evidence:** `registerAccount` looks up `getFarmerByPhone(phone)` with the token's phone and links the existing row. Supabase has "Confirm phone" off because no SMS sender exists yet.
- **How to trigger:** sign up on the web with another person's number and choose the role that number already has.
- **Root cause:** no SMS route exists to prove a number.
- **Fix (not applied, owner's call):** turn the invite-only hook back on (sections 1, 2 and 4 of `supabase/README.md`) before any real user, or enable SMS confirmation once a sender ID is approved.

---

## CFG: secrets, configuration, deploy, dependencies

Checked and found nothing:
- **Secrets in git.** `git log --all -p` over all 94 commits and all 723 tracked files, matched against 14 secret patterns, values never printed. No secret found. `.env` and `.env.vercel-server` are ignored and were never committed.
- **Destructive scripts.** `db:reset` exits when `DATABASE_URL` is set (`packages/core/src/db/reset.ts:6`). `npm run demo` and `npm run sim` blank `DATABASE_URL` before loading anything.
- **Tests and the real database.** `packages/core/src/testing/setup.ts` sets `DATABASE_URL=''` and pins every provider to its mock before the configuration loads.
- **Browser bundle.** Vite exposes only `VITE_*` variables; the two used are the Supabase URL and the publishable key, both public by design.
- **Cron and feed endpoints.** Both compare their token in constant time and answer 404 when no token is configured.

### CFG-1: `.dockerignore` lets `.env.*` files into the Docker image
- **Severity:** Medium. It needs someone to build the root `Dockerfile` from a folder that holds such a file, but that is exactly what `fly deploy` does, and the file here holds the production database URL and service-role key.
- **Status:** confirmed by rule trace (Docker is not installed on this machine, so no image was built).
- **Location:** `.dockerignore:2`, `Dockerfile:27` (`COPY . .`) and `Dockerfile:55` (`COPY --from=build /app /app`).
- **Evidence:** `.dockerignore` lists `.env` and `_env.crash`. Docker matches patterns with Go's `filepath.Match`, so `.env` matches only that exact name ([Docker build context docs](https://docs.docker.com/build/concepts/context/)). The working folder contains `.env.vercel-server` with the keys `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `CARRIER_WEBHOOK_TOKEN`. `.gitignore` does cover `.env.*`; `.dockerignore` does not.
- **How to trigger:** `docker build .` or `fly deploy` from the repository root. The file lands in `/app/.env.vercel-server` in both image stages and in the registry.
- **Root cause:** the ignore file was written when only `.env` existed.
- **Fix:** add `.env.*` and `!.env.example` to `.dockerignore`. `Dockerfile.server` copies only named folders and is not affected.

### CFG-2: Buyer and inspector photos are uploaded at full size
- **Severity:** Medium. Photo evidence for a delivery claim and for an inspector's report is a core step, and a typical phone photo is larger than the host accepts.
- **Status:** suspected (code traced; the host limit is from Vercel's documentation, not tested against the live site).
- **Location:** `apps/web/src/pages/ContractDetail.tsx:689-690`, `apps/web/src/pages/Inspector.tsx:348-349` (raw `file` appended); compare `apps/web/src/pages/FarmerDashboard.tsx:136-158` (`lightenPhoto`). Server limit: `apps/server/src/buildServer.ts` (`fileSize: 15 * 1024 * 1024`).
- **Evidence:** only the farmer's listing photos go through `lightenPhoto` (1280 px, JPEG 0.8). Vercel Functions accept request bodies up to 4.5 MB by default and answer `413 FUNCTION_PAYLOAD_TOO_LARGE` above that ([Vercel Functions limits](https://vercel.com/docs/functions/limitations)). The server's own limit of 15 MB is never reached on the hosted site.
- **How to trigger:** on the hosted site, as a buyer, attach a camera photo over 4.5 MB to an order.
- **Root cause:** the shrink step lives inside one page instead of the shared upload path.
- **Fix:** move `lightenPhoto` to a shared module and use it for all three uploads.

### CFG-3: Four deploy files describe a retired setup
- **Severity:** Low.
- **Status:** needs decision (the fix is deleting or rewriting files).
- **Location:** `Dockerfile`, `Dockerfile.server`, `fly.toml`, `render.yaml`.
- **Evidence:** comments say "USSD sessions live in SQLite on disk" and "better-sqlite3"; the database has been Postgres since commit `a98e714`. `fly.toml` and `render.yaml` set `SIMULATOR_ENABLED=true` and `I18N_DRAFT_LOCALES_LIVE=true`.
- **How to trigger:** deploy with either file as written: a public server with the simulator on and unreviewed translations live.
- **Root cause:** the hosting moved to Vercel and Supabase; these files were left.
- **Fix:** delete them, or update the comments and set both switches to the safe value.

### CFG-4: `supabase/README.md` contradicts the code about the service-role key
- **Severity:** Low.
- **Status:** confirmed.
- **Location:** `supabase/README.md` ("Never put the `service_role` / secret key in this project. Nothing in F2M needs it"), `packages/core/src/config.ts:206`, `packages/core/src/storage/index.ts:55-70`.
- **Evidence:** `STORAGE_PROVIDER=supabase` fails at boot without `SUPABASE_SERVICE_ROLE_KEY`, and `docs/HOSTING.md` tells the operator to set it.
- **Root cause:** the README predates Supabase Storage.
- **Fix:** correct the paragraph: the key is needed on the server only, for media uploads, and must never be given a `VITE_` name.

### CFG-5: On Vercel the tester pages bypass the simulator switch and the security headers
- **Severity:** Low. With the simulator off the pages still load but every call they make is refused, so nothing is exposed; they are simply served without `X-Frame-Options`, `nosniff` and the rest.
- **Status:** confirmed by rule trace (not tested against the live site).
- **Location:** `apps/server/vercel.json` (`outputDirectory: "public"`, catch-all rewrite), `apps/server/public/ussd-tester.html`, `ivr-tester.html`, `apps/server/src/buildServer.ts` (the `onRequest` hooks), `apps/web/vercel.json` (header rule excludes `ussd` and `ivr-tester`).
- **Evidence:** Vercel serves files from the output directory before applying rewrites ([Vercel rewrites](https://vercel.com/docs/routing/rewrites): "precedence is given to the filesystem prior to rewrites being applied"). The two pages therefore never reach Fastify, where both the 404-when-off hook and the header hook live.
- **Root cause:** the gate and headers are in application code; the host serves these two files itself.
- **Fix:** add a `headers` block for static files to `apps/server/vercel.json`. Removing the pages when the simulator is off would need a build-time step.

### CFG-6: No linter and no CI
- **Severity:** Low.
- **Status:** confirmed.
- **Location:** `package.json` (no lint script), repository root (no `.github/`, no other CI file).
- **Evidence:** a push to `main` deploys both Vercel projects; nothing runs `npm run check` or `npm test` first.
- **Fix (recommendation, not applied):** a CI job that runs the type check and tests on every push, and a linter with the TypeScript "no floating promises" rule, which would catch unawaited calls in money code.

### CFG-7: `semver` 7.8.5 advisory
- **Severity:** Low. The advisory is a slow regular expression when parsing version ranges; here `semver` only ever parses version strings from package metadata (`sharp`, `fastify`), never user input.
- **Status:** confirmed (`npm audit --omit=dev`).
- **Location:** `package-lock.json`.
- **Evidence:** GHSA-rfgr-cjwv-66j6, `semver 7.0.0 – 7.8.5`.
- **Fix:** `npm audit fix` (changes `semver` to 7.8.6, lockfile only).

### CFG-8: `esbuild` advisory through `drizzle-kit`
- **Severity:** Low.
- **Status:** won't fix. The vulnerable copy (`esbuild <=0.24.2`, GHSA-67mh-4wv8-2f99) is a dependency of `drizzle-kit`'s loader, used only to generate migrations on a developer machine; its development server is never started. The only offered fix downgrades `drizzle-kit` to 0.18.1.

### CFG-9: Ten empty `pg_*` folders in the repository root
- **Severity:** Low (clutter only; untracked and empty).
- **Status:** needs decision (the fix deletes folders).
- **Location:** repository root: `pg_commit_ts`, `pg_dynshmem`, `pg_notify`, `pg_replslot`, `pg_serial`, `pg_snapshots`, `pg_stat`, `pg_stat_tmp`, `pg_tblspc`, `pg_twophase`.
- **Evidence:** all created 2026-11-15 10:35, the day the database moved to Postgres; a full test run does not recreate them.
- **Fix:** delete them.

### CFG-10: `CARRIER_WEBHOOK_TOKEN` has no minimum length
- **Severity:** Low.
- **Status:** confirmed.
- **Location:** `packages/core/src/config.ts:163` (`z.string().optional()`), compared with `CRON_SECRET` and `PRICE_INGEST_TOKEN`, which require 16 characters.
- **Evidence:** this token is the only thing that stops a stranger posting to `/ussd` and `/voice/*` once the simulator is off.
- **Fix (recommendation, not applied):** require at least 16 characters. Not applied because a shorter token already set on the host would stop the server starting; the host's settings are not visible from here.

---

## FLOW: trade workflow, excluding money

Reported by the FLOW auditor (read-only; every finding is from reading the code path it names, nothing was run). "Pilot configuration" below means `SIMULATOR_ENABLED=false`, `CARRIER_WEBHOOK_TOKEN` set, `PAYMENT_PROVIDER=manual`. The auditor states that all ten hold in the pilot configuration.

Checked and found nothing:
- **Consent.** The only non-test `insert(contracts)` is in `acceptProposal` (`packages/core/src/domain/offers.ts:873`). Every caller passes the farmer's own authenticated id (web, USSD, voice) or is the buyer accepting on the buyer's turn. The engine and group representatives only open threads with the turn set to the farmer; `putForward` uses the buyer's own price (`groups.ts:454-507`).
- **`/api/engine/simulate-accept`** answers 403 unless payments are mock and the simulator is on (`apps/server/src/routes/api/engine.ts:263-265`).
- **Two buyers on one listing.** The listing is reduced by one conditional UPDATE (`offers.ts:893-898`); the loser gets `NOT_ENOUGH_LEFT` and rolls back.
- **Two farmers on one request; accept against withdraw.** `holdDemandKg`, `acceptProposal` and `withdrawDemand` all lock the request row (`offers.ts:364`, `:804`, `:964`).
- **Accept against expiry, withdraw or reject.** Accept updates only while `status='open'` with the same units and price (`offers.ts:811-816`).
- **Double taps.** Row lock in `placeBid`; re-check inside the hold transaction (`offers.ts:544-548`).
- **Listing edited while an offer is open.** `updateLot` locks the row and keeps sold kilos (`lots.ts:289-302`); accept re-checks quantity.
- **Two drivers on one job; any double state move.** Conditional update on the state just read (`deliveryJobMachine.ts:121`, `contractMachine.ts:190`).
- **Two grade requests at once.** The second fails the conditional transition; at most two finished gradings; no dispute after an inspector's grade.
- **Combined orders.** The buyer's confirmation checks parts and total against what was shown, runs as one transaction, and pickup is refused while a part is unpaid (`contractMachine.ts:150-155`).
- **Units and rounding.** `convertToKg` rounds to 0.1 kg and refuses zero (`registries.ts:90-96`); whole units neither vanish nor oversell.
- **Inspections.** One open request per order (advisory lock, `inspections.ts:153`), independence check (`:198-214`), bounded hold on the AI grade (`inspectionHold.ts:43-44`), admin-only assign and cancel.
- **Ratings and verification.** Party check, finished orders only, unique index; verification only behind the admin guard.
- **Driver location.** Own job only, only while the job is funded or loaded, cleared on any other move, purged after 6 hours.
- **Earlier fixes.** Double-tap bid, lapsed listings in matching (`matching.ts:133`), zero-kilo listings, missed-pickup grace counted from payment (`paymentFlow.ts:676`): all present as described.
- **Time.** Every clock is a millisecond timestamp compared with `Date.now()`; no day-boundary logic outside message formatting.

Could not assess: anything needing execution (each race is from reading; transaction-against-transaction races need two server instances, FLOW-2 and FLOW-3 do not); the web screens for the stuck states; how the real grading model responds to misleading photos; USSD `requests.ts`, `driver.ts`, `sell.ts` and voice `line.ts`, `listing.ts`, `claim.ts` were checked only at their calls into the domain functions.

### FLOW-1 (same as ACC-1): The buyer alone controls grading, and a first REJECT refunds at once
- **Severity:** High (FLOW auditor) or Medium (ACC auditor); to be settled at verification. Reasoning for High: a buyer acting alone can turn a paid order into a full refund after the produce has been collected, and the farmer has no step to contest it. Reasoning for Medium: on the pilot's manual rail a reviewer still sends the refund by hand.
- **Status:** suspected (two auditors reported it independently; not yet checked by a third pass).
- **Location:** `apps/server/src/routes/api/contracts.ts:170-181` (photos), `:201-206` (confirm pickup), `:219-230` (grade), all buyer-only; `packages/core/src/state/contractMachine.ts:30` (`'FUNDS_HELD>PICKUP_CONFIRMED': { actors: ['farmer', 'buyer', 'system'] }`), `:231`, `:234-245`; `packages/core/src/domain/gradingFlow.ts:60-69`, `:101`, `:140-147`, `:154-182`, `:258`, `:266-270`; `packages/core/src/domain/photos.ts:12`, `:42-78`, `:143-157`; `packages/core/src/domain/inspectionHold.ts:41-47`; `packages/core/src/domain/inspections.ts:39`; `packages/core/src/providers/grading/mockProvider.ts:16-24`; `packages/core/src/providers/grading/index.ts:25-38`; `packages/core/src/domain/matching.ts:41-48`.
- **Evidence:** `if (result.gradeBand === 'REJECT') await refundHold(contractId, { reason: 'grade_reject', attempt });` runs in the same transaction as the move to `GRADED`, so the order lands in `CANCELLED_REFUNDED`. The farmer's dispute exists only from `GRADED` (`if (contract.state !== 'GRADED')`). Grading waits for an inspector only when F2M has already assigned one. The stand-in grader's band is the first byte of a SHA-256 over the stored photo bytes (`.update(req.images.map((i) => i.base64).join(''))`); 13 of 256 values give REJECT; the upload answer returns each stored file's URL and there is no cap on photos per order. When the real grader errors, `gradeWithFallback` applies the same hash grade (`new MockGradingProvider(0.4)`).
- **How to trigger:** buyer B has order C in `FUNDS_HELD`. (1) `POST /api/contracts/C/confirm-pickup` (no farmer or driver takes part). (2) `POST /api/contracts/C/photos`. (3) With `GRADING_PROVIDER=mock` (the default): fetch the stored files, compute the hash, add photos until the first byte is 243 or more (about 20 uploads on average). With `hf`: upload a photo of spoiled produce. (4) `POST /api/contracts/C/grade`. The order is refunded and closed, the farmer gets `sms.rejected`, the kilos go back on her listing, and the refund counts against her ranking (FLOW-10). The same control applies to the farmer's one re-grade: photos can be added in `DISPUTED` and only the buyer's route starts the re-grade.
- **Root cause:** a first-grade REJECT is final and refunds at once, while every input to it (pickup confirmation, evidence, timing) can come from the buyer alone; the stand-in grade is a function of bytes the uploader can read.
- **Fix (proposed):** smallest: refuse to grade when the only pickup confirmation is the buyer's own. Better: do not refund a first automated REJECT in the same step; hold it for the farmer's dispute window or an inspection. Separately: never let the fallback or stand-in grader return REJECT when payments are not mock.
- **Already known?** Partly. Recorded: the buyer uploads photos and starts the grade (`docs/DECISIONS.md:111-117`, D-014), REJECT refunds in full (`:443`, `:519`), the default grade does not come from the photo (`docs/OVERVIEW.md:700`). Not recorded: the buyer confirming pickup alone (D-014 says the farmer's confirmation is required), a first REJECT having no farmer answer, the stand-in grade being choosable, the fallback's random REJECT.

### FLOW-2: On USSD, key 1 means "withdraw my offer" or "accept" depending on whose turn it is when the key arrives
- **Severity:** Medium.
- **Status:** suspected.
- **Location:** `apps/server/src/ussd/screens/offers.ts:126-141` (screen drawn from the turn), `:143-164` (key read against the turn at that later moment); `packages/core/src/i18n/catalogs/en.json:249`, `:422`; `apps/server/src/ussd/machine.ts:190`; `packages/core/src/domain/offers.ts:793-794`, `:811-816`.
- **Evidence:** `if (offer.turn === 'farmer') { if (input === '1') {` … `acceptOfferThread(offerId, 'farmer', ctx.farmer.id, 'ussd')`, and `} else if (input === '1') { await withdrawOffer(offerId, 'farmer', ctx.farmer.id, 'ussd');`. Catalog: `"ussd.offer.accept": "1. Accept"`, `"ussd.offer.withdraw": "1. Withdraw my offer"`.
- **How to trigger:** (1) The farmer proposed 10 bags at GHS 500; it is the buyer's turn. She opens the thread and sees "1. Withdraw my offer". (2) Before she presses a key the buyer counters at GHS 300; the turn is now hers. (3) She presses 1. The handler reads the offer afresh, sees her turn, and accepts: an order exists at GHS 300. She cannot cancel an order.
- **Root cause:** the screen's meaning is chosen at render and the action at input, from two separate reads; the accept call carries nothing saying which proposal the person saw.
- **Fix (proposed):** save the turn, units and price shown in `ctx.data` at render; in `handleInput`, if any differs from the fresh offer, redraw the screen instead of acting.

### FLOW-3: A driver can load an order that was cancelled and refunded moments earlier
- **Severity:** Medium.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/logistics.ts:598-607`, `:947-959`; `packages/core/src/domain/combined.ts:269-272`; `packages/core/src/domain/paymentFlow.ts:661-680`; `apps/server/src/jobs/sweep.ts:80-82`.
- **Evidence:** `const picked = await transitionJob(jobId, 'PICKED_UP', { type: 'driver', id: driverId });` then `if (contract?.state === 'FUNDS_HELD') {` (any other order state, including cancelled, passes silently). `cancelStaleJobs` selects only `['REQUESTED', 'NO_DRIVER', 'ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD']`, so a `PICKED_UP` job is never cancelled.
- **How to trigger:** (a) Missed pickup: the sweep's `refundMissedPickups` moves the order to `CANCELLED_REFUNDED` while the job is still `FUNDS_HELD`; the late driver sends `POST /api/jobs/:id/pickup` before `cancelStaleJobs` runs two steps later. (b) Combined order: part P1 is paid and its driver is at the farm; pickup is refused while part P2 is unpaid; P2's payment is given up and P1 is refunded; the driver tries again before the next pass and now succeeds. Result in both: the farmer is texted "collected", the buyer already has the produce money back, the listing shows the kilos again, the trip can run to delivery with the driver paid, and no live order remains through which the farmer is paid.
- **Root cause:** `confirmJobPickup` treats "order not `FUNDS_HELD`" as "already confirmed", never as "dead"; refunds do not cancel the job in the same transaction.
- **Fix (proposed):** inside the existing transaction in `confirmJobPickup`, throw when the order is `CANCELLED`, `CANCELLED_REFUNDED`, `DECLINED` or `EXPIRED`; the throw rolls the job move back.

### FLOW-4: A transport job that has a driver is never closed when the order is collected without that driver
- **Severity:** Medium.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/gradingFlow.ts:25-27`, `:305-308`; `apps/server/src/ussd/screens/lots.ts:208-211`; `packages/core/src/domain/logistics.ts:49`, `:227-240`, `:693-701`, `:994-996`, `:1003`, `:1035`, `:1098`, `:1194`; `packages/core/src/domain/settlement.ts:349-357`, `:693`.
- **Evidence:** `if (!(await awaitingCollection(job.contractId)) || (await heldForPayment(job.contractId))) return;` and `if (c.gradedAt !== null && now - c.gradedAt >= windowMs && !await liveTransport(c.id))`.
- **How to trigger:** order and job are both `FUNDS_HELD` (driver accepted, fee held). The driver is late; the farmer (prompted by the sweep's text) or the buyer confirms pickup. The order is `PICKUP_CONFIRMED`; the job stays `FUNDS_HELD`. From then on: the no-show rule skips the job; the driver's release and the buyer's cancel are both refused; the driver counts as busy and is offered no other job; the fee stays held; after grading the order stays `GRADED` because the receipt clock never starts, so the farmer's balance never goes out. The only exits are false ones (the driver taps "picked up" then "arrived" for a trip he did not make, or the buyer calls `POST /api/jobs/:id/deliver`, which completes the order but leaves the job and fee held).
- **Root cause:** "collected some other way" is handled only for jobs still looking for a driver (`closeUnneededJob`, states `REQUESTED` and `NO_DRIVER`).
- **Fix (proposed):** a sweep rule that closes a job in `ASSIGNED` or `FUNDS_HELD` (fee back, driver freed) once its order has left `FUNDS_HELD` and the driver has not loaded within a set time.
- **Already known?** Partly: `docs/plans/overnight-backend.md:31`, `:135` records the farmer confirming pickup alone. The stuck job, driver and fee, and the order stopping at `GRADED`, are not recorded.

### FLOW-5: USSD "My lots" reaches only the newest order on a listing sold in parts
- **Severity:** Medium.
- **Status:** suspected.
- **Location:** `apps/server/src/ussd/screens/lots.ts:87-89`, `:96-101`, `:176-178`, `:186-196`, `:208-211`, `:221-240`; `packages/core/src/domain/contracts.ts:30-32` (newest first); `packages/core/src/i18n/catalogs/en.json:220`.
- **Evidence:** `return (await listContractsForLot(lotId)).find((c) => ['FUNDS_HELD', 'PICKUP_CONFIRMED', ...].includes(c.state));` and the order line shows the listing's total kilos, not the order's.
- **How to trigger:** a listing with two orders in flight, buyer X's (older) and buyer Y's (newer), both `FUNDS_HELD`. X collects. The farmer opens the listing, sees one line and "1. Confirm pickup done", and presses 1: Y's order moves to `PICKUP_CONFIRMED`. X's order cannot be reached from her phone at all; if X does not confirm, the missed-pickup rule later refunds X in full. The older order's grade and claim cannot be answered on USSD, and while any order is in flight the listing's own options are hidden.
- **Root cause:** `activeContract` returns one order per listing; the screen predates listings sold in parts.
- **Fix (proposed):** when a listing has more than one order in flight, list them (buyer, kilos, state) before the order screen and show the order's own kilos.

### FLOW-6: Three order states have no clock and no move the farmer can make
- **Severity:** Medium.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/deals.ts:161-164`, `:171`; `packages/core/src/domain/settlement.ts:680-709`; `apps/server/src/jobs/sweep.ts:77-88`; `packages/core/src/domain/gradingFlow.ts:60-66`, `:140-147`; `packages/core/src/domain/photos.ts:12`.
- **Evidence:** `return { actor: 'buyer', action: contract.state === 'DISPUTED' ? 'regrade' : 'grade', dueAt: null };` and no sweep step reads these states.
- **How to trigger:** (a) `PICKUP_CONFIRMED`: after a genuine pickup the buyer does not upload photos or press grade; the farmer has been paid nothing. (b) `DISPUTED`: the farmer disputes and the buyer does not re-grade. (c) `GRADED` with a job on the road: the driver never taps "arrived" and the buyer never confirms; the farmer has only the 30% advance. In each the money stays in escrow with no date on which that changes; the farmer's only step is to ask for an inspector, which needs F2M staff to assign one.
- **Root cause:** timers exist for `FUNDS_HELD`, `DELIVERED` and `CLAIMED`, but not for the states between them.
- **Fix (proposed):** a sweep clock on each: after N hours open a review case or send an inspector. This is a product rule (which side the clock favours), so it is likely a decision for the owner.
- **Already known?** Partly: same root as `docs/plans/overnight-backend.md:31`, `:135`, recorded from the buyer's side only.

### FLOW-7: Any farmer can take a buyer's request off the market with one offer at any price, repeatedly
- **Severity:** Medium.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/offers.ts:295-297`, `:363-374`, `:513-537`; `packages/core/src/domain/demands.ts:134-147`; `packages/core/src/domain/matching.ts:108-111`; `apps/server/src/routes/api/offers.ts:151-156`.
- **Evidence:** `.set({ remainingKg: remaining, status: remaining <= 0 ? 'fulfilled' : 'partially_matched' })`; the only repeat check is one open offer per listing and request.
- **How to trigger:** a farmer with a listing of the same crop sends `POST /api/farmer/requests/:id/offers` for all the remaining kilos at any price. The request becomes "fulfilled": it leaves every other farmer's list and the engine stops bidding for it, for the offer's clock (24 h for grains) or until the buyer rejects. After a rejection she can offer again at once.
- **Root cause:** an open offer holds the request's kilos outright, and nothing limits repeat offers or their price.
- **Fix (proposed):** after the buyer rejects a farmer's offer on a request, refuse another from that farmer on that request.
- **Already known?** Partly: the hold is D-051 (`docs/DECISIONS.md:441`). Deliberate, repeatable use by one farmer is not recorded.

### FLOW-8: The no-show rule stops for good on the driver's own "at pickup" tap, or on any open inspection request
- **Severity:** Low.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/logistics.ts:640-666`, `:1148`, `:1195-1200`; `packages/core/src/domain/inspectionHold.ts:9`, `:43`.
- **Evidence:** `if (arrived || (await openInspection(job.contractId))) return;`
- **How to trigger:** a driver accepts a job and sends `POST /api/jobs/:id/at-pickup` without going (no position is checked). `releaseNoShows` then returns early every pass. Second route: either side asks for an inspector and F2M never assigns one; the request has no expiry and suspends the rule the same way.
- **Root cause:** both exemptions are unbounded.
- **Fix (proposed):** honour the "at pickup" report for a limited time only, and use `inspectionAhead` (assigned and not past due) instead of `openInspection`.

### FLOW-9: An offer on a request can be accepted after the request's delivery window has closed
- **Severity:** Low.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/offers.ts:262-271`, `:561`, `:603`, `:677`, `:803-808`; `packages/core/src/domain/matching.ts:205-213`.
- **Evidence:** `if (!request || request.status === 'cancelled' || request.status === 'expired') {` is the only request check in `acceptProposal`; `expireDemands` selects only `['open', 'partially_matched']`, so a "fulfilled" (fully held) request never expires.
- **How to trigger:** a buyer posts a request whose window ends tomorrow 08:00. The engine bids for the whole quantity, so the request is "fulfilled". At 15:00 a farmer accepts a bid still open on its 24 h clock: an order is made and payment is requested for a window that closed seven hours earlier.
- **Root cause:** plain request offers have neither the window cap (`combinedYesUntil`) nor the window check (`assertStillWanted`) that combined orders have.
- **Fix (proposed):** in `acceptProposal`, refuse when a request's `windowEnd` has passed, and cap `expiresAt` at `windowEnd` for threads on a request.

### FLOW-10: Every refunded order counts as the farmer's default in match ranking
- **Severity:** Low.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/matching.ts:31-34`, `:41-48`, `:71`; `packages/core/src/domain/paymentFlow.ts:102-104`, `:659`.
- **Evidence:** `defaulted: all.filter((c) => c.state === 'CANCELLED_REFUNDED' && c.reason !== COMBINED_SHORT).length,`
- **How to trigger:** any order ending `CANCELLED_REFUNDED`: the buyer never collected, the driver never came, or a REJECT on the buyer's photos. For a new farmer one such order drops the history term from 0.50 to 0.33.
- **Root cause:** `refundHold` stores the reason, but `farmerStats` ignores it.
- **Fix (proposed):** count only the reasons that are the farmer's doing. Stated as intended in a code comment (`paymentFlow.ts:659`), so this may be a decision for the owner.

### FLOW leads (lower confidence, not ranked)
- **FLOW-L1. Lost update on a request.** `contractMachine.ts:246-254` reads the request, then writes absolute kilos and status with no lock; a concurrent `holdDemandKg` can be lost. Needs two server instances.
- **FLOW-L2. Two sweep "expire" writes are too loose.** `offers.ts:729-734` closes on `status='open'` without `expiresAt < now`, so a counter written just before the sweep's write can be expired with a fresh clock; `logistics.ts:505` sets a job offer "expired" by id only and can overwrite "accepted" at the deadline.
- **FLOW-L3. `close()` then `releaseHeldDemand()`** (`offers.ts:729-737`) are two statements outside a transaction; a function stopped between them leaves the request "fulfilled" with phantom-held kilos.
- **FLOW-L4. `pinDealSpot`** (`tracking.ts:123-142`) lets a buyer whose request had no GPS save the delivery point any distance from the region centre the fee was quoted on, after the driver accepted; fee and distance are kept.
- **FLOW-L5. Zero dispute window with transport.** A grade that lands after the driver's "arrived" moves the order to `DELIVERED` at once (`gradingFlow.ts:202-206`, `logistics.ts:683`).

---

## ACC: access control on buyer, farmer and driver routes

Reported by the ACC auditor (read-only; nothing was run). The auditor traced all 107 routes in the 15 route files from guard to SQL and **found no route where a caller can read or change another person's record by naming its id in the path, body or query.**

Checked and found nothing:
- **Guards.** `roleGuard` (`apps/server/src/buildServer.ts:183-188`) sets `req.user` only after the token verifies and the account's role is allowed. Every route in the area carries exactly one guard, except the public crop advice, which returns no personal data.
- **Ownership, buyer routes.** `ownedContract` (`contracts.ts:74-80`) and a second `buyerId` comparison in `confirmReceipt`, `fileClaim` and `transitionContract`; `ownedOffer` then `loadForMove` and `assertTurn`; `demand.buyerId`; `job.buyerId`.
- **Ownership, farmer routes.** `lot.farmerId` (strict update schema); join on `contracts.farmerId` for claims; farmer check in `transitionContract`.
- **Ownership, driver routes.** SQL `driverId = caller` or `job.driverId` compared; accept and decline need a live dispatch offer row for this job and driver.
- **Groups (10 routes).** `representedBy` for representative actions; the caller's own membership row for answer and leave; a put-forward listing must be an active member's. The representative can ask a member, never commit their produce.
- **Inspectors.** `inspection.inspectorId` and status "assigned".
- **Mass assignment.** Every handler passes a zod-parsed object or sets the server-side id after the spread; body keys cannot override `buyerId`, `farmerId`, `lotId`, `contractId` or `channel`.
- **Secondary ids** (`memberId`, `demandId` plus `lotId` in group parts, `offerIds` in combined confirm, `preferredDriverId`, notification `ids`, engine `offerId`/`contractId`) are bound to the caller or the parent record.
- **Shared-role routes** pick the column from `req.user.kind`; none assumes one role.
- **Responses.** Whole-row answers return only the caller's own rows; the driver directory, deal view, offer view and group view use explicit field lists (no MoMo number, no PIN hash). No lot-event payload carries a phone, MoMo number, landmark or coordinates.
- **`/engine/simulate-accept`** refuses unless payments are mock and the simulator is on.
- **Live stream** sends topic names only, to the caller's own audience keys.
- **Earlier fixes** (`orderTrace` on both routes, the alert preview's phone rule) are present.

Could not assess: runtime behaviour (nothing executed); the byte-exact offline computation of the stand-in grade; which grader the pilot will use; what a reviewer sees before sending a REJECT refund on the manual rail; the USSD and voice callers of the same functions; listing and pickup photos served at unauthenticated URLs with random names (outside the area).

### ACC-1: duplicate of FLOW-1
Reported independently with the same path and the added detail of how the stand-in grade can be chosen. Merged into FLOW-1.

### ACC-2: Any buyer can work out the exact position of a pinned farm
- **Severity:** Medium.
- **Status:** suspected.
- **Location:** `apps/server/src/routes/api/demands.ts:33-34`, `:59-64`; `packages/core/src/domain/demands.ts:109-110`; `packages/core/src/domain/matchFit.ts:367-418` (lines 369, 390, 410-411); `packages/core/src/domain/matching.ts:63`, `:75`, `:184-185`; `packages/core/src/domain/tracking.ts:123-144` (line 139); `packages/core/src/domain/offers.ts:860-871`; `packages/core/src/domain/logistics.ts:124-125` (the protection quotes already have); `docs/DECISIONS.md:664` (D-066).
- **Evidence:** `gpsLat: z.number().optional(),` (no range check on a request's point); `distanceKm: Math.round(distanceKm * 10) / 10,` (0.1 km) plus an unrounded `score` containing `exp(-distance / decay)`; `await tx.update(lots).set({ gpsLat: point.lat, gpsLng: point.lng }).where(eq(lots.id, contract.lotId));` (the farmer's "I am here" pin is the only non-test writer of a listing's coordinates, and a listing sold in parts stays on the market with that exact point).
- **How to trigger:** a web farmer has pinned the pickup point on one order and the listing still has stock. Any buyer (1) posts three or more requests for that crop with chosen `gpsLat`/`gpsLng` (a quantity under one unit draws no engine bid, so the farmer hears nothing), (2) reads `GET /api/demands/:id/candidates` for each and intersects the circles, (3) withdraws the requests.
- **Root cause:** D-066 closed two ways of moving your own point and reading distances (pin once, coarse quotes). A new request is a third way, and its distances are fine-grained.
- **Fix (proposed):** pass the listing's point through `coarsePoint` before the distance is computed in `matchFit.ts:290` and `:390`, `matching.ts:162` and `offers.ts:865`; return whole kilometres; bound `gpsLat`/`gpsLng` in `demands.ts:33-34` as `deals.ts:31` does.
- **Already known?** No. It contradicts D-066, which says nobody can work out a position this way and that the privacy notice says so.

### ACC-3: A driver whose job was cancelled can still open the deal page and read both phone numbers
- **Severity:** Low.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/deals.ts:90-100`, `:102`, `:459-479`, `:571-583`; `packages/core/src/state/deliveryJobMachine.ts:99-103`; `packages/core/src/domain/logistics.ts:72-78`, `:563-576`; `apps/server/src/routes/api/deals.ts:16-26`.
- **Evidence:** `if (login.kind === 'driver' && job?.driverId === login.sub) return 'driver';` (no state check), while the list of deals filters by `LIVE_JOB`; `driverId` is cleared only when a job goes back to `REQUESTED`.
- **How to trigger:** driver D accepts a job on order C; the transport fee collection fails twice, so the job is cancelled while C stays `FUNDS_HELD`; `GET /api/driver/jobs` still lists the job with its `contractId`; `GET /api/deals/C` returns the driver view with both phones. D saw the same phones while assigned, so this is continued access, not new data.
- **Root cause:** `roleFrom` treats any newest job with the driver's id as membership.
- **Fix (proposed):** in `roleFrom`, also require `LIVE_JOB.includes(job.state)`. Note `packages/core/src/domain/ratings.ts:57` expects a driver whose job never delivered to see the deal, so the rating path must be checked before changing this.

### ACC-4: Two checks answer, and one acts, before the caller is shown to own the record
- **Severity:** Low.
- **Status:** suspected.
- **Location:** `packages/core/src/state/deliveryJobMachine.ts:82-95`; `packages/core/src/state/contractMachine.ts:132-145`; `packages/core/src/domain/matching.ts:267-278`; `apps/server/src/routes/api/logistics.ts:286-289`; `apps/server/src/routes/api/farmerPortal.ts:280-290`.
- **Evidence:** in both state machines the rule check, whose 409 text names the current state, runs before the "not yours" check. `acceptOffer` expires a lapsed `OFFERED` contract as `system` at line 272; the farmer check comes at line 275 (only legacy rows qualify: the one non-test insert creates contracts as `ACCEPTED`).
- **How to trigger:** a driver takes a job id from `openRequests` and later calls `POST /api/jobs/:id/arrived`; the 409 text gives the job's state after another driver has taken it. A farmer calling `POST /api/farmer/contracts/:id/decline` gets any contract's state the same way.
- **Root cause:** check order.
- **Fix (proposed):** move the ownership comparisons above the rule check in both machines; in `acceptOffer`, compare `contract.farmerId` before the expiry branch.

### ACC leads (lower confidence, not ranked)
- **ACC-L1. Fallback grade.** When the real grader errors, the hash grade applies, so about 5% of such orders are rejected and refunded at once (`packages/core/src/providers/grading/index.ts:25-38`). Covered by FLOW-1.
- **ACC-L2. Early receipt.** `confirmJobDelivery` moves a `GRADED` order to delivered and received whatever the job's state, even cancelled (`logistics.ts:693-700`).
- **ACC-L3. Driver phone.** `GET /contracts/:id/transport` gives the buyer the assigned driver's phone in every job state (`apps/server/src/routes/api/logistics.ts:101`); the deal page shows it only while the job is live.
- **ACC-L4. Driver fee shown to the farmer.** The farmer's timeline includes `driver_paid` with the fee (`deals.ts:322-326`), which the same page withholds from the farmer at `:397`.
- **ACC-L5. Uncapped contact with farmers.** `POST /contracts/:id/call-farmer` rings the farmer for any order in any state (`contracts.ts:210-217`, `voiceCalls.ts:22-51`); a bid placed and withdrawn in a loop texts and calls the farmer each time (`offers.ts:385-410`, `:468-501`); group invitations text chosen names, 30 a day per account (`groups.ts:99-134`).

---

## AUTH: authentication, staff routes and the simulator boundary

Reported by the AUTH auditor (read-only; "traced" means followed in source from route to SQL, and into `node_modules` for Fastify, `@fastify/static` and `jose` where their behaviour decided the answer). **No guard bypass was found, all 44 staff routes carry the reviewer guard, and the real server cannot be made to accept a simulator or test token.**

Checked and found nothing:
- **Guard coverage.** All 186 route registrations listed. Each has exactly one guard or is on the intended open list: health, public prices, outlook, registries, i18n, privacy, config, trace, crop advice, cron (secret), feed (token), `/ussd` and `/voice/*` (carrier token), `/api/dev/*` (simulator only). All 44 `/admin` routes carry `authAdmin`. Only `/account/me` and `/account/register` use the bare `authLogin`.
- **Fastify 5 send-without-return.** Read `hooks.js`, `reply.js`, `handle-request.js` and `route.js` in `node_modules/fastify/lib`. Guards that `return reply…send()` and hooks that `await reply…send()` both stop the handler.
- **Token verification.** Issuer and audience pinned; signature checked against the project's published keys only, so `none` and HS256 cannot verify; expiry enforced; phone read only from the signed top-level `phone` claim. Email or anonymous logins cannot register (`PHONE_REQUIRED`) and get 401 on role guards, 403 on staff guards.
- **Sim and test tokens on the real server.** `setTokenVerifier` is called only from `scripts/sim.ts`, `scripts/demo.ts` and the test setup; the bundle and Docker entry is `src/index.ts`; `simMode()` is false under `NODE_ENV=production` or `VERCEL`; `npm run sim` refuses to start without `F2M_SIM=1`, blanks the database address and secrets, and binds 127.0.0.1.
- **Staff routes, replay and wrong record.** `settlePaymentByHand`, `resolveClaim`, `recordRefundSent`, `completeDeletion`, `waiveStrike`, `decideReport`, `setVerification`, `assignInspection` and `submitInspection` all use conditional updates or locks; a repeat is refused or does nothing; unknown ids give 404; the recorded actor is the token's user id.
- **`accountCache`.** Only the farmer/buyer/driver mapping is cached; reviewer, inspector and reporter checks read the database on every request.
- **Inspector appointment** is by pasted Supabase user id only; `submitInspection` requires the job to be assigned to that inspector and independent of the order.
- **`/api/stream`.** Token in the Authorization header, never the address; topic names only; four connections per person; not registered on Vercel.
- **`/api/cron/*`.** Constant-time compare on byte buffers; 404 when unset or wrong; the diagnostics report prints no secret.
- **`/api/dev/*`.** Registered only when the simulator is on. With manual payments the claim and clock routes answer 404; `/dev/sms`, `/dev/voice-calls` and `/dev/ussd-end` stay open, as K1 describes.
- **`/account/register`.** Phone from the token, role from a strict schema; unique indexes on login and phone; a lost race rolls back the new profile row.
- **Cases and privacy.** Every read and write is scoped to the caller's own kind and id; the export holds only the caller's data and drops the PIN hash; deletion completion needs a reviewer.
- **Rate limiter.** Keyed by the verified login, so one person cannot lock out another and invalid tokens never reach it.
- **Request log.** The carrier token and phone numbers in addresses are redacted (`logSafeUrl`), with a test.

Could not assess: the hosted configuration (whether `CARRIER_WEBHOOK_TOKEN` is set on the demo now, which decides whether AUTH-1 has already exposed a value; the Supabase settings: Confirm phone, providers, anonymous sign-ins, password policy, sign-in limits, token lifetime, whether `0004_no_phone_change.sql` and the hooks are installed, whether the `f2m` schema is reachable with the anon key); Vercel edge behaviour; whether anonymous read floods can exhaust the one database connection each instance holds.

### AUTH-1: The carrier secret is handed to anonymous callers while the simulator is on
- **Severity:** High. In the pilot configuration this token is the only thing stopping anyone on the internet from acting as any phone on `/ussd` and `/voice/*`, and the documented demo setup gives it to whoever asks. Switching the simulator off therefore does not close phone impersonation unless the secret is replaced.
- **Status:** suspected (code path traced by the auditor; whether the hosted demo has the token set today is not assessed).
- **Location:** `packages/core/src/domain/carrier.ts:13-17` (token added to every callback URL whenever it is set), `:20-21` (no check while the simulator is on); `apps/server/src/routes/voice.ts:130`; `apps/server/src/ivr/machine.ts:209`, `:216`, `:256`; `apps/server/src/ivr/xml.ts:52-53`, `:62-76`, `:83`; `apps/web/src/pages/Phone.tsx:265-271`; `docs/HOSTING.md:70`, `:119-123`; `docs/PILOT.md:16`; `render.yaml:39-42`.
- **Evidence:** `if (config.CARRIER_WEBHOOK_TOKEN) url.searchParams.set('token', config.CARRIER_WEBHOOK_TOKEN);` (`carrier.ts:15`); `if (config.simulatorEnabled) return true;` (`carrier.ts:21`); `<GetDigits timeout="12" numDigits="1" callbackUrl="${cb}">` (`xml.ts:66`).
- **How to trigger:** (1) Configuration `SIMULATOR_ENABLED=true` (the default) with `CARRIER_WEBHOOK_TOKEN` set, which is what `docs/HOSTING.md` step 2 prescribes. (2) Anonymous `POST /voice/answer` with form body `sessionId=a1&callerNumber=+233200000001`. The XML answer contains `callbackUrl="<PUBLIC_BASE_URL>/voice/answer?callId=<id>&amp;token=<the secret>"`. The web practice phone receives the same XML in every visitor's browser. (3) Later, with the simulator off and the token unchanged, `POST /ussd?token=<value>` with any farmer's or reporter's `phoneNumber` is accepted as that phone.
- **Root cause:** `carrierCallbackUrl` treats "a token is set" as "the peer is the carrier". While the simulator is on the peer is anyone.
- **Fix (proposed):** in `carrierCallbackUrl`, add the token only when the simulator is off. Add a line to `docs/PILOT.md` and `docs/HOSTING.md`: generate a new `CARRIER_WEBHOOK_TOKEN` when the simulator is switched off; any value set while it was on is public. Test: the `/voice/answer` XML carries no `token=` while the simulator is on.

### AUTH-2: A reviewer's decision on a disputed claim sent without `deduction` is recorded as "deduct nothing"
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/server/src/routes/api/admin.ts:34-39`, `:219-223`; `packages/core/src/domain/settlement.ts:642-657`; `apps/web/src/pages/Admin.tsx:475-484`.
- **Evidence:** `deduction: z.number().int().min(0).optional(),` and `const deduction = input.deduction ?? 0;`.
- **How to trigger:** reviewer login. `POST /api/admin/claims/<id>/resolve` with body `{"note":"checked"}` on a claim in `awaiting_review`: resolved with `finalDeduction: 0`, the order moves to `RECEIVED`, the farmer's full balance is released. The web desk cannot send this today, but only because of one client-side check.
- **Root cause:** one optional field serves two actions, and the domain function fills in 0.
- **Fix (proposed):** in `resolveClaim`, in the `awaiting_review` branch, refuse an undefined `deduction` with a 400; `/api/dev/claims/:id/resolve` should send an explicit 0.

### AUTH-3: duplicate of CFG-10
The same observation, with the proposed fix `CARRIER_WEBHOOK_TOKEN: blankIsUnset(z.string().min(16).optional())` and the note that `/ussd` and `/voice/*` are not rate limited, so a short token can be guessed. Merged into CFG-10.

### AUTH-4: Completing an account deletion leaves the same person's inspector appointment
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/privacy.ts:281-293` (reporters handled; the file never mentions `inspectors`); `packages/core/src/domain/inspections.ts:111-113`; `packages/core/src/db/schema.ts:1180-1195`; `apps/server/src/buildServer.ts:205-210`.
- **How to trigger:** a login that is both an appointed inspector and a farmer, buyer or driver asks for deletion and a reviewer completes it. The profile is anonymised and the `accounts` row removed, but the `inspectors` row keeps `name`, `phone`, `credentials`, `auth_user_id` and `active = true`; until the Supabase login is removed by hand that login still passes `authInspector`. The export also omits this row.
- **Root cause:** deletion was extended to price reporters but not to the other appointed role.
- **Fix (proposed):** in the same transaction: free the person's open inspection jobs as `setInspectorActive(id, false)` does, then set the row inactive with the name and phone anonymised.

### AUTH-5: A failure to fetch Supabase's signing keys is answered as "not signed in"
- **Severity:** Low. **Status:** suspected (error path traced; the outage itself not reproduced).
- **Location:** `apps/server/src/buildServer.ts:150-155`; `packages/core/src/auth/tokens.ts:34-36`; `node_modules/jose/dist/webapi/jwks/remote.js:17-20`, `:44`, `:68`; `apps/web/src/lib/session.ts:109-110`; `apps/web/src/api.ts:1208-1213`; `apps/web/src/lib/locationShare.ts:151-154`.
- **Evidence:** `if (err instanceof DomainError && err.code === 'AUTH_NOT_CONFIGURED') throw err; return false;`
- **How to trigger:** a cold instance, or the ten-minute key refresh, cannot reach the project's `jwks.json` within 5 seconds. Every signed-in request to that instance gets 401 with a valid token; the web treats 401 as "login gone" and a driver's live location sharing is stopped. It fails closed.
- **Fix (proposed):** log and answer 503 for key-fetch errors; keep 401 for signature, claim and expiry errors.

### AUTH-6: The partner price feed's token check throws on a same-length non-ASCII header
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/server/src/routes/api/prices.ts:200-203`; contrast `apps/server/src/routes/cron.ts:16-18`.
- **Evidence:** `const ok = token && sent.length === token.length && timingSafeEqual(Buffer.from(sent), Buffer.from(token));` (string lengths compared, byte buffers passed).
- **How to trigger:** `PRICE_INGEST_TOKEN` set. `POST /api/feeds/prices` with `Authorization: Bearer <N characters, one above 0x7F>`; when N equals the token's length, `timingSafeEqual` throws and the answer is 500. An anonymous caller learns the token's length. No access is gained.
- **Fix (proposed):** build both buffers first and compare their byte lengths, as `cron.ts` and `carrier.ts` do.

### AUTH-7: duplicate of CFG-5, with one addition
Addition: on a host that serves `public/` through Fastify, `GET /%75ssd-tester.html` passes the block at `apps/server/src/buildServer.ts:86-92`, because the hook's pattern is tested against the undecoded address while `@fastify/static` decodes it. The pages are inert when the simulator is off (their calls are refused). Merged into CFG-5.

### AUTH-8: A login holding a reporter's number is linked when staff appoint by phone
- **Severity:** Low. **Status:** needs decision (already recorded at `docs/plans/overnight-backend.md:109`; closed once "Confirm phone" is on, so it follows from K2).
- **Location:** `packages/core/src/domain/priceReporters.ts:84-86`, `:153-155`; `apps/server/src/routes/api/adminPrices.ts:40-53`.
- **Gain to the attacker:** passes `authReporter` only: up to 40 price reports a day, held above 1.6 times and refused above 3 times the usual price, weight 0.25 rising over 14 days, one person capped at a quarter of the weight and three independent people needed. No staff route, no other person's data, no money.
- **Fix (proposed):** while phones are unverified, do not auto-link; require the login id as for inspectors.

### AUTH leads (lower confidence, not ranked)
- **AUTH-L1. Reviewer logins have one factor.** `authAdmin` checks only the user id; no MFA claim is read; the web minimum password is 6 characters (`apps/web/src/pages/Login.tsx:192`). In the pilot such a login records real payments. Supabase's password policy and sign-in limits could not be assessed.
- **AUTH-L2.** Same as INP-5.
- **AUTH-L3.** After a deletion is completed, the same login re-registering within 60 seconds on a warm instance is still mapped to the old record by `accountFor` (`buildServer.ts:173-182`).
- **AUTH-L4.** One role per phone is check-then-insert with no cross-table constraint (`accounts.ts:59-61`): a web sign-up racing a USSD registration of the same number could leave one phone with two roles. Not reproduced.
- **AUTH-L5.** The local server listens on every interface (`apps/server/src/index.ts:39`, `host: '::'`) with the simulator on by default.

---

## INP: input handling, injection and outbound requests

Reported by the INP auditor (read-only; Zod's behaviour was read from the installed source).

Checked and found nothing:
- **SQL injection.** Searched `packages/core/src` and `apps/server/src` for `sql.raw`, `sql.join`, `sql.identifier`, `.execute(`, `.unsafe(`, `.query(` and every `sql` tag. The only raw fragments are a schema column name (`db/seed.ts:747`) and a constant (`priceBoard.ts:783`); everything else binds values. `LIKE` patterns are constants.
- **Outbound fetches (`guardedGet`, `safeGet`).** HTTPS only, no userinfo, default port, host allow-list on every hop, cross-host redirect only to the HDX file bucket, at most 3 hops, one timeout for all hops, a byte cap on the decoded stream.
- **i18n placeholders.** `resolve()` fills in one pass, so placeholders inside a value are not expanded again; a `locale` of `__proto__` resolves to English.
- **Voice XML.** Every dynamic text and URL passes through `xmlEscape`; no element or attribute injection. Control characters are the one gap (INP-3).
- **Photo uploads.** 15 MB and 5 files; type decided by sharp's decode with a 60-megapixel limit; output always a re-encoded JPEG of at most 1024 px; no `withMetadata`/`keepExif`, so EXIF and GPS are dropped (by search, not by running); storage keys are `photos/<lot id>/<random UUID>.jpg`.
- **Model assist.** Outputs are schema-checked, then cross-checked against registries and the person's own words; they only prefill the caller's own form or advise.
- **Web HTML and URL sinks.** No `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `new Function` or `srcDoc` in `apps/web/src`; `tel:` and `sms:` links are fixed-scheme; map links use `encodeURIComponent`; the login `next` parameter must start with one `/`, no `//`, no backslash, and a first segment on the role's list (`apps/web/src/lib/session.ts:56-62`).
- **Tester pages.** Text is escaped before `innerHTML`; the USSD screen uses `textContent`.
- **Headers and redirects.** None built from input; callback and QR URLs use `PUBLIC_BASE_URL`, never the Host header.
- **Regular expressions.** None built from input; the patterns applied to user text have no ambiguous nested repetition.
- **Object merging.** Spreads into domain calls are of Zod-parsed objects; fixed key lists elsewhere.
- **Feed parsing otherwise.** At most 5,000 rows, price capped at 100,000 pesewas per kg, dates more than a day ahead rejected, constant-time token compare; downloads capped at 40 MB.
- **SMS sending.** Posted through `URLSearchParams`, so text cannot add form fields.
- **USSD free text.** Sign-up names go through `personName`; market names through a strict pattern; claims use an enum reason.
- **Public trace.** Event payloads pass a per-type allow-list. **CSV export:** none exists.

Could not assess: runtime behaviour (EXIF stripping, the multipart size limit, Zod's safe-integer rule and a database error on fractional bigint values are from source reading only); the deployed provider settings; model behaviour with text in a photo; sharp with SVG or decompression-heavy files; Supabase Storage response headers; how the carrier treats line breaks and control characters; which internal addresses a Vercel function can reach.

### INP-1: One buyer request with a huge base price stops matching for everyone
- **Severity:** High. A single request from any signed-up buyer disables automatic matching marketplace-wide and turns every farmer's listing attempt into an error for as long as the request stays open, and no staff screen can remove it.
- **Status:** suspected.
- **Location:** `apps/server/src/routes/api/demands.ts:28`, `:39-42`; `packages/core/src/domain/demands.ts:91-92`, `:97-113`, `:124`; `packages/core/src/domain/types.ts:17`, `:63-69`; `packages/core/src/domain/matching.ts:105-119`, `:175`; `packages/core/src/domain/lots.ts:191`; `apps/server/src/jobs/sweep.ts:87`; `apps/server/src/routes/api/offers.ts:130`; `apps/server/src/ussd/screens/requests.ts:92`; `apps/server/src/routes/ussd.ts:27-30`; `packages/core/src/domain/groups.ts:438`, `:503`; `node_modules/zod/v4/core/checks.js:121-149`.
- **Evidence:** `basePricePerKg: z.number().int().positive().optional(),` has no upper bound. `priceTerms = expandPriceTerms(input.basePricePerKg, minBand);` is stored without re-checking; with `minBand` C the A price is base / 0.7. `const priceTerms = priceTermsSchema.parse(JSON.parse(demand.priceTerms));` runs on every read, and `.int()` rejects anything above `Number.MAX_SAFE_INTEGER`.
- **How to trigger:** a signed-in buyer sends `POST /api/demands` with `{"commodityCode":"MAIZE","quantityKg":100,"minBand":"C","basePricePerKg":9000000000000000,"windowStart":<now>,"windowEnd":<now + 2 days>,"regionCode":"ASHANTI"}`. 9e15 passes the schema and the A price becomes about 1.29e16. The row is inserted, then `runMatching` throws, so the buyer sees 400 but the request stays `open`. From then on: `registerLot` inserts the lot and queues the "listed" SMS, then throws at `lots.ts:191` (the web answers 400; USSD answers "service unavailable" although the lot exists, so a redial lists it again); the sweep's rematch step throws on every pass; `GET /api/farmer/requests` answers 400 for every farmer. It lasts until the delivery window ends or the buyer withdraws it.
- **Root cause:** derived price terms are not validated before storage, the same schema is enforced on every read, and the matching loop has no per-request isolation.
- **Fix (proposed):** cap `basePricePerKg` and each `priceTerms` value in `createDemandSchema` (`recordPrice` already uses 100,000 pesewas per kg); run `priceTermsSchema.parse(expandPriceTerms(...))` before the insert in `createDemand`; wrap the `matchDemand` call in `runMatching` in try/catch so one bad row is logged and skipped.
- **Already known?** Partly: `docs/plans/overnight-backend.md:30` and `:136` record "No upper limit on a price per unit" as a cause of absurd totals. The marketplace-wide failure is not recorded.

### INP-2: The stand-in grader can cancel and refund a real order, and stays active with manual payments
- **Severity:** Medium. It needs grading left on its default (`mock`) or a failed model call, and the attacker is the order's own buyer.
- **Status:** suspected. Related to FLOW-1, with a different root cause and fix.
- **Location:** `packages/core/src/config.ts:52`, `:244-279`; `packages/core/src/providers/grading/index.ts:25-37`; `packages/core/src/providers/grading/mockProvider.ts:16-24`; `packages/core/src/domain/gradingFlow.ts:98-102`, `:140-147`, `:154-182`, `:268`; `packages/core/src/domain/photos.ts:42-78`, `:143-145`; `apps/server/src/routes/api/contracts.ts:170-181`, `:219-230`; `packages/core/src/domain/paymentFlow.ts:96-124`; `apps/server/src/routes/api/public.ts:142-144`; `docs/PILOT.md:9-16`.
- **Evidence:** `GRADING_PROVIDER: z.enum(['mock', 'hf']).default('mock'),`; `const fallback = await new MockGradingProvider(0.4).grade(req);` runs on any throw from the model provider; the mock's band is the first byte of a SHA-256 over the stored photos (under 25 is A, under 70 is B, under 95 is C, otherwise REJECT); `commitGrade` applies any result whatever the provider or confidence; `configWarnings` has no warning for mock grading with manual payments and `docs/PILOT.md` does not mention `GRADING_PROVIDER`; the public trace page shows the result as `certification` with no sign it was a stand-in.
- **How to trigger:** `PAYMENT_PROVIDER=manual`, simulator off, `GRADING_PROVIDER` unset. The buyer chooses REJECT (about 20 photo tries) or a grade A certificate (about 4 tries); an honest buyer gets a random REJECT on about 5% of orders. With `GRADING_PROVIDER=hf` the same stand-in runs whenever the model host errors, runs past its 40-second budget or returns unusable JSON twice.
- **Root cause:** a demo stand-in sits on the money path with no gate on provider or confidence.
- **Fix (proposed):** in `gradeWithFallback`, rethrow instead of falling back unless the simulator is on or payments are mock; refuse `provider === 'mock'` in `commitGrade` under the same condition (the order stays `PICKUP_CONFIRMED` and can be retried or sent to an inspector); add a `configWarnings` line and a `docs/PILOT.md` row.
- **Already known?** Partly: D-006 (`docs/DECISIONS.md:49-53`) records the mock default and fallback as a demo aid.

### INP-3: Web sign-up names are free text and reach F2M's SMS, voice calls and USSD screens
- **Severity:** Medium. **Status:** suspected.
- **Location:** `apps/server/src/routes/api/account.ts:9`, `:11-12`; `packages/core/src/domain/buyers.ts:25-26`; `drivers.ts:53`; `farmers.ts:27-33`, `:96`; `offers.ts:398`, `:444`; `settlement.ts:550`; `combined.ts:246`; `groups.ts:132`; `logistics.ts:467`, `:478`; `notifications.ts:31`; `packages/core/src/i18n/index.ts:61-68`; `apps/server/src/ussd/screens/common.ts:23-29`; `apps/server/src/ussd/screens/offers.ts:51`; `apps/server/src/ivr/flows/bid.ts:101`, `claim.ts:40`, `offer.ts:36`; `apps/server/src/ivr/xml.ts:11-13`; `packages/core/src/i18n/catalogs/en.json:398`, `:490`.
- **Evidence:** `company: z.string().trim().max(120).optional(),` and `name` up to 80 (`.trim()` removes only the ends); `buyer: buyer?.company ?? buyer?.name ?? 'A buyer',` goes into the message template `"Farm to Market: {buyer} offers …"`.
- **How to trigger:** register as a buyer with `company` set to text containing line breaks and a fake payment notice, then bid on any listing (60 writes a minute, no daily cap on bids). The farmer gets an SMS from F2M's sender whose first lines are the attacker's; the voice call speaks it; on USSD the name is clipped to 24 characters but keeps line breaks, enough to print a fake "1. Reject" above the real "1. Accept". Driver names (`sms.jobAssigned`) and a group representative's name (`sms.groupInvite`) reach farmers the same way. `xmlEscape` does not remove control characters, so one in a name makes the voice XML invalid.
- **Root cause:** `personName()` (used by USSD and voice sign-up) exists, but web registration bypasses it; nothing at the SMS or voice boundary strips line breaks or control characters.
- **Fix (proposed):** in `registerSchema`, collapse whitespace and require a name-like pattern for `name`, `company` and `district`; as a backstop, replace control characters with a space in parameter values inside `resolve()`.

### INP-4: The grading model's free text is copied, unbounded, into the farmer's SMS and voice call
- **Severity:** Low. **Status:** suspected (data path traced; steering the text needs a model run).
- **Location:** `packages/core/src/providers/grading/types.ts:46`; `hfProvider.ts:66`, `:95-122`; `packages/core/src/domain/gradingFlow.ts:218`, `:229-250`; `apps/server/src/ivr/flows/grade.ts:39`; `apps/server/src/ussd/screens/lots.ts:46`, `:141`; `en.json:277-278`, `:330`.
- **Evidence:** `observation: z.string().min(1),` has no maximum; `const reason = result.reasons[0]?.observation ?? '';` is passed into `sms.rejected`.
- **Fix (proposed):** `observation: z.string().min(1).max(160)`; collapse whitespace and control characters and clip `reason` in `afterGrade`.

### INP-5: With the simulator off, the voice webhook fetches whatever "recording" address it is given
- **Severity:** Low. **Status:** suspected. The overnight log records this as fixed (`docs/plans/overnight-backend.md:74`); that holds only while the simulator is on.
- **Location:** `apps/server/src/routes/voice.ts:53-56`, `:100`; `apps/server/src/ivr/machine.ts:160`; `packages/core/src/providers/asr/index.ts:58-60`.
- **Evidence:** `if (config.simulatorEnabled && body.recordingUrl && !practiceRecording(body.recordingUrl)) body.recordingUrl = undefined;` and `const audio = await fetch(opts.audioRef);` (any scheme and host, redirects followed, no timeout, no size limit).
- **How to trigger:** simulator off, `ASR_PROVIDER=space`, a caller who knows the carrier token (see AUTH-1) posts `/voice/answer?token=…` at a speech step with `recordingUrl` set to an internal address or a very large file. Nothing is returned to the caller: a blind request plus memory exhaustion.
- **Fix (proposed):** when the simulator is off, accept only `https:` URLs whose host is in a new setting for the carrier's recording host, read with the checks `guardedGet` already has.

### INP-6: `scrubPii` misses the common ways a Ghanaian number is written
- **Severity:** Low. **Status:** suspected (patterns worked through by hand, not executed).
- **Location:** `packages/core/src/providers/llm/index.ts:49-54`, `:193`; `packages/core/src/domain/aiAssist.ts:86`, `:174`; `apps/server/src/routes/api/ai.ts:16-17`; `apps/server/src/ivr/machine.ts:170`; `packages/core/src/domain/aiAssist.test.ts:153`.
- **Evidence:** `.replace(/(\+?233[\s-]?|\b0)\d{2}[\s-]?\d{3}[\s-]?\d{4}\b/g, '[phone]')` matches only a 2-3-4 grouping; "0244 123 456", "+233 244 123 456", "024.412.3456" and "(024) 412 3456" reach the model host unchanged.
- **Fix (proposed):** match digits with optional separators, for example `/(?:\+?233|\b0)(?:[\s().-]*\d){9}\b/g`, and add the grouped forms to the test.

### INP-7: A price feed can name itself after a reserved dataset
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/priceFeeds.ts:214`, `:247-250`, `:257-262`, `:286-291`; `packages/core/src/domain/priceBoard.ts:75-81`, `:109`, `:498-505`, `:865-871`; `packages/core/src/domain/marketPrices.ts:51-54`; `apps/server/src/routes/api/prices.ts:199-207`.
- **Evidence:** `dataset: z.string().min(1).max(40).regex(/^[a-z0-9._-]+$/i),` and `if (r.dataset && r.dataset in OFFICIAL_DATASETS) return 'official';`.
- **How to trigger:** a feed (token holder) names itself `mofa-srid`, `wfp` or `fpma`: its rows are classed as official and credited to the Ministry. `manual` produces the same `refId` staff entries use, so the upsert replaces the staff price. `constructor` and `toString` also count as official because the check uses `in`.
- **Fix (proposed):** refuse the reserved names in `priceFeedSchema`; use `Object.hasOwn(OFFICIAL_DATASETS, r.dataset)` in `classify`.

### INP-8: A future-dated row in a downloaded price file is stored and hides that source's older figures
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/priceImportMofa.ts:125-130`, `:166-169`, `:214`; `priceFeeds.ts:139`, `:152-154`, `:236-240`; `priceFetch.ts:332-334`, `:368-369`; `priceBoard.ts:771-785`, `:794-798`, `:870`; `apps/web/src/pages/Admin.tsx:1353`.
- **Evidence:** `const observedAt = m ? Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 12) : NaN;` has no upper bound and `Date.UTC` rolls 45/13/2026 into a real date. A numeric `observedAt` such as -1e18 in a feed passes the checks and throws `RangeError`.
- **Fix (proposed):** in `parseMofaCsv` and `importWfpCsv`, count as a bad date any row later than now plus one day, and reject day above 31 or month above 12; in `ingestFeed`, reject non-integers and values beyond ±8.64e15.

### INP leads (lower confidence, not ranked)
- **INP-L1. Voice clip download.** `packages/core/src/providers/space.ts:124-128` and `providers/tts/index.ts:73-80` fetch whatever `file.url` the language Space returns, with no origin check, timeout or size cap. It matters only if the Space is compromised.
- **INP-L2. Legacy WFP download.** `fetchAndImportWfp` (`priceFeeds.ts:182-192`) bypasses `guardedGet`; the `PRICE_FEED_URL` pull at `:286-291` has no size cap either.
- **INP-L3. No limit on photos per order.** `photos.ts:42-78` has no cap and `gradingFlow.ts:101` loads every photo into memory and sends them all to the model.
- **INP-L4. Loose numbers.** Fractional timestamps reach bigint columns (`demands.ts:30-34`, `farmerPortal.ts:48-49`, `:60`; a 500 instead of a 400 is suspected); `updateLot` (`lots.ts:279-283`) skips the past-date check `registerLot` has; a request with `gpsLat` of 1e308 gives a NaN distance and unsettles the sort in every farmer's request list (`apps/server/src/routes/api/offers.ts:144-147`).
- **INP-L5. Recording deletion.** Account deletion removes recordings by a key cut from the stored URL (`privacy.ts:336-338`); with the simulator on, a caller can point their own voice listing at someone else's practice recording, so deleting that caller's account would delete the other person's file.

---

## REL: background sweep, transactions, error handling and reliability

Reported by the REL auditor (read-only). No finding in this area reaches Critical or High.

Checked and found nothing:
- **Cron endpoint.** Bearer secret compared in constant time with a length check; 404 when unset or wrong (`apps/server/src/routes/cron.ts:13-19`).
- **Lease.** Acquire is one upsert with a `setWhere` on the stored expiry, release only by the token's holder, and `withLease` releases in `finally` (`packages/core/src/domain/settings.ts:32-75`).
- **SMS at-most-once.** `pending` to `sending` in one guarded update before the send (`notifications.ts:77-81`); overlapping passes cannot both send; a stopped pass re-queues after 10 minutes.
- **Voice calls.** `pending` to `placing` with the attempt counted (`voiceCalls.ts:161-165`); a dial that times out after the carrier took it is dialled once more, so a second ring is possible.
- **Payment outcomes.** Status and ledger lines are written in one transaction through `paymentClaim` (`paymentFlow.ts:496-615`, `logistics.ts:790-885`, `settlement.ts:260-293`); the slower of two servers gets `PAYMENT_TAKEN` or `STATE_CHANGED`, which the loop skips.
- **Farmer payouts.** Advisory lock per order plus a cap on the sum of non-failed payouts; provider called only after commit (`settlement.ts:136-187`).
- **Refunds.** Made inside the guarded state change with their ledger lines.
- **Empty catches.** `paymentFlow.ts:160`, `logistics.ts:572` and `combined.ts:207` hide a failed start of a hold, which `recoverStuckFunding` and `recoverStuckJobFunding` pick up after 2 minutes. The other catches found by search hide no payment, refund or consent step (except those in REL-1 and REL-9).
- **Network calls in transactions.** Every `.transaction(` site and every `fetch` or provider call searched; none sits inside a transaction callback.
- **postgres-js behaviour** (read in `node_modules/postgres/src/index.js`): a failed statement dooms the whole transaction even if the code catches it, so a half-committed transaction after a swallowed SQL error cannot happen on Postgres.
- **Migrations 0001-0021.** Additive only (no DROP, RENAME or type change), so old code keeps working while a build migrates.
- **Cold start.** On Vercel only `loadRegistries()` runs; no migration or seed at request time.
- **Scheduled price download.** Time limits (10 s page, 40 s file), host allow-list, attempt marked before the request, one source per pass, lease released in `finally`.
- **Grading.** The model call is outside the transaction, and a failed or cut-off attempt does not use up the re-grade (`gradingFlow.ts:39-43`).
- **Outside error text** is stored but stripped from the party-facing routes checked.
- **Timers and crash paths.** `setInterval` only in `startSweepJobs` and the local stream, each with a rejection handler; Fastify's error handler maps or logs every thrown error (`buildServer.ts:225-245`); voice and USSD webhooks catch, log and answer in the carrier's format.
- **Per-instance memory.** Account cache, write limiter, registries, and price and season caches are all bounded.
- **USSD sessions** are deleted on end, on a stale re-dial and on a new dial from the same phone.

Could not assess: how long a slow pass takes against the hosted database; whether Vercel kills the process at 60 s or only cuts the response; the deployed provider settings and whether Preview builds share the production database (the build command runs migrations and the seed); whether pg_cron accepts the 20-second schedule on this project; PGlite against Postgres on a swallowed SQL error; Africa's Talking's real answers for an empty balance, an unapproved sender or a rate limit.

### REL-1: A delivered job whose payout row was never written is never paid
- **Severity:** Medium. **Status:** suspected.
- **Location:** `packages/core/src/domain/logistics.ts:769-782` (`retryDriverPayouts`), `:709-762` (`initiateJobRelease`), `:693-706` (`confirmJobDelivery`); `packages/core/src/domain/settlement.ts:349-357` (`payDriver`), `:363-385` (`confirmReceipt`), `:540`, `:601`, `:639`, `:659`; `packages/core/src/domain/paymentFlow.ts:331-340` (`pendingManualPayments`).
- **Evidence:** `if (payouts.length === 0 || payouts.some((p) => p.status !== 'failed')) return;` (`logistics.ts:775`); `await transitionJob(job.id, 'DELIVERED', ...); await initiateJobRelease(job.id);` (two separate commits, `settlement.ts:355-356`); `await payDriver(c.id, { type: 'system' }).catch(() => {});` (`settlement.ts:659`).
- **How to trigger:** (1) The 24-hour clock runs out and the slow pass calls `confirmReceipt(system)`. The order commits to `RECEIVED`, then the job commits to `DELIVERED`; the function is stopped, or a database error is thrown, inside `initiateJobRelease` before its insert. `retryDriverPayouts` finds zero payout rows and returns; `payDriver` returns unless the job is `ARRIVED` or `PICKED_UP`; the buyer's `confirmJobDelivery` fails with `INVALID_TRANSITION`. Nothing can now create the payout. (2) The same stop between the order's commit and `payDriver`: the job stays `ARRIVED` on a received order and no sweep step reads `ARRIVED` jobs. (3) In `fileClaim`, `answerClaim` and `resolveClaim`, any error from `payDriver` is dropped with no log line. On the manual rail the driver never appears in the reviewer's "money to send" list.
- **Root cause:** moving the job to `DELIVERED` and writing its payout row are two steps, and nothing resumes the second. The retry was written for "a payout failed", not "a payout was never started".
- **Fix (proposed):** do the check and insert in `initiateJobRelease` under an advisory lock, as `payFarmer` does; let `retryDriverPayouts` treat "no payout row and delivered more than 2 minutes ago" as due; add a sweep step for `ARRIVED` jobs whose order is `RECEIVED` or `SETTLED`; replace the empty catches with ones that log.
- **Already known?** Partly: `docs/plans/overnight-backend.md:123` records the failed-payout retry as fixed. The no-row case, the `ARRIVED` case and the silent catches are not recorded.

### REL-2: An SMS the carrier refuses or times out on is marked failed for good
- **Severity:** Medium. Dormant on today's demo, where SMS are simulated; it becomes the main reliability risk the day `NOTIFY_PROVIDER=at` is set.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/notifications.ts:82-92`, `:59-61`; `packages/core/src/providers/notify/index.ts:55-70`; `packages/core/src/diagnostics.ts:82-84`, `:110-121`; `packages/core/src/domain/voiceCalls.ts:284-285`.
- **Evidence:** `.set({ status: 'failed', provider: provider.name, error: String(err).slice(0, 500), sentAt: null })`; a single retry 800 ms later; the diagnostics count only `pending` rows.
- **How to trigger:** `NOTIFY_PROVIDER=at`; Africa's Talking answers 429 or 5xx twice, answers 401, returns a refusal status, or times out after 10 s. The row becomes `failed` and nothing ever reads it again. During an outage each pass moves up to 60 queued texts to `failed`. The farmer gets nothing; the diagnostics report "0 SMS waiting" and ok.
- **Root cause:** every send error is treated as final; no attempt counter or backoff; `failed` is not surfaced.
- **Fix (proposed):** on an error that is not a definite refusal of that number, leave the row `sending` so the existing 10-minute reset re-queues it, and give up only after a set age or number of attempts; add the count of texts failed in the last 24 hours to the diagnostics.

### REL-3: A slow pass has no deadline, and its lease outlives the function that holds it
- **Severity:** Medium. **Status:** suspected by the auditor's own account (mechanism traced; the load at which a pass exceeds 60 s needs a measurement that could not be taken).
- **Location:** `apps/server/src/jobs/sweep.ts:66-125`, `:147-149`, `:173-201`; `apps/server/vercel.json:8`; `packages/core/src/domain/settings.ts:56-80`; `supabase/migrations/0003_media_and_sweep.sql:34`, `:53`; unbounded loops at `matching.ts:105-118`, `paymentFlow.ts:235`, `:661-681`, `settlement.ts:299-322`, `:680-709`, `alerts.ts:311-359`, `outlook.ts:943-958`, `risk/facts.ts:157-160`.
- **Evidence:** `const LEASE_MS = 75_000;`, `const SLOW_WAIT_MS = 20_000;`, `"api/server.mjs": { "maxDuration": 60 }`; `sendPendingNotifications` is step 23 of 25 and `pollPaymentsOnce` is step 17.
- **How to trigger:** about 25 steps run one after another; only SMS and calls have a time budget. If the function is stopped at 60 s no `finally` runs: the lease stays held until 75 s after it was taken, `sweep.slow.last` is not written, and the steps after the cut (payment polling, alerts, SMS, calls, stale-call expiry) never run in that lane. Gates taken before the work are spent (outlook 24 h, risk 1 h, alerts 5 min).
- **Root cause:** no pass-level deadline or row caps; the steps that matter most run last; the lease time is fixed at more than the function's life.
- **Fix (proposed):** run payments, SMS and calls first; give `step()` a deadline after which the remaining steps are skipped and recorded; take the lease for the time the function has left; take each `dueEvery` gate after the work.
- **Note:** `docs/HOSTING.md:171` says functions run up to 300 s, while `vercel.json` sets 60.

### REL-4: The simulator's test clock is written into the real schedule and the risk-flag purge
- **Severity:** Medium. **Status:** suspected.
- **Location:** `apps/server/src/routes/api/dev.ts:7`, `:28-31`; `apps/server/src/buildServer.ts:302`; `apps/server/src/jobs/sweep.ts:94`, `:97`, `:99`, `:101`; `packages/core/src/domain/settings.ts:32-45`; `packages/core/src/domain/risk/engine.ts:235`, `:254`, `:277-293`, `:303`; `packages/core/src/domain/priceFetch.ts:393`, `:399`; `packages/core/src/domain/priceFeeds.ts:284-285`; `packages/core/src/domain/alerts.ts:313`, `:321`; `docs/DEMO.md:52-55`.
- **Evidence:** `return sweepOnce(now ?? Date.now());` (`dev.ts:30`; no lease, no login, `now` is any number); ``const token = `${now + ttlMs}:${crypto.randomUUID()}`;`` (`settings.ts:33`).
- **How to trigger:** simulator on with mock payments (the hosted demo). Someone posts `/api/dev/sweep` with a later `now`, as `docs/DEMO.md` tells a demonstrator to do. The schedule leases (`lease.sweep.outlook`, `lease.risk.flags`), `source_fetches.last_run_at`, `price_feed.last_pull` and `price_watches.last_notified_at` are stored with the fake time, so real passes find them "not due" until the wall clock catches up; the project's own test payload of +365 days would stop outlook scoring, risk flags and the daily price download for a year. A jump of more than 30 days closes every open risk flag as stale; more than 60, 90 or 730 days deletes expired, dismissed or confirmed flags with their events. All of this is in the database, so it outlives switching the simulator off. The call does not take the sweep lease, so it can overlap a cron pass.
- **Root cause:** one `now` parameter serves both as "the time the business rules should believe" and as "the time written into scheduling state and retention".
- **Fix (proposed):** in `sweepOnce`, use `Date.now()` for `dueEvery`, `runRiskFlagsIfDue`, `startScheduledPriceFetch` and `refreshPriceFeeds`, or skip those four steps when a caller supplies `now`; run the dev route through `withLease`; bound `now` in `sweepSchema`.
- **Already known?** The open test clock itself is known and accepted (K1; `docs/HOSTING.md:121`). Its lasting effect on the schedule and flag tables, and the missing lease, are not recorded.

### REL-5: What follows a commit runs once, in memory
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/gradingFlow.ts:110-128`, `:185-263`; `inspections.ts:338`, `:350`; `settlement.ts:305`, `:367-383`; `lots.ts:346-366`, `:369-389`; `paymentFlow.ts:539-569`; `alerts.ts:320-328`; `offers.ts:587-616`, `:943-946`.
- **How to trigger:** the grade commits and the order is `GRADED`; the request is then stopped at 60 s, or a query in `afterGrade` throws. The advance is never started (the sweep retries only a failed advance; the balance makes up the amount at receipt, so only timing is lost), and the grade SMS and the call offering a dispute are never queued, so the 10-minute dispute window passes unheard. Same shape: listing-expiry text, expiry warning, price-watch alert, `sms.funded`, `sms.received`. Opposite order: the offer reminder is sent and then marked, unguarded (`offers.ts:943-946`), so a stop or overlap texts it twice.
- **Fix (proposed):** queue messages inside the transaction that makes the change; let `retryFarmerPayouts` send an advance when a graded, non-rejected order has no advance row after a short grace; mark the reminder with a guarded update before sending.

### REL-6: The fast lane stops at its first failing step
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/server/src/jobs/sweep.ts:160-164`; `packages/core/src/domain/paymentFlow.ts:262-267`; `docs/HOSTING.md:147-148`.
- **Evidence:** `await pollPaymentsOnce(); await sendPendingNotifications(); await placePendingVoiceCalls();`
- **How to trigger:** one pending payment's outcome cannot be applied; `pollPaymentsOnce` throws; SMS and calls are not attempted in that fast pass; the same row is tried again every 20 s. The slow lane still sends once a minute.
- **Fix (proposed):** wrap the three calls as `step()` does, throw the first failure at the end, and record a `sweep.fast.failed` setting for the diagnostics.

### REL-7: Six outbound requests have no time limit
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/providers/asr/index.ts:58`; `providers/tts/index.ts:76`, `:118`; `packages/core/src/storage/index.ts:66`, `:81`, `:85`, `:89`; `packages/core/src/config.ts:152` (`SPACE_TIMEOUT_MS` defaults to 60,000, equal to the function's limit); `providers/space.ts:73-84`.
- **Fix (proposed):** add `signal: AbortSignal.timeout(...)` to the six calls, and default `SPACE_TIMEOUT_MS` well under the function limit.

### REL-8: Account deletion can leave a recording in the public bucket and transcripts in `settings`
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/privacy.ts:255-257`, `:326-331`, `:336-339`; `apps/server/src/ivr/machine.ts:246`, `:281`, `:292`, `:296-302`; `apps/server/src/routes/voice.ts:109-113`.
- **How to trigger:** a reviewer completes a deletion; the transaction sets `voice_listings.audio_ref` to null, then each file is removed from storage; if one removal fails or the request is stopped, the reviewer still sees success and the database no longer holds the key, so nothing can retry. Separately, a `hearing:<callId>` settings row holding a transcript is never removed when the caller hangs up during "one moment".
- **Fix (proposed):** remove the files before erasing the keys, or keep failed keys on the deletion request for a sweep to retry; delete `hearing:<callId>` when a call finishes or expires, and in `executeDeletion`.

### REL-9: Three background failures leave no trace
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/risk/engine.ts:299-308` with `apps/server/src/jobs/sweep.ts:101`; `packages/core/src/domain/alerts.ts:364-377`; `packages/core/src/domain/priceFeeds.ts:293-300` with `sweep.ts:94`, `:122`.
- **Evidence:** `} catch { return empty(mode, 'error'); }` and the sweep discards the result.
- **How to trigger:** any error in the hourly risk run is dropped with the hour's gate already taken; an error while alerting on a new listing means the remaining watchers are never told; `price_feed.hdx_tried` is written before the attempt, so a failed first import is never tried again.
- **Fix (proposed):** log in each catch, write a small `*.failed` setting the diagnostics read, and set `hdx_tried` only after a successful import.

### REL leads (lower confidence, not ranked)
- **REL-L1.** `initiateJobRelease` checks then inserts with no lock or unique constraint (`logistics.ts:714-739`); two callers together would write two pending payouts. Today only the sweep lease and the zero-rows rule keep them apart.
- **REL-L2.** `hearing:<callId>` lost update: a hold leg writes back the copy it read up to 4 s earlier (`ivr/machine.ts:281`).
- **REL-L3.** Sweep loops with no per-item isolation (`runMatching`, `refundMissedPickups`, `sweepOffers`, `expireOffers`, `sweepAlerts`, `expireJobOffers`): a row that throws every pass would block every row after it. INP-1 is such a row for `runMatching`. `expireJobOffers` also sets `expired` by id with no status guard (`logistics.ts:505`; same as FLOW-L2).
- **REL-L4.** Same as AUTH-5.
- **REL-L5.** Status scans with no index on sweep paths: `payments.status` every 20 s (`paymentFlow.ts:235`), `payments.job_id` (`logistics.ts:774`, `:924`), `matches.status` (`matching.ts:222`), `delivery_job_offers.status` (`logistics.ts:503`). Cost grows with history; small today.

---

## PHN: the phone channels, USSD and voice

Reported by the PHN auditor (read-only).

Checked and found nothing:
- **USSD chained input.** Only the last `*` segment is used, a fresh dial ignores its input, and each request moves one screen (`apps/server/src/ussd/machine.ts:152-180`). A chain like `1*2*1` cannot skip a confirm screen.
- **USSD confirm screens.** Every `handleInput` for sign-up, list, withdraw, sold, counter-offer, offer on a request, leave group, deletion request and driver release: only `1` commits; empty or unknown input re-asks or cancels.
- **Voice silence and wrong keys.** First-leg keys are ignored, silence ends the call after three, wrong keys after three, and no step treats either as yes (`apps/server/src/ivr/machine.ts:225-227`, `:235-239`, `:315-321`).
- **Paged lists.** Ids are saved in the session at render and looked up by id at input.
- **Typed numbers.** Negatives, exponents, hex, three decimals and empty input are refused; quantity capped at 100,000.
- **Phone normalisation.** `+233`, `233` and `0` forms give one record; one role per phone is enforced in `registerFarmer`, `registerDriver` and `registerAccount`.
- **Terms cannot change under the farmer.** Counter and accept need the mover's turn, and accept re-checks units and price in the update; a claim's amount is set once at filing.
- **Speech elsewhere.** Speech-mode listing, the spoken counter-offer and voice sign-up are all read back and need key 1.
- **Provider failure.** A recognition or translation error means the question is asked again and put to the keypad after two misses; speech-synthesis failure falls back to the gateway voice.
- **Text substitution.** `t()` substitutes in one pass; user text cannot change the `CON`/`END` prefix; every SMS goes to a stored, normalised number.
- **The simulator switch (subject to AUTH-1).** With the simulator off, `/ussd` and `/voice/*` need the token (constant-time compare), `/voice/upload-recording` and `/api/dev` are not registered, and boot fails without a token (`config.ts:209-214`).
- **Session binding.** Identity is recomputed from the request's number each time; a session id cannot carry one phone's rights to another.

Could not assess: Africa's Talking at run time (whether a key pressed during a prompt is taken, whether callbacks are ever delivered twice, what `callerNumber` holds on outbound calls, whether events always carry `isActive`, what the gateway does with control characters); caller-ID forgery on the voice line (identity there is the caller's number alone); speech-model accuracy.

### PHN-1: duplicate of AUTH-1
A second auditor reached the same path independently and added: the comment at `packages/core/src/domain/carrier.ts:7-9` assumes the simulator "cannot know the secret"; `apps/server/src/carrier.test.ts:56-62` is the existing test nearest the fix. Merged into AUTH-1.

### PHN-2: duplicate of INP-3
Added detail: a bid of one unit at GHS 0.01 passes (`apps/server/src/routes/api/offers.ts:42-45`, `packages/core/src/domain/offers.ts:291-297`), so the injection costs nothing; `apps/server/src/ivr/flows/bid.ts:84` passes the name to the voice call unclipped. Merged into INP-3.

### PHN-3: Nothing caps the texts and calls a buyer can make F2M send to a farmer
- **Severity:** Medium. **Status:** suspected.
- **Location:** `packages/core/src/domain/offers.ts:385-410`, `:468-501`, `:754-763`; `packages/core/src/domain/voiceCalls.ts:9`, `:22-51`, `:139-183`; `apps/server/src/routes/api/offers.ts:102-106`, `:111-115`; `apps/server/src/rateLimit.ts:38`; `packages/core/src/domain/notifications.ts:41-43`, `:62-67`; `apps/server/src/ivr/machine.ts:326`; `apps/server/src/ivr/flows/bid.ts:43-49`; `apps/server/src/ussd/screens/sell.ts:44-48`.
- **Evidence:** `if (!combined) await queueVoiceCall({ phone: farmer.phone, locale: farmer.locale, flow: 'bid', offerId: offer.id });` (the call dedupe is keyed on the new offer id); `placePendingVoiceCalls` never looks at the offer's state.
- **How to trigger:** (a) a signed-in buyer repeats `POST /api/lots/:lotId/bids` then `POST /api/offers/:id/withdraw` on one listing: each round produces two texts and a new outbound call; the only limit is 60 writes a minute per login. (b) In normal use: a farmer misses the first ring, accepts on USSD as the SMS tells her, and the second call attempt tells her the offer is gone, because nothing cancels a queued call when its offer is answered, withdrawn or lapses. (c) Pressing 9 repeats a prompt with no counter, so a call F2M pays for can be kept up indefinitely.
- **Root cause:** limits exist per web login per minute only; the call queue is not tied to the state of what the call is about.
- **Fix (proposed):** in `placePendingVoiceCalls`, finish a `bid` call without dialling when its offer is no longer open and on the farmer's turn; cap bid-triggered calls per farmer per day and bids per buyer per listing per day; count repeats toward a per-call limit.
- **Already known?** Partly: `docs/plans/overnight-backend.md:252` records that phone menus and voice calls are not rate-limited.

### PHN-4: On the listing line a spoken price is applied to a live listing at once
- **Severity:** Medium. Needs `ASR_PROVIDER=space`, the documented hosted setting (`docs/HOSTING.md:74`).
- **Status:** suspected.
- **Location:** `apps/server/src/ivr/flows/line.ts:171-196`; `apps/server/src/ivr/flows/common.ts:54-55`; `apps/server/src/ivr/xml.ts:52-53`, `:75`; `packages/core/src/domain/voiceParse.ts:65-82`, `:264-267`; `packages/core/src/domain/voiceListings.ts:61-69`, `:106-123`; `apps/server/src/ivr/flows/listingShort.ts:21-23`; `apps/server/src/ivr/flows/listing.ts:136`.
- **Evidence:** `return change(ctx, (lot, farmerId) => updateLot(lot.id, farmerId, { askingPricePerUnit: price }));` and the project's own comment in `listingShort.ts`: "Every answer that decides money is a key press, because … the speech models for these languages are not accurate enough to stake a price on".
- **How to trigger:** a farmer calls the line, presses 2 (my listings), then 2 (change the price). The step listens as `numberOrSpeech` whatever `VOICE_LISTING_MODE` says; after 8 seconds without a key the gateway records. Whatever recognition returns goes to `parsePriceAnswer` and straight into `updateLot`. Worked by hand by the auditor: "2.50 cedis" becomes GHS 50.00, "two fifty" becomes GHS 52.00, and "nothing less than 300 cedis" removes the asking price.
- **Root cause:** `line_lot_price` was written for speech mode and never gated or given the confirm step the spoken counter-offer has.
- **Fix (proposed):** make the step `input: 'number'` when `VOICE_LISTING_MODE` is `keypad`; in speech mode, route a spoken price through a read-back node that needs key 1 before `updateLot`.

### PHN-5: On the listing line the key that opens an offer is the same key that accepts it
- **Severity:** Low (Medium if the gateway takes keys while a prompt is playing, which could not be tested). **Status:** suspected.
- **Location:** `apps/server/src/ivr/flows/line.ts:237-251`; `apps/server/src/ivr/flows/bid.ts:103-113`; `apps/server/src/ivr/xml.ts:66`.
- **How to trigger:** the farmer presses 3, hears "Offers waiting … Press 1 to hear them", presses 1; a second press of 1 lands on `bid_main` and creates the order at the buyer's price before the terms are heard.
- **Fix (proposed):** a read-back confirm before `acceptOfferThread` on the line, as the counter-offer already has.

### PHN-6: A "one moment" hold drops the one-off message that says what just happened
- **Severity:** Low. Needs `TTS_PROVIDER=space`. **Status:** suspected.
- **Location:** `apps/server/src/ivr/machine.ts:209-217`, `:285`; `apps/server/src/ivr/flows/common.ts:37-41`; `packages/core/src/providers/tts/prompt.ts:87-91`; `apps/server/src/ivr/flows/listing.ts:446-480`.
- **How to trigger:** any step that sets a flash ("accepted", "published") and moves on: `say()` takes and deletes the flash; its clip is still being made, so the caller hears "one moment"; on return `say()` runs again and the flash is gone. A farmer who never hears "published" may list again (`publishListing` has no idempotency key).
- **Fix (proposed):** on the hold path, put the taken flash back into `ctx.state._flash` before `save()`.

### PHN-7: The driver PIN is asked for and stored but never checked
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/server/src/ussd/screens/driver.ts:83-91`, `:116`; `apps/server/src/ussd/machine.ts:106-110`, `:201`, `:221-232`; `packages/core/src/domain/drivers.ts:36`, `:56`; `packages/core/src/i18n/catalogs/en.json:125`; `docs/DECISIONS.md:381` (D-047).
- **Evidence:** `ctx.data.drvPin = input;` (kept in plain text in `ussd_sessions.ctx` until that phone dials again); `pinHash: input.pin !== undefined ? bcrypt.hashSync(input.pin, 8) : null,`; no `compare` anywhere in the repository.
- **Fix (proposed):** remove the PIN step and stop writing `pinHash`. Removing a sign-up step changes the phone flow and its translations, so this is recorded for the owner.

### PHN-8: duplicate of INP-5

### PHN leads (lower confidence, not ranked)
- **PHN-L1.** If the first callback of an outbound call arrives when the call row is no longer `placing`, it is handled as an inbound call from `callerNumber` (`voice.ts:104`, `:169-189`); if the carrier puts F2M's own number there, the farmer hears the sign-up flow.
- **PHN-L2.** `/voice/events` ends a live call whenever `isActive` is anything but `'1'`, including absent (`voice.ts:210-213`).
- **PHN-L3.** Any error in any voice flow is answered with "we could not understand your listing" (`voice.ts:157-163`), including an accept whose order was already created.
- **PHN-L4.** USSD sign-up stores the district exactly as typed, with no length or character check (`register.ts:76`).
- **PHN-L5.** Simulator only (inside K1): `/voice/upload-recording` keeps every upload with no clean-up; `/ussd` and `/voice` body fields have no length limits.

---

## MON: money movement

Reported by the MON auditor (read-only). **Headline: no path was found that pays a farmer twice, settles a payment twice, funds an order twice without booking it back, or refunds more than is held. The locks and conditional updates on those paths hold up.**

Checked and found nothing:
- **Farmer paid more than the order.** `payFarmer` and its five callers: a per-order advisory lock, an in-lock cap of total minus deduction minus landed and pending, and one live advance.
- **A payment settled twice** (two polls, poll against reviewer, reviewer pressing twice): `paymentClaim`'s `WHERE status='pending'` update (`payments.ts:59-68`) sits in the same transaction as the state change and journal in every branch.
- **Order or job funded twice, or a hold landing after close:** booked received and owed back in one transaction (`paymentFlow.ts:595-606`, `logistics.ts:826-837`).
- **Claim filed, answered or decided twice, or racing the auto-receipt:** order row `FOR UPDATE` plus conditional claim-status updates (`settlement.ts:520-538`, `:587-596`, `:649-658`).
- **Refund against pickup or receipt, job refunded twice, driver accept against cancel:** conditional `WHERE state = <read>` in both state machines, with journals in the same transaction.
- **Ledger.** All eleven journal shapes go through `postJournal`; contract and job escrow net to zero at every terminal state.
- **Amounts.** Total is round(units × price per unit) with integer inputs; the advance never exceeds the total; balance is total minus deduction minus paid; kg conversion never feeds a total; a claim deduction is capped by what is still held.
- **Manual rail inputs.** The payment must be pending and manual; direction, amount and number come from the row; the refund amount is capped by the ledger under a lock; a reused reference is refused; the reviewer id comes from the verified token.
- **Mock-only shortcuts under manual.** `/api/dev/claims*` and `/api/dev/sweep` answer 404 unless the provider is mock; `/api/engine/simulate-accept` refuses unless mock and simulator; manual payments are never polled.
- **Combined orders.** Pickup is blocked while any part is unpaid; give-up and unwind are one transaction; confirm re-checks the shown total and each part.
- **Payout destination.** `momoMsisdn` is written only at sign-up and on account deletion.
- **Direct writes.** State changes on contracts, delivery jobs, payments and the ledger go only through the two machines.
- **Money fixes 1-5 and 7-12** in `docs/plans/overnight-backend.md` are present; fix 6 is there for failed payouts only (REL-1).

Could not assess: whether the pilot will run on the demo database, and the hosted values of `GRADING_PROVIDER` and `PAYMENT_PROVIDER`; any runtime confirmation (MON-9 needs two overlapping passes); whether the host stops a function mid-step at 60 seconds; the web screens; legacy per-grade orders (`agreedTotal` null).

### MON-1: After a switch from mock to manual, orders funded with simulated money produce real "send" tasks
- **Severity:** High. A reviewer following `docs/PILOT.md` would send real MoMo money to a farmer or driver for an order no buyer ever paid for, and order totals have no cap.
- **Status:** suspected (code path traced by the auditor; whether the pilot starts on a database still holding mock-funded orders is not assessed).
- **Location:** `packages/core/src/domain/settlement.ts:136-165` (lines 140, 157); `packages/core/src/domain/logistics.ts:724-739`; `packages/core/src/domain/paymentFlow.ts:205`, `:235`, `:284`, `:331-340`, `:380-407`; `apps/server/src/routes/api/admin.ts:103-118`; `docs/PILOT.md:29-31`, `:37`, `:41-42`.
- **Evidence:** `const provider = getPaymentProvider();` (`settlement.ts:140`: the rail is chosen when the payout is made) and `provider: provider.name,` (`:157`: no check of the order's own hold). Refunds do check: `const byHand = and(eq(payments.provider, 'manual'), eq(payments.direction, 'collection'), eq(payments.status, 'successful'));` (`paymentFlow.ts:381`).
- **How to trigger:** (1) With `PAYMENT_PROVIDER=mock` (the hosted demo, open sign-up) someone creates a buyer and a farmer, agrees an order at any price, lets the simulated hold land and confirms pickup. The order sits at `PICKUP_CONFIRMED`, which has no clock. (2) The owner sets `PAYMENT_PROVIDER=manual` on the same database. (3) The buyer uploads a photo and grades; `afterGrade` calls `payAdvance`, which writes a pending `manual` payout; it appears at `GET /api/admin/payments` as `send` / `farmer` with the farmer's number. (4) The sweep later creates a second "send" task for the remaining 70%. The same happens with no attacker to any demo order that is `GRADED`, `DELIVERED` or `RECEIVED` at the switch, and to driver fees through `initiateJobRelease`. Also: a mock payment still pending at the switch is never polled again and cannot be settled by hand; it blocks `recoverStuckFunding`, so its order stays `ACCEPTED` with the listing's kilos reserved.
- **Root cause:** the rail is taken from the current setting for each payment, and a payout never checks which rail the order's money came in on. `docs/PILOT.md:41-42` warns only about the opposite switch.
- **Fix (proposed):** in `payFarmer` (inside its lock) and `initiateJobRelease`, when the provider is `manual`, refuse unless the order's own hold (collection, `jobId` null), or the job's fee, is a successful `manual` payment. Add a `configWarnings` line counting open orders and pending payments whose provider differs from `PAYMENT_PROVIDER`. Add to `docs/PILOT.md`: start the pilot on an empty database.

### MON-2: duplicate of FLOW-1 and INP-2
The fourth independent report of the grading problem. Added detail: `packages/core/src/diagnostics.ts:162` reports mock grading as "off"; `.env.example:25` and `fly.toml:55` both ship the mock default. Rated High by this auditor: "with the shipped default grader this hits about 1 order in 20 with nobody acting in bad faith". Proposed fix matches INP-2: in `runGrading`, when payments are not mock and `result.provider === 'mock'`, do not commit; mark the grading failed and throw so the order stays where it is for a retry or an inspector.

### MON-3: duplicate of REL-1, with one addition
Addition (also REL-5): `runGrading` commits the grade, then `afterGrade` calls `payAdvance`; cut off in between, no advance row exists, and `retryFarmerPayouts` re-sends an advance only when one already exists (`settlement.ts:305`). Proposed: drop `&& payouts.some((p) => p.kind === 'advance')` with a short grace on `gradedAt`; `payFarmer`'s lock already prevents a second advance.

### MON-4: duplicate of FLOW-4, with one addition
Addition (case B): the job is `PICKED_UP`, `FUNDS_HELD`, or `ASSIGNED` on the manual rail, the order is `GRADED`, the driver never presses "arrived" and the buyer does nothing. `sweepSettlement` and `agreeGrading` deliver only when there is no live job, and `payDriver` will not close a `PICKED_UP` job for the system, so the 24-hour "silence means received" rule never starts. `docs/PILOT.md:83-85` says the fee "goes back if the produce is collected another way", which the code does not do for a job that has a driver. The stuck driver and buyer also cannot have their accounts removed (`privacy.ts:152-174`).

### MON-5: duplicate of FLOW-6 for `DISPUTED`, with one addition
Addition: every order is created with `agreedTotal` (`offers.ts:883-885`), so grades A, B and C pay the same (`gradingFlow.ts:146`). A dispute therefore cannot raise the farmer's pay; its only new outcome is REJECT on the re-grade. Whether to offer "dispute" at all while every band pays the same is an owner decision. Proposed: after a deadline in `DISPUTED`, let the sweep restore the first grade as final.

### MON-6: Manual rail: late money cannot be recorded, and reviewer inputs have no guard
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/paymentFlow.ts:156-163`, `:277-292`, `:480`, `:595-606`; `packages/core/src/domain/settlement.ts:643`; `apps/server/src/routes/api/admin.ts:34-48`.
- **How to trigger:** (a) a buyer's hold is marked failed twice and the order is cancelled; then the money turns up: every payment row is `failed`, so `settlePaymentByHand` refuses it and `recordRefundSent` refuses because nothing is owed; the money sits in F2M's wallet with no ledger line and no refund task. (b) A hold marked successful by mistake cannot be undone. (c) Settling books the row's amount; there is no field for what actually arrived. (d) Same as AUTH-2.
- **Fix (proposed):** (d) require `deduction` when the claim is `awaiting_review`; (a) a reviewer action "money received for a closed order"; (c) an optional `amountReceived`. Items (a) to (c) are new features, recorded as recommendations.

### MON-7: Manual rail: a cancelled order keeps asking the buyer to pay
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/paymentFlow.ts:331-356`; `packages/core/src/domain/deals.ts:395`; `apps/server/src/routes/api/contracts.ts:155`; `packages/core/src/domain/combined.ts:212-214`, `:274-276`, `:312-322`; `packages/core/src/domain/logistics.ts:964`, `:973-981`; `docs/PILOT.md:14`, `:25`.
- **How to trigger:** (a) a manual hold is pending when its order or job is cancelled; the payment row stays pending, so the order page still shows where to pay and the reviewer's list still shows a "collect" task; if the buyer pays, the books handle it (received and owed back) but real money makes a pointless round trip. (b) `docs/PILOT.md` says a manual payment never fails by itself, but `recoverCombinedOrders` gives up an unpaid combined part after 6 to 48 hours.
- **Fix (proposed):** return pay instructions only while the order is `ACCEPTED` or `FUNDING_FAILED` (job: `ASSIGNED` or `FUNDING_FAILED`).

### MON-8: Reviewing a transport claim always releases the driver's whole fee
- **Severity:** Low. **Status:** needs decision (the auditor's own assessment: an owner decision, in the same family as the fee on a rejected order, `docs/plans/overnight-backend.md:134`).
- **Location:** `packages/core/src/domain/settlement.ts:52`, `:353`, `:631-674`.
- **Evidence:** `await payDriver(c.id, { type: 'system' }).catch(() => {});` after any decision on a "not delivered" or "damaged" claim; the decided deduction is taken from the farmer.

### MON-9: Driver payouts are created by check-then-insert with no lock
- **Severity:** Low. **Status:** suspected (needs two overlapping sweep passes; same as REL-L1).
- **Location:** `packages/core/src/domain/logistics.ts:714-739`, `:769-782`, `:883-884`; `packages/core/src/domain/settlement.ts:143`; `apps/server/src/jobs/sweep.ts:140-146`; `apps/server/src/routes/api/dev.ts:28-31`.
- **Fix (proposed):** wrap the check and insert in a transaction with an advisory lock on the job, as `payFarmer` does.

### MON leads (lower confidence, not ranked)
- **MON-L1.** `pollPaymentsOnce` applies the pending timeout to disbursements too (`paymentFlow.ts:256`); harmless on mock and manual, but a real rail would re-send a payout that was only slow.
- **MON-L2.** `payFarmer` checks amounts under its lock but not the order's state, and `refundHold` reads `farmerPaid` outside that lock (`paymentFlow.ts:98-99`). No realistic interleaving found.
- **MON-L3.** `postJournal` accepts balanced negative lines (`ledger.ts:38-49`).
- **MON-L4.** On the manual rail an `ASSIGNED` job waits for the fee with no clock; a buyer who never pays can park a hired driver.
- **MON-L5.** `claimCase.order.advancePaid` is the formula advance (`settlement.ts:471`), not what was sent.

---

## PRIV: personal data exposure and privacy

Reported by the PRIV auditor (read-only). Nothing Critical or High.

Checked and found nothing:
- **Public routes.** Every handler in `routes/api/{public,prices,registries,outlook,advice,privacy}.ts`: responses hold prices, counts, market and region names only; reporter keys and phones are never returned; outlooks are withheld below a minimum number of people.
- **Ids and enumeration.** All ids come from `crypto.randomUUID()`; lot codes are accepted by no route without login; a deleted account shows no name on the trace page.
- **Before a deal, buyer about farmer.** Name, community, district, region, whole-kilometre distance from the buyer's fixed point, photo and standing; no landmark, no GPS; the phone only for USSD and voice listings (D-036). Search does not match on phone or landmark.
- **Before a deal, farmer about buyer.** Company or name, region, whole-kilometre distance; no phone, no GPS.
- **After a deal.** Non-parties get 403 or 404; phones show only while the order is paid and open; the landmark goes only to the assigned driver in working states (PRIV-7 is the one exception).
- **Driver position.** Readable by that deal's buyer and farmer and by staff only; only the latest point is stored; cleared when the job leaves the road states and after 6 hours.
- **Media keys.** Photos and practice recordings use random UUIDs; photos are re-encoded without metadata.
- **Staff-only data.** Verification notes, reviewer ids, risk flags, strikes, private case notes and `payments.raw` reach no non-staff response.
- **Messages.** Each message naming a person or carrying a phone goes to a party of that offer, deal, job, inspection or invitation.
- **Logs.** The request serializer logs method, redacted URL, host and address; no bodies or headers (PRIV-5 is the exception).
- **Error responses.** Unknown errors answer a fixed 500; validation errors echo only the caller's own input.
- **Caching.** Every `/api` JSON GET gets `private, no-cache`; the service worker never caches `/api`.

Could not assess: whether schema `f2m` is reachable through Supabase's Data API with the public key (a project setting; worth one look at Settings, API, Exposed schemas); whether the live `media` bucket can be listed; how guessable carrier-hosted recording URLs are; who can read the hosting provider's logs and for how long.

### PRIV-1: duplicate of ACC-2
A second auditor reached the same path independently and added: the web sends the device's GPS as the pin (`apps/web/src/components/Tracking.tsx:216`); the decay distance in the score is public in `GET /api/registries`, so the 0.1 km rounding can be removed from the unrounded `score`; `packages/core/src/domain/market.ts:101` is a fifth place to coarsen; a cancelled order puts a pinned listing back on the market (`contractMachine.ts:221-227`, `:240-245`). Merged into ACC-2.

### PRIV-2: A completed deletion leaves the person's name, phone, photos and recordings
- **Severity:** Medium. No new access opens, but a person told their account is gone stays identifiable to other users through the API and through public file links.
- **Status:** suspected.
- **Location:** `packages/core/src/domain/privacy.ts:222-340` (recordings at `:255-257`, `:336-339`); `packages/core/src/domain/voiceListings.ts:239`, `:306`; `apps/server/src/ivr/machine.ts:246-250`, `:292`, `:299`; `packages/core/src/domain/notifications.ts:127-134`; `packages/core/src/domain/buyerNotifications.ts:35-42`; `apps/server/src/routes/api/notifications.ts:9-23`, `:38-41`; `packages/core/src/domain/photos.ts:55`, `:95`; `packages/core/src/domain/groups.ts:212-219`, `:270-284`; `docs/PILOT.md:116-119`; `docs/OVERVIEW.md:324`.
- **Evidence:** `await tx.delete(notifications).where(eq(notifications.phone, phone));` (their own inbox only); `const key = /recordings\/[\w-]+\.(wav|webm)$/.exec(ref ?? '')?.[0];` against `audioRef: input.heard.map((h) => h.audioRef).filter(Boolean).join(' ') || null,` (the column holds several URLs joined by spaces; the pattern is anchored at the end, so only the last is removed); `remove(` is called only at `privacy.ts:338`, so no photo file is ever deleted.
- **What remains after completion:** stored messages addressed to other people that name the person, some with their phone (`sms.jobAssigned`, `sms.groupInvite`, `sms.bidReceived` and others, read through `GET /api/messages` and `GET /api/notifications`); the free text of claims and dispute notes; the name of a group they ran; photo files in the public bucket; all but the last recording of each voice listing, and recordings referenced only in call state; voice clips that speak their name; `hearing:<callId>` settings (REL-8); the inspector row (AUTH-4).
- **Root cause:** deletion clears rows keyed by the person's own id or phone. It does not follow copies written into other people's rows, files in storage, or call state.
- **Fix (proposed):** split `audio_ref` on spaces and add the URLs in `voice_calls.state._heard`; delete the farmer's listing photo rows and files; delete `hearing:<callId>` settings for their calls; blank the name and phone in other people's stored messages; correct `docs/PILOT.md`, `docs/OVERVIEW.md` and the privacy notice to say what stays.
- **Already known?** In part: MoMo numbers kept, the Supabase login and carrier recordings as manual steps, and staff roles that cannot ask for deletion are recorded. The rest is not.

### PRIV-3: The public trace page shows every order's event history on a lot
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/server/src/routes/api/public.ts:23-32`, `:104-123`, `:141`; `packages/core/src/domain/trace.ts:50-57`; `packages/core/src/db/schema.ts:449-493`.
- **Evidence:** `const allowed = PUBLIC_PAYLOAD_FIELDS[e.type] ?? [];`: the whitelist limits payload fields per event type but not which event types are public; an unlisted type passes with an empty payload.
- **How to trigger:** lot ids cannot be guessed, but every buyer gets them from the market list and each photo link contains one. `GET /api/public/trace/<lotId>` with no login returns every event of every order on the lot with time and actor type (`FUNDS_HELD`, `FUNDING_FAILED`, `REFUNDED`, `DISPUTE_OPENED`, `CLAIM_RAISED` and others) beside the farmer's first name and district. No amounts, phones or buyer names.
- **Fix (proposed):** drop events whose type is not in an explicit public list before mapping.

### PRIV-4: Group invitations tell any farmer login whether a phone number is a registered farmer
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/groups.ts:99-133` (lookup at `:101-102`, caps after it at `:124-128`); `apps/server/src/routes/api/groups.ts:55-60`.
- **How to trigger:** `POST /api/farmer/groups/<id>/invites {phone}`: an unregistered number answers 404 `NOT_REGISTERED`; after the daily 30, a registered number answers 409 `TOO_MANY_INVITES` with no text sent, so checking continues silently at up to 60 numbers a minute.
- **Fix (proposed):** check the caps first and count every attempt; answer an unregistered number the same way as a sent invitation.

### PRIV-5: A failed database query is logged with its full parameter values
- **Severity:** Low. **Status:** suspected (traced through drizzle-orm 0.45.2 and pino-std-serializers source; not observed at run time).
- **Location:** `apps/server/src/buildServer.ts:72`, `:243`; `apps/server/src/routes/ussd.ts:28`; `apps/server/src/routes/voice.ts:158`; `apps/server/src/jobs/sweep.ts:191-192`, `:215`, `:221`; `packages/core/src/diagnostics.ts:88-96`; `node_modules/drizzle-orm/errors.js:10-20`.
- **Evidence:** drizzle builds the error message as `Failed query: <sql>` then `params: <values>` and sets `query` and `params` on the error; pino's standard error serializer copies every enumerable property. The first statement of every USSD request is the lookup by phone, so a database blip writes callers' numbers to the host log; a failed `notifications` insert writes the phone and the whole SMS text.
- **Fix (proposed):** an `err` serializer in the logger options that keeps type, code, stack and the message cut before `params:`, and drops `query` and `params`; in `sweep.ts:191` store the error's name or code, not its message.

### PRIV-6: Abandoned phone sessions and call records keep personal data with no time limit
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/server/src/ussd/machine.ts:106-125`, `:159-161`, `:200-202`, `:221-232`; `apps/server/src/ussd/screens/driver.ts:36`, `:88`; `register.ts:41`; `apps/server/src/ivr/machine.ts:137`, `:246-250`, `:292`, `:299`; `packages/core/src/domain/voiceCalls.ts:251-263`; `apps/server/src/jobs/sweep.ts:76-105`.
- **How to trigger:** someone starts registering on USSD and the session drops: the `ussd_sessions` row holds the phone, the typed name and, for a would-be driver, the PIN in clear, until the same phone dials again. Every answered call keeps up to 12 heard items (transcript, English, recording URL) in `voice_calls.state` after the call has ended. People who never finish registering have no account, so no deletion request can reach these rows.
- **Fix (proposed):** one sweep step that deletes `ussd_sessions` older than a day and `hearing:%` settings older than an hour, and blanks `voice_calls.state` for calls finished more than a set number of days ago (the owner picks the number).

### PRIV-7: The buyer's transport route returns the driver's phone in every job state
- **Severity:** Low. **Status:** suspected (same as ACC-L3).
- **Location:** `apps/server/src/routes/api/logistics.ts:85-110` (line 101), `:160-166`, also `:136`, `:177`, `:183`; contrast `packages/core/src/domain/deals.ts:460`, `:478`.
- **Fix (proposed):** in `jobView`, return the phone only while the job is in `WORKING_STATES` or when the viewer is that driver.

### PRIV-8: The data copy leaves out several kinds of data
- **Severity:** Low. **Status:** suspected.
- **Location:** `packages/core/src/domain/privacy.ts:109-135`; `apps/server/src/routes/api/privacy.ts:38`.
- **Missing from `GET /api/privacy/export`:** voice listings and call records; photos; offers and bids; the claims and dispute notes the person wrote; payments and payouts; ratings received and verification standing; price watches; the text of their support cases; driver strikes and price reports they filed.
- **Fix (proposed):** add the missing categories, or name them in the notice as available on request.

### PRIV leads (lower confidence, not ranked)
- **PRIV-L1.** The unrounded `score` lets a buyer derive a farmer's settled-to-cancelled ratio (`matching.ts:71-74`).
- **PRIV-L2.** Voice clip keys are a SHA-256 of the spoken text (`providers/tts/index.ts:93`), so a clip speaking a name can be fetched from the public bucket by anyone able to reproduce the sentence.
- **PRIV-L3.** API answers carry `private, no-cache`, not `no-store`, and the offline copy stays in `localStorage` up to 3 days on a shared phone.
- **PRIV-L4.** The alert preview shows a USSD or voice seller's phone for a contract in any state (`apps/server/src/routes/api/engine.ts:250`).

---

## WEB: the web client and its contract with the server

Reported by the WEB auditor (read-only; nothing run in a browser). **The contract itself is sound: all 176 `api()` call sites and 9 raw `fetch` sites were matched against the 185 server routes; no missing route and no wrong method. Request bodies match the zod schemas. The only two mismatches are WEB-8 and WEB-9.**

Checked and found nothing:
- **Double submission.** Every money or consent button guarded only by a busy flag hits a route that is state-guarded or locked on the server (the one gap is WEB-4).
- **Offline outbox.** Only non-paying driver steps are queued; replay reads the sale first; items are scoped to their owner's user id; 401, 429 and 5xx mean "later".
- **Tokens.** Kept only in localStorage by Supabase, attached only to same-origin `/api/...` paths, never in a URL.
- **Sim or mock sign-in in a production build.** Gated by `import.meta.env.DEV`.
- **React Query.** No mutation retries; reads retry once for network or 5xx only; no write runs in a query.
- **Location sharing.** Stops on arrival, refusal and Log out, and in other tabs (WEB-3 is the exception).
- **Service worker.** Never caches API or media; pages are network-first; no private data in its cache.
- **Client-only protection.** Every role-specific page calls routes with the matching server guard.
- **Links and navigation.** `?next=` goes through `safeNext`; every `target="_blank"` has `noopener` or `noreferrer` or is same-origin.
- **HTML injection.** No `innerHTML`, `dangerouslySetInnerHTML`, `eval` or similar in web source.
- **CSP content.** No `unsafe-inline` or `unsafe-eval` for scripts; `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'self'`.
- **Storage left after Log out.** Saved screens and inspection drafts are removed; the outbox is kept but owner-scoped; no source maps in the build.

Could not assess: nothing was executed (WEB-1 to WEB-3 and WEB-5 are traced in source and in the installed library files); the hosted site was not fetched, so it is not confirmed that `/probe.html` is served there; Supabase project settings (token lifetime, refresh-token rules).

Addition to CFG-2 from this auditor: the host's 413 is not F2M's JSON, so `apps/web/src/api.ts:1229-1237` shows "F2M had a problem. Nothing was changed. Try again in a minute." The person is told to retry an upload that can never succeed.

### WEB-1: `/probe.html` runs any script passed in its `path` parameter on the web app's own origin
- **Severity:** High. One opened link runs an attacker's script with the signed-in person's stored login (refresh token included) and the API; a reviewer who opens it hands over the reviewer desk. It needs the target to open a link, so not Critical.
- **Status:** fixed in `a4fee6f`. Confirmed by a second, independent trace (the lead auditor): `git ls-files` lists `apps/web/public/probe.html`; `apps/web/dist/probe.html` exists after the baseline build; the CSP rule in `apps/web/vercel.json:14` excluded `probe\.html`; the script assigns `params.get('path')` to the iframe's `src` unchecked. A test that runs the page's own script with hostile `path` values failed before the change (`javascript:alert(origin)` was framed) and passes after it; a second test requiring every HTML file in `public/` to carry the policy failed before and passes after. Not run in a browser; the live site was not fetched.
- **Fix applied:** the page now frames only a value that starts with a single `/` (not `//` or `/\`), and the CSP exemption is removed, so on the host its inline script is blocked outright (the page is a development helper; the Vite dev server does not apply `vercel.json`). Deleting the file is listed under "Needs a decision".
- **Location:** `apps/web/public/probe.html:8-9`; `apps/web/vercel.json:14` (the CSP rule's `source` excludes `probe\.html`), `:73-74`; `apps/web/public/sw.js:6`, `:72`; `apps/web/dist/probe.html` (present in the build output; tracked since `e9b7810`); `apps/web/src/lib/supabase.ts:50` (the login is kept in localStorage).
- **Evidence:** `const params = new URLSearchParams(location.search);` then `document.getElementById('f').src = params.get('path') || '/market';`
- **How to trigger:** a signed-in person opens `https://<web host>/probe.html?path=javascript:<code>`. The iframe's blank document has the page's origin, so the code can read `localStorage` and call `/api/...` as that person; with no CSP on the page, nothing stops it sending the token elsewhere. `?path=https://elsewhere` also frames any outside page under the F2M address.
- **Root cause:** a development helper sits in `public/`, so every build ships it. When the CSP was added (`2a5f115`) the page was exempted because its inline script has no hash, rather than removed.
- **Fix (proposed):** delete `apps/web/public/probe.html` and remove `|probe\\.html` from the CSP rule (deleting a file needs the owner's decision). Without deleting: accept only a same-origin path.

### WEB-2: "Log out" with no signal and an expired token leaves the login on the device
- **Severity:** Medium. Needs a shared phone, no signal, and an access token past its lifetime. **Status:** suspected (traced through the web code and the installed `@supabase/auth-js` 2.112.4 source).
- **Location:** `apps/web/src/lib/session.ts:267-273`, `:96-101`; `apps/web/src/components/Layout.tsx:473-485`; `apps/web/src/pages/Admin.tsx:108`, `Inspector.tsx:84`, `ReportPrice.tsx:50`; `node_modules/@supabase/auth-js/dist/module/GoTrueClient.js:3418-3421`, `:2558-2579`, `:4274-4310`; `apps/web/src/pages/Login.tsx:792`, `:803-808`.
- **Evidence:** `await (await getSupabase())?.auth.signOut();` (the result is ignored); the library returns before removing the session when it could not load it for a network reason.
- **How to trigger:** a driver or inspector works offline until the access token has expired, taps Log out, sees the login form and hands the phone on. When signal returns, the library renews the login and `Login.tsx:792` sends whoever holds the phone into the previous person's home.
- **Fix (proposed):** in `signOut()`, if the call returned an error or a stored session remains, remove the `sb-<ref>-auth-token` key directly and reload to `/login`.

### WEB-3: A login the server could not verify for a moment is answered 401 and treated as gone
- **Severity:** Medium. **Status:** suspected. The server half is AUTH-5.
- **Location:** web: `apps/web/src/api.ts:1187-1188`, `:1208-1213`; `apps/web/src/lib/session.ts:71-80`, `:109`; `apps/web/src/lib/locationShare.ts:151-156`; `apps/web/src/lib/offline.ts:102`; `apps/web/src/main.tsx:130`. Server: `apps/server/src/buildServer.ts:150-155`, `:165-166`, `:183-186`; `packages/core/src/auth/tokens.ts:34-36`.
- **How to trigger:** (a) a driver is sharing a trip; the access token expires while the phone has no signal; renewal fails; signal returns inside the minute the library keeps handing back that failure; the next position post goes out with no Authorization header, the server answers 401, and sharing is switched off and forgotten with no message. (b) A server instance cannot fetch Supabase's key set; every signed-in request gets 401; the web sends the person to `/login`, wipes a driver's or inspector's saved offline screens and stops sharing.
- **Root cause:** 401 means both "not signed in" and "could not check" on both sides.
- **Fix (proposed):** web: for non-public paths, when there is no access token but a stored session exists, do not send; treat as a network failure; on `AUTH_LOST_EVENT`, stop sharing only when no stored session remains. Server: answer 503 when the key set could not be fetched.

### WEB-4: Posting a buyer request has no duplicate protection
- **Severity:** Medium (lower end). **Status:** suspected.
- **Location:** web: `apps/web/src/components/DemandForm.tsx:131`, `:281`, `:302-311`; `apps/web/src/api.ts:1195`, `:1199`, `:1215-1216`. Server: `apps/server/src/routes/api/demands.ts:22-42`; `packages/core/src/domain/demands.ts:97-126`; `packages/core/src/domain/matching.ts:150-157`, `:179-200`. Protected equivalent: `apps/web/src/pages/FarmerDashboard.tsx:296` with `apps/server/src/routes/api/farmerPortal.ts:53`.
- **How to trigger:** a buyer posts a request on a weak connection; the server inserts it and runs matching, which bids and texts farmers before it answers; the reply is lost; the form says "Try again"; the second tap creates a second identical request whose matching bids on the next best listings, so more farmers get offers for a need that does not exist.
- **Root cause:** the listing form got a `clientKey` last week; the request form did not.
- **Fix (proposed):** add an optional `clientKey` to `createDemandSchema` and `createDemand`, returning the existing request for the same buyer and key as listings do; the web sends one key per opened form. This adds a column, so it is an additive schema change.

### WEB-5: The sign-in library accepts a login from the page address
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/web/src/lib/supabase.ts:31`; `node_modules/@supabase/supabase-js/dist/index.mjs:39-40` (`detectSessionInUrl: true`, `flowType: "implicit"`); `node_modules/@supabase/auth-js/dist/module/GoTrueClient.js:381-424`, `:3287-3324`.
- **How to trigger:** someone signs up, copies their own tokens and sends a signed-in person `https://<web host>/#access_token=...&refresh_token=...`. On load the client saves that session over the stored login; the person is now working in the sender's account.
- **Fix (proposed):** `createClient(url, key, { auth: { detectSessionInUrl: false } })` (F2M signs in by phone and password only).

### WEB-6: The automatic sign-out path keeps the previous person's cached screens
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/web/src/main.tsx:109-111`, `:130`; `apps/web/src/components/Layout.tsx:483` (the only `queryClient.clear()`); `apps/web/src/lib/offline.ts:60-62`.
- **Fix (proposed):** clear everything except `['account']` and `['registries']` when the account goes to signed out or its id changes.

### WEB-7: The header rules skip every path that merely starts with `ussd`, `ivr-tester` or `health`
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/web/vercel.json:4`, `:14`, `:73-74`; `apps/web/public/sw.js:6`, `:56-64`; `apps/web/src/lib/headers.test.ts`.
- **Evidence:** `"source": "/((?!api/|ussd|ivr-tester|voice/|photos/|tts/|recordings/|health).*)"`, where three prefixes have no `/` or end anchor, so `/healthz` or `/ussd-x` serves the app shell with no security headers.
- **Fix (proposed):** anchor the three prefixes and add look-alike paths to the header test.

### WEB-8: Pool Builder reads only the first 60 lots on the market
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/web/src/pages/Consolidate.tsx:63-74`; `apps/server/src/routes/api/market.ts:24`, `:46-47`, `:145`.
- **Fix (proposed):** take crops from the registries, request `?crop=<code>` and follow `nextOffset`.

### WEB-9: Buyer alerts are sent without `templateKey`
- **Severity:** Low. **Status:** suspected.
- **Location:** `apps/server/src/routes/api/notifications.ts:13-21`; `apps/web/src/components/Layout.tsx:91`, `:137`, `:227`, `:236`.
- **Fix (proposed):** add `templateKey: n.templateKey` to the route's map.

### WEB leads (lower confidence, not ranked)
- **WEB-L1.** Accepting an offer on the web sends no expected price or units (`apps/web/src/components/OfferThread.tsx:177-179`); same root as FLOW-2.
- **WEB-L2.** `apps/web/src/lib/live.ts:82` ends the live-stream loop for good when there is no access token once.
- **WEB-L3.** Reviewer refund sheet: after a lost reply on a part refund, the `DUPLICATE_REFERENCE` path offers "One transfer covered both: record it" (`apps/web/src/pages/Admin.tsx:2140-2170`), which would record the same part amount a second time while still within what is owed.
- **WEB-L4.** The web never reads `Retry-After` on a 429.
- **WEB-L5.** `GET /api/messages` reads texts by phone number; under K2 a web sign-up with someone's number reads that number's texts.


---

## Verification (second pass, by fresh verifiers that did not write the findings)

Each verifier was told to try to disprove the claim, quote the code itself, and propose the smallest failing test.

### Matching and location (verifier V3)

- **INP-1: CONFIRMED, High.** zod 4.6.7 `.int()` is the `safeint` format (`node_modules/zod/v4/core/checks.js:121`, `Number.isSafeInteger`), so a base up to about 9.007e15 passes the route. `expandPriceTerms` (`packages/core/src/domain/types.ts:63-68`) divides by the minimum band's multiplier, so with min band C any base above about 6.31e15 produces an A price above `MAX_SAFE_INTEGER`. The terms are inserted unchecked and outside a transaction; `matching.ts:175` then parses them and throws, so the buyer gets 400 and the row stays `open`. `runMatching({lotId})` loads open requests of every crop, so every new listing (web, USSD, voice) is saved and then reported as failed; `GET /api/farmer/requests` answers 400 for every farmer; the sweep's matching step fails every pass. No reviewer route can cancel a request; it lasts up to the window (60 days for grains) and can be re-posted. Fix check: validate the expanded terms and a price ceiling in core `createDemand` (core callers bypass the route) and add `.max` to the route; do **not** tighten `priceTermsSchema` itself, which also reads stored contracts; per-request isolation in `runMatching` as defence in depth.
- **FLOW-7: CONFIRMED, Medium, with corrections.** No price check against the request's terms; the hold makes the request `fulfilled` at once. Re-offering after a rejection is tested, intended behaviour (`offers.test.ts:394-412`), so the proposed fix would break a test and is easy to get round. Worse than claimed: `unitsAvailable` ignores kilos held by open offers and listing quantity has no maximum, so one large listing can hold every request of its crop. Fix needs a product rule (hold limits or a price band): **needs decision**.
- **FLOW-9: CONFIRMED, raised to Medium.** `acceptProposal` never checks `windowEnd`; a fully held request never expires; counters reset the offer clock. A buyer can be held to, and charged for, an order after the window they set. Fix: refuse in `acceptProposal` when `windowEnd` has passed; cap request offers' `expiresAt` at `windowEnd`.
- **ACC-2 / PRIV-1: CONFIRMED, Medium.** Only listings that already sold part of their stock and were pinned carry an exact point. `coarsePoint` is used only for transport quotes. Fix: coarsen the listing's point in the candidate and match paths, whole-km distances, round the returned score, bound `gpsLat`/`gpsLng`; some tests asserting 0.1 km distances may need updating.
- **ACC-3: PARTLY CONFIRMED, Low.** Phones are gated separately (`deals.ts:459-475`): when a job is cancelled because the order died, no phones show. The only exposure is a job whose fee collection failed on an order still live, and that driver already had the numbers. Seeing the deal is intended (`ratings.ts:57`). Fix: require `LIVE_JOB` (which includes DELIVERED and PAID) in `roleFrom`.
- **Related, from V3:** a grade-C listing can answer an A-only ordinary request and hold its kilos; `pricePerUnit` on proposals and counters and listing `unitQty` have no upper limit, so `units * pricePerUnit` can exceed the safe-integer range (not traced further); a combined INP-1 request also breaks `listGroupRequests`.

### Phone and carrier (verifier V2)

- **AUTH-1 / PHN-1: CONFIRMED, High.** `carrier.ts:15` adds the token whenever it is set; `carrier.ts:21` admits everything while the simulator is on; an anonymous `POST /voice/answer` with any valid Ghana number (registered or not) reaches `promptResponse`, which writes `callbackUrl` with the token into `<GetDigits>`, `<Record>` and `<Redirect>`; the practice phone reads that attribute (`Phone.tsx:679-680`). Logs are redacted. `docs/HOSTING.md:70` sets the token from the first test deploy (simulator on), and no document says to replace it when the simulator is switched off. With the token, anyone can act as any farmer or driver on USSD and voice (accept offers, confirm pickup, agree grades, accept claim deductions, driver job moves); no screen changes the MoMo number. Nothing in simulator mode needs the token in the URL. Fix check: `carrier.test.ts:56-62` runs with the simulator on and must set it off.
- **FLOW-2: CONFIRMED, Medium.** The screen stores only the offer id; accept takes no expected terms; the compare-and-set compares against the row already holding the counter; there is no confirm screen. Voice and web are not affected. Addition: keys 2 and 3, never shown on the buyer-turn screen, silently act as counter and reject after the turn flips.
- **FLOW-5: CONFIRMED, Medium, narrowed.** True for USSD. The voice grade and claim calls, the buyer's and driver's web pickup and the farmer's web portal reach the older order, but `sms.graded` sends the farmer to "My lots", the path that cannot.
- **INP-3 / PHN-2: CONFIRMED, Medium.** No sanitiser between the stored name and the SMS, voice or USSD sinks; no route updates a name later; group names are partly cleaned (whitespace collapsed, 60 characters). A C0 control character makes the bid call's XML ill-formed. Fix check: validate at the route (not in `registerFarmer`/`registerBuyer`, which many tests call directly); existing fixtures use plain names.
- **PHN-3: CONFIRMED, Medium.** Each new bid gets a new call (dedupe on offer id); no per-phone cap on SMS; `placePendingVoiceCalls` never reads the offer; the bid flow does handle a closed offer (`bidGuard` → `voice.offer.gone`), but the phone still rings, up to twice.
- **PHN-4: CONFIRMED, Low to Medium.** Additional trigger: "300 cedis, not negotiable" also returns null, because `NO_PRICE` matches "negotiable", which clears the asking price (`lots.ts:35`, `:278`). A misheard price also feeds `observePrice(source: 'ask')`. Nothing sells without the farmer accepting each offer.
- **INP-5 / PHN-8: PARTLY CONFIRMED, Low.** Reachable only with the carrier token (Medium together with AUTH-1); only `SpaceAsrProvider` fetches; nothing returns to the caller (errors swallowed, bytes sent to the owner's Space); memory unbounded.

### Reliability (verifier V4)

- **REL-2: PARTLY CONFIRMED, Medium.** Any send error marks the row `failed` for good and diagnostics count only `pending`. Corrections: timeouts are deliberately not retried (the message may already be on its way); the farmer's web inbox lists every message whatever its status; the most important farmer events also queue a voice call. Intended behaviour per `notifications.test.ts:165-177`. Smallest fix: diagnostics count failed texts in the last 24 hours.
- **REL-3: PARTLY CONFIRMED, lowered to Low.** No pass deadline and `dueEvery` marks before the work are true; but the fast lane covers payments, SMS and calls every 20 s, settlement and releases run before the slow tail, and a killed pass's lease clears within about 35 s.
- **REL-4: PARTLY CONFIRMED, lowered to Low (demo only).** `/api/dev/sweep` has `mockMoneyOnly`, so it is closed with manual payments. On the demo, following `docs/DEMO.md` (skip ahead 25 hours) silences outlook scoring for about 49 hours and the price fetch for about 45; skips over 60 days delete flags.
- **REL-6: CONFIRMED, Low.** Messages are delayed to once a minute by the slow lane, not lost.
- **AUTH-5 (and the server half of WEB-3): CONFIRMED, raised to Medium.** jose's cached keys expire after 600 s and a failed reload does not fall back to stale keys, so a key-server hiccup of 5 s or more from the function's region signs everyone out and stops drivers' live location, with nothing logged. jose's infrastructure errors (`JWKSTimeout`, `ERR_JOSE_GENERIC`, raw `TypeError`) are distinguishable from bad-token errors. The web already shows "try again" for any non-401 failure of `/api/account/me`, so a 503 needs no web change.
- **CFG-2: CONFIRMED, Medium.** No client size check anywhere; `lightenPhoto` falls back to the original file if it cannot shrink it; a non-JSON 413 is shown as "Nothing was changed. Try again in a minute", which cannot help.
- **WEB-4: CONFIRMED, Medium.** Listings use a nullable `client_key` with a partial unique index; the same can be added additively for requests.
- **PRIV-2: PARTLY CONFIRMED, lowered to Low.** Recording files exist only through the simulator's upload (real carrier recordings stay with the carrier), so the anchored-regex bug affects the demo only, though `docs/OVERVIEW.md:324` promises recordings are removed. Photos are not removed, but no document promises it. Other people's stored messages keep a deleted driver's name and phone (`sms.jobAssigned`), which `docs/PILOT.md:116` contradicts. `hearing:<callId>` is left only for a call abandoned mid-hearing.

### Grading and money (verifier V1)

- **FLOW-1 / ACC-1 / INP-2 / MON-2: CONFIRMED, High.** All three routes are buyer-only; the buyer can confirm pickup alone (only the combined-order guard applies); `commitGrade` refunds a REJECT in the same transaction; `disputeGrading` needs `GRADED`; a farmer's unassigned inspection request does not hold the grade. The mock hash covers the **re-encoded** stored files, which the buyer downloads from the public URL returned by the upload and by `GET /contracts/:id`, newest first, so the buyer can compute it offline before calling `/grade`. No cap on photos. Stronger than reported: under `hf`, `hfProvider.ts` sends every photo and stops on any 4xx, so a buyer can likely force the predictable fallback by uploading enough photos (not tested against the host). On the manual rail the refund is listed for a reviewer under `/api/admin/refunds` with nothing marking it suspect; no advance exists yet; the listing goes back on the market. The instant refund is intended by an existing test (`gradingFlow.test.ts:162`). Fix check: refusing to commit a mock-provider grade unless the simulator is on or payments are mock closes the stand-in route with no existing test broken (test setup pins the simulator on); gate on `config`, not on the installed provider's name. Side effect: on the pilot settings orders then wait at `PICKUP_CONFIRMED` for a real model or an inspector, which has no clock (FLOW-6), so it needs a `configWarnings` line. The second root cause (a first REJECT, even from a real model on buyer-chosen photos, refunds with no farmer step) is a product rule: **needs decision**.
- **MON-1: CONFIRMED, lowered to Medium.** Real impact needs the pilot to run on a database holding live mock-funded orders (unknown). A reviewer sees an ordinary "send GHS X to 0xx" task. Fix check: refusing inside `payFarmer`'s lock and in `initiateJobRelease` is the smallest root-cause change; such orders then never settle, so a `configWarnings` line and a "start the pilot on an empty database" step are required with it.
- **FLOW-3: CONFIRMED, lowered to Low.** The window is only between the refund commit and `cancelStaleJobs` in the same pass (longer if that step fails or the pass is cut). Fix: throw in `confirmJobPickup` when the order is dead.
- **FLOW-4 / MON-4: CONFIRMED, Medium, with corrections.** The designed exit exists: the driver can still tap "loaded" then "arrived". The buyer's `/jobs/:id/deliver` settles the order but leaves the job and fee held. New: `BUSY_STATES` includes `FUNDS_HELD`, so the driver is offered no other work indefinitely. Do not simply refund: a farmer's confirm is the designed signal that the driver did collect; the fix is a product rule (treat it as the driver's pickup, or a sweep step that decides): **needs decision**.
- **FLOW-6 / MON-5: PARTLY CONFIRMED, Medium.** The farmer does have one move in `PICKUP_CONFIRMED` and `DISPUTED`: ask for an inspector (a reviewer must assign one; no deadline). For `GRADED` with a live job the farmer has no move. A deadline rule is a product decision: **needs decision**.
- **REL-1 / MON-3: CONFIRMED, Medium for the driver fee.** No caller wraps `payDriver` in a transaction; `confirmJobDelivery` has the same two-commit gap; the four `.catch(() => {})` are confirmed. Fix check: the sweep branch for "delivered, no payout row" needs the advisory lock (no unique index on job payouts); an `ARRIVED`-job step must skip orders with an accepted transport claim pending review, which `settlement.test.ts:434` and `:456` hold on purpose. **MON-3c (advance): Low**; the farmer's money is delayed, not lost (`agreeGrading` re-sends the advance; receipt pays the full total).

## Needs a decision

Each of these needs the owner: a product rule, deleting files, changing live settings, or a credential this audit does not have. Nothing below was changed.

| # | Finding | The decision | Why it is not just fixed |
| --- | --- | --- | --- |
| D1 | K1 | Switch `SIMULATOR_ENABLED` off on the hosted site (and make `false` the default for hosted builds) | Production setting; the public demo depends on it. |
| D2 | K2 | Close or verify sign-up before real users (SMS check or invite list) | Owner chose open sign-up on 2026-12-08; needs a paid SMS sender. |
| D3 | AUTH-1 | Make a new `CARRIER_WEBHOOK_TOKEN` when the simulator is switched off | The current value may already have been served while the simulator was on (5cfdf23 stops that from now on). Credentials and the host are not reachable from here. |
| D4 | FLOW-1 | Whether a first REJECT should wait for the farmer (a dispute window or an inspection) before refunding, and whether the buyer may confirm pickup alone | Product rule; an existing test (`gradingFlow.test.ts:162`) says an instant refund is intended. cf43b01 closes the stand-in grader route only. |
| D5 | FLOW-4 / MON-4 | When a farmer confirms pickup on an order with a driver, treat it as the driver's pickup, or let a sweep step decide | The farmer's confirm is the designed signal that the driver collected; refunding the driver fee could be wrong. |
| D6 | FLOW-6 / MON-5 | Deadlines for `PICKUP_CONFIRMED`, `DISPUTED` and `GRADED` with a live job | Who loses money when a clock runs out is a product rule. |
| D7 | FLOW-7 | Limit how a farmer's offer holds a buyer's request (price floor, one hold per farmer, or a shorter hold) | Changes marketplace rules. |
| D8 | MON-8 | Whether a reviewer can release part of a driver's fee on a transport claim | Product rule. |
| D9 | AUTH-8 | Linking a login to a price reporter's number when staff appoint by phone | Follows from D2. |
| D10 | CFG-3 | Delete or update the four retired deploy files (`render.yaml` and others) that ship with the simulator on | Deleting files. |
| D11 | CFG-9 | Delete ten empty `pg_*` folders in the repository root | Deleting files. |
| D12 | WEB-1 | Whether `apps/web/public/probe.html` (a layout probe) should ship at all | Deleting a file; a4fee6f made it safe. |
| D13 | MON-1 | Start the pilot on an empty database, or mark mock-funded orders before switching payments to manual | Touches live data. |
| D14 | PHN-7 | Remove the driver PIN step, or check the PIN | Changes the phone flow drivers know. |
| D15 | PHN-3 | Whether F2M should still ring a farmer about a bid that was answered, withdrawn or lapsed before the call went out, and whether to cap bid-triggered texts and calls per farmer per day | `ivr.test.ts:158` says the call is meant to go out and tell her the bid is gone; skipping it broke that test, so the change was reverted (LOG 82). |

## Re-audit findings (Phase 6)

| ID | Severity | Status | Summary |
| --- | --- | --- | --- |
| RA-1 | Medium | fixed (e346191) | The stand-in refusal answered 503, which the web shows as a generic error, hiding "ask for an inspector" (`apps/web/src/api.ts:1238`) |
| RA-2 | Low | fixed (3be69d3) | The request price ceiling message was in pesewas and did not say why a price under the limit can be refused |
| RA-3 | Low | won't fix (recommendation) | Bids (`offers.ts:44,48`) and asking prices (`farmerPortal.ts:46`) have no upper limit; pre-existing, harm not traced |
| RA-4 | Low | fixed (773487c) | Matching failures no longer reached the sweep's failure report |
| RA-5 | Low | fixed (4c6c659) | `probe.html` accepted `/<tab>/host`, which becomes `//host`; production CSP already blocked the frame |
| RA-6 | Low | needs decision (D3) | An old carrier token stays valid until replaced |
| RA-7 | Medium | fixed (30fccb6) | A sweep pass threw only its first failed step; a matching step that fails every minute would hide payment, payout and SMS failures |
| RA-8 | Low | fixed (4b182a9) | The ceiling message said grades were "priced up" when the buyer had set each price |
| RA-9 | Low | won't fix | `/api/dev/sweep` (simulator only) answers 500 when a step fails; this is the honest answer |
| RA-10 | Medium | fixed (024fe0f) | A bid past its request's window could still be countered, restarting its clock and keeping the request's kilos held |
| RA-11 | Low | won't fix | While Supabase's keys cannot be fetched, a forged token with an unknown key id gets 503 instead of 401 |
| RA-12 | Low | recommendation | A transport fee skipped by the rail check (9f63b24) is logged but shown on no reviewer screen |
| RA-13 | Low | fixed (0d0a8d3) | NEL and Unicode line/paragraph separators passed the message filter |
