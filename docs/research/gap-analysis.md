# F2M gap analysis: the code against docs/VISION.md

Date: 2026-12-08. Branch: `connect-language-space`.

## How this was checked

Read from the source and tests. BUILDLOG, DECISIONS, PROJECT and DEMO were treated as claims. The test suite was run once from PowerShell: 68 files, 939 tests, all passed. Tests use an in-memory database, mock providers and typed transcripts, so a pass says nothing about real speech, telecoms or payments. Nothing was checked against the hosted site, a real carrier, or the running dev server.

Status words:

- **working**: the behaviour is implemented in F2M's own code.
- **simulated**: the flow runs, but the outside service it depends on is a mock.
- **partial**: some of the requirement is there.
- **missing**: no code found for it.
- **unverified**: could not be established from the repository.

Path short forms: `S` = `packages/core/src/db/schema.ts`; `D/` = `packages/core/src/domain/`; `ivr/`, `ussd/`, `routes/` are under `apps/server/src/`; `web/` = `apps/web/src/`; `en.json` = `packages/core/src/i18n/catalogs/en.json`.

## Read this first

The single-farmer, single-buyer trade is solid: list, negotiate, hold money, transport, grade, pay, trace. Four things are easy to assume done and are not:

1. **There are no farmer groups, cooperatives, aggregators or field agents** anywhere in the data model.
2. **The spoken location is never extracted**, and the default voice mode does not parse speech into a listing at all.
3. **There is no provisional listing.** A listing goes live and is matched the moment it is saved.
4. **Seeded sample prices are shown to farmers and buyers as market prices.**

## Section 3: who will use F2M

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| 3.1 Farmer registers | working | `ivr/flows/join.ts:120-157`; `ussd/screens/register.ts:66-100` | |
| 3.1 Provisional profile | missing | `D/lots.ts:59-60` | Registration is required before listing; no provisional state. |
| 3.1 List produce with quantity, unit, price, location | working | `S:147-164`; `ussd/screens/sell.ts`; `ivr/flows/listing.ts:72-91` | |
| 3.1 Receive offers; accept, reject, negotiate | working | `D/offers.ts:367-742`; `ussd/screens/offers.ts:104-225`; `ivr/flows/bid.ts:92-211` | |
| 3.1 Take part in group aggregation | partial | `D/matching.ts:162-183` | A farmer may fill part of a request; there is no group to join. |
| 3.1 Arrange transport or storage | partial | `routes/api/farmerPortal.ts:264-268` | Farmer can only suggest transport; no storage. |
| 3.1 Track transactions and payments | simulated | `D/deals.ts:95-138`; USSD payments menu `ussd/screens/home.ts:5-48` | Payments are mock. |
| 3.1 Market information | partial | `ussd/screens/prices.ts:37-68` | Mixes observed estimates with unlabelled sample prices (see 10.4). |
| 3.2 Verified organisation profile | missing | `S:33-67, 592-614, 1065-1080` (only farmers, buyers, drivers, inspectors) | No organisation table. |
| 3.2 Add and manage members | missing | no membership table or route | |
| 3.2 Record each member's contribution | missing | `S:139-141` (a lot has one `farmerId`) | |
| 3.2 Collective listings, group response to demand | missing | | |
| 3.2 Authorised representatives | missing | `D/accounts.ts:55-62` (one phone, one role) | |
| 3.2 Per-member payout, group transactions | missing | `S:283-285` (a contract has one `farmerId`) | |
| 3.2 Ownership, consent, authority to sell | missing | | Nothing records who may sell whose produce. |
| 3.3 Aggregators manage supply sources | missing | `S:75-88` (roles are farmer, buyer, driver) | |
| 3.3 Aggregator as buyer vs agent | missing | | An aggregator can only sign up as an ordinary buyer or farmer. |
| 3.4 Buyer types (trader, processor, institution, exporter) | missing | `S:52-67` | No buyer type field. |
| 3.4 Publish requirements, discover, negotiate, manage | working | `D/demands.ts`; `routes/api/market.ts:34-48`; `D/offers.ts` | |
| 3.4 Communicate with suppliers | partial | `routes/api/market.ts:209-211` | Phone number only; no messaging. |
| 3.5 Transporters | simulated | `D/logistics.ts:79-186` | Made-up drivers. |
| 3.5 Inspectors and graders | partial | `D/inspections.ts:31-80` | Admin adds inspectors; nobody pays them through the app. |
| 3.5 Warehouses, cold chain, input suppliers, extension officers | missing | | |

## Section 4: access channels

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| One backend for all channels | working | channels call the same `D/` functions | |
| Assisted access (field agent, representative) | missing | `S:472` (event actors have no "agent") | No agent role, screen, or acting-on-behalf record. |
| Mobile app | partial | `apps/web` | Responsive web only. |
| 4.1 Call and speak naturally | simulated | `ivr/flows/listing.ts`; carrier mock `packages/core/src/config.ts:87,125,137-139` | No real number. |
| 4.1 Default call behaviour is conversational | missing | `config.ts:129` (`VOICE_LISTING_MODE='keypad'`); `ivr/flows/listing.ts:112` | Default is keypad: crop, quantity, price, confirm (`ivr/flows/listingShort.ts:19-39`). Speech is a note recorded after publishing that never changes the listing (`listingShort.ts:336-356`). |
| 4.1 Extract commodity, quantity, unit, price | partial | `D/voiceParse.ts:152-183` | English only; speech mode only. |
| 4.1 Extract location ("in Garu") | missing | `D/voiceParse.ts:25-34` (draft has no location field) | The call asks to confirm the registered area; a town is taken only after pressing 2 (`ivr/flows/listing.ts:291-317`). |
| 4.1 Extract selling intent | missing | | The call assumes the intent from the menu choice. |
| 4.1 Read back, correct, publish only on yes | working | `ivr/flows/listing.ts:320-392` | |
| 4.1 Never publish what was not understood | partial | `routes/voice.ts:175-198`; `D/voiceListings.ts:200-286`; `web/pages/Phone.tsx:708-737` | A recording or transcript sent with no live call lists at once, guessing smallest unit and grade B. The practice phone's idle "speak" control uses this path. |
| 4.1 Introduction with an example sentence | partial | `en.json:848-849` | Asks for crop, bags, price and harvest; not location; no example. |
| 4.1 Ask only what is missing, one at a time | working | `ivr/flows/listing.ts:72-91`; test `voiceGuided.test.ts` | Asks more than the brief's example: unit, harvest, ready date, two quality questions. |
| 4.1 Many ways of saying crops, units, prices | partial | `D/voiceListings.ts:27-40` (8 English synonyms) | No local names or terminology table. |
| 4.1 Repeat or ask directly when unclear | working | `ivr/machine.ts:105, 307-312` | No spoken example on retry. |
| 4.1 Fall back to keypad after repeated failure | partial | `ivr/flows/listing.ts:94-99, 134` | Counted for crop only. Quantity and price accept keys, but repeated misheard speech has no cap. |
| 4.1 Human help or callback | missing | `ivr/flows/line.ts:44-72`; `ussd/screens/help.ts:23-93` | No "speak to a person". USSD sell option 8 only rings back for a voice listing (`ussd/screens/sell.ts:46-50`). |
| 4.1 Languages: recorded or translated prompts | partial | `packages/core/src/i18n/index.ts:17-52`; `catalogs/tw.json:4`, `kus.json:4` (`"_reviewed": ""`) | tw, ee, dag, ha, kus are machine drafts, so callers get English unless `I18N_DRAFT_LOCALES_LIVE=true` (`config.ts:159`). No Dagaare or Gurene. What the hosted site sets: unverified. |
| 4.1 Speech recognition per language | unverified | `docs/VOICE-CHECK.md`, `docs/recording/` | A recording kit exists; no accuracy results. Parsers are English only (`D/voiceParse.ts:22-23`). |
| 4.1 Reuse existing audio recordings | unverified | no audio files tracked in git | |
| 4.2 Structured IVR | simulated | `ivr/flows/line.ts:44-72`; `listingShort.ts` | Menu is sell, listings, offers; no buyers or agent option. |
| 4.3 USSD: new listing, status, offers, edit, withdraw, mark sold, payments | simulated | `ussd/screens/home.ts:5-48`; `ussd/screens/lots.ts:161-322` | Carrier is mock; `*384*7247#` is a placeholder (`config.ts:88`). |
| 4.3 USSD: request a callback | partial | `ussd/screens/sell.ts:46-50` | Only to record a listing by voice. |
| 4.3 Session limits, depth, character limits, cost | partial | `docs/COSTS.md` | Not confirmed with an operator. |
| 4.4 One number or two; NCA and operator rules | missing | | No investigation in the repository. |

## Section 5: progressive registration

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Short join by voice with consent | working | `ivr/flows/join.ts:38-157`; test `voiceJoin.test.ts:62-102` | Asks region and name, no district or town. |
| Describe produce first, register after | missing | `ivr/flows/listing.ts:101-109` | |
| Caller identified by number | working | `routes/voice.ts:159-173` | |
| Provisional profile or listing | missing | `S:172-175` (no draft, provisional or awaiting state); `D/lots.ts:58-162` | |
| Unverified listings clearly marked | missing | `web/components/VerificationBadge.tsx:12-16`; `web/components/LotTile.tsx:205-207` | Unverified shows no badge at all. Buyers can filter to verified (`routes/api/market.ts:135-138`) but are not told when stock is unverified. |
| Follow-up verification (call, USSD, web, agent) | partial | `D/verification.ts:21-88`; `routes/api/admin.ts:145-147` | Admin marks a person; no farmer-facing follow-up, and no verification of stock. |
| Shared phones, borrowed phones, number change, several numbers | missing | `S:49` (phone is identity); `supabase/migrations/0004_no_phone_change.sql` | No farmer PIN (drivers have one, `S:608`). Farmer can change language only, not name or region (`D/farmers.ts:108-122`). |

## Section 6: the core workflow

### 6.1 Register

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Profiles for farmers, buyers, drivers, inspectors | working | `S:33-67, 592-614, 1065-1080` | |
| Profiles for groups, cooperatives, aggregators | missing | | |
| Type, representatives, languages, activity | partial | `S:33-67` | One locale per person; no type, representatives or crops grown. |

### 6.2 Match

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Commodity and date | working | `D/matching.ts:76-83, 114-119` | |
| Quantity, distance, history | working | `D/matching.ts:48-73` | |
| Quality or grade | partial | `D/matching.ts:63, 170`; `web/components/DemandForm.tsx:145-171` | The buyer's "lowest grade you take" (`web/pages/DemandDetail.tsx:140`) only lowers the score. Lower grades keep a positive price, so they are still bid on. |
| Price expectations | missing | `D/matching.ts:48-73, 169-174` | The farmer's asking price is never read. |
| Unit, variety, delivery location detail, transport, verification, buyer requirements | missing | `D/matching.ts:48-73` | |
| Exact vs partial matches | missing | | Not labelled. |
| Collective supply | partial | `D/matching.ts:162-183` | See section 7. |
| Understandable reasons | partial | `D/offers.ts:696-699`; `web/pages/DemandDetail.tsx:172-252` | The score record is written only when a deal is accepted, so reasons appear after the decision. `DEMO.md:41` says otherwise. |

### 6.3 Contract

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Buyer, seller, commodity, quantity, unit, price | working | `S:267-327`; `D/offers.ts:623-742` | One seller only. |
| Quality, location, delivery window | partial | `S:267-327` | No delivery address beyond region or GPS. |
| Transport responsibility, payment and cancellation terms | missing | `S:267-327`; general terms `web/pages/Terms.tsx` | Not recorded per agreement. |
| Visible to the parties, history kept | working | `D/deals.ts`; `S:463-478, 848-863` | |
| Ghana electronic agreement practice | missing | | Not investigated. |

### 6.4 Grade

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Per-commodity rubrics | working | `packages/core/src/db/seed.ts` | Alignment with Ghana Standards unverified. |
| Photo grading | simulated | `D/gradingFlow.ts:48-118`; `config.ts:52` | Mock by default, not validated, yet a REJECT can refund an order. |
| Human inspection and appeal | working | `D/inspections.ts` | |
| Moisture, weight, variety, packaging records | partial | `D/inspections.ts` | Only what an inspector records. |

### 6.5 Pay

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Mobile money | simulated | `packages/core/src/providers/payment/mockProvider.ts:8-43` | An unknown reference is treated as successful (`:24`). |
| Manual rail with a reference | working | `D/paymentFlow.ts:247-279` | Relies on a person confirming. |
| Distinct payment states, refunds, ledger | working | `D/paymentFlow.ts:201-279`; `D/settlement.ts` | |
| Provider callbacks or reconciliation | missing | `D/paymentFlow.ts:201-239` | Polling the mock only. |
| Split payment among group members | missing | | |
| Whether F2M may hold money | partial | `docs/COSTS.md` | Needs legal confirmation. |
| Simulation labelled | partial | `web/components/publicConfig.ts:38-46`; `web/pages/ContractDetail.tsx:106, 1081` | Labelled on web; phone and SMS labelling unverified. |

### 6.6 Trace

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Origin, supplier, quantity, quality, delivery, payment, disputes | working | `D/trace.ts:18-57`; `D/deals.ts` | |
| Group or cooperative | missing | `D/trace.ts:13` | |

## Section 7: group aggregation

The brief calls this core. It is the largest gap.

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Combine several farmers for one request | partial | `D/matching.ts:162-183` | The engine splits a request into separate bids; each acceptance is its own deal. |
| Buyer builds a pool | partial | `web/pages/Consolidate.tsx:51-57, 101-106, 146-219, 388-393` | One bid per listing, capped at one truck, one driver booked per deal. |
| Nothing is charged until the whole supply is agreed | missing | `D/paymentFlow.ts:549-558` | No all-or-nothing or minimum quantity; one acceptance charges the buyer for that part. |
| Check authority to sell, variety and grade compatibility, collection plan | missing | | |
| Individual consent | partial | `D/offers.ts:623-742` | Each farmer accepts their own bid; no consent to be pooled. |
| Individual contribution records under a collective listing | missing | | No collective listing exists. |
| Partial fulfilment | working | `D/offers.ts` (request `partially_matched`) | |
| "Co-op Consolidation Board" (`docs/PROJECT.md:95`) | partial | `web/pages/Consolidate.tsx`; `web/main.tsx:279` | It is a buyer's pool builder. No co-op is involved. `PROJECT.md:126` lists cooperatives as not started. |

## Section 8: buyer experience

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Requests with quantity, unit, grade, window, price | working | `D/demands.ts:48-144`; `web/components/DemandForm.tsx` | Stored in kg only, so the buyer's unit and count are lost (`S:196`). |
| Variety | missing | | |
| Delivery location | partial | `S:196` area | Region or GPS, no address. |
| Discover and filter supply | working | `routes/api/market.ts:34-48` | |
| Compare suppliers | partial | `web/pages/DemandDetail.tsx:172-252` | No side-by-side comparison before a deal. |
| Contact suppliers | partial | `routes/api/market.ts:209-211` | Phone call only. |
| Aggregated supply proposals | missing | | |
| Negotiate, confirm, track | working | `D/offers.ts`; `D/deals.ts`; `D/tracking.ts` | |
| Buyer by USSD or voice | missing | | Not investigated. |

## Section 9: logistics and storage

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Request transport, driver dispatch, stages, map, return loads | simulated | `D/logistics.ts:51, 124-245`; `D/tracking.ts` | Made-up drivers. |
| Prices and availability supplied by providers | partial | `packages/core/src/db/seed.ts:813-832` | The rate card is hard-coded sample values. |
| Collection points, warehouses, cold storage, packaging, loading | missing | | |
| Consolidated or shared transport | missing | `D/logistics.ts:96-98, 137-139` | One job per contract; no multi-trip above vehicle capacity. |

## Section 10: intelligence

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| 10.1 Voice to listing | partial | `D/voiceParse.ts`; `D/voiceListings.ts:294-318` (transcript, translation, audio kept) | No intent, variety, location or conditions. LLM assist off by default (`config.ts:117`). Tested with typed text only. |
| 10.2 Terminology system | missing | `D/voiceListings.ts:27-40` | A short English synonym list is not a controlled vocabulary. The ambiguous "bags" case does ask the farmer (`D/voiceParse.ts:139-142`). |
| 10.3 Matching | partial | `D/matching.ts` | See 6.2. Does not identify missing information. |
| 10.4 Price estimate from observations | working | `D/priceIntel.ts:21-28, 184-200` | Real value depends on real observations. |
| 10.4 Show source, place, date, unit; never present samples as market data | partial | `packages/core/src/db/seed.ts:839-907`; `ussd/screens/prices.ts:60-65`; `en.json:242-243`; `routes/api/market.ts:85-98, 202-203`; `web/components/LotTile.tsx:224, 236`; `web/pages/Consolidate.tsx:159-164` | Seeded placeholders stamped "now" and never updated (only a test calls `upsertMarketPrice`, `D/marketPrices.ts:16`) appear as "Latest prices" on USSD, drive the web "Fair price" badge, and pre-fill pool offers. The Prices page does label reference data (`web/pages/Prices.tsx:232, 355`). |
| 10.5 Demand forecasting | missing | `docs/PROJECT.md:53` (not claimed) | Needs data. |
| 10.6 Supply forecasting | missing | | |
| 10.7 Aggregation intelligence | partial | `D/matching.ts:162-183` | No compatibility or collective proposal. |
| 10.8 Logistics optimisation | partial | `D/logistics.ts` | Nearest driver and return loads; no routing or sharing. |
| 10.9 Quality assessment | simulated | `D/gradingFlow.ts` | No validated dataset. |
| 10.10 Risk and anomaly detection | partial | `ivr/flows/listingShort.ts:190-205` | Unusual price only; no duplicate supply or repeated-cancellation flags. |
| 10.11 Advisory | missing | | |

## Section 12: data model, units, places

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Entities present: farmer, buyer, driver, commodity, unit, listing, request, match, contract, quality, transport job, payment, delivery, dispute, notification, verification | working | `S` | |
| Entities missing: organisation, cooperative, membership, representative, aggregator, variety, terminology, location, aggregation group, warehouse | missing | `S` | |
| Original unit and value kept on listings | working | `S:147-150` | |
| Original unit kept on buyer requests | missing | `S:196`; `D/demands.ts:48-54` | Kilograms only. |
| Commodity-specific units | working | `S:105-118` | |
| Region-specific units, unknown-weight measures | missing | `S:105-118`; `packages/core/src/db/seed.ts:48-50` | One national weight per unit. |
| Farmer's own place words kept | partial | `S:42, 163-164`; `ivr/flows/listing.ts:291-317` | Kept as free text when given; a place spoken in the first sentence is dropped. |
| Places standardised for matching | partial | `D/geo.ts` | Distance uses the region's centre unless GPS exists. No town list. |

## Section 15: stages

| Stage | Status | Note |
|---|---|---|
| 1 Research and specification | partial | Design notes exist; research deliverables do not (section 20). |
| 2 Foundation | partial | Does not distinguish groups, cooperatives or aggregators, which the brief requires of this stage. No location catalogue. |
| 3 Telephone prototype | simulated, partial | Call, language, readback and creation work; natural speech is off by default; no location extraction, provisional status or follow-up. Providers are modular (`packages/core/src/providers/`). Language choice is offered only when more than one language is live (`ivr/flows/join.ts:38-55`). |
| 4 USSD and IVR | simulated | Shared backend works. |
| 5 Buyer and matching | partial | Requests and negotiation work; matching gaps in 6.2. |
| 6 Aggregation and coordination | partial | Coordination works; aggregation largely missing. |
| 7 Logistics, payments, trace | simulated | |
| 8 Advanced AI | partial | Price estimate and seasonal outlook only. |

## Section 16: the demonstration, step by step

| Step | Status | Note |
|---|---|---|
| Farmer in Garu calls | simulated | Practice phone, no carrier. |
| Selects a language | partial | New callers only, and English is the only reviewed language. |
| Says "50 bags of maize, 250 cedis each" | simulated | Needs `VOICE_LISTING_MODE=speech`; mock recognition means the words are typed. The default is keypad. |
| F2M asks for the missing location | partial | Asks unit (if unclear), harvest, ready date and two quality questions first, then asks to confirm the registered area. |
| Farmer says Garu | partial | Only after pressing 2. |
| Reads back, farmer confirms | working | `ivr/flows/listing.ts:320-355`. |
| Provisional listing | missing | Goes straight to live. |
| Buyer publishes a request | working | |
| Match found | working | Reasons are not shown until a deal exists. |
| More than 50 bags: other farmers or a cooperative | partial | Other farmers get separate bids; no cooperative; no combined proposal. |
| Farmer notified or called back | simulated | `D/offers.ts:289-310`. |
| Accept, reject, negotiate | working | Accept is a single key press with no confirmation step (`ivr/flows/bid.ts:92-95`; `ussd/screens/offers.ts:143-147`). |
| Agree terms | partial | See 6.3. |
| Fulfilment, quality, delivery | simulated | |
| Payment status from verified information | simulated | |
| Simulated parts clearly marked | partial | `docs/DEMO.md:56-65`; web labels. Sample prices are not marked. |

No script or test runs this scenario as one piece. `apps/server/scripts/demo.ts:219-439` lists by USSD and has no negotiation or aggregation.

## Section 17: security, privacy, trust

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Consent at registration | partial | `en.json:178, 301`; `D/privacy.ts:50-61` | The short spoken or USSD text is recorded as consent to the full notice, which the person never hears. |
| Say when calls are recorded or processed, and get consent | missing | `en.json:301, 848-849` | Nothing on the call mentions recording, speech services or AI. Existing callers get no notice. |
| Explain use of phone numbers | partial | `D/privacy.ts:55`; `routes/api/market.ts:209-211` | The notice says traders see the number once a sale is paid. In fact any signed-in buyer sees the number of every farmer who listed by phone (deliberate, D-036, but contradicts the notice). |
| Protect accounts | partial | `D/accounts.ts:12-18` | Whoever signs up on the web first with a number gets that number's records. The owner chose open signup (D-062); SMS verification needs a paid account. |
| Stop unauthorised people selling another's produce | partial | `routes/voice.ts:64-68` (carrier token); `S:49` | Whoever holds the phone is the farmer; no PIN. |
| Restrict private business data | partial | route authorisation; `apps/server/src/buildServer.ts:97-112` | Local recordings are readable by anyone with the unguessable address. |
| Audit logs | working | `S:463-478, 848-863` | |
| No payment secrets stored | working | no PIN fields for mobile money; `D/privacy.ts:60` | |
| Correction and deletion | partial | `D/privacy.ts:101-125, 183-297` | Export and deletion work, but audio files are not removed, only their references (`:295`). Farmers cannot correct name or region. |
| Identify provisional and verified information | missing | see section 5 | |
| Report mistakes and disputes | working | `D/cases.ts`; `ussd/screens/help.ts`; `S:913-941` | |
| No autonomous commitment of farmers | working | `D/offers.ts:623-742` | The engine does bid on the buyer's behalf, and a farmer's acceptance then charges the buyer with no further confirmation. |
| Data protection law | missing | `D/privacy.ts:46-48`; `docs/PILOT.md:111` | No lawyer review or Act 843 registration. |

## Section 18: interface

| Requirement | Status | Evidence | What is absent |
|---|---|---|---|
| Mobile-first web, short phone menus | working | `apps/web`; `ussd/screens/` | Not tested with farmers. |
| Plain status words | partial | `web/components/ui.tsx:123-173` | Has money held, collected, on the road, delivered and so on. No draft, awaiting confirmation, awaiting verification, buyer interested or negotiating. |
| Localised | partial | `packages/core/src/i18n/index.ts:36-52` | English only is live by default. |
| Low bandwidth and accessibility | unverified | | Not measured in this review. |

## Section 20: deliverables

| Deliverable | Status | Note |
|---|---|---|
| Research 1-3: report, competitors, value chain | missing | Farmerline, Esoko, Kudu and Twiga appear only in `VISION.md`. `docs/research/` held no files before this one. |
| Research 4-6: channel comparison, languages, telecom and regulation | missing | `docs/COSTS.md` and `docs/VOICE-CHECK.md` cover small parts. |
| Research 7: data-source inventory | partial | `docs/PRICES.md`. |
| Research 8-9: field-study plan, recommendations | missing | `docs/PILOT.md` is an operating plan, not a comparison study. |
| Design: requirements, architecture, flows, schema, UI, roadmap | partial | Spread across `PRODUCT.md`, `docs/PROJECT.md`, `docs/PHASE1-3.md`, `apps/web/DESIGN.md`, `docs/HOSTING.md`. `PROJECT.md` is out of date (14 November; shows verification and inspection work as not started). |
| Design: API specification | unverified | None found. |
| Build 1, 3, 4: foundation, listings, requests | working | |
| Build 2: farmer and organisation registration | partial | No organisations. |
| Build 5, 6, 8: matching, voice, aggregation | partial | See sections 6.2, 4.1, 7. |
| Build 7: IVR and USSD | simulated | |
| Build 9: tests | working | 939 passing. |
| Build 10-11: documentation, working vs simulated | partial | `docs/DEMO.md:56-65`. |

## The ten gaps that matter most

Ordered by harm first (things that can mislead or expose a person today), then what stops someone using it, then missing capability. Size: small is a few days or less, medium about one to two weeks, large more than that.

| # | Gap | Size | Account, money or field work? |
|---|---|---|---|
| 1 | **Made-up sample prices look like market prices** on USSD, the "Fair price" badge and pool offers. A farmer may sell on them. Remove them or label them "sample", with date and source. | small | None. Real prices need a data source. |
| 2 | **A farmer's number is not protected.** Shown to any signed-in buyer, against the privacy notice; anyone can sign up first with it; no PIN or shared-phone handling. | small to hide the number and add a PIN or restore the invite list; medium for shared phones | None for those. SMS code checks need a paid account. Open signup is the owner's decision. |
| 3 | **English only.** Five local-language drafts are switched off, speech parsing is English, accuracy is unmeasured. | medium to large | Native speakers and field testing. Review can start with volunteers. |
| 4 | **Matching ignores the farmer's price and the buyer's minimum grade**, and reasons appear only after a deal. | small to medium | None. |
| 5 | **The headline voice promise is not met.** Default is keypad, a spoken town is dropped, there is no town list, and one path publishes with no readback. | medium | None to build with typed speech. Real speech needs a recognition service and farmer testing. |
| 6 | **No farmer groups, cooperatives or aggregators**: membership, consent, authority to sell, each member's share and payout, agent vs buyer. | large | None to build with made-up users. The rules need field work with real groups. |
| 7 | **A buyer cannot get one combined order.** Separate bids, part-fills charged on their own, one truck fee per farmer, no all-or-nothing. | medium | None. |
| 8 | **No provisional or unverified marking** and no follow-up verification, so buyers read unchecked stock as real. | small for status and badge; medium for follow-up | None to build. Field agents need people and money. |
| 9 | **No way to reach a person** and no assisted access, so a farmer who gets stuck has no route. | medium | None for a callback queue and agent screens. Staffing needs money. |
| 10 | **No spoken recording consent**, and deleting an account leaves the audio files. | small | None to build. Wording needs legal review. |

Not in the ten but needed before real money or users: real telephony, USSD and payment accounts (money and regulatory approval), and the research deliverables in section 20.
