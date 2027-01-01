# Overnight, back end (2026-12-10)

The owner asked for an overnight audit-and-fix pass while they slept. The work was split between two sessions:

- **Front end** (apps/web): the web session. Its log is [overnight-web.md](overnight-web.md).
- **Back end** (packages/core, apps/server, USSD and voice): this session and four auditors it ran. One auditor covered money and the deal flow, one security and privacy, one the phone menus and voice, and one listings, matching, prices and the sweep.

All of this is committed and pushed: branch `connect-language-space` at `6d44e46`, merged to main as `de18939` (the owner approved the push in the web session's chat). Every fix has a test that failed before it and passes after.

**Checked together after all of it:** `npm run check` is clean, and the whole suite passes: 97 test files, 1,456 tests, single worker, early 2026-12-11. That includes the resume work, the query work (price overview included) and migration 0021 with all eight indexes. The web session reports its own type check clean and 384 web tests passing.

## In short

- **About 60 back-end bugs fixed.** Each has a test. The biggest:
  - one buyer could see another buyer's money on a shared lot;
  - F2M's own estimate was shown as "the market price" in three places;
  - a double tap could make two orders or two charges;
  - the daily price download from MoFA and WFP had never actually worked against the real sites.
- **Phone menu:** every screen fits in English; numbers are read as people type them; a farmer cut off mid-listing gets it back on the next dial.
- **Speed:** the busiest pages make far fewer database round trips, for example the farmer dashboard 198 → 22.
- **Translations** redrafted for every new or changed line; all still behind the native-speaker review gate.
- **Pushed and merged to main** (`de18939`), which redeploys the website and server. Migration 0021 adds indexes only.

### Decisions only you can make
1. **Pilot settings:** set `SIMULATOR_ENABLED=false` before real farmers. While it is on, anyone can act as any phone.
2. **Driver phones:** every active driver's number is shown to any signed-in user. Limit it to staff, or to buyers with a paid order?
3. **Far-priced listings:** should the engine stop bidding on listings asking more than 35% above the buyer's price?
4. **Candidate list:** show other farmers while the engine's offers are still waiting for an answer?
5. **Transport fee on a rejected order,** when the driver is already on the way: who gets it?
6. **A cap on price per unit,** so a typo can't make an absurd total.
7. **Farmer confirms pickup alone:** the buyer's money can then sit with nothing to move it.
8. **Rate limiting and security headers:** none yet. Each needs a small new dependency.
9. **Staff audit trail for inspectors:** it needs a small database change.
10. **MoMo numbers kept after deletion:** confirm, as a financial record.
11. **"Talk to a person" choice** on callback calls: it changes the menus.
12. **The translation drafter** has no length limit, so four phone screens still run long in Hausa, Kusaal and Dagbani.

## Fixed

### The scheduled price fetch did not work against the real sites
The mocked tests passed, but a live run against the real hosts on 2026-12-10 failed for both sources.

- **MoFA.** The CSV is about 1.2 MB and the host is slow: about 24 s with curl, and over 30 s from Node. The fetch gave up at 30 s and reported "The download was cut off".
  - Data files now get 40 s (see below for why not more).
  - A timeout now says it was a timeout.
- **WFP on HDX.** HDX answers every file download with a 302 to its own S3 bucket, `hdx-production-filestore`, at a signed address. The fetch refused any redirect to another host, so it could never download the file.
  - Now that one bucket is followed. Any other bucket or host is still refused, and a test covers both cases.
- **One source per sweep.** Two slow downloads back to back would not fit in 60 s. The sweep now fetches one source and leaves the other for the next sweep.
- **A run stopped by the platform still counts.** A slow download cut off at the 60-second limit never reached the line that records its result, so it would have retried every 10 minutes against a struggling site. The attempt is now recorded before any request goes out, so it waits its 20 hours. Time limits are now 10 s for a page and 40 s for a file, so both fit inside one function.
- **No repeat downloads.**
  - MoFA: the fetch asks "changed since?" using the file's ETag and Last-Modified, which the MoFA server sends. A file replaced under the same name is still picked up.
  - WFP: its data ends in July 2023 and never changes. The fetch compares HDX's own record of the file (change time and checksum) and skips the 5 MB download when nothing changed.
  - An admin's forced fetch always downloads.
- Files: `packages/core/src/domain/priceFetch.ts`, `priceFetch.test.ts`, `apps/server/src/priceSources.test.ts`.
- **Live check after the fix.** Real hosts, run from this machine into a throwaway test database:

  | Source | First run | Second run |
  | --- | --- | --- |
  | MoFA | 2,376 rows in 5 s, data through 2025-10-31 | "unchanged" in 0.8 s |
  | WFP | 19,018 rows in 19 s, data through 2023-07-15 | "unchanged" in 1 s |

  It has not yet run from the hosted server, which runs in Dublin.

### Farmer dashboard figures (found by the web session)
- **"Earned so far".** It summed only the 50 newest payout rows. It now sums every successful payout of the farmer's (`farmerEarnings` in `payments.ts`). Driver fees and the buyer's held money are still left out.
- **"Sales in progress".** It left out FUNDING_FAILED, DELIVERED, CLAIMED and RECEIVED, so it could read 0 beside a live sale. It now counts every sale from the farmer's yes until it is settled or closed.
- Test: `farmerPortal.test.ts` "counts every payout in earned so far…".

### Security and privacy (auditor; tests in `apps/server/src/securityAudit.test.ts`)
1. **One buyer could see another buyer's order on a shared lot.** `/contracts/:id` and `/lots/:id/trace` returned the whole lot's history. A lot sold in two parts showed buyer A the money buyer B had held. Both routes now show only the listing's own steps and the viewer's own orders (`orderTrace` in `deals.ts`). The web session found this one.
2. **The alert preview gave a bidder a web seller's phone before payment.** It now follows the market card's rule.
3. **Request logs held the carrier's secret token and phone numbers** from addresses like `/ussd?token=`. Those values are now blanked in the logs.
4. **The practice tools' money shortcuts worked with real payments.** These are deciding claims and moving the clock. They now answer only when payments are the practice kind (`PAYMENT_PROVIDER=mock`).
5. **The voice line would fetch any address given as a "recording"**, including internal cloud addresses. It now fetches only F2M's own practice recordings.
6. **Sign-up had no length limits**, so a company name of a megabyte would go into every SMS to farmers. Names are now capped (name 80, company 120, and similar).
7. **Deleting a person left them behind as a price reporter** with name and phone. Reporter rows are now anonymised and paused. The privacy export also now includes the farmer's supply intentions.

### Small fixes (this session; tests in `apps/server/src/requestErrors.test.ts`)
- **Fastify's own refusals came back as server errors.** An empty or broken JSON body, for example, answered "500 Internal server error". It now answers with its own 400-range code and message.
- **A file that isn't a picture crashed the photo upload (500).** It now gets a 400 with a plain message.
- **A tiny file claiming huge dimensions could take a gigabyte of memory to open.** Photos are now refused above 60 megapixels (`readPhoto` in `photos.ts`).
- **The server now warns** when the practice simulator is on together with manual (real) payments. `docs/PILOT.md` now says to set `SIMULATOR_ENABLED=false` for the pilot.

### Needs the owner (security)
- **Pilot settings.** Turn the simulator off for the pilot (above). While it is on, anyone can act as any phone on the phone menu and voice line.
- **Driver phones.** `/drivers/available` shows every active driver's phone to any signed-in user. Should only staff, or a buyer with a paid order, see them?
- **Rate limiting and security headers.** There are none. Both need a new dependency; worth adding before real users.
- **MoMo numbers kept after deletion.** `payments.counterpartyMsisdn` stays after a person is deleted, presumably as a financial record. Confirm that is intended.
- **Staff roles and deletion.** Inspectors and reporters who have no other account cannot ask for deletion.

### Listings, prices, matching and the sweep (auditor)
**Honesty fixes.** The principle is that F2M's own estimate is never shown as a market price.
1. **The market page priced lots that had no price.** A lot with no asking price and no reported quote showed F2M's estimate, labelled "market" and marked "fair price". Such a lot now shows no price.
2. **New-listing alerts compared against the estimate but called it "the market".** Buyers were told an ask was "X% under the market", worked out from F2M's estimate. The wording now says "F2M's estimate".
3. **Price-watch texts stated the estimate as the price.** They said "Maize is now GHS X per kg", and one said "A good time to ask for more", which the wording rules already forbid. They now name the estimate and say "Check your asking price." The wording test now scans these messages too.

**Correctness fixes.**
4. **The daily board let asks set a "confirmed" price.** With one deal among six asks, a rounding tolerance let the asks alone decide the figure (150 instead of about 130). Asks are held to their 40% share again.
5. **A risk flag could be silently lost.** After an old episode was purged, the next one reused its key and the insert was skipped. Keys now continue from the highest on record.
6. **Supply outlook wrote a log row on every page view** for perishable crops. Now it writes one a day.
7. **Buyer request window measured from the wrong day.** A 2-day tomato request starting tomorrow was refused. The length is now counted from the request's first day, which must be within that limit of today. The web session found this one.
8. **Held price reports showed a different usual price.** Staff saw a national usual price next to reports held against the regional one, so a report held at 1.7× looked like 1.1×. Both now use the regional figure. The web session found this one.
9. **Region filter half-applied.** The region view of the price overview showed regional prices beside national supply and demand. Now all regional. The web session found this one.
10. **Price-report answers always in English.** They now come in the screen's language. The web session found this one.
11. **Reporters added by staff could not use the web form.** Staff give a phone; the server now links it to the web login that holds that number. The web session found this one.
12. **The listing sweep could text a farmer twice** ("expiring", "expired") when two passes overlapped. It could also expire a lot the farmer had just renewed. Each change now applies only if the lot is still as it was read, and the sweep only reads lots about to lapse.

**Not fixed yet.** (The slow engine feed and candidate list, and bids on lapsed lots, were fixed later; see the next section.)
- **Reporter link trusts an unverified phone** (open sign-up). It happens only when staff appoint the reporter.

### Matching and feed (this session)
- **Lapsed listings in matching.** Matching could bid on a listing past its 30 days that the sweep had not yet marked expired. It now skips such listings. Test: `matching.test.ts` "never bids on a listing that has lapsed but is not yet swept".
- **`/api/engine/feed` speed.** It read every lot and every request ever made, then kept 20. It now asks the database for the newest 20 on the market, leaving out lapsed lots too.
- **`/api/demands/:id/candidates` speed.** It now reads only listings on the market, and each farmer once rather than once per listing.

### Money and the deal flow (auditor)
Mostly double-taps and retries that could make two of something:
1. **A double tap on "bid" made two offers.** If the farmer took both, that meant two orders and two charges. Now one.
2. **A farmer's offer on a request sent twice held the kilos twice.** Now once.
3. **A double tap on "find a driver" made two jobs and held the transport fee twice.** Now one.
4. **A double tap on "report a problem" made two claims.** A claim sent just as the 24-hour auto-receipt ran could also be left on a received order. Now the claim and the order move together, or not at all.
5. **The farmer was blamed for a late payment.** When the buyer's money arrived after the pickup window had closed, the next sweep refunded it and recorded the farmer as having missed the pickup. The day of grace now counts from when the money arrived.
6. **A failed driver payout was never sent again.** The fee stayed in escrow for good. The sweep now retries it, and never pays twice.
7. **The farmer was never told an unpaid sale was off.** When the buyer never paid and the order was cancelled, the farmer, who had been told the deal was agreed, might have handed the produce over. They now get a text: the sale is off, don't hand over the produce.
8. **A buyer was wrongly told "refunded in full".** After a disputed re-grade came back REJECT, the buyer heard "refunded in full" when the farmer's advance had already gone out. The message now states the amount kept.

Follow-ups, same auditor:
9. **A claim could be stuck.** A failure halfway through answering or deciding a claim could leave the order stuck in CLAIMED for good. Each is now one step.
10. **The missed-pickup refund was silent.** Now the buyer is told what comes back, and the farmer that the produce is still theirs.
11. **Silence was reported as a refusal.** When the farmer never answered a claim, both sides were told the farmer "refused". Now the message says the farmer did not answer.
12. **The order list's refund figure could overstate the refund** when an advance was still on its way at refund time. The server now sends the true figure (`refundAmount`). The web session found this one.

### Needs the owner (money)
- **Transport fee on a rejected order:** who gets it when grading rejects the order with the driver already on the way? Today it stays in escrow for good.
- **The farmer confirms pickup alone:** this moves the order past the stage where the missed-pickup refund applies, so the buyer's money can sit with nothing to move it.
- **No upper limit on a price per unit:** a typo can produce absurd totals. Someone has to choose a cap.
- **A retried advance landing while a claim is open** could pay out disputed money. The window is narrow.

### Needs the owner (matching)
- **The engine bids on far-priced listings.** It still bids, at the buyer's own price, on listings asking more than 35% above it. The buyer's candidate list hides those same listings as "too far apart on price". Should the engine skip listings asking more than 35% above the buyer's price? That changes who gets bids, so it is your call.
- **Open offers hide the candidate list.** The engine's open offers hold the request's kilos before any farmer answers. A request fully covered by open offers therefore shows no other farmers to ask until an offer is refused or lapses. In the web session's simulation, every new request was covered at once, so the "farmers you could ask" list was always empty, and the web hid it. Keep it this way, or show candidates even while offers are pending?

### Phone menu and voice calls (auditor; tests in `ussd/ussdAudit.test.ts`, `ussd/screenFit.test.ts`, `ivr/ivrAudit.test.ts`)
**Bugs fixed.**
- **Numbers as farmers type them.** "1,000" and "1 000" were refused or misread, "2,5" became GHS 25, "GH₵20" was refused, and "1e3" was accepted. All read as meant now.
- **Lists with no way through.** My lots, offers, requests, groups and driver jobs showed only the first page, so an older order waiting for pickup could not be reached. They now page with 9 and 0.
- **0 went home instead of back a page** on the crop, region, price and report lists.
- **A raw key on screen.** A listing sold elsewhere showed `ussd.lotstatus.sold`. It now says "Sold".
- **A request the farmer could never answer.** When the buyer wanted less than one of her units, she was asked for "Up to 0". It now says the request is too small.
- **Claims she never answered.** My lots said "You answered the buyer's claim" when the sweep had answered for her. It now says she did not answer in time.
- **Voice calls looped forever on a wrong key.** Three wrong keys in a row now end the call politely. 0 on the counter-offer screen now goes back.

**Shorter screens.**
- Every screen now fits the 182-character limit in English. A new test walks every screen in all six languages.
- The "Farm to Market" title is gone from home, and the farmer is greeted by first name.
- Menu words are shorter: "1. Sell", "Prices", "Agree", "Dispute". Choice numbers are unchanged.
- Long names are clipped, and lines that only inform are dropped when space runs out.

**Still open.**
- **11 draft-language screens are still over 182 characters**, such as home in Twi, Ewe and Hausa, and the claim screen in all five. They are listed in the test and should shrink with tonight's redraft. The drafter has no length limit, so some may stay long. Giving it a length budget is your call.
- **Callback calls have no "talk to a person" choice.** Adding one changes the menus, so it is your call.
- **Twi and Ewe letters** (ɛ, ɔ) are outside the basic SMS character set. On some phones they shrink how much fits on a screen.

### Accounts, calls, cases (fifth auditor)
1. **One phone, two roles.** A buyer's or driver's number could register as a farmer by dialling the short code, and could then trade with and rate itself. The web and voice sign-ups already refused this; the phone menu and driver sign-up now refuse it too. The phone menu says so plainly.
2. **A double tap on "create account" gave a server error.** Now it makes one account and answers clearly.
3. **Tiny quantities made 0 kg listings**, for example 0.01 of a small unit. Now refused.
4. **A double click on "call the farmer" rang her twice.** Now once.
5. **A farmer who picked up just as the sweep gave up was rung again** while on the line, or hung up on. Calls now finish only once, and only while live.
6. **Chasing a report hid it from staff.** A report nobody had picked up never showed as overdue while the reporter kept asking for news. Overdue now counts from F2M's last action, not the reporter's.
7. **Removed accounts still counted** in the pilot summary, and an old QR page showed a removed farmer's initial. Both fixed.

### Needs the owner (accounts)
- **No record of which staff member acted on inspectors.** Turning an inspector on or off, assigning or cancelling an inspection, and re-appointing (which overwrites the original appointer) record no one. The fix needs a small database change.
- **A person whose sign-in account was recreated** with the same phone is locked out. Re-linking without an SMS check would let anyone take over a number while sign-up is open.
- **Existing data with two roles on one phone** is left as it is; only new ones are stopped.
- **A deleted login keeps working for up to a minute.** Each server instance remembers a login's account for 60 seconds, and clearing it on one instance would not reach the others. Shortening the 60 seconds costs a database read on more requests. Left as it is.

### Translations
- **Redrafted all five languages** (Twi, Ewe, Dagbani, Hausa, Kusaal) for every English line added or changed tonight by either session: about 115 phrases per language, 28 of them because the English changed.
- **Everything stays behind the review gate.** Nothing drafted reaches a farmer until a native speaker signs off.
- **A few phrases stayed in English** because their placeholders did not survive the machine translation, which is the safe fallback: 6 in Ewe, 6 in Dagbani, 1 in Hausa, 16 in Kusaal.
- **The meaning tests pass on the new drafts.** These catch two choices worded the same, opposite directions worded the same, and forbidden trade-pushing words.
- **7 of the 11 phone screens that were too long in a draft language now fit.** Four still run long: home in Hausa, the claim screen in Kusaal, and the group invitation in Dagbani and Hausa.

### A cut-off phone session no longer loses the farmer's work (research, then build)
**Research.** Sources are in `docs/research/ussd-sessions.md`.
- Operators typically allow 120–180 seconds per session; ITU 2017 says 120 s is the typical maximum, and a Ghana vendor gives 150–180 s.
- Studies of USSD services say timeouts are frequent and send people back to the first screen. In one, a quarter of users dropped out of registration.
- No operator in Ghana publishes a per-screen limit, so that figure is not confirmed.

**What we had.** Every re-dial started at home. A listing is 8 answers, or 10 if the crop is on page 3. At 15–20 seconds a screen that is right at the typical limit.

**What changed.** If a listing (after crop and unit are chosen) or a sign-up (after the name) is cut off, the next dial within 10 minutes offers it back. For example: "Continue your listing of 5 bags of maize? 1. Yes 2. Start again". The 10 minutes is a judgement; no source gives a re-dial time. Tests: `ussd/resume.test.ts` (14).

**Not done.**
- **Counter-offers are not resumable.** The offer may have changed by the next dial.
- **Driver sign-up is not resumable.** Its draft holds the PIN.
- **Voice calls are not resumable.** Starting over is one spoken sentence.
- **Africa's Talking's "session ended" notice is not received in production.** It would show where farmers get cut off; worth adding later with the carrier token check.

### Faster pages: fewer database round trips (measured, then fixed)
Production runs in Dublin against Supabase, so every query is a network trip, and the web re-reads several lists every few seconds. Counted on one test data set (one farmer, one buyer, 30+ listings, 20 requests, 15 orders at every stage):

| Page / route | Before | After |
| --- | --- | --- |
| Farmer dashboard | 198 | 22 |
| Buyer's orders | 66 | 10 |
| Deals list (buyer / farmer) | 502 / 487 | 20 / 19 |
| Request page | 54 | 14 |
| Engine feed | 219 | 17 |
| Price board | 26 | 8 |
| Offers lists | 141 | 8 |
| Price overview (Prices page) | 41 | 3 |

- **The "before" counts grew with every order added; the "after" counts stay fixed.** A test now holds each route under a ceiling and checks the count does not grow with more data (`apps/server/src/queryBudget.test.ts`).
- **Every response is the same, field for field.** Tests compare each batched list with the single-item pages.
- **All of tonight's privacy filters are kept.**
- **Migration `0021_query_indexes`:** eight database indexes the measurements called for:
  - offers by request and by order;
  - the ledger by order;
  - two for the price board;
  - open listings and open requests by region;
  - phone-menu sessions by phone.

  It adds indexes only; no data or columns change. The server's deploy build applies it (`vercel-build` runs `db:setup`).
- **Price overview.** Its rows with equal timestamps now come back in a fixed order. Before, ties came back in any order, which could shift a weighted median between two reads.
- **Smoke check by the web session against the faster routes:** 15 screens as visitor, buyer, farmer, driver and staff, with no failed requests, no script errors and no error screens.

## After the push (2026-12-11)

Both deploys of `de18939` succeeded. The web session checked that the server's `/health` answers, the price board loads and the new Twi web keys are served, which means migration 0021 ran. Its write-up readers sent three notes for this side:

1. **The phone's price screen and the web board can show different figures.** The phone shows "F2M estimate" (`estimatePrice`) and the market list. The web shows the daily board (confirmed / thin / stale). Both are honestly labelled, but a farmer can see one number on the phone and another on the web. **Open, for the owner:** move the phone screen onto the board's sentence (`boardSentence`)? That needs new short wording in six languages and screen-fit work.
2. **The estimate counts the simulation's made-up rows (dataset `sim`).** This is true, but those rows only exist on the practice server: `sim-run.ts` blanks `DATABASE_URL` and uses its own local PGlite file, and `sim.ts` exits unless `F2M_SIM=1`. Every screen there is already marked as a simulation, so it was left unchanged.
3. **`domain/events.ts` said "one server on one SQLite file".** Fixed: the comment now says the bus reaches only one server process, and that the hosted server's web polls instead (as `docs/HOSTING.md` says).

They also listed docs that have fallen behind: README.md, PRODUCT.md, docs/PROJECT.md, docs/DEPLOY.md, docs/PRICES.md, docs/INTELLIGENCE.md, and docs/BUILDLOG.md (which stops at 8 December). The web session's new `docs/OVERVIEW.md` is the current full write-up. Bringing those docs up to date has not started.

### Outside reviews of OVERVIEW.md (2026-12-11)

The owner shared three outside reviews. Every figure they quote comes from our own docs (OVERVIEW.md, COSTS.md, PILOT.md). This side did the two server items they asked for:

- **Security headers on every server answer** (`apps/server/src/rateLimit.ts`, hooked first in `buildServer.ts`):
  - `nosniff`;
  - `strict-origin-when-cross-origin` referrer;
  - `SAMEORIGIN` framing, with `frame-ancestors 'self'`;
  - two-year HSTS;
  - camera, microphone and location allowed for F2M itself only, so the practice handset's mic and the driver map keep working.

  The web session sets the same headers, plus a full Content-Security-Policy, on the web's own pages in `apps/web/vercel.json`.
- **A limit on changes per signed-in person:** 60 a minute, then `429 RATE_LIMITED` with `Retry-After`. It counts by the verified login's user id, never by address. On the hosted site every browser reaches the server through the web's Vercel rewrite, and Vercel overwrites `X-Forwarded-For` behind another proxy (keeping the visitor's address is Enterprise-only), so an address limit would put every visitor in one bucket. Reading is never limited, and neither are the phone menu, voice calls or cron. Each server instance counts on its own, so it is a ceiling on runaway clients, not an exact quota. Tests: `rateLimit.test.ts` (7).
- **Checked:** `npm run check` is clean; 98 test files and 1,463 tests pass with a single worker.

### A fourth review, checked by the web session (2026-12-11)

- **Fixed: listings made ahead of harvest lapsed before the crop was ready.** A storable crop can be listed up to 180 days ahead, but every listing lapsed 30 days after it was made. A groundnut listing ready in 90 days was gone, with an "expiring" text, two months before harvest. A listing now lapses a full term after its ready date, or after today if that is later. This holds when it is made and on every change (`listingExpiry` in `lots.ts`). Tests: `lots.test.ts` "a listing made ahead of harvest" (2).
- **Clarified: when the driver is paid.** The fee goes out when delivery is confirmed, not at the driver's "arrived". That means the buyer's receipt, the automatic receipt after the buyer's silent window, or a claim about the produce. A claim about the transport waits for F2M's review. Only the comment in `settlement.ts` changed; the code already did this.
- **For the owner, from the same review:**
  - The 30% advance stays with the farmer when a disputed re-grade comes back REJECT. The buyer is told the true refund (fixed overnight), but no rule says who should bear that 30%.
  - The farmer has 10 minutes to dispute a grade; the buyer has 24 hours to claim.
  - Simulator on, plus open sign-up, on a public address: a real number that signed up can be impersonated today.
- **Checked after all of this:** `npm run check` is clean, and 99 test files with 1,470 tests pass on a single worker. That includes the web session's new `headers.test.ts`.
- **Pushed:** the headers, the rate limit, the listing fix and the clarified comments went out as `2a5f115`, merged to main as `f8651f5` (the owner approved in the web session's chat). Both deploys succeeded. This section's edits are in that commit.
