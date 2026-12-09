# F2M risk and anomaly flags for staff review

Research date: 2026-12-09. Nothing in the repo was edited. Everything marked (unverified) is my own reasoning or recall, not something I read in a source. All thresholds are PROPOSALS to be run in shadow mode on pilot data before anyone sees them; none is validated.

## 1. What the repo has today

- Gap analysis 10.10 (`docs/research/gap-analysis.md:210`): risk detection is "partial". The only check is an unusual-price prompt in `apps/server/src/ivr/flows/listingShort.ts:190-205`. It asks the farmer to confirm when the typed price is more than 8x or less than 1/8 of the usual price. It is "a check, never a block". There are no duplicate-supply, repeated-cancellation or account flags. A grep for `flag`, `suspicious` and `anomal` in core and server found no flagging code.
- `packages/core/src/domain/priceIntel.ts` already has what rule R1 needs. `estimatePrice` gives a weighted median and band per kg, with source weights deal 1, market 0.8, ask 0.5, offer 0.35, request 0.35, reference 0.15. `priceGuidance` gives `deviation`, `verdict` and `confidence` (`reference` means made-up sample data). `trimOutliers` drops values beyond 3x the median. Verdicts are `fair`, `low`, `high` (stretch 1.12 or more outside the band) and `very_low`, `very_high` (stretch 2 or more).
- Manipulation vector found: `deal` observations carry the highest weight (1.0), and `ask`/`offer` rows also feed the estimate (0.5 and 0.35). A fake deal or a stream of fake asks could move "the market price" that everyone is guided by. `price_observations` has no actor column, only `ref_id`, so the actor must be derived through the lot, offer or contract.
- Schema pieces a rule can use:
  - `lots`: farmerId, commodityId, quantityKg, unitId, unitQty, declaredBand, qualityDeclared, channel, askingPricePerKg, askingPricePerUnit, community, regionCode, status, createdAt, readyDate.
  - `units`: kgPerUnit, isInformal.
  - `offers` and `offer_events`: action (bid, counter, accept, reject, withdraw, expire), by, channel, units, pricePerUnit.
  - `contracts`: state, fundingAttempts, acceptedAt, fundedAt, finalGrade, agreedTotal, deductionAmount, declineReasonKey, disputeNote.
  - `lot_events`: LOT_WITHDRAWN, CONTRACT_ACCEPTED, FUNDING_FAILED, DRIVER_RELEASED, CLAIM_RAISED and others, with actorType, actorId and a JSON payload.
  - `order_claims`: reason, reviewStatus, finalDeduction. `gradings`: provider, confidence. `ratings`.
  - `support_cases`: category includes `fraud` and `cancellation`.
  - `verifications`: append-only; level and checks include `momo_name`.
  - `organisations` and `organisation_members`: group membership with answerChannel.
  - `driver_strikes`: precedent, see section 4.
  - `voice_calls`: status `no_answer` or `failed`, attempts. `consents`. `deletion_requests`.
- Missing columns that block good rules:
  - No "who ended this order and why" on contracts. `CANCELLED_REFUNDED` is `system` after a missed pickup window, and `DECLINED` is the farmer. A cause field is needed.
  - No farm size or land area on `farmers`.
  - No device, IP or session fingerprint, and none should be added. Identity is the phone number. Gap analysis row at line 95 already notes shared phones, borrowed phones and number changes are "missing".
  - No payout-number change history. `farmers.momoMsisdn` is a single column with no unique index, so several farmers can share one.
  - No photo hash on `photos` (not checked in detail).
  - No idempotency key on lots to tell a USSD retry from a second listing.
- Staff routes: `apps/server/src/routes/api/admin.ts` is one file. Every route uses `app.authAdmin`, and `reviewerOf` writes `admin:<authUserId>`. Cases use a queue, a `note` that is private to reviewers, an `answer` that goes to the person, and a rule that resolving needs an answer. Verification is append-only. These are the patterns to copy.
- VISION guardrails (`docs/VISION.md:1212-1239`, section 17):
  - "AI should not autonomously accept offers, commit farmers to contracts, change agreed prices, authorize payments or dispose of produce."
  - "Require explicit confirmation for important commercial actions."
  - "Maintain audit logs for important actions."
  - "Give users a way to report mistakes, disputes and suspicious activity."
  - "Clearly identify provisional and verified information." Gap analysis marks this "missing".
  - "Collect only necessary information" and "allow appropriate correction and deletion requests."
  - Section 10.10 (VISION.md line 751) lists the topics: suspicious listings, duplicated supply, inconsistent quantities, unusual pricing, suspicious accounts, repeated cancellations, possible fraud.
  - Section 2.5 asks for dispute reporting and appropriate verification.
  - Owner decisions that shape this: open signup with no SMS check (D-062), so account-level signals are weak by design; "simulation first" with made-up users.

## 2. Web research (read 2026-12-09)

### Fraud patterns
- GSMA, Mobile money fraud typologies and mitigation strategies, March 2024 (read the PDF text): https://www.gsma.com/mobilefordevelopment/wp-content/uploads/2024/03/GSMA-Fraud-Typologies-04-03-24.pdf
  - Categories are impersonation (social engineering, identity fraud, SIM swap and account takeover), insider fraud and collusion, agent fraud (including commission/arbitrage fraud) and cyber fraud.
  - SIM swap is treated as a form of identity theft with its own attack vector.
  - Of the surveyed providers, 94.12% have a fraud management system, but 54.90% say it is not very effective. Many are rule-based. The report's example is an agent-commission "split deposit" rule that fraudsters learn and evade by lowering thresholds and spreading activity. Lesson for F2M: fixed thresholds get gamed, so staff need rules to be reviewed and retuned, and detection must not be the only defence.
  - Only 8.33% of respondents use AI/ML. One provider case study cites false-positive reduction through feedback loops. The figures in that case study are self-reported by the provider.
- Bank of Ghana fraud figures, via press (secondary, I did not reach the BoG report itself): BoG reporting is summarised at https://www.myjoyonline.com/gh%c8%bc4-6-million-lost-to-sim-swap-fraud-in-2023-bog-reports/ (SIM swap about GHS 4.6m, 2023) and https://www.graphic.com.gh/business/business-news/mobile-money-and-bank-fraud-cost-ghana-ghc10m-in-2024-bog-to-tighten-cyber-watch.html (cyber/tech fraud losses just under GHS 10m in 2024). The Ghana Bankers Association overview PDF is at https://gab.com.gh/assets/images/docs/Overview%20of%20BoG%20Fraud%20Report_UPDATED%20APRIL%202025.pdf. The press figures disagree with each other on baselines (case counts for 2023 differ between outlets), so do not quote any of them as fact.
- Ghana Cyber Security Authority:
  - Advance fee fraud alert dated 4 July 2023, https://csa.gov.gh/cert-gh-alert17.php. It reports 38 cases and about GHS 1.4m lost since 2022. The pattern is upfront "processing fees", urgency, then a "recovery" scammer. Advice: do not pay upfront, verify identity.
  - Online shopping scam alerts, e.g. https://csa.gov.gh/cert-gh-alert34.php. A November 2026 news item (https://gna.org.gh/2026/11/csa-cautions-shoppers-against-online-scams-during-black-friday-deals/) reports 676 cases and about GHS 1.74m for a ten-month period. The pattern is fake sellers taking advance payments to mobile-money accounts in personal names, then going silent.
  - I did not find a CSA page on fake buyers specifically.
- Agri-specific: advisories of fake farm-programme fees, fake input dealers and fake buyers or suppliers exist across Africa (e.g. https://fbn.com/community/blog/fraud-advisory-africa-fbn, a Ghana ADPL farming scheme warning reported in a roundup, and https://www.myjoyonline.com/be-wary-of-phony-farmers-organisations/). I read only search snippets, not the full pages. The common thread is an upfront fee or payment to a personal account. That matters less for F2M because escrow removes the buyer's advance-payment risk. The risk that remains for the farmer is a fake or unreliable buyer (time, transport, off-platform "send me a fee").
- Marketplace trust and safety: OLX engineering post dated 8 June 2024, https://tech.olx.in/?p=831. It flags listings priced far below a model's predicted price for human moderation, uses OCR and regex to catch phone numbers in ads, and states accuracy is a goal "so false positives do not impact genuine users". It gives no false-positive rate, no duplicate detection and no appeal process. Jiji's "every ad is moderated, ML blocks suspicious users" claim is a marketing piece (https://businesstoday.co.ke/jiji-kenya-marketplace-safety-features-attract-more-buyers-and-sellers/), not audited. I found no source describing duplicate-listing detection on Jiji or OLX.
- Shill bidding and collusion (academic, search snippets only, not full papers):
  - UCI Shill Bidding dataset, https://archive.ics.uci.edu/dataset/562. The features include bidder tendency (bidding mostly in a few sellers' auctions), bidding ratio, early bidding and winning ratio.
  - Seller-bidder affinity "shill score", https://arxiv.org/pdf/2111.08893 (NFT auctions).
  - Multi-seller collusion, https://arxiv.org/pdf/1812.10868.
  - Large-scale e-commerce shill bidder detection, https://arxiv.org/pdf/2204.02057.
  - The finding relevant to F2M is that concentration (one buyer almost only dealing with one farmer, or a pair that trade back and forth) is the usual signal. F2M is negotiation, not auction, so the matching risk is wash trades that inflate `deal` price observations.
- Shared and borrowed phones: GSMA, Empowering women micro-entrepreneurs with mobile: Ghana findings, February 2026 (https://www.gsma.com/solutions-and-impact/connectivity-for-good/mobile-for-development/wp-content/uploads/2026/03/Empowering-women-micro-entrepreneurs-with-mobile-Ghana-findings.pdf). Its qualitative sample explicitly includes people who use a phone they "owned or borrowed from someone else", and it defines owner as "sole or main use of a SIM". I found no Ghana prevalence figure for phone borrowing in the pages I read, so I cannot give a percentage. Also from search snippets only: mNutrition Ghana midline report (https://www.ids.ac.uk/wp-content/uploads/2019/02/mNutrition-Ghana-Qual-Midline-Report_after-DFID-reviewCross-FINAL-APPROVED.pdf) says phone access can be controlled by the owner and women may be especially affected. Treat "many farmers share a phone" as a design assumption, which the repo's own channels research also lists as open ("who shares phones").
- Detection statistics:
  - Modified z-score from the median and MAD, `M = 0.6745 * (x - median) / MAD`, with |M| above 3.5 as a potential outlier (Iglewicz and Hoaglin, quoted by NIST): https://itl.nist.gov/div898/handbook/eda/section3/eda35h.htm. I did not read the original monograph, so small-sample critical values are unverified.
  - A vendor claim says ordinary z-score can never flag an outlier in fewer than about 12 items (unverified). Use median/MAD, not mean/standard deviation.
  - CGAP / ITU notes: fraud controls add friction, up to two-thirds of declined card transactions may be false positives (McKinsey, secondary), and users who lose money to fraud trust providers less (CGAP/IPA surveys in Kenya, Rwanda, Uganda: https://www.cgap.org/research/publication/solutions-to-protect-consumers-fraud-in-digital-finance). I could not find CGAP text on thresholds for low-income users specifically.
- Wilson score interval for rates on small counts is standard statistics (my recall, unverified in this session). I computed the lower bounds below by hand.

### Ghana Data Protection Act, 2012 (Act 843), text read from the Act PDF (https://dataprotection.org.gh/wp-content/uploads/2025/05/data-protection-act-2012-act-843.pdf, text extracted locally)
- s.41 Rights in relation to automated decision-taking:
  - (1) a person may require by written notice that a decision which significantly affects them is not based solely on automatic processing.
  - (2) Even without notice, where a significant decision is based solely on that processing, the controller shall notify the person and, on written notice within 21 days, reconsider it. (3) The controller informs the person in writing of its steps within 21 days.
  - (4) Does not apply to a decision made in considering or performing a contract or authorised by an enactment. The contract exception means F2M's order handling may be outside s.41. I would still keep a human in every decision, but do not rely on that reading: ask the lawyer.
- s.24 Retention: no longer than necessary for the purpose unless law, a lawful purpose, contract or consent justifies it. s.24(4) is the key one: a record used to make a decision about a person must be kept long enough to let them ask for access to it. s.24(5)-(6): delete or de-identify at expiry, in a way that prevents reconstruction.
- s.26 Quality of information: data must be "complete, accurate, up to date and not misleading". Stale flags break this, so they must expire.
- s.33 Correction: a person may ask for inaccurate, misleading or excessive data to be corrected or deleted. If the controller refuses, it must attach a note that the request was made and not complied with.
- Also relevant (titles only seen in the contents list): s.20 consent and justification, s.22 collection for a specific purpose, s.23 being made aware of the purpose, s.28 security measures, s.27 registration. The repo's own research (`docs/research/telecom-and-regulation.md` section 4) already records that the owner has not registered or had a lawyer review. A Data Protection Bill was announced 9 March 2026; I found nothing showing it has passed (as recorded there).
- Existing privacy copy (`packages/core/src/domain/privacy.ts`, PRIVACY_VERSION `2026-12.4`) says nothing about risk checks or profiling, so a flag system needs a notice update and a version bump.

## 3. Design principles

1. A flag is a question for a human, not a finding. Wording is "Please look at...", never "suspected fraud".
2. No flag without minimum evidence. If counts are below the floor, the system shows nothing. "No flag" is the default.
3. Every flag lists its harmless explanations next to the evidence, and marks which are present, absent or unknown. A flag with one clear harmless explanation present is not raised.
4. Normalise first. Compare per kg using `units.kgPerUnit`. Informal units (`isInformal`) widen every tolerance by about 1.5x. An unusual unit is never a reason to flag.
5. Compare people with peers and with themselves, not with an absolute standard. A farmer on a borrowed phone looks the same as any other phone-identified farmer, and many farmers share a phone, so phone-level signals (same number, same MoMo number, calls at odd hours) are information only unless money and a second independent signal are involved.
6. Failure to reach someone is a help signal, not a trust signal. Poor connectivity creates missed calls, repeated USSD attempts and late answers. Those go to a "needs help" queue ("call her at another time, offer a callback"), never to a trust queue.
7. Separate system faults from person faults. If a failure rate across all users in the same hour or week jumps (a MoMo outage, a grader that downgrades everyone), raise one SYSTEM flag and suppress the person-level flags for that window.
8. Flags never reach matching, ranking, ratings or what buyers see. If a flag fed matching or a score it would become an automatic penalty by the back door. The existing driver-strike system (D-064) is an automatic penalty (two strikes in 30 days pause new offers for a week, reviewers can waive). Keep farmer and buyer flags entirely separate from it, and do not let a flag create a strike.
9. No flag may auto-ban, auto-cancel, auto-withhold payment, auto-change a price, or auto-accept, decline or commit anything. This matches VISION section 17 and the existing "check, never a block" listing prompt. Closing a flag automatically (because its condition stopped being true) is allowed. It does not act on the person.

### Evidence floor mechanics
- Rates: use the Wilson 95% lower bound. By hand: 3 of 5 is 0.23; 4 of 5 is 0.38; 4 of 6 is 0.30; 3 of 10 is 0.11; 5 of 10 is 0.24. Proposed rule: k of at least 3, n of at least 5, Wilson lower bound of at least 0.25, and at least 15 points above the platform's own rate for the same crop and period. At pilot scale the platform baseline itself is small, so below 30 completed orders in the window use the simple floor only and mark confidence `low`.
- Prices: median and MAD on log price per kg, per commodity and region, using non-`reference` observations from the last 90 days, at least 8 observations. Floor the MAD at 0.05 on the log scale so identical prices do not divide by zero. Flag on |M| above 3.5 AND a ratio of at least 2.5x either way. Fall back to national scope when the region has under 3 observations, as `estimatePrice` already does (`scope`). Do not flag when `confidence` is `reference` or `low`.
- A subject-level flag (about a person rather than a single listing) needs either two independent signal types, or one "hard" signal (ledger imbalance, two independent fraud reports against the same party).
- Dedupe and cool-down: one open flag per (rule, subject, window). A dismissed flag silences that rule for that subject for 60 days unless the evidence count doubles. Track the dismissal rate per rule. A rule dismissed more than 70% of the time over at least 20 reviews gets retuned or retired.
- Run in shadow mode for the whole simulated pilot first: write flags, show them to no one, record which would have fired on made-up users, then check them by hand.

## 4. Review workflow

- Severity means how soon a human should look, based on money at stake and number of signals. It is not a measure of guilt.
  - `info`: shown on the person's page only. Not in the queue.
  - `check`: in the queue, answer within a few days.
  - `urgent`: money is held or in flight AND two signals or one hard signal. Same-day.
- Every flag carries a one-sentence reason in plain English that a reviewer could read aloud to the person. Example: "Kofi has 4 of his last 6 accepted orders end after the buyer paid and he did not hand over the produce (3 in the last 30 days)." The sentence is generated from a fixed template per rule, filled with counts. It is not model-written.
- Reviewer actions, all manual and all recorded with `reviewerOf`:
  - Dismiss with a note (at least 3 characters, as cases require). Mark confirmed with a note. Ask for more information: this opens or links a support case.
  - Phone the person (the existing callback/help flow).
  - Add a private note.
  - Set a verification level (existing `setVerification`, append-only).
  - Pause a listing or payment by hand through existing admin tools, as a deliberate, logged human decision. Whatever the reviewer does is a separate act from the flag.
- Appeal and correction: the person can contact support (existing `support_cases`, category `other`) or ask for correction (Act s.33). If a reviewer takes any action that affects them (a lowered standing, a held listing or payment), they are told in plain words what was seen and how to ask for a reconsideration, and the reconsideration is done by a different reviewer where staff numbers allow. A 21-day reply window is a sensible target by analogy with s.41(2), not a legal requirement for this case (unverified).
- Open policy question: the manual payment rail (`PAYMENT_PROVIDER=manual`) has a reviewer send money by hand. A flag showing on that payment task ("payout number changed 2 days ago") lets the reviewer choose to confirm by call first. The system must not hold the payment itself. If the owner wants "confirm by call before paying a changed number" as a standing rule for everyone, that is a payment policy, not a flag, and needs the owner's decision.

## 5. Data protection design for flags

- Flags are profiling of identifiable people. Treat them as personal data about a decision.
- Store only: rule code and version, subject kind and id, severity, status, the filled sentence, the evidence as ids and counts (lot ids, contract ids, number of events), reviewer, outcome note, timestamps. Do not store transcripts, audio, photos, device identifiers or free text copied from a person's messages.
- Purpose: preventing fraud and protecting trade parties. Say so in the privacy notice (version bump) in each language, including that staff look at unusual patterns and a human decides.
- Retention (my proposals, for the owner and a lawyer to set):
  - Open flags: until resolved.
  - Dismissed flags: de-identify or delete after 90 days.
  - Confirmed flags that led to an action: keep as long as the underlying order or claim records, and at least long enough for the person to ask for access (s.24(4)).
  - Auto-closed flags: delete after 30 days.
  - Flag evidence rows reference live records only, so deletion of a person's account also clears their flags, except where the flag is part of a retained claim or case record (the same rule `privacy.ts` already applies to orders and claims).
- Access and export: include flags about the person in the existing data export (`domain/privacy.ts`). A person asking "do you have anything flagged about me" gets the sentence and the outcome, but not the private reviewer note or the other party's identity.
- Accuracy (s.26): auto-close a flag when its trigger no longer holds, and show "last evaluated at".
- Access control: `authAdmin` only. Never shown to buyers, drivers or other farmers. Never used in matching.
- Not legal advice. The repo already says no lawyer has reviewed anything and registration has not been done.

## 6. Rules

Notation: "window" = 90 days unless stated. All rules compare per kg after unit conversion. "Needs adding" means no such column exists today.

### R1 Price far from market (lot ask) - category: help / info
- Plain reason: "This asking price is about N times the usual price for this crop in this region (usual GHS X to Y per kg)."
- Trigger: `priceGuidance` verdict `very_high` or `very_low` (stretch of at least 2 outside the band) AND ratio of at least 2.5x either way AND |modified z| above 3.5 on log price per kg AND `estimate.confidence` in (`medium`, `high`) AND at least 8 live observations. Computed on `lots.askingPricePerKg` (derived from `askingPricePerUnit / units.kgPerUnit`).
- Minimum evidence: the numbers above. Does not fire on `reference` or `low` confidence.
- Severity: `info`. A low ask goes to the "help" list (the farmer may be underselling, may have been pressured, or typed a slip). A high ask is noise unless R9 also fires.
- Unit check: before flagging, test whether the price would fall in band under another unit of the same commodity (for example, per bag typed as per crate). If so, record "likely unit slip, suggested unit: ..." and do not flag. The existing voice check already catches 8x slips and asks the farmer.
- Reviewer action: usually nothing. Optionally call to confirm the price. Never change it.
- False-positive risks: market genuinely moved, thin regional data, quality or variety premium, informal unit sizes differing by town, seed `reference` data. A farmer who confirmed the price at the prompt already answered the question.

### R2 Quantity looks unusual for this farmer - category: check
- Plain reason: "This lot is N times larger than the biggest she has listed before (X kg) and larger than most lots of this crop on F2M."
- Trigger: lot `quantityKg` greater than 5 times the farmer's own maximum from prior lots of that commodity (needs at least 3 prior lots), AND above the platform 95th percentile for that commodity (needs at least 20 lots on the platform). For a farmer with fewer than 3 prior lots, compare only with the platform percentile and require 2 times the 95th percentile.
- Hard cap alternative with no history: a single lot above a stated vehicle capacity (the value must come from the owner; I do not have one) goes to `info` only.
- Minimum evidence: 20 platform lots for that crop, plus the history condition above.
- Severity: `info`, or `check` if offers already exist or an order is funded.
- Reviewer action: call to confirm quantity and where it is stored. Check whether it is a group or aggregator listing.
- False-positive risks: a good season, forward listings (`readyDate` in the future), a farmer listing for neighbours or for a group (organisation members), a unit of different size than assumed (informal unit). Land area would make this much better but is not collected: needs adding `farmers.farmSizeAcres` (optional, farmer-stated), and I would not require it.

### R3 Possible duplicate listing - category: check
- Plain reason: "She has two open lots of the same crop with almost the same quantity, made N hours apart. It may be one lot listed twice."
- Trigger: same `farmerId` and `commodityId`, both lots in `registered` or `matched`, quantity within 10% of each other (`quantityKg`), `createdAt` within 72 hours, and same `community` or null community. Cross-farmer variant: same commodity, same `community`, quantity within 5%, price within 5%, created within 7 days, different farmers.
- Minimum evidence: 2 lots (same farmer) or 2 lots plus a shared contact or MoMo number (cross-farmer).
- Severity: `info` for same-farmer unless both lots receive offers; `check` when both lots have open offers or contracts, or `urgent` if both are funded.
- Reviewer action: ask the farmer (by call) whether it is the same produce, and withdraw one by their request (their act, via existing withdraw).
- False-positive risks: two real batches, USSD or voice retry after a timeout or dropped call (the farmer re-listing because the confirmation never arrived: very likely on poor connectivity), listing the same crop in two channels. Add an idempotency key on lots created via USSD/IVR (needs adding) and suppress when the second lot is from a retry within 10 minutes of a failed session.

### R4 Same produce committed twice - category: urgent integrity flag
- Plain reason: "Orders on this lot add up to more than the lot holds (X kg ordered, Y kg listed)."
- Trigger: sum of `contracts.quantityKg` for the same `lotId` in non-terminal states (`ACCEPTED` through `DELIVERED`, `CLAIMED`) greater than `lots.quantityKg` + 1% rounding; or a lot in `withdrawn`/`expired` with a contract in `FUNDS_HELD` or later.
- Minimum evidence: none beyond the arithmetic. This is a "hard" signal, and probably a bug rather than a person.
- Severity: `urgent` (money held).
- Reviewer action: check the lot and orders; engineering is told. Not attributed to the farmer.
- False-positive risks: rounding from unit conversion, combined orders (`organisations`, `combinedMinKg`) where parts are cancelled in the same moment.

### R5 Repeated farmer-side failure after a buyer committed - category: check
- Plain reason: "Of her last N accepted orders, K ended because the produce was not handed over (pickup window missed, or she withdrew after the buyer paid)."
- Trigger: among the farmer's contracts that reached `ACCEPTED` or `FUNDS_HELD` in the window, count those that ended with farmer-side cause: (a) `FUNDS_HELD>CANCELLED_REFUNDED` (pickup window missed, set by the system), (b) `LOT_WITHDRAWN` by the farmer after `CONTRACT_ACCEPTED`/`FUNDS_HELD`, (c) `DECLINED` after the buyer had paid. Exclude any order where the cause was buyer-side or carrier-side: a `DRIVER_RELEASED`, `DRIVER_AT_PICKUP` missing, buyer-requested change, an open support case in category `cancellation` or `delivery` filed by the farmer before the end date, or a `weather`-type reason if a reason code is added.
- Minimum evidence: n of at least 5 committed orders, k of at least 3 failures, Wilson lower bound of at least 0.25, at least 2 of the failures in the last 30 days.
- Severity: `check`; `urgent` only if a currently funded order for the same farmer is at risk and a second signal (R6 or R8) also fires.
- Reviewer action: call the farmer, ask what happened, check whether a phone is shared or the farmer is hard to reach, offer help (transport, callback times), and optionally set a verification note. Never cancel or penalise automatically.
- False-positive risks: missed pickups caused by the driver or the buyer, a farm with poor road access, a harvest that failed, farmers who cannot see or answer SMS reminders. The cause cannot be told apart today. Needs adding: `contracts.endedBy` ('farmer', 'buyer', 'driver', 'system') and `contracts.endReasonKey` set at the transition (`transitionContract` already receives the actor and a payload). Until then, this rule is unreliable and should stay in shadow mode.

### R6 Repeated buyer-side failure - category: check
- Plain reason: "Of this buyer's last N accepted offers, K were never paid for or were cancelled after the farmer agreed."
- Trigger: buyer's contracts that reached `ACCEPTED` in the window; count `FUNDING_FAILED`/`CANCELLED` with `fundingAttempts` at least 2, plus buyer withdrawals after the farmer's acceptance (`offer_events` action `withdraw` by `buyer` after a farmer `accept` or `counter`).
- Minimum evidence: n of at least 4, k of at least 3, Wilson lower bound of at least 0.25. A new buyer with 2 of 2 failures is only `info`.
- Suppress when the platform-wide funding failure rate in the same hour is above 30% (a MoMo outage), or when the failure payment status carries a provider error rather than a user error (needs the failure reason from `payments`; I did not check whether it is stored).
- Severity: `check`. `urgent` if the same buyer has 3 or more farmers waiting on unpaid accepted offers at once (a "fake buyer" mass-commit pattern, escrow prevents money loss but not wasted pickups).
- Reviewer action: contact the buyer, check `momo_name` verification, optionally lower their standing (append-only verification) by hand.
- False-positive risks: insufficient balance, network trouble, buyer buying through a corporate approval step.

### R7 Too-good buyer - category: check
- Plain reason: "A new buyer is bidding about N times the usual price on K lots from different farmers."
- Trigger: buyer account under 14 days old with level `unverified` (latest `verifications` row or none), at least 3 distinct offers or bids on at least 3 different farmers' lots with price per kg at least 1.8 times the market median (R1 numbers), and no funded order yet.
- Minimum evidence: the 3 offers above, `estimate.confidence` at least `medium`.
- Severity: `check`.
- Reviewer action: verify the buyer (phone, MoMo name match) before farmers lose time; look for off-platform payment requests in support cases.
- False-positive risks: a real buyer short of stock before a festival, mistaken price units, a deliberately generous buyer, scarcity pricing. Low impact if reviewed quickly.

### R8 Pattern of claims - category: check
- Plain reason (buyer side): "This buyer raised a claim on K of their last N delivered orders, and F of them were refused after review." Farmer side: "K of her last N delivered orders ended with a short-weight claim that was accepted."
- Trigger: from `order_claims` joined to contracts in `RECEIVED`/`SETTLED`/`CLAIMED`: claim rate Wilson lower bound of at least 0.25 AND at least 2 claims resolved with `finalDeduction` below `proposedDeduction` (buyer side), or at least 2 accepted `short_weight` claims (farmer side). Minimum n of 5 delivered orders.
- Severity: `check`.
- Reviewer action: read the claims, check whether the same driver appears in each (use driver data, so the cause may be transport), check photos and inspections.
- False-positive risks: perishables, a single bad driver, a genuinely poor season, unit disagreements (informal unit size is the most common cause of a "short weight"). Add the carrier as a split key: if one driver explains at least 2 of the claims, flag the driver pattern for review instead of the farmer.

### R9 Grade much lower than declared, repeatedly - category: check
- Plain reason: "K of her last N graded orders came out at least two bands below the grade she declared."
- Trigger: `contracts.finalGrade` at least 2 bands below `lots.declaredBand`, only for lots with `qualityDeclared = true` (the short voice listing writes a neutral placeholder band, so those are excluded), in at least 3 of the last 5 graded orders (n of at least 4).
- Suppress when `gradings.provider` is `mock`, when `gradings.confidence` is below 0.6, or when the share of all farmers' orders downgraded in the same week is above 40% (then raise a SYSTEM flag about the grader).
- Severity: `info`, `check` if a dispute (`DISPUTED`) exists.
- Reviewer action: offer an independent inspection (existing `inspections`), check photos for light and angle. This is the case where the farmer's appeal path to an inspector already exists.
- False-positive risks: AI grader bias, photo quality (phone cameras, upload on weak data), a different rubric version, perishable crops degrading in transit. Phones with poor connectivity upload low-quality photos, which lowers grades. This rule is easy to turn into unfair treatment of poor-connectivity farmers, so it must go to inspection, not to a standing change.

### R10 Contact or payout number shared across people - category: info or check
- Plain reason: "These N accounts all use the same mobile-money number." or "The farmer and the buyer in this order use the same phone or mobile-money number."
- Trigger A (farmers): the same `momoMsisdn` on at least 3 farmer accounts that are not in the same `organisations` membership and not in the same `community`. Trigger B (self-dealing): `farmers.phone` or `momoMsisdn` equals `buyers.phone` or `momoMsisdn` for the two sides of one contract or offer, or two accounts that rate each other (`ratings`) at least twice with no other counterparties.
- Minimum evidence: A needs 3 accounts. B needs just one contract and is a hard signal when a payment moved.
- Severity: A `info`. B `check`; `urgent` if funds are held.
- Reviewer action: ask about the relationship. Shared MoMo among family or a group is normal. The concern with B is circular money, fake reviews or fake deals feeding R11.
- False-positive risks: A is the most common benign pattern in the target population (family or cooperative paying through one agent, a village MoMo agent used by many farmers, a farmer who is also a buyer). Never tell the person the number is "suspicious".

### R11 Manipulated price signal - category: check
- Plain reason: "This deal or set of asks moved the market price for this crop by N%, and one person or pair accounts for most of the weight."
- Trigger: (a) a `deal` observation (weight 1.0) more than 2x from the median where the same buyer-farmer pair has at least 3 deals in 60 days; or (b) one actor (derived from `refId` through lot/offer) supplies more than 40% of the total weight in the current `estimatePrice` basis, with at least 5 observations from that actor in 14 days. Needs adding: a derived actor id on `price_observations` (or a view).
- Minimum evidence: 3 deals or 5 observations as stated, `count` of at least 8 in the pool.
- Severity: `check`.
- Reviewer action: look at the deals and the pair; mark observations as excluded from the estimate by a human decision (needs adding: `price_observations.excludedBy/excludedAt`). No automatic repricing.
- False-positive risks: a real regular pair trading at a contract price, a genuine price jump after a shortage, a single large seller.

### R12 Several independent fraud reports - category: urgent hard signal
- Plain reason: "Two or more different people reported this account as fraudulent in the last 30 days."
- Trigger: at least 2 `support_cases` with `category = 'fraud'` against the same subject (needs adding: a `subjectKind/subjectId` target on cases, since a case only records reporter and contract, so the target is derived from `contractId` for now), from different reporters with different phones who are not in the same organisation, within 30 days.
- Minimum evidence: 2 independent reporters.
- Severity: `urgent` if either report involves a funded order, else `check`.
- Reviewer action: read both cases, call both reporters, look at R5, R6, R7, R10 for the same subject.
- False-positive risks: a retaliatory or mistaken report, two reports by family members, a dispute that is really a quality complaint.

### R13 Payout number changed shortly before payment (SIM-swap and account-takeover proxy) - category: urgent check
- Plain reason: "The mobile-money number for this payment was changed N days ago."
- Trigger: payout destination (`farmers.momoMsisdn` or the `counterpartyMsisdn` on a `payments` row) differs from the value at the last 3 completed payouts, or was changed within 7 days before the release, or the number was changed and a new web login (`accounts` row with a new `auth_user_id` on the same phone) appeared within 24 hours. Needs adding: a change log for `momoMsisdn` (`momo_changes` with old, new, channel, time). Whether the farmer can change it at all today is not something I checked.
- Minimum evidence: one change event plus an imminent payout.
- Severity: `urgent`, because the money is about to move.
- Reviewer action: shown on the payment task so the reviewer chooses to confirm by call to the old number first. See the open policy question in section 4. Real SIM-swap detection needs the mobile operator (the GSMA Open Gateway "SIM Swap" API is something I know of from general knowledge and did not verify, and the pilot cannot use it).
- False-positive risks: a farmer who legitimately changed MoMo number or lost a phone (common), a farmer moving to a spouse's number. A false positive here delays the farmer's money: the cost of review must be quick and the person must be told why in plain words.

### R14 New account bursts - category: info
- Plain reason: "This new account listed N lots of M different crops in its first day."
- Trigger: account under 7 days old, at least 6 lots or at least 3 commodities within 24 hours, and no `organisations` membership.
- Minimum evidence: 6 lots.
- Severity: `info`.
- Reviewer action: look at the lots together with R3 and R2.
- False-positive risks: first-day enthusiasm, an agent or aggregator listing for several farmers (kind `agent`), or a group listing. Signup is open by decision D-062, so this cannot distinguish bots and shared use from real people. Keep it `info`.

### R15 Seller cannot be reached - category: HELP, not trust
- Plain reason: "Buyers or F2M tried to reach her N times and it did not connect."
- Trigger: a farmer with an open, funded or accepted contract and at least 3 `voice_calls` with `status` `no_answer` or `failed` over at least 2 different days, or SMS reminder (`reminderSentAt`) sent with no response in 48 hours.
- Minimum evidence: 3 attempts over 2 days.
- Severity: `check`, in the help queue.
- Reviewer action: try another time or channel, contact the group representative (organisation), arrange a visit, and tell the buyer there is a delay, not that the seller is unreliable.
- False-positive risks: this is exactly the poor-connectivity case. It must never feed R5 or any trust score by itself. Keep it in a separate "needs help" category in the API and the screen.

### R16 Group representative anomalies - later
- Idea only: groups whose members' answers all arrive within seconds of each other, or all through one session, suggest the representative answered for them (`organisation_members.answeredAt`, `answerChannel`). It needs device or IP evidence that F2M does not collect and should not. Park it, and rely on members' own yes/no and on R12.

## 7. API shape for `GET flags` (staff)

Follow `admin.ts`: `app.authAdmin`, zod-parsed query, actor from `reviewerOf(req)`.

```
GET /admin/flags?status=open|in_review|dismissed|confirmed|auto_closed
               &severity=info,check,urgent
               &category=trust|help|system
               &rule=R5_farmer_failure
               &subjectKind=farmer|buyer|driver&subjectId=...
               &shadow=0|1            (shadow flags only for engineering)
               &cursor=...&limit=50
200 {
  "rulesVersion": "2026-12.1",
  "counts": { "open": 12, "urgent": 1, "help": 3 },
  "flags": [{
    "id": "flg_...",
    "rule": "R5_farmer_failure",
    "category": "trust",
    "severity": "check",
    "status": "open",
    "subject": { "kind": "farmer", "id": "...", "name": "Kofi A.", "phoneTail": "4821", "regionCode": "..." },
    "sentence": "Of his last 6 accepted orders, 4 ended because the produce was not handed over (3 in the last 30 days).",
    "evidence": [
      { "label": "Orders accepted in 90 days", "value": 6 },
      { "label": "Ended farmer-side", "value": 4, "refs": [{ "type": "contract", "id": "..." }] }
    ],
    "minimumEvidence": { "needed": "n>=5, k>=3, Wilson lower bound>=0.25", "found": "n=6, k=4, lower=0.30", "confidence": "low|medium|high" },
    "harmlessExplanations": [
      { "key": "carrier_fault", "label": "A driver gave the job back on any of these orders", "state": "absent" },
      { "key": "shared_phone", "label": "This phone number is used by more than one account", "state": "unknown" },
      { "key": "unreachable", "label": "Calls to this number failed repeatedly", "state": "present" }
    ],
    "moneyAtStake": { "amount": 124000, "contractIds": ["..."] },
    "relatedCaseIds": ["..."],
    "firstSeenAt": 0, "lastEvaluatedAt": 0, "expiresAt": 0,
    "suggestedActions": [ "call_person", "open_case", "set_verification_note", "dismiss" ]
  }],
  "nextCursor": "..."
}

GET  /admin/flags/:id                 same as above plus history (append-only flag_events)
GET  /admin/people/:kind/:id/flags    all flags for one person, including dismissed
POST /admin/flags/:id  { status: "in_review"|"dismissed"|"confirmed", note: string (3..500), actionTaken?: string }
```
- Nothing in these routes changes money, listings, prices or accounts. Actions stay on the existing admin routes (verification, cases, payments, refunds).
- Storage idea: `risk_flags` (rule, rulesVersion, subjectKind, subjectId, severity, category, status, sentence, evidence JSON of ids and counts, dedupeKey unique, shadow boolean, firstSeenAt, lastEvaluatedAt, expiresAt) and append-only `risk_flag_events` (like `support_case_events`). Evaluate on a schedule and store the last run in `settings`, as the price feed already does on serverless.

## 8. Order of work (my suggestion)
1. Add `contracts.endedBy` and `endReason`, a lot idempotency key, a `momoMsisdn` change log. Without the first, the repeated-cancellation rules are not reliable.
2. Build R1, R3, R4, R6 first (data exists or is nearly there), shadow mode only.
3. Then R5, R8, R9, R10, R12 once enough simulated orders exist to calibrate.
4. R13 only after the owner decides the payment policy question.
5. Privacy notice text and a lawyer's view of the s.41 contract exception before real users.

## 9. What I could not verify
- Any Ghana-specific prevalence of phone sharing or borrowing (no figure found).
- The Bank of Ghana's own report (only press summaries, which disagree with each other on baselines).
- Primary text of the Iglewicz-Hoaglin monograph; small-sample critical values.
- Whether `payments` stores a provider failure code, whether farmers can change `momoMsisdn`, and whether `photos` has any hash (not checked).
- How Jiji or OLX detect duplicate listings (no source).
- All thresholds in the rules are proposals with no data behind them.
