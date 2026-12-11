# Research and recommendations

8 December 2026. This answers the "research, then recommend" steps of [VISION.md](../VISION.md). It is desk research and a code audit. **Nobody was interviewed and nothing was tested with farmers.** Sources, dates and strength of evidence are in each report; the lines below are recommendations drawn from them.

| Report | Covers |
|---|---|
| [gap-analysis.md](gap-analysis.md) | The code against the brief, requirement by requirement (taken before the fixes listed under "Order of work") |
| [value-chain-and-competitors.md](value-chain-and-competitors.md) | Who does what, evidenced problems, Farmerline, Esoko, Kudu, Twiga, AgroCenta |
| [channels-and-field-study.md](channels-and-field-study.md) | USSD, keypad voice, conversational voice, human help; field study plan |
| [telecom-and-regulation.md](telecom-and-regulation.md) | Numbers, short codes, data protection, electronic records, questions for operators |
| [ussd-sessions.md](ussd-sessions.md) | How long a USSD session lasts, how Africa's Talking reports its end, and picking up a cut-off listing |
| [language-technology.md](language-technology.md) | What each language can do today, and the licences |
| [data-sources.md](data-sources.md) | Prices, weather, grades, markets, transport |

## What the evidence changes

1. **Keypad voice is the baseline; free speech is earned.** In a study of 45 farmers in India, 74% finished by keypad and 61% by speech (old, single-word commands). Published error rates for Ghanaian languages are high. Turn conversational voice on per language, after it passes a test on real phone audio.
2. **A person must be reachable.** Evidence favours human operators, and no automated line should be the only way in. This moves "ask for a person" well ahead of where the brief's stages put it.
3. **Traders and aggregators are users, not obstacles.** In Uganda's Kudu trial, fewer than 2% of farmers given access completed a trade themselves, while traders used it and farmers still gained through the market.
4. **Do not own trucks, stock or warehouses.** Twiga's operating company entered administration in August 2026.
5. **A "bag" is not a weight.** Official 2026 figures show the same maize sack differing by about half between regions.
6. **Count completed sales and prices received,** never registrations or listings.

## Recommended first release

| Choice | Recommendation | Trade-off |
|---|---|---|
| Crop | Maize | Storable and sold in bags. A mid-2026 glut means buyers must be lined up before farmers list |
| Place | One Twi-speaking maize area (near Techiman or Ejura) | More speech resources. Garu stays the demonstration story: Kusaal is less ready, and nearby Bawku was under curfew in August 2026 |
| Farmers | Individuals plus one or two existing groups, with a lead farmer who helps | Reaches people who will not use a menu alone |
| Buyers | A few named traders or processors, agreed in advance | Slower to start; avoids listings nobody answers |
| Channels | One ordinary number (keypad, speech as an extra), callback by a person, USSD for short tasks, web for buyers and staff | Less impressive than open conversation, more likely to finish |
| Languages | English and Twi first; Kusaal, Dagbani, Ewe after speaker review; hold Hausa | Fewer languages, fewer wrong words |
| Build | Keep the single modular server and shared domain code | Splitting into services would cost effort and buy nothing at this size |

## Order of work

**Fixed after the audit**
- Made-up sample prices are labelled as samples and no longer price a listing or call it fair.
- The buyer's lowest grade is enforced.
- Crop and unit names that were wrong or shared one word now show English.
- Callers are told they are recorded; the privacy notice matches when buyers see a number.
- Deleting an account removes the recordings F2M holds.

**Being built**
- Keep a spoken town, read back before publishing, keypad fallback, ask for a callback.
- Farmer groups and one combined order.
- "Not yet verified" labels and screens for the above.

**Next, no money needed**
- Native speakers check crop, unit and money words first, then the menus.
- A weekly price collection by one person per market, fed into the price intake the server already has.
- Keep the buyer's own unit on requests, and weights per region rather than one national figure.
- Record listings entered by an agent under the agent's name.

## Needs the owner, money or an outside party

| What | Why | Note |
|---|---|---|
| Register a company, then with the Data Protection Commission | Processing personal data without it is an offence | Fee likely GHS 1,170 once 50 people are recorded |
| Ask the NCA in writing whether a value added service registration is needed | It would cost GHS 15,000 to start and require 30% Ghanaian shareholding | Questions are written out in the telecom report |
| Quotes for a number and USSD code | Nothing is assigned yet | Africa's Talking pages refused a re-check; their prices are from August 2026 |
| A lawyer | Consent wording, recording, processing abroad, agreements | |
| A licensed payment provider | No money moves today | Ask about Bank of Ghana Notice 43 |
| Check the speech licence before charging any fee | The language Space is labelled non-commercial (CC BY-NC 4.0), and some of its models may be too | Open question for a lawyer |
| Ethics review before a formal study | The University of Ghana committee lists US$500 | A university partner may help |

## Decisions waiting

1. **Should a person approve a web login before it attaches to a farmer who joined by phone?** Signup is open and buyers can see these farmers' numbers, so someone could register one and take over the account.
2. **Pilot place and crop:** accept the recommendation above, or start in the north.
3. **"Verified":** it should not rest on looking at a Ghana Card (a 2026 rule, known from press reports). Use a field visit, or a paid identity check.

## What is simulated

Telephone calls, USSD, SMS, payments, drivers and photo grading run on stand-ins. Speech and translation use the owner's language Space; its accuracy on live calls has never been measured. See [DEMO.md](../DEMO.md).
