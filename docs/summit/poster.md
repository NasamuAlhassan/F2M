# F2M poster: A1 content and layout

A1 portrait, 594 × 841 mm. Light background in the site's Harvest Journal look. Very little text: about 250 words on the whole sheet, pictures first. Body text at least 32 pt, headings 60 pt, title 150 pt, so it reads from two metres. Sources in 18 pt at the foot of each panel.

## Layout

```
┌──────────────────────────────────────────────┐
│ 1  TITLE BAND                        (110 mm)│
├──────────────────────────────────────────────┤
│ 2  THE PROBLEM: three numbers        (120 mm)│
├──────────────────────────────────────────────┤
│ 3  HOW IT WORKS: three pictures      (140 mm)│
├──────────────────────────────────────────────┤
│ 4  AI AND RULES: four tiles          (150 mm)│
├────────────────────────────┬─────────────────┤
│ 5  THE PRICE TEST          │ 6  IMPACT AND   │
│    chart and three facts   │    BUSINESS     │
│                   (170 mm) │                 │
├────────────────────────────┴─────────────────┤
│ 7  QR CODES · HONESTY LINE · CREDITS (150 mm)│
└──────────────────────────────────────────────┘
```

---

## Panel 1 · Title band

- **F2M · Farm to Market** (150 pt)
- Sell your harvest from any phone. (60 pt)
- AI suggests. A person decides. (40 pt, with the AI mark from the landing page)
- Team: [team names and roles to fill] · Ghana AI Innovation Challenge 2027
- A small green tag on the right: **Prototype · made-up people · no real money**

## Panel 2 · The problem

Three big numbers side by side. One short line under each.

| Big number | Line under it | Source (18 pt) |
|---|---|---|
| **37.1%** | of Ghana's workers are in agriculture | [GSS via BusinessGhana, 2026](https://www.businessghana.com/site/news/business/360580/Agriculture-remains-Ghana-s-largest-employer-despite-lower-GDP-share) |
| **37.5%** | of tomatoes lost after harvest (yam 31.4%), one estimate | [IFPRI, 2018](https://cgspace.cgiar.org/server/api/core/bitstreams/72abb4ee-5b89-40c8-bb6f-99565ddb3068/content), older underlying data; other estimates are lower |
| **57.3%** | of people 15+ in Savannah own no smartphone | [GSS via MyJoy, 2023](https://www.myjoyonline.com/almost-5-million-persons-above-15-years-do-not-own-smartphone-in-ghana/) |

## Panel 3 · How it works

Three drawings in a row, joined by arrows. Reuse the "One sale, three steps" drawings from the site's `/demo` page (`apps/web/src/pages/Demo.tsx`), so the poster and the booth match.

| Picture (from `/demo`) | Words under it |
|---|---|
| Phone screen: "Sell · Maize, 10 bags · 1. Confirm" | **List** on any phone. Menu or voice. |
| Text message: "New offer for your maize" | **Agree.** The buyer's money is held first. |
| Phone with "Paid" | **Get paid.** 30% at grading, the rest on receipt. |

## Panel 4 · The AI, and what is rules

Four tiles in a row. Three carry the AI mark from the landing page; the fourth, the price guide, is marked **F2M rules** (it is not AI). Each tile: a drawing, a two-word head, one line, and its guard in smaller type.

| Tile | Drawing | One line | Guard |
|---|---|---|---|
| **Grades a photo** | The maize photo with a camera badge (credit below) | A vision model scores it and gives reasons. | Names its model. No model: amber "not read from the photo". |
| **Reads a request** | "2 tonnes of maize near Tamale by Friday" turning into chips | Rules first. AI fills gaps. | Each chip says "F2M rules" or "AI suggestion". The buyer posts. |
| **Speaks your language** | Chips: Twi · Ewe · Dagbani · Hausa · Kusaal | Hears and speaks, through our open-model Space. | Read back. Live only when the farmer presses 1. Dagbani: 34% word errors on unseen Ghanaian speech. |
| **Price guide** (F2M rules) | A line with a shaded range, tagged "Estimate" | A range from recorded prices, tested on WFP's Ghana prices. | No forecast unless one beats "same as last month". |

Strip under the tiles, 24 pt: "Prices, matching, alerts and advice are fixed rules, not AI."

## Panel 5 · The price test

Heading: **Can any forecast beat "same as last month"?**

**Chart.** Horizontal bars. Title: "Error against 'same as last month', held-out year (2022-08 to 2023-07), 1 month ahead, national series pooled". A bold vertical line at 1.00 labelled "as good as the naive guess". Axis from 0.8 to 1.5. Every bar ends to the right of the line.

| Bar | Value |
|---|---|
| Exponential smoothing | 1.01 |
| F2M estimate | 1.05 |
| Ensemble | 1.05 |
| Seasonal-index naive | 1.10 |
| Pooled regression | 1.14 |
| F2M seasonal outlook | 1.29 |
| Same month last year | 3.46 (bar cut, with an arrow and the number) |

**Three facts beside the chart:**

- **0 of 18** pre-registered tests passed
- F2M's range held next month's price in **77%** of national months and **47%** of market months (a range from recorded prices, not a forecast)
- Rules committed before scoring · one command reproduces it on the public WFP file

**Dataset line (24 pt):** WFP "Ghana - Food Prices" · HDX · CC BY-IGO · from MoFA via WFP/FAO · 39,038 rows · 2006-01 to 2023-07

Source (18 pt): [docs/research/price-forecast-evaluation.md](../research/price-forecast-evaluation.md)

## Panel 6 · Impact and business

- **Result we act on:** no forecast shown. A wrong one can cost a farmer a season.
- **Pilot:** maize · one district near Techiman or Ejura · 90 days
- **We count** completed sales, not sign-ups.
- **Fee:** buyer pays about 3 to 5% (proposal, untested). Cost about 2.1 to 2.3% a sale.
- **We own** no trucks and no stock.

Sources (18 pt): [docs/OVERVIEW.md](../OVERVIEW.md) section 19; [research notes](../research/summit-business-and-pitch.md) sections 4 and 5.

## Panel 7 · QR codes, honesty line, credits

**Two QR codes, each at least 70 mm square**, with the address printed under it so people can type it:

| QR | Points to | Printed under it |
|---|---|---|
| Big, left | https://farm-2-market.vercel.app/phone?as=farmer | **Try the Demo phone** · farm-2-market.vercel.app/phone?as=farmer |
| Big, right | https://github.com/NasamuAlhassan/F2M | **Read the code** · github.com/NasamuAlhassan/F2M |

Print the codes from the same addresses the site's `/demo` page uses (`apps/web/src/lib/booth.ts`). Scan both with two different phones before printing.

One printed line under the codes (24 pt, no QR): **Look around as a buyer, farmer or driver** at farm-2-market.vercel.app · **Simulated numbers** at farm-2-market.vercel.app/impact. The buttons show only while demo mode is on. [to confirm: demo mode on through the showcase]

**Honesty line (28 pt, across the panel):** No real users yet. Payments, texts and calls are simulated. Photo grading is not yet measured; speech is measured on recordings, not yet on farm calls.

**Credits (18 pt):**

- Price data: World Food Programme (WFP), "Ghana - Food Prices", via the Humanitarian Data Exchange (data.humdata.org), licensed CC BY-IGO; collected from the Ghana Ministry of Food and Agriculture (MoFA) via WFP/FAO. Processed by F2M.
- Photos, via Wikimedia Commons, CC BY-SA 4.0 ([docs/plans/summit.md](../plans/summit.md)). Print the line for each photo that appears on the poster or in the booth demo:
  - Maize: Rahimatu03
  - Tomato: Tenaciuos Ntaawa
  - Yam (Funsi market): Dnshitobu
  - Rice: Hajia Hijjah
  - Onions (basket): Edithobayaa1
  - Onion (sprouting): Wolfmann
- Models: `qwen/qwen3.8-27b` on Groq and `Qwen/Qwen3-VL-30B-A3B-Instruct` via Hugging Face (photo grading); `openai/gpt-oss-120b` on Groq (request reading); our Tekyerema language Space on Hugging Face (speech and translation, CC BY-NC 4.0).

## Before printing

- Check every number against its source once more.
- Print one A4 proof at 100% and read it from two metres.
- Fill the team names.
