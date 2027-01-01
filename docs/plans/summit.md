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
| A | Landing honesty (no placeholder dial code), "Try it now", one name for the Demo phone, search and link-preview tags, robots and sitemap, small polish | done 2027-01-01 |
| B | Demo mode: DEMO_MODE guard (mock money only), simulation banner, instant mock money, presenter key, per-order skip-ahead, run sweep, reset scene, model warm-up lights, presenter panel | done; reset fills the small demo world |
| C | Seeded demo world: 40 farmers in 14 regions, 6 buyers, 8 drivers, orders at every stage, 63 past trades over 60 days, all prices practice | done |
| D | Honest photo grading: grader named on every grade, stand-in shown in amber, at most 3 photos, strict JSON, second real model, reuse real results, HF token for the speech Space | done (migration 0022, D-068) |
| E | Request box that never fails (rules first, AI fills gaps, chips marked rules/AI) and a why-this-match card | done |
| F | Price model evaluation on WFP Ghana data, pre-registered: no method beat "same as last month" on the held-out year; nothing adopted ([report](../research/price-forecast-evaluation.md)) | done |
| G | Free-licence produce photos for the stage grading demo | done 2027-01-01: resized into the repo with credits; where they are used, see H5 |
| H | Booth kiosk reset, public /demo page with QR, landing "What the AI does" | done |
| H2 | Practice prices kept out of real estimates; outlook coverage look-ahead; honest grader wording before grading and in texts; no placeholder dial code in real texts | done |
| H3 | Guest "look around as buyer / farmer / driver" (demo mode only), stage split view `/demo/stage`, "AI at work" strip on the deal page, public `/impact` page (labelled simulated) | done |
| H4 | Leftovers: voice prompts naming the placeholder code, stand-in reasons on USSD and the buyer's notice, practice label on USSD prices, price guide marked "F2M rules" not AI, guest rate limit behind Vercel, guest-driver cleanup, banner above modals | done |
| H5 | Demo world in Ghanaian languages by region; the Commons photos on demo lots with credits; "Use a sample photo" for live grading in demo mode | done |
| H6 | Stage rehearsal fixes: stand-in never rejects, guest buyer named, honest trail wording, practice label on the trail, stage phone starts muted, caption follows only the stage sale, varied guest listings, stage farmer in English, nearer stage buyer; an AI reject waits for the farmer's window (D-069, the owner's rule) | done |
| H7 | Every farmer dispute goes to a human inspector, never an AI re-grade (D-070); presenter panel grades as a made-up inspector in demo mode; the muted stage phone holds calls silently with a "missed call" note | done |
| I | Entry: abstract, A1 poster, pitch script and judge questions, stage rehearsal checklist (docs/summit/) | drafted and fact-checked; [to confirm] items are the owner's |
| J | Second measured result: speech recognition on the WaxalNLP test split ([results](../research/speech-recognition-evaluation.md)) | Dagbani (held out) 33.9% WER / 11.0% CER; Akan 33.9% / 11.1% and Ewe 32.4% / 9.8% (both not confirmed held out) | done |
| K | Drafted translations for the new English phrases (`npm run i18n:draft`, uses the language Space) | done 2027-01-01: about 240 phrases per language drafted, 17 left in English; behind the review gate |

Full test suite after merging A–H (2027-01-01): 120 files, 1,652 tests, all passing; `npm run check` clean. After H2 and H3: 128 files, 1,711 tests, all passing. After H4 and H5: 135 files, 1,760 tests, all passing. After H6: 137 files, 1,781 tests, all passing. After H7: 137 files, 1,797 tests, all passing.

### Judges' likely attacks (from the entry drafts) and the answer we need

| Weak point | What fixes it | Who |
|---|---|---|
| No users or measured outcome | Letters of intent from a farmer group and 2–3 buyers; the 24-farmer field study before 27 April | owner |
| Only the price guide is measured, and its result is negative | Speech check (J); grading scored on ~100 photos a person has graded | team |
| Judges cannot reproduce it | Push the work, choose a licence for the repository; a plan for the speech models' non-commercial licence | owner decides |

## Demo photos (Wikimedia Commons, downloaded with the owner's approval)

Originals in `data/photos-commons/` (git-ignored). Resized copies (long side 1280 px, no metadata, same
licence) in `apps/web/public/images/commons/` with [CREDITS.md](../../apps/web/public/images/commons/CREDITS.md),
made by `apps/server/scripts/make-commons-photos.ts`. The app shows each credit wherever the photo appears.

| Crop | Likely grade | File | Credit and licence |
|---|---|---|---|
| Maize | good | Yellow_Corn.jpg | Photo: Rahimatu03, CC BY-SA 4.0, via Wikimedia Commons |
| Tomato | good | Fresh_Tomatoes_for_sale.jpg | Photo: Tenaciuos Ntaawa, CC BY-SA 4.0, via Wikimedia Commons |
| Yam | good | A_mini_yam_market_at_Funsi_in_the_Upper_West_Region_of_Ghana.jpg | Photo: Dnshitobu, CC BY-SA 4.0, via Wikimedia Commons |
| Rice | good | Dry_Rice.jpg | Photo: Hajia Hijjah, CC BY-SA 4.0, via Wikimedia Commons |
| Onion | mixed | A_basket_of_onions_in_Ghana.jpg | Photo: Edithobayaa1, CC BY-SA 4.0, via Wikimedia Commons |
| Onion | poor | Red_onion_bulb_soft_and_sprouting_after_being_stored_in_light._Net_packaging._Norway,_September_2017.jpg | Photo: Wolfmann, CC BY-SA 4.0, via Wikimedia Commons |

## Known risks for the day

- Supabase free plan pauses after 7 idle days: keep a daily outside request to `/health`.
- The speech Space sleeps and has a small free GPU quota; warm it before going on stage.
- Groq's vision model is a preview and may change; the grader falls back to a second real model, then to a stand-in that is labelled as such.
- Venue Wi-Fi: keep `npm run sim` ready on a laptop.
- Honesty: no users yet; every simulated figure is labelled; no claim about speech accuracy until it is measured.
