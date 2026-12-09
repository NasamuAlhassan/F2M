# Honest forecasting for a thin-data marketplace (F2M research notes)

Written 2026-12-09. No repo file edited. Source reads are dated 2026-12-09 unless stated. "Search summary"
means I only saw the search engine's summary of the page, not the page. Thresholds marked JUDGEMENT are my
recommendations, not published rules.

## 0. What the repo already has (read first)

- `packages/core/src/domain/priceIntel.ts`
  - `estimatePrice`: weighted median over `price_observations`, source weights (deal 1, market 0.8, ask 0.5,
    offer/request 0.35, reference 0.15), half-life 21 d, max age 180 d, outlier trim at 3x median, band never
    narrower than +-8%, confidence high/medium/low/reference from effective sample size, freshness, solid count.
  - `priceTrend`: last 30 d median vs previous 30 d median; null if either window has < 2 real observations; +-4% = steady.
  - `seasonalOutlook`: official WFP monthly medians per market, each year needs >= 9 months, each month divided by a
    baseline line between neighbouring years' means, averaged by calendar month; needs >= 4 years and all 12 months;
    returns nextMonth / twoMonths expected move + peakMonth / lowMonth. Cached 10 min. Surfaced by
    `apps/server/src/routes/api/prices.ts:97`. PRICES.md says it shows only if the 2-month move is >= 5%.
  - `marketOverview` / `supply.ts supplyDemandByRegion`: open supply kg vs open request kg, totals only.
- `PILOT.md` backtest (8 Dec 2026, WFP file, 12 months/crop): estimate error 18% vs "same as last month" 17%
  (does not beat naive); seasonal direction right 29 of 57 (coin toss, "do not rely on it").
  `priceBacktest.ts` already does a one-step-ahead rolling-origin test with median |error|/actual against naive.
  So: the existing seasonal outlook has FAILED its own test. Extending it means gating and re-framing it, not adding more arrows.
- Schema facts that matter for forecasting:
  - `lots.readyDate` (ms) is a future date for storables only. `lots.ts` line 71: perishables may only be listed for today or
    tomorrow; storables up to 180 days ahead. So forward supply is observable for grains and tubers (yam is storable; cassava is
    set to perishable at seed.ts:514), NOT for tomato, pepper, plantain etc.
  - `demands` has `windowStart/windowEnd`, `quantityKg`, `remainingKg`, `origin` request|deal, `combinedMinKg`.
  - `contracts` give completed-order history per buyer (settled orders).
  - No crop calendar table, no planting/harvest intention table, no standing order table, no forecast log table.
- VISION 10.5/10.6 already say: begin with simple explainable baselines; no sophisticated models without data; distinguish
  reported supply from estimated future supply; never guarantee a price. gap-analysis section 10: 10.5 and 10.6 "missing".
- data-sources.md: WFP series ends Jul 2023; World Bank RTFP is modelled not observed; FAO GIEWS brief gives crop-calendar prose; no authoritative
  yam/tomato/onion calendar found.

## 1. Methods for thin series: what each needs, when to refuse

Primary reading: Hyndman and Athanasopoulos, Forecasting: Principles and Practice 3rd ed.
- Benchmarks (mean, naive, seasonal naive, drift): https://otexts.com/fpp3/simple-methods.html (read 2026-12-09). Seasonal naive = same
  season last year; "useful for highly seasonal data". Naive "works remarkably well for many economic and financial series".
- Very short series: https://f0nzie.github.io/hyndman-bookdown-rsuite/short-ts.html (read). No magic minimum (rejects "30 for ARIMA");
  the only hard floor is more observations than parameters; with short series AIC favours very simple models because "anything with more
  than one or two parameters will produce poor forecasts". Hyndman & Kostenko, Foresight 2007, studied bare minimums for seasonal models
  (https://ideas.repec.org/a/for/ijafaa/y2007i6p12-15.html, search summary): meeting the minimum does not mean good seasonal estimates; depends on noise.
- Prediction intervals: https://otexts.com/fpp3/prediction-intervals.html (read). Closed-form benchmark intervals assume uncorrelated
  residuals; bootstrap/empirical residual percentiles assume only "future errors will be similar to past errors"; intervals widen with horizon.
  Related general knowledge (UNVERIFIED here): in-sample residual intervals are usually too narrow; check coverage out of sample.

| Method | Fits when | Minimum data (JUDGEMENT unless cited) | Refuse when |
|---|---|---|---|
| Naive / current level (weighted median now) | Always the baseline; price level over days to weeks | the existing estimatePrice gate (>= 2 real obs, <= 180 d) | nothing fresh |
| Seasonal naive (same month last year) | Strong, stable annual cycle; official monthly series | >= 13 months for 1 step, >= 2 full cycles to judge it | gaps in the target month; structural break |
| Seasonal index ratio x current level (what priceIntel does) | Several years of monthly history | >= 4-5 years (repo: 4); judge each crop by backtest | backtest does not beat naive |
| Holt / damped Holt (ETS A,Ad,N) | A drifting level with no season, e.g. a trend; damping stops runaway extrapolation | >= ~12-20 points (JUDGEMENT; Hyndman gives no number); the 2 smoothing params are fixed by hand, not fitted, on thin data | < 12 points; irregular spacing |
| Holt-Winters / ETS with season | Needs >= 2 cycles, fits 3+ params | >= 24-36 monthly points per series; F2M's own series is not near this for 1-2 years | any marketplace-only series for now |
| Hierarchical shrinkage | A region-crop has few points but crop-national / all-Ghana has many | pool must have much more data than the cell | pool differs from cell (north single season vs south bimodal) |
| Bayesian prior from a crop calendar | Season timing known from outside, volumes unknown | one sourced calendar row per crop-zone | calendar is guessed |
| Empirical interval (residual quantiles) | Any point forecast with >= ~20 backtest errors | >= 20 errors for an 80% band (JUDGEMENT); fewer -> widen or refuse | < 10 errors |
| Croston / SBA | Intermittent demand: many zero periods | see section 3 | demand is not intermittent (use a plain mean) or < 8 non-zero events |

Shrinkage evidence: Bunn and Vassilopoulos (1999) shrank individual seasonal indices toward a group index with a James-Stein estimator
and report the biggest forecast gain when history is short and noisy; heavy pooling across dissimilar series can hurt
(search summary of https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6776316 and https://pdf.arxiv.org/pdf/1908.05339; the exact
citation was not read, mark UNVERIFIED in detail, direction of result is well attested). Practical form that a person can explain:
`index_cell = w * index_cell_raw + (1 - w) * index_pool`, `w = n_cell / (n_cell + k)`, with k = 3 or 4 years (JUDGEMENT). With zero
cell years w = 0 and the cell simply uses the pool; the pool for a southern region should be the southern pool, not all Ghana.

Croston/SBA: Syntetos-Boylan-Croston classification cut-offs ADI 1.32, CV^2 0.49 (smooth, erratic, intermittent, lumpy); Croston is
biased and SBA corrects it; gains over simple methods are "modest"
(search summary of https://orca.cardiff.ac.uk/id/eprint/45026/ and https://arxiv.org/html/2504.05894v1; the 2004/2005 year of the
paper differs between sources; cite as Syntetos, Boylan and Croston 2005 JORS only after checking).
SBA: forecast per period = (1 - alpha/2) * z / p, where z = smoothed demand size when demand occurs, p = smoothed interval between
demands, alpha ~ 0.1-0.2. For F2M, weekly demand per crop-region is intermittent at first, but with < 8 non-zero weeks z and p are both
guesses, so a trailing rate with counts is as good and easier to explain.

When to refuse (my rules, JUDGEMENT): no data inside the freshness window; fewer than the minimum counts below; the cell's backtest
loses to naive; a structural break is flagged (see Amewu et al. below: prices after the 2017 programme left the 2012-2016 trend);
horizon longer than the evidence supports (price direction beyond 1-2 months, or any quantity forecast beyond the farmers' own stated ready dates).

## 2. Supply forecasting from marketplace signals

1. Forward supply that is already observable. `lots.readyDate` + `remainingKg` for storables = "kg listed to be ready in week w", by
   region and crop. Totals only (as `supplyDemandByRegion` does), because names must not leak. This is reported supply, not a forecast.
   Cover: grains, yam, soya, groundnut etc. Not tomato/pepper/plantain/cassava (clock type perishable, one-day horizon).
   Caveat: listings lapse (`expiresAt`), farmers may over- or under-state; the realisation rate (share of listed kg that ends in
   an order or in a farmer-confirmed sale) is measurable from F2M's own data after a few months and should discount the figure
   (JUDGEMENT: show raw until >= 30 listings have resolved, then show `listed` and `usually sold` side by side).
2. Intention asks over USSD. New cheap table: farmer, crop, expected harvest month, rough quantity band (bags), asked_at.
   Calibrate by comparing to the farmer's later listing. Planting intentions are used by the US government (Prospective Plantings; corn
   error averaging about 1.3-1.5% nationally, 95% within +-3%; durum wheat 90% interval 37% — farmdoc daily, search summary of
   https://farmdocdaily.illinois.edu/2016/03/what-do-perspective-plantings-tell-us-about.html and CME), but that is a probability
   sample of professional farmers with decades of calibration. It says nothing about smallholder intention reliability in Ghana, and
   I found no Ghanaian smallholder study (UNVERIFIED). Treat farmers' statements as "farmers say", never as a count of the market.
   Representativeness is the real problem: F2M farmers are a self-selected few, and the denominator (all farmers) is unknown, so do not scale up.
3. Crop calendars as a prior and plausibility check, not a forecast of volume.
   - FAO GIEWS Ghana country brief, reference date 19 Aug 2025 (https://www.fao.org/giews/countrybrief/country.jsp?code=GHA, read):
     south has bimodal rainfall, first rains normally March to July, main-season maize harvest ending in September, rice harvest
     expected September to October; north has unimodal rainfall, cereal sowing May to July. No second-season calendar in this brief.
   - Earlier GIEWS briefs (search summary of https://cb.apps.fao.org/country/GHA/pdf_archive/GHA_Archive.pdf): second-season maize in the
     south planted around September for harvest from December onwards. UNVERIFIED in detail.
   - EC hotspots report April 2026 (search summary): rains began in March in the south, millet and sorghum planting in the north expected May to June.
   - Northern maize handbook (IPA, in data-sources.md): planting late May to July, harvest late October to November. Undated.
   - Not found: any authoritative Ghana yam, tomato or onion calendar (consistent with data-sources.md). Tomato and onion seasonality
     below is inferred from price data and academic papers, not from MoFA calendars.
   Use: a curated `crop_calendar` table (crop, zone north/south, season, plant months, harvest months, source, date read, confidence)
   marked "to confirm with extension officer". Use it to (a) flag implausible listings or intentions, (b) set which calendar months a
   cell's seasonal prior comes from, (c) choose single-peak vs two-peak shape by zone.
4. Rainfall caveats. Season onset and dry spells move harvest and yield. GIEWS 2025: July dry spells in Brong Ahafo/Ashanti and
   in the north caused localized shortfalls although cumulative rainfall was average. So rainfall changes timing and yield in ways a month-of-year
   calendar cannot see; do not add rainfall to an F2M model at this scale. If used at all: a note "season started late this year" from GMet
   or CHIRPS (data-sources.md; use v3). Evidence that probability information changes decisions is weak: a Northern Ghana study of 36
   rice farmers (Nyamekye et al. 2021, Climate Risk Management, search summary) found a higher stated probability did not automatically
   lead to action and one-month lead forecasts informed decisions more than 2-3 months.
5. Official production numbers (FAOSTAT, SRID annual) are national, annual, lagged: useful only to say a year was big or small
   (GIEWS: 2024 cereal output ~6.2 Mt, ~27% above the five-year average). They do not give regional monthly supply. Do not downscale.

## 3. Demand forecasting from buyer signals

1. Open requests: `demands` with `windowStart/windowEnd` and `remainingKg`, summed by crop-region-week = reported demand (already
   `demandKg` in `marketOverview`). Observable, not forecast. A forward-looking weekly view (kg wanted per delivery window) is new arithmetic only.
2. Repeat buyers' cadence. For a buyer with >= 3 completed (SETTLED) orders of one crop, gap_i = days between consecutive orders;
   expected next order = last order + median(gap), window = +- MAD(gap) (or +- 25% of the median, JUDGEMENT); typical quantity = median quantity.
   Show to the farmer-side team only as "this buyer usually orders every ~N days" after >= 3 gaps (>= 4 orders). With fewer, say nothing.
   Buyer-level privacy: aggregate to totals before showing any farmer (consistent with `supply.ts`).
3. Standing orders. None in the schema. A commitment ("I want 500 kg of maize every 2 weeks from Jan to Mar") is the strongest demand
   signal a young marketplace can get, far stronger than any model. Recommend a `standing_request` concept later; until then ask repeat buyers.
4. Institutional seasonal demand (school feeding, schools terms, festivals, Ramadan, breweries, processors): I did not find a verified
   dataset on Ghana institutional procurement calendars (UNVERIFIED). Use buyer-stated calendars, entered as flags, not as a fitted model.
5. Croston/SBA (see section 1): use only if >= 26 weeks of history and >= 8 non-zero weeks (JUDGEMENT), and only if it beats the trailing 8-week
   mean in a rolling-origin test. Below that: "N requests from M buyers in the last 8 weeks" with the count, no forecast.
6. Do not confuse fulfilment with demand: a request that was unmet because nobody listed is censored demand; a request cancelled
   for price is a signal about price, not quantity. Count requests, not matches.

## 4. Evaluation

- Rolling origin (time-series cross-validation): https://otexts.com/fpp3/tscv.html (read). Each test point has its own training set made
  only of earlier data; early points are not used as test points; accuracy by horizon h = 1,2,...; residual (in-sample) accuracy is
  optimistic (their example: 11.27 CV RMSE vs 11.15 training).
- Baselines it must beat, in order: (1) naive "last value" (priceBacktest already uses last month); (2) seasonal naive where >= 13 months exist;
  (3) trailing mean of the last 4-8 periods for quantities. If a method is not better than the baseline for that crop, do not ship it for that crop.
- Metrics (people-sayable): median absolute % error; for scale-free comparison MASE (error / in-sample naive error). Direction hit rate
  only for moves > 4%, with the count (existing: right/moves). Report counts, not just %: "29 of 57" shows a coin toss better than any ratio.
- Calibration of intervals: coverage of the nominal 80% band over backtest points; target 70-90%. With < 20 backtest points coverage cannot be
  verified (state "unchecked"). Pinball loss for quantiles (general knowledge). Empirical coverage should be reported next to every
  interval the product shows.
- Pre-register a ship rule (JUDGEMENT): per crop, beats naive in median absolute error by >= 10% relative AND in >= 60% of origins AND
  at least 24 origins pooled across markets (WFP has ~16 markets x many months, so this is reachable on official data), AND interval coverage in 70-90%.
- Live scoring: write every forecast shown (made_at, target date, point, low, high, method, inputs hash) to a log table. This is cheap, makes later
  skill measurable on F2M's own data, and is the only way to know whether it works on a series that did not exist when the method was chosen.
- When it does not beat the baseline: show the current price and range only (existing behaviour), a descriptive "usual season" line from the
  calendar, and an explicit line such as "We checked: guessing the usual season was no better than saying prices stay the same, so we do not predict." Never
  show a weaker forecast in the same visual style as one that passed.
- Beware structural breaks: Amewu, Arhin and Pauw (IFPRI SSP Working Paper 60, Dec 2021; https://cgspace.cgiar.org/server/api/core/bitstreams/a2c80dbd-c26d-4cb7-b09a-62f46d00b8ad/content,
  read) fitted trend x seasonal index on 2012-2016 MoFA wholesale prices and projected 2017-2020: maize and tomato prices fell below
  projection after the 2017 programme (cause not conclusively attributed). A seasonal pattern learned from one regime misleads.
  Also the existing source has a structural gap: WFP data end July 2023; "months ahead" from 2023 data are not "now".

## 5. Presentation, low-literacy users, liability

Evidence:
- Hansen et al. 2022, Frontiers in Climate (https://www.frontiersin.org/articles/10.3389/fclim.2022.908661/full; read first 100k chars): farmers misread
  tercile categories ("normal" confusion; Zimbabwe, Namibia, Australia studies cited); recommends full distributions shown against local history, natural frequencies
  (Gigerenzer and Hoffrage 1995) rather than percentages, "years out of ten" where percentages are unfamiliar, pictures where literacy is low; transparency about
  accuracy "shifts the object of trust from the forecast provider to the data and the process".
- Price information alone (not forecasts): Courtois and Subervie 2015 (AJAE 97(3); Ghana, Esoko market information) report maize prices ~12.7% and groundnut ~9.7%
  higher for MIS users (from working-paper versions, search summary; check published numbers). Fafchamps and Minten 2012 (World Bank Economic Review 26(3); India SMS
  RCT, 933 farmers) found no effect on prices received (search summary). So current price information has some evidence; I found NO evidence that forecasts improve farmer outcomes in Africa (UNVERIFIED gap).
- Storage is not free: Amewu et al. cite IFPRI 2020 for storage plus interest of about 28% of maize value over nine months, against a maize
  seasonal premium Oct to Jun of about 23% (index 123 at June vs 100 at October; 95% band 115-131). So a "prices usually rise" message
  can push farmers into a losing hold. A good reason NOT to give holding advice from a seasonal index.
- Post-harvest loss ~15% (MoFA-IFPRI brief, search summary, UNVERIFIED), another cost of holding.

Wording rules (JUDGEMENT, built on the above):
1. Say what happened, not what will: "In 7 of the last 9 years maize was dearer in June than in October" (natural frequencies, count and years visible), not "maize will rise 12%".
2. Always a range, never a point, for the future; use one amount-pair that matches how the farmer speaks (per bag, not per kg). Show "usual range", not "95% interval".
3. Three explicit states: "We have enough to say" / "Not enough records yet: N prices in M weeks; we need about X" / "We tested this and it was no better than guessing, so we do not say". The second is the default for most crop-regions for months.
4. Reported vs estimated, never mixed: "Farmers have listed 4 tonnes ready by March" (reported) vs "Usually about X is sold" (estimated, once measured).
5. A standing line at the end: "This is a guide from past prices. It is not a promise. Prices can differ. Ask traders before you decide." Spoken on voice/USSD, and one line on web. Do not give "sell now / hold" instructions; do not give a forecast to a farmer about to commit seed or land.
6. Never present modelled numbers (e.g., World Bank RTFP, an imputed series) as observed prices.
7. USSD/IVR length: one sentence, one range, the count, one line of caveat; offer the longer text by SMS.
Liability (UNVERIFIED, needs a Ghanaian lawyer): I did not research Ghanaian law on advice liability. General risk: a precise, confident forecast followed by a loss invites a
misrepresentation claim and reputational damage. Mitigations: terms that state the guide is informational, a logged copy of what was shown (the forecast log), wording that avoids
guarantees (VISION 10.4 already says never guarantee a price), human review before any outbound alerts based on forecasts, and a kill switch to hide forecasts per crop.

## 6. African and Ghanaian examples and facts

Methods and practice:
- FEWS NET: monitors prices and builds "market and price projections" that feed scenario development; Price Watch gives monthly price outlooks and seasonal
  expectations; Supply and Market Outlook gives price and supply projections for reference markets (search summary of https://fews.net/topics/markets-and-trade and
  https://fews.net/global/price-watch/october-2025). The detailed price-forecast method was not found in my reading. Ghana coverage unconfirmed (data-sources.md).
  Model: analyst judgement + seasonal calendars + scenarios, not fitted ML on thin data. Analogous to what F2M can do: documented calendar + stated assumptions.
- FAO GIEWS FPMA: price warnings use an Indicator of Price Anomalies; a warning needs latest data < 2 months old (search summary of https://www.fao.org/giews/food-prices/price-warnings/de/).
  Formula not read. Lesson: they flag anomalies in the present; they do not forecast. Staleness rule is a good one to copy.
- Esoko: enumerators in market centres send prices 2-3 times a week; prices in standard measures (kg/litre); a commodity index; no forecasting method found (search summary of
  https://www.ifc.org/en/stories/2010/esoko-empowers-farmers-one-text-at-a-time and modernghana pages; 2010-2013 era, number of markets disagrees: 31 vs 43).
- AMIS: global Market Monitor (wheat, maize, rice, soy); no Ghana-level forecasting; not read in depth, UNVERIFIED relevance.
- RATIN (East Africa): I found no method documents; cannot report. (Not verified.)
- Courtois and Subervie: see section 5.

Ghana seasonal facts (with source and strength):
- Maize (national wholesale, MoFA SRID data, 164 markets, 2012-2020; Amewu, Arhin and Pauw 2021, IFPRI SSP WP 60, read): price index lowest in October, rises gradually through March, accelerates from April,
  peaks June at index 123 (Oct = 100); 95% band 115-131 around the June value. Storage and interest ~28% over nine months, so storage arbitrage "may not be profitable".
  Seasonal spread is larger with single cycles or weak roads/storage. A model fitted on 2012-2016 and projected to 2017-2020 over-predicted maize and tomato prices.
- Tomato (same paper): produced year-round; bimodal-looking seasonal index (Sep = 100); rainfed production peaks around August in Accra and Brong Ahafo areas, low prices in September; Jan-Mar supply from Upper East plus imports from Burkina Faso keeps prices lowish; April onward supply dwindles, price peak ~69% above September in May each year;
  seasonal spread shrank after 2017. Perishability means little storage arbitrage.
- Onion (same paper): very strong seasonality; local rainfed production Jan-Apr, prices lowest April, peak November at +94% above harvest-season price; over four-fifths of supply imported, so import timing matters.
- Techiman vs Navrongo tomato (search summary of https://ageconsearch.umn.edu/record/96814, Amikuzuno and von Cramon-Taubadel 2012, J. African Economies 21(4)): Techiman net-producer roughly June to December, Navrongo January to May; ignoring seasonality biases price transmission estimates. UNVERIFIED in detail.
- June tomato spikes: Dubawa, 9 July 2024 (read): a box of tomatoes rose from GHS 1,500 (Jan 2024) to GHS 6,000-7,000 (June 2024); April 2024 tomato CPI inflation 46%; a journalist article citing GSS and others; treat as anecdotal.
- Yam: no published Techiman seasonal index found. A 2024 Scientific African paper (search summary, https://doaj.org/article/2ab325594cc14c8287c2f89cb94d8216) found monthly yam price series first-difference stationary rather than seasonally integrated, i.e. weaker evidence for a stable seasonal pattern. Do not claim a yam season.
- Rice, millet, sorghum, cassava, plantain, pepper, groundnut: no source read here with seasonal indices. UNVERIFIED. The WFP file can be mined for monthly profiles per crop, which is what priceIntel does.
- Maize harvest months disagree between sources: IFPRI/Amewu price low in October; GIEWS main-season southern harvest ends September; northern harvest late October-November. Both consistent with a south-before-north supply wave; do not collapse into one month.
- AGRA Food Security Monitor June 2026 (search summary): Ghana national average maize fell 7.8% month on month, 11.3% in three months and 27.7% in six; February 2026: -2.82% m/m, -18.43% over 3 months. A level shock like this (inflation falls, cedi moves) swamps a seasonal pattern; another reason the seasonal ratio is applied to the current level, and why 2026 prices cannot be forecast from 2012-2020 seasonality alone.

## 7. Recommendation: what F2M should build first (TypeScript, no ML library)

Principle: reported before estimated; arithmetic that fits in one sentence; refuse by default; log everything; extend priceIntel, do not fork it.

### 7.1 Order of work
1. Forecast log table + evaluation harness (extend `priceBacktest.ts`): every shown forecast stored; add rolling-origin loops (h = 1, 2 months),
   baselines naive / seasonal naive / trailing mean, MASE, direction counts, interval coverage. No product feature before this.
2. "Reported forward supply" for storables (no model): kg per crop-region by ready-date week, plus count of lots and sellers; hidden below thresholds. New function beside `supplyDemandByRegion`.
3. "Reported open demand by window" (no model): kg per crop-region-week from `demands.windowStart/End`; plus count of requests and distinct buyers.
4. Curated `crop_calendar` table (crop, zone, season, plant months, harvest months, source URL, date read, confidence); seed with the GIEWS and handbook facts above only, rest "unknown".
5. Re-frame the seasonal outlook (extend `computeSeasonality`):
   - Keep the index but add per-month spread (SD or 10th-90th percentile of yearly ratios) and the count of years above 1 (natural frequency), and shrink the cell index toward its pool: `idx = w*raw + (1-w)*pool`, `w = years/(years+3)`.
   - Replace the "+x% next month" arrow with a calendar descriptor ("usually lowest in October, highest in June; in 8 of 9 years June was dearer than October") and only show a forward move if `skill.beatsBaseline` for that crop in the latest backtest. Today it fails (29/57, 17% vs 18%).
   - Compare to the baseline already in `priceBacktest.ts` (last month) and add seasonal naive.
   - Interval: forward price band = `current * (1 + move)` times the empirical 10th-90th percentile of backtest ratio errors for that crop, floored at the existing +-8%.
6. Price level near term (days to 4 weeks): keep `estimatePrice` as is plus `priceTrend`; raise trend minimum to >= 5 observations in each 30-day window from >= 3 distinct days/sellers (JUDGEMENT, today it is 2). Do not extrapolate a trend; say "last 30 days vs the 30 before".
7. Repeat-buyer cadence (section 3.2) for internal use (reviewers, farmer-group planning), displayed to farmers only as an aggregate.
8. Intention asks by USSD ("When will your maize be ready? About how many bags?") into an intentions table; compute realisation ratio later. Show as "farmers say".
9. Later (needs >= 12 months of data and a passing backtest): damped Holt with hand-set parameters on region-crop weekly median price (alpha 0.3, beta 0.1, phi 0.9; JUDGEMENT; tested not fitted); SBA for intermittent weekly requests.

### 7.2 Data thresholds below which it says "not enough data" (all JUDGEMENT; revise after step 1)
| Output | Refuse unless |
|---|---|
| Current price range | existing gate (>= 1 non-reference observation in 180 d); "high" confidence needs the existing ess >= 5, fresh <= 14 d, >= 2 solid |
| Trend (30 d vs 30 d) | >= 5 non-reference observations in each window from >= 3 distinct days; else null |
| Seasonal descriptor from official data | >= 5 years with >= 9 months, all 12 calendar months covered (existing: 4 years) |
| Seasonal forward move (next 1-2 months) | descriptor ok AND crop's rolling-origin backtest: >= 24 origins, beats naive by >= 10% relative on median error AND >= 60% of origins AND 80% interval coverage in 70-90% AND newest official data < 3 months old |
| Seasonal prior from F2M's own data | not before 24 months of own history; until then official data or calendar only |
| Forward supply (reported) | >= 5 lots from >= 3 farmers in the crop-region-week-range, storable crops only |
| Estimated forward supply (adjusted by realisation) | >= 30 resolved listings for that crop, >= 3 months |
| Intention summary | >= 10 farmers answering for the crop-region-month |
| Open demand by window | >= 4 requests from >= 3 buyers in the last 8 weeks |
| Demand rate forecast | >= 8 weeks of history and >= 4 non-zero weeks; band from trailing weeks' empirical 10-90th |
| Croston/SBA | >= 26 weeks, >= 8 non-zero weeks, beats trailing 8-week mean in backtest |
| Buyer cadence | >= 3 inter-order gaps (>= 4 settled orders of that crop) |
| Anything | refuse if a structural-break flag is set, if the newest datum is stale beyond the output's window, or if the crop is perishable and the output is about supply further than 2 days ahead |

### 7.3 API shape ideas
```ts
type OutlookKind = 'price' | 'supply' | 'demand';
type OutlookStatus = 'ok' | 'not_enough_data' | 'no_better_than_baseline' | 'stale' | 'not_applicable';

interface Outlook {
  kind: OutlookKind;
  commodityCode: string;
  regionCode: string | null;               // null = national
  horizon: { unit: 'week' | 'month'; from: number; to: number }; // ms epochs for the target period
  asOf: number;
  status: OutlookStatus;
  /** i18n keys for why a refusal, e.g. outlook.refuse.too_few_prices; same text on web, USSD, IVR. */
  reasonKeys: string[];
  method: 'current_level' | 'seasonal_descriptor' | 'seasonal_ratio_shrunk' | 'reported_ready_dates'
        | 'farmer_intentions' | 'trailing_rate' | 'buyer_cadence' | 'croston_sba' | 'damped_holt';
  /** Reported vs estimated: never mixed in one number. */
  nature: 'reported' | 'estimated';
  /** Only when status === 'ok'. Pesewas per kg for price; kg for supply and demand. */
  point?: number;
  low?: number;
  high?: number;
  /** Nominal coverage of low..high, and what the backtest measured (null = unchecked). */
  interval?: { level: number; empiricalCoverage: number | null; nErrors: number };
  /** Natural-frequency summary, e.g. "higher in 7 of 9 years". */
  frequency?: { hits: number; years: number; text: string };
  basis: {
    n: number;                                   // observations / lots / requests used
    distinctPeople: number;                      // sellers or buyers, for privacy and thresholds
    years?: number;
    bySource?: Partial<Record<PriceSource, number>>;
    newestAt: number | null;
    calendarSource?: string;                     // url of the crop_calendar row used
    pooledFrom?: 'cell' | 'zone' | 'national';   // shrinkage level
  };
  skill: {
    baseline: 'naive' | 'seasonal_naive' | 'trailing_mean';
    nOrigins: number;
    errMethod: number | null;                    // median |err|/actual
    errBaseline: number | null;
    hitRate: { right: number; moves: number } | null;
    beatsBaseline: boolean | null;               // null = never tested
    testedAt: number | null;
  };
  /** low | medium. 'high' is not offered for any forward-looking output in the first year. */
  confidence: 'low' | 'medium';
  messageKey: string;                            // outlook.<kind>.<status>
  params: Record<string, string | number>;
  disclaimerKey: 'outlook.not_a_promise';
  forecastLogId?: string;                        // row written when status === 'ok'
}
```
Endpoints (public reads, like `/api/prices/*`): `GET /api/outlook/price?commodity=&regionCode=&months=1|2`,
`GET /api/outlook/supply?commodity=&regionCode=` (reported ready dates by week; estimated only after thresholds),
`GET /api/outlook/demand?commodity=&regionCode=`, `GET /api/outlook/skill?commodity=` (the backtest, for transparency; admin first).
Admin: `POST /api/admin/outlook/:commodity/suppress` (kill switch). Keep `seasonalOutlook` export for now; mark its `nextMonth`/`twoMonths` deprecated and
have the route stop surfacing them unless `skill.beatsBaseline === true`.

### 7.4 Open questions / not verified
- Whether any Ghana smallholder planting-intention study exists; realisation ratios for F2M farmers (measure).
- Price-forecast methods inside FEWS NET (not read), the FPMA Indicator of Price Anomalies formula, RATIN, AMIS Ghana relevance.
- Authoritative MoFA seasonal calendars for yam, tomato, onion, pepper, plantain, cassava; second-season dates per region.
- Ghanaian law on liability for market information (needs a lawyer).
- Exact min-data results in Hyndman and Kostenko (2007); the Bunn and Vassilopoulos citation (read only through summaries).
- All JUDGEMENT thresholds above; they are starting values to be tuned by the backtest harness, not published rules.

## Source list (date read 2026-12-09 unless noted)
- https://otexts.com/fpp3/simple-methods.html (read)
- https://otexts.com/fpp3/tscv.html (read)
- https://otexts.com/fpp3/prediction-intervals.html (read)
- https://f0nzie.github.io/hyndman-bookdown-rsuite/short-ts.html (read; mirror of Hyndman FPP2 section 12.7)
- https://ideas.repec.org/a/for/ijafaa/y2007i6p12-15.html (search summary)
- https://www.fao.org/giews/countrybrief/country.jsp?code=GHA (read; brief dated 19 Aug 2025)
- https://cb.apps.fao.org/country/GHA/pdf_archive/GHA_Archive.pdf (search summary)
- https://cgspace.cgiar.org/server/api/core/bitstreams/a2c80dbd-c26d-4cb7-b09a-62f46d00b8ad/content (read via PDF text; Amewu, Arhin, Pauw, IFPRI SSP WP 60, Dec 2021)
- https://ageconsearch.umn.edu/record/96814 (search summary; Amikuzuno and von Cramon-Taubadel 2012)
- https://ghana.dubawa.org/why-tomato-prices-skyrocket-every-june-a-seasonal-phenomenon-explained/ (read; 9 Jul 2024)
- https://doaj.org/article/2ab325594cc14c8287c2f89cb94d8216 (search summary; Scientific African Dec 2024)
- https://www.frontiersin.org/articles/10.3389/fclim.2022.908661/full (read first 100k chars; Hansen et al. 2022)
- https://doaj.org/article/637e4eb8f006485fb4958f77667624b2 (search summary; Nyamekye et al. 2021)
- https://hal.inrae.fr/hal-02805266v1/document and https://ideas.repec.org/p/hal/journl/hal-02794142.html (search summary; Courtois and Subervie)
- https://www.povertyactionlab.org/evaluation/improving-price-negotiations-and-profits-through-sms-based-agricultural-information (search summary; Fafchamps and Minten 2012)
- https://fews.net/topics/markets-and-trade ; https://fews.net/global/price-watch/october-2025 (search summary)
- https://www.fao.org/giews/food-prices/price-warnings/de/ (search summary)
- https://orca.cardiff.ac.uk/id/eprint/45026/ ; https://arxiv.org/html/2504.05894v1 (search summary; Croston/SBA)
- https://pdf.arxiv.org/pdf/1908.05339 ; https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6776316 (search summary; shrinkage)
- https://farmdocdaily.illinois.edu/2016/03/what-do-perspective-plantings-tell-us-about.html (search summary)
- https://www.ifc.org/en/stories/2010/esoko-empowers-farmers-one-text-at-a-time (search summary)
- Repo: docs/VISION.md section 10; docs/research/gap-analysis.md section 10; docs/research/data-sources.md; docs/PRICES.md; docs/PILOT.md; packages/core/src/domain/priceIntel.ts, priceBacktest.ts, supply.ts, lots.ts; packages/core/src/db/schema.ts
