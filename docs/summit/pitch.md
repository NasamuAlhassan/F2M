# F2M pitch: script, live demo and judges' questions

For the showcase: a 10 to 15 minute pitch with a working demo and a technical deep-dive, then 5 to 10 minutes of questions ([rules](https://ghanaaisummit.com/research)). This script runs about **11 minutes**, which leaves a minute of slack before 12.

Rules for the speaker:

- Say "made-up people, no real money" early, and never let a simulated figure sound real.
- Every number on a slide carries its source in small type at the bottom.
- The **Simulation** bar ("Simulation · made-up people, no real money") stays visible on every screen we show.
- Never call the price guide AI. It is F2M rules: a range worked out from recorded prices.

## Timing at a glance

| # | Slide | Starts | Length |
|---|---|---|---|
| 1 | A farmer with a basic phone | 0:00 | 0:40 |
| 2 | The problem | 0:40 | 1:00 |
| 3 | What F2M is, and why now | 1:40 | 0:50 |
| 4 | Live demo: list, offer, accept, hold | 2:30 | 1:50 |
| 5 | The AI, and what it is not (the sale finishes here) | 4:20 | 2:00 |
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
> Often she sells at the farm gate, to whichever trader comes.
> F2M lets her sell from that basic phone, to a buyer whose money is already held.
> In a few minutes you will see it work, live.

---

## Slide 2 · The problem (0:40 to 1:40)

**On screen:** three big numbers, one line each.

| Number | Line | Source (small type) |
|---|---|---|
| 37.1% | of Ghana's 13.3 million workers are in agriculture (2025) | [GSS via BusinessGhana, 2026](https://www.businessghana.com/site/news/business/360580/Agriculture-remains-Ghana-s-largest-employer-despite-lower-GDP-share) |
| GH¢200M | given to the state buffer stock company (NAFCO) to buy a maize and rice glut, after a "sharp decline in farmgate prices" (2026) | [Citi, 2026](https://www.citinewsroom.com/2026/07/ato-forson-government-mobilising-funds-to-tackle-maize-and-rice-glut/) |
| 57.3% | of people 15+ in Savannah own no smartphone (50.7% in Northern) | [GSS via MyJoy, 2023](https://www.myjoyonline.com/almost-5-million-persons-above-15-years-do-not-own-smartphone-in-ghana/) |

Under them, smaller: "Uganda's Kudu trial: 26% of farm households posted an offer. Under 2% traded." ([Yale, 2024](https://egc.yale.edu/sites/default/files/2024-12/Kudu_paper.pdf))

**Say:**
> Agriculture employs more than a third of Ghana's workers.
> Last year the crop was there. The government had to find 200 million cedis to buy surplus maize and rice, because farm-gate prices fell.
> And most apps miss the north. More than half of people over 15 in Savannah and Northern own no smartphone.
> One more lesson, from Uganda. A trading platform got a quarter of farm households to post an offer. Under two percent sold anything.
> So posting is easy. Closing the sale is the hard part. We count completed sales, not sign-ups.

---

## Slide 3 · What F2M is, and why now (1:40 to 2:30)

**On screen:** one sale in three pictures.

1. **List** on any phone: menu, voice call or web.
2. **Agree and hold:** the buyer's money is held before anything moves.
3. **Deliver and get paid:** 30% at grading, the rest on receipt.

Footer: "Why now: at the launch of Ghana's National AI Strategy (April 2026), the demo answered in Twi, Ga, Dagbani, Ewe and Gonja ([Graphic, 2026](https://www.graphic.com.gh/news/general-news/ghana-news-president-unveils-270m-national-ai-strategy-250m-computing-centre-20m-implementation-fund-earmarked-to-create-africas-ai-hub.html)). 26.7 million active mobile money accounts, December 2025 ([BoG via MyJoy, 2026](https://www.myjoyonline.com/mobile-money-transactions-surge-to-record-gh%c2%a2518bn-in-december-2025-bog/))."

**Say:**
> F2M is a marketplace where the farmer with the smallest phone gets the same seat as the buyer at a desk.
> She lists. A buyer agrees a price, and the buyer's money is held first. She gets 30% when the produce is graded and the rest when the buyer confirms.
> Mobile money is common now, and Ghana's AI strategy was launched with a demo that answered in Ghanaian languages. That is why now.
> One honest point before the demo: F2M has no real users yet. What you will see runs on made-up people and no real money. The Simulation bar on every screen says so.

---

## Slide 4 · Live demo: list, offer, accept, hold (2:30 to 4:20)

**On screen:** the stage view, `/demo/stage`, full screen. Left half: the farmer's Demo phone. Right half: the buyer's pages, as a guest buyer made after the reset (**Look around as a buyer**). The caption on top follows the sale, "1 · Farmer lists by phone" to "6 · Delivered and paid: every step on the deal page". Stage pages refresh every 2 seconds. The Demo phone's ringer is off on stage; its **Ringer** button is at the top. The presenter panel (`/demo/panel`) is on the operator's phone, off the projector.

**Say (10 s intro):**
> Here is one sale, live. On the left, the farmer's basic phone: a real phone menu running on our server. Only the telephone network is simulated. On the right, a buyer on the web.

| Time | Caption | Do | Say | If it fails |
|---|---|---|---|---|
| 0:00 to 0:20 | 1 · Farmer lists by phone | Left half, SIM of Kofi Boateng Asare, Techiman, +233 60 555 1005 (the small demo world has no northern maize farmer; his phone speaks English): dial the menu, choose Sell, pick maize, enter 20 bags and the price, confirm | "No internet, no smartphone. Twenty bags of maize, listed in a few key presses." | Menu slow: press once more and keep talking. Network down: clip A. |
| 0:20 to 0:40 | 2 · Buyer finds it in the market, then 3 · Buyer makes an offer | Right half, Market: open her maize listing. **Make an offer**, then **Send offer** | "On the web, the buyer sees her listing within seconds and makes an offer." | Listing not there: wait one refresh. |
| 0:40 to 0:55 | 4 · Farmer accepts on the phone | Left half, **Messages**: the offer arrives as an SMS. The offer's call is held silently (the ringer is off): the phone shows only a small "Missed call" line. Open the menu, **My offers**. The demo feed mill's offer is there too, every time: it comes within a second of the listing. Pick the guest buyer's offer, accept with 1 | "A feed mill's standing request bid too. She picks, and accepts with one key. The buyer's mobile money is asked for the amount and held. Mock money today." | SMS late: **Run sweep now** on the panel. Feed mill's offer accepted by mistake: the guest's deal will not open. List again and repeat 2 to 4, or clip D. |
| 0:55 to 1:30 | (stays on 4) | Right half: open the deal page (`/deals/...`). Show the next step, the money held, and the **AI at work** strip | "One page for buyer, farmer and driver: who acts next, and where the money is. The AI at work strip marks every step AI, F2M rules or Person, and who decided. So far, people made every choice. We finish this sale on the next slide, with the photo." | Stage stuck: **Start over** on the stage, or clip D. |

**Say (10 s wrap):**
> List, offer, accept, hold. Every step is one database transaction, and the books must end at zero.

**Whole-demo fallback:** if the site is down, play the full recorded run (clip D) from the laptop, offline, and say "this is a recording from [date of recording]". If only the stage view fails, use separate tabs: the Demo phone (`/phone?as=farmer`) and the buyer's Market.

---

## Slide 5 · The AI, and what it is not (4:20 to 6:20)

**On screen:** four tiles, with the line "It suggests. A person decides." Three tiles carry the AI mark. The fourth is marked **F2M rules**.

| Tile | What it does | Guard |
|---|---|---|
| Grades a photo (AI) | A vision model scores up to 3 photos against a crop checklist and gives reasons | Every grade names its model. No model: the button says "stand-in grader" and the grade shows amber, "not read from the photo". A farmer's dispute goes to an independent inspector, whose grade is final |
| Reads a buyer's request (AI) | Rules first, AI fills gaps | Each part says "F2M rules" or "AI suggestion"; the buyer posts |
| Speaks your language (AI) | Twi, Ewe, Dagbani, Hausa, Kusaal through our open-model speech Space | Read back; live only on the farmer's 1; keypad after two misses. Measured on WaxalNLP: Dagbani 34% word errors (held out) |
| Price guide (F2M rules) | A range worked out from recorded prices, tested on WFP Ghana prices | Labelled an estimate; no forecast unless one passes a skill test |

Small type: "The price guide, matching, alerts and advice are fixed rules, not AI."

**Say (15 s):**
> Three narrow AI jobs. In each one the AI suggests and a person decides.
> And we say where the AI stops. Prices, matching, alerts and advice are plain rules, labelled that way.

**Live beat: the request box (20 s)**

| Do | Say | If it fails |
|---|---|---|
| Right half, `/orders`, Post a request. Tap **Try an example** or type **2 tonnes of maize near Tamale by Friday**, then **Fill the form for me**. Parts fill, each marked "F2M rules" or "AI suggestion" | "Rules read the sentence first. The AI fills only what the rules missed, and each part says which one read it. The buyer checks, then posts." | AI slow or off: the rules still fill their parts and the box says "AI did not answer. Fill in the rest below." Network down: clip B. |

If there is time, post it and open **Why this farmer** on a matched listing: five bars and the price gap, captioned "F2M matching rules". Say: "Matching is not AI. Five fixed rules, and the card says so."

**Live beat: grading finishes the sale (45 s)**

| Do | Say | If it fails |
|---|---|---|
| Right half, back on the live order's deal page: **Open the full record**, **Confirm goods collected**, **Add a photo** (the maize photo; credit on screen: "Photo: Rahimatu03, CC BY-SA 4.0, via Wikimedia Commons"), **Check quality with AI**. Show the grade, the reasons and the model's name. Then the operator presses **Skip ahead** on this order in the panel. It is a required step: the farmer has 10 minutes to question the grade, and the buyer's next button waits for that. Then **I have received the goods** | "Here the buyer collects it; a driver can too. The grade names the model that read the photo, with a reason for each point. The farmer now gets her 30%. A lower grade never changes the agreed price; only a reject refunds the buyer, and an AI's reject waits for the farmer to ask for an inspector first." While skipping: "She has ten minutes to question the grade. We skip ahead." Then: "Goods received. The rest goes to the farmer, and the money held is back at zero." | Model slow: if the stage photo was graded after the reset, its reading comes back, named and marked "same photos, read" with the time. Button says **Check quality (stand-in grader)**, or the grade is amber: say "This is the honest failure. It tells you it did not read the photo, and real money would refuse it." The stand-in never rejects, so the sale goes on. **I have received the goods** still missing after **Skip ahead**: **Run sweep now**, else clip C. Network down: clip E. |

**Live beat: voice (30 s, skip if short of time)**

| Do | Say | If it fails |
|---|---|---|
| Left half, **Call the voice line**, choose to sell, say in English: "I have ten bags of maize, ready next week". Let it read back. Press 1 | "It reads back what it heard. Nothing goes live until she presses 1. English is strongest today. The local languages run, and we have not measured them yet. A test on Google's WaxalNLP recordings is ready to run." | Warm-up light gold or red, or no answer in 20 seconds: hang up and list on the keypad. Say: "After two misses the call moves to keys anyway. That is the design." |

**Say (10 s), showing a crop on `/prices`:**
> Prices show confirmed reports, the published record with its date, and our estimate, kept apart. The demo world's made-up reports are marked Practice. And no forecast. The next slide says why.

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
- F2M's range held next month's price: 77% of national months, 47% of market months (held-out). A range from recorded prices, not a forecast
- One command reproduces it on the public WFP file: deterministic, 15 seconds, no network

Source (small type): [docs/research/price-forecast-evaluation.md](../research/price-forecast-evaluation.md).

**Say:**
> The challenge asks for a Ghanaian dataset. Ours is WFP's Ghana food prices, collected by the Ministry of Food and Agriculture: 39,000 rows, 2006 to 2023.
> We asked one question. Can any forecast beat "same as last month" on prices it has not seen?
> We wrote the rules down and committed them before we scored the test year. We tested seven methods, our own among them, rolling forward month by month. We held out the last twelve months. We used scaled errors, a Diebold-Mariano test for each method, and a Holm correction for testing many things at once. A unit test checks that no method can peek at the future.
> The answer was no. Nothing beat "same as last month". Our own seasonal outlook was 29% worse.
> It was a hard year. Maize rose 60%, local rice and cassava more than 90%.
> So we did not ship a forecast. F2M shows the latest confirmed price and a range. That range held next month's price in 77% of national months, and in under half of single markets. Any outlook stays hidden until it passes a skill test.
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

Small type: "Arithmetic from published prices, checked August 2026, not measured. Hosting and AI are small next to payments: an August 2026 estimate put them at about $7 and $0.60 a month for 1,000 sales, on earlier hosting. Today's free plans are not for commercial use. Sources: [docs/OVERVIEW.md](../OVERVIEW.md) section 19, [docs/COSTS.md](../COSTS.md), [docs/HOSTING.md](../HOSTING.md)."

Strip along the bottom: **Real:** website, server, database, matching, ledger, speech Space, photo model, request reader. **Simulated:** payments, SMS, calls, all people. **Tests:** 1,652 passing on 1 January 2027 ([docs/plans/summit.md](../plans/summit.md)) [to confirm: count after the latest run].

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
| Esoko | Sold price SMS and a call centre, mostly to donor programmes; stopped stand-alone price products in 2016 | [ICTworks, 2018](https://ictworks.org/esoko-agricultural-market-prices-failures) |
| Farmerline | Inputs on credit, buyer links through agents | [2022](https://www.foodbusinessmea.com/farmerline-secures-us12-9m-investment-to-scale-its-technology-aimed-to-drive-agribusiness/) |
| AgroCenta | Agents collected grain for industrial buyers at a 30% margin (its 2019 model) | [IFPRI, 2025](https://cgspace.cgiar.org/server/api/core/bitstreams/9c80182c-e980-45b4-ad47-c86d8b8cce2b/content) |
| TROTRO Tractor | Tractor booking, 10% commission | [2022](https://agrifocusafrica.com/2022/08/14/the-business-model-of-ghanas-trotro-tractor/) |
| GCX | Regulated exchange, warehouses, bulk graded lots | [GBC, 2026](https://www.gbcghanaonline.com/?p=411161) |
| **F2M** | Carries one sale from any phone to payment | |

**Say:**
> The buyer pays a small fee on top. The farmer keeps her full price. Today the fee is zero, and we have not tested a fee with any buyer yet.
> Others sell information or inputs, or take a margin of up to 30%. F2M carries the sale itself through to payment, from any phone.
> They have field agents and capital. We have neither yet. GCX and TROTRO Tractor look more like partners than rivals.
> And one lesson from Kenya: Twiga raised about 185 million dollars, owned its fleet and warehouses, and went into administration. We own no trucks, no stock and no warehouses.

Small type for Twiga: [Condia, 2026](https://thecondia.com/twiga-foods-administration-kenya/) (funding, administration); [AgFunder News, 2026](https://agfundernews.com/twigas-demise-underscores-the-need-for-new-financing-models-in-african-agrifoodtech) (fleet and warehouses).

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
None. Nobody outside the project has used F2M. The demo runs on made-up people: 40 farmers, 6 buyers and 8 drivers in the full demo world, and a smaller set after a reset ([docs/plans/summit.md](../plans/summit.md)). The public `/impact` page shows that world's numbers under "Simulated data". Our next step is the pilot, and success there means settled sales, not sign-ups.

**2. How accurate is the AI?**
Speech is measured; grading is not. On Google's WaxalNLP test recordings the Dagbani model, which never heard them, gets about one word in three wrong and one letter in nine: 33.9% word error rate, 11.0% character error rate. Akan and Ewe score 33.9% and 32.4%, but their training split was not recorded, so we do not claim those as clean tests. The price guide is rules, not AI: no forecast beat "same as last month" on WFP's Ghana prices, so we show none, and our range held next month's price in 77% of national months and 47% of market months. Next is farm calls on real phones, recorded with consent. Grading needs a labelled Ghanaian photo set, which we do not have yet.

**3. How will you make money?**
A buyer-paid fee of about 3 to 5% on top of the agreed price, and a small margin on transport jobs. Today the fee is zero. We have not tested any fee with a buyer ([research notes](../research/summit-business-and-pitch.md) section 4).

**4. What does one transaction cost?**
On a GHS 1,000 sale, about GHS 21 to 23: payment fees of GHS 20.50 to 22.50 and telecom of about GHS 0.52 to 0.72. That is 2.1 to 2.3%, plus GHS 1,245 a month of fixed telecom. Hosting and AI are small next to that: an August 2026 estimate put them at about $7 and $0.60 a month for 1,000 sales. This is arithmetic from published prices, not measured ([docs/OVERVIEW.md](../OVERVIEW.md) section 19, [docs/COSTS.md](../COSTS.md)).

**5. Why not just use WhatsApp?**
WhatsApp needs a smartphone and data. 57.3% of people 15 and over in Savannah and 50.7% in Northern own no smartphone ([GSS via MyJoy, 2023](https://www.myjoyonline.com/almost-5-million-persons-above-15-years-do-not-own-smartphone-in-ghana/)), and rural internet use was 54% against 80% in towns in the 2021 census ([World Bank, 2023](https://blogs.worldbank.org/en/africacan/ten-facts-about-digital-technology-adoption-ghana)). USSD and voice work on any phone. A chat also cannot hold a buyer's money or keep a record that cannot be edited. WhatsApp could become one more door into the same rules later; it is not built.

**6. What about data privacy?**
Phone numbers and e-mail addresses are removed before any text goes to an AI model, and no name or account is attached. The public QR page shows the produce's journey with no names, phone numbers or amounts. People can download their data and ask for deletion. What is not done yet: registration with the Data Protection Commission under Act 843, and a lawyer's review of our notice and terms. Both come before the first real user ([docs/OVERVIEW.md](../OVERVIEW.md) sections 9 and 19).

**7. How does this scale beyond one district?**
The software already covers all 16 regions and 13 crops; regions and crops are data, not code. The first technical limit is the database connection pool (15 connections on the smallest Supabase plan), which a bigger plan fixes ([docs/HOSTING.md](../HOSTING.md)). The real limits are people: buyers who commit, trust in held payments, and checked translations. That is why the pilot is one district first.

**8. Who are your competitors?**
Esoko, Farmerline, AgroCenta, Complete Farmer and GCX in Ghana. They have agents, capital and users, and we have none yet. F2M differs by carrying one sale from any phone through to payment, with a proposed fee far below the 30% margin of AgroCenta's 2019 model. Our desk research found no platform shown to combine local-language voice listing, several farmers filling one order with each one's consent, and a payment record per farmer; that is a gap in what we found, not proof ([docs/research/value-chain-and-competitors.md](../research/value-chain-and-competitors.md)).

**9. What does the AI really do?**
Three narrow things. It grades produce photos, reads a buyer's typed request (and fills gaps in a spoken listing), and hears, translates and speaks five languages used in Ghana. The price guide, matching, alerts and advice are fixed rules, not AI, and the screens say so. The deal page's "AI at work" strip shows which did what on each sale.

**10. What happens when the AI is wrong?**
A person catches it before money moves. A spoken listing goes live only when the farmer presses 1 after hearing it. The buyer checks every part the request reader filled. A farmer who disputes a grade gets an independent inspector, whose grade is final, and either side can ask for an inspector. A lower grade never changes the agreed price; only a reject refunds. An AI's reject does not end the sale on its own: the money stays held while the farmer can ask for an inspector, and the buyer is refunded only if they do not. If no model is available the stand-in grade says so in amber, and real money refuses it. The stand-in never rejects: only a real model or an inspector can refuse produce. The price guide warns and never blocks.

**11. Your forecasts lost. Isn't that a failure?**
The forecast lost; the test did its job. We fixed the rules before we scored the test year, and no method beat "same as last month" in a year when maize rose 60%. So F2M shows no forecast, and its skill gate stays. A farmer who holds stock because of a wrong forecast can lose a season's income. Our plan is to retest on newer published prices, and on F2M's own trades once there are real ones, and to add outside drivers such as rainfall and fuel, which the test did not include.

**12. Who is on the team?**
[team names and roles to fill: who built what, who knows farming, who will run the pilot.]

### Harder questions to be ready for

- **Why would a buyer pay before seeing the goods?** We do not know yet. It is the first thing the pilot must ask buyers ([docs/OVERVIEW.md](../OVERVIEW.md) section 18, weak point 18).
- **Who covers the 30% advance if a sale fails after grading?** No rule yet. It must be decided before real money ([docs/OVERVIEW.md](../OVERVIEW.md) section 18, weak point 14).
- **Can you charge with non-commercial models?** No. The speech Space is labelled CC BY-NC 4.0, and its translation and Hausa speech models are non-commercial. They must be replaced before any fee ([docs/research/language-technology.md](../research/language-technology.md)).
- **Were your speech models trained on the test clips?** Dagbani's model card says train split only. For Akan and Ewe the split was not recorded, so we will report those scores as "may include clips the model has seen" ([eval/asr/README.md](../../eval/asr/README.md)).
