# Phone channels: evidence, first design and field study

Desk research, 8 December 2026 (research areas 3 and 8 and section 14 of [VISION.md](../VISION.md)). **No users were tested.** Everything in sections 3 to 5 is a proposal.

**Evidence strength:** **Strong** = controlled or large study, page read. **Moderate** = small or single-setting study. **Weak** = old, vendor, or search summary only. Numbers in brackets point to the source table at the end.

## 0. Conclusions that matter for the build

1. **Make recorded prompts with keypad answers the baseline, not free speech.** The one farmer experiment read found keypad completion beat speech [1].
2. **Do not enable conversational voice in a language until it passes a test on telephone audio.** Published error rates for Ghanaian languages are high and rise sharply outside the training domain [6][7][8].
3. **Keep a human fallback from day one.** Live operators were far more accurate than text entry [2]; Ghanaian farmers said they preferred a person to an automated line [4].
4. **USSD is for short tasks by people who can read.** It should not be the only way to list or to accept an offer [2][9].
5. **Automated calls alone will miss people**, especially women, rural and older people [3][5].

## 1. Evidence

| Finding | Strength and limits |
|---|---|
| 45 farmers in Gujarat: task completion 74% keypad vs 61% speech; 81% vs 38% reported no difficulty giving input. Recognition was 94% accurate, yet completion fell from 67% to 42% when an error occurred. The most educated group did better with speech [1] | Moderate. Single-word commands, not conversation; 2009 or earlier |
| Another study (health workers, Pakistan) found speech beat touch-tone [10] | Weak here: search summary only. So the result depends on design and users |
| Low-literacy users in India: 0% completed a mobile banking task by text menus, 72% by spoken dialogue, 100% by a graphical interface; speech users who succeeded were faster. 56 of 90 subjects in four countries (including Kenya and South Africa) could not at first navigate menu trees [2] | Moderate. Small; graphical interface needs a better phone |
| Health data entry: error about 4.2 to 4.5% by forms or SMS, about 0.5% by live operator [2] | Moderate. 13 literate workers |
| Ghana automated voice survey in five languages: response rate 21 to 31%; 9,469 of 16,003 participants finished; fewer women, rural and older people; random language order kept more callers [3] | Strong. A survey call, not a service the person asked for |
| Ghana farmers (150 surveyed, July 2014): 80% had their own phone; most preferred voice to text (2 to 11% chose text); preferred a person to an automated system; some northern women went through husbands or sons [4] | Weak to Moderate. Small, not representative, 12 years old |
| Pushed advisory calls in Ethiopia (2019): pick-up about 34%, listening 87 to 92% once answered. In Uganda (2020) a woman's voice raised women's pick-up [5] | Moderate. Advice, not offers; narrator results differ by country |
| Akan speech recognition: best about 30% word error on its own kind of speech; often 60 to over 90% on other kinds [6] | Moderate. Preprint; not telephone listing speech |
| Ewe: best 38% word error on a new benchmark [7]. Ewe fell from 109% to 65% after domain tuning in a health study [8] | Moderate. Preprints |
| Public speech data: about 100 transcribed hours each for Akan, Ewe, Dagbani, Dagaare, from picture descriptions recorded on Android [11] | Strong on what exists; not farm or phone-call speech |
| Five AI advisory pilots (Kenya, Bihar): replies under 5 seconds hard to keep; weak local-language recognition and translation limit quality [12] | Moderate |
| USSD sessions end after about 150 to 180 seconds; people who cannot read need a helper [9] | Weak (Ghana vendor). Confirm limits with each operator |
| Farmers may "beep" (ring once) so the service calls back and bears the cost [13] | Moderate |

**Not found:** any trial comparing USSD, keypad voice menus, conversational voice and a human on the same farm task in Africa; any error rate for Kusaal or Gurene (not searched in depth; see [language-technology.md](language-technology.md)); phone-service evidence for farmers with disabilities (one GSMA figure on lower phone ownership was seen only as a search summary and is not relied on).

## 2. Comparison

Ratings are my judgement from the evidence above, not measurements.

| | USSD | Recorded keypad voice | Conversational voice | Human on the phone |
|---|---|---|---|---|
| Literacy needed | Reading, in a limited script | Digits only | None to speak | None |
| Usability for first-time users | Poor if they cannot read [2] | Learnable if menus are shallow [1] | Natural, but errors are hard to recover from [1] | Best liked [4], accurate [2] |
| Completion evidence | None found for farmers | 74% in one study [1] | None for free speech with farmers | High accuracy, small study [2] |
| Network | Signalling channel, no data; session limit | Voice call | Voice call; audio quality and delay matter | Voice call |
| Languages | Text needs translation and compact spelling | Any language with a recorded speaker | Only where recognition passes testing | Whatever staff speak |
| Running cost | Monthly code fee plus per session | Number rental plus minutes | The same plus computing and error handling | Staff time, the dearest per call |
| Build complexity | Low | Low to medium | High | Low software, high operations |

**Costs** as recorded in [COSTS.md](../COSTS.md), checked 24 August 2026 against [Africa's Talking](https://africastalking.com/pricing) rate cards (the page refused a re-check today): shared USSD code GHS 900 a month, GHS 0.03 a session, USD 100 deposit; voice number GHS 575 once and GHS 345 a month; outgoing calls GHS 0.20 a minute. Short codes need an application to the [National Communications Authority](https://nca.org.gh/numbering-sim-m2m-short-codes-etc/); see [telecom-and-regulation.md](telecom-and-regulation.md).

## 3. Recommended initial design

1. **One ordinary number.** Missed call, then call back, so the farmer pays nothing (test whether people accept it).
2. **Language first**, each named in its own tongue; remember it for that number, but confirm who is calling because phones are shared.
3. **Keypad spine:** at most three choices per menu, two levels, and say exactly when to speak or press. Participants in [1] often missed the beep.
4. **Speech as an addition:** "Tell us what you have" records the farmer's words. A person reads or hears the recording and completes the draft until recognition passes the gate.
5. **Numbers by keypad** (quantity, price); **crop and place** by short list or recording. **Confirm by 1 = yes, 2 = correct it**, reading back unit and price.
6. **Press 0 for a person**, or request a callback with a stated time. After two failures, offer it unasked.
7. **Offers:** call with retries at chosen hours; SMS only as a written copy. No answer is never acceptance.
8. **USSD:** check status, accept or reject, report a problem; a short list-for-sale flow for readers. Save after every screen.
9. **Assisted entry:** an agent or lead farmer may enter a listing, recorded under their own name; the farmer confirms by a call to her.
10. **One record** across all channels.

**This departs from the staging in VISION.md section 15:** build keypad voice and human fallback before, or alongside, conversational voice.

**Gate for conversational voice, per language (proposed thresholds, not from research):** on recorded GSM calls from at least 12 target speakers, at least 90% of crop, quantity, unit, price and place fields right before confirmation; no wrong listing confirmed in testing; task completion no more than 10 points below keypad. With 12 people this is a screen, not proof.

## 4. Field study plan

**Questions:** Which channel lets which farmers list and answer an offer correctly? Where does each fail? What does a successful interaction cost? Which first crop, place and users?

### Where
- **Site A:** a Twi-speaking maize area near Techiman or Ejura. More speech resources, and local maize measures differ [14].
- **Site B:** a northern site with another language: Dagbani near Tamale, or Kusaal around Garu **only** after a security check and with a trusted local partner. Bawku and surrounding communities were still under a night curfew in August 2026 [15]; whether Garu is affected is open.
- Choose sites where the team already has an introduction and a native speaker. Without that, run one site properly.

### Stages and sample (small enough without funding)

| Stage | People | What |
|---|---|---|
| A. Context | Per site: 8 farmers, 2 group leaders, 4 traders, aggregators or buyers | How sales happen now, units, phones, trust |
| B. Fix the prototypes | 5 farmers per site, two rounds (new people each) | Watch, fix, repeat. Qualitative only |
| C. Compare channels | 24 farmers, 12 per site and language | Each does the tasks in all four channels; rotate order so each channel comes first equally often |
| D. Repeat use | The same 24, 7 to 14 days later | Same tasks by phone, no coaching |
| E. Live check (needs money) | 20 to 30 volunteers for one month | Real number and USSD code: network failures, call-backs, true cost |

**Mix per 12 in stage C (targets):** at least 6 women; 4 aged 50 or over; 6 who do not read English comfortably; 6 with basic or feature phones; 4 in a farmer group and 4 not. Invite people with disabilities and ask what help they need; record the help, not a diagnosis. Do not recruit only through one group leader or phone owners.

**What small numbers can show:** at 50% completion, the 95% margin is about ±25 points with 12 people and ±19 with 24 (calculated, Wilson interval). Only large differences will be visible. Report counts ("9 of 12"), not percentages alone.

### Tasks (made-up produce, clearly practice)
1. List produce: crop, quantity, local unit, price, place. Give the scenario by picture and speech, not written text; then once with the farmer's own words.
2. Correct a deliberately wrong read-back.
3. Hear an offer and accept, reject or counter.
4. Check the listing's status, and ask for a person.

### Running it without live telephone services
- **Keypad voice:** a team member plays recorded prompts down an ordinary call; an observer beside the farmer reports each key. **Conversational:** the same, with the team member responding by fixed rules, **and** the recordings run through real recognisers afterwards. Report the two separately; a human-played system is not recognition.
- **USSD:** the provider sandbox is simulator-only ([COSTS.md](../COSTS.md)), so show it on a screen. Results are provisional.
- **Human:** the farmer calls a team member who fills the form.
- Stages C and D therefore **cannot** measure network failure or full cost; that is stage E.

### Measures (VISION section 14)

| Measure | How recorded |
|---|---|
| Task completion | Done and correct, without anyone taking over the phone |
| Time | Start of task to confirmation |
| Errors | Wrong fields before confirmation; wrong fields confirmed (count separately, the most serious) |
| Repetitions | Prompts repeated or answers redone |
| Assistance | 0 none, 1 encouragement, 2 explanation, 3 helper did it |
| Comprehension | Farmer says back what she agreed to and what happens next |
| Preference | Ranked after trying all; ask why |
| Repeat-use success | Stage D completion |
| Network failures | Drops, timeouts, calls not connected (stage E) |
| Speech accuracy | Field-level and word error, per language, on call audio |
| Cost per success | All line, session, SMS, computing and staff costs divided by correct completions |

**Decide in advance:** a channel is offered to a group only if at least 9 of 12 complete listing correctly in stage D and no wrong price or quantity is confirmed. Adjust before testing, never after.

## 5. Consent, safety and approval

- Act 843 requires consent or another lawful ground, minimal data, purpose disclosure and registration of the data controller; collectors must also say who they are, whether answering is voluntary and the consequences of refusing [16]. Health data and children's data are restricted: adults only, no diagnoses. **Get legal advice;** research exemptions have conditions.
- Read consent aloud in the person's language. Ask separately for: taking part, audio recording, and using recordings to improve speech recognition. Refusing the last two must not exclude anyone.
- Say that it is practice, no sale will happen, they may stop at any time, and whom to call to delete their data. Set a deletion date for audio. Use codes, not names, in notes.
- Cover participants' airtime and travel (amount set locally). Interview women where they can speak freely.
- **Ethics review:** the University of Ghana humanities committee lists US$500 for individuals' protocols, requires a faculty introduction letter for outsiders, meets monthly and gives no retrospective approval [17]. Ask a university partner (and possible fee waiver) early. Whether product usability testing needs review is **open**.

**Assumptions:** call-backs are acceptable; farmers will let their voice be recorded; a team member can answer fallback calls at useful hours. **Open:** operator USSD limits, who shares phones, signal quality at each site, and whether recorded prompts need re-recording by native speakers.

## 6. Sources

| # | Source (link) | Published | Study / event | How read |
|---|---|---|---|---|
| 1 | [Patel et al., speech vs keypad for farmers](https://hci.stanford.edu/publications/2009/chi2009_patel.pdf) | Apr 2009 | not stated | Read |
| 2 | [Medhi et al., interfaces for low-literacy users](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ToCHI2711_Medhi.pdf) | Apr 2011 | not stated | Read in part |
| 3 | [L'Engle et al., Ghana mobile voice survey](https://pdfs.semanticscholar.org/20e7/aef8aac517f287c396ccaea694b077324e4f.pdf) | 19 Jan 2018 | Feb–Mar 2017 | Read |
| 4 | [MEAS audit of agricultural call centres](https://meas.illinois.edu/wp-content/uploads/2015/04/MEAS-EVAL-Esoko-Call-Center-Aug-2015.pdf) | Aug 2015 | Jul 2014 | Read in part |
| 5 | [Precision Development, narrator gender](https://precisiondev.org/varying-narrator-gender-to-enhance-user-engagement/) | undated | 2016–20 | Read |
| 6 | [Akan speech recognition benchmark](https://arxiv.org/pdf/2507.02407) | 3 Jul 2025 | — | Read in part |
| 7 | [Nufo Ewe benchmark](https://arxiv.org/abs/2610.17278) | 12 Oct 2026 | — | Abstract |
| 8 | [Twi, Dagbani, Ewe domain adaptation](https://arxiv.org/abs/2609.29798) | 24 Sep 2026 | — | Abstract |
| 9 | [Arkesel, USSD and voice in Ghana](https://arkesel.com/ussd-sms-voice-workflow-savings-groups-ghana/) | 2 Nov 2026 | — | Read |
| 10 | Sherwani et al., speech vs touch-tone, 2009 ([context](https://www.csd.cs.cmu.edu/academics/doctoral/degrees-conferred/jahanzeb-sherwani)) | 2009 | not stated | **Not read**; search summary |
| 11 | [UGSpeechData dataset paper](https://pmc.ncbi.nlm.nih.gov/articles/PMC12301755/) | 11 Jul 2025 | — | Read |
| 12 | [AIEP advisory pilots, technical lessons](https://arxiv.org/abs/2601.11537) | 27 Nov 2025 | — | Abstract |
| 13 | [Hudson et al., radio and interactive phone tools](https://assets.e-agriculture.fao.org/public/blog-post/Farm-Radio-International-Telecommunications-Policy-May-2017-Using-radio-and-interactive-ICTs-to-improve-food-security-among-smallholder-farmers-in-Sub-Saharan-Africa.pdf) | 2017 | 2011–16 | Read in part |
| 14 | [GSS non-standard units (press report)](https://www.citinewsroom.com/2026/07/gss-survey-exposes-inconsistencies-in-ghanas-non-standard-measurement-system/) | 7 Jul 2026 | not stated | Read |
| 15 | [MyJoyOnline, Bawku restrictions](https://myjoyonline.com/govt-eases-bawku-motorbike-restrictions-from-august-25/) | 24 Aug 2026 | same | Read |
| 16 | [Data Protection Act, 2012 (Act 843), ss. 19–27, 37, 65](https://openresearch-repository.anu.edu.au/bitstream/1885/278576/1/GhaData_8.pdf) | 2012 | — | Read in part |
| 17 | [UG Ethics Committee for the Humanities](https://isser.ug.edu.gh/ethics-committee-for-the-humanities) | undated | read Dec 2026 | Read |
