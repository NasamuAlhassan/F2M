# Overnight web log, 10 December 2026

What the front-end session changed in `apps/web` overnight, why, and what is still open. Committed and pushed on 11 December 2026, after the owner's go-ahead.

## The brief

The owner asked for an audit of everything built, bugs found and fixed, and a simpler site: less text, simple navigation, visuals over words, backed by research. The front-end session owns `apps/web` and the `web.*` English keys. The back-end session owns the server, core, phone menus and voice.

## Evidence used

- Medhi, Sagar and Toyama (2007), "Text-Free User Interfaces for Illiterate and Semiliterate Users": text-free designs were strongly preferred by people who cannot read; numbers are usually fine where words are not; graphics should be semi-abstract; a consistent help feature matters. https://www.microsoft.com/en-us/research/?p=160568
- Medhi et al. (2011), "Designing Mobile Interfaces for Novice and Low-Literacy Users" (ACM ToCHI): text interfaces were unusable for first-time low-literacy users and error-prone for literate novices; non-text designs did far better; avoid deep navigation and complex input. https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ToCHI2711_Medhi.pdf
- UNCDF on the Maano farmer app in Zambia: farmers did not know stock icons such as the "burger" menu, and read an icon's details literally, so each icon had to be tested. This is why icons here always keep a short word beside them. https://www.uncdf.org/article/4004/entering-the-era-of-smartphones-for-farmers-surprises-and-discoveries
- Our own notes: `docs/research/ux-intelligence.md` (price board and advice wording rules).

What this means for the screens: one list instead of two, a number and one word instead of a sentence, the chart before the explanation, and every icon keeps its word. None of this has been tested with farmers; that needs a field study.

## Changed

### Prices page: one list, three labelled prices

Before, the page had two crop lists that could disagree: the honest board ("no recent reports") and an older list that showed F2M's estimate with a "Live" chip.

- The board is now the only list. A row is the crop, its unit, one figure and one word. A confirmed price is bold with its arrow. Anything else (few reports, old, estimate, practice) is grey and carries its word right under it.
- Tapping a crop opens its panel, which shows three labelled lines: **Reported** (with how many reports, from how many people), **Published record** (the ministry's or WFP's, with its credit and date), and **F2M estimate**. The chart now comes straight after them, above the season outlook.
- Removed: the page intro sentence, the "crops with live prices" and "biggest move" figures (they were built on estimates), and the second list.
- Files: `components/DailyBoard.tsx`, `pages/Prices.tsx`.

### Less text, more pictures

- **First steps card** (farmer, buyer and driver home): three numbered pictures with a few words each ("List your harvest", "Answer offers", "Get paid") in place of three full sentences. The sentences stay for screen readers. `components/FirstSteps.tsx`
- **Landing page, "How a sale works"**: five numbered pictures with a short heading and one line each, in place of five paragraphs about an example farmer. The whole sale now fits one phone screen. "Who it is for" and "Why" are shorter too. `pages/Landing.tsx`
- **Advice cards**: the card is the advice and its source. The reason and the rating buttons open on a tap. The intro sentence above the cards is gone; the standing line ("Based on published research. Not yet reviewed by a Ghanaian agronomist.") stays, unchanged. `components/Advice.tsx`
- **Language list**: "Machine translated, being checked" was repeated under five languages. It is now said once under the list. `components/LanguageSection.tsx`
- **Seller desk**: shorter lines on the list-a-harvest card, the groups section and the empty payout history. `pages/FarmerDashboard.tsx`, `components/FarmerGroups.tsx`
- **Report a price**: a two-sentence intro in place of three. `pages/ReportPrice.tsx`

Looked at and left alone: the deal page (already led by one next-step card, a money bar and a timeline) and the marketplace cards (photo-led).

### Bugs fixed (found by three read-only reviewers, each checked against the server code)

Farmer side
- Listing a harvest twice after a lost answer: the sheet now sends one `clientKey`, which the server already supports, so a retry returns the first lot. `pages/FarmerDashboard.tsx`
- A disputed sale showed the whole amount as held although the advance was already paid. `pages/FarmerDashboard.tsx`
- A counter-offer typed as "12,50" was sent as GHS 1,250. It now reads as 12.50, like every other price box. `components/OfferThread.tsx`
- Saying "No thanks" to a group invitation left the invitation on screen. The page now goes back to the seller desk. `pages/Group.tsx`, `components/FarmerGroups.tsx`
- A combined order offered "Offer my crop" for a lot below its lowest grade, which the server refuses. `components/BuyerRequests.tsx`
- The load builder disabled every lot while the vehicle list was loading. `pages/Consolidate.tsx`
- The wide-screen layout miscounted its rows after the advice section was added. `pages/FarmerDashboard.tsx`

Buyer side
- After a claim was agreed, the deal's money card counted the deduction twice and said it was going to the farmer. `pages/Deal.tsx`
- A deal page would crash if the farmer's or buyer's record was missing. `pages/Deal.tsx`
- The order page could show a farmer's request for a driver that belonged to another buyer's order on the same lot. `pages/ContractDetail.tsx`
- Lists stayed stale after a demo accept and after withdrawing a request. `pages/Orders.tsx`, `pages/DemandDetail.tsx`

Prices, advice, staff
- A price reporter could not reach the report form: signing in sent them to "create a profile". They now go straight to the form. `lib/session.ts`, `pages/Login.tsx`
- The season outlook always gave one fixed reason for having no forward price range. It now shows the server's own reason. `components/OutlookCard.tsx`
- A published price was dated by the newest day in the whole file, not its own day. `components/DailyBoard.tsx`
- Buyers' requests for a perishable crop were all labelled "From today". `components/OutlookCard.tsx`
- Advice rating buttons always failed for a signed-in person with no profile. They are now hidden for them. `components/Advice.tsx`
- A flag already being looked at offered "Looking" again, which the server refuses. `pages/Admin.tsx`
- Live updates now also refresh the crop panel, the outlooks and the advice. `lib/live.ts`
- The report form now says when its crop list failed to load, and sends the reporter's language. `pages/ReportPrice.tsx`

### Following the server's new rules (later on 10 December)

- Request form: the first day can now be picked only from today to the crop's limit (2 days for tomatoes), the limit the server now holds. A crop change pulls a too-late first day back. `components/DemandForm.tsx`
- A listing with no asking price and no reported quote says "No price yet. Make an offer." It was "No price set". `components/LotTile.tsx`, `pages/LotDetail.tsx`
- Staff reporters: the list and the sheet say when a reporter has no web login, and adding one says whether the number was linked. `pages/Admin.tsx`, `api.ts`
- Sign-up boxes carry the server's new length limits: name 80, business name 120, district 80. `pages/Login.tsx`
- Shorter wording on the marketplace (pool intro, empty market, phone note) and on the order page's driver section (three lines). The confirm sheets that explain held money and steps that cannot be undone were left as they are. `pages/Marketplace.tsx`, `pages/ContractDetail.tsx`
- The buyer's contract page says "Exact match" or "Partial match" in the server's word, with the reason under it, where it showed a bare percentage. `pages/ContractDetail.tsx`
- The buyer's Orders feed shows the same match word on each matched lot, with the first reason on the newest one, in place of a bare percentage. `components/engine.tsx`
- The contracts list shows the server's own figure for a refund (`refundAmount`) and no longer rebuilds it from the advance. `pages/Contracts.tsx`
- The landing page's phone mock-up matches the shorter menu: a greeting line, then "1. Sell" and "5. Prices". `pages/Landing.tsx`
- Practice phone: a sign-up cut off after the name and taken back up on the next dial is now recognised as finished, so the guide stops saying to register. The rule was checked against the server's real resume flow by posting to the phone menu; the handset screen itself was not driven. `pages/Phone.tsx`
- Read against the server's five security changes (order history, hidden farmer phone, sign-up limits, developer routes, privacy export): no screen breaks.

## For the back end

Sent to the back-end session and acknowledged:
- Privacy: `contracts.ts:144` and `lots.ts:12-19` return the whole lot's trace, so one buyer can see another buyer's money events on a split lot.
- The request window is measured from now on the server and from the start date on the form. Agreed rule: from the start date. Landed on the server, with a new limit on how far ahead the first day can be.
- Held price reports show a national "usual price" but were held against a regional one (`priceReporters.ts`).
- The price overview ignores the region for supply and demand (`priceIntel.ts:621-650`).
- `POST /api/prices/report` answers in English only; the web now sends `locale`.
- Reporters: staff add them by phone. Landed: the field is `phone`, and the answer says whether a web login was linked.

Reported fixed by the back-end session (not re-checked from the web):

- "Earned so far" summed only the 50 newest payouts (`farmerPortal.ts`).
- "Sales in progress" left out FUNDING_FAILED, DELIVERED, CLAIMED and RECEIVED, so it could read 0 beside a live sale (`farmerPortal.ts`).

- The order list rebuilt a refund figure from `advanceAmount`, which could be wrong when an advance never landed. The server now sends `refundAmount` and the web uses it.

## Checks

- Type-check clean; 384 web tests pass (run again after the changes for the server's new rules).
- Looked at in the local simulation at phone width: the new Prices page (light and dark), the seller desk's first-steps card, advice card and language list, and the landing page's five steps.
- Second simulation run, late on 10 December, at phone width unless said:
  - Marketplace: a real listing with no price shows "No price yet. Make an offer."
  - Request form: switching from maize to tomato pulled a first day 20 days out back to today + 2, and the server took a tomato request posted at the latest allowed dates (201).
  - Staff reporters: adding a made-up number said "Not linked to a web login yet", the list shows "no web login", and the same number again got the server's "already a reporter". The linked case was not tried.
  - Match labels: drawn from a made-up answer (one exact, one partial with three reasons), because no order in the run had a matched farmer.
  - Contract page: two real contracts showed "Exact match" and "Partial match" with the reason "236 km away, beyond the 200 km this crop usually travels."
  - Orders feed: three real matched lots showed "Exact match" or "Partial match". Landing page: the phone mock-up shows the greeting, "1. Sell" and "5. Prices".
  - After the back end cut the database queries on the busy pages (early 11 December): 15 screens opened as a visitor, buyer, farmer, driver and staff, plus a farmer's own sale. No failed calls, no script errors, no error screens.
  - After the price overview was batched: the Prices page opened for all of Ghana, Ashanti, Northern with maize, tomato, and as a signed-in buyer with a region and crop. No failed calls or errors. (A 403 on "am I a price reporter" for someone who is not one is the designed answer and shows nothing.)
  - Not seen: a refunded order, so the new refund figure was type-checked only.
  - Prices page at 1280 px wide: list left, crop panel right, nothing cut off.
- Not checked: each earlier bug fix in a running app (they were verified by reading the web and the server code), wide screens, any language but English, and real users.

## New English wording

Shorter wording gets a new key, so the other languages show English for it until the next draft run (56 keys): `web.board.*` (tags and line labels), `web.prices.lineEstimate`, `web.prices.linePractice`, `web.prices.historyEndsShort`, `web.report.introShort`, `web.report.listsLabel`, `web.outlook.noForwardShort`, `web.firstSteps.*A/B/C`, `web.landing.how1`–`how5` and their lines, `web.landing.who*Short`, `web.landing.why1Short`, `web.language.machineAll`, `web.farmer.listDial`, `web.farmer.noPayoutsShort`, `web.group.noneShort`, `web.demand.fitExact`, `web.demand.fitPartial`, `web.market.noPriceOffer`, `web.market.emptyShort`, `web.market.phoneNoteShort`, `web.pool.subtitleShort`, `web.contract.farmerAskedShort`, `web.contract.quotesShort`, `web.contract.hireShort`, `web.landing.ussdHello`, `web.landing.ussd1b`, `web.landing.ussd5b`.

## Next on the web

- Tried and taken out: a "Lots you could ask" list on the order page, from `GET /api/demands/:id/candidates`. In six made-up requests it was always empty, because an open offer holds the request's kilos, and the server lists nothing while none are free. The moment to show it is when an offer is refused or lapses.
- Match labels: the buyer's order page now says "Exact match" or "Partial match" on each matched farmer, with what is missing under "Why this farmer" (`pages/DemandDetail.tsx`). The farmer's feed does not show them yet.

## After the push (11 December, not committed)

- **Security headers for the web's own pages** (`apps/web/vercel.json`): no-sniff, referrer policy, no framing by other sites, HTTPS only, camera, microphone and location for this site alone, and a Content-Security-Policy. The policy allows the site's own files, the one inline theme script by its hash, Supabase (sign-in, photos, clips) and the map's tile host. The paths that are passed on to the server are left out, so the server's own headers are the only ones there.
- **A test guards them** (`apps/web/src/lib/headers.test.ts`): the hash matches `index.html`, every page gets each header, the server's paths get none from the web, and the map host is allowed.
- **Checked in a browser:** the production build on six public pages, and seventeen screens in the simulation as buyer, farmer, driver, inspector and reviewer, including the trips map. Nothing was refused. A wrong hash and four outside addresses were refused, as they should be.
- **Not checked:** signing in through Supabase and loading photos from Supabase Storage under the policy. Both exist only on the hosted site. Sign in once after the next deploy.
- **Link preview** (`apps/web/index.html`): the description now says the site is a prototype with simulated payments, texts and calls.
- **`docs/OVERVIEW.md`** corrected after outside reviews. The corrections are listed in its section 18.
