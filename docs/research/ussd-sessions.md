# USSD sessions: how long they last, and what F2M keeps when one ends

11 December 2026. Desk research; pages read 10 and 11 December 2026. Nothing was measured on a Ghana network.

## In short

- **No Ghana operator publishes its USSD timers.** The best figures say a session lasts 120 to 180 seconds. The standard allows up to 10 minutes.
- **F2M's listing takes 8 answers, two of them typed numbers.** At 15 to 20 seconds a screen that is 120 to 160 seconds: a slow reader can be cut off on the last screen.
- **Africa's Talking reports every ended session** to a second URL, with a status of Success, Incomplete or Failed. F2M does not listen to it in production.
- **Research recommends letting people pick up where they left off.** F2M now offers a cut-off listing or sign-up back on the next dial, for 10 minutes.

## Session limits

| Limit | Figure | Source | Strength |
|---|---|---|---|
| Whole session, the standard | Up to 600 s (10 min) | ITU 2017 [1]; 3GPP TS 29.002, `processUnstructuredSS-Request ... --Timer 10 minutes` [2] | Strong |
| Whole session, what operators allow services | Up to 180 s; "120 seconds being the typical maximum" | ITU 2017 [1] | Medium: global, 2017 |
| Whole session, Ghana | 150 to 180 s | Arkesel (Ghana gateway), 3 Apr 2026 [3] | Weak: a vendor's blog; no operator named |
| Whole session, Tanzania | "usually 180 seconds" | eKichabi v2, CHI 2024 [4] | Medium |
| Per-screen idle limit, MTN / Telecel / AT Ghana | **Not confirmed** | None found | |
| Kenya (Safaricom): 180 s session, 30 s per answer | **Not confirmed** | Africa's Talking help article, seen only as a search excerpt (the page refused us) | |
| Hubtel (Ghana): user answers within 60 s, app within 7 s | **Not confirmed** | Search excerpt only; the site did not load | |
| Characters per screen | 182 in the GSM 7-bit alphabet | Arkesel [3]; 3GPP's 160-byte USSD string [2] holds 182 seven-bit characters | Medium |
| Ghana regulator (NCA) | No session rule found. A draft says USSD *activations* "shall be processed within ten (10) seconds" | NCA draft VAS guidelines, consultation Jan 2026 [5] | About subscriptions, not session length |

## How Africa's Talking reports an ended session

Africa's Talking's own pages refused automated reading (HTTP 403). The fields below are from afrotools' copy of its documentation [6] and match search excerpts of the original.

- It goes to **a second callback URL**, set per code under USSD → Service Codes on the dashboard. It is not the session URL F2M already serves (`POST /ussd`).
- It is a form POST with: `date`, `sessionId`, `serviceCode`, `networkCode`, `phoneNumber`, `status`, `cost`, `durationInMillis`, `hopsCount`, `hopsMetadata`, `input`, `lastAppResponse`, and `errorMessage` on a failure.
- `status`:
  - Success: the session reached its END.
  - Incomplete: "terminated while the user was on a menu where further input was required". By that wording a timeout, lost signal and a hang-up all look alike; no field says which it was.
  - Failed: our server answered with an error.
- It carries no signature: anyone who knows the URL can post to it.
- Ghana network codes: 62001 MTN, 62002 Vodafone (now Telecel), 62006 AirtelTigo (now AT).

## Guidance for people who read little

- **Medhi et al., ACM ToCHI 2011** [7]:
  - 56 of 90 subjects "were initially unable to understand or navigate hierarchical menus".
  - "not a single low-literacy subject could complete a transaction using the text interface".
  - Advice: "Minimize hierarchical structures".
- **eKichabi v2, CHI 2024** (Tanzanian farmers) [4]:
  - Users went through "6-8 screens".
  - 46.4% agreed "having multiple screens in a shortcode application deters their use".
  - Carrier "timeouts that reset users to the first screen".
- **MomConnect, BMJ Global Health 2018** [8]:
  - "Timeouts and network failures are frequent, often requiring multiple user attempts".
  - One in four people dropped out of registering.
- **CGAP Focus Note, 2015** [9]:
  - USSD tasks "require five to six steps and are time-limited".
  - When one times out, "many customers mistakenly believe the network is down".
  - Advice: "inactivity timers between each menu ... rather than time-outs".
- **Perrier, DeRenzi and Anderson, ACM DEV 2015** [10]: their USSD library has an optional screen before home for "initiating the USSD session where they left of last time".
- **Arkesel 2026** [3]: "Keep menu depths shallow — 3–4 levels maximum."
- **ITU 2017** [11]: India's regulator raised the most menu stages allowed in one USSD session from five to eight.
- **Time per screen for low-literacy users:** no published figure found. **Not confirmed.**
- **GSMA:** its AgriTech UX Guidebook (2025) and Agri VAS Toolkit (2016) give no USSD timeout or depth figures. Its blog pages refused us.

## F2M against these figures

| Task | Answers after dialling | Typed |
|---|---|---|
| List produce | 8: Sell, crop, unit, quantity, grade, ready, price, confirm. Up to 10 when the crop is on the third page (13 crops, 6 a page) | Quantity and price. "200 bags at 210" is 20 key presses with the 8 sends |
| Sign up | 5 to 8: (language), Register, name, region (16 regions, 6 a page), district, confirm | Name and district, letter by letter |
| Counter an offer | 6: My offers, the offer, Counter, price, quantity, confirm | Price, quantity |
| Accept or turn down an offer | 3: My offers, the offer, Accept or Reject | Nothing |

**Before this change:** each dial got the gateway's new session id, so a re-dial opened at home and the half-done answers sat unused in `ussd_sessions` (never cleared). Production had no handler for the end-of-session notice; only the practice phone's End key (`/api/dev/ussd-end`) cleared a session.

**Now:** a listing cut off once crop and unit are chosen, or a sign-up cut off once the name is typed, is offered back on the next dial: "Continue your listing of 200 Olonka of Maize? 1. Yes 2. Start again". "Yes" goes back to the screen it stopped on.

**Why 10 minutes:** a session lasts 2 to 3 minutes. Ten more gives her time to see it end, find signal and dial again, while the answers are still what she meant. No source gives a re-dial time, so this is a judgement. Africa's Talking's Incomplete notices would show how soon people really dial again.

## Still to ask Africa's Talking and each network

- Session length and per-screen idle limit on MTN, Telecel and AT Ghana.
- Whether a farmer pressing Cancel is reported as Incomplete, like a timeout.
- The price of each session, and who pays it.

## Sources

1. [ITU-T Focus Group on Digital Financial Services, 2017, p.192](https://www.itu.int/en/publications/Documents/tsb/2017-DFS-TechInnovationCompetition/files/basic-html/page192.html)
2. [3GPP TS 29.002 (MAP), ETSI V17.3.0, July 2023](https://www.etsi.org/deliver/etsi_ts/129000_129099/129002/17.03.00_60/ts_129002v170300p.pdf)
3. [Arkesel, USSD application development guide, 3 April 2026](https://arkesel.com/ussd-application-development-guide-africa/)
4. [Raghunath et al., eKichabi v2, CHI 2024](https://arxiv.org/html/2403.09980v1)
5. [NCA, draft Value Added Services Guidelines, public consultation January 2026](https://nca.org.gh/wp-content/uploads/2026/01/Public-Consultation-Value-Added-Services-Guidelines.pdf)
6. [afrotools, Africa's Talking USSD end-of-session schema, last changed 25 October 2026](https://github.com/afrotools/afrotools/blob/main/specs/communications/africastalking/webhook_ussd_end_of_session/schema.json) ([original](https://developers.africastalking.com/docs/ussd/notifications), refused us)
7. [Medhi et al., ACM ToCHI 18(1), 2011](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ToCHI2711_Medhi.pdf)
8. [Peter et al., MomConnect, BMJ Global Health, 24 April 2018](https://pmc.ncbi.nlm.nih.gov/articles/PMC5922483)
9. [CGAP Focus Note, Doing Digital Finance Right, June 2015](https://www.cgap.org/sites/default/files/Focus-Note-Doing-Digital-Finance-Right-Jun-2015.pdf)
10. [Perrier, DeRenzi and Anderson, USSD: The Third Universal App, ACM DEV 2015](https://pubs.cs.uct.ac.za/id/eprint/1049/1/perrier-dev2015.pdf)
11. [ITU-T Focus Group on Digital Financial Services, 2017, p.195](https://www.itu.int/en/publications/Documents/tsb/2017-DFS-TechInnovationCompetition/files/basic-html/page195.html)
