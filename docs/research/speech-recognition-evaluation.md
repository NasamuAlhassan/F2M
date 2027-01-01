# Speech recognition on WaxalNLP: how well F2M's voice line hears Ghanaian languages

Measured 2027-01-01 on Kaggle (CPU), with the notebook in [eval/asr/](../../eval/asr/README.md).
Anyone can repeat it: same code, same dataset commit, same seed, same clips.

## Result

| Language | Model (commit) | Held out? | Clips (of test) | Speakers | Audio | Word error rate, 95% CI | Character error rate, 95% CI |
|---|---|---|---|---|---|---|---|
| Dagbani | tekyerema-asr-dag (`51258184`) | **yes** | 200 of 1,838 | 174 | 1.09 h | **33.9%** (31.7–36.2) | **11.0%** (10.0–12.2) |
| Akan (Twi) | tekyerema-asr-ctc-twi-v2 (`520f26da`) | not confirmed | 200 of 1,522 | 33 | 1.12 h | 33.9% (32.0–35.9) | 11.1% (10.1–12.2) |
| Ewe | tekyerema-asr-ctc-ewe-v3 (`e2b706a8`) | not confirmed | 200 of 1,891 | 122 | 1.06 h | 32.4% (30.2–34.6) | 9.8% (8.6–11.1) |

Clean-up A (upper case, punctuation removed). Clean-up B (lower case, apostrophes kept) moves
each figure by under one point: Dagbani 34.7% / 11.2%, Akan 34.2% / 11.2%, Ewe unchanged at
32.4% / 9.8%. No clip came back empty.

**In plain words:** on speech from Ghanaian speakers it has never heard, the Dagbani model gets
about one word in three wrong (a word missed, added or changed), and about one letter in nine.

## How it was measured

- **Data:** the test split of Google's WaxalNLP (CC BY 4.0 / CC BY-SA 4.0), dataset commit
  `bc7b22e6`: Ghanaian speakers describing pictures, recorded as MP3.
- **Sample:** 200 clips per language, chosen by a fixed seed (the 200 smallest sha256("2027:" + id)
  keys), so the same clips come back every time. Run 1 stopped before writing its id list; the
  ids can be regenerated from the seed, and the notebook now saves them for each language.
- **Decoding:** greedy CTC, no language model (how the hosted Space decodes was not checked).
- **Scoring:** corpus word and character error rates (jiwer 3.0.5), each with a 95% bootstrap
  interval over clips (1,000 resamples).
- **Runs:** Dagbani and Akan in run 1 (Kaggle, CPU, torch 2.11, transformers 4.57.6). Ewe failed
  there because one of its test files has an extra pandas index column that the `datasets` loader
  refused. The notebook now reads the files directly, and Ewe ran in run 2 (58 minutes, CPU) with
  that change only. Clip selection and decoding are deterministic, so the loader change does not alter which
  clips are scored or what the model hears.

## Compared with

- The models' own cards: Dagbani 35.8% WER / 12.2% CER on 150 WaxalNLP test clips; Ewe 34.4% WER
  on WaxalNLP. Our 200-clip results are close to both (Dagbani 33.9%, Ewe 32.4%).
- Other published Ghanaian results are on other test sets, so they are only a rough guide:
  KASA-42 reports Dagbani 24.5%, Asante Twi 29.5%, Ewe 33.1% WER; Akan and Ewe models trained on
  50–100 hours report about 28–30% and 32% (arXiv 2512.10968). Clean-up rules alone can move
  Akan WER by 15–17% relative, which is why both are given here.

## What this does not show

- **Akan and Ewe may include clips the model has seen.** Both models were trained on WaxalNLP
  data and the split used was not recorded. Only Dagbani is a certain held-out test.
- **Picture descriptions are not farm listings.** The voice line needs crop, quantity and unit
  heard right, not every word. That needs F2M's own recordings, made with consent: 50 sentences
  per language from at least 10 speakers, scored with `npm run voice:check` against the proposed
  gates (crop 95%, quantity 90%) in [language-technology.md](language-technology.md).
- **Phone audio is worse than these recordings.** Calls are 8 kHz and noisy; this test is not.
- **Speakers may overlap** between WaxalNLP's training and test splits; its card does not say.
- Hausa and Kusaal are not measured: WaxalNLP has no speech for them.
