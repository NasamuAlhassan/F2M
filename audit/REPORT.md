# F2M audit report, 2026-12-17

Branch `audit/2026-12-17`, based on `4897791`. 25 commits, none pushed, merged or deployed. The working records are in this folder: `BRIEF.md` (what the project is), `FINDINGS.md` (every finding with evidence), `LOG.md` (every command run and its result, entries 1 to 91).

## What the project is

F2M (Farm to Market) is a marketplace for Ghanaian produce. Farmers list crops by USSD, voice calls or the web. Buyers post requests and bid. Drivers carry the goods. Money is held while the trade runs and then paid out. It is a TypeScript monorepo:

- `packages/core`: domain rules, Postgres through drizzle, and PGlite for local work and tests.
- `apps/server`: a Fastify API, the USSD and voice webhooks, and a sweep job.
- `apps/web`: a React app for buyers, farmers and drivers.

It runs on Vercel and Supabase. Payments are a mock rail, or a manual rail where a reviewer moves the money by hand. A phone simulator stands in for the carrier.

## Baseline and final state

| Check | Baseline (`4897791`) | Final (`0d0a8d3`) |
| --- | --- | --- |
| Type check (`npm run check`) | exit 0 | exit 0 |
| Tests (`npx vitest run`) | 99 files, 1,470 passed | 102 files, 1,488 passed (18 new tests, 3 new files; none removed or skipped) |
| Web build | exit 0, one chunk-size warning (DriverMap 1,070 kB) | exit 0, same warning |
| Server bundle | exit 0, 15,784 kB | exit 0, 15,829 kB |
| `npm audit` | 5 moderate | 4 moderate (all `esbuild` under `drizzle-kit`, dev tooling only) |
| `npm audit --omit=dev` | 1 moderate (`semver`) | 0 |

There is no linter, and no CI (CFG-6).

The final suite ran at `0d0a8d3` (exit 0, 911 s). The type check, build, bundle and audit above are from the same commit.

## Findings

98 IDs were recorded: 2 known before the audit (K1, K2), 83 from nine area auditors, and 13 (RA-1 to RA-13) from three re-audit rounds. Eight of them are the same problem reported by a second auditor, which leaves 90 distinct findings. Severity follows the brief: High means a serious security or reliability impact. No finding was rated Critical.

| Severity | Fixed and verified | Fixed in part | Confirmed, still open | Needs a decision | Suspected only | Won't fix / recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| Critical | 0 | 0 | 0 | 0 | 0 | 0 |
| High | 3 | 1 | 0 | 2 | 0 | 0 |
| Medium | 8 | 1 | 14 | 1 | 2 | 0 |
| Low | 12 | 0 | 8 | 5 | 28 | 5 |

"Fixed and verified": each fix has a test that I saw fail before the change and pass after it, and the full suite passed after it.

### The High findings

- **WEB-1, fixed (`a4fee6f`, `4c6c659`).** `/probe.html` ran any script passed in its `path` parameter on the web app's own origin. That is High because a link could act as a signed-in user. The probe now frames only a plain path on the site and carries the content policy.
- **INP-1, fixed (`f1fb99e`, `986ccf8`, wording `3be69d3`, `4b182a9`).** One buyer request with a huge price stopped matching for every listing of that crop, and made every new listing report a failure. That is High because one account could stop the core market. Request prices are now checked (whole pesewas, at most GHS 1,000 a kg for every grade). Matching also skips and logs a bad request instead of stopping.
- **AUTH-1, fixed (`5cfdf23`), but the token must be replaced (D3).** While the simulator was on, voice answers carried the carrier secret to anyone who called. Once the simulator is off, that secret is the only guard against anyone posing as any phone, so this is High. The token is now left out of callback URLs while the simulator is on.
- **FLOW-1, fixed in part (`cf43b01`, `e346191`).** A buyer could choose the stand-in grader's verdict, because it is a hash of photos the buyer uploads, and so force a full refund after collecting the produce. That is High because one party takes the goods and the money back alone. The stand-in grade is now refused whenever payments are real, and the buyer is told to ask for an inspector. Still open, as product rules (D4): the buyer can confirm pickup alone, and a first REJECT refunds at once with no step for the farmer.
- **K1 and K2, needs decision.** These were known before the audit. The simulator is on by default and on the hosted site, so anyone can act as any phone. Sign-up is open and phone numbers are not verified.

### Medium and Low fixes (Phase 7 and the re-audits)

These were fixed in this pass:

- Docker build context excluded `.env` only (CFG-1).
- A Supabase key-fetch failure logged people out (AUTH-5).
- A bid could be accepted, or kept alive by counters, after its request's window had closed (FLOW-9, RA-10).
- A driver could load an order that had just been cancelled (FLOW-3).
- After a switch to manual payments, the mock rail's orders produced real payout tasks (MON-1).
- Names with line breaks could forge lines in F2M's own texts and phone menus (INP-3, in part).
- The 503 from the stand-in refusal hid its own message (RA-1).
- The sweep reported only its first failed step (RA-7).
- The fast lane stopped texts and calls when the payment check failed (REL-6).
- Header rules exempted look-alike paths (WEB-7).
- The price feed token check threw on non-ASCII input (AUTH-6).
- Buyer alerts lacked `templateKey` (WEB-9).
- The Supabase guide was wrong about the service-role key (CFG-4).
- `semver` was patched (CFG-7).

## Commits (oldest first)

| Commit | Change |
| --- | --- |
| a4fee6f | Layout probe frames only paths on this site and gets the content policy |
| f1fb99e | Refuse buyer requests whose prices are not whole pesewas up to GHS 1,000 a kg |
| 986ccf8 | Matching skips and logs a request it cannot match instead of stopping |
| 5cfdf23 | Keep the carrier token out of callback URLs while the simulator is on |
| cf43b01 | Refuse a stand-in grade when real money moves |
| e346191 | Answer a refused stand-in grade with 409 so the buyer sees why |
| 3be69d3 | Say the request price limit in cedis and why it can apply |
| 773487c | Report requests that could not be matched as a failed sweep step |
| 4c6c659 | Layout probe refuses paths with a tab or line break |
| 30fccb6 | A sweep pass reports every failed step, not only the first |
| 4b182a9 | Mention scaled grade prices only when the buyer gave one base price |
| 7cdce03 | Keep .env.* files out of the Docker build context |
| dfc5304 | Exempt only the exact server paths from the page headers |
| d33a0dd | Price feed compares its token by byte length before the constant-time check |
| 18209c7 | Send each buyer alert's templateKey so the web can mark money owed back |
| 2c42e23 | Refuse to accept a bid on a request whose delivery window has closed |
| 1f1429c | A driver cannot load an order that was cancelled and refunded |
| 875ab74 | Answer 503, not 401, when Supabase's signing keys cannot be fetched |
| 5a9a296 | Correct the Supabase guide on the service_role key |
| 8953dfd | Fast lane runs SMS and calls even when the payment check fails |
| 9f63b24 | Send manual payouts only for money collected on the manual rail |
| f1bb4dd | Values put into a message cannot add lines or control characters |
| d027b74 | Update semver 7.8.5 to 7.8.6 for its moderate advisory |
| 024fe0f | A bid on a request ends with the request's window and cannot be countered after it |
| 0d0a8d3 | Also strip NEL and Unicode line and paragraph separators from message values |

One attempted fix was reverted and not committed. PHN-3 (do not ring a farmer about a bid that is already closed) broke an existing test, `ivr.test.ts:158`, which says that call is meant to go out. See LOG 82 and D15.

## Needs a decision

Details are in `FINDINGS.md` under "Needs a decision".

1. **D1 (K1).** Switch `SIMULATOR_ENABLED` off on the hosted site.
2. **D2 (K2).** Verify phones or close sign-up before real users.
3. **D3 (AUTH-1).** Make a new `CARRIER_WEBHOOK_TOKEN` when the simulator goes off. The current value may already be public. I have no access to the host's settings.
4. **D4 (FLOW-1).** Should a first REJECT wait for the farmer, through a dispute window or an inspection, before the refund? May the buyer confirm pickup alone?
5. **D5 (FLOW-4, MON-4).** When the farmer confirms pickup on an order that has a driver, what happens to the driver's job and fee?
6. **D6 (FLOW-6, MON-5).** Deadlines for `PICKUP_CONFIRMED`, `DISPUTED`, and `GRADED` with a live job.
7. **D7 (FLOW-7).** Limit how one farmer's offer holds a buyer's request.
8. **D8 (MON-8).** Part-release of a driver's fee on a transport claim.
9. **D9 (AUTH-8).** Linking a reporter's number to a login.
10. **D10 and D11 (CFG-3, CFG-9).** Delete the retired deploy files and the empty `pg_*` folders.
11. **D12 (WEB-1).** Keep or delete `probe.html`.
12. **D13 (MON-1).** Start the pilot on an empty database.
13. **D14 (PHN-7).** The driver PIN: remove it, or check it.
14. **D15 (PHN-3).** Calls about bids that have already closed, and caps on texts and calls per farmer.

## Not assessed

- Production settings on Vercel and Supabase: what `SIMULATOR_ENABLED`, `CARRIER_WEBHOOK_TOKEN`, `PAYMENT_PROVIDER` and `GRADING_PROVIDER` are set to today, and whether the hosted demo has served the token.
- The production database, real traffic, and the logs.
- Whether Vercel accepts `$` inside the lookahead in `apps/web/vercel.json` (dfc5304). Check the response headers on a preview deploy before relying on it.
- A Docker build. Docker is not installed here, so CFG-1 was checked only by reading the ignore rule.
- Supabase Auth, Storage and RLS settings, and the pg_cron jobs.
- Africa's Talking account behaviour (sender ID, voice, callbacks), and the Hugging Face grader's real accuracy.
- Legal and privacy compliance (Ghana Data Protection Act), beyond the code facts in PRIV-1 to PRIV-8.
- Load and performance. Nothing was measured beyond the build and test timings, so no performance changes were made.

## Suspected but not confirmed

These 30 findings were reported by one auditor and not reproduced by a second pass. Nothing was changed for them. Each has its evidence and trigger in `FINDINGS.md`:

- **Medium:** WEB-2, WEB-3. The server half of WEB-3 is AUTH-5, which is fixed.
- **Low:** FLOW-8, FLOW-10, ACC-4, AUTH-2, AUTH-4, INP-4, INP-6, INP-7, INP-8, REL-5, REL-7, REL-8, REL-9, PHN-5, PHN-6, PHN-7, MON-6, MON-7, MON-9, PRIV-3 to PRIV-8, WEB-5, WEB-6, WEB-8.

## Recommendations (confirmed, not changed in this pass)

| Finding | Recommendation |
| --- | --- |
| REL-1, MON-3 (Medium) | A delivered job whose payout row was never written is never paid. Add a sweep step under the payout lock, and skip orders with a transport claim waiting for review. |
| REL-2 (Medium) | An SMS the carrier refuses or times out on is failed for good. Retry anything that is not a definite refusal, and show failed texts in the diagnostics. |
| CFG-2 (Medium) | Buyer and inspector photos are uploaded at full size and can exceed Vercel's 4.5 MB request limit. Shrink them in the browser, as listing photos already are. |
| ACC-2 (Medium) | Request distances can reveal a pinned farm's exact position. Coarsen the point before measuring, round to whole km, and bound the request's GPS values. |
| FLOW-2, FLOW-5, PHN-4 (Medium) | USSD and voice: key 1 can mean "withdraw" or "accept" depending on timing; "My lots" reaches only the newest order on a listing sold in parts; a spoken price is applied with no read-back. Each needs a change to the menu flow. |
| WEB-4 (Medium) | Posting a buyer request has no duplicate protection. Add a client key, which needs an additive migration. |
| INP-3, rest | Validate names, companies and districts at sign-up (the message-side backstop is in `f1bb4dd`). |
| RA-3 | Put a ceiling on bids and asking prices, as requests now have. |
| RA-12 | List the payouts skipped by the rail check on a reviewer screen. |
| CFG-5, CFG-6, CFG-10 | Add headers and the simulator switch to the server's static tester pages. Add CI and a linter with "no floating promises". Require 16+ characters for the carrier token once the host's current value is known. |
| ACC-3, INP-5, REL-3, REL-4, PRIV-2 | Close the deal page to a driver whose job was cancelled (check the ratings path first). Allow-list the recording URL host. Give the slow sweep a deadline. Keep the simulator clock out of the real schedule. Make account deletion clear what the documents say it clears. |

## Is it ready for production?

Not yet for real farmers and real money, and the reasons are settings and product rules more than code.

The code fixed here removes the worst routes found:

- a script injection on the web origin;
- one account stopping the market;
- the carrier secret leaking;
- a buyer choosing a refund through the stand-in grader;
- payouts on the wrong rail.

The test suite is large and passes. But on the hosted site, anyone can still act as any phone while the simulator is on (K1), and anyone can sign up with any number (K2). Before real use, these must happen:

- the carrier token must be replaced (D3);
- grading needs the real model or an inspector, because the stand-in is now refused with real money;
- some states can still hold money with no clock: pickup confirmed, disputed, and graded with a live driver (D4 to D6).

With D1 to D6 decided and applied, and the open Medium items REL-1, REL-2 and CFG-2 fixed, a closed pilot with a small known group on the manual rail would be reasonable.
