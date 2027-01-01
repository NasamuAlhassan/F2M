# F2M (Farm to Market): technical abstract

Ghana AI Innovation Challenge 2027 · Agriculture and market access

**Team:** [team names and roles to fill]
**Code:** https://github.com/NasamuAlhassan/F2M (public) · **Demo:** https://farm-2-market.vercel.app (simulation: made-up people, no real money)

## Problem

Agriculture employs 37.1% of Ghana's 13.3 million workers ([GSS via BusinessGhana, 2026](https://www.businessghana.com/site/news/business/360580/Agriculture-remains-Ghana-s-largest-employer-despite-lower-GDP-share)), yet selling a harvest at a fair price is still hard. In 2026 the government mobilised GH¢200 million for NAFCO to buy surplus maize and rice after a "sharp decline in farmgate prices" ([Citi, 2026](https://www.citinewsroom.com/2026/07/ato-forson-government-mobilising-funds-to-tackle-maize-and-rice-glut/)). Apps miss many farmers: 57.3% of people aged 15 and over in Savannah and 50.7% in Northern own no smartphone ([2021 census, GSS via MyJoy](https://www.myjoyonline.com/almost-5-million-persons-above-15-years-do-not-own-smartphone-in-ghana/)). And closing a sale is harder than posting one: in Uganda's Kudu trial, 26% of farm households posted an offer and under 2% traded ([Yale, 2024](https://egc.yale.edu/sites/default/files/2024-12/Kudu_paper.pdf)).

## What we built

F2M is a marketplace where a farmer on any phone can do what a buyer on the web does: list a harvest, answer offers and agree a price, on a USSD menu, a voice call or the web. The buyer's money is held first. The farmer gets 30% at grading and the rest on receipt. Every step is one database transaction with a double-entry ledger that must close at zero ([docs/OVERVIEW.md](../OVERVIEW.md) sections 4 and 5).

**State:** a working prototype with **no real users**. Payments, SMS and calls are simulated; the hosted demo runs on made-up people.

## Datasets

**Primary, Ghanaian:** World Food Programme, "Ghana - Food Prices", Humanitarian Data Exchange (https://data.humdata.org/dataset/wfp-food-prices-for-ghana), CC BY-IGO, collected by the Ministry of Food and Agriculture via WFP/FAO. File `wfp_food_prices_gha.csv`: 39,038 rows, 2006-01 to 2023-07, SHA-256 `74921b441ccba825...`, retrieved 2027-01-01. We use the 12 crops F2M trades, wholesale as primary and retail as a robustness check. Cleaning rules and row counts: the data card in [docs/research/price-forecast-evaluation.md](../research/price-forecast-evaluation.md).

## Method

**Price guide.** F2M's estimate is a weighted median of the last 180 days of readings (weight halves every 21 days), with a range from the weighted 25th to 75th percentile, at least ±8% wide. A seasonal outlook stays hidden unless it passes a skill gate: beat "same as last month" by 10% over 24 or more backtests, its 80% interval holding 70 to 90% of the time, on official data under 92 days old (`packages/core/src/domain/priceBacktest.ts`).

**Evaluation.** Can any forecast beat "same as last month" on Ghanaian prices it has not seen? The protocol was committed (`17a2ede`) before any held-out month was scored. A rolling-origin, expanding-window backtest tests seven methods against that naive guess, F2M's own estimate and outlook among them, 1 to 3 months ahead, on 11 national wholesale series and 88 market series. The last 12 months (2022-08 to 2023-07) are held out. Metrics: log-scale MASE, median absolute percentage error, direction, and 80% interval coverage. Each method meets naive in a Diebold-Mariano test (Harvey-Leybourne-Newbold correction), with Holm correction over the 22 pre-registered adoption tests. A unit test proves no method can see the future: changing every later month leaves earlier forecasts unchanged. The run is deterministic: one command, about 15 seconds, no network.

**The other AI.** Each one suggests; a person decides.

- **Photo grading.** A vision model (`qwen/qwen3.8-27b` on Groq; `Qwen/Qwen3-VL-30B-A3B-Instruct` via Hugging Face as second) scores up to three photos against a crop checklist, with reasons. Every grade names its model. With no model, an amber stand-in says "not read from the photo", and real money refuses it. The farmer can dispute once, or call an inspector.
- **Request reading.** Rules read a buyer's sentence first; an open model (`openai/gpt-oss-120b` on Groq) fills only the gaps. Each field says "rules" or "AI", and the buyer checks it before posting. Phone numbers are removed before text leaves the server.
- **Speech.** Our open-model Hugging Face Space hears, translates and speaks Twi, Ewe, Dagbani, Hausa and Kusaal. A spoken listing is read back and goes live only when the farmer presses 1; after two misses the call switches to the keypad.
- Matching, alerts and advice are fixed rules, and the screens say so.

## Preliminary results

- 18 of 22 pre-registered tests could run. **None passed.** Three were significantly worse than naive.
- Held-out, 1 month ahead, national, pooled: the closest method, exponential smoothing, had 1.01 times naive's error (median error 8.3% against 8.6%; p = 0.670). It was a hard year: maize rose 60%, local rice 93%, cassava 94%.
- F2M's seasonal outlook had 1.29 times naive's error (p 0.049), direction right on 15 of 52 moves above 4%. The gate already hides it.
- F2M's range as a next-month interval held the actual price in: held-out, national 77% (120), markets 47% (767); development, national 86% (1167), markets 55% (7458).
- **Decision:** nothing adopted. F2M shows the latest confirmed price, the published record with its date, and its own estimate with its range, kept apart and labelled, and no outlook unless a method passes the gate.

Source of every figure: [docs/research/price-forecast-evaluation.md](../research/price-forecast-evaluation.md). 1,652 automated tests pass ([docs/plans/summit.md](../plans/summit.md)).

## Impact

If F2M works, a farmer with a basic phone finds a buyer, knows the money is there, and gets part of it before delivery ends. We will measure that, not assume it. Pilot plan: maize in one Twi-speaking district near Techiman or Ejura, buyers named first, mobile money checked by hand, 90 days, after a field study with 24 farmers at two sites. Measures: completed sales, price received against before, time to find a buyer, repeat use ([docs/OVERVIEW.md](../OVERVIEW.md) section 19; [research notes](../research/summit-business-and-pitch.md) section 5).

Business: a proposed buyer-paid fee of 3 to 5%, untested with buyers ([research notes](../research/summit-business-and-pitch.md) section 4), against about 2.1 to 2.3% running cost per sale for payments and telecom ([docs/OVERVIEW.md](../OVERVIEW.md) section 19). F2M owns no trucks or stock.

## Not yet measured

Grading accuracy (no labelled Ghanaian photo set yet; two spot checks in [D-059](../DECISIONS.md) are not a measurement). Speech recognition on real callers; a test on a public Ghanaian speech dataset is being prepared. The request reader, matching weights and thresholds. The five machine-drafted translations. Any real user outcome. Also, the Space's translation and Hausa speech models carry non-commercial licences and must be replaced before F2M charges a fee.

## Team

[team names and roles to fill]
