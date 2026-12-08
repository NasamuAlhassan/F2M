# Recording for Farm to Market

Farm to Market phones farmers and speaks to them. For now a computer reads the words. We want **your voice** instead, and we want to test that the system understands farmers when they talk.

There are two jobs. Each person can do either or both.

## Job 1: Read the call prompts

Open the sheet for your language: `prompts-tw.csv` (Twi), `prompts-ee.csv` (Ewe), `prompts-dag.csv` (Dagbani), `prompts-ha.csv` (Hausa), `prompts-kus.csv` (Kusaal) or `prompts-en.csv` (English).

1. Read the English to get the meaning.
2. Check the draft in your language. It was made by a computer and may be wrong or unnatural. **Say it the way people really say it**, and write what you said in "What you actually said".
3. Record **one line per file**. Name the file exactly as in the "File name" column, for example `voice.join.name.m4a`. Your phone's recorder is fine.
4. Keep the numbers the same: if the English says "press 1", your recording must say 1 for the same thing.

- Speak slowly and clearly, as if to someone on a bad phone line.
- Record somewhere quiet, with the phone a hand's width from your mouth.
- One person should read a whole language, so the voice does not keep changing.
- The sheet is in order of importance: if you cannot finish, start from the top.

## Job 2: Say listing sentences

Open `listing-sentences.csv`. For each sentence, **say the same thing in your own words**, in your language, the way you would on a phone call. Do not translate word for word.

Name each file `language-speaker-number`, for example `tw-speaker1-03.wav`. We need several speakers: men and women, young and old, indoors and near a road or market.

## Your agreement

Your recordings are used to speak to callers and to test and improve the system. Before you start, tell the person collecting them that you agree. You can ask for your recordings to be removed at any time.

---

## For whoever collects the files

Put one language's prompt recordings in a folder, then:

```bash
npm run voice:import -- tw path/to/folder
```

They replace the computer voice for those lines at once. Run it with the hosted server's storage settings to put them on the live service.

For Job 2, put the clips next to a copy of `cases.json`, delete the entries you have no clip for, and run `npm run voice:check -- path/to/cases.json` (see `docs/VOICE-CHECK.md`).

The sheets are made from the app's wording: `npm run voice:script` rewrites them after wording or translations change.
