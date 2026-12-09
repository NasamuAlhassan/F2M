# F2M advisory: what is safe to say, from what data, with what guardrails

Researched 2026-12-09. Repo read: docs/VISION.md (10.4, 10.11, 17), docs/INTELLIGENCE.md, docs/PRICES.md, docs/research/gap-analysis.md (10.11 "Advisory: missing"), docs/I18N.md, packages/core/src/domain/{priceIntel,aiAssist,matching,lots,types,gradingFlow}.ts, db/seed.ts, apps/server/src/ussd/screens/prices.ts, i18n/catalogs/en.json.

Evidence labels used below:
- READ = I opened the page or file and read it.
- SNIPPET = only a search-result summary; the primary page was blocked or unreadable. Treat as a lead, confirm before quoting.
- COMPUTED = I calculated it from public data.
- UNVERIFIED = not found or not confirmed.

---------------------------------------------------------------------
## 1. What F2M holds today that advice can rest on

| Data | Where | Good for | Weakness |
|---|---|---|---|
| Weighted fair-price band, confidence (high/medium/low/reference), basis counts, newest date | `priceIntel.estimatePrice` | "Recent prices GHS x to y" | Mostly F2M's own asks/offers/requests (weights 0.5/0.35/0.35) until real `market` or `deal` rows exist. It is an F2M estimate, not a market report. |
| 30-day trend (needs 2+ real observations per window) | `priceTrend` | "Up 8% in 30 days" | Thin in a young platform. |
| Seasonal outlook (peak and low month, needs 4+ full years) | `seasonalOutlook` from WFP/HDX | "Usually highest in July, lowest in October" | WFP history stops July 2023. Returns null for crops with too little history. Not yet shown on USSD or in advice. |
| Supply and demand per region (kg listed vs wanted) | `marketOverview`, `supplyDemandByRegion` | Buyer: "few sellers near you" | Counts only F2M users. |
| Lot: crop, grade band declared, `qualityDeclared`, readyDate, expiresAt, remainingKg, region | `lots.ts` | Perishable ageing, unsold storable stock, missing quality | Declared, not verified. |
| Crop clock: perishable or storable, offer TTL, forward window | seed `clock` | Which advice family applies | |
| Grade bands A/B/C/REJECT, default price multipliers 1.0/0.88/0.70/0, per-crop rubric text | `types.ts`, seed | Plain explanation of what each grade means and what it is paid | Multipliers are F2M defaults, not measured market premiums. Grading is "simulated" (gap-analysis 10.9). |
| Offer price vs range verdict | `priceGuidance` | Neutral context on an offer | See guardrail gap 3 below. |

### Existing behaviour that already meets the guardrails
- Sample or reference prices are never called good or bad (`verdict: 'unknown'`, key `price.hint.sample`: "No real prices yet. Sample only").
- No number is shown when nothing is fresh (180-day cutoff). USSD shows "Sample ... not real" only when there is nothing real.
- The model never produces a number (INTELLIGENCE.md: "code decides, the model only suggests").
- USSD price warning never blocks listing.

### Gaps in the current code that conflict with VISION.md (fix before adding advice)
1. `aiAssist.adviseOffer` returns `action: 'accept'` and the text "accepting is reasonable" (`advice.accept` in en.json), and `action: 'counter'` with "Consider countering at X". VISION 17: AI "should not autonomously accept offers, commit farmers ... change agreed prices". An API that tells a farmer to accept is advice to commit. Change to neutral context ("This offer is inside the recent range of x to y. The decision is yours."). Remove `action` or rename to `position: below|inside|above`.
2. `price.hint.fair` says "Good price." That is an endorsement. Prefer "Inside recent prices (x to y)."
3. `ussd.prices.market` ("Market price (per kg): GHS x. Up 8%...") has no source, date or "estimate" label, although VISION 10.4 requires source, location, date and unit, and gap-analysis 10.4 marks this "partial". The word "Market" is also wrong when the basis is mostly F2M asks. Use "F2M estimate" unless basis includes `market`/`deal` rows.
4. `price.hint.sell.low`: "You could ask for more" is a nudge on price. Acceptable only if reworded as information: "Below recent prices (x to y)".
5. Machine translations: I18N.md has a `_reviewed` flag per catalog and `I18N_DRAFT_LOCALES_LIVE`. Advice text in Twi, Ewe, Dagbani, Hausa and Kusaal must stay off until a native speaker AND the agronomist have signed off. A mistranslated moisture number or "do not" is a safety issue.

---------------------------------------------------------------------
## 2. Evidence on advice content

### 2.1 Selling versus holding (seasonality)

COMPUTED (me, 2026-12-09, from WFP Ghana wholesale prices on HDX `wfp_food_prices_gha.csv`, file last modified on HDX 2026-10-25, data 2006-01 to 2023-07, CC BY-IGO per docs/PRICES.md). Method mirrors F2M's: per market and unit, months compared with a trend baseline, years with at least 9 months, at least 4 years, averaged by calendar month. Script: `scratchpad/season.py`.

| Crop (WFP name) | Full years | Peak month | Low month | Swing (peak/low) | Usable? |
|---|---|---|---|---|---|
| Maize | 17 | July | October | about 27% | Yes. Matches PRICES.md (peak July, low October). Monthly index: Apr 1.00, May 1.08, Jun 1.11, Jul 1.13, Aug 1.06, Sep 0.91, Oct 0.89, Nov 0.91. |
| Yam | 17 | July | October | about 62% | Yes but check: mixes units (kg, 250 kg, 100 tubers) and varieties (puna). Confirm with an agricultural economist before quoting the size. |
| Rice (local) | 17 | Sept to Nov (flat from Jun) | February | about 13% | Weak. Say nothing about timing. |
| Rice (imported) | 16 | Sept | March | about 9% | None. Do not give a seasonal rule. |
| Cassava | 17 | December | July | about 12% | None. Too small to act on. |
| Millet, sorghum | 16 | November | February | 10 to 13% | Weak; not on the user's list. |
| Tomato (local, Navrongo), onion, fresh pepper, cowpea (white), soybean | WFP series only Aug 2019 to Jul 2023 (under 4 complete years) | not computable | | | No. F2M's own `seasonalOutlook` correctly returns null. Do not publish a seasonal rule. |
| Groundnut | no WFP series under that name found | | | | No. |

So: a data-backed "sell or hold" timing statement is possible only for maize and yam. For tomato, pepper, onion, cowpea, groundnut and rice, F2M has no sound seasonal basis today. Do not borrow numbers from elsewhere.

External evidence (all SNIPPET unless stated; confirm before quoting):
- Maize seasonality is the largest among Ghana's cereals: a Springer chapter (978-3-319-28201-5_23, based on a survey of wholesale traders) reports a seasonal gap above 40% for maize and around 10% for millet and sorghum. Paywalled/redirected; not read. Different measure from my 27%, so do not present both.
- Abokyi and Asiedu (ageconsearch.umn.edu/record/333950, page returned HTTP 403): Ghana harvest usually August to September, gluts, prices peak before harvest and fall during and after. Consistent with COMPUTED above.
- WFP farm-gate monitoring report 2015 (wfp.tind.io/record/129594): farm-gate prices lower at harvest; lean-season prices paid to monitored farmers by farmer organisations were lower than local market, higher at harvest. SNIPPET.
- Holding is not free money: a 2023 American Journal of Agricultural Economics paper across 30 African countries found lean-season price failed to exceed harvest price 16.3% of the time in single-season maize countries (SNIPPET; not Ghana-specific). FAO GIEWS notes main-season maize harvest in the south ends in September and second-season maize is harvested from December (SNIPPET, fao.org/giews/countrybrief/country.jsp?code=GHA). Cadre Harmonise lean season for Ghana June to August 2025 (SNIPPET, via FAO).
- No Ghana study estimating net returns to storing maize after cost, spoilage and cash need was found. UNVERIFIED. This is why the message must say "usually" and show the cost side.

Safe framing: state the usual pattern, say it is not a forecast, say storing has costs and risks, never say "hold" or "sell now".

### 2.2 Post-harvest handling and storage
- Dry soon after harvest (READ, AGRIS record of Danso et al. 2017, Journal of Stored Products Research 74:46-55, Middle Belt of Ghana): grain moisture fell from 17.2-19.0% in the field to 12.4-14.2% after drying; major-season maize averaged 29.1 ppb aflatoxin vs 3.5 ppb in the minor season; insects and damage peaked at the heaping stage; authors: "Farmers should dry immediately after harvest". Source: https://agris.fao.org/search/en/records/65de2e4e4c5aef494fdab225
- Heaping maize before processing can push aflatoxin over the limit (Tamale-area study, SNIPPET, agris.fao.org/search/en/records/65dfc44cb766d82b18030d43). Ghana limit quoted as 15 ppb in one study (SNIPPET).
- Moisture target: 13% is given by a 1992 FAO bulletin cited second-hand (SNIPPET); another Ghana storage source says under 11% for aflatoxin control (SNIPPET). The sources disagree. UNVERIFIED which number MoFA recommends: the MoFA/CGIAR guide "Maize Production in Ghana: Guide for Sustainable..." (April 2025, cgspace.cgiar.org bitstream 40fbec24-8696-4f7d-b2d1-f6ade042ac7a) has a drying section, but the PDF text did not extract. An agronomist must read it and fix the number.
- Hermetic bags (PICS, Purdue): triple layer (outer woven polypropylene plus two 80 micron HDPE liners); fill without air pockets, tie the neck, never sew (sewing punctures the liner); insects use up the oxygen and stop feeding; field tests report under 0.5% dry-weight loss in six months of maize (SNIPPETS from Purdue PICS network pages and a conference paper; PICS pages ag.purdue.edu/department/entm/extension/pics-network/). A Ghana-specific 2022 maize assessment found PICS bags effective (SNIPPET, ageconsearch.umn.edu/record/334071). No Ghana cowpea trial result was readable (a cited Aboagye et al. 2017 not read). PICS was developed for cowpea and is documented in West Africa (SNIPPET). Bags must be dry grain; wet grain in a sealed bag is a mould risk (general principle, UNVERIFIED in a source I read; agronomist must confirm wording).
- Groundnut: dry on a tarpaulin, not bare ground (about 40% lower aflatoxin vs usual drying in one PhD thesis, Kanyam, UGA 2016, SNIPPET); drying below about 12% moisture reduced aflatoxin to near acceptable (SNIPPET, 12% not confirmed); soaking nuts to ease shelling adds moisture and mould risk; sorting out damaged nuts lowers aflatoxin but costs 5-15% of nuts and one study said it did not pay (SNIPPET). Mixed. Aflasafe biocontrol reductions of 82-89% come from Senegal and Nigeria, not Ghana (SNIPPET). Do not recommend a product.
- Yam: barn losses 10-15% in the first 3 months, over 40% after 6 months; maximum barn life about 6 months (one review, SNIPPET). Improved practice: cure, shade, ventilation, remove rotting tubers. Do not recommend fungicides (needs an agronomist and the regulator).
- Onion: curing 2-3 weeks in shade with ventilation; raised ventilated storage cut losses from 99.2% to 70% in one trial (SNIPPET, mostly outside Ghana, low-authority hosts). Weak. Do not ship an onion rule until a Ghana source (MoFA, CSIR-SARI, or FAO) is read.

### 2.3 Perishables (tomato, pepper)
- Ghana tomato losses: CGIAR review puts total at 37.5%: harvest 4%, sorting 13.8%, transport 14.4%; another study 13.1% to 35.3% (SNIPPET, cgspace.cgiar.org). Standard wooden crates are large (about 90% of use) and fruit is often smashed; liners (jute, perforated paper, thin foam) reduced damaged fruit (SNIPPET, WorldVeg record 66353; TU Delft report proposes banana-leaf padding, SNIPPET).
- Picking at the breaker stage (first colour change) means less damage in transit than riper fruit (US and India sources, SNIPPET; not Ghana). FAO guidance on harvest time of day was NOT found.
- Pepper: no usable source found. UNVERIFIED. No pepper rule beyond ageing and price.
- F2M's own clock already limits perishables to a 2-day window and decays distance at 50 km, so an "age and nearby buyers" rule is data-driven and needs no outside claim.

### 2.4 Grading and sorting
- F2M's rubric words (e.g. maize "under about 2% broken kernels" for A; mould "no visible mould") are F2M text, not an official standard. Before advising, check against the Ghana Standards Authority grade standard for each crop (UNVERIFIED, not looked up). For now advice may only explain what F2M's own bands mean and that bands are paid differently (the platform's own multipliers), not claim a market premium.

### 2.5 Negotiating
- Evidence that price information changes bargaining: Esoko-linked randomized trial in the Volta Region, 1,000 farmers, 2011-2013: weekly price SMS raised prices about 9% after accounting for spillovers; no effect on crops with different market structure (Soldani, Hildebrandt, Nyarko, Romagnoli, Journal of Development Economics 164, 103100, 2023; SNIPPET via ideas.repec.org/a/eee/deveco/v164y2023ics030438782300055x.html). Courtois and Subervie, American Journal of Agricultural Economics 97(3):953-977 (2015): Northern Region, mobile market information raised maize prices about 10% and groundnut about 7% (published abstract; SNIPPET). Working-paper draft figures were larger; use the published ones.
- No source found for "ask for a deposit" or "write the deal down" as an evidence-based Ghana practice. UNVERIFIED. The claim F2M can make is about itself: F2M records the deal and holds the buyer's money in escrow. Say that, not a general negotiating claim.

---------------------------------------------------------------------
## 3. Existing digital advisory services: what is known

| Service | What it does | Evidence of impact | Evidence of harm or limits |
|---|---|---|---|
| Esoko (Ghana) | Price SMS, agent-collected prices (31 markets in an older source), later advisory | Best evidence of the lot: the two price-information trials above (+7 to +10%). Effect was crop-specific. | A later case study says the gain declined over time (SNIPPET). An Indian price-SMS service showed no effect on auction prices (SNIPPET, unnamed). GSMA case study PDF (2013) could not be read. |
| Farmerline Mergdata (Ghana) | Voice and SMS in local languages, partner-funded (e.g. MEDA) | No rigorous test of the advice itself found. A 2017 CTA brief claims yields went from 2-3 bags to 6 for women farmers (SNIPPET, anecdotal, no control group). Company claims 1 million users (self-reported). | USAID ADVANCE II case study: 58.6% had received a voice message, only 38.9% of them listened (SNIPPET). Company says messages over 2-3 minutes get low response. J-PAL RCT of Farmerline's digital credit (1,372 farmers, Ashanti): more input spending, no higher output, sales or profit (SNIPPET). |
| Digital Green | Farmer-produced video, delivered by facilitators | Ethiopia RCT (347 village clusters): more row planting, seeding rate, urea use; yields did not rise (J-PAL summary, SNIPPET). A second RCT (2,382 farmers): video added nothing on top of extension (SNIPPET). | No Ghana evaluation found. Listed as working in Ghana (CGIAR evidence clearing house, SNIPPET). |
| Precision Development (formerly PAD) | Phone advice, SMS, IVR, hotline | J-PAL case study (READ, page last updated May 2025, https://www.povertyactionlab.org/case-study/phone-based-technology-agricultural-information-delivery): Kenya sugar season 1 yields +8%, cost about US$0.30 per farmer; India Gujarat hotline widely used. Fabregas, Kremer, Schilbach, Science 366(6471):30-38 (2019): yields +4%, adoption odds +22% (SNIPPET). | Same J-PAL page: Kenya season 2 showed no impact; India no systematic yield or profit change. Page is promotional and two researchers co-founded PAD (conflict). Kenya KALRO study found no consistent effect on knowledge or input use (SNIPPET). No Ghana RCT found. |
| 2SCALE (SNV, IFDC, BoP Inc) | Inclusive agribusiness clusters | AIR endline report 2018: some partnerships had potential to change behaviour; income gains depend on sustained intermediate changes (SNIPPET; Ghana numbers not read). | IIED briefing notes input-bundled advisory risks putting commercial interests above farmers' needs (SNIPPET). A Ghana platform study argues operators gained more than farmers (SNIPPET). |
| MoFA extension | Face-to-face agents | Official ratio conflicts: about 1:709 (2020) and 1:706 (2021) in budget estimates vs reports of 1:1,500; 1:500 is a target (SNIPPET, mofep.gov.gh PBB-MOFA documents). | Coverage thin. A national content source that F2M could cite, but check what MoFA currently publishes. |
| AI advisory pilots (AIEP: Gates, GIZ, CLEAR Global) | LLM + retrieval over curated corpora, voice | 5 pilots, Kenya and Bihar, 800 farmers, NPS about 60 (READ abstract, arXiv 2601.11537, 27 Nov 2025). | Under 5 seconds latency hard to hold; low-resource ASR/translation limits quality; curating, validating and maintaining content is costly (same abstract). |

Honest summary:
- Price information has the best causal evidence for farmers who sell to traders in thin markets.
- Agronomy advice by phone shows small, uneven effects (about +4% yield on average, nothing in some seasons).
- I found no study that measured harm from wrong advice in Ghana. UNVERIFIED either way. The documented risks are structural: advice bundled with input or buyer sales, generic advice across very different ecologies, content farmers cannot use, and low listening rates. Do not read "no harm found" as "safe".

---------------------------------------------------------------------
## 4. Guardrails F2M must keep

Content
1. Every advice item has a source line (name, year, URL), stored as data, and shown on the web card. USSD and voice carry the short form ("Source: MoFA/FAO") plus a way to ask for more.
2. No advice goes live until a named reviewer (agronomist, post-harvest specialist or MoFA extension officer) has approved that exact text, and the date is recorded. Review expires (suggest 12 months for storage and handling, 3 months for seasonal text).
3. Price-based text always carries its basis: "F2M estimate" or "market report", the date of the newest price, the unit, and the region scope. Never the word "market price" when basis is only asks and offers. Never present reference or sample prices as a market price (VISION 10.4; already enforced for verdicts).
4. Label: "Estimate, not an official price. Not a promise."
5. When data is thin (confidence low, count under 3, newest over 30 days, or only reference), say so in words and drop the range, or show only "few recent prices".
6. Never say "sell", "hold", "accept", "decline", "counter at X", "lower your price to X". Say what the data shows and what the options cost. The person decides (VISION 17).
7. No auto-action. Advice objects have no endpoint that changes a lot, offer, price or payment.
8. No commercial advice: never recommend a named buyer, driver, input, brand, bag seller or fungicide, and no ranking that can be bought. Matching engine suggestions are a different feature, based on the stated score rules.
9. Never present AI output as advice. The language model may only reword approved text (and must not change numbers); safest launch has it off, as today. Rules produce the number and the message key.
10. Safety-critical items (moisture numbers, chemicals, aflatoxin) need exact approved wording in each language. Machine translation stays off for these until a native speaker reviews (use the existing `_reviewed` flag).
11. Do not give weather, planting, disease or pesticide advice. VISION 10.11 lists them, but there is no data or reviewer; leave them out of v1.
12. Log what was shown (rule id, version, inputs) so a complaint can be traced. No personal data to any outside service (existing rule).
13. Cap volume: at most one advice item per screen and a few per week per person; use existing alert limits (2 SMS per farmer per day).
14. Anyone can mark "not useful" or "wrong"; two reports on a rule suspend it pending review.
15. Fairness: buyer-side and farmer-side advice come from the same price band; neither side gets a private edge.

Delivery, USSD and voice
- Keep each message to one fact, one number and one safe action. Example: "Maize: dry to about 13% before storing (grain cracks, does not bend). Source: MoFA 2025." Exact moisture number pending sign-off.
- USSD limit: I did not find a limit constant in the repo and did not verify the carrier limit; the commonly cited screen size is about 182 characters (UNVERIFIED here). Test each message in the longest language.
- Advice on USSD is a screen reachable from the crop price screen ("1 Advice for maize") and optionally one line after a listing is created. It never interrupts the sell flow and never sits before the confirm step. Advice must not block (existing rule for price warnings).
- Voice (IVR): under 15 seconds, one idea, source spoken last, repeat on key 1. Pushed advice calls are answered about 34% of the time in Ethiopia (research file channels-and-field-study.md, moderate evidence), so prefer pull (farmer asks) and SMS for push.
- Numbers go in as placeholders, never translated (I18N.md rule).

---------------------------------------------------------------------
## 5. Rule format: data, testable, expiring

An advice rule is one row in a catalogue (JSON or DB table `advice_rules`), loaded and validated with Zod at start. No rule is code.

```jsonc
{
  "id": "maize.dry-before-store",
  "version": 3,
  "audience": ["farmer"],            // farmer | buyer | both
  "topic": "post_harvest",           // price | season | post_harvest | storage | perishable | quality | negotiation | supply
  "scope": { "commodities": ["MAIZE"], "regions": null },
  "trigger": {                       // a small closed vocabulary of predicates over F2M data, not free code
    "all": [
      { "fact": "lot.commodityClock", "eq": "storable" },
      { "fact": "lot.ageDays", "lt": 14 },
      { "fact": "lot.remainingKg", "gte": 50 }
    ]
  },
  "messageKey": "advice.maize.dry_before_store",   // i18n key; numbers as placeholders
  "params": { "moisturePct": 13 },                 // value pinned to the reviewed source
  "shortKey": "advice.maize.dry_before_store.short", // USSD and voice form
  "source": { "name": "MoFA/CGIAR Maize Production in Ghana guide", "year": 2025, "url": "...", "locator": "section 3.3", "readOn": "2026-12-09" },
  "evidenceGrade": "official_guidance",           // official_guidance | peer_reviewed | platform_data | expert_opinion
  "needsData": { "minConfidence": null },
  "disclaimerKey": "advice.disclaimer.general",
  "review": { "by": "name, role, org", "on": "2027-01-15", "expiresOn": "2028-01-15", "ticket": "..." },
  "status": "draft",                              // draft | reviewed | live | suspended | expired
  "cooldownDays": 14,
  "forbid": ["recommend_action", "named_party"]   // checked by lint
}
```

Engine rules:
- `evaluateAdvice(facts, now)` is a pure function: facts in, a list of `{ruleId, version, messageKey, params, source, reviewedOn, confidence}` out. Ordering by topic priority, then recency. Max N.
- A rule is served only if `status = live`, `now < review.expiresOn`, the source is present, the message has an approved text in the requested locale (else fall back to English, never to machine text for safety topics) and `needsData` is met. Anything else silently drops (like `observePrice`, advice never breaks a flow).
- Expiry is checked on every read and in the 60 s sweep; an expired rule emits an admin notice 30 days before.
- Tests (vitest, same style as `priceIntel.test.ts`): (a) every rule has source, reviewer, expiry in the future; (b) message text contains no forbidden verbs (sell, hold, accept, decline, buy from, "should") and no brand names; (c) every placeholder in the message exists in `params` or facts; (d) each rule has at least two fixtures: one that fires, one that must not; (e) short form under the character limit in all live locales; (f) a golden table of price facts to messages so "reference only" can never produce a verdict; (g) a rule with a stale review is not returned.
- Run vitest from PowerShell (memory note: it fails under Git Bash).
- Admin view lists rules by expiry date, so the reviewer gets a to-do list.

---------------------------------------------------------------------
## 6. The first 12 rules F2M could ship

All are `draft` until reviewed. "Sign-off" = what the reviewer must confirm. Message text is English draft; each is under about 160 characters where possible.

| # | Id | Trigger over F2M data | Plain message (draft) | Source | Sign-off |
|---|---|---|---|---|---|
| 1 | price.range | Any crop, `estimatePrice` confidence is high or medium, newest under 30 days | "Recent F2M prices for maize: GHS 4.20 to 4.80 per kg (to 12 Dec). An estimate, not an official price." | F2M price_observations (platform data) | Wording only; confirm "F2M estimate" label when basis lacks market/deal rows |
| 2 | price.thin | Confidence low or reference, or count under 3 | "Few recent prices for tomato. Ask at your nearest market before you decide." | Platform data | Wording only |
| 3 | season.harvest-low | MAIZE or YAM, `seasonalOutlook` non-null (4+ years), month is Aug to Sep, farmer has remaining kg | "Maize prices have usually been lowest around September to October. Storing costs money and carries risk; some years the price does not rise." Not a forecast. | WFP Ghana wholesale prices 2006-2023 on HDX (data.humdata.org/dataset/wfp-food-prices-for-ghana), F2M calculation | Agricultural economist: wording, and the yam swing size |
| 4 | season.lean-high | MAIZE or YAM, month Apr to Jul, `seasonalOutlook` non-null. Farmer: "prices have usually been higher June to July". Buyer: "prices have usually been highest around July; early supply can be scarce." | as left | Same as 3 | Same as 3 |
| 5 | maize.dry | MAIZE lot created in the last 14 days, farmer-listed | "Dry maize soon after harvest, to about [X]% moisture, before storing or selling. Damp or heaped grain grows mould and aflatoxin." | Danso et al. 2017, J. Stored Products Research 74:46-55; MoFA/CGIAR maize guide 2025 for the number | Agronomist must set X (13 or other), the simple field test, and the aflatoxin sentence |
| 6 | store.airtight | MAIZE or COWPEA lot, remainingKg at least 100 and unsold for 14+ days | "To keep dry maize for weeks, airtight triple-layer bags (PICS) stop weevils without chemicals. Fill dry grain, tie the neck, do not sew." | Purdue PICS network pages; Ghana maize assessment 2022 (to read in full) | Agronomist: dryness condition, Ghana cowpea claim, bag supplier-neutral wording (no brand beyond the type name) |
| 7 | groundnut.dry-sort | GROUNDNUT lot | "Dry groundnut on a tarpaulin or mat, not on bare ground, and remove mouldy or damaged nuts. Mould can cause aflatoxin." | Kanyam 2016 (UGA thesis) and Ghana aflatoxin sources to be confirmed | Agronomist or food safety: confirm moisture target, sorting yes/no, no soaking sentence |
| 8 | perishable.ageing | TOMATO, PEPPER or PLANTAIN lot, 1 day left on `expiresAt` or no offer after 24 h | "Your tomatoes have waited a day. Fresh produce loses value fast. You can check the recent price range or change your listing. The choice is yours." | F2M commodity clock (platform design) | Wording only; confirm it is not a push to cut price |
| 9 | tomato.pack | TOMATO or PEPPER lot with a buyer or driver trip over about 50 km (use `geo.ts` distance) | "For long trips, pick firm fruit, not the ripest, and use clean crates without overfilling. Soft or squashed fruit is paid as a lower grade." | CGIAR Ghana tomato loss review; WorldVeg crate liners record; UGA breaker stage note (non-Ghana) | Horticulturist: breaker-stage statement, liner materials; replace non-Ghana source |
| 10 | quality.declare | Lot with `qualityDeclared = false` | "Say the quality of your produce. Buyers who need grade A or B cannot be matched to a lot with no grade." | F2M matching rules (`gradeAccepted`) | Wording only |
| 11 | offer.context | An offer exists on a lot; `priceGuidance` confidence medium or better | "This offer is inside the recent range of GHS 120 to 140 per bag. You choose. Ask what grade and pickup day it covers, and that F2M records the deal." | Platform data; F2M deal records and escrow (platform design) | Wording only. Replaces `advice.accept` and `advice.counter`. No negotiating-practice claim without a source |
| 12 | buyer.thin-supply | Buyer request kg is more than kg listed in the region for the crop, or sellers under 2 (`marketOverview`) | "Few sellers list yellow maize near you now (about 800 kg listed). A wider area or a longer window may bring more." | Platform data | Wording only; no sellers named |

Notes
- Rules 3 and 4 are the only ones that rely on outside history, and only for crops where the history exists. All the others are either platform data or need an agronomist's number.
- Excluded on purpose: rice, cassava, tomato, pepper, onion, cowpea and groundnut seasonal timing (see 2.1); any weather or planting advice; fungicide, pesticide, fertiliser; named bag sellers or buyers; onion and yam storage rules (sources too weak for now).

---------------------------------------------------------------------
## 7. What needs an agronomist's or specialist's sign-off

Must be signed before live:
1. The maize moisture number and the simple field test (13% vs under 11%; sources disagree). Also the line "wet grain in a sealed bag grows mould".
2. Hermetic bag guidance and the Ghana-cowpea claim; whether PICS bags are recommended for soybean, groundnut or rice (no evidence read).
3. Groundnut drying target, sorting yes/no, and the aflatoxin sentence.
4. Tomato and pepper picking stage, crate and liner advice, and which Ghana source replaces the US and India ones.
5. The seasonal wording and the size of the yam swing (agricultural economist). Confirm no effect of the 2022 to 2023 price shock; WFP data ends July 2023.
6. Every translation of any item above (native speaker plus the same expert).
7. Whether MoFA grading standards (Ghana Standards Authority) differ from the F2M rubric wording, before any advice that explains grades.
8. A legal check that "estimate, not an official price" wording is enough, and that F2M may publish MoFA/FAO/WFP text with credit (WFP data is CC BY-IGO per docs/PRICES.md; others not checked).

A named person at MoFA (District extension officer or SRID) is the natural first reviewer, with CSIR (Crops or Food Research Institute) or an IITA/KNUST post-harvest researcher as an alternative. Not verified that any has agreed to this.

---------------------------------------------------------------------
## 8. API shape ideas for GET advice

Common response envelope (same text for web, USSD, voice and SMS, like `price.hint.*`):

```jsonc
{
  "generatedAt": 1765238400000,
  "locale": "tw",
  "items": [
    {
      "ruleId": "maize.dry",
      "ruleVersion": 3,
      "topic": "post_harvest",
      "messageKey": "advice.maize.dry",
      "text": "...",              // rendered in locale
      "short": "...",             // USSD and voice
      "params": { "moisturePct": 13 },
      "why": "You listed maize 2 days ago.",   // the rule's trigger in one sentence
      "basis": { "kind": "guidance|platform_price|history", "confidence": "medium", "newestAt": 1765000000000, "scope": "region", "unit": "kg" },
      "source": { "name": "...", "year": 2025, "url": "..." },
      "reviewedOn": "2026-12-15",
      "expiresOn": "2027-12-15",
      "disclaimerKey": "advice.disclaimer.estimate",
      "feedback": { "helpful": "POST /api/advice/feedback" }
    }
  ],
  "notEnoughData": [ { "topic": "price", "reason": "few_recent_prices" } ]
}
```

Endpoints
- `GET /api/farmer/advice?locale=&channel=web|ussd|voice|sms&limit=3` (auth: farmer, same scheme as `/api/farmer/lots`): rules across the farmer's open lots and the crops she has listed; ranks one per topic; includes `lotId` per item.
- `GET /api/farmer/lots/:id/advice` (auth: farmer who owns the lot, or a group role later): lot-level rules 5 to 11. 404 for other people's lots, same as photo-check.
- `GET /api/prices/crop/:code/advice?regionCode=&locale=` (public, no login, like prices): crop-level rules 1 to 4 and storage and handling text; no personal data and no lot facts. This is what USSD "Advice for maize" calls.
- `GET /api/buyer/advice?locale=` and `GET /api/demands/:id/advice` (auth: buyer): rules 1, 2, 4, 12.
- `GET /api/offers/:id/advice` already exists. Keep the route, return the neutral rule 11 text (`position: below|inside|above`), remove `action: accept|counter` and `suggestedPricePerUnit`.
- `POST /api/advice/feedback { ruleId, ruleVersion, kind: helpful|not_useful|wrong, note? }` (rate limited).
- Admin: `GET /api/admin/advice/rules` listing status, reviewer and expiry; `POST` to set status. Reviewer identity and the review date are required fields.

Rules for the API
- Read-only, idempotent, safe to cache per (rule version, crop, region, locale) for minutes. Never mutate a lot, offer or price. No webhook that acts on advice.
- Returns an empty `items` array rather than an error when nothing applies, and a `notEnoughData` entry rather than a made-up number.
- Never include other users' data. Supply and demand totals only as region sums, as `supplyDemandByRegion` does now.
- Log (ruleId, ruleVersion, userId or phone hash, channel, time) for traceability.

---------------------------------------------------------------------
## 9. Sources (access date 2026-12-09 unless stated)

Read in full or in the part needed:
- J-PAL, Phone-based technology for agricultural information delivery (last updated May 2025): https://www.povertyactionlab.org/case-study/phone-based-technology-agricultural-information-delivery
- arXiv 2601.11537, Building AI-based advisory services for smallholder farmers (AIEP), submitted 27 Nov 2025 (abstract page): https://arxiv.org/abs/2601.11537
- Danso et al. 2017, J. Stored Products Research 74:46-55 (AGRIS record): https://agris.fao.org/search/en/records/65de2e4e4c5aef494fdab225
- WFP Ghana food prices, HDX (CSV data to 2023-07-15; HDX record modified 2026-10-25): https://data.humdata.org/dataset/wfp-food-prices-for-ghana
- Repo files named at top.

Search-summary only (confirm before quoting):
- Soldani et al. 2023, JDE 164: https://ideas.repec.org/a/eee/deveco/v164y2023ics030438782300055x.html
- Courtois and Subervie 2015, AJAE 97(3): https://econpapers.repec.org/RePEc:oup:ajagec:v:97:y:2015:i:3:p:953-977.
- Fabregas, Kremer, Schilbach 2019, Science 366:30-38 (doi 10.1126/science.aay3038)
- J-PAL Ethiopia video extension: https://www.povertyactionlab.org/evaluation/video-mediated-agricultural-extension-increase-technology-adoption-among-farmers
- J-PAL Farmerline digital credit Ghana: https://www.povertyactionlab.org/evaluation/digital-credit-support-farmers-input-use-and-productivity-ghana
- Purdue PICS network: https://ag.purdue.edu/department/entm/extension/pics-network/ ; Ghana 2022 maize assessment: https://ageconsearch.umn.edu/record/334071/files/Arthur22055.pdf
- Ghana tomato loss and crates: https://cgspace.cgiar.org/server/api/core/bitstreams/a2c80dbd-c26d-4cb7-b09a-62f46d00b8ad/content (unconfirmed which review this is); WorldVeg: https://worldveg.tind.io/record/66353
- FAO GIEWS Ghana country brief: https://www.fao.org/giews/countrybrief/country.jsp?code=GHA
- MoFA budget estimates (extension ratio, conflicting): https://www.mofep.gov.gh/sites/default/files/pbb-estimates/2022/2022-PBB-MOFA.pdf
- MoFA/CGIAR maize guide (April 2025, text not extracted): https://cgspace.cgiar.org/server/api/core/bitstreams/40fbec24-8696-4f7d-b2d1-f6ade042ac7a/content

Blocked or unreadable: PMC articles (reCAPTCHA), Springer chapters (login redirect), Abokyi-Asiedu (403), HAL (bot check), GSMA PDFs (compressed), Purdue gatesopenres PDF (compressed).

Not found (UNVERIFIED): a Ghana RCT of PAD/PxD or Digital Green; any measured harm from wrong digital advice in Ghana; a Ghana source for "ask for a deposit" or "record the deal"; FAO guidance on time of day to harvest tomatoes; Ghana onion storage guidance; a MoFA statement of the recommended maize moisture; a pepper handling source; whether MoFA still publishes weekly prices.
