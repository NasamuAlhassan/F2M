# Checking voice and price accuracy

## Voice listings

Record real people listing produce, one sentence per clip, as **WAV** files, on the kind of phone and in the kind of place they would really call from. Put the clips in a folder with a `cases.json` that says what each speaker meant:

```json
[
  { "file": "tw-01.wav", "locale": "tw", "expect": { "crop": "MAIZE", "unit": "BAG_50KG", "quantity": 10, "price": 400 } },
  { "file": "en-01.wav", "locale": "en", "expect": { "crop": "YAM", "quantity": 2 } }
]
```

- `price` is cedis per unit. Leave out any field the speaker did not say.
- A case can have `"transcript": "..."` instead of `file`, to test the wording without speech recognition.

Then, with `ASR_PROVIDER=space` and `MT_PROVIDER=space` in `.env`:

```bash
npm run voice:check -- path/to/cases.json
```

It lists every miss with what was heard, then right answers per field for each language. Each clip is sent to the language Space, so get the speaker's agreement before recording.

Thirty or more clips per language, from several speakers, is enough to see where it fails.

## Price guide

Download "Ghana - Food Prices" (`wfp_food_prices_gha.csv`) from data.humdata.org, then:

```bash
npm run prices:check -- path/to/wfp_food_prices_gha.csv 12
```

For each of the last 12 months in the file, the estimate is made from earlier months only and compared with what happened, next to the simple guess "same as last month". If the simple guess does better for a crop, do not present that crop's estimate as more than a rough guide.

The test uses official readings only. It says nothing about F2M's own deal prices, which also feed the estimate once there are some.
