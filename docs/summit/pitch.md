# F2M pitch: script, live demo and judges' questions

For the showcase: a 10 to 15 minute pitch with a working demo and a technical deep-dive, then 5 to 10 minutes of questions ([rules](https://ghanaaisummit.com/research)). This script runs about **11 minutes**, which leaves a minute of slack before 12.

Rules for the speaker:

- Say "made-up people, no real money" early, and never let a simulated figure sound real.
- Every number on a slide carries its source in small type at the bottom.
- The green **Simulation** bar stays visible on every screen we show.

## Timing at a glance

| # | Slide | Starts | Length |
|---|---|---|---|
| 1 | A farmer with a basic phone | 0:00 | 0:40 |
| 2 | The problem | 0:40 | 1:00 |
| 3 | What F2M is, and why now | 1:40 | 0:50 |
| 4 | Live demo: one sale in 90 seconds | 2:30 | 1:50 |
| 5 | The AI, and what it is not | 4:20 | 2:00 |
| 6 | The price test: rigour and a negative result | 6:20 | 1:50 |
| 7 | Can it scale? Cost and what is real | 8:10 | 1:00 |
| 8 | Business model and competitors | 9:10 | 1:00 |
| 9 | The pilot and the ask | 10:10 | 1:00 |
| | End | 11:10 | |

**If we are told to cut to 10 minutes:** skip the voice beat on slide 5 and say slide 7 in two sentences.

---

## Slide 1 · A farmer with a basic phone (0:00 to 0:40)

**On screen:** a basic phone on the left. The Demo phone on the right, showing the F2M menu. Title: "Sell your harvest from any phone."

**Say:**
> Think of a maize farmer near Tamale. She has twenty bags and a basic phone. No smartphone, no data.
> Often she sells to the first trader who comes.
> F2M lets her sell from that basic phone, to a buyer whose money is already held.
> In a few minutes you will see it work, live.

---

## Slide 2 · The problem (0:40 to 1:40)

**On screen:** three big numbers, one line each.

| Number | Line | Source (small type) |
|---|---|---|
| 37.1% | of Ghana's 13.3 million workers are in agriculture (2025) | [GSS via BusinessGhana, 2026](https://www.businessghana.com/site/news/business/360580/Agriculture-remains-Ghana-s-largest-employer-despite-lower-GDP-share) |
| GH¢200M | mobilised for NAFCO to buy surplus maize and rice, after a "sharp decline in farmgate prices" (2026) | [Citi, 2026](https://www.citinewsroom.com/2026/07/ato-forson-government-mobilising-funds-to-tackle-maize-and-rice-glut/) |
| 57.3% | of people 15+ in Savannah own no smartphone (50.7% in Northern) | [2021 census, GSS via MyJoy](https://www.myjoyonline.com/almost-5-million-persons-above-15-years-do-not-own-smartphone-in-ghana/) |

Under them, smaller: "Uganda's Kudu trial: 26% of farm households posted an offer. Under 2% traded." ([Yale, 2024](https://egc.yale.edu/sites/default/files/2024-12/Kudu_paper.pdf))

**Say:**
> Agriculture employs more than a third of Ghana's workers.
> Last year the crop was there. The government had to find 200 million cedis to buy surplus maize and rice, because farm-gate prices fell.
> And most apps miss the north. More than half of adults in Savannah and Northern have no smartphone.
> One more lesson, from Uganda. A free trading platform got a quarter of farm households to post an offer. Under two percent sold anything.
> So posting is easy. Closing the sale is the hard part. We count completed sales, not sign-ups.

---

## Slide 3 · What F2M is, and why now (1:40 to 2:30)

**On screen:** one sale in three pictures.

1. **List** on any phone: menu, voice call or web.
2. **Agree and hold:** the buyer's money is held before anything moves.
3. **Deliver and get paid:** 30% at grading, the rest on receipt.

Footer: "Why now: Ghana's National AI Strategy (April 2026) demoed AI answering farmers in Twi, Ga, Dagbani, Ewe and Gonja ([Graphic, 2026](https://www.graphic.com.gh/news/general-news/ghana-news-president-unveils-270m-national-ai-strategy-250m-computing-centre-20m-implementation-fund-earmarked-to-create-africas-ai-hub.html)). 26.7 million active mobile money accounts, December 2025 ([BoG via MyJoy, 2026](https://www.myjoyonline.com/mobile-money-transactions-surge-to-record-gh%c2%a2518bn-in-december-2025-bog/))."

**Say:**
> F2M is a marketplace where the farmer with the smallest phone gets the same seat as the buyer at a desk.
> She lists. A buyer agrees a price, and the buyer's money is held first. She gets 30% when the produce is graded and the rest when the buyer confirms.
> Mobile money is common now, and Ghana's AI strategy was launched with a demo that answered farmers in Ghanaian languages. That is why now.
> One honest point before the demo: F2M has no real users yet. What you will see runs on made-up people and no real money. The green bar on every screen says so.

---

## Slide 4 · Live demo: one sale in 90 seconds (2:30 to 4:20)

**On screen:** the live laptop, full screen. Tabs open in this order: Demo phone, buyer's Orders page, the request page, the deal page, the presenter panel (key already typed).

**Say (10 s intro):**
> Here is one sale, end to end. The phone on the left is a real phone menu running on our server. Only the telephone network is simulated.

| Time | Where | Do | Say | If it fails |
|---|---|---|---|---|
| 0:00 to 0:20 | Demo phone (`/phone?as=farmer`), SIM of a seeded northern maize farmer | Dial the menu, choose Sell, pick maize, enter 20 bags and the price, confirm | "No internet, no smartphone. Twenty bags of maize, listed in a few key presses." | Menu slow: press once more and keep talking. Network down: play clip A (this beat, recorded at rehearsal). |
| 0:20 to 0:40 | Buyer, `/orders`, Post a request | Tap **Try an example** or type **2 tonnes of maize near Tamale by Friday**, then **Fill the form for me**. Chips fill, each marked "F2M rules" or "AI suggestion". Type the price. Post | "Rules read the sentence first. An AI model only fills what the rules missed, and each chip says which one read it. The buyer checks, then posts." | AI slow or off: the rules still fill their chips; type the rest by hand (the box never fails). Network down: clip B. |
| 0:40 to 0:55 | The request page, matched listings | Open **Why this farmer** on her listing: five bars, the price gap, captioned "F2M matching rules" | "This part is not AI. Five fixed rules: distance, quantity, grade, timing, the farmer's record. The card says so. F2M has offered the buyer's price to the farmer. She still has to say yes." | Her listing not matched: open the seeded maize request that already has matches. |
| 0:55 to 1:10 | Demo phone, Messages | The offer arrives as an SMS. Open the menu, accept with 1 | "She accepts with one key. The buyer's mobile money is asked for the amount and held. Mock money today." | SMS late: press **Run sweep now** on the panel. Still nothing: accept the seeded waiting offer instead. |
| 1:10 to 1:20 | Deal page (`/deals/...`) | Show the next step, the money still held, the timeline | "One page for buyer, farmer and driver. It shows who acts next and where the money is." | Page stale: refresh (the hosted site re-checks every 20 to 60 seconds). |
| 1:20 to 1:30 | Presenter panel (`/demo/panel`) | On the seeded order that is already delivered, tap **Skip ahead**, then show its deal page | "Skip ahead jumps that one order past the buyer's 24 hours to confirm. The balance goes to the farmer, and the money held is back at zero." | Skip does nothing: tap **Run sweep now**. Still stuck: clip C, then move on. |

**Say (10 s wrap):**
> That was list, request, match, accept, hold and pay out. Every step is one database transaction, and the books must end at zero.

**Whole-demo fallback:** if the site is down, play the full recorded run (clip D, 90 seconds) from the laptop, offline, and say "this is a recording from [date of recording]".

---

## Slide 5 · The AI, and what it is not (4:20 to 6:20)

**On screen:** four tiles, the same as the landing page's "What the AI does", with the line "It suggests. A person decides."

| Tile | What it does | Guard |
|---|---|---|
| Grades a photo | A vision model scores up to 3 photos against a crop checklist and gives reasons | Every grade names its model. No model: an amber stand-in that says "not read from the photo". Farmer can dispute once, or ask for an inspector |
| Reads a buyer's request | Rules first, AI fills gaps | Each chip says "F2M rules" or "AI suggestion"; the buyer posts |
| Speaks your language | Twi, Ewe, Dagbani, Hausa, Kusaal through our open-model speech Space | Read back; live only on the farmer's 1; keypad after two misses |
| Checks prices | F2M's estimate with a range, tested on WFP Ghana prices | Labelled an estimate; no forecast unless it passes a skill test |

Small type: "Matching, alerts and advice are fixed rules, not AI."

**Say (40 s):**
> Four narrow jobs. In each one the AI suggests and a person decides.
> We also say where the AI stops. Matching, alerts and advice are plain rules. We label them that way.

**Live beat: grading (35 s)**

| Do | Say | If it fails |
|---|---|---|
| On a seeded maize order at pickup, upload the maize photo (credit on screen: "Photo: Rahimatu03, CC BY-SA 4.0, via Wikimedia Commons"). Show the grade, the reasons and the model's name | "The grade names the model that read the photo, and gives a reason for each point. A lower grade never changes the agreed price. Only a reject refunds the buyer." | Model slow: the same photo was graded after the last reset, so the real reading comes back, named and dated as reused. No model at all: the amber stand-in appears. Say: "This is the honest failure. It tells you it did not read the photo, and real money would refuse it." Network down: clip E. |

**Live beat: voice (30 s, skip if short of time)**

| Do | Say | If it fails |
|---|---|---|
| Demo phone, **Call the voice line**, choose to sell, say in English: "I have ten bags of maize, ready next week". Let it read back. Press 1 | "It reads back what it heard. Nothing goes live until she presses 1. English is strongest today. The local languages run, and we have not measured them yet." | Warm-up light gold or red, or no answer in 20 seconds: hang up and list on the keypad. Say: "After two misses the call moves to keys anyway. That is the design." |

**Say (15 s), showing a crop on `/prices`:**
> The price line shows three things, kept apart: confirmed reports, the published record with its date, and our estimate. It never calls the estimate the market price. And it shows no forecast. The next slide says why.

---

## Slide 6 · The price test: rigour and a negative result (6:20 to 8:10)

**On screen, left:** dataset card. "WFP, Ghana - Food Prices. HDX. CC BY-IGO. From MoFA via WFP/FAO. 39,038 rows, 2006-01 to 2023-07. SHA-256 recorded."

**On screen, right:** a horizontal bar chart, "Error against 'same as last month', held-out year, 1 month ahead, national series pooled (1.00 = as good as the naive guess)":

| Method | Error ratio |
|---|---|
| Exponential smoothing | 1.01 |
| F2M estimate | 1.05 |
| Ensemble | 1.05 |
| Seasonal-index naive | 1.10 |
| Pooled regression | 1.14 |
| F2M seasonal outlook | 1.29 |
| Same month last year | 3.46 (off the scale, arrow) |

**Below the chart, four facts:**

- Protocol committed before the test year was scored (commit `17a2ede`)
- 0 of 18 pre-registered tests passed; 3 were significantly worse
- F2M's range held next month's price: 77% of national months, 47% of market months (held-out)
- One command reproduces it, deterministic, 15 seconds, no network

Source (small type): [docs/research/price-forecast-evaluation.md](../research/price-forecast-evaluation.md).

**Say:**
> The challenge asks for a Ghanaian dataset. Ours is WFP's Ghana food prices, collected by the Ministry of Food and Agriculture: 39,000 rows, 2006 to 2023.
> We asked one question. Can any forecast beat "same as last month" on prices it has not seen?
> We wrote the rules down and committed them before we scored the test year. We tested seven methods, our own among them, rolling forward month by month. We held out the last twelve months. We used scaled errors, a Diebold-Mariano test for each method, and a Holm correction for testing many things at once. A unit test proves no method can peek at the future.
> The answer was no. Nothing beat "same as last month". Our own seasonal outlook was 29% worse.
> It was a hard year. Maize rose 60%, local rice and cassava more than 90%.
> So we did not ship a forecast. F2M shows the latest confirmed price and a range, and the range held next month's price in 77% of national months and 47% of single markets. Any outlook stays hidden until it passes a skill test.
> A wrong forecast can cost a farmer a season. Telling her "we do not know" is the honest answer, and we can show you the test that says so.

---

## Slide 7 · Can it scale? Cost and what is real (8:10 to 9:10)

**On screen, left:** one picture. Menu, voice, SMS and web all go into one set of rules, one database and one ledger. Each AI sits behind a swappable plug with a labelled stand-in.

**On screen, right:**

| On a GHS 1,000 sale | Cost |
|---|---|
| Payments (1.95% plus GHS 1 a payout) | GHS 20.50 to 22.50 |
| Telecom (menu, texts, calls) | GHS 0.52 to 0.72 |
| **Total that grows with each sale** | **about 2.1 to 2.3%** |

Small type: "Arithmetic from published prices, checked August 2026, not measured. Hosting about $7 a month and AI about $0.60 for 1,000 sales a month. Sources: [docs/OVERVIEW.md](../OVERVIEW.md) section 19, [docs/COSTS.md](../COSTS.md)."

Strip along the bottom: **Real:** website, server, database, matching, ledger, speech Space, photo model. **Simulated:** payments, SMS, calls, all people. **Tests:** 1,652 passing ([docs/plans/summit.md](../plans/summit.md)).

**Say:**
> It runs today on free hosting. The cost that grows with each sale is payments, about 2%, not computers or AI.
> Every outside service has a stand-in, so the whole system runs with no keys. The phone carrier becomes real by changing settings. A licensed payment provider still has to be added.
> What is real: the software, the database, the speech and photo models. What is simulated: money, texts, calls and the people.

---

## Slide 8 · Business model and competitors (9:10 to 10:10)

**On screen, top:** "Buyer pays a fee of about 3 to 5%. The farmer keeps the agreed price. Fee today: 0." Small type: "A proposal, not yet tested with buyers ([research notes](../research/summit-business-and-pitch.md) section 4)."

**On screen, bottom:**

| Player | What they do | Source |
|---|---|---|
| Esoko | Price SMS and a call centre, mostly for donor programmes | [ICTworks, 2018](https://ictworks.org/esoko-agricultural-market-prices-failures) |
| Farmerline | Inputs on credit, buyer links through agents | [2022](https://www.foodbusinessmea.com/farmerline-secures-us12-9m-investment-to-scale-its-technology-aimed-to-drive-agribusiness/) |
| AgroCenta | Agents collect grain at a 30% margin | [IFPRI, 2025](https://cgspace.cgiar.org/server/api/core/bitstreams/9c80182c-e980-45b4-ad47-c86d8b8cce2b/content) |
| TROTRO Tractor | Tractor booking, 10% commission | [2022](https://agrifocusafrica.com/2022/08/14/the-business-model-of-ghanas-trotro-tractor/) |
| GCX | Regulated exchange, warehouses, bulk graded lots | [GBC, 2026](https://www.gbcghanaonline.com/?p=411161) |
| **F2M** | Carries one sale from any phone to payment | |

**Say:**
> The buyer pays a small fee on top. The farmer keeps her full price. Today the fee is zero, and we have not tested a fee with any buyer yet.
> Others sell information, inputs or a 30% margin. F2M carries the sale itself through to payment, from any phone.
> They have field agents and capital. We have neither yet. GCX and TROTRO Tractor look more like partners than rivals.
> And one lesson from Kenya: Twiga raised about 185 million dollars, owned its fleet and warehouses, and went into administration. We own no trucks, no stock and no warehouses.

Small type for Twiga: [Condia, 2026](https://thecondia.com/twiga-foods-administration-kenya/).

---

## Slide 9 · The pilot and the ask (10:10 to 11:10)

**On screen, left: the pilot.** Maize. One district near Techiman or Ejura. 90 days. Buyers named first. English and Twi. Mobile money checked by hand. A field study with 24 farmers at two sites comes first; a channel stays only if 9 of 12 farmers list correctly on repeat use.

Measures: completed sales · price received against before · time to find a buyer · repeat use.

Sources (small type): [docs/OVERVIEW.md](../OVERVIEW.md) section 19; [research notes](../research/summit-business-and-pitch.md) section 5.

**On screen, right: the ask.**

1. A pilot partner: a farmer group or district office in a maize area.
2. Two or three buyers willing to try the first sales.
3. A payment provider, a shared USSD code and a voice number.
4. Twi speakers to check about 480 phone phrases.
5. [Funding amount to fill.]

**Say:**
> The next step is small on purpose. One crop, one district, ninety days, with buyers lined up before we start.
> We will count completed sales, the price farmers get against before, and whether they come back.
> Here is what we need: a farmer group to pilot with, a few buyers, a payment provider and a USSD code, and Twi speakers to check the words farmers hear.
> We have no commitments yet, and we will not pretend we do.
> Thank you. The demo phone and the code are on the QR codes on our poster.

**Speaker notes, not on the slide.** The fixed costs in [docs/OVERVIEW.md](../OVERVIEW.md) section 19 are a shared USSD code at GHS 900 a month plus GHS 0.03 a session, a voice number at GHS 575 once and GHS 345 a month, company registration at GHS 600 to 800, and Data Protection Commission registration at GHS 1,170 a year. For 90 days that comes to about GHS 6,100 to 6,300 (our arithmetic), before session and message charges, people, paid hosting and any NCA licence. Use this only if asked, and say it is arithmetic.

---

## Judges' questions: short, honest answers

**1. How many users do you have?**
None. Nobody outside the project has used F2M. The demo runs on made-up people: 40 farmers, 6 buyers and 8 drivers in the full demo world, and a smaller set after a reset ([docs/plans/summit.md](../plans/summit.md)). Our next step is the pilot, and success there means settled sales, not sign-ups.

**2. How accurate is the AI?**
We measured one part. The price guide was tested on WFP's Ghana prices: no forecast beat "same as last month", so we show none, and our range held next month's price in 77% of national months and 47% of market months. Photo grading, speech and the request reader are not measured yet. Grading needs a labelled Ghanaian photo set, and speech needs a test on a public Ghanaian speech dataset, which we are preparing.

**3. How will you make money?**
A buyer-paid fee of about 3 to 5% on top of the agreed price, and a small margin on transport jobs. Today the fee is zero. We have not tested any fee with a buyer ([research notes](../research/summit-business-and-pitch.md) section 4).

**4. What does one transaction cost?**
On a GHS 1,000 sale, about GHS 21 to 23: payment fees of GHS 20.50 to 22.50 and telecom of about GHS 0.52 to 0.72. That is 2.1 to 2.3%, plus GHS 1,245 a month of fixed telecom. AI is about $0.60 for 1,000 sales a month. This is arithmetic from published prices, not measured ([docs/OVERVIEW.md](../OVERVIEW.md) section 19, [docs/COSTS.md](../COSTS.md)).

**5. Why not just use WhatsApp?**
WhatsApp needs a smartphone and data. 57.3% of adults in Savannah and 50.7% in Northern have no smartphone ([2021 census](https://www.myjoyonline.com/almost-5-million-persons-above-15-years-do-not-own-smartphone-in-ghana/)), and rural internet use was 54% against 80% in towns ([World Bank, 2023](https://blogs.worldbank.org/en/africacan/ten-facts-about-digital-technology-adoption-ghana)). USSD and voice work on any phone. A chat also cannot hold a buyer's money or keep a record that cannot be edited. WhatsApp could become one more door into the same rules later; it is not built.

**6. What about data privacy?**
Phone numbers and e-mail addresses are removed before any text goes to an AI model, and names are never sent. The public QR page shows the produce's journey with no names or amounts. People can download their data and ask for deletion. What is not done yet: registration with the Data Protection Commission under Act 843, and a lawyer's review of our notice and terms. Both come before the first real user ([docs/OVERVIEW.md](../OVERVIEW.md) sections 9 and 19).

**7. How does this scale beyond one district?**
The software already covers all 16 regions and 13 crops; regions and crops are data, not code. The first technical limit is the database connection pool (15 connections on the smallest Supabase plan), which a bigger plan fixes ([docs/HOSTING.md](../HOSTING.md)). The real limits are people: buyers who commit, trust in held payments, and checked translations. That is why the pilot is one district first.

**8. Who are your competitors?**
Esoko, Farmerline, AgroCenta, Complete Farmer and GCX in Ghana. They have agents, capital and users, and we have none yet. F2M differs by carrying one sale from any phone through to payment, at a fee far below AgroCenta's 30% margin. Our desk research found no platform shown to combine local-language voice listing, several farmers filling one order with each one's consent, and a payment record per farmer; that is a gap in what we found, not proof ([docs/research/value-chain-and-competitors.md](../research/value-chain-and-competitors.md)).

**9. What does the AI really do?**
Four narrow things. It grades produce photos, reads a buyer's typed request, hears and speaks five Ghanaian languages, and the price guide gives an estimate. Matching, alerts and advice are fixed rules, not AI, and the screens say so.

**10. What happens when the AI is wrong?**
A person catches it before money moves. A spoken listing goes live only when the farmer presses 1 after hearing it. The buyer checks every field the request reader filled. A farmer can dispute a grade once, and either side can ask for an inspector. A lower grade never changes the agreed price; only a reject refunds. If no model is available the stand-in grade says so in amber, and real money refuses it. The price guide warns and never blocks.

**11. Your forecasts lost. Isn't that a failure?**
The forecast lost; the test did its job. We fixed the rules before we scored the test year, and no method beat "same as last month" in a year when maize rose 60%. So F2M shows no forecast, and its skill gate stays. A farmer who holds stock because of a wrong forecast can lose a season's income. Our plan is to retest with current prices from F2M's own trades and add outside drivers such as rainfall and fuel, which the test did not include.

**12. Who is on the team?**
[team names and roles to fill: who built what, who knows farming, who will run the pilot.]

### Harder questions to be ready for

- **Why would a buyer pay before seeing the goods?** We do not know yet. It is the first thing the pilot must ask buyers ([docs/OVERVIEW.md](../OVERVIEW.md) section 18, weak point 18).
- **Who covers the 30% advance if a sale fails after grading?** No rule yet. It must be decided before real money ([docs/OVERVIEW.md](../OVERVIEW.md) section 18, weak point 14).
- **Can you charge with non-commercial models?** No. The speech Space's translation and Hausa speech models are CC BY-NC 4.0 and must be replaced before any fee ([docs/research/language-technology.md](../research/language-technology.md)).
