# Language technology: what exists, what is missing, how to test it

Desk research and repo inspection, 8 December 2026. Covers research area 4 of `VISION.md`.
Tooling already described in `VOICE-CHECK.md`, `I18N.md` and `recording/` is not repeated.

**Not checked:** no audio or text was sent to the language Space, its page was not opened, and no
model or dataset was downloaded. Claims about the Space come from the repo's own records.

## Bottom line

- **No language has a measured accuracy on real people's speech** in this repo. No results file,
  no human recordings, no named native-speaker reviewer.
- **Fix crop names before anyone hears them.** The machine drafts give several crops the same word
  (table below), and the keypad menu reads those words out.
- **First to test:** Ghanaian English and Twi. **Next, after a speaker fixes the wording:** Kusaal
  (the demo area, Garu), Dagbani, Ewe. **Hold:** Hausa. **Not in the build:** Dagaare, Gurene.
- Openly licensed (Apache-2.0) speech recognition now exists for all eight (DONDO, R1). Its error
  rates are on read religious text, not farmers on a phone.

## Table A: what the repo has

"Draft" = machine translation, `_reviewed` empty. "Space" = the owner's Hugging Face Space.
"Unmeasured" = wired up, never scored on people.

| Language | Recorded prompts | Text translation | TTS | Speech recognition | Farm vocabulary | Conversational generation | Native-speaker evaluators |
|---|---|---|---|---|---|---|---|
| Ghanaian English | No human audio; 93-line sheet empty | Source text | Carrier voice, not the Space | Space (Whisper), unmeasured | English parser, few synonyms | None: fixed templates | None named |
| Twi | Machine clips only | Draft; 4 of 13 crops left in English | Space, unmeasured | Space (fine-tuned); one synthetic-voice check | Draft crop names | None | None named |
| Ewe | Machine clips only | Draft; sorghum = cowpea | Space, unmeasured | Space (fine-tuned), unmeasured | Draft crop names, collision | None | None named |
| Dagbani | Machine clips only | Draft; round trip poor (D-049) | Space, unmeasured | Space (fine-tuned), unmeasured | Draft crop names | None | None named |
| Hausa | Machine clips only | Draft; maize shown as wheat | Space, unmeasured | Space (MMS), unmeasured | Draft crop names, errors | None | None named |
| Kusaal | Machine clips only | Draft; round trip poor (D-049); maize = pepper = onion | Space, unmeasured | Space (fine-tuned), unmeasured | Unusable until fixed | None | None named |
| Dagaare | None | None | None | None | None | None | None |
| Gurene/Frafra | None | None | None | None | None | None | None |

Details behind the cells:

- **Catalogs:** 3,020 keys each for five languages, stamped `_machineDrafted: 2026-12-08`. The number
  of values identical to English: Twi 589, Ewe 95, Dagbani 146, Hausa 137, Kusaal 132 (some are
  names and codes that should stay).
- **Audio:** none tracked in git. This machine has generated speech clips under
  `data/sim-storage/tts/` (about 93 to 117 per language). The human recording sheets are unfilled.
- **Recognition path:** speech, then translation to English, then English rules
  (`domain/voiceParse.ts`). A listing is only as good as the weakest of the three.
- **The only live evidence** (D-052, 14 Nov 2026): a Twi sentence spoken by the Space's own voice
  was heard well, but translated to "one tenth of an ephah of corn... fifth month". The parser kept
  "corn" and asked for the rest by keypad. Recognition plus translation took 15 s. A synthetic voice
  is not a person.
- **Speed** (D-045): short Twi/Kusaal speech took 1.4 to 9 s; cold English recognition 33 s; the
  Space sleeps after about two idle days.
- **Conversation:** replies are fixed templates. The optional language-model assist is for
  understanding, needs the owner's yes on privacy (see `DECISIONS.md`), and is not run by `voice:check`.
- **Outside the repo:** a web search summary showed what looks like the owner's own public figure for
  Kusaal recognition (30.41% word error on held-out Bible books). Not opened or verified here, and it
  is read speech. If it is yours, record it in the repo with the model card and test set.

### Crop and unit names that must be checked

| Language | Draft says | Problem |
|---|---|---|
| Kusaal | `Bɔn'ɔs` for maize, pepper and onion | A caller cannot tell three menu options apart |
| Kusaal | `Kpɛn'ɛs` for crate and sack | Same |
| Ewe | `Kpakpa` for sorghum and cowpea | Same |
| Hausa | `Alkama` for maize | Means wheat ([Wiktionary](https://kaikki.org/dictionary/Hausa/meaning/a/al/alkama.html)) |
| Hausa | `Itace` plantain, `Nuts` groundnut; tomato, rice, yam, pepper, cassava left in English | Looks wrong; ask a speaker |
| Twi | cassava, millet, sorghum, cowpea in English | Ask what farmers say |

`recording/prompts-*.csv` holds only fixed `voice.*` lines. Crop, unit and region names are not on
the sheets (`db/voice-script.ts`), so recording every sheet would not fix any of the above.

## Table B: what is published

Codes refer to the resource list below. "R1 15.8" means that resource reports 15.8% word error.

| Language | Recorded prompts | Text translation | TTS | Speech recognition (data / model) | Farm vocabulary | Conversational generation | Evaluators |
|---|---|---|---|---|---|---|---|
| Ghanaian English | Record our own | Not needed | Not researched | R1 (African English) 16.9; R8; R9 | None found | Not evaluated here | Recruit |
| Twi | Record our own | R3, R6 | R2, R4, R7 | R1 15.8; R2; R4/R5 data | R11 | No verified Ghana farm test | Recruit |
| Ewe | Record our own | R3, R6 | R2, R4, R7 | R1 4.5; R2; R4/R5 data | R11 | Same | Recruit |
| Dagbani | Record our own | R8 | R8 (unconfirmed) | R1 13.5; R4/R5 data; no R2 | None found | Same | Recruit |
| Hausa | Record our own | R3 | R2, R4, R7 | R1 11.6; R2; R9 | None found | Same | Recruit |
| Kusaal | Record our own | R6, R12 | R2 | R1 11.9; R2 | None found | Same | Recruit |
| Dagaare | Record our own | None found | R2 | R1 3.7; R2; R4/R5 data | None found | Same | Recruit |
| Gurene/Frafra | Record our own | R8 (unconfirmed) | R8 (unconfirmed) | R1 18.9; no R2 | None found | Same | Recruit |

R1 figures are the paper's single-language models. Its shared multi-language models differ (Gurene
29.4, Dagaare 5.5, English about 27). "None found" means this search found none, not that none exists.

## Resources and licences

| ID | Resource | Date | Licence | Notes |
|---|---|---|---|---|
| R1 | [DONDO recognition models](https://arxiv.org/abs/2607.21540), KhayaAI | 23 Jul 2026, v2 24 Jul | Apache-2.0 | Base models; read speech; authors warn about noisy and spontaneous speech |
| R2 | [Meta MMS coverage](https://dl.fbaipublicfiles.com/mms/misc/language_coverage_mms.html), [licence](https://huggingface.co/facebook/mms-1b) | 2023 | CC BY-NC 4.0 | Recognition and TTS for Akan, Ewe, Hausa, Kusaal, Southern Dagaare; neither for Dagbani, Gurene |
| R3 | [NLLB-200](https://huggingface.co/facebook/nllb-200-distilled-600M), [languages](https://github.com/facebookresearch/flores/blob/main/flores200/README.md) | 2022 | CC BY-NC 4.0 | Twi, Ewe, Hausa only; card says not for production |
| R4 | [WaxalNLP](https://huggingface.co/datasets/google/WaxalNLP), [paper](https://arxiv.org/abs/2602.02734) | updated Mar 2026 | CC BY 4.0 (Hausa TTS CC BY-SA) | Recognition: Akan, Ewe, Dagbani, Dagaare. TTS: Twi, Fante, Ewe, Hausa |
| R5 | [UGSpeechData paper](https://pmc.ncbi.nlm.nih.gov/articles/PMC12301755/), [project page](https://hci-lab-ugspeechdata.github.io/speech_data_ghana_ug/) | 11 Jul 2025 | **Conflict:** project page says CC BY-NC-ND 4.0 | About 100 transcribed hours each; image descriptions, not trade talk |
| R6 | [GhanaNLP parallel text](https://arxiv.org/abs/2603.13793) | 14 Mar 2026 | CC BY 4.0 | Twi, Fante, Ewe, Ga, Kusaal; 41,513 pairs in total |
| R7 | [BibleTTS](https://www.openslr.org/resources/129/about.html) | 2022 | CC BY-SA 4.0 | Ewe, Hausa, Asante and Akuapem Twi |
| R8 | [Khaya API](https://github.com/Khaya-AI/khaya-sdk) (hosted, paid) | checked Dec 2026 | Service terms not seen | Claims 34 recognition and 32 TTS languages; confirm per language and price in writing |
| R9 | [Whisper large-v3](https://huggingface.co/openai/whisper-large-v3) | 2023 | Apache-2.0 | Card warns of weaker results on low-resource languages |
| R10 | [AfriSpeech-200](https://huggingface.co/datasets/tobiolatunji/afrispeech-200) | 2023 | CC BY-NC-SA 4.0 | About 5 h from Akan/Twi-accented English speakers; test use only |
| R11 | [Twi farmer Q&A](https://huggingface.co/datasets/ghananlpcommunity/ghana-farmer-qa-twi), [Ewe](https://huggingface.co/datasets/ghananlpcommunity/ghana-farmer-qa-ewe), [Twi farm speech](https://huggingface.co/datasets/ghananlpcommunity/twi-english-agric) | no date shown | CC BY-NC 4.0 | Mine for terms only. Production method unstated; speech set comes from YouTube |
| R12 | [Kusaal translation](https://www.researchsquare.com/article/rs-11887406/v1) | 2026 (day not seen) | Model CC BY-NC 4.0, corpus CC BY 4.0 (search summary) | Page body not readable here |

A [Ghana health-speech study](https://arxiv.org/abs/2609.29798) (24 Sep 2026) is a warning: on
in-domain human audio, an Ewe model still had 64.8% word error after fine-tuning. It used different
models from R1, so do not compare the numbers directly. Expect farm calls to be much worse than R1.

## Licence risk

- The Space is labelled **CC BY-NC 4.0** (D-045), and F2M has a platform-fee setting. Charging a fee
  while using it needs an answer first.
- Its translator is described as NLLB-based and its Hausa recogniser as MMS. Both bases are
  non-commercial, so relabelling the Space may not be enough. **Open question for a lawyer.**
- For a commercial path, try R1 plus data under CC BY / BY-SA behind the same `AsrProvider` seam.

## What is ready, and how to measure it

Nothing is ready for unsupervised use. "Test" means a consented, supervised session with no real sale.

| Language | Keypad call with spoken prompts | Free-speech listing | Do first |
|---|---|---|---|
| Ghanaian English | Test now | Test now | Record clips; no translation step to confound |
| Twi | Test after crop names are checked | Offline clip test now | Measure translation separately; it failed the one check |
| Kusaal, Dagbani, Ewe | After a speaker corrects crop names and prompts | Offline clip test only | Find one reviewer each; Kusaal first if the pilot is Garu |
| Hausa | Hold | Hold | Fix names; check Ghanaian usage against Nigerian-trained models |
| Dagaare, Gurene | Do not offer | Do not offer | Confirm farmer demand; then catalog, recordings, R1 test |

Measure the same five things in each language, in this order:

1. **Wording.** A native speaker marks each of the 93 lines and 24 crop/unit names right, wrong or
   unnatural; a second speaker back-translates. Gate: no wrong crop, unit, number or keypad line.
2. **Listening.** Play prompts over a real phone to at least 5 farmers; ask what they heard. Score
   each crop and number. Compare machine voice with a person's recording.
3. **Recognition alone.** 30+ clips per language from several speakers. Write down what was actually
   said and score word error and crop-word accuracy. `voice:check` does not compute either yet.
4. **Translation alone.** Run `voice:check` with those correct sentences as `transcript` cases.
5. **Whole listing.** Run `voice:check` on the audio: crop, unit, quantity, price, all-right rate.
   Add location, which the demo needs and the check does not score.

Proposed gates before free speech is offered (our proposal, not from any study): crop 95%, quantity
and price 90%, and a read-back the farmer confirms. Thirty clips is only a screen: 27 of 30 right is
consistent with a true rate from about 74% to 97%. Record age, sex, district, phone and noise.

## Open questions

- Who reviews each language, and what are they paid? Places to ask, none contacted:
  [GILLBT](https://gillbt.org) (Tamale), University of Ghana speech teams, GhanaNLP.
- Which licence governs R5, and what are the base models and test sets of the Space's recognisers?
- Do R1's models work on 8 kHz phone audio? Not stated in what was read.
- Which languages do farmers in the pilot district actually want on a call?
- `COSTS.md` §7 says the pilot is English-only; D-049 and `.env.example` put drafts live. Which holds?
