# Intelligence features: research for the web screens

Status: research notes, not a decision. Written by the web session. Part A (advice, risk flags, forecasting guardrails) is in. Part B (price board and advice screens) follows when that research is back. The data and engine plan is the backend session's `docs/plans/intelligence.md`; where the two differ, that plan wins on data shapes.

A note on method: the figures in Part A that come from papers were read from search summaries, not the full papers. Thresholds marked "proposal" are judgment, not evidence.

## Part A. Advice, risk flags and forecasting guardrails

### What data exists today (read from the repo)

- `price_observations` with source weights: deal 1, market 0.8, ask 0.5, offer/request 0.35, reference 0.15, plus region.
- Confidence: high needs effective sample size of at least 5, newest within 14 days, at least 2 deal/market rows. Medium needs at least 2.5 and within 45 days. Otherwise low. Reference-only data gives no verdict.
- Trend needs at least 2 real rows in each 30-day window.
- Seasonal outlook needs at least 4 full years of WFP history (which ends July 2023) and a move of at least 5% over two months.
- Also present: `latestByMarket` (market rows within 180 days), `supplyDemandByRegion`, and the `price.hint.*` verdicts.
- Not checked: whether the commodity registry has shelf-life or perishability fields. Hold advice depends on it.

### Advice types the platform can give

Every message states its source, date and unit, and ends with "a guide, not a promise".

1. **Usual seasonal rise.** Needs seasonalOutlook, at least 4 years, move of at least 5%. "In past years, maize prices were about 12% higher by September. This year may differ." Medium confidence at most (the data ends in 2023). Say nothing for a perishable crop.
2. **Usual seasonal fall.** Same data. "Prices usually drop around harvest in [month]. Selling early may help if you can." Only for crops that keep.
3. **A nearby region pays more.** Other region's median at least 15% above the farmer's, both regions with at least 3 rows in the last 30 days. Show facts, not "go there": transport and spoilage costs are unknown.
4. **Your price against the range.** The existing verdict. Only at medium or high confidence.
5. **Price moved.** Existing trend, with the report count: "Up 8% in 30 days, based on 9 reports."
6. **Many buyers, little listed.** Supply/demand balance below 0.7 with at least 3 open requests from at least 2 different buyers. Say nothing if one buyer asked repeatedly.
7. **Lots of supply.** Balance above 2 with at least 3 sellers.
8. **Timing of your listing.** The farmer's own past days-to-sell, at least 5 sales.
9. **Offer advice.** The existing `/offers/:id/advice` (accept, counter or wait). A suggestion; the farmer decides.
10. **Data gap.** "We have no recent maize price in your region. Ask a trader nearby too." Honest and often the most useful.
11. **Slipped-zero warning.** Price above 2x the range, shown before the farmer confirms (exists).
12. **Group sale hint.** Several farmers in one region hold the same crop and a buyer request exceeds any single lot: suggest pooling (see docs/specs/groups.md).

Types 1 to 3 need external or old data. Types 4 to 12 run on the platform's own activity.

### Risk and anomaly rules (all proposals; each makes a review item for a person)

Users see nothing and are not blocked. Start with these thresholds and log how often each fires. The platform is too small to tune them on its own data at first.

| # | Rule | Threshold | False-positive risk | Human action |
|---|---|---|---|---|
| 1 | Price outlier | above 3x or below 1/3 of the weighted median, only at confidence medium or better | real shortage, other grade or unit | check unit, grade, typo; call the farmer |
| 2 | Quantity implausible | one lot above 5x the farmer's history, or above the 99th percentile for the crop (once there are 30 lots) | a cooperative, a first big sale | ask for proof |
| 3 | Duplicate listings | same farmer, crop, unit; quantity within 10%, price within 5%; 2 or more open within 48 hours | genuine repeat lots | merge or ask |
| 4 | Same phone pattern across accounts | 2 or more farmer accounts sharing name, location or number pattern | shared family phones are common | review only, never close on this alone |
| 5 | New-account burst | more than 5 sign-ups from one prefix/agent/IP in an hour, or a new account listing more than 3 lots on day one | agent onboarding, a field day | check agent logs |
| 6 | Repeated cancellations | cancels 3 or more of the last 5 deals, or over 30% across 10 or more | weather, roads, the other side's fault | see who cancelled and why, call both |
| 7 | Bid pattern | 5 or more offers in 24 hours all retracted, or repeatedly over 40% below range | haggling is normal | watch only |
| 8 | Off-platform push | a phone number or "send money first" in a listing or message | an innocent contact detail | read the text |
| 9 | Price manipulation | one user's own ask or offer moves the median by over 10% on 2 or fewer rows | thin market | cap that user's weight in the median |
| 10 | Dispute history | 2 or more disputes in 30 days | a hard season | review |

The fraud sources found are vendor blogs with no concrete thresholds; they agree on rules first, a human review queue, and false positives as the main cost.

### Forecasting: smallest method per signal

| Signal | Method | Minimum before it may be shown |
|---|---|---|
| Seasonal price | existing monthly ratio to a trend baseline, averaged by month; shrink the move by n/(n+2) where n is years (a suggestion, not sourced) | 4 years, 9 months per year; show "usual", not "forecast" |
| Short-term price | last 30 days against the prior 30, median | 2 real rows per window; show the count |
| Regional gap | difference of weighted medians | 3 rows per region in 30 days |
| Demand | open-request kg per crop and region, 4-week moving average | 4 weeks and 8 requests |
| Supply | open-lot kg, 4-week moving average | same |
| Balance | supply divided by demand | both non-zero, 3 or more entries each |
| Farmer timing | their own median days to sell | 5 sales |

No ARIMA or machine learning until there are about 2 or more years of the platform's own weekly data per crop. Test the seasonal hint on held-out months (`outlookFrom` exists); if it does not beat "no change", do not show it.

### Guardrails

- Never call anything "the price" or "official". Say "recent reports" with source mix, count, date and unit. Reference-sourced data gets no advice.
- Never auto-accept, counter or commit anything. Advice is a suggestion.
- Never accuse. To a user: "we are checking this listing", or nothing. Flags go to staff only. No automatic suspension.
- Always show a range and the evidence count, in words ("usually", "about"). If confidence would be low, say nothing or "we do not have enough reports".
- "Hold your produce" is the main harm. Never for perishables (tomato, leafy vegetables, fresh fruit, fish) or any lot with no storage information. For storable crops only, with a cost note, and never as the lead message in a lean season. Prefer "check with two buyers" or "sell part now".
- Asks and offers are weak evidence and can be manipulated: cap each user's influence.
- Tell the person why they got a message, and give a way to turn alerts off.
- Rules write the number and the sentence. A language model, if on, may only rephrase.
- Agronomic advice (disease, weather, storage) needs an expert-reviewed source (MoFA, GMet). Do not generate it.

### Evidence on whether this helps

- Positive: a trial of Esoko SMS price alerts in Volta, Ghana found yam prices up about 5 to 9%. Digital Green video in Bihar raised yields 12 to 18% in year one, less later. A GiveWell summary of three trials on mobile advice found about +4% yield, wide interval, moderate quality.
- Null or mixed: the Reuters Market Light trial in Maharashtra found no price effect. Aker in Niger found phones narrowed price gaps between markets but phone-owning farmers mostly did not get better prices. Precision Development's Gujarat and Kenya trials showed no systematic yield or profit gains. A 2014 review found micro-level price effects mixed and limited.
- Reading: price information helps most when farmers can act on it (several buyers, transport, storage). F2M is a marketplace with matching, which is where the odds are better. Treat gains as unproven and measure them in the pilot, for example farmers who saw advice against those who did not.

Sources: Hildebrandt et al. (Springer, Esoko Volta); Nyarko et al. price information paper; J-PAL Digital Green case study; GiveWell mobile advice summary; Fafchamps and Minten 2012 (World Bank Economic Review); Aker, Niger (CGD working paper); VoxDev on PxD; Nakasone, Torero and Minten 2014; Boylan et al. 2014 on pooling seasonal indices.

### What was not verified

- Shelf-life or perishability fields in the commodity registry.
- Whether `latestByMarket` is fresh enough for the nearby-region rule once WFP data is old.
- Transport cost per km, so moving produce cannot be priced.
- Reach figures for Farmerline/Mergdata, Esoko and Digital Green in Ghana are company-reported; no independent evaluation of Mergdata was found. An Esoko "11% profit" figure could not be traced.
- All thresholds in the risk table are judgment.
- Ghana's MoFA advisory content needs a separate pass.

## Part B. Price board and advice screens

Method note: figures here came from search summaries; two PDFs (GSMA AgriTech UX Guidebook, mFarmer reflections) could not be read. No testing with real low-literacy Ghanaian farmers has been done, so every recommendation needs that before it is final.

### What the web already has

- `components/DailyBoard.tsx` and `pages/Prices.tsx`: a board with arrow, sign, percent and screen-reader text; the sparkline is hidden from screen readers; the board hides itself when there is no data; a "Simulation" note shows when data is simulated.
- Gaps seen: the board does not show the source kind (deal, report, ask) or warn when a price is old; the "Live" chip (`web.prices.confHigh`) can appear when the data is asks and offers rather than market reports; "no data" hides the board instead of explaining.
- Not re-checked: that the up/down colour rule differs between `DailyBoard` and `TrendMark` (`TrendMark` is neutral).

### Recommendations

1. **Arrow, sign, number and words; colour only as an extra** (WCAG 1.4.1). `▲ +4%`, `▼ −4%`, `▬ no change`. Use one neutral colour for both directions: rising is good for a seller and bad for a buyer. If colour is used, a colour-blind-safe pair such as blue/orange, never red against green.
2. **One big price per row, in the unit the farmer sells in** (bag, crate, 100 kg); per kg as small print. Already the repo's habit.
3. **Crop picture plus word, never an icon alone.** WFP/UNCDF's Maano redesign found farmers read the details of a drawing, not its idea, and tested every icon. Test ours.
4. **Sparklines only as hints beside words and numbers.** Give each an aria-label built from the same sentence the row shows ("Rising from 22k to 48k over 12 months"). Keep the table view for the big chart. Offer 7-day and 30-day first; the 6-year view is a secondary toggle.
5. **Source and date on every row; never a bare number.** In northern Ghana the source of a price was the main driver of how far it was trusted.
6. **Keep price kinds apart.** Wholesale or market reports, deals and asking prices are different prices. A farmer's own ask is never "the market price".
7. **Percent change over fixed windows, in plain words:** "up", "down", "about the same". The existing 10% alert threshold fits "big move".
8. **Advice cards: one rule-based sentence, with the reason and the data.** "Maize in Bolgatanga is GHS 40 higher per sack than in Tamale (reports from 3 and 5 Dec). Transport is not included." Never "sell now".
9. **Staff risk list:** sort by severity and size of difference; one-line cause ("Ask GHS 900 vs usual 350 to 420, 5 reports"), age, action (Review, Dismiss with a reason), never auto-block. This is design inference, not sourced.
10. **Do not oversell.** Evidence on impact is mixed (see Part A). Do not repeat the 10 to 30% income claims from press and promotional pages; they could not be verified.

### Screens

1. **Today's board** (home of Prices): crop list, region and market picker; each row has crop picture and name, price per unit, arrow and percent, sparkline, source badge, date.
2. **Crop detail:** big price, "usually X to Y", 7/30-day chart with table toggle, markets table (price, date, source), where it is listed and wanted, price check and alert.
3. **History:** 4-month and 6-year ranges, stating where the old series ends.
4. **Advice cards:** two or three at the top of crop detail ("When to sell", "Where it is better").
5. **Staff risk list:** outliers, sudden moves, stale feed, thin market; filters by severity and region; detail drawer; audit log.
6. **USSD and voice:** the same facts (below).

### States (apply to every screen)

- **No recent reports:** the normal starting state, not an error. "No recent price for [crop] in [place]." Show the nearest market only if it says how far; never show an old number as today's. Explain how prices get onto the board.
- **Loading:** skeleton rows; show last good data if there is any.
- **Practice:** a badge on every row (not one banner), also on USSD and voice. "Practice prices. Made up, not real."
- **Stale:** over about 7 days old, grey the number: "Last reported 27 days ago. May have changed."
- **Low confidence:** "Based on 2 reports", a "few reports" tag, a range rather than one number.
- **Estimate:** a separate list named "Estimate" with its source month, never mixed into "latest price".
- **Offline or slow:** keep the saved board with "Saved on [date]".

### Wording rules

- Plain words: price, up, down, about the same, for sale, wanted. Avoid volatility, confidence interval, modal price, outlier, basis, momentum.
- Labels, strongest first: **Market report** (recorded at a market, with place and date); **Deal or asking price on F2M** (never called "market price"); **Estimate** ("not a real market price"); **Practice**.
- Every price line has place, date, unit and source: "GHS 380 per 100 kg · Tamale · 5 Dec · market report".
- Never "fair price", "best price" or "guaranteed". Say "usually between X and Y".
- "Live" only when a market report or deal is under 3 days old; otherwise "Latest report".
- Advice carries its limit ("Transport not included"). One translated sentence is reused on web, USSD and voice.

### USSD and voice

Keep each screen to about 160 characters (182 is the usual maximum, networks differ), numbered options only, about six interactions, and confirm limits with the Ghana operator.

- Price: `Maize Tamale 5 Dec` / `GHS 380 per 100kg sack` / `Up 4% this week` / `Source: 3 market reports` / `1 Next crop 2 Advice 0 Back`
- Estimate: `Tomato Techiman` / `ESTIMATE, not a market price.` / `About GHS 520 a crate. Few reports.` / `0 Back`
- Stale: `Maize Tamale: GHS 380/100kg on 12 Nov.` / `27 days old. May have changed.` / `1 Next crop 0 Back`
- Practice: `PRACTICE prices. Made up, not real.` / `Maize GHS 380/100kg` / `0 Back`

Voice: say "estimate" or "practice" first, not last; say unit, place, date and source every time; keep each prompt under about 20 seconds.

### Not verified

- Farmforce, Tridge, Google Finance and Robinhood: nothing usable found.
- Whether farmers understand min, max or modal price; how WFP and FEWS NET draw their arrows; stock colour conventions by country.
- Esoko price types come from search summaries, not Esoko's own documents. Impact figures are promotional or from other settings.
- USSD timeouts vary by operator (about 20 to 120 seconds, vendor blogs only).
