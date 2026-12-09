# Telecom and regulation: what a real launch needs

Desk research, checked **8 December 2026**. Not legal advice. No operator or regulator was contacted.
**Confirmed** = read in an official or primary document. **Reported** = a vendor, press or secondary page.
**Open** = ask (section 8). **Proposal** = our recommendation. Source numbers (S1, S2…) are listed at the end.
Payments, Bank of Ghana licensing and Africa's Talking prices are in [COSTS.md](../COSTS.md).

## 1. What blocks a real launch

1. **A registered company.** Number applications and SIM registration ask for company documents (S5, S10).
2. **Data Protection Commission registration.** A controller may not process personal data without it (S14, ss.27, 53, 56).
3. **A numbering route.** Businesses get short codes and toll-free numbers through a registered value added service (VAS) provider or a mobile operator (S3). A voice number and sender ID come from a provider.
4. **Whether F2M itself must register as a VAS provider** (open). If so: GHS 15,000 to start, GHS 7,000 or more a year, and at least 30% Ghanaian shareholding (S6, S7).
5. **Consent and privacy wording** that covers recording and processing outside Ghana (section 4).
6. **Payments** stay simulated until the escrow question in COSTS.md §6 is answered.

## 2. What changed since COSTS.md (24 August 2026)

- **NCA short-code fees for 2026** are GHS 130 to apply, then a year: 2,600 (3 digits), 520 (4), 260 (5), 195 (6) (S1). COSTS.md has 2,100 and 500.
- **A cheaper shared USSD route is published:** Arkesel extensions at GHS 900, 750 or 300 a month (1, 2 or 3 extra digits), SMS at GHS 0.022 to 0.031. Session charges are not shown (S12). F2M's USSD and SMS code is written for Africa's Talking, so switching needs an adapter.
- **Bank of Ghana Notice 43 (6 November 2026):** payment providers must hold merchant collections in segregated settlement accounts and settle to the merchant's bank account on the agreed timetable (S23). It does not mention escrow. Ask whether COSTS.md's "delayed settlement" option still works, and whether payout to mobile money is affected.
- **Africa's Talking prices could not be re-checked:** its pricing, terms and help pages returned HTTP 403. COSTS.md figures stand as of 24 August only.

## 3. Numbers, codes and messages

### 3.1 Who gives what

| Need | Route | Published cost | Status |
|---|---|---|---|
| Ordinary voice number with IVR callbacks | Africa's Talking "Regular" number | GHS 575 once, GHS 345 a month (COSTS.md) | Reported, not re-checked |
| Same, direct from an operator | MTN Unicom fixed-line IVR and SIP trunk | GHS 38.49 a month, GHS 50 trunk (S13) | Open: no webhook API described |
| Other local IVR | Arkesel VoiceConnect | Not published (S12) | Open: keypad and recording callbacks unseen |
| Shared USSD code | Africa's Talking GHS 900 a month; Arkesel GHS 300 to 900 | COSTS.md; S12 | Reported |
| Dedicated USSD code | NCA Form AP19, then each network | NCA fees above, plus provider and network fees | NCA part confirmed |
| Toll-free 0800 | Through a VAS provider or operator | NCA GHS 100 a year (S1); operator call charges unpublished | Open |
| SMS sender ID | Through the SMS provider | Free at Africa's Talking (COSTS.md) | Reported |

Mobile operators are MTN, Telecel and AT. No code or number has been applied for or assigned.

### 3.2 NCA rules

- Applications must justify the number and forecast its use (S2). Short codes are 3 to 6 digits. AP19 offers 6 or 12 month leases and asks for a cover letter, business plan, company documents, fee, certified photos of the representative and the network or VAS provider's name (S5).
- No entity may assign numbering resources to itself or others, and they cannot be transferred without NCA approval. A 12-month resource left unused for 3 months breaks the rules (S3).
- The FAQ says short codes are limited to voice and SMS unless the NCA permits otherwise (S3), while AP19 has a USSD box (S5). Confirm that the assignment names USSD.
- A person offering a VAS to the public must register before starting (S4). A January 2026 draft counts SMS, USSD and voice applications as VAS (S8, s.3.3.1). We found no final version.
- 2026 VAS fees (S6): Class A (content and application) GHS 1,000 application, 14,000 licence, then 7,000 a year or 0.5% of revenue if higher. Aggregators (Class C) pay more.
- VAS registration asks for incorporation in Ghana, 30% Ghanaian shareholding, a Data Protection certificate, a business plan, equipment details and audited accounts or forecasts (S7).
- New SIM registration verifies against the national ID register. A company needs its certificate of incorporation and the signatory's Ghana Card (S10, March 2026).

**Proposal:** pilot on an aggregator's shared code and rented number, and get the NCA's written view on VAS registration before public launch.

### 3.3 USSD limits

| Limit | Value | Evidence |
|---|---|---|
| Characters per screen | 182 in the GSM 7-bit alphabet; fewer with other characters | Reported (S17) |
| Whole session | 150 to 180 s (S17); ITU: up to 180 s, typically 120 s (S18, 2017) | Reported; no Ghana operator document found |
| Server reply | 10 s (HOSTING and COSTS notes) | Reported |
| Dedicated code network approval | 1 to 2 months, after the NCA | Reported (S16) |

**Proposal:** design each task to finish within 90 seconds, keep screens under 160 characters, and save progress so a dropped session can resume. Local-language letters such as ɛ and ɔ are outside the GSM alphabet, so check every screen's length per language. We did not audit the current screens.

### 3.4 SMS and outbound calls

- MTN requires a registered sender ID; unregistered ones were due to be blocked from 8 July 2026. Domestic registration takes about 2 weeks (S19, reported). We did not confirm enforcement or the position on other networks.
- Marketing needs prior opt-in kept as a record. Verbal consent alone is not enough, a request made by voice call is verified by text, and opting out is free (S9, 2016). Pre-recorded voice messages are covered.
- Messages that complete an agreed transaction or update an account are listed as exempt (S9, s.8.2).
- Act 772 s.50 requires prior consent for unsolicited electronic messages to consumers (S15). Act 843 s.40 requires prior **written** consent for direct marketing (S14).
- **Proposal:** treat receipts and offers on the user's own listing as service messages. Make price alerts and promotions a separate, recorded opt-in with STOP.
- The NCA consulted in March 2026 on a national gateway for international business SMS (S11). It was a proposal; ask the provider whether F2M's traffic would count.

## 4. Data protection (Act 843, 2012)

### 4.1 Duties

| Duty | Section (S14) | What F2M must do |
|---|---|---|
| Register; renew every 2 years; report changes within 14 days | 27, 50, 55 | Register before real users. The form names the countries data goes to (s.47) |
| Consent, or another ground such as a contract with the person | 20 | Record consent. An objection must stop that processing |
| Collect only what is needed, and say why | 19, 22, 23 | Spoken notice in the caller's language |
| Keep no longer than needed, then delete | 24 | Set periods for audio, transcripts, location |
| Secure it; report breaches to the Commission and the person | 28, 31 | Written breach procedure |
| Written contract with each processor; foreign processors must comply with Ghana law | 30 | Carrier, Vercel, Supabase, Hugging Face, SMS and payment providers |
| Access, correction, challenge to solely automated decisions | 32, 33, 41 | Export and deletion exist; add a human review route |
| Do not sell personal data | 89 | Buyers see only what a trade needs |

Failing to register is an offence: up to 250 penalty units, 2 years in prison, or both (s.56).

Fee: GHS 156 only with turnover under GHS 90,000, fewer than 50 staff **and fewer than 50 data subjects**; otherwise Medium GHS 1,170, or GHS 2,340 for large entities and some sectors (S20, S21). Expect at least GHS 1,170 once 50 people are recorded.

A new Data Protection Bill covering AI and cross-border transfer was announced (S22, 9 March 2026). We found nothing showing it has passed.

### 4.2 Processing abroad

Act 843 applies to data originating in Ghana (s.45). We found **no general ban on sending it abroad and no approved-country list** in the Act; this is our reading, not the Commission's. The Commission's FAQ warns against hosting where personal data is unregulated (S20).

Current path: caller audio goes from the carrier to the server (Vercel, Dublin, per `apps/server/vercel.json`), then to the language Space on Hugging Face for speech and translation; records sit in Supabase. The carrier's, Space's and database's hosting countries were not checked. List them before registering.

### 4.3 Call recording

- The Supreme Court held that a party secretly recording a phone call infringed constitutional privacy (Cubagee v Asare, 28 February 2018, described in S24).
- **Proposal:** before any recording say, in the chosen language: "This call is recorded and a computer, which may be outside Ghana, will listen so we can write down what you sell. Press 1 to agree. Press 2 to use the keypad only." Pressing 2 must give the full service without recording. Log the choice, version and time.
- **Proposal:** delete raw audio once the listing is confirmed and a short dispute window ends. Do not train models on it without a separate yes.

### 4.4 Gaps seen in the repo

- `voice.join.consent` and the privacy notice in `packages/core/src/domain/privacy.ts` mention neither recording nor processing abroad. The notice has not had legal review.
- They disagree: the call says buyers can see your number to call you; the notice says trade partners see it once a sale is paid.
- The `media` bucket is public. Browser-simulator recordings go there. Never put a real person's voice in it.
- Tribal or ethnic origin is "special personal data" (ss.37, 96). **Do not ask for it.** Ask the Commission whether a stored language choice counts.

## 5. One number or two?

**Proposal: one ordinary number for both.** After the language choice, the caller can speak or press a key for menus.

- The fallback from speech to keypad that VISION 4.1 asks for then happens inside the same call.
- Farmers learn one number. A second Regular number adds about GHS 575 and GHS 345 a month (COSTS.md).
- Both are inbound calls to the same callback, which already offers a keypad menu.
- Fall back after two failed recognitions; offer a human callback. Use the same number to call out.

Revisit if measurements show menu users abandoning at the speech prompt, or if a provider cannot record and read keys on one number.

**Not toll-free for the pilot.** Africa's Talking toll-free numbers cannot call out (COSTS.md) and the owner pays every inbound minute. Callers to an ordinary number pay their network's rate (not checked). To spare them, test "request a callback" over USSD (outbound GHS 0.20 a minute). The VAS draft would also require a toll-free or equivalent complaints channel (S8, s.15.10).

## 6. Electronic agreements and records (Act 772, 2008; S15)

| Point | Section |
|---|---|
| "In writing" is met by an electronic form that is accessible and kept for later reference | 5 |
| Electronic records are not inadmissible for being electronic; weight depends on reliability, integrity and how the sender was identified | 7 |
| Where a law requires retention, keep electronic records with origin and time, at least 6 years | 8 |
| Where a law requires a signature, a digital signature meets it; parties may agree another secure, verifiable way to sign | 10, 12 |
| Agreements concluded electronically, including by automated systems, are valid | 17(1), 23 |
| No one is bound to terms they could not access first; an error may void it if no chance to correct was given | 17(2), 17(3) |
| Consumers (individual end users) get set disclosures and cancellation rights, with exceptions including perishables | 46 to 49 |

The scanned official copy was text-extracted with some noise. A replacement bill was reported out for consultation in October 2025; the agency's files returned 404, so its status is unknown.

**Proposal, three levels:**

1. Listing or offer: a timestamped record, no contract claimed.
2. Accepted order: read all terms, press 1 or enter a PIN, send an SMS copy with a reference, keep an append-only history.
3. Large, forward-dated or group sale: a written agreement, each member's own consent, legal review.

A phone number alone does not prove who agreed: phones are shared and signup is open.

## 7. Identity checks in proportion

| Step | Check | Allows |
|---|---|---|
| 0 | Caller number (not proof of identity) | Provisional listing, marked unverified |
| 1 | Reply from that number: code or callback | Receive and answer offers |
| 2 | Mobile-money registered name matches (ask the payment provider) | Receive payment |
| 3 | A field agent or group officer visits and confirms person, place and produce | "Verified" badge, larger sales |
| 4 | Ghana Card biometric check through the NIA, only if law or risk requires | Highest-value cases |

- Since 9 June 2026, organisations verifying identity with the Ghana Card may not keep photocopies, scans or images, or rely on looking at it; enforcement was set for 2 November 2026 (S25, L.I. 2523; press report, instrument not read).
- NIA verification costs GHS 2,500 once per institution plus GHS 0.60 per yes/no check at low volume (S26), plus a monthly branch charge we did not extract.
- **Action:** `packages/core/src/domain/verification.ts` needs an `identity` check for "verified", and a test note reads "saw Ghana Card". Stop using sight of the card as that check. Use step 3 wording, or do a real NIA check.
- A person with several numbers or a changed number needs an agent-assisted merge, never an automatic one.

## 8. Open questions, ready to send

**NCA (numbering and VAS)**
1. We run a marketplace for farm produce reached by calls, USSD and SMS, using a registered provider's code and number. Must we also register as a VAS provider? Which class and fees?
2. Does the 30% Ghanaian shareholding rule apply to us?
3. Are the January 2026 VAS guidelines final?
4. May a short code assignment be used for USSD, and how long does assignment take?

**Voice and USSD provider (Africa's Talking, Arkesel)**
1. Can one Ghana number take calls from all networks, record, read keys and call out showing that number?
2. All current fees including tax, the toll-free per-minute rate and deposit?
3. Where are recordings stored, for how long, and can we delete them? Will you sign a processor contract?
4. For USSD on each network: session length, per-reply timeout, characters, handling of ɛ and ɔ, session price, who pays it?
5. Sender ID: which networks need registration, which documents, how long?

**MTN, Telecel, AT (only if toll-free or direct)**
1. Setup, monthly and per-minute price of an 0800 number, and is it reachable from other networks?

**Data Protection Commission** (info@dpc.gov.gh, from S20)
1. Which fee tier and sector applies to us?
2. Is anything beyond registration needed to process voice recordings on servers abroad?
3. Is a recorded keypad "yes" in a local language valid consent, including written consent under s.40?
4. Is a caller's language choice special personal data?

**Lawyer**
1. Does a keypad or PIN confirmation bind a farmer under Act 772 and sale of goods law?
2. Are farmers "consumers" of our service? What must we disclose by voice?
3. Does L.I. 2523 limit our agents' checks?

## Sources

Undated pages were read on 8 December 2026. Upload dates are from the file or its web path.

- S1 [NCA 2026 numbering fees](https://nca.org.gh/wp-content/uploads/2026/08/NCA-FEES-NUMBERING.webp), uploaded August 2026
- S2 [NCA numbering resources](https://nca.org.gh/numbering-sim-m2m-short-codes-etc/), undated
- S3 [NCA FAQs](https://nca.org.gh/faqs/), undated
- S4 [NCA value added services](https://nca.org.gh/vas/), undated (page footer 2021)
- S5 [NCA Form AP19](https://nca.org.gh/wp-content/uploads/2020/09/AP19-APPLICATION-FOR-SPECIAL-NUMBERING-RESOURCE.pdf), file made January 2019
- S6 [NCA 2026 VAS fees](https://nca.org.gh/wp-content/uploads/2026/11/NCA-FEES-RA-final-VAS.webp), uploaded November 2026
- S7 [VAS registration requirements](https://nca.org.gh/wp-content/uploads/2026/10/REQUIREMENTS-FOR-REGISTRATION-OF-VALUE-ADDED-SERVICE-PROVIDERS.pdf), 2 October 2026
- S8 [Draft VAS guidelines](https://nca.org.gh/wp-content/uploads/2026/01/Public-Consultation-Value-Added-Services-Guidelines.pdf), consultation 6 January to 4 February 2026
- S9 [Code of Conduct on Unsolicited Electronic Communications](https://nca.org.gh/wp-content/uploads/2021/11/Amended-UEC-Code-of-Conduct2.pdf), 2016
- S10 [Numbering registration FAQs](https://nca.org.gh/wp-content/uploads/2026/03/SIM-Reg-FAQs-2026.pdf), March 2026
- S11 [International business SMS consultation](https://nca.org.gh/wp-content/uploads/2026/03/Consultation-Paper-for-Industry-Sensitization-on-International-A2P-2.pdf), March 2026
- S12 [Arkesel pricing](https://arkesel.com/pricing/), undated, vendor
- S13 [MTN Unicom](https://mtn.com.gh/businesssolutions/unicom/), undated
- S14 [Data Protection Act, 2012](https://dataprotection.org.gh/wp-content/uploads/2025/05/data-protection-act-2012-act-843.pdf), enacted 2012
- S15 [Electronic Transactions Act, 2008](https://csa.gov.gh/resources/Electronic%20Transactions%20Act.pdf), enacted December 2008
- S16 [Arkesel: USSD short codes](https://arkesel.com/ussd-shortcode-business-ghana/), 14 March 2026, vendor
- S17 [Arkesel: USSD development guide](https://arkesel.com/ussd-application-development-guide-africa/), 3 April 2026, vendor
- S18 [ITU-T Focus Group on Digital Financial Services](https://www.itu.int/en/publications/Documents/tsb/2017-DFS-TechInnovationCompetition/files/basic-html/page192.html), 2017
- S19 [Twilio Ghana SMS guidelines](https://www.twilio.com/en-us/guidelines/gh/sms), undated, vendor
- S20 [Data Protection Commission FAQs](https://dpc.gov.gh/help-faqs/), undated
- S21 [Data Protection registration portal](https://app.dpc.gov.gh/), undated
- S22 [Ghana News Agency on the new bill](https://gna.org.gh/2026/03/committee-chairman-pushes-for-law-update-to-tackle-tech-challenges/), 9 March 2026
- S23 [Bank of Ghana Notice BG/GOV/SEC/2026/43](https://www.bog.gov.gh/wp-content/uploads/2026/11/Notice-No.43-MANAGEMENT-OF-MERCHANT-COLLECTION-FUNDS-BY-SETTLEMENT-BANKS-AND-PAYMENT-SERVICE-PROVIDERS.pdf), 6 November 2026
- S24 [Journal of African Law article](https://www.cambridge.org/core/journals/journal-of-african-law/article/covid19-contact-tracing-and-privacy-rights-in-ghana-a-critical-analysis-of-the-establishment-of-emergency-communications-system-instrument-2020-ei-63/B1E41E930CD301C6EF850522FB02BF3D), 22 October 2021
- S25 [Graphic: Ghana Card photocopies](https://www.graphic.com.gh/news/general-news/banks-telcos-and-hospitals-have-until-november-2-to-stop-taking-ghana-card-photocopies.html), 23 July 2026
- S26 [NIA fees and charges](https://nia.gov.gh/wp-content/uploads/January-2026-New-Fees-and-Charges-For-Website.pdf), 2026 (in force 2 February per press)

Refused or failed: Africa's Talking pricing, terms and help pages (403), GhaLII (403), the agency's e-transactions consultation files (404), one MTN business page (certificate error).
