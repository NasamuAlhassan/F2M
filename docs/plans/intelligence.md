# Plan: the intelligence part

Written 9 December 2026. Covers the "missing" and "partial" rows of `docs/research/gap-analysis.md` section 10:
daily prices (10.4), demand and supply forecasting (10.5, 10.6), advice (10.11), and risk and anomaly flags (10.10).
Languages and local terms wait for funding, so everything here is written in English first and every user-facing
sentence is a catalogue key.

Based on four research notes (daily price source, thin-data forecasting, risk rules, advice and guardrails). Each
claim below that rests on the web is marked **fact** (read on a page, with the source in the note), **judgment**
(my or an agent's proposal with no data behind it; to be tuned by a backtest or shadow run), or **open**.
The notes are in `docs/research/intelligence-prices.md`, `-forecast.md`, `-risk.md` and `-advice.md`; their key findings are reproduced here so this document stands alone.

## 1. What this plan must not do

From `docs/VISION.md` and the research:

- Never show a sample, a model's estimate or an asking price as "the market price". Every price carries its source kind.
- Never tell anyone to sell, hold, accept or counter. Advice gives context and a range. People decide.
- Never auto-ban, auto-cancel, withhold payment or change a price because of a flag. A flag is a question for a person.
- Say "not enough data" as a normal state, not an error. A forecast that does not beat "same as last month" is hidden.
- Nothing translated by machine goes out as advice (`_reviewed` flag in `docs/I18N.md`). Nothing here is reviewed by an agronomist yet.

## 2. What exists today (checked in the repo)

| Piece | Where | What it does |
|---|---|---|
| Price evidence | `price_observations` (`schema.ts:519`), `priceIntel.ts` | Sources deal 1, market 0.8, ask 0.5, offer 0.35, request 0.35, reference 0.15; 21-day half-life; 180-day cutoff; weighted quantiles |
| Daily series | `GET /api/prices/daily`, `priceSeries` | Median per calendar day, last 30 days, change vs previous day with a price |
| Fair-price check | `priceGuidance`, `GET /api/prices/check` | Verdict on a typed price; sample data gives "unknown" |
| Seasonal outlook | `seasonalOutlook` | Next month and two months direction from seasonal ratios |
| Partner feed | `POST /api/feeds/prices` | Closed unless `PRICE_INGEST_TOKEN` is set |
| Alerts | `alerts` engine, `watches` | Rules, not AI |
| Backtest | `priceBacktest.ts`, `docs/PILOT.md` | One-step rolling test against "same as last month" |
| Perishability | `commodities.category` and `clockType` ('storable' or 'perishable') | **Already in the registry.** Hold-type advice reads this; no new column unless `clockConfig` lacks a shelf life (check in stage 0) |
| Risk | `listingShort.ts` unusual-price prompt (more than 8 times or under 1/8 of usual) | The only check; never blocks |

Facts that shape the plan:

- **The seasonal outlook failed its own test.** `PILOT.md`: estimate off by 18% against 17% for "same as last month"; seasonal direction right 29 of 57 times. So we gate forward moves on a passing backtest rather than add more arrows.
- **There is no free, licensed, observed Ghana price feed from the last week** (fact, `docs/research/intelligence-prices.md`). WFP on HDX ends 15 July 2023 (CC BY-IGO). The World Bank series runs to November 2026 but is machine-learning imputed: show it as "estimate", never in the headline.
- **New: MoFA SRID publishes a CSV** (`srid.mofa.gov.gh/node/18`; 10,779 rows, 16 April to 31 October 2025, retail and wholesale, all 13 F2M crops, last modified 7 November 2025). It has no licence and no units stated (values look like cedis per kg), and it is dirty: about 2 markets a day per crop, 76 market spellings collapsing to about 43, 434 rows without a market, outliers such as millet at 219. A missing licence is not permission: we use it privately for backtests only and the owner asks `msu@srid.mofa.gov.gh` in writing.
- **Forward supply is observable only for storables.** `lots.ts:71` limits perishables to today or tomorrow.

## 3. Fix first (stage 0): the code already conflicts with the guardrails

| Problem | Where | Change |
|---|---|---|
| `adviseOffer` returns `action: 'accept'` and "accepting is reasonable" / "Consider countering at X": advice to commit | `aiAssist.ts:228`, `en.json` `advice.accept`, `advice.counter` | Replace with neutral context: the offer is below / inside / above the recent range, with the range and its basis. Drop `action` and `suggestedPricePerUnit`. Update `aiAssist.test.ts` (it asserts "Consider countering") |
| "Good price." | `en.json` `price.hint.fair` | "Inside the recent range: {low} to {high}." |
| "Market price (per kg)" with no source or date | `en.json` `ussd.prices.market` | "F2M estimate, {date}: {price} per kg ({n} reports)." Its basis is mostly F2M's own asks and offers |
| `latestByMarket` reads only `market` rows from the last 180 days | `priceIntel.ts:603` | Returns nothing today. Keep it, but the board never depends on it |

Exit test: a test that scans catalogue values for the forbidden verbs (sell, hold, accept, counter, "good price", "bad price") in advice and price-hint keys.

## 4. The daily price board

**What it is.** One row per crop per region: a headline figure only when enough independent reports support it, otherwise a range, otherwise "last confirmed" greyed out. Never a made-up number.

### 4.1 Where the data comes from (honest)

1. F2M's own deals (weight 1), listings and offers (asks capped, see below).
2. **Reporters** (new): paid field agents in hub markets, aggregators, drivers (loading and gate prices), market queens as call-back verifiers. Channels: USSD report menu, voice line, web form with a photo of the scale. No WhatsApp. Frequency: perishables twice a week, grains and tubers weekly, daily only where deals are daily. Judgment: pay about GHS 2 to 5 a validated report; the research's best documented method (JRC/IITA Nigeria crowdsourcing, EUR 30027, CC BY 4.0) found **reports fell to near zero when rewards stopped**, so treat rewards as a running cost, capped per person (1 a day, 2 a week, 4 a month there).
3. Published official data, shown on its own line: MoFA CSV (when permitted), WFP history (to July 2023, labelled as history), World Bank (labelled estimate).
4. Practice data (simulated users) has weight 0 and a "practice" badge. `simMode()` already exists.

### 4.2 The method (judgment, tuned by backtest)

- **One vote per reporter per crop, area and day.** Reporters sharing a phone, device or organisation count as one. A new reporter ramps from weight 0.25 to 1 over two weeks. No reporter may carry more than 25% of the total weight.
- **Asks and offers together are capped at 40% of the weight and can never publish a headline alone.** (Today `deal` weighs 1.0 and asks and offers also feed the estimate, so a wash trade or a stream of fake asks could move "the market price". Wash trades between linked accounts are excluded; this ties to risk rule R11.)
- **Windows.** Perishables (tomato, pepper, onion, plantain): 4 days, half-life 2 days. Grains, tubers, legumes: 10 days, half-life 5 days. The existing 21-day half-life stays for the fair-price hint; it is too slow for a ticker.
- **Outliers.** Reject beyond 3 times the 90-day weighted median. Hold for confirmation beyond 1.6 times. With 6 or more reporters also drop values with a robust z (median/MAD) above 3.5.
- **Figure.** Weighted median. Band = 25th to 75th percentile, at least plus or minus 8%.
- **Gate (status).**
  - `confirmed`: at least 3 independent reporters, at least one firm source (a deal or a verified reporter), and n and k shown ("4 reports from 3 people").
  - `thin`: 2 reporters. Range only, no change arrow.
  - `stale` / `none`: show "last confirmed {date}" greyed for at most 14 days (perishables) or 30 days (others), no arrow. After that, nothing.
- **Change arrow** only when both days are `confirmed`.
- **Nearest market.** When a region has no data, return the nearest region that has, with its distance (`geo.ts`), labelled as another place.

### 4.3 API (new and changed)

`GET /api/prices/board?regionCode=&locale=` (public, like the notice board):

```
{ generatedAt, simulated,
  crops: [{
    commodityCode, commodityName, perishable, unit: { code, name, kgPerUnit },
    status: 'confirmed' | 'thin' | 'stale' | 'none',
    headline: { pricePerKg, pricePerUnit, low, high, day, ageDays,
                nReports, nReporters, kinds: ['deal','report','ask'] } | null,
    change: { pct, fromDay } | null,
    lastConfirmed: { day, pricePerKg } | null,
    lines: { observed: Line | null, official: Line | null, estimate: Line | null },
    nearest: { regionCode, name, distanceKm, pricePerKg, day, kind } | null,
    series: [{ day, pricePerKg, n, status }],
    sentence: string,           // one server-built sentence; web, USSD and voice reuse it
    sparklineSentence: string } ] }
// Line = { pricePerKg, low, high, day, ageDays, n, kind, place, source }
```

Every price row anywhere in the API gains the same provenance block: `kind` (report, deal, ask, estimate, official, practice), `place`, `day`, `unit`, `n`, `ageDays`. `/prices/daily` stays for now and is marked deprecated.

Reporter side:

- `POST /api/prices/report` (reporter role): `{ commodityCode, regionCode, market, unitCode, price, observedAt }`. Held until validated (peer comparison, comparison with our own deals, call-back on about 10% of reports). Returns `{ status: 'accepted' | 'held' | 'rejected', reasonKey }`.
- `GET/POST /api/admin/reporters` (add, pause, reliability score, ramp). Append-only audit log.
- USSD: report menu for a reporter number; voice later.

Tables: `price_reporters` (account, kind, rampStart, reliability, status); `price_observations` gains `reporter_id`, `status` (accepted / held / rejected), `unit_code`.

MoFA CSV (owner decision 1, section 11): an importer (`dataset: 'mofa-srid'`, `source: 'reference'`) feeds the board's **official** line, shown to users with the credit "Source: Ministry of Food and Agriculture, SRID" and the date of the data, never in the headline. The file has no licence; the owner chose to use it in the prototype and will treat written permission as a later improvement.

## 5. Forecasts ("outlooks")

**Finding.** No African evidence was found that price forecasts help farmers; current-price information has mixed evidence (fact: Esoko Volta price SMS about +9%, a Northern Region study +7 to +10% by crop; an Indian SMS trial found none). Farmers in northern Ghana misread probabilities (fact, two studies). So forecasts are descriptive first, and always a range.

### 5.1 Method (plain arithmetic, no ML library)

- **Seasonal ratio times current level, shrunk toward a zone pool**: weight `w = years / (years + 3)` (judgment). Pool north (one season) and south (two seasons) separately. Empirical interval from past errors.
- **Not yet:** damped Holt, Croston/SBA, full ETS. They wait for 12 to 36 months of data and a passing backtest.
- **Seasonal facts we may cite** (fact, IFPRI SSP Working Paper 60, 2021, MoFA wholesale prices 164 markets 2012 to 2020): maize lowest in October, peak in June at index 123 (October = 100); tomato peak in May, about 69% above September; onion lowest in April, peak in November, about +94%, with most supply imported. Our own computation from WFP to July 2023: maize peaks in July, lowest in October, about a 27% swing; yam similar but mixes units (needs an economist's check); rice and cassava swings too small to act on; tomato, onion, pepper, cowpea have under 4 years of data; no groundnut series. No authoritative MoFA calendar was found for yam, tomato or onion. **Holding grain is not a sure gain**: IFPRI puts storage and interest at about 28% of value over nine months; a 30-country study found the lean-season price failed to beat the harvest price 16.3% of the time.

### 5.2 Gate (judgment, to be tuned by the backtest)

| Output | Shown only when |
|---|---|
| Trend | at least 5 observations in each 30-day window, from at least 3 distinct days |
| "Usually lowest in X, highest in Y" | at least 5 years of official data (repo uses 4 today) |
| Forward move (next month, two months) | at least 24 backtest origins; at least 10% better than naive on median error and better in at least 60% of origins; 80% interval coverage between 70% and 90%; official data under 3 months old. Otherwise `nextMonth` and `twoMonths` are hidden |
| Forward supply | at least 5 lots from at least 3 farmers; never beyond 2 days for a perishable |
| Intentions summary | at least 10 farmers |
| Demand | at least 4 requests from at least 3 buyers in 8 weeks |
| Repeat-buyer cadence | at least 4 settled orders |

Confidence is only `low` or `medium` for forward-looking output in the first year, never `high`. Every result carries a standing "not a promise" sentence.

### 5.3 API

One type for all three kinds:

```
Outlook = { kind: 'price'|'supply'|'demand',
  status: 'ok'|'not_enough_data'|'no_better_than_baseline'|'stale'|'not_applicable',
  reasonKeys: string[], method: string, nature: 'reported'|'estimated',
  point?, low?, high?, interval?: { level, empiricalCoverage, nErrors },
  frequency?: { hits, years },              // "7 of the last 9 years"
  basis: { n, distinctPeople, years, newestAt, pooledFrom? },
  skill?: { baseline, nOrigins, errMethod, errBaseline, beatsBaseline },
  confidence?: 'low'|'medium', sentence: string, disclaimerKey: string, forecastLogId: string }
```

- `GET /api/outlook/price?commodity=&regionCode=`, `/api/outlook/supply`, `/api/outlook/demand`, `/api/outlook/skill` (the public backtest result per crop).
- Admin: per-crop switch to suppress an outlook.
- Tables: `forecast_log` (every forecast issued and, later, what happened: the audit of our own accuracy); `crop_calendar` (region, crop, sowing/harvest months, source URL and date read; curated by hand, not scraped).
- New data we must start collecting: supply by ready-date week (storables, totals only), demand by delivery window, USSD "when will it be ready / how many bags" for perishables, and planting intentions asked by USSD (shown as "farmers say").
- Backtest harness: rolling origin, baselines naive / seasonal naive / trailing mean, MASE, direction counts, interval coverage. Runs in the test suite on the MoFA and WFP files and on the simulation.

## 6. Advice

### 6.1 Rule catalogue (data, not code)

Rules live in `packages/core/src/advice/catalog/*.json`, reviewable in git. An entry:

```
{ id, version, audience: 'farmer'|'buyer'|'both',
  trigger: { /* closed set of predicates over F2M facts */ },
  messageKey, shortKey,                // short = one USSD/voice line
  source: { title, url, readOn }, evidenceGrade,
  reviewer: { name, role, reviewedOn } | null, expiresOn, status: 'draft'|'live'|'retired' }
```

A pure `evaluateAdvice(facts)` drops rules that are expired or untranslated, and returns an empty list with a `notEnoughData` entry rather than an invented number. Owner decision 2 (section 11): there is no Ghanaian reviewer yet, so the twelve rules go live in the prototype with `reviewer: null` and `reviewState: 'published-research'`. Each card shows its source and the standing sentence "Based on published research. Not yet reviewed by a Ghanaian agronomist." No reviewer name is ever invented. When a real reviewer is found, they review and the rules change.

### 6.2 First twelve rules

1. `price.range` - the recent range and its basis for this crop and place.
2. `price.thin` - "few prices lately" instead of a verdict.
3. `season.harvest-low` - maize and yam only: prices are usually lowest around harvest (October).
4. `season.lean-high` - farmer and buyer wording; says storage costs can eat the gain.
5. `maize.dry` - dry immediately after harvest.
6. `store.airtight` - sealed storage bags for maize and cowpea.
7. `groundnut.dry-sort` - dry on a tarpaulin and sort.
8. `perishable.ageing` - a perishable lot is losing days; reads `clockType`. **No hold-type advice for perishables, ever.**
9. `tomato.pack` - crates and liners.
10. `quality.declare` - declare quality honestly; a downgrade at delivery costs more.
11. `offer.context` - neutral: the offer is below, inside or above the recent range. Replaces accept/counter.
12. `buyer.thin-supply` - few lots of this crop nearby right now.

**Needs a specialist's sign-off before any goes live** (no MoFA or CSIR reviewer has agreed; open): the maize moisture figure (sources say 13% and under 11%, unresolved), the sealed-bag wording and the Ghana cowpea claim, groundnut drying, tomato picking stage and liners (current sources are not Ghanaian), the seasonal wording and yam swing, whether Ghana Standards grade text differs from our rubric, the legal wording of "estimate, not an official price", and every translation. There is no usable source for pepper, onion storage, or "ask for a deposit"; none of those ship.

### 6.3 API

- `GET /api/farmer/advice`, `GET /api/farmer/lots/:id/advice`, `GET /api/prices/crop/:code/advice` (public; the USSD "Advice for maize" calls this), `GET /api/buyer/advice`, `GET /api/demands/:id/advice`.
- `GET /api/offers/:id/advice` stays but becomes the neutral context in section 3.
- `POST /api/advice/feedback` (helpful / not helpful / wrong) and an admin rule list.
- Each item: `{ id, text, short, why, basis, source, reviewedOn, expiresOn }`.

## 7. Risk and anomaly flags

**Design (fact and judgment).** A flag is a question for a human, not a finding. No flag below its evidence floor, and none when a harmless reason is clearly present. Everything normalised to per kg (`kgPerUnit`); informal units widen tolerances about 1.5 times. Failing to reach someone goes to a separate "needs help" queue, never to trust. If a failure rate spikes platform-wide (a mobile-money outage), raise one system flag and suppress the per-person ones. Flags never touch matching, ratings or what buyers see (the existing driver strikes stay a separate system). Only closing a stale flag is automatic. Small counts use the Wilson lower bound (4 of 5 gives 0.38; 3 of 5 gives 0.23). Rule-based systems get learned by fraudsters (GSMA, March 2024: 54.9% of providers call theirs not very effective), so rules are reviewed and retuned, and flags are never the only defence.

**Data protection (Act 843, text read).** s.41: significant decisions made only by automatic means need notice and reconsideration within 21 days; our flags decide nothing, which keeps us clear, but a lawyer must confirm. s.24(4): keep a record used for a decision long enough for the person to ask for it. s.26: data must be up to date, so flags expire. s.33: correction on request, with a note if refused. The privacy notice (`PRIVACY_VERSION 2026-12.4`) says nothing about risk checks: bump it. Store ids and counts only, never transcripts or device data. Retention periods are proposals for the owner and a lawyer.

**Rules.** Each has a minimum-evidence floor, a severity and a suggested action; full triggers are in `docs/research/intelligence-risk.md`. Thresholds are judgment and run in **shadow mode** (computed and logged, not shown) on the simulation first.

| Rule | What it asks | Needs |
|---|---|---|
| R1 price far from market | Is this price an outlier (median/MAD, cutoff 3.5)? | nothing new |
| R2 quantity unusual for this farmer | Much more than their history | nothing new (farm size absent) |
| R3 possible duplicate listing | Same crop, place, quantity, near time | lot idempotency key, so a USSD retry is not a duplicate |
| R4 same produce committed twice | Two live commitments on one lot | nothing new. Urgent |
| R5 repeated farmer-side failure after a buyer committed | | `contracts.endedBy` column |
| R6 repeated buyer-side failure | | same column |
| R7 new buyer bidding far above market | | nothing new |
| R8 claim patterns | | nothing new |
| R9 grade far below declared, repeatedly | route to inspection | nothing new |
| R10 shared or self-dealing phone or mobile-money number | | `momoMsisdn` is not unique today |
| R11 manipulated price signal | wash trade, stream of asks | links between accounts |
| R12 two independent fraud reports | | support-case category |
| R13 payout number changed before payment | | payout-number change log |
| R14 new-account burst | info only | nothing new |
| R15 seller unreachable | help queue, never trust | nothing new |
| R16 group representative anomalies | parked | groups data exists |

**API.**

- `GET /api/admin/flags?status=&severity=&category=trust|help|system&rule=&subject=&shadow=&cursor=`.
- Each flag: `id, rule, severity, category, sentence` (one line), `evidence` (ids and counts only), `minimumEvidence` and `found`, `harmlessExplanations` (each `present` / `absent` / `unknown`), `moneyAtStake`, `suggestedActions`, `ageDays`, `status`.
- `GET /api/admin/flags/:id`, `GET /api/admin/people/:kind/:id/flags`.
- `POST /api/admin/flags/:id` `{ to: 'in_review'|'dismissed'|'confirmed', note }` (note required, `reviewerOf`, append-only `flag_events`).
- Tables: `risk_flags`, `flag_events`; columns `contracts.ended_by`, `lots.client_key`, a payout-number change log.

## 8. Build order

Each stage ends with the type check clean, tests written first for the rules, and the full suite passing. Nothing here touches real users; everything runs on the simulation.

| Stage | Contents | Size |
|---|---|---|
| 0 | Section 3 fixes; read `clockConfig` for a shelf life; forbidden-verb test; update `PRICES.md` | small |
| 1 | Board engine (weights, windows, gate, nearest market), `/prices/board`, provenance block on price rows, MoFA CSV importer (private), `forecast_log` and the extended backtest | medium |
| 2 | Reporters: table, `POST /prices/report`, admin, USSD report menu, validation and call-back queue | medium |
| 3 | Outlooks: re-framed seasonal (spread, "N of M years", shrinkage, hidden unless it beats naive), supply and demand totals, repeat-buyer cadence, `crop_calendar`, intention asks | medium |
| 4 | Advice engine and catalogue, the twelve rules as `draft`, neutral `offer.context`, advice endpoints | medium |
| 5 | Risk flags in shadow mode: R1, R2, R3, R4, R9, R14, R15 first (no new columns), then R5, R6, R10, R11, R13 after the new columns; reviewer screen API | medium to large |

The web session (apps/web) builds screens from the shapes above after stage 1, 3, 4 and 5 land respectively; shapes may change in review, and I will tell it.

**Built (stages 1 and 2, backend, 9 December 2026).** `domain/priceBoard.ts` (engine, constants marked judgment at its top, loader, sentences), `GET /api/prices/board`, `domain/priceReporters.ts` with `POST /api/prices/report` and the admin routes in `routes/api/adminPrices.ts`, the USSD report menu (`screens/report.ts`), `domain/priceImportMofa.ts` with `npm run prices:import-mofa -- <file>`, `domain/sourceFetches.ts`, and the rolling-origin harness, `forecast_log` writer and baselines in `priceBacktest.ts`. Migrations 0014 to 0017. Deviations from the plan: thin days carry `pricePerKg: null` in `series` and in `headline`; `nearest` also carries `status`, `low` and `high`; on a practice server every F2M line is labelled `practice`; MoFA is imported wholesale-only by default. Tests: `priceBoard.test.ts` (core and server), `priceBacktest.test.ts`, `priceImportMofa.test.ts`, `sourceFetches.test.ts`.

**Built (scheduled fetch, backend, 9 December 2026).** `domain/priceFetch.ts`: `fetchMofa` (reads `srid.mofa.gov.gh/node/18`, picks the newest CSV by the date in its name, falls back to page order, imports wholesale rows idempotently) and `fetchWfp` (HDX CKAN `package_show`, picks the Ghana food-price CSV, imports through `importWfpCsv`; its `last_data_date` stays 2023-07 while `last_ok_at` advances). The World Bank series has no fetcher and `recordFetch` is never called for it (login and terms on the Microdata Library); the admin list shows it as a manual source. Safety in `safeGet`: https only, two exact hosts (plus `*.humdata.org` for the file HDX names), redirects only within the same host (three at most), 30 s limit, bodies over 40 MB refused while streaming, User-Agent `F2M price fetch (+prototype)`, no retry on 403 or 429 (error recorded, stop), at most one attempt per source per 20 hours (`last_run_at`, failures count) unless an admin forces it, a failed fetch keeps the last good data. If HDX serves the file from a cloud-storage host after a redirect, that is refused and shows as an error: it has not been checked against the live site. Config: `PRICE_FETCH` (`on` or `off`; unset means on only when `NODE_ENV` is `production`); the practice server (`F2M_SIM=1`) never fetches, and `off` blocks a forced run too. Schedule: `sweepOnce` calls `startScheduledPriceFetch`, which does nothing when fetching is off and otherwise runs both sources one after the other through `runInBackground`, behind a short per-source claim so two servers do not both fetch. Admin: `GET /api/admin/price-sources` and `POST /api/admin/price-sources/:source/fetch` (staff, note required, a forced run; 409 when fetching is off). Tests: `priceFetch.test.ts` (core, 21) and `priceSources.test.ts` (server, 7), all with a stand-in `fetch` and no network.

**Built (stage 3, outlooks, backend, 9 December 2026).** `domain/outlook.ts` (the shared `Outlook` type, every threshold as a named constant marked judgment at its top, the pure gates, shrinkage, `priceOutlook`, the per-crop backtest `cropSkill`/`outlookSkill`, the forecast-log writer `recordOutlook` and the daily scorer `resolveDueOutlooks`, staff switches, the calendar reader) and `domain/supplyOutlook.ts` (supply by ready-date week, demand by delivery week, repeat-buyer cadence, farmers' intentions). Routes in `routes/api/outlook.ts`: `GET /api/outlook/price|supply|demand|skill` (public) and `GET /api/buyer/outlook/cadence` (a buyer's own); admin `GET/POST /api/admin/outlook-switches` in `adminPrices.ts`. Migration 0018 (`supply_intentions`, `crop_calendar`, `outlook_switches`); `crop_calendar` is seeded in `db/seed.ts` with seven rows, each from a source named in the research notes with its URL and read date (the two lines from a search snippet say so in their title). USSD: home line 11 (shown until a farmer has answered in the last 30 days) and `screens/intent.ts`. Deviations from the plan: the price outlook is gated per horizon, so next month and two months can differ; the skill test runs on the crop's national monthly series (two markets or more a month, longest unbroken run) and the forward range is that ratio applied to F2M's current estimate; a forward move also needs an out-of-sample 80% interval coverage between 70% and 90% (the plan's rule), counted on errors the interval has not seen; the trend gate (5 observations, 3 days) is applied through new options on `priceTrend`, whose defaults are unchanged for the price check; a week with fewer than 3 farmers or buyers is folded into "other weeks"; intentions show kilograms only when at least 3 of the 10 answering farmers expect some; the cadence aggregate needs 3 buyers with 4 settled orders each and is not logged (`forecastLogId` is null: it forecasts nothing); Savannah counts as north, Bono East and Oti as south (the notes do not say). With the real WFP file, which ends July 2023, every price outlook reads `stale`: the usual season is stated and no forward range is shown. Tests: `outlook.test.ts` (core, 44) and `outlook.test.ts` (server, 12), plus the `outlook.` and `ussd.intent.` prefixes in `guardrails.test.ts`.

**Built (stage 4, advice, backend, 9 December 2026).** `advice/rules.ts` (the closed rule schema and predicate set; a reviewer can only be `null`), `advice/catalog/*.json` (six files, the twelve rules, all `live`, `reviewer: null`, `reviewState: 'published-research'`, every `expiresOn` 2027-06-30: a judgment, commented in `advice/catalog.ts`), `advice/engine.ts` (pure `evaluateAdvice` and `evaluateAdviceMany`), `advice/facts.ts` (`farmerAdviceFacts`, `lotAdviceFacts`, `cropAdviceFacts`, `buyerAdviceFacts`, `demandAdviceFacts`, `offerAdviceFacts`), `advice/service.ts` (staff switches, anonymous feedback, the admin list). Routes in `routes/api/advice.ts`: `GET /api/farmer/advice`, `/farmer/lots/:id/advice` (404 for another farmer's lot), `/prices/crop/:code/advice` (public; `regionCode`, `locale`, `audience`), `/buyer/advice`, `/demands/:id/advice` (404 for another buyer's), `POST /api/advice/feedback`, `GET /api/admin/advice-rules`, `POST /api/admin/advice-rules/:id/suppress`. Migration 0019 (`advice_feedback`, `advice_switches`). Every answer carries `standing: { research, estimate }` and each item its own `standing` list, `source`, `evidenceGrade` (READ, SNIPPET, COMPUTED or PLATFORM) and `reviewedOn: null`. Language guard: a locale gets advice only when its catalogue has a non-empty `_reviewed`; otherwise the whole answer is English (`locale` says which). Absolute rule in the engine: topics `season` and `storage` are never served for a crop whose clock is not `storable`. Deviations and choices: no moisture percentage for maize (13% against under 11% is unresolved); "keep grain off the ground" is not stated (the Danso et al. 2017 abstract supports drying at once and avoiding heaps, not that); `season.lean-high` is maize only (the 28% and 16.3% figures are about maize) and `season.harvest-low` covers maize and yam with a yam caveat about mixed units; `tomato.pack` is tomato only (no usable pepper source); `store.airtight` makes no Ghana cowpea claim and does not say wet grain moulds in a sealed bag (unverified); groundnut sorting is stated as mixed; `store.airtight`, `groundnut.dry-sort`, `season.lean-high` and `tomato.pack` rest on search summaries (grade SNIPPET). Rules that rest on F2M's own records cite an in-app path (`/prices`), since there is no outside document. `GET /api/offers/:id/advice` is unchanged; `offerAdviceFacts` and the `offer.context` rule are ready for a screen to use. Not built: automatic suspension after two "wrong" reports, and a log of what was shown. Tests: `advice/advice.test.ts` (core, 29) and `advice.test.ts` (server, 10), plus the `advice.rule.` and `advice.short.` prefixes in `guardrails.test.ts`.

**Built (stage 5, risk flags in shadow mode, backend, 9 December 2026).** `domain/risk/`: `stats.ts` (median, MAD, modified z with cutoff 3.5, Wilson lower bound at z 1.96), `rules.ts` (every rule as a pure function over a facts object; every threshold a named constant marked judgment, to be tuned in shadow mode), `facts.ts` (the database gatherers, read only, each guarded so one failing costs only its own rules), `engine.ts` (`evaluateRules`, `runRiskFlags`, `runRiskFlagsIfDue`, `purgeOldFlags`), `explain.ts` (catalogue keys), `service.ts` (list, one flag, a person's flags, `moveFlag`). Routes in `routes/api/adminFlags.ts`, all behind `authAdmin`: `GET /api/admin/flags` (filters status, severity, category, rule, subjectKind, subjectId, shadow; cursor and limit) (the plan's single `subject=` filter became `subjectKind` and `subjectId`), `GET /api/admin/flags/:id`, `GET /api/admin/people/:kind/:id/flags` (farmer or buyer), `POST /api/admin/flags/:id` with `{ to: in_review | dismissed | confirmed, note }` (note required, at least 3 characters), `POST /api/admin/flags/run` (409 `FLAGS_OFF` when the switch is off). There is no route to edit or delete a flag, and none outside staff. The sweep calls `runRiskFlagsIfDue` at most once an hour (lease `lease.risk.flags`); it returns a result and never throws. Migration 0020 (`risk_flags`, `flag_events`, `contracts.ended_by`, `contracts.end_reason_key`, `lots.client_key`).

Rules shipped: R1 (price far from the crop's other live reports, per kg, informal units widen the band 1.5 times, a likely unit slip is a harmless explanation that silences it), R2 (quantity unusual), R3 (duplicate listing; a retry carrying the same `client_key` is the same request and is never flagged), R4 (the same produce committed twice; a system flag about the lot, urgent), R5 (repeated farmer-side failure after a buyer paid), R6 (repeated buyer-side failure to pay), R7 (new buyer with high bids), R9 (grade below declared; category help), R10 (shared payout number across three accounts or more, and an order between two accounts on one phone or payout number), R11 (price signal: a repeat pair far from the usual price, and one account behind most recent reports), R12 (two reports from different people), R14 (new account burst), R15 (unreachable, category help, never trust), and S1 (a platform-wide failure spike: one system flag, and the per-person flags of that family stay silent). Left out: R8 (claim patterns: a claim is a buyer's right and, with too few real claims to tell a careless seller from one bad batch, a rule on it would read a buyer using that right as a pattern; build it once there is a volume of claims to normalise against), R16 (group representative anomalies: parked in the table above), R13 and its `payout_number_changes` table (no code path changes `momoMsisdn` today; build both when one is added). Also not built: R4's second trigger, the R10 ratings ring, and the cross-farmer variant of R3.

`contracts.ended_by` records who acted (the actor: farmer, buyer, or system for a timer, the grader and the sweep) and `end_reason_key` records why. They are set at every end in the state machine (`contractMachine.ts`): a farmer declining (`offer_declined`), an offer running out (`offer_expired`, system), a payment that never came (`funding_failed`, system), a missed pickup window (`pickup_window_missed`, system), a rejected grade, also after a disputed re-grade (`grade_reject`, system), and a combined order that fell short (`combined_order_short`, system). `driver` and `staff` are never set today because no code path ends an order that way; a caller may pass `endedBy` and `endReason`. Orders ended before this change have both null, and R5 and R6 do not count them. `lots.client_key` is the USSD session id (`ussd:<id>`) or a web form's own key, unique per farmer; `registerLot` returns the lot already made for a repeated key, and the optional `clientKey` is accepted on `POST` of a listing.

Principles as built. A flag is a question for a person: nothing under `domain/risk/` writes to any table but `risk_flags`, `flag_events` and the one lease row (a test scans the source), and no flag changes a farmer, buyer, lot, order, price, rating, match, search result or payment. Driver strikes are separate and untouched. The only automatic act is closing a stale flag: open or in review for 30 days (Act 843 s.26), or open and no longer true (a rule that did not run, because a gatherer failed or a spike holds its family, never closes anything as cleared). A flag a reviewer dismissed is quiet for 60 days and an expired one for 30, unless the count of evidence has doubled; the next episode has its key suffixed `#2`, `#3`. Constants for keeping: expired 60 days, dismissed 90, confirmed 730 (`EXPIRED_RETENTION_DAYS`, `DISMISSED_RETENTION_DAYS`, `CONFIRMED_RETENTION_DAYS`: judgment, for the owner and a lawyer to set). Only ids and counts are stored: no transcript, device data, phone number, payout number or name. `RISK_FLAGS` is `off`, `shadow` or `on`; unset means shadow, and off under `NODE_ENV=test` unless a test sets it. In shadow, flags are stored with `shadow = true` and returned only with `?shadow=1`; in `on` a shadow flag that still stands comes into view at the next run. Nothing is ever shown to the flagged person or to other users. English wording is `risk.*` in `en.json` (118 keys, neutral, scanned for forbidden words in `risk.test.ts`); other languages are not drafted.

Open items. (1) The privacy notice (`PRIVACY_VERSION` 2026-12.4) says nothing about risk checks: it needs the owner's say before `privacy.ts` is edited, and flags should stay in shadow, on the practice server, until it does. (2) Flags are not yet part of the data export or the deletion flow; they hold ids, so they must join both before real users. (3) Every threshold is a first judgment and has not been tuned: run in shadow on real activity, read what is raised, and set them. (4) The reviewer screen is for the web session to build from these shapes.

**Built (matching with asking price, backend, 9 December 2026).** `domain/matchFit.ts`: the pure `assessMatch` returns `{ fit: 'exact' | 'partial', gaps, missing, excluded, explain }` for a lot and a request. Gaps: `price` (the farmer asks MORE than the buyer's maximum for the lot's grade, with the percent above; asking the same or less is within range and is not a gap), `quantity` (kilograms short; a bigger lot is fine), `grade` (below the lowest grade taken), `distance` (beyond the crop's decay reach, still listed), `readyDate` (after the needed-by date), `unit` (an informal unit with no usable weight; quantity is then not judged). Missing, never a gap: `askingPrice`, `maxPrice` (a price of zero for the grade counts as none), `quality` (never asked), `readyDate` (only if the date is not a date; the column is not null and defaults to listing day, so a skipped date cannot be told apart without a new column), `location` (no GPS and no community), `unitWeight` (any informal unit: the listing uses a typical weight). The buyer's maximum is the request's price for the grade the farmer declared, or for the lowest grade taken when quality was never declared. Hard filters unchanged (crop, lapsed listing, sellable status, stock, grade floor, delivery window); one more, `priceFar`: an ask more than `MAX_PRICE_GAP_PCT` (35, judgment) above the maximum is left out of the candidate list. Ranking: `rankScore` adds `PRICE_WITHIN_BONUS` (0.04) when the ask is within the maximum and takes off `PRICE_GAP_PENALTY_PER_PCT` (0.004) per point above it, capped at `PRICE_GAP_PENALTY_CAP` (0.14), all judgment; `compareRanked` puts an exact match above a partial one at an equal rank score. Wording is `match.*` in `en.json` (scanned by the guardrail test); `explain` is one English line such as "Asks GHS 4.00 per kg; the request allows up to GHS 3.60, 11% apart. Quantity matches." Where it shows, all additive: `GET /api/engine/feed` (each match gains `fit`, `gaps`, `missing`, `explain`), `GET /api/demands/:id` (each match, now ordered by rank score), `GET /api/contracts/:id` (`match` gains the same four), and a new read-only `GET /api/demands/:id/candidates` (lots that could supply an open request, best first, each with `fit`, `gaps`, `missing`, `explain`, `askingPricePerKg`, `maxPricePerKg`, `alreadyAsked`; the buyer's own request only). Not changed on purpose: the engine's own bidding in `matching.ts` (`matchDemand`) neither reads nor orders by any of this, so who is asked, in what order and at what price is exactly as before, including lots whose ask is far above the request's price; the new code only reads and labels, and nothing in it bids, holds or contracts. An existing match compares its own kilograms with the whole request, so one farmer's share of a larger request reads as a partial supply. Tests: `matchFit.test.ts` (core, 23) and `matchFit.test.ts` (server, 2), plus the `match.` prefix in `guardrails.test.ts`.

## 9. What needs someone other than me

| Need | Who | Why |
|---|---|---|
| Written permission to use the MoFA price CSV and a live feed | owner, to `msu@srid.mofa.gov.gh` | no licence stated |
| A named agronomist or extension officer to review advice | owner | none has agreed |
| A lawyer: "estimate, not an official price" wording; automated profiling under Act 843; advice liability | owner | not investigated |
| Paying reporters; payout rails | owner | cost is a running one |
| A USSD short code and telecom fees | owner | not costed |
| Policy: confirm by call before paying a changed mobile-money number | owner | a payment policy, not a flag |
| Privacy notice change for risk checks | owner, with lawyer | notice must say it |
| GSS unit conversion factors (a 2026 survey is to publish them; no URL or licence yet) | wait | open |
| World Bank series licence text | check | open |

## 10. Open questions

- Are the MoFA CSV prices cedis per kg, and is there a file newer than 4 November 2025?
- Which World Bank months are observed and which imputed?
- How many reports a day will F2M's own traffic give per hub? (Unknown until there is traffic. The first answer will come from the simulation, which is not evidence.)
- How do traders react to published prices? Test in one market first; no public source found.
- Does this change a farmer's outcome? No African trial of forecasts was found; the only honest test is a pilot, and nothing here has been tried with farmers.

## 11. Owner decisions (9 December 2026)

Given by the owner to the web session and passed on. They override the cautious defaults above where stated.

1. **MoFA price CSV is used and shown**, on the `official` line only, with the credit "Source: Ministry of Food and Agriculture, SRID" and the date of the data. Never in the headline. It has no stated licence and its newest row is 31 October 2025, so the line will normally read as old. Written permission is a later improvement, not a precondition.
2. **Advice goes live without a reviewer**, as in section 6.1. The never-hold-advice-for-perishables rule stays.
3. **No lawyer for the prototype.** The wording "estimate, not an official price" stays anyway. Act 843 and advice-liability questions remain open for before real users.
4. **Prices keep updating.** The board is computed from the evidence on every read, so a deal or a report moves it at once; a `prices` event goes out on the live stream when one is recorded. For published sources, a scheduled fetch records when it last ran (`source_fetches`: source, last run, last success, rows, newest data date, last error) and the board shows "last updated".
   - **Feasible:** the MoFA CSV (public URL; the file name carries a date, so the fetch reads the dataset page for the current link) and WFP on HDX (a stable API, but its data ends July 2023, so it will say so).
   - **Not feasible as an unattended job today:** the World Bank series. It is on the Microdata Library, which asks for a login and acceptance of terms; we found no open file URL. That stays a manual import until its terms are read and an automatic route is confirmed.
   - **How it runs:** the server's existing sweep (the scheduler that already runs on the hosted site) calls the fetch at most once a day per source. A failed fetch keeps the last good data and shows its date.
5. **Everything is to be done properly, taking time**, including the other missing items in this order after intelligence: provisional listings and unverified marking in the API; matching that reads the farmer's asking price, with exact/partial labels and missing-information flags; assisted access (a field agent acting for a farmer, recorded); staff verification of farmer groups (the web session builds the screen on the existing `/api/admin/groups`); buyer type and crop variety.
