# Speech recognition check on WaxalNLP

How well the Tekyerema speech models behind F2M's voice line hear Dagbani, Akan (Twi) and Ewe,
measured on the test split of Google's WaxalNLP dataset (Ghanaian speakers describing pictures;
CC BY 4.0 / CC BY-SA 4.0, https://huggingface.co/datasets/google/WaxalNLP).

## Run it on Kaggle

1. kaggle.com → Create → New notebook → File → Import notebook → choose `f2m_asr_eval.ipynb`.
2. Settings (right panel): **Accelerator: GPU T4 x1**, **Internet: on**.
3. Run all. It streams only the test files (the dataset's 54 GB unlabeled split is never read),
   so the run should take minutes, not hours.
4. Output panel: download `results.json`, `per_clip.csv` and `sample_ids.txt`, and put them in
   `data/eval/asr/` in this repository (git-ignored) or paste `results.json` to the team.

The same code runs anywhere with Python 3.10+: `python asr_eval.py` (it installs its own
packages first; on a CPU it is slow).

## What it measures

- 200 test clips per language, picked by a fixed seed (sha256 of `2027:` + clip id, smallest
  keys), so the same clips come back every time; `sample_ids.txt` lists them.
- Greedy CTC decoding, no language model.
- Word and character error rates (WER, CER) under two text clean-ups used in published
  Ghanaian results (A: upper case, punctuation removed; B: lower case, apostrophes kept), each
  with a 95% bootstrap interval over clips.
- The model and dataset commit hashes, so the run can be repeated exactly.

## What to compare against

- The Dagbani model's own card: 35.8 WER / 12.2 CER on 150 WaxalNLP test clips.
- Published on other test sets, so only a rough guide: KASA-42 (Dagbani 24.5, Ewe 33.1,
  Asante Twi 29.5 WER); Akan and Ewe trained on 50–100 hours, about 28–30 and 32 WER
  (arXiv 2512.10968). Different clean-up rules move WER a lot, which is why both are reported.

## Read the results honestly

- **Dagbani** is a held-out test: its model card says it was trained on the WaxalNLP train
  split only.
- **Akan and Ewe** are not confirmed held out: their models were trained on WaxalNLP data and
  the split was not recorded. Report them as "may include clips the model has seen".
- Picture descriptions are not farm listings. F2M's own check for listings (crop, quantity and
  unit heard correctly) needs recordings made with consent; see
  `docs/research/language-technology.md`.
- The test speakers may also appear in the training split; WaxalNLP's card does not say.
