# F2M (Farm to Market): the whole project

Written on 11 December 2026, from the code and documents as they stand on `main` at commit `de18939`. Corrected the same day after outside reviews; the corrections are listed at the end of section 18.

This document says what F2M is, who it is for, what it can do today, how each part works and why it was built that way, when it was built, and what is still not real. It is long because it covers everything. The first three sections are enough for a first read.

**How this was put together.** It was written by an AI coding assistant (Claude), not by a person. Five AI research agents read the code and the project's documents and reported facts with the file each came from. The writing session then checked these against the code and the live site: the counts (tables, endpoints, tests, phrases, lines), the settings and their defaults, the matching weights, the clocks, and what the live site answers. **The research figures in section 2 were copied from the project's own research notes and were not re-read from the original papers for this document.** Re-check each source and its date before using a figure in public; several studies are old, and the notes are desk research. Where something could not be confirmed, this document says so. Nothing here has been tried with real farmers, and the document never claims otherwise.

## Contents

1. [F2M in one page](#1-f2m-in-one-page)
2. [The problem, and why this design](#2-the-problem-and-why-this-design)
3. [Who uses it, and through what](#3-who-uses-it-and-through-what)
4. [One sale from start to finish](#4-one-sale-from-start-to-finish)
5. [Money](#5-money)
6. [Finding each other: listings, requests, matching, offers](#6-finding-each-other-listings-requests-matching-offers)
7. [Groups and combined orders](#7-groups-and-combined-orders)
8. [Transport](#8-transport)
9. [Quality, problems and trust](#9-quality-problems-and-trust)
10. [Prices and advice](#10-prices-and-advice)
11. [The phone menu (USSD)](#11-the-phone-menu-ussd)
12. [Voice calls](#12-voice-calls)
13. [The website](#13-the-website)
14. [Languages](#14-languages)
15. [How it is built](#15-how-it-is-built)
16. [The look](#16-the-look)
17. [When it was built](#17-when-it-was-built)
18. [Audit: what is real, what is simulated, what is weak](#18-audit-what-is-real-what-is-simulated-what-is-weak)
19. [What going live needs](#19-what-going-live-needs)
20. [Decisions waiting for the owner](#20-decisions-waiting-for-the-owner)
21. [How to run it, and where to read more](#21-how-to-run-it-and-where-to-read-more)

---

## 1. F2M in one page

**What it is.** F2M is a marketplace that connects Ghanaian farmers to buyers. It is built so that a farmer with a basic phone, who may not read, can do everything a buyer at a desk can do: list a harvest, answer an offer, agree a price, get paid, and report a problem.

**How people reach it.** Four ways, all running on the same rules and the same records:

| Way in | Who it is for | What it needs |
| --- | --- | --- |
| Phone menu (USSD: the `*123#` kind of menu) | Farmers and drivers on any phone | No internet, no smartphone |
| Voice call (the system calls or is called, and the person presses keys or speaks) | People who do not read | Any phone |
| Text message (SMS) | Receipts and alerts for farmers and drivers | Any phone |
| Website | Buyers, and farmers and drivers with smartphones; staff | A browser |

**What a sale looks like.** A farmer lists a harvest. A buyer finds it, or posts a request and F2M's matching finds suitable listings. They agree a price, on the farmer's phone if need be. The buyer's money is held. The produce is picked up and graded. The farmer gets 30% at grading and the rest when the buyer receives the goods. The price is the agreed one whatever the grade, unless the produce is rejected. A driver can be hired through the same system. Every step is written to a record that cannot be edited afterwards, and a QR code on the goods shows that journey.

**What else it does.** A daily price board that keeps reported prices, published records and F2M's own estimate apart. Seasonal outlooks. Short advice with its source. Price alerts. Farmer groups and orders filled by several farmers. Independent inspectors. Help cases. Ratings. A staff desk for payments, claims, verification and price reports. Six languages (English reviewed; Twi, Ewe, Dagbani, Hausa and Kusaal are machine drafts).

**What state it is in.** It is a working prototype, live at <https://farm-2-market.vercel.app>. The website, database, logins, matching, negotiation, ledger and records are real code that runs. **Payments, text messages and phone calls are simulated**: no money has ever moved, no USSD code or phone number has been applied for, and no farmer has used it. 1,456 automated tests pass. Section 18 lists exactly what is real and what is not.

**Size.** About 71,000 lines of TypeScript (tests not counted), 97 test files, 22 database migrations, about 3,700 phrases per language, 120 commits since 23 August 2026.

---

## 2. The problem, and why this design

### The problem

A Ghanaian farmer often does not know who will buy, at what price, or when. So the harvest is sold at the farm gate for what the first trader offers, or part of it spoils. The buyer has the opposite problem: no way to get a known quantity and quality on a known date, so they pay several layers of middlemen or import. The project's brief (`docs/VISION.md`, section 2) names six problems: finding buyers, small scattered supply, price uncertainty, transport, trust and quality, and digital inclusion.

Evidence collected in `docs/research/value-chain-and-competitors.md` (desk research, 8 December 2026):

- Over half of surveyed Upper East tomato farmers could not sell part of a harvest, against 16% in Greater Accra (IFPRI working paper, 2010; 99 farmers).
- Selling together went with about 62% more revenue, yet only about 19% of 447 northern rice farmers did it (Abdul-Rahaman and Abdulai, 2020; an observational study of the 2015 season, so the 62% is an estimate, not a trial result).
- Price texts from Esoko raised yam prices 8 to 9% and did nothing for other crops (Hildebrandt and others, 2015). Price information alone is not enough.
- The same "sack" of maize weighs 131 kg in Greater Accra and 198 kg in Bono East (Ghana Statistical Service survey, 2026). Units have to be explicit.
- Of 5.5 million adults who cannot read, 60.8% own a mobile phone (2021 census). Mobile money use is 47% rural, 72% urban.
- In Uganda's Kudu trial, 26% of farmer households posted an offer and only about 2% completed a trade (the draft paper says "under 2%"). **Posting was not the bottleneck; closing a sale was.** Registration numbers mean little; completed sales are what count. This cuts against F2M's own build so far, where most of the work has gone into listing (phone menu, voice, six languages) and none into proving that a listing becomes a sale.

The post-harvest loss figures quoted in `docs/PROJECT.md` ("up to 60% of yam…") carry no source there and should not be repeated without one.

### What others have done

| Platform | What it is | The lesson taken |
| --- | --- | --- |
| Farmerline (Ghana) | Inputs on credit, training | "Farmers reached" is not sales completed |
| Esoko (Ghana) | SMS prices and a call centre | Human help in the caller's language works, but nothing carries the farmer from a price to a sale |
| Kudu (Uganda) | Free clearing house | Traders used it; almost no farmers completed a trade. No payment protection, no combining of small lots |
| Twiga (Kenya) | Raised about US$185 million; operating company in administration, August 2026 | Do not own trucks, stock or warehouses |
| AgroCenta (Ghana) | Aggregated for a 30% margin | Do not count registrations; test a fee far below 30% |

The research found no platform shown to combine, for Ghana, listing by voice in local languages, several farmers filling one order with each one's consent, and a payment record per farmer. The document is careful to call that "a gap in what I found, not proof that nobody does it".

### The rules the design follows, and why

| Rule | Why |
| --- | --- |
| **Consent comes first.** Nobody's money or goods move without their own yes. | A wrong sale in a farmer's name is worse than no sale. |
| **The basic phone is a full seat, not a fallback.** Phone menu, voice and web all run on one set of rules. | The farmer with the smallest phone is the main user. |
| **Honest labels.** A sample is called a sample, an estimate an estimate, a machine translation a machine translation. | A made-up price that looks real can cost a farmer a season's income. |
| **Three kinds of price are never merged**: what people reported, what was published, what F2M estimates. | They mean different things and have different ages. |
| **Never guess what someone said.** A spoken listing is read back and published only when the farmer presses 1. | Speech recognition for Akan and Ewe is still wrong about a third of the time. |
| **Every answer that decides money is a key press.** | Keypad beat speech in field studies (74% against 61% of tasks completed; Patel and others, 2009). |
| **Nothing automatic against a person.** Risk flags are questions for staff. Price guidance warns and never blocks. A driver's penalty is lost work, never money. | The system's guesses are untested; a person must decide. |
| **Money stays boring.** Whole pesewas, double-entry books, held money ends at zero. | So the books can always be checked. |
| **Advice never says "sell" or "hold".** | "Hold your produce" is named in the research as the main way advice harms farmers. |
| **Works offline in a demo with no keys.** Every outside service has a stand-in. | So anyone can run and test the whole thing. |
| **Count completed sales, never sign-ups.** | See Kudu and AgroCenta above. |

---

## 3. Who uses it, and through what

There are three trading roles. One phone number holds one role.

| Role | What they do | Phone menu | Voice | Web |
| --- | --- | --- | --- | --- |
| **Farmer** | Lists harvests, answers offers, confirms pickup, agrees or disputes a grade, gets paid | Yes, everything | Yes: list, hear and answer offers, grade, claims | Yes ("Seller desk") |
| **Buyer** | Browses listings, posts requests, makes offers, pays, receives, reports problems | No | No | Yes |
| **Driver** | Accepts pickups, confirms loading and arrival, gets a fee | Yes | No | Yes ("Dispatch board") |

And four appointed roles, none of which is a trading account:

| Role | Appointed by | What they do |
| --- | --- | --- |
| **Reviewer (staff)** | A list of user ids in the server's settings | Record payments, decide claims, verify people, answer help cases, review price reports and risk flags |
| **Inspector** | A reviewer | Checks produce independently and files a report. F2M neither charges for nor pays the inspector. |
| **Price reporter** | A reviewer | Reports market prices by phone menu or web. Nothing is paid or promised for a report. |
| **Group representative** | Is a farmer who starts a group | Invites farmers and puts their listings forward for big orders. Owns nothing. |

**Signing up.** On the web: a Ghana phone number and a password, then a role, name and region. On the phone menu: dial, choose "Register", give a name and region. By voice: an unknown caller can register by answering questions. A number registered on the phone menu and later used to sign in on the web is linked to the same record.

**A known weakness.** Sign-up is open and there is no text-message check that the person owns the number (owner's decision of 8 December 2026). Whoever signs up with a number first gets that number's records. This must change before real users.

---

## 4. One sale from start to finish

This is the central flow. In the code a listing is a `lot`, a buyer's request is a `demand`, and an agreed sale is a `contract`.

### The steps

| # | What happens | Who does it | State of the order afterwards |
| --- | --- | --- | --- |
| 1 | Farmer lists a harvest: crop, unit, quantity, quality (A, B or C), ready date, optional asking price, optional photos | Farmer (menu, voice or web) | Listing is open |
| 2 | Buyer makes an offer on a listing, or posts a request and F2M bids for them on matching listings | Buyer / F2M | Offer waiting |
| 3 | Farmer accepts, counters or rejects. Counter-offers can go back and forth. | Farmer and buyer | `ACCEPTED` once both agree |
| 4 | Buyer pays. The money is held, not sent to the farmer. | Buyer | `FUNDS_HELD` |
| 5 | (Optional) Buyer asks for a driver; the nearest suitable driver is offered the job | Buyer, driver | Order unchanged; a transport job runs beside it |
| 6 | Pickup is confirmed | Farmer, buyer or driver | `PICKUP_CONFIRMED` |
| 7 | Produce is graded from pickup photos (or by an inspector). A grade below the listed one does not change the price; only "reject" does, by refunding the buyer (an AI's reject first waits through the farmer's window). | Buyer triggers; a grader or inspector decides | `GRADED`. **Farmer is sent 30%.** |
| 8 | Farmer may dispute the grade within 10 minutes. An independent inspector then grades it, and their grade is final (D-070) | Farmer, then an inspector | `DISPUTED`, then back to `GRADED` |
| 9 | Goods are delivered | Driver or buyer | `DELIVERED` |
| 10 | Buyer confirms receipt, or says nothing for 24 hours (then it confirms itself) | Buyer | `RECEIVED` |
| 11 | The rest of the money goes to the farmer; the driver's fee is released; books close at zero | F2M | `SETTLED` |

### What can go differently

| Situation | What happens |
| --- | --- |
| Buyer's payment fails | One retry with a fresh reference; then the order is cancelled (`FUNDING_FAILED` → `CANCELLED`) |
| Nobody picks up in time | 24 hours after the pickup window, the buyer is refunded and the listing reopens (`CANCELLED_REFUNDED`) |
| Grade is "reject" | From an inspector: the buyer is refunded at once. From the AI: the money stays held through the farmer's grade window (10 minutes). The farmer can ask for an inspector, whose grade decides. If they do not, the buyer is refunded when the window closes (D-069). |
| Buyer reports a problem on arrival (short weight, quality, damage, late, not delivered) | `CLAIMED`. The buyer proposes a deduction. The farmer has 24 hours to accept or refuse. If refused or unanswered, the undisputed part is paid and a reviewer decides the rest. |
| A step is pressed twice, or two people act at once | The second one gets "this already changed" and nothing is done twice |

### Why it is shaped this way

- **Money is held before the produce moves** so the farmer knows the buyer can pay.
- **30% at grading** so the farmer has cash before delivery finishes. An advance already sent is never pulled back. The cost of that rule: if the inspector then rejects the produce after a dispute, or the goods never arrive, the buyer's refund is short by the 30% already sent, and nothing in the code or the documents says who covers it (section 18, weak point 14).
- **Receipt confirms itself after 24 hours** so a silent buyer cannot strand a farmer's money.
- **Each step is one database transaction** that changes the state, moves the money and writes the record together, or does none of them.
- **Every step is appended to the listing's record** (about 40 kinds of event). The record is never edited. The public QR page (`/t/<listing>`) shows the journey without names, phone numbers or amounts. It is called an "append-only record", never "blockchain".

Files: `packages/core/src/state/contractMachine.ts`, `packages/core/src/domain/offers.ts`, `paymentFlow.ts`, `gradingFlow.ts`, `settlement.ts`, `trace.ts`.

---

## 5. Money

All amounts are whole pesewas (1 cedi = 100 pesewas), so there are no rounding surprises.

### The books

Every movement is a double-entry journal that must sum to zero (`packages/core/src/domain/ledger.ts`). There is one held-money account per order and one per transport job, a payable account per farmer and per driver, a refunds account per buyer, and a fee account. When an order settles, its held-money account is back at zero. The offline demo fails unless that is true.

### The figures

| Item | Rule | Setting |
| --- | --- | --- |
| What the buyer pays | The agreed total, plus the service fee | |
| Service fee | A percentage of the total, charged to the buyer on top. The farmer keeps her full price. **Currently 0.** Allowed range 0 to 20. A cancelled order earns no fee. | `PLATFORM_FEE_PERCENT` |
| Farmer's advance | 30% of the total, sent at grading for any grade except reject | `FARMER_ADVANCE_PERCENT` |
| Farmer's balance | The rest, less any agreed deduction, on receipt | |
| Transport fee | A base fee plus a rate per kilometre for the cheapest vehicle that fits. Paid by the buyer, collected when a driver accepts, and released to the driver when the buyer confirms receipt (or stays silent for 24 hours), not at the moment of arrival. A "not delivered" or "damaged" claim holds it for a reviewer. | Rate card in the seed data |
| Refund | What was held, less what the farmer was already paid. After the 30% advance, a full refund is no longer possible. | |

Transport rate card (seed data): tricycle up to 400 kg, GHS 20 plus GHS 2.50 a km; van up to 1,500 kg, GHS 40 plus GHS 4 a km; light truck up to 5,000 kg, GHS 80 plus GHS 6 a km.

### The clocks

| Clock | Length |
| --- | --- |
| Farmer's time to dispute a grade | 10 minutes |
| Buyer's time to confirm receipt or report a problem | 24 hours, then it confirms itself |
| Farmer's time to answer a claim | 24 hours |
| Grace after a missed pickup window before refund | 24 hours |
| Manual payment due (pilot mode) | 48 hours |
| Listing lifetime | 30 days after the listing is made, with a warning text 2 days before. Any edit renews it. A fix of 11 December, not yet deployed, counts the 30 days from the ready date when that is later. |
| Offer lifetime | Depends on the crop: 2 hours for tomatoes, 24 hours for grains (see section 6) |

### How money actually moves today

It does not. There are two payment modes in the code:

- **`mock`** (the default, and what the hosted site runs): a stand-in that "pays" after two seconds. No money exists.
- **`manual`** (for a pilot): the buyer sends mobile money to an F2M number with a reference such as `F2M-3FA9C1`. A reviewer reads the statement and records the payment. F2M then sends the advance, balance and driver fee by hand and records each. Refunds are listed and sent by hand.

There is no licensed payment provider in the code. `docs/COSTS.md` recommends Paystack for a pilot and warns that holding buyers' money with discretion over its release may itself need a licence; that is a question for the Bank of Ghana and a lawyer.

---

## 6. Finding each other: listings, requests, matching, offers

### Crops, units and regions

Thirteen crops, each with a "clock" that sets how fast things must move:

| Crop | Kind | Offer lifetime | Distance that halves interest | Buyer's window, at most |
| --- | --- | --- | --- | --- |
| Maize, rice, groundnut, millet, sorghum, cowpea, soybean | Storable | 24 hours | 300 km | 60 days |
| Yam | Storable | 12 hours | 200 km | 30 days |
| Onion | Perishable | 12 hours | 100 km | 7 days |
| Plantain | Perishable | 4 hours | 80 km | 3 days |
| Cassava | Perishable | 4 hours | 80 km | 2 days |
| Tomato, pepper | Perishable | 2 hours | 50 km | 2 days |

Units are per crop and include the informal ones people actually use, each with its weight (for example a maize olonka at 2.5 kg, a tomato crate at 52 kg, a plantain bunch at 12 kg). All 16 regions of Ghana are in the data. Distances are straight-line, not road distances.

### Listings

A listing gets a short code such as `FTM-7Q2K`. The letters 0, O, 1, I and L are left out because codes are read aloud and shown on small screens. A storable crop can be listed with a ready date up to 180 days ahead; a perishable one only a day ahead. On the live site such a listing still lapses 30 days after it is made unless the farmer edits it. A fix written on 11 December, not yet deployed, counts the 30 days from the ready date. Sending the same listing twice (a lost reply, a double tap) creates one listing.

### Requests

A buyer states the crop, quantity, lowest grade they will take, price, and delivery window. The window cannot be longer than the crop allows, or start further away than that.

### Matching

When a listing or a request arrives, matching runs (`packages/core/src/domain/matching.ts`).

**It first rules out** listings of another crop, closed or lapsed listings, listings not ready in the buyer's window, and listings below the buyer's lowest grade.

**It then scores** what is left:

| What is scored | Storable crops | Perishable crops |
| --- | --- | --- |
| How well the quantity fits | 25% | 20% |
| Distance | 15% | 35% |
| Quality | 15% | 10% |
| Timing | 15% | 15% |
| Farmer's record of completed sales | 30% | 20% |

Distance matters more than twice as much for perishables, because a tomato does not survive a long road.

**It then acts** by placing an offer on the listing at the buyer's price, on the buyer's behalf. The farmer still has to say yes.

**Each match is labelled** "Exact match" or "Partial match" (`matchFit.ts`). A partial match lists what is off: price, quantity, grade, distance, ready date or unit, each in a sentence ("236 km away, beyond the 200 km this crop usually travels"). A listing asking more than 35% above the buyer's price is hidden from the buyer's list of matches, yet matching still places a bid on it at the buyer's price. Whether it should stop bidding there is an open decision (section 20). The code marks these thresholds as judgment calls that have not been measured.

### Offers and negotiation

Every offer is a thread between one buyer and one farmer about one listing: offer, counter, accept, reject, withdraw, or lapse. Whoever's turn it is answers; the other can withdraw. Each counter restarts the clock. An offer reserves nothing, so if two buyers bid, the first acceptance wins.

When an offer arrives, the farmer gets a text and a voice call. She can answer on the phone menu, on the call, or on the web. The call reads the offer out and takes 1 to accept, 2 to reject, 3 to counter.

On acceptance, one transaction creates the order with the agreed total, reduces the listing's quantity, and closes other bids if the listing is sold out.

### Alerts

Rules, not AI (`alerts.ts`). A new listing is announced to buyers who watch that crop, have an open request, or bought it in the last six months, nearest first, at most 8 people. A new request is texted to farmers who grew that crop in the last year and have nothing listed, at most 2 alert texts per farmer per day. People can set a price line ("tell me when maize passes GHS 6 a kilo"); it fires only when the estimate is reasonably confident. Every alert says why it reached you and says "F2M's estimate", never "the market".

---

## 7. Groups and combined orders

**The need.** One farmer's five bags will not fill a buyer's order for fifty. Selling together earns more, but farmers rarely do it.

**Groups** (`groups.ts`, `docs/specs/groups.md`). A farmer can start a group (cooperative, farmer group, association, or agent) and invite others by phone number. The rule is "a group owns nothing": the representative can put a member's listing forward for an order, but only that member can say yes, and the money goes to that member. Limits: 3 groups per representative, 30 invitations a day. A reviewer can mark a group verified. Members can answer invitations on the phone menu; running a group is web-only.

**Combined orders** (`combined.ts`). A buyer can post a request that several farmers fill together. A farmer's yes holds her part but sells nothing yet. The request waits on her for up to 72 hours, and never past the end of the buyer's delivery window, so for tomato, pepper and cassava (windows of 2 days at most) it is shorter. When enough parts are in, the buyer confirms, and all parts become orders in one step, or none do. Each part has its own held money and its own payout. If the buyer does not pay every part in time, the paid parts are refunded. Pickup is refused while any part is unpaid. A farmer is never marked down for a combined order that fell short.

**Pooling small lots.** Separately, a buyer can pick small listings of one crop on the marketplace to fill a chosen vehicle, and one offer goes to each farmer.

**Not built for groups:** running a group on the phone menu, more than one representative, a commission, a shared truck, one payment for the whole order.

---

## 8. Transport

A buyer can ask for a driver once the money for the goods is held (`logistics.ts`).

1. **Quote.** The cheapest vehicle class that fits the load, base fee plus distance.
2. **Dispatch.** Drivers are tried one at a time, nearest first. Each has 10 minutes to accept. Only drivers with the right vehicle, on duty, not busy, not paused, and covering that region are asked.
3. **Fee held.** The buyer's transport fee is collected when a driver accepts.
4. **Steps.** At the farm → goods loaded → set off → arrived. The driver's "loaded" also confirms the order's pickup.
5. **Paid on receipt.** The fee is released when the buyer confirms receipt or 24 hours pass, not when the driver presses "arrived".

Other rules:

- A buyer can hire a particular driver directly. A farmer can suggest her own transport, which the buyer must approve.
- **A driver can give a job back.** That costs one strike point; not showing up costs two. Two points in 30 days pauses new job offers for a week. A reviewer can forgive a strike. The penalty is lost work, never money.
- **A driver who does not show** is warned at three-quarters of the pickup time and replaced after that.
- **Location.** The driver chooses to share location, only between loading and arrival. Only the latest position is kept. The farm's exact landmark goes to the driver alone; buyer and farmer see distance. The pickup point shown to drivers before they accept is blurred to about 1 km.
- **Map.** The staff desk and the delivery view use OpenStreetMap data through OpenFreeMap, which needs no key or payment.

Drivers in the hosted site are simulated; no real driver has used it.

---

## 9. Quality, problems and trust

| Feature | How it works | Limits |
| --- | --- | --- |
| **Grades** | A, B, C or reject. The buyer uploads pickup photos and a grader reads them. A dispute goes to an inspector, whose grade is final. | The default grader is a stand-in that does not read the photo. A real vision model (Qwen on Groq) can be switched on; its accuracy has not been measured. |
| **Inspectors** | Either party can ask for an independent inspector. The report separates "judged by eye" from "measured" (scale, moisture meter). If asked before grading, the inspector's finding is the grade. | No real inspector has been appointed. |
| **Claims** | See section 4. `not delivered` and `damaged` also hold the driver's fee for review. | |
| **Help cases** | Anyone can report a problem in six categories and gets a reference such as `F2M-C-7KQ4M`. A case never moves money by itself. Overdue after 48 hours. Farmers can ask for a person to call them back. | There is nobody staffing this yet. |
| **Ratings** | 1 to 5 stars, once per person per completed sale. No average is shown until someone has three ratings. Ratings cannot be changed. | |
| **Verification** | Three levels: unverified, partly verified, verified. Five checks (phone, identity, mobile-money name, location, references). "Verified" needs identity and mobile-money name. Set by a reviewer. The badge's tooltip says what the checks do not guarantee. | What "verified" should rest on is an open decision. |
| **Risk flags** | Fourteen rules that look for odd patterns: a price far from others, the same produce listed twice, repeated non-payment, one payout number across several accounts, and so on. A flag is a question for a reviewer. It changes nothing, and the flagged person never sees it. | **Running in trial ("shadow") mode**: flags are stored but hidden from the normal staff list, because the privacy notice does not yet mention them. Every threshold is an untested first guess. |
| **Privacy** | A notice people agree to, a download of their own data, and a deletion request that a reviewer completes. Deletion keeps orders, payments and claims as financial records and replaces the name with "Deleted account". Call recordings are removed. | The notice and terms are drafts no lawyer has reviewed. Registration with the Data Protection Commission has not been done. |

---

## 10. Prices and advice

### Where prices come from

Every price the system learns is one row tagged with its kind, and each kind has a fixed trust weight (`priceIntel.ts`):

| Kind | Weight | Where it comes from |
| --- | --- | --- |
| A completed deal | 1.0 | F2M's own orders |
| A market price | 0.8 | Reporters, and imported history |
| A farmer's asking price | 0.5 | Listings |
| A buyer's offer or request | 0.35 | Offers and requests |
| Reference | 0.15 | Published records, and seed placeholders |

Published sources:

- **Ministry of Food and Agriculture, SRID** price file. About 10,800 rows, April to October 2025. It states no licence and no unit. The owner decided to show it with credit to the ministry; written permission is a later improvement.
- **World Food Programme, via the Humanitarian Data Exchange.** 2006 to July 2023, about 16 markets, open licence. Used for seasons and history, never as today's price.

The server fetches each source at most once every 20 hours, one source per pass, only from named addresses. This fetch was fixed overnight on 10 December after a live test showed it had never worked against the real sites. It has not yet run from the hosted server.

**The honest position** (`docs/research/intelligence-prices.md`): there is no free, licensed, current price feed for Ghana. "Today's price" can only come from F2M's own deals and its own reporters.

### Price reporters

Only people staff have appointed can report. A report must be for the last 3 days, one per crop and market per day, at most 40 a day. Each report is compared with the last 90 days: more than 1.6 times off, it is held for a reviewer; more than 3 times off, it is rejected. A new reporter's reports count for a quarter and rise to full weight over two weeks. Nothing is paid for a report.

### The price board

The board (`priceBoard.ts`, the Prices page) shows three lines for each crop and never merges them:

1. **Reported.** What F2M's own evidence says for the last few days (4 days for perishables, 10 for others). It is shown as a **confirmed price** only when at least 3 different people support it, with at least one real deal or report among them. With 2 people it shows a range and the words "Few reports". Asking prices and offers alone can never make a headline. No one person can carry more than a quarter of the weight when four or more people support a price; with exactly three, each counts for a third. Accounts sharing a phone count as one, and a "deal" between them is ignored.
2. **Published record.** The newest figure from the ministry or WFP, with its credit and date, marked "Old" when past 14 days (perishables) or 30 days.
3. **F2M estimate.** A weighted middle value of the last 180 days of evidence, newer and nearer evidence counting more, with a confidence of high, medium or low.

A rise or fall arrow is shown only when both today and yesterday are confirmed. When a region has nothing, the nearest region with data is shown, labelled as another place with its distance.

**Samples never look real.** Seed placeholder prices are excluded from the board and labelled "Sample only" wherever they appear. In the local simulation every figure is labelled "practice figure, not a real price".

### "Is this price fair?"

When a farmer sets a price or a buyer makes an offer, the system says whether it is inside, below or above recent prices. It warns and never blocks.

### Outlooks

The first seasonal forecast failed its own test: it was off by 18%, against 17% for simply saying "same as last month", and it called the direction right 29 times in 57, a coin toss (`docs/PILOT.md`). So the rule now is:

- **Always shown** (given 5 years of history): a description. "Usually lowest in October, highest in June."
- **A forward range is shown only if** the method beat three simple guesses by at least 10% in 24 or more past tests, the published data is under 92 days old, and a current price exists.
- **Otherwise** it says why not, in words: "no better than saying prices stay the same, so we do not predict".

With today's data, every price outlook reads as "data too old", so no forward range is shown anywhere. Supply and demand are reported from F2M's own listings and requests, only when enough different people are behind the number.

### Advice

Thirteen rules, each a small data file with conditions, a sentence, and a source (`packages/core/src/advice`). No AI model writes or picks advice. Examples: dry maize before storing; use airtight bags; perishables lose value with each day; prices are usually lowest at harvest.

- Every card carries its source and the standing line **"Based on published research. Not yet reviewed by a Ghanaian agronomist."**
- Advice never tells anyone to sell, hold, accept or counter.
- No moisture percentage is given, because the sources disagree.
- People can mark a card useful, not useful, or wrong. Staff see the counts and can pull a rule.
- All rules expire on 30 June 2027, to force the sources to be read again.

Four rules rest on search summaries of their sources, not the full papers.

### AI assistance

Off by default. When switched on (an open model at Groq), it does four narrow things: fills gaps in a spoken listing (never the crop or quality, and only numbers the person actually said), reads a buyer's typed request into the form, gives an advisory check of a listing photo, and helps staff sort cases. Phone numbers are removed before anything is sent. If it fails, the rules carry on without it. **Prices, matching, alerts, advice and risk flags use no AI model.**

---

## 11. The phone menu (USSD)

USSD is the menu system behind codes like `*170#`. It works on every phone with no internet. The code `*384*7247#` is a placeholder; no real code has been applied for. The website shows it only on the demo phone's screen, labelled "(demo)"; the landing and sign-in pages say there is no dial code yet. Texts the server sends name it (`USSD_SHORTCODE`) only while the simulator is on, where the demo phone shows them; with the simulator off and no real code set, the dial line is left out. Calls say a whole sentence without the code in its place (`dialLine`, the `<key>NoCode` voice lines).

The server speaks the format of Africa's Talking, a telecom gateway. Each screen must fit **182 characters**, and a test checks every screen in all six languages. Four machine-drafted screens are still too long (Hausa home, Kusaal claim, the group invitation in Dagbani and Hausa).

### What a farmer sees

```text
Hello Ama
1. Sell
2. My offers (2)
3. My lots
4. Payments
5. Prices
6. Help
7. Language
8. Buyer requests
9. My groups (1)
```

| Choice | What it leads to |
| --- | --- |
| **1 Sell** | Crop → unit → quantity → grade → when ready → price per unit (0 lets buyers offer; a price hint is shown) → confirm. Or "Speak your listing", and F2M calls her. |
| **2 My offers** | Each offer: accept, counter (price, quantity, confirm) or reject |
| **3 My lots** | Change price, quantity or ready date; mark sold elsewhere; remove. For a listing with an order: confirm pickup, ask for transport, agree or dispute a grade, accept or refuse a deduction, ask for an inspector |
| **4 Payments** | The last three |
| **5 Prices** | Pick a crop; estimate, trend and markets |
| **6 Help** | Report a problem; how it works; delete my account; ask a person to call me |
| **7 Language** | The live languages by their own names |
| **8 Buyer requests** | Open requests; offer one of her listings against one |
| **9 My groups** | Join or decline an invitation; leave |
| **10 Report a price** | Price reporters only |
| **11 Next harvest** | Asked once a month: what will you harvest, and roughly when |

An unknown number sees: 1 Register as a farmer, 2 Register as a driver, 3 Prices. Prices are open to anyone.

A driver sees: 1 Job offers, 2 My job (loaded, at pickup, cannot make it, departed, arrived), 3 Payments, 4 Language, 5 Prices, 6 Report a problem.

### Dropped sessions

Phone-menu sessions drop often, and the network cannot tell a hang-up from a timeout. So if a session ends partway through a listing or a sign-up, the next dial within 10 minutes asks "Continue your listing of 5 bags of Maize? 1. Yes 2. Start again" (`docs/research/ussd-sessions.md`). A gateway that sends the same request twice creates one listing, not two.

Files: `apps/server/src/ussd/machine.ts`, `apps/server/src/ussd/screens/`.

---

## 12. Voice calls

For people who do not read. The server speaks Africa's Talking's voice format. No voice number has been bought, so all calls so far are simulated in the demo phone.

**Universal keys:** 9 hears it again; 0 goes back. A call ends politely after two silences or three wrong answers.

| Call | When | What happens |
| --- | --- | --- |
| **Short listing** (the default) | Farmer chose "Speak your listing", or rang the line | "Maize again?" or a short crop list → how many → price in whole cedis → read back → **1 publishes**. A price more than 8 times off the usual is checked, never blocked. |
| **Guided spoken listing** (switched off by default) | Same | She says the whole listing; only missing items are asked; read back; 1 publishes |
| **Offer** | A buyer bids | The offer is read out. 1 accept, 2 reject, 3 counter (typed or said), 4 again |
| **Grade** | Produce graded | 1 agree, 2 dispute |
| **Claim** | Buyer reports a problem | 1 accept the deduction, 2 refuse |
| **Join** | An unknown number rings | Language → consent → region → name by voice → read back |
| **The line** (incoming) | Anyone rings F2M | 1 sell, 2 my listings, 3 offers waiting, 4 ask for a person to call back |

**How speech is handled.** A recording is turned into text, translated to English, then read by plain rules. This takes about 15 seconds, so the call says "one moment" while it works. An answer that was not understood is asked again, never guessed. After two misses, the step becomes keypad-only. Names and places are kept as spoken.

**The rule that matters most:** nothing is ever published from speech alone. A listing goes live only when the farmer presses 1 after hearing it read back.

**Why the keypad is the default:** keypad beat speech in field studies, and the speech models are not yet accurate enough to stake a price on. The one live check of Twi speech produced a nonsense translation.

**Voices.** Each line is spoken from a clip: a real person's recording where one exists, otherwise a machine voice. Recording sheets for native speakers are in `docs/recording/`; they have not been filled.

A translated live bridge between a buyer and a farmer who share no language is a stub: it speaks one line and ends.

---

## 13. The website

Built for a 360-pixel-wide phone first. Each page loads separately so slow phones are not made to download everything.

### Open to everyone

| Page | What it is |
| --- | --- |
| `/` Landing | What F2M is, the real phone menu, "How a sale works" in five picture steps, who it is for |
| `/prices` | The price board: one row per crop; tap a crop for its three price lines, chart, season outlook, advice, and markets |
| `/t/<listing>` | The QR page: a product's journey, no names or amounts |
| `/phone` | **The demo phone**: a drawn handset that runs the real phone menu, real voice calls and texts against the server. Only the telecom network is simulated. |
| `/login` | One door for everyone: sign in or create an account |
| `/privacy`, `/terms` | The notice (with agree, download, delete) and the draft terms |

### Buyer

| Page | What they do there |
| --- | --- |
| `/market` Marketplace | Browse listings with photos; search, sort and filter; make an offer; or switch to "Pool small lots" to fill a vehicle from several farmers |
| `/lots/<id>` | One listing: photos, price, seller's record, transport estimate, offer sheet |
| `/orders` | Post a request; see matched listings labelled exact or partial; follow offer threads |
| `/demands/<id>` | One request: matched farmers and why, offers, the combined-order block |
| `/contracts` | Purchases grouped as "Waiting on you", "In progress", "Completed" |
| `/contracts/<id>` | The full record: timeline, photos, grading, payments, transport, QR label |

### Farmer

| Page | What they do there |
| --- | --- |
| `/farmer/dashboard` Seller desk | Offers waiting, a six-step "List a harvest" sheet, listings, sales and their next step, payouts, what buyers want, groups, advice |
| `/groups/<id>` | Members, invitations, orders the group can help fill |

### Driver

| Page | What they do there |
| --- | --- |
| `/driver/jobs` Dispatch board | On or off duty, offered pickups with a countdown, the current job's next step, location sharing, fees, "I cannot make it" |

### Shared and appointed

| Page | What it is |
| --- | --- |
| `/deals/<id>` | One page per sale, the same for buyer, farmer and driver. It shows the one next step for whoever is looking, the money state, the timeline and the people. |
| `/help` | Report a problem and follow it |
| `/inspector` | An inspector's jobs and report form |
| `/report-price` | A price reporter's form |
| `/admin` | **The staff desk**, ten tabs: Claims, Payments, People, Inspections, Reports, Trips (a map of drivers), Groups, Prices, Flags, Numbers |

### Behaviour worth knowing

- **Live updates.** Locally the page hears about changes at once. On the hosted site that channel is not available, so pages re-check every 20 to 60 seconds.
- **Offline.** A bar says "Offline. Showing what you saw at 10:42." A driver's "at the farm", "set off" and "arrived" are saved and sent when signal returns. **Money and consent are never queued**: "goods loaded" is refused offline because it releases the farmer's advance.
- **Slow phones.** Phones with little memory or data-saver on get a lighter version.
- **Honest labels everywhere.** A line on every page says which mode the site is in: "Prototype · all payments are simulated", "Pilot · mobile money, checked by hand", or "Simulation · made-up people, no real money".
- **Design rules** (from research on low-literacy users, section 16): one list, a number and one word, pictures before sentences, and every icon keeps a word beside it.

---

## 14. Languages

| Code | Language | State |
| --- | --- | --- |
| `en` | English | Reviewed |
| `tw` | Twi | Machine draft, not checked |
| `ee` | Ewe | Machine draft, not checked |
| `dag` | Dagbani | Machine draft, not checked |
| `ha` | Hausa | Machine draft, not checked |
| `kus` | Kusaal | Machine draft, not checked |

- **One catalogue per language**, about 3,700 phrases each, covering the phone menu, texts, voice lines and the website. No text is written directly into a screen; everything goes through one lookup, so a missing phrase falls back to English.
- **Drafting.** `npm run i18n:draft` sends English phrases to the owner's own translation service (a Hugging Face Space called Tɛkyerɛma). Numbers and names are masked first so they cannot be mistranslated. If the English later changes, the phrase is redrafted.
- **The review gate.** A language is served only if it is marked reviewed, or if a setting turns drafts on. **On the hosted site that setting is on**, so all five draft languages are live, each labelled "Machine translated, being checked".
- **Meaning tests.** Automated tests catch a few dangerous mistakes: two menu choices worded the same, two crops sharing a word, "up" and "down" worded the same, and wording that pushes someone to trade.
- **Known wrong words.** Kusaal has one word for maize, pepper and onion; Hausa uses the word for wheat for maize; Ewe has one word for sorghum and cowpea. Menus with such clashes are held in English.
- **The licence of the translation service is non-commercial, and that is not F2M's to change.** The owner's translator is built on NLLB-200, which Meta licenses as CC BY-NC 4.0. Asking permission will not settle it. Before F2M charges any fee, translation (and the live voice pipeline that depends on it) needs a different base model or a paid translation service.

No native speaker has reviewed anything. A full review of five languages is waiting for funding, but the pilot needs far less: the phone menu, voice lines and texts in Twi, which is about 480 phrases plus about 40 crop, unit and region names. One Twi speaker could check that without funding.

---

## 15. How it is built

### Layout

```text
packages/core   The rules: database, sale steps, money, matching, prices, advice, languages.
                No web or phone code. Everything else calls this.
apps/server     The server: web API, phone menu, voice calls, timed jobs, simulation.
apps/web        The website.
docs            Vision, decisions, research, plans, recording sheets.
supabase        Database setup to paste in by hand.
```

The split exists so that the phone menu, the voice call and the website cannot drift apart: all three call the same functions.

### Tools

| Part | Tool | Why |
| --- | --- | --- |
| Language | TypeScript, Node 24 | One language across server and web |
| Server | Fastify 5, Zod for checking input | Small and fast |
| Database | Postgres (hosted on Supabase); PGlite, a Postgres that runs inside Node, for local work and tests | The same database engine everywhere, with nothing to install |
| Database access | Drizzle, 22 migrations (`0000` to `0021`) | |
| Website | React 19, Vite, Tailwind 4, React Router 7, TanStack Query | A plain single-page app; no UI kit |
| Maps | MapLibre with OpenFreeMap tiles | Free, no key |
| Logins | Supabase (phone number and password) | |
| Telecom format | Africa's Talking (phone menu, voice, texts) | The main gateway serving Ghana |
| Hosting | Vercel (website and server), Supabase (database, files, logins, timer) | Free plans |

### The database

56 tables in a private schema called `f2m`, in these groups: reference data (regions, crops, units, grading rules, vehicles), people, trade (listings, requests, matches, offers, orders, gradings, photos, inspections, claims, ratings), money (payments, ledger, refunds), transport, messages (texts, in-app notices, calls, phone-menu sessions), records and support, and prices and advice.

Times are stored as milliseconds; money as whole pesewas. The latest migration, `0021`, adds eight indexes and nothing else.

### The web API

About 175 endpoints, almost all under `/api`, grouped by file in `apps/server/src/routes/api/`. Every error has the same shape: a code and a message. Each endpoint has a guard: open to all, any signed-in person, a given role, an appointed inspector or reporter, or staff. On top of the guard, each endpoint checks that the record belongs to the person asking.

### Timed jobs ("the sweep")

Some things must happen without anyone pressing a button. A job runs every minute and does, in order: lapse old offers, listings and requests; refund missed pickups and replace no-show drivers; re-run matching; confirm receipts that passed 24 hours and release payments; fetch published prices; score past outlooks; run risk flags; send price alerts; send queued texts and place queued calls. A faster lane every 20 seconds handles payments, texts and calls only. A lock makes sure two runs never text a farmer twice.

On the hosted site the database's own timer calls the server every minute to trigger this.

### Outside services, and their stand-ins

Every outside service has a stand-in so the whole system runs with no keys:

| Service | Stand-in (default) | Real option in the code |
| --- | --- | --- |
| Payments | `mock` | `manual` (people move money, staff record it). No licensed provider. |
| Text messages | `mock` (keeps a transcript) | Africa's Talking |
| Voice calls | `mock` | Africa's Talking |
| Speech to text, translation, text to speech | `mock` | The owner's language Space |
| Photo grading | `mock` (does not read the photo) | A vision model at Groq |
| AI assistance | off | An open model at Groq |
| File storage | Local disk | Supabase Storage |

### Tests

97 test files, 1,456 tests, all passing on 11 December 2026 with a clean type check. 47 files cover the rules in `packages/core`, 47 cover the server, 3 cover the website. Tests drive the real server in memory with a real database engine. Notable ones:

- `securityAudit.test.ts`: one buyer never sees another's order on a shared listing; logs hide phone numbers.
- `queryBudget.test.ts`: the busiest pages may not make more database calls as data grows.
- `deployHardening.test.ts`: one sweep at a time; each text, call and payment happens once.
- `screenFit.test.ts`: every phone-menu screen fits in every language, except four that sit on a named waiting list inside the test (section 11). The test passes with those four still too long.
- `resume.test.ts`: the dropped-session rule.
- `tokens.test.ts` (web): every colour pair meets the contrast standard, light and dark.

The website has no tests of its pages or components; they were checked by hand in the simulation. Its three test files cover the offline queue, marketplace search and colour contrast.

**A passing suite is not proof that something works.** The price fetch sat inside a passing suite and had never worked against the real sites until it was tried on 10 December. One overnight audit found about 80 bugs under passing tests, so another would likely find more.

### Hosting

- **Website:** Vercel project `f2m-web`, <https://farm-2-market.vercel.app>. Requests to `/api`, `/ussd` and `/voice` are passed on to the server.
- **Server:** Vercel project `f2m-server`, one function, running in Dublin, <https://f2m-server.vercel.app>. Database migrations run during the build.
- **Database, files, logins, timer:** Supabase.
- **Cost today:** $0. Vercel's free plan is for non-commercial use only, and Supabase's free plan pauses after 7 idle days.
- **Deploying:** pushing to the `main` branch on GitHub redeploys both.

The repository also holds configuration for Fly.io and Render as alternatives. They are not in use, and their comments are out of date.

---

## 16. The look

The design is called **the Harvest Journal**, in light and dark (`apps/web/DESIGN.md`, `apps/web/src/index.css`). An Apple-style look was tried on 1 December 2026 and rejected by the owner a week later.

- **Type.** Newsreader, a serif, for headlines; Hanken Grotesk for everything else. Both are stored in the project and cover the letters ɛ, ɔ and ŋ.
- **Colour.** Light: a cream page, warm white cards, dark green ink, forest green for actions, one gold accent. Dark: forest black with green cards.
- **Pictures.** Hand-drawn line icons for all 13 crops, the vehicles and the six stations of a sale (`components/engrave.tsx`), plus labelled crop photographs.
- **Sizes.** Every button is at least 44 pixels tall. Farmers and drivers get larger type.
- **Access.** A skip link, screen-reader text, visible focus rings, reduced motion respected, a high-contrast "Outdoor" switch for sunlight, and direction shown by arrow, sign and word together, never colour alone.

**Why less text.** Research on people who read little (Medhi and others, Microsoft Research, 2007 and 2011) found that text-heavy screens were unusable for first-time users and that pictures with numbers did far better. A UN study of a farmer app in Zambia found farmers did not recognise stock icons such as the three-line menu. So here: one list where there were two, a number and one word where there was a sentence, the chart before the explanation, and every icon keeps its word. None of this has been tested with farmers.

---

## 17. When it was built

| When | What |
| --- | --- |
| **23 August 2026** | First commit. In one day: database, phone menu, matching, payments and ledger, grading, buyer website, a scripted demo, market prices, texts, transport, driver screens, alerts, voice calls. 112 tests. |
| **24 to 26 August** | Marketplace, seller desk, QR record, pooling small lots, voice listing, first translations, real provider checks, two redesigns |
| **9 October** | One maintenance commit |
| **13 to 14 November** | The owner's language service connected. Real accounts (first real sign-up verified 14 November). Languages switched on. Negotiation threads, guided voice listing, fair-price range, alerts, the 30% advance and claims. Move from SQLite to Postgres. 403 tests. |
| **15 November** | Deployed on Vercel and Supabase (36 commits of fixes) |
| **1 December** | Apple-style restyle; short keypad listing becomes the default |
| **8 December** | Harvest Journal restored. Manual payments, fees, verification, inspectors, ratings, staff desk, privacy and terms, offline shell, driver map, the simulation, the practice phone. The research brief written. 939 tests. |
| **9 December** | Farmer groups and combined orders. The price board with three lines, reporters, the scheduled fetch, outlooks, advice, risk flags in trial mode, exact and partial match labels. |
| **10 to 11 December** | An overnight audit by two sessions, one on the website and one on the server. About 60 server bugs and 20 website bugs fixed, each server fix with a test. Simpler screens. Dropped-session resume. Fewer database calls (the farmer's page went from 198 to 22). Pushed and deployed on 11 December. 1,456 tests. |

The design decisions, numbered D-001 to D-067, are in `docs/DECISIONS.md`. Work since 9 December (groups, the price board, advice, risk flags, session resume) has no decision numbers yet.

---

## 18. Audit: what is real, what is simulated, what is weak

### The main finding: the build is far ahead of the evidence

About 71,000 lines, 13 crops, six languages and 175 endpoints were built in roughly a dozen working days. In that time nobody outside the project was contacted: no farmer, buyer, driver, telecom operator or regulator. The pilot plan needs one crop, one area, two languages and manual payments. On 9 December, the day after the research brief said only completed sales count, groups, combined orders, the price board, outlooks, advice and risk flags were added, each with thresholds that are untested guesses.

Outside reviews of this document on 11 December all said the same thing: stop adding features. Their suggested next milestone is about 10 real completed sales of maize in one area (Techiman or Ejura), with English and Twi properly checked and a few buyers committed beforehand, measuring how many listings become sales, the time to find a buyer, the price against what the farmer got before, why sales fail, and whether people come back. That is the owner's decision (section 20).

### Real and working

| What | How it is known |
| --- | --- |
| The website, the server, the database, logins | Live; checked after the deploy of 11 December |
| Listing, matching, negotiation, order steps, the ledger, the record | 1,456 passing tests; an offline demo that fails unless the books end at zero |
| The phone menu and voice call logic | Tested through the real telecom wire format, with the network simulated |
| The price board's arithmetic and labels | Tested |
| Fetching the ministry's and WFP's price files | Run once against the real sites from a development machine on 10 December |
| Speech, translation and machine voice for the local languages | The owner's service is real and connected |

### Simulated

| What | Detail |
| --- | --- |
| **Payments** | No money has ever moved. The hosted site runs the stand-in. |
| **Text messages** | Stored and shown in the demo phone; none sent. |
| **Phone menu and calls on a real network** | No code or number has been applied for. |
| **Drivers, inspectors, reporters** | Made-up people in the simulation only. |
| **Photo grading** | The default grade does not come from the photo. |

### Never tested or measured

- **Nothing has been tried with farmers, buyers or drivers.** Nobody was interviewed. No operator or regulator was contacted.
- Speech accuracy on real callers, in any language.
- The translations. All five are machine drafts.
- The advice. No agronomist has read it.
- Every threshold in matching, the price board and the risk flags. The code itself labels them as judgment calls.
- How the system behaves when many people act at the same moment on a real database.
- The scheduled price fetch from the hosted server.

### Weak points found in this audit

| # | Weakness | Where | How serious |
| --- | --- | --- | --- |
| 1 | **The simulator is switched on on the live site.** While it is on, anyone can act as any phone number on the menu and voice line, and read any number's texts. | `SIMULATOR_ENABLED`; `/api/public/config` reports it on | **High, and live now.** "Fine for a demo" holds only while no real person's number is in the database. A real sign-up was made on 14 November and anyone can register today, so a real number can be impersonated and its texts read. Either limit the simulator to the made-up numbers or close sign-up. |
| 2 | **Open sign-up with no proof of owning the number.** | Decision D-062 | High together with 1. |
| 3 | **No rate limiting and no security headers** on the live site. | `apps/server`, `apps/web/vercel.json` | Written and tested on 11 December, not yet committed or deployed. The website's own pages and every server answer carry security headers. The server also limits each signed-in person to 60 changes a minute; it counts by login, not by address, and never counts reads, the phone menu, voice calls or the timed jobs. |
| 4 | The live "something changed" channel does not work on the hosted site, so pages lag by up to a minute. | Hosting limit | Acceptable for a pilot. |
| 5 | The F2M estimate's own calculation does not exclude simulation rows; only the board's label marks them. Simulation rows exist only in the practice copy's own database, which the hosted site never uses, so they cannot reach a real estimate. | `priceIntel.ts` | Low. |
| 6 | The phone menu's price screen still reads the estimate and market list, not the new board. | `ussd/screens/prices.ts` | Medium: the web and the phone can show different figures. |
| 7 | Four phone-menu screens are too long in three languages. | `screenFit.test.ts` | Those languages need a redraft. |
| 8 | Risk flags are not in the data export or the deletion flow, and the privacy notice does not mention them. | Risk flags | Why they stay in trial mode. |
| 9 | The ledger has no account for a payment processor's fee. | `ledger.ts` | Needed before a real provider. |
| 10 | Small-wallet mobile money accounts are capped at about GHS 3,000 a day, so large payouts would fail. | `docs/COSTS.md` | Needs a plan before a pilot. |
| 11 | A farmer confirming pickup alone can leave a buyer's money held with nothing to move it on. | Overnight server log | Owner's decision (section 20). |
| 12 | The website has no automated tests of its pages. | `apps/web` | Bugs there are found by hand. |
| 13 | Advice rule for "prices low at harvest" covers maize only, though the plan says maize and yam. | `advice/catalog` | Low. |
| 14 | **Nobody is named to cover the 30% advance when a sale fails after grading.** The advance is never pulled back, and a refund is what was held less what the farmer was paid. On an inspector's reject after a dispute, or goods that never arrive, the buyer is 30% short. | `gradingFlow.ts`, `paymentFlow.ts` | High before real money. Needs a rule: F2M covers it, the advance waits, or the buyer accepts the risk in the terms. |
| 15 | The farmer has 10 minutes to dispute a grade; the buyer has 24 hours to report a problem. | `DISPUTE_WINDOW_MINUTES`, `RECEIPT_WINDOW_HOURS` | Medium. Ten minutes is short for someone who learns the grade from a text or a call. |
| 16 | A listing made up to 180 days ahead lapsed after 30 days unless edited. | `lots.ts` | Fixed on 11 December (the 30 days now run from the ready date), with tests. Not yet committed or deployed, so the live site still has the old rule. |
| 17 | Price reporters and inspectors are unpaid, yet "today's price" depends on reporters. | Section 3 | Medium. Nothing says why they would keep reporting. |
| 18 | The project has not worked out what it must replace. Traders give farmers credit and carry risk; the documents do not say what F2M offers instead, or why a buyer would pay before seeing the goods. | Research notes | High for the pilot. Ask buyers and farmers first. |
| 19 | The fee is 0 while each sale costs about 2.1 to 2.3% to run (section 19). | `PLATFORM_FEE_PERCENT` | Fine for a pilot. The business has no income yet. |
| 20 | The link preview of the live site promised voice listing "in your own language" with no prototype label. | `apps/web/index.html` | Reworded on 11 December; not yet deployed. |

### Corrections made after review (11 December)

Outside reviews found these mistakes in the first version of this document. Each was checked against the code before it was changed.

| What the first version said | What is true |
| --- | --- |
| Every phone-menu screen fits in every language (section 15) | Four do not; the test passes because they are on its waiting list |
| Payment fees at 1,000 sales are about GHS 40,000 (section 19) | That is for sales of GHS 2,000 each. At GHS 1,000 each it is about GHS 20,500 to 22,500 |
| The driver is paid on delivery (sections 5 and 8) | The fee is released when the buyer confirms receipt or after 24 hours, and a claim can hold it |
| Listings more than 35% above the buyer's price are left out (section 6) | They are hidden from the buyer's list, but matching still bids on them |
| No one person carries more than a quarter of a price's weight (section 10) | True with four or more people; with three, each carries a third |
| A farmer has 72 hours to answer a combined order (section 7) | Up to 72 hours, never past the buyer's delivery window |
| Storable crops can be listed 180 days ahead (section 6) | Yes, but the listing lapsed after 30 days unless edited. Fixed the same day; not yet deployed |
| Kudu: under 2% completed a trade (section 2) | About 2%, and 26% had posted an offer |
| The translation licence "must be settled" (section 14) | It comes from NLLB-200's own licence and cannot be changed by asking |
| "Five readers" checked the facts | They were AI agents; research figures were not re-read from the original papers |

### Documents that are out of date

Trust this document, `docs/HOSTING.md`, `docs/DECISIONS.md` and `docs/plans/` over these:

- **`README.md`** still says SQLite, 404 tests and an older design.
- **`PRODUCT.md`** says 403 tests and 8 crops (there are 13).
- **`docs/PROJECT.md`** was last updated on 14 November and describes sign-up as invite-only.
- **`docs/DEPLOY.md`** says the server cannot run as a serverless function. It does.
- **`docs/PRICES.md`** describes the old seasonal rule and says the ministry publishes nothing.
- **`docs/INTELLIGENCE.md`** says offer advice tells people to accept or counter. It no longer does.
- **`docs/BUILDLOG.md`** stops at 8 December.
- **`docs/plans/overnight-backend.md`** still says nothing is pushed. It was pushed on 11 December.
- The `docs/readme/*.svg` pictures show an older colour scheme.

---

## 19. What going live needs

### Legal and regulatory (`docs/research/telecom-and-regulation.md`)

1. A registered company (about GHS 600 to 800).
2. Registration with the Data Protection Commission under Act 843. Not registering is an offence. GHS 1,170 a year above 50 people's data.
3. A written answer from the National Communications Authority on whether F2M needs a value-added-service licence (GHS 15,000 to start, GHS 7,000 a year, 30% Ghanaian ownership).
4. A licensed payment provider, and an answer from the Bank of Ghana on whether holding buyers' money needs a licence.
5. A lawyer's review of the privacy notice, the terms, and whether a key press counts as agreement.

### Telecom (`docs/COSTS.md`, prices checked August 2026)

| Item | Cost |
| --- | --- |
| Shared phone-menu code | GHS 900 a month, plus GHS 0.03 a session |
| A code of its own | About GHS 11,000 a month |
| Voice number | GHS 575 once, GHS 345 a month; calls out GHS 0.20 a minute |
| Text messages | GHS 0.04 to 0.05 each; a sender name must be approved first |
| **Telecom per completed sale** | **About GHS 0.52 to 0.72** |

### Payments

Recommended for a pilot: Paystack, at 1.95% to collect and GHS 1 for each payout. A GHS 1,000 sale costs GHS 19.50 to collect plus GHS 1 to GHS 3 in payouts (the flow can make three: the farmer's advance, the farmer's balance, and the driver's fee), so about GHS 20.50 to 22.50. At 1,000 sales of GHS 1,000 each, that is about GHS 20,500 to 22,500; at GHS 2,000 each, the figure `docs/COSTS.md` uses, about GHS 40,000. Either way payment fees dwarf hosting (about $7) and AI (about $0.60).

### What one sale costs, against what it earns

Arithmetic from the figures above, not a measurement:

| Item | On a GHS 1,000 sale |
| --- | --- |
| Payment fees | GHS 20.50 to 22.50 |
| Telecom (menu sessions, texts, calls) | GHS 0.52 to 0.72 |
| **Cost that grows with each sale** | **About GHS 21 to 23, or 2.1 to 2.3%** |
| Fixed telecom (shared code GHS 900, voice number GHS 345) | GHS 1,245 a month, whatever the number of sales |
| **F2M's income at today's fee of 0%** | **GHS 0** |

At 100 sales a month the fixed telecom adds about GHS 12.45 a sale, so each sale costs about 3.4 to 3.6% of its value. No fee has been tested with a buyer.

### People

- Native speakers to check five languages and record the voice lines.
- An agronomist to review the advice.
- A lawyer.
- Someone to answer help cases, record payments and decide claims.

### Settings that must change before the first real farmer (`docs/HOSTING.md`)

- Simulator off, with a secret token on every telecom callback.
- Phone confirmation or the invite list back on.
- Payments set to manual, with the F2M mobile-money number.
- Paid hosting (the free Vercel plan is non-commercial).

### The pilot plan (`docs/PILOT.md`, `docs/research/README.md`)

Recommended first release: maize, in one Twi-speaking area near Techiman or Ejura, with named buyers lined up first, in English and Twi, on manual payments with small amounts. A field study with 24 farmers at two sites comes first; a channel is offered only if at least 9 of 12 farmers can list correctly on repeat use without confirming a wrong price or quantity. Success is the first handful of real, settled sales.

---

## 20. Decisions waiting for the owner

From the overnight server log, the research notes, and the outside reviews of 11 December:

0. **Whether to stop adding features** until something a farmer or buyer did forces the next change (section 18). Every review recommends it.
1. Set the simulator off for the pilot. Sooner than that: limit it to the made-up numbers, or close sign-up, while it is on a public address.
2. Who may see drivers' phone numbers: staff only, or buyers with a paid order?
3. Should matching stop bidding on listings priced more than 35% above the buyer's price? Today it still bids, though the buyer's list hides them.
4. Should a buyer see other suitable farmers while offers are still waiting for answers?
5. Who gets the transport fee when an order is rejected and the driver is already on the road?
6. A cap on price per unit, so a typing slip cannot make an absurd total.
7. What should happen when a farmer confirms pickup alone and the buyer's money then has nothing to move it.
8. Rate limiting and security headers: written and tested on 11 December; deploying them needs the owner's go-ahead.
9. A record of what staff did for inspectors (needs a small database change).
10. Keeping mobile-money numbers after an account is deleted, as a financial record.
11. A "talk to a person" choice on callback calls.
12. A length limit for the translation drafter.
13. Privacy notice wording for risk flags (until then they stay in trial mode).
14. Where and with which crop to pilot.
15. What "verified" should rest on.
16. Whether to switch off the five unchecked languages on the public site until a native speaker has checked at least the maize listing and offer steps. A label saying "machine translated, being checked" does not reach someone listening to a call or reading a phone menu.
17. Who covers the 30% advance when a sale fails after grading.
18. Whether 10 minutes is enough for a farmer to dispute a grade.
19. Whether to ask a Twi speaker to check the phone menu and voice lines now, without waiting for funding.
20. Whether to pay price reporters and inspectors, and how.

---

## 21. How to run it, and where to read more

### Run it

Needs Node 24 or newer.

| Command | What it does |
| --- | --- |
| `npm install` | Once |
| `npm run demo` | Runs one whole sale through the phone menu, voice and web with no network. Succeeds only if the sale settles and the books end at zero. |
| `npm run sim` | A practice copy with made-up people and its own database, at `http://localhost:5273`. Six farmers, two buyers, four drivers, an inspector and a reviewer; drivers move on the map. Pick who to be on the sign-in page. |
| `npm run dev` | The real app locally: server on port 3000, website on 5173 |
| `npm run check` | Type check |
| `npm test` | All tests. On Windows, run from PowerShell, not Git Bash. |
| `npm run i18n:draft` | Redraft changed phrases in the five languages |

The hosted demo: open <https://farm-2-market.vercel.app/phone?as=farmer> for the demo phone as a farmer, `/phone?as=driver` as a driver, and `/login` as a buyer.

### Read more

| For | Read |
| --- | --- |
| The owner's original brief | `docs/VISION.md` |
| Every design decision and its reason | `docs/DECISIONS.md` |
| The research and its sources | `docs/research/` (start with `README.md`) |
| What is hosted where, and settings | `docs/HOSTING.md` |
| Costs | `docs/COSTS.md` |
| The pilot on manual payments | `docs/PILOT.md` |
| Farmer groups | `docs/specs/groups.md` |
| Prices, outlooks, advice and risk flags: the plan | `docs/plans/intelligence.md` |
| The overnight audit of 10 to 11 December | `docs/plans/overnight-web.md`, `docs/plans/overnight-backend.md` |
| The design system | `apps/web/DESIGN.md` |
| Recording sheets for native speakers | `docs/recording/` |
