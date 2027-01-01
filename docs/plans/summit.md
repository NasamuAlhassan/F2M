# Ghana AI Innovation Challenge 2027: plan

Started 2027-01-01. The owner's aim: finish everything we want and the challenge
requires as fast as possible, then keep rehearsing and fixing until the day.

## The challenge (checked 2027-01-01)

Ghana AI Summit & Awards 2027, Accra; challenge rules at
https://ghanaaisummit.com/research. Research notes with sources:
[../research/summit-business-and-pitch.md](../research/summit-business-and-pitch.md).

| Date | What |
|---|---|
| 29 March 2027 | Applications close: 1–2 page technical abstract (problem, datasets, method, preliminary results, impact, team) |
| 14 April | Shortlist announced |
| 27 April | Showcase: A1 poster, 10–15 min live pitch with a working demo and technical deep-dive, 5–10 min questions |
| 28 April | Awards |

An October 2026 press release gave the summit as 30–31 March; the official site
now says 27–28 April. Confirm with the organisers.

**Rules that shape the work:** at least one Ghanaian dataset as a primary
source, documented; code in a shared repository; teams of up to 5; teams keep
their IP. **Judging:** relevance and impact 30%, scalability and feasibility
25%, technical soundness and rigour (method, validation, reproducibility) 20%,
innovation 15%, presentation 10%.

## Decisions

| Date | Decision |
|---|---|
| 2027-01-01 | Audit fixes merged into `main` locally (not pushed). |
| 2027-01-01 | The demo runs on the current hosted site; no separate demo deployment. Trades made in demo mode are stored as practice prices, never as evidence on the real price board. |
| 2027-01-01 | WFP "Ghana – Food Prices" (HDX, CC BY-IGO) is the primary Ghanaian dataset; kept in `data/wfp/`, never committed. |
| 2027-01-01 | Demo produce photos come from openly licensed sources, each download approved by the owner. |

## First real result (2027-01-01)

`npm run prices:check -w @ftm/core -- data/wfp/wfp_food_prices_gha.csv 24`
(39,038 rows, 2006-01 to 2023-07; 19,018 wholesale readings imported; last 24
months tested, national monthly median): the typical crop's estimate was off by
11%, "same as last month" by 13%. The estimate beat that guess on tomato,
cassava, onion, soybean and cowpea and lost on yam, plantain and maize; the
fair band held the real price 58–100% of months; the seasonal hint's direction
was right 15 of 22 times for plantain but 4 of 19 for cassava. A fuller,
reproducible evaluation is stream F below.

## Work streams

| # | Stream | State |
|---|---|---|
| A | Landing honesty (no placeholder dial code), "Try it now", one name for the Demo phone, search and link-preview tags, robots and sitemap, small polish | in progress |
| B | Demo mode: DEMO_MODE guard (mock money only), simulation banner, instant mock money, presenter key, per-order skip-ahead, run sweep, reset scene, model warm-up lights, presenter panel | in progress |
| C | Seeded demo world: ~40 farmers in 10+ regions, buyers, drivers on routes, orders at every stage, 60 days of past trades, all prices practice | in progress |
| D | Honest photo grading: grader named on every grade, stand-in shown in amber, at most 3 photos, strict JSON, second real model, reuse real results, HF token for the speech Space | in progress |
| E | Request box that never fails (rules first, AI fills gaps, chips marked rules/AI) and a why-this-match card | in progress |
| F | Price model evaluation on WFP Ghana data: rolling origin, held-out year, MASE, interval coverage, Diebold-Mariano; adopt a model only if it wins | in progress |
| G | Free-licence produce photos for the stage grading demo | finding candidates |
| H | Next: guest "look around as buyer / farmer / driver", booth kiosk reset, a public /demo page with QR, a stage split view, AI-at-work trail on the deal page, a business dashboard on simulated data, a landing section on what the AI does | queued |
| I | Entry: 2-page abstract, A1 poster, pitch deck and script, demo rehearsal checklist replacing docs/DEMO.md | queued |

## Known risks for the day

- Supabase free plan pauses after 7 idle days: keep a daily outside request to `/health`.
- The speech Space sleeps and has a small free GPU quota; warm it before going on stage.
- Groq's vision model is a preview and may change; the grader falls back to a second real model, then to a stand-in that is labelled as such.
- Venue Wi-Fi: keep `npm run sim` ready on a laptop.
- Honesty: no users yet; every simulated figure is labelled; no claim about speech accuracy until it is measured.
