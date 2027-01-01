# Audit log

Commands run and changes made, with results. Times are local (2026-12-17). Secret values are never recorded here.

## Setup

| # | Command or action | Result |
| --- | --- | --- |
| 1 | `git status --short`, `git log`, `git worktree list` | Branch `connect-language-space` at `9b764f4`. One modified file (`docs/plans/overnight-backend.md`, one line) and untracked `.vscode/`. Stopped and asked, as the brief requires. |
| 2 | Owner chose "Commit it, then start". `git add docs/plans/overnight-backend.md`; `git commit` | `4897791` on `connect-language-space`, not pushed. |
| 3 | `git checkout -b audit/2026-12-17` | On `audit/2026-12-17`, base `4897791`. Tree clean except untracked `.vscode/` (never committed, left alone). |
| 4 | Told the other F2M session (`f2m-ea`) that the shared folder changed branch | It replied: no work in flight; it will not edit, test or run the simulation here during the audit. |

## Phase 1: Discover

| # | Command or action | Result |
| --- | --- | --- |
| 5 | Read `package.json` (root, server, web, core), `.gitignore`, `.dockerignore`, `vitest.config.ts`, `tsconfig.base.json`, `.nvmrc` | Recorded in `BRIEF.md`. No lint script. No `.github/` or other CI config. |
| 6 | `git ls-files \| grep -i env`; `git check-ignore -v .env .env.vercel-server` | Only `.env.example` is tracked. `.env` and `.env.vercel-server` are ignored. Key names listed without values. |
| 7 | Counted files in root folders `pg_commit_ts`, `pg_dynshmem`, `pg_notify`, `pg_replslot`, `pg_serial`, `pg_snapshots`, `pg_stat`, `pg_stat_tmp`, `pg_tblspc`, `pg_twophase` | Ten empty, untracked Postgres-style folders in the repository root. Cause not yet traced. |
| 8 | Read `packages/core/src/config.ts`, `db/client.ts`, `testing/setup.ts`, `testing/global-setup.ts`, `auth/tokens.ts`, `domain/accounts.ts`, `domain/carrier.ts` | Recorded in `BRIEF.md`. |
| 9 | Read `apps/server/src/index.ts`, `buildServer.ts`, `api/server.mjs`, `scripts/bundle.mjs`, `routes/api/account.ts`, `jobs/sweep.ts` (head) | Recorded in `BRIEF.md`. |
| 10 | Route inventory: Python scan of `apps/server/src/routes/**` for `app.<method>(` and its guard | 185 routes; 27 without a route-level guard (public reads, webhooks, cron, feed, `/api/dev/*`). |
| 11 | Read `supabase/README.md` and the four SQL files; `Dockerfile`, `Dockerfile.server`, `fly.toml`, `render.yaml`, `apps/web/vercel.json`, `apps/web/vite.config.ts`, `apps/web/src/api.ts` (head), `lib/supabase.ts` | Recorded in `BRIEF.md`. |
| 12 | Installed versions read from `node_modules/*/package.json` | Recorded in `BRIEF.md`. |
| 13 | Wrote `audit/BRIEF.md` | Done. |

## Phase 2: Baseline (at `4897791`)

| # | Command | Result |
| --- | --- | --- |
| 14 | `npm ls --all` | Exit 0. No missing, invalid or extraneous packages. |
| 15 | `npm ci --dry-run` | Exit 0, "up to date". A destructive reinstall was not run: the other F2M session shares this `node_modules`. A from-scratch install on a clean machine is therefore not assessed. |
| 16 | `npm run check` (PowerShell) | Exit 0 in 25 s. No type errors in core, server or web. |
| 17 | `npx vitest run` (PowerShell, one worker) | Exit 0. **99 test files passed, 1,470 tests passed.** 672 s, of which 372 s is per-file setup. |
| 18 | `npm run build -w @ftm/web` | Exit 0 in 5 s. One warning: the `DriverMap` chunk is 1,070 kB (296 kB gzipped). |
| 19 | `node apps/server/scripts/bundle.mjs` | Exit 0 in 13 s. `dist/server.mjs` is 15,784 kB. |
| 20 | Lint | **Not possible: no linter is configured** (no lint script, no ESLint or Biome config, no dependency). Recorded as CFG-6. |
| 21 | `npm audit` | Exit 1. **5 moderate**: `esbuild <=0.24.2` (GHSA-67mh-4wv8-2f99), reached only through `drizzle-kit` → `@esbuild-kit/*` (development tooling; the offered fix downgrades drizzle-kit to 0.18.1, a breaking change); `semver 7.0.0–7.8.5` (GHSA-rfgr-cjwv-66j6). |
| 22 | `npm audit --omit=dev` | Exit 1. **1 moderate** in production dependencies: `semver@7.8.5`, pulled in by `sharp` and `fastify`. |
| 23 | `npm ls semver`; `npm audit fix --dry-run` | The non-breaking fix changes one package: `semver 7.8.5 → 7.8.6`. Not applied yet. |
| 24 | `git status --short` after the builds | Only `.vscode/` and `audit/` untracked. The builds write to ignored folders. |

`npm run vercel-build` and `npm run dev` were deliberately not run: the first runs migrations against whatever `DATABASE_URL` is set, the second reads the developer's `.env`.

## Phase 3: Audit

| # | Command or action | Result |
| --- | --- | --- |
| 25 | Started nine read-only auditors, one per area: route access control (ACC), authentication and staff routes (AUTH), money (MON), trade workflow (FLOW), phone channels (PHN), input handling (INP), personal data (PRIV), web client and API contract (WEB), sweep and reliability (REL). Each was given `BRIEF.md`, the finding format and a no-write, no-run rule. | Running. |
| 26 | Tenth area done directly (CFG: secrets, configuration, deploy, dependencies). Secret scan: `git log --all -p` and all 723 tracked files matched against 14 patterns (JWTs, Supabase keys, Postgres URLs with passwords, Hugging Face, Groq, OpenAI-style, Africa's Talking, AWS, Google, Vercel, private-key blocks, generic `*_KEY/SECRET/TOKEN/PASSWORD=` assignments). Matches printed as kind and length only. | **No secret found in any of the 94 commits or in the tracked files.** The six generic matches are code (`const token = …`), one test token, and the placeholder `JWT_SECRET` in an old `.env.example`. |
| 27 | Read `packages/core/src/db/reset.ts`, `apps/server/scripts/demo-run.ts`, `sim-run.ts` | `db:reset` exits when `DATABASE_URL` is set. `demo` and `sim` blank `DATABASE_URL` before anything loads. |
| 28 | `docker --version` | Docker is not installed here, so the Dockerfiles could not be built. |
| 29 | `ls -ld` on the empty `pg_*` folders | All dated 2026-11-15 10:35, the day the database moved from SQLite to Postgres. Tests do not recreate them. A one-off leftover. |
| 30 | Read `packages/core/src/db/seed.ts` (tables written), `run-setup.ts`, `docs/HOSTING.md` (settings sections) | The seed writes reference data only (regions, crops, units, rubrics, sample market prices, vehicle classes, crop calendar): no people, no logins. 22 SQL migrations match 22 journal entries. |
| 31 | Traced photo uploads: `grep` for `FormData`, `createImageBitmap`, `toBlob` in `apps/web/src`; `req.file()` in `apps/server/src` | Only `FarmerDashboard.tsx` shrinks photos before upload. `ContractDetail.tsx:689` and `Inspector.tsx:348` send the raw file. Recorded as CFG-2. |
| 32 | Web search, vercel.com only: Functions request body limit | Default limit 4.5 MB, `413 FUNCTION_PAYLOAD_TOO_LARGE` above it; a 20 MiB opt-in is in public beta behind `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`. Source: https://vercel.com/docs/functions/limitations |
| 33 | Web search, vercel.com only: static files and rewrites | "Precedence is given to the filesystem prior to rewrites being applied." Source: https://vercel.com/docs/routing/rewrites . Recorded as CFG-5. |
| 34 | Web search, docs.docker.com only: `.dockerignore` matching | Patterns follow Go's `filepath.Match`; a pattern with no wildcard matches only that exact name. Source: https://docs.docker.com/build/concepts/context/ . Recorded as CFG-1. |
| 35 | Wrote `audit/FINDINGS.md` with the CFG area and the two known items K1, K2 | Ten CFG entries: two Medium, eight Low. |
| 36 | ACC auditor reported (107 routes in 15 route files traced from guard to SQL, read-only) | No route lets a caller reach another person's record by id. Four findings: ACC-1 (duplicate of FLOW-1), ACC-2 Medium, ACC-3 Low, ACC-4 Low; five leads. Written into `FINDINGS.md` as suspected. |
| 37 | FLOW auditor reported (trade workflow, read-only) | Consent rule holds on every path that creates an order. Ten findings: FLOW-1 High, FLOW-2 to FLOW-7 Medium, FLOW-8 to FLOW-10 Low; five leads. Written into `FINDINGS.md` as suspected. |
| 38 | AUTH auditor reported (authentication, staff routes, simulator boundary; read-only) | No guard bypass; all 44 staff routes guarded. Eight findings: AUTH-1 High (carrier secret handed out while the simulator is on), seven Low (AUTH-3 duplicates CFG-10, AUTH-7 duplicates CFG-5, AUTH-8 already recorded by the owner). Written into `FINDINGS.md` as suspected. |
| 39 | INP auditor reported (input handling, injection, outbound requests; read-only) | No SQL injection, no HTML sink, outbound fetch guards hold. Eight findings: INP-1 High (one oversized request stops matching), INP-2 and INP-3 Medium, five Low. Written into `FINDINGS.md` as suspected. |
| 40 | REL auditor reported (sweep, transactions, error handling; read-only) | No Critical or High. Nine findings: REL-1 to REL-4 Medium, REL-5 to REL-9 Low; five leads. Written into `FINDINGS.md` as suspected. |
| 41 | PHN auditor reported (USSD and voice; read-only) | Eight findings: PHN-1 High (duplicate of AUTH-1, reached independently), PHN-2 (duplicate of INP-3), PHN-3 and PHN-4 Medium, four Low. Written into `FINDINGS.md` as suspected. |
| 42 | MON auditor reported (money movement; read-only) | No double payment, double settlement or over-refund path found. Nine findings: MON-1 High (mock-funded orders produce real "send" tasks after a switch to manual), MON-2 High (fourth report of the grading problem), three Medium (duplicates with additions), four Low. Written into `FINDINGS.md` as suspected. |
| 43 | PRIV auditor reported (personal data; read-only) | Eight findings: PRIV-1 (duplicate of ACC-2, reached independently) and PRIV-2 Medium, six Low. Written into `FINDINGS.md` as suspected. |
| 44 | WEB auditor reported (web client and API contract; read-only) | Contract sound: 176 call sites and 9 raw fetches matched against 185 routes. Nine findings: WEB-1 High (`/probe.html` script injection), three Medium, five Low. Written into `FINDINGS.md` as suspected. |
| 45 | Started four fresh read-only verifiers, each told to try to disprove a cluster: grading and pickup (FLOW-1/ACC-1/INP-2, FLOW-3, FLOW-4, FLOW-6); phone and carrier (AUTH-1, FLOW-2, FLOW-5, INP-3, INP-5); matching and location (INP-1, FLOW-7, FLOW-9, ACC-2, ACC-3); reliability (REL-1 to REL-4, CFG-2) | Running. |
| 46 | The four verifiers of entry 45 stopped early: they were pinned to the Fable model and hit its usage limit. Restarted as four fresh verifiers on the session model (Opus), with the remaining High and Medium items added (MON-1, PHN-3, PHN-4, REL-6, AUTH-5/WEB-3, WEB-4, PRIV-2). | Running. |
| 47 | WEB-1 verified directly: `git ls-files apps/web/public`, `ls apps/web/dist/probe.html`, read `probe.html` and `apps/web/vercel.json` | Confirmed: tracked, shipped in the build, exempt from the CSP, `iframe.src = params.get('path')` unchecked. |

## Phase 4: Research (sources for the planned fixes)

| # | Question | Answer and source |
| --- | --- | --- |
| R1 | What happens when a Vercel function passes `maxDuration` (REL-3)? | Vercel terminates the invocation and answers 504 `FUNCTION_INVOCATION_TIMEOUT`; background work after the response still counts toward the limit. https://vercel.com/docs/errors/FUNCTION_INVOCATION_TIMEOUT , https://vercel.com/docs/functions/limitations . So a cut-off sweep pass runs no `finally`. |
| R2 | Does `crypto.timingSafeEqual` throw on buffers of different byte length (AUTH-6)? | Yes: `ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH`. https://nodejs.org/api/errors.html , https://nodejs.org/download/release/latest-v24.x/docs/api/all.html (crypto.timingSafeEqual). |
| R3 | Request body limit on Vercel Functions (CFG-2) | 4.5 MB, 413 `FUNCTION_PAYLOAD_TOO_LARGE` (entry 32). |

## Phase 5: Fix (Critical and High, in rank order)

Each fix: a test that fails because of the issue, the smallest change, that test again, then commit. The full suite (11 minutes, one run at a time on this machine) is run at checkpoints covering several commits; each checkpoint lists the commits it covers.

| # | Command or change | Result |
| --- | --- | --- |
| 48 | Added two tests to `apps/web/src/lib/headers.test.ts`; `npx vitest run apps/web/src/lib/headers.test.ts` (PowerShell) | **2 failed, 5 passed**: `probe.html` lacked the policy; `javascript:alert(origin)` was framed. |
| 49 | `probe.html` accepts only a single-slash path; removed `probe\.html` from the CSP exclusion in `apps/web/vercel.json`; reran the same test file | **7 passed.** |
| 50 | `git commit` → `a4fee6f` "Layout probe frames only paths on this site and gets the content policy" | Committed on `audit/2026-12-17`. |
| 51 | Checkpoint: full suite `npx vitest run` (PowerShell), covers a4fee6f | **Exit 0: 99 files, 1,472 tests passed** (baseline 1,470 + 2 new), 867 s. |
| 52 | AUTH-6 and WEB-9 confirmed by reading: `prices.ts` compares string lengths then calls `timingSafeEqual` on the byte buffers; `notifications.ts` response map has no `templateKey`. | Register updated. |
| 53 | INP-1: added a test to `offers.test.ts` (request with base 9e15 at min band C, base 100,001 at A, explicit A 200,000 must be refused; a new listing must still register); ran it | **Failed**: ZodError `Too big: expected int to be <=9007199254740991` from `matchDemand` (`matching.ts:175`) via `createDemand` after the row was stored. |
| 54 | `createDemand` checks the final per-band schedule: safe integers 0..`MAX_PRICE_PER_KG` (100,000, from `priceReporters.ts:55`); `offers.test.ts` rerun | **30 passed.** `npm run check` exit 0. Committed `f1fb99e`. Same root cause elsewhere: no other writer of `demands.priceTerms` (grep). Bids (`offers.ts:44,48`) have no ceiling either but do not block matching: recommendation only. |
| 55 | INP-1 second half: test stores a request with unreadable terms (as a pre-fix row would be), then registers a listing; ran it | **Failed**: `registerLot` threw from `runMatching` (`matching.ts:116`). |
| 56 | `runMatching` wraps each request's match in try/catch, logs `[matching] request <id> skipped`; offers + matching suites rerun | **40 passed.** `npm run check` exit 0. Committed `986ccf8`. |
| 57 | AUTH-1: `carrier.test.ts` URL test now runs with the simulator off; new test: with the simulator on and a token set, `carrierCallbackUrl` and the `/voice/answer` XML carry no token; ran it | **Failed** (`searchParams.has('token')` was true). |
| 58 | `carrierCallbackUrl` adds the token only when the simulator is off; stale comment in `Phone.tsx:265-267`; `docs/HOSTING.md` and `docs/PILOT.md` say to make a new token when the simulator goes off; carrier + `apps/server/src/ivr` tests rerun | **16 passed.** `npm run check` exit 0. Committed `5cfdf23`. Same root cause elsewhere: the only other token use is `carrierRequestAllowed` (already simulator-aware). |
| 59 | FLOW-1 / INP-2: test in `gradingFlow.test.ts`: with `config.PAYMENT_PROVIDER='manual'`, the default stand-in grader and the fallback after a failing real grader must both be refused; a real grader's answer still grades; ran it | **Failed**: the stand-in grade was committed (`status: completed`). |
| 60 | `runGrading` refuses to commit a `provider: 'mock'` result unless `config.PAYMENT_PROVIDER === 'mock'` (DomainError `GRADER_UNAVAILABLE`, 503; the attempt row is marked failed). New `configWarnings` line for real payments with `GRADING_PROVIDER=mock`, its test in `requestErrors.test.ts` (seen failing with the config change stashed), and a `docs/PILOT.md` row. Grading, manual payments, settings warning tests rerun | **8 passed, then 10 passed.** `npm run check` exit 0. Committed `cf43b01`. Gated on payments only (stricter than the verifier's "simulator on or mock payments"): a stand-in grade must not decide whenever money is real, simulator or not. The remaining root cause (buyer confirms pickup alone; first REJECT refunds with no farmer step) is a product rule: Needs a decision. |

## Phase 6: Re-audit

| # | Command or change | Result |
| --- | --- | --- |
| 61 | Round 1: a fresh read-only reviewer (security-reviewer agent, did not write any fix) reviewed `git diff 4897791..HEAD` (a4fee6f..cf43b01) | **No new Critical or High.** RA-1 Medium (new): the web turns any 5xx into a generic message (`apps/web/src/api.ts:1238`), so the 503 from cf43b01 hides "ask for an inspector"; confirmed by reading. RA-2 Low (new): the request ceiling message shows pesewas, and a GHS 750 base at min band C is refused because band A scales above GHS 1,000. RA-3 Low (pre-existing): bids and asking prices have no ceiling. RA-4 Low (new): matching errors no longer reach the sweep's failure report (`sweep.ts:87`). RA-5 Low (new): `probe.html` accepts `/<tab>/host`, which the URL parser turns into `//host`; production CSP blocks the frame. RA-6 Low: an old carrier token stays valid until rotated (documented, D3). Checked and clean: no other grading path reaches the stand-in grader; failed grading rows do not count against the re-grade; no caller runs `runMatching` inside a transaction; the token is still added on both URL builders with the simulator off. |
| 62 | Checkpoint: full suite (PowerShell), covers f1fb99e, 986ccf8, 5cfdf23, cf43b01 | **Exit 0: 99 files, 1,477 tests passed** (1,472 + 5 new), 825 s. |
| 63 | RA-1: `gradingFlow.test.ts` now expects `status: 409`; seen failing; `GRADER_UNAVAILABLE` answers 409; grading tests rerun | **4 passed.** Committed `e346191`. |
| 64 | RA-2: test expects the refusal for base GHS 750 at min band C to say `GHS 1000.00 a kg` and mention better grades; seen failing; message rewritten with `formatGhs`; offers tests rerun | **31 passed.** `npm run check` exit 0. Committed `3be69d3`. |
| 65 | RA-4: test expects `runMatching()` (the sweep's full pass) to throw `1 request could not be matched` after matching the rest; seen failing; the full pass now throws a count after the loop (listing and request callers still never fail) | **40 passed** (offers + matching). `npm run check` exit 0. Committed `773487c`. |
| 66 | RA-5: added `/\t/`, `/\n/`, `/\r/` cases to the probe test; seen failing (1 failed, 6 passed); `probe.html` refuses tab, LF, CR | **7 passed.** Committed `4c6c659`. |
| 67 | RA-3 (bids and asking prices without a ceiling) left as a recommendation: pre-existing, and no traced harm beyond the one thread. RA-6 is D3. | Recorded. |
| 68 | Checkpoint: full suite, covers e346191, 3be69d3, 773487c, 4c6c659 | **Exit 0: 99 files, 1,477 tests passed** (these fixes extended existing tests), 843 s. |
| 69 | Round 2: a fresh read-only reviewer on `git diff cf43b01..HEAD` | **No new Critical or High.** RA-7 Medium (confirmed by reading `sweep.ts:106`): only the first failed step is thrown, and 773487c adds a step that can fail every minute, hiding later payment/SMS failures (masking pre-existing). RA-8 Low: the "priced up" clause is wrong when the buyer set each grade's price. RA-9 Low: `/api/dev/sweep` (simulator only) now answers 500 when a request fails matching. Checked and clean: 409 does not clash with any web 409 handler or retry; only the sweep calls `runMatching()` with no arguments; the probe still accepts paths with queries. |
| 70 | RA-7: new `apps/server/src/sweepFailures.test.ts`; seen failing (2 failed); `sweepFailure()` throws one failure as it was, several as one `AggregateError` naming each; sweep-related tests rerun | **33 passed** (4 files). `npm run check` exit 0. Committed `30fccb6`. |
| 71 | RA-8: test asserts no "priced up" clause for explicit per-grade prices; seen failing; clause added only for a base price | **31 passed.** `npm run check` exit 0. Committed `4b182a9`. |
| 72 | Phase 6 stop rule met: round 2 found no new confirmed Critical or High. | Phase 6 done. |

## Phase 7: Medium and Low fixes

| # | Command or change | Result |
| --- | --- | --- |
| 73 | CFG-1: `.dockerignore` adds `.env.*` and `!.env.example` | Committed `7cdce03`. No test: Docker is not installed here; checked by reading the rule against the files present (`.env`, `.env.example`, `.env.vercel-server`). |
| 74 | WEB-7: header test for exempt paths and look-alikes (`/ussdx`, `/healthy`, `/ivr-tester-copy.html`); seen failing (1 failed, 7 passed); the two lookaheads in `apps/web/vercel.json` now name `ussd$`, `ussd-tester\.html$`, `ivr-tester\.html$`, `health$` | **8 passed.** Committed `dfc5304`. The service worker (`sw.js:6`) already anchors its list. Not assessed: Vercel accepting `$` in the source pattern (check a preview deploy's headers). |
| 75 | AUTH-6: `prices.test.ts` sends a token of the right character length with a non-ASCII last character; seen failing (500); byte lengths compared first | **9 passed.** `npm run check` exit 0. Committed `d33a0dd`. `cron.ts:18` and `carrier.ts:30` already compare bytes. |
| 76 | WEB-9: new `apps/server/src/buyerAlerts.test.ts`; seen failing; `templateKey` added to the response | **1 passed.** `npm run check` exit 0. Committed `18209c7`. |
| 77 | FLOW-9: test sets a request's `windowEnd` in the past while its engine bid is open, then accepts; seen failing (accepted); `acceptProposal` checks `windowEnd` in its locked read | **41 passed** (offers + matching). `npm run check` exit 0. Committed `2c42e23`. |
| 78 | FLOW-3: `logistics.test.ts` "contract dies": driver confirms pickup after the refund, before `cancelStaleJobs`; seen failing; `confirmJobPickup` throws `ORDER_CLOSED` in its transaction for a dead order | **31 passed** (logistics, driver strikes, buyer notifications, lifecycle). `npm run check` exit 0. Committed `1f1429c`. |
| 79 | AUTH-5: new `apps/server/src/authKeys.test.ts` with a local stand-in key server (no outside network): 500 and bad JSON must give 503, an empty key set 401; seen failing (401 for 500); the key lookup is wrapped: fetch failures give `AUTH_UNAVAILABLE` 503, `readLogin` passes it through | **2 passed.** `npm run check` exit 0. Committed `875ab74`. |
| 80 | Checkpoint: full suite, covers 7cdce03, dfc5304, d33a0dd, 18209c7, 2c42e23, 1f1429c, 875ab74 (and doc 5a9a296) | **Exit 0: 102 files, 1,484 tests passed** (3 new files, 7 new tests), 1,400 s. |
| 81 | CFG-4: `supabase/README.md` said nothing needs the service_role key; corrected (server only, for Storage uploads; never in the web project or a `VITE_` name) | Committed `5a9a296` (documentation). |
| 82 | PHN-3 attempt: test that a `bid` call whose offer was withdrawn is closed without dialling; seen failing; `placePendingVoiceCalls` skipped such calls | The new test passed, but **`ivr.test.ts:158` failed**: it expects a farmer whose bid was accepted on USSD before the call to still be rung and told the bid is gone. That is existing intended behaviour, so changing it is a product decision. (A second failure was my test reusing a phone number from a later test.) **Reverted, not committed** (`git checkout` of both files; `git status` clean apart from `audit/` and `.vscode/`). Recorded as D15. |
| 83 | REL-6: `sweepFailures.test.ts`: a payment provider whose `name` throws makes the payment poll fail; the queued SMS must still be sent and the failure thrown; seen failing (SMS stayed pending); `fastLaneOnce` runs its three steps on their own and throws `sweepFailure` at the end | **34 passed** (with deploy hardening). `npm run check` exit 0. Committed `8953dfd`. |
| 84 | MON-1: `deployHardening.test.ts`: a mock-funded GRADED order, then the manual rail: `payAdvance` must send nothing; seen failing (a manual payout was created). First version threw `PAYOUT_RAIL_MISMATCH`; changed before commit to log and skip, because `payAdvance` runs after a committed grade (`gradingFlow.ts:201`) and in the farmer's agree (`:305`), and `initiateJobRelease` after a receipt, where a throw would fail the person's action after its state was saved. `collectedOn()` in `payments.ts`, called in `payFarmer` under its payout lock and in `initiateJobRelease`; pilot guide row | **103 passed** (deploy hardening, manual payments, admin review, groups, logistics, settlement). `npm run check` exit 0. Committed `9f63b24`. No separate test for the driver-fee path (same helper). |
| 85 | INP-3 (backstop only): `i18n.test.ts`: a buyer name with line breaks and BEL in `sms.bidReceived` must give a message with no control characters; seen failing; `resolve()` replaces control-character runs in parameter values with a space. Checked first that no placeholder carries a multi-line list (USSD menus join lines after resolving) | **104 passed** (i18n, USSD, IVR; 13 files). `npm run check` exit 0. Committed `f1bb4dd`. Name validation at sign-up left as a recommendation. |
| 86 | CFG-7: `npm audit fix` (no `--force`) | Lockfile only: `semver 7.8.5 → 7.8.6`. `npm audit --omit=dev`: **0 vulnerabilities**. `npm audit`: 4 moderate left, all `esbuild` under `drizzle-kit` (CFG-8, won't fix: the offered fix is a breaking downgrade). Committed `d027b74`. |
| 87 | Full suite and `npm run check` at `d027b74` | **Exit 0: 102 files, 1,487 tests passed**, 824 s; check exit 0. |
| 88 | Round 3: a fresh read-only reviewer on `git diff 4b182a9..HEAD` (all Phase 7 commits) | **No Critical or High.** RA-10 Medium (new from 2c42e23; confirmed by reading `offers.ts:649-677`): a bid past the window could still be countered, and each counter restarted its clock, so the card stayed open with an Accept that always failed and the request's kilos stayed held. RA-11 Low: with Supabase's keys out of reach, a token with an unknown key id gets 503 rather than 401 (only while the keys really cannot be fetched; no route treats a missing login as anonymous; the web keeps the session on 503). RA-12 Low: a driver fee skipped by 9f63b24 has no screen showing it to a person (by design: logs only). RA-13 Low: U+0085, U+2028, U+2029 passed the message filter. Checked clean: no legitimate manual payout skipped (every collection row carries the right `jobId`); `releaseBalance` never settles while money is owed; `Payment | null` breaks no caller; combined orders and the simulator are unaffected by the window check; the header rule still exempts exactly the server paths. |
| 89 | RA-10: tests: a counter after the window must give `REQUEST_CLOSED`; an engine bid and a counter on a request with an hour left must expire by the window end; seen failing (2 failed); `requestThreadUntil()` caps both request-thread clocks and the counter's, and `counterOffer` refuses a closed or past-window request | **123 passed** (offers, matching, i18n, server offers, USSD; 10 files). `npm run check` exit 0. Committed `024fe0f`. |
| 90 | RA-13: test extended with U+0085/U+2028/U+2029; seen failing with the code change stashed; filter widened to `\u007f-\u009f\u2028\u2029` | Passed (in the 123 above). Committed `0d0a8d3`. |
| 91 | Final baseline at `0d0a8d3`: `npm run build -w @ftm/web`; `node apps/server/scripts/bundle.mjs`; `npm audit`; `npm audit --omit=dev`; `git status --short` | Build **exit 0** (same `DriverMap` 1,069.79 kB chunk warning). Bundle **exit 0**, 15,829 kB. `npm audit`: **4 moderate** (all `esbuild` under `drizzle-kit`, dev only). `--omit=dev`: **0**. Only `.vscode/` and `audit/` untracked. |
| 92 | Final full suite at `0d0a8d3` | **Exit 0: 102 files, 1,488 tests passed**, 911 s. |
| 93 | Wrote `audit/REPORT.md` | Done. |
