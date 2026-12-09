# Research: a real, daily, ticker-style price board for F2M

Read on 2026-12-09 (all "read" dates below are this day unless stated). Fact and recommendation are kept apart:
sections 1-3 are facts with URLs; section 4 onward is my recommendation. "UNVERIFIED" means a search summary or
a page I could not open. Pages that refused automated access are listed and were not worked around.

Repo context read first (not repeated): docs/research/data-sources.md, docs/PRICES.md, docs/INTELLIGENCE.md,
VISION.md 10.4, priceIntel.ts, marketPrices.ts, priceFeeds.ts, the price_observations table.
What exists: one table, six sources with fixed weights (deal 1, market .8, ask .5, offer/request .35, reference .15),
21-day half-life, 180-day cutoff, 3x outlier trim, weighted median, band never narrower than +-8%, confidence tiers,
a bearer-token feed (POST /api/feeds/prices, dataset-keyed, one row per dataset/crop/market/day).
Gaps for a daily ticker: no independent-reporter count (one farmer relisting 20 times is 20 rows), no per-reporter cap,
half-life too slow for tomato/pepper, no "not enough reports" state (it returns a number at ESS >= 2.5), asks and
offers can fill a pool with no firm price in it, no market-day/unit field on the row.

---------------------------------------------------------------------------------------------------

## 1. Where real Ghana price data is (facts)

### 1a. NEW: MoFA SRID publishes a CSV, newer than anything the repo notes mention
- Page: https://srid.mofa.gov.gh/datasets lists "Agricultural Commodity Prices" -> https://srid.mofa.gov.gh/node/18
  (read 2026-12-09). Owner: SRID Market Services Unit, contact msu@srid.mofa.gov.gh. Metadata: accessLevel "public",
  periodicity "R/P2W" (every two weeks), issued/modified 2025-11-07. **No licence or terms field.** Collaborators listed:
  GSS, WFP, IFPRI, Bank of Ghana, World Bank, AGRA, FAO, ISSER, GMET and others.
- File (public, plain HTTP 200, no login): https://srid.mofa.gov.gh/sites/default/files/uploaded_resources/Commodity%20prices%20_04.11.25.csv
  (1.2 MB, 10,779 rows). I downloaded it once and analysed it locally (not copied into the repo).
  Columns: region, district, date (dd-mm-yyyy), Market, source, _geolocation (empty in every row), commodity, Price,
  market_day, Year, month, week, Type (retail | wholesale).
- What is in it (my analysis of the file):
  - Dates 2025-04-16 to 2025-10-31; thin before June (about 100 rows Apr-May), dense Jul-Oct (2,100-2,900 rows a month).
    So it is about 13 months old as of today, and the page shows no newer file, although it claims a two-weekly cycle.
  - 14 regions, 76 market strings that collapse to about 43 once case and trailing spaces are normalised; 434 rows have a blank
    market. Reporting is clustered: Tema Community One, Goaso, Nana Bosomah, Bibiani, Mankessim, Wa, Koforidua, Kintampo, Techiman.
  - Retail 6,713 rows, wholesale 4,066.
  - All 13 F2M crops are present (names: white maize, Maize Yellow, Rice Local perfumed/non perfumed, Tomato Local/Navrongo,
    Onion, Fresh Pepper Bonnet/Legon 18, Yam Puna/White, Cassava, Plantain Apem/Apentu, Groundnut Red, Unshelled Groundnut,
    Cowpea White, Soya Bean, Sorghum, Millet).
  - Thinness, last 14 days of the file (17-31 Oct 2025): maize 51 rows from 11 markets over 13 report-days; tomato 41/12;
    rice 39/11; yam 32/12; onion 19/9; cassava 8 rows from 6 markets. About two markets report per day (median), max 8.
  - **Units are not stated anywhere.** Values look like cedis per kg (maize median 6.97, cassava 3.68) but the same week
    shows maize wholesale 4.23 to 10.4 and retail 3.95 to 17.15, so mixed units or errors are likely. Millet has rows of 110
    and 219; onion up to 125; plantain up to 145. 19 duplicate market/crop/date/type rows. Unit = UNVERIFIED.
- Reuse: no licence. The repo rule "a missing licence is not permission" applies. Ask MoFA in writing (msu@srid.mofa.gov.gh).
- Correction to docs/PRICES.md and priceFeeds.ts comments: they say MoFA has no public API we could verify. True of an API;
  but a public CSV exists and runs to Oct 2025. It is not "today", but it is real observed prices, 2.3 years fresher than WFP.

### 1b. Others
| Source | Licence / terms | Access | Freshness | Coverage | Use in a commercial product? |
|---|---|---|---|---|---|
| WFP Ghana on HDX, https://data.humdata.org/dataset/wfp-food-prices-for-ghana (API package_show read 2026-12-09) | CC BY-IGO | CSV, CKAN API | dataset_date 2006-01-15 to **2023-07-15**; HDX metadata touched 2026-12-06, file 2026-10-25, data did not extend | about 16 markets | Yes with credit; history/seasonality only |
| World Bank RTFP, https://microdata.worldbank.org/catalog/8646 | Page says "published as open data", cite Andree 2021 (v2026-11-17, DOI 10.48529/2ZH0-JF55); "as is"; the licence text itself not shown; a search snippet mentioned "Restricted Data" terms (UNVERIFIED) | Microdata download | to 2026-11-01, "updated weekly" | 44 markets, 10 products (no rice/onion/pepper/plantain/soybean) | **Modelled**: ML imputation from other markets/prices/FX, GARCH-modelled ranges, outliers smoothed. Show only as "World Bank estimate" |
| MoFA SRID CSV | none stated | public CSV | to Oct 2025 | see 1a | Ask first |
| FAO FPMA, https://www.fao.org/giews/food-prices/price-tool/ | FAO site terms (CC BY 4.0 per repo notes) | web tool; no API verified | Ghana latest month NOT verified | unknown | Check by hand |
| FEWS NET | data page says early-2025 operations pause left gaps that "will not be backfilled" (search summary); no Ghana price series confirmed | xlsx | gaps | unknown | UNVERIFIED, skip |
| GSS | CPI index only (repo notes); July 2026 INSUS survey of non-standard units: 261 of 1,419 markets, about 2,000 households, nationally representative kg per olonka/bowl/bundle etc.; conversion factors "will be made available on an open web platform", no URL, no licence (https://allafrica.com/stories/202607090719.html) | not yet | 2026 | national | Watch for it; it fixes our unit problem |
| GCX, https://gcx.com.gh | no data terms | closing prices posted on social channels, weekly index; a USSD price service exists (search summary only) | weekly/monthly | graded maize, soybean at delivery centres (e.g. yellow maize 31 Jul 2026 GHS 2,745/t Tamale, 3,175/t Sandema, search summary) | traded graded lots, not farm gate; ask permission |
| AGRA Food Security Monitor | no reuse statement | monthly PDF | Sep 2026 | national maize, rice, sorghum | sanity check only |
| Esoko | commercial; no public data terms found. An unofficial GitHub-pages guide describes a "Market Prices" API with a key (UNVERIFIED) | contract | unknown | older sources: 31-43 Ghana markets | paid; ask info@esoko.com |
| Farmerline/Mergdata | delivers prices by voice/SMS/USSD; where its prices come from is not stated (a 2016 brief mentions paid "market price collectors") | none public | - | - | no public data |
| Radio price programmes, market-queen/trader-association lists | none found | - | - | - | nothing citable; treat as a human source to recruit, not a feed |
| MIIF "Weekly Market Update" PDFs | looked relevant from a search hit; it is a finance bulletin (equities, FX, gold), no crop prices | - | - | - | irrelevant |

Pages that refused automated reads (not worked around): GSMA mFarmer reflections (HTTP 403), core.ac.uk download of the
Esoko/NYU paper (403), CEDA Agmarknet README (404). Esoko's own site returned only a tagline.

Bottom line: there is no free, current (last 7 days), licensed, market-level observed price feed for Ghana. The freshest open
observed series is MoFA's CSV (to Oct 2025, licence unknown). Anything "today" has to come from F2M's own deals and F2M-paid reporters.

---------------------------------------------------------------------------------------------------

## 2. How other platforms do it (documented facts only; gaps marked)

- **Esoko (Ghana).** Own paid enumerators with phones in about 31-43 markets; enumerators have basic salaries plus incentives per
  upload; two managers set targets and monitor; each market has a "Market Agent" contact who is randomly called to check uploaded data;
  commodities are weighed because local measures differ by market (Esoko Ghana manager quoted in a search summary of
  https://esoko.com/?p=320 and https://esoko.com/?p=323, which I could not open directly; whole account is Esoko's own marketing =
  UNVERIFIED as method). Index: Esoko Ghana Commodity Index, retail (EGCI-R) and wholesale (EGCI-W), weighted average over selected
  markets. A 2010 article confirms weekly publication and per-kg units (https://www.myjoyonline.com/market-prices-remain-fairly-stable/).
  Lesson: paid people + random call-back + weighed units. Their cost was a salaried network, which F2M cannot copy yet.
- **FPCA, Nigeria (JRC/IITA, 2020), the best documented crowd method I found.** JRC Technical Report EUR 30027, "A quality approach to
  real-time smartphone and citizen-driven food market price data", CC BY 4.0 notice in the file
  (https://publications.jrc.ec.europa.eu/repository/bitstream/JRC119273/fpca_a_quality_approach_to_real_time_prices_final_online.pdf,
  139 pp, text extracted locally):
  - Volunteers (buyers, sellers, observers) submitted via an ODK smartphone form; each had a profile form and a competency check first;
    duplicate registrations checked by hand.
  - Rewards: a valid submission "stands a chance" of N2,000 (about EUR 4), max N8,000 a month; per-person caps of 1 reward a day,
    2 a week, 4 a month, plus crowd-wide caps; first-submit-first-rewarded; every submission screened before it was marked rewardable;
    warnings about blocking to deter fraud.
  - Outlier method, three steps: (1) DBSCAN to find geographically isolated points; (2) inside a cluster drop prices beyond h x SD
    (h = 2-3) or beyond h x IQR from the quartiles (h = 1.5-2), noting that prices are right-skewed so log-transform; (3) spatial lag test
    against about 5 nearest neighbours.
  - Volume: 1,000 to 8,000 submissions a week during the funded period, about 4,000 steady. **When incentives were removed (week 42),
    submissions fell to close to zero until a new incentive was introduced (week 59).** That is the main lesson: unpaid crowds do not last.
- **Agmarknet (India).** Designated staff at each of about 3,200-3,700 markets record daily minimum, maximum and modal price plus arrivals
  (2024 parliamentary reply and a 2024 study, via search summary). Modal = the most frequent wholesale rate (unofficial gloss, UNVERIFIED).
  Known problems: manual entry errors, part-time reporters unsure of terms, late uploads (MoSPI guidance and CEDA portal notes via search
  summary). The data.gov.in resource says its API "does not yet exist" (https://data.gov.in/resource/current-daily-price-various-commodities-various-markets-mandi);
  one dataset copy cites "Open Government Licence - India" (https://aikosh.indiaai.gov.in/home/datasets/details/variety_wise_daily_market_prices_of_commodity.html);
  I did not confirm the licence on data.gov.in. Lesson: even a state with paid staff in every market gets entry errors; keep min/max/mode,
  mark "no report" not zero.
- **eNAM.** Online auction; daily transaction min/modal/max and quantity; used by researchers as comparison. Licence/API not confirmed.
- **RATIN (East Africa).** Last 7 days free to unregistered users, history to registered users, 2012 archive from EAGC for a fee and permission
  (search summary). Collection method not found (full paper not opened). Lesson: free-fresh/paid-history is an existing commercial model.
- **M-Farm (Kenya).** Wholesale prices for 42 crops in 5 markets by SMS; the collection and validation method is not documented in anything I
  found. GSMA's review (could not open, 403; summarised in search) says many price services depend on government data that is slow, and a Mali
  crowd network used two farmer-organisation correspondents per market collecting 5-10 crops three times a day.
- **Kudu, Twiga, Farmgate / Selina Wamucii.** No documented method for a published daily price found. Twiga's prices come from its own order
  platform (a transaction ledger, like F2M's deals); how it becomes a published price is not stated. Do not cite them as method.

---------------------------------------------------------------------------------------------------

## 3. What F2M's data looks like in practice (fact, from the MoFA file)
- Even the official network gives about 2 markets per report-day nationally. A daily national figure per crop from reporters alone is not
  realistic; a daily figure for one hub market where F2M has volume is.
- Same-week spread for maize is about 2.5x across markets, so one "national price" hides a lot. Show market or region first.

---------------------------------------------------------------------------------------------------

## 4. Recommended method for the daily figure (my design; not sourced as a standard)

Unit of publication: one price per crop per **price area** per day (hub market where it exists, else region, else national),
in pesewas per kg, always with n reports, k reporters, date.

Inputs and weights (extend what priceIntel.ts already has; weights are my judgement, to be backtested):
| Evidence | Weight now | Rule |
|---|---|---|
| deal, paid through the platform | 1.0 | one vote per deal; buyer and farmer must be unrelated accounts; one farmer-buyer pair counts once per week |
| agent/market-reporter quote, weighed kg, verified | 0.8 (existing `market`, dataset `agent`) | one vote per reporter per crop per market per day (take that person's median) |
| deal agreed but not yet paid | 0.5 | |
| ask (listing) | 0.5 | one vote per farmer per crop per day, never more than 40% of total weight |
| offer / request | 0.35 | same cap, joint with asks |
| MoFA CSV (once permitted) | 0.5 and aged by its own date | background only; never alone makes a "today" figure |
| World Bank RTFP | 0 in the figure | shown on its own line, labelled "estimate" |
| simulated users (the project's local simulation) | 0 | tag dataset `sim`, and the board shows a "simulated" badge, never mixed with real |

Steps:
1. Window and decay by crop type: perishables (tomato, pepper, onion, plantain) hard window 4 days, half-life 2 days;
   tubers/grains/legumes (maize, rice, yam, cassava, groundnut, cowpea, soybean, sorghum, millet) 10 days, half-life 5 days.
   (The current 21-day half-life suits a fair-price hint, not a daily board.)
2. Convert to kg with the unit registry (and GSS INSUS factors when published); drop rows with no stated unit.
3. Plausibility screen, per crop and area, on the log scale: reject beyond 3x the 90-day weighted median (existing rule); flag beyond 1.6x
   and ask for confirmation; when 6+ independent reports are in the window also drop |robust z| > 3.5, where
   z = 0.6745 (x - median) / MAD (JRC uses SD/IQR variants; MAD is the same family, my choice).
4. Collapse to one vote per reporter, then **cap any one reporter at 25% of total weight**; reporters sharing a phone number, device or
   organisation count as one. New accounts ramp weight 0.25 -> 1 over their first 2 weeks.
5. Figure = weighted median of the votes; band = weighted 25th-75th percentile, never narrower than +-8% (existing).
6. Publish gate (show the tier on the board):
   - **Confirmed**: at least 3 independent reporters, from at least 2 sources of evidence, at least one firm (deal or verified quote),
     freshest within the window. Show number + band + "n reports, k reporters".
   - **Thin**: 2 reporters. Show a range only, no headline number, no change arrow.
   - **Not enough reports**: 0-1 reporter. Show the text "Not enough reports today", plus "last confirmed <date>: GHS x" greyed, only if
     within 14 days (perishables) or 30 days (others); older shows nothing. A carried-forward number never changes colour or an arrow.
   - **Asks/offers alone never publish a headline** (they say what people hope for, not what is paid).
7. Day-to-day change: compare only two published (Confirmed) days; otherwise show the 7-day change from Confirmed days. A jump above 15% in
   a day with fewer than 5 reporters is labelled "unconfirmed".
8. Reporter reliability: rolling log-distance of each reporter's quotes to the median of others in the same area; persistently off ones lose
   weight and get a call-back. Never reveal the weights.
9. Manipulation checks: caps in step 4; wash-trade rule (related accounts, same device, round-tripped payments) excluded from deals; a
   price-moving report triggers a call-back before it counts; publish an audit log (n, k, tier) so a bad day can be explained; one person
   cannot move a Confirmed figure alone by construction (needs 3 reporters with a 25% cap, so at least 4 weights contribute).
10. Three honest lines on the board, never merged: **F2M observed** (the figure above), **Published official** (MoFA, dated, with its own age),
    **Estimate** (World Bank, labelled). This matches VISION 10.4.

Backtest before launch: use the MoFA file as truth on its own dates, drop random reporters, check how often the gate wrongly publishes and
how large the error is at k = 2, 3, 5.

---------------------------------------------------------------------------------------------------

## 5. Assisted collection design for a small team (my recommendation)

Who reports, and why they would:
- **Field agents** (paid, 1 per hub market to start: Techiman, Tamale, Kumasi (Kejetia), Accra/Tema, Kintampo/Bolgatanga as pilot allows).
  The only group you can ask for weighed kg and a daily schedule. Pay per verified report, plus a small base once funded.
- **Aggregators and traders** who already deal with F2M: non-cash reward (priority matching, free credits). Their quotes are weight 0.8
  only after the agent or a deal confirms the level.
- **Drivers**: they see loading prices at the farm and the destination price on the same trip; the repo has a driver flow. Ask one question at
  delivery: "what did the buyer pay per bag at the gate?" Weight 0.5 until they build a record.
- **Market queens / association leaders**: recruit as the call-back verifier (the Esoko "market agent" role) and for access; I found no
  public source on how they react to published prices, so expect resistance and test it in one market first (UNVERIFIED).
Channels (none needs WhatsApp): a USSD price-report menu on the existing USSD service (crop, unit, price, market; 4 taps), the existing
voice line for reporters who do not read (the repo already built practice-phone voice), and a plain web form / PWA for agents with
photo of the scale. Reuse POST /api/feeds/prices with one `dataset` per agent id.
Frequency: perishables twice a week per hub market; grains/tubers weekly; deals fill the rest. Daily only where deals are daily.
Rewards: airtime or mobile-money micro-payment after validation, never before. Copy the FPCA safeguards: 1 paid report per person per crop per day,
caps per week/month, first-valid-first-paid, warnings before a block. The documented risk is that the data stops when payments stop (FPCA
weeks 42-59), so budget it as running cost, not a launch promotion. A per-report amount of about GHS 2-5 is my assumption, not sourced.
Verification: random call-back to 10% of reports (Esoko practice), peer comparison to the day's other reports, comparison to our own deals,
a weekly agent score, and a photo-of-scale field on a sample.

---------------------------------------------------------------------------------------------------

## 6. Build now with no outside funding vs. needs a partner or money

Build now:
1. Reporter-aware price engine: new `reporterId` on observations (or derived from refId), one-vote-per-reporter collapse, 25% cap, crop-type
   windows, the three-tier gate with a "Not enough reports" state, 'last confirmed' carry-forward with date. Mostly priceIntel.ts + schema.
2. Board UI with three separate lines (F2M observed / published official / estimate), n and k shown, simulated badge for local simulation data.
3. Agent report channels on the existing USSD, voice and web, writing `market` observations with `dataset='agent:<id>'`.
4. A MoFA CSV importer with name normalisation (76 -> about 43 markets), blank-market drop, unit/outlier screen; use it **privately** for
   backtesting and sanity bands until permission arrives.
5. Backtest harness on the MoFA file and on the existing WFP history; reporter reliability scoring; audit log.
6. Send the MoFA request (msu@srid.mofa.gov.gh): reuse terms, unit definitions, why the file stopped at Oct 2025, a current feed.

Needs a partner or money:
- MoFA written permission and a current feed (cost: relationship; maybe a data-sharing MoU).
- Paid field agents and reporter rewards (running cost); airtime/mobile-money payout rails; a dedicated USSD short code and telco fees (amount not checked).
- GSS INSUS conversion factors (not yet at a URL) for unit accuracy; GSS permission.
- Esoko price data (commercial; terms and price unknown), GCX permission for graded prices, WB RTFP terms (read the licence text before showing).
- Independent audit of the method; legal review of publishing prices naming markets.

## 7. Open questions
- Is the MoFA CSV unit cedis per kg? Is there a newer file than 04.11.25?
- Which WB RTFP months are observed vs imputed (page's "data coverage" is undefined).
- How do traders react to published market prices? How many reports a day will F2M's own traffic give per hub?
