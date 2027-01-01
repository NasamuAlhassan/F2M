# %% [markdown]
# # F2M speech recognition check on WaxalNLP (Ghanaian languages)
#
# Word and character error rates of the Tekyerema speech models that F2M's voice line uses,
# measured on the **test split** of Google's WaxalNLP dataset (CC BY 4.0 / CC BY-SA 4.0,
# https://huggingface.co/datasets/google/WaxalNLP): Ghanaian speakers describing pictures.
#
# | Language | Model | Held out? |
# |---|---|---|
# | Dagbani | PrinceAlhassanNasamu/tekyerema-asr-dag | yes: its card says it was trained on the WaxalNLP train split only |
# | Akan (Twi) | PrinceAlhassanNasamu/tekyerema-asr-ctc-twi-v2 | not confirmed: trained on WaxalNLP Akan, split not recorded |
# | Ewe | PrinceAlhassanNasamu/tekyerema-asr-ctc-ewe-v3 | not confirmed: trained on WaxalNLP Ewe, split not recorded |
#
# Run it on Kaggle (Settings: Accelerator GPU T4, Internet on) or any machine with Python 3.10+.
# It streams only the test files (the dataset's unlabeled split is 54 GB and is never touched),
# picks 200 clips per language with a fixed seed, and writes `results.json`, `per_clip.csv` and
# `sample_ids.txt` so anyone can repeat the exact run.

# %%
# Kaggle already has torch. Pin what matters for reproducibility.
import subprocess, sys
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "transformers>=4.46,<5", "jiwer==3.0.5", "soundfile", "librosa"], check=True)

# %%
import csv, fnmatch, hashlib, heapq, io, json, platform, random, re, time, unicodedata
import numpy as np
import soundfile as sf
import librosa
import torch
import jiwer
import pyarrow
import pyarrow.parquet as pq
import transformers
from huggingface_hub import HfApi, HfFileSystem
from transformers import AutoProcessor, Wav2Vec2BertForCTC

SEED = 2027
N_PER_LANGUAGE = 200
BOOTSTRAP = 1000
RATE = 16_000
DATASET = "google/WaxalNLP"
RUNS = [
    # (language, WaxalNLP config, model, held out)
    ("Dagbani", "dag_asr", "PrinceAlhassanNasamu/tekyerema-asr-dag", "yes"),
    ("Akan (Twi)", "aka_asr", "PrinceAlhassanNasamu/tekyerema-asr-ctc-twi-v2", "not confirmed"),
    ("Ewe", "ewe_asr", "PrinceAlhassanNasamu/tekyerema-asr-ctc-ewe-v3", "not confirmed"),
]
# Run a subset by naming languages here, e.g. ["Ewe"]; None runs all three.
LANGUAGES = None
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
print("device:", DEVICE, "| torch", torch.__version__, "| transformers", transformers.__version__, "| pyarrow", pyarrow.__version__)

# %% [markdown]
# ## Text normalisation
# Two schemes, both reported, because published Ghanaian ASR results differ here:
# **A** (GhanaNLP nsanku style): upper case, punctuation removed. **B**: lower case, punctuation
# removed except apostrophes. Both keep letters such as ɛ, ɔ, ŋ, ɣ and apply Unicode NFC.

# %%
def _strip_punct(text: str, keep_apostrophe: bool) -> str:
    out = []
    for ch in text:
        if unicodedata.category(ch).startswith("P") and not (keep_apostrophe and ch in "'’"):
            out.append(" ")
        else:
            out.append(ch)
    return "".join(out)

def norm_a(text: str) -> str:
    t = unicodedata.normalize("NFC", text)
    return re.sub(r"\s+", " ", _strip_punct(t, False)).strip().upper()

def norm_b(text: str) -> str:
    t = unicodedata.normalize("NFC", text).replace("’", "'")
    return re.sub(r"\s+", " ", _strip_punct(t, True)).strip().lower()

assert norm_a("Gbaŋ piɛlla, n bɔŋɔ!") == "GBAŊ PIƐLLA N BƆŊƆ"
assert norm_b("O ka’ gbaŋ.") == "o ka' gbaŋ"

# %% [markdown]
# ## A fixed, repeatable sample
# Every test row gets the key sha256("2027:" + id); the 200 smallest keys are the sample. The same
# seed always picks the same clips, whatever order the files stream in.
#
# The test files are read directly (the file names come from the dataset card's own split
# patterns), because one Ewe test file carries an extra pandas index column that the dataset's
# declared layout lacks, which makes the `datasets` loader refuse it.

# %%
api = HfApi()
info = api.dataset_info(DATASET)
dataset_sha = info.sha
REPO_FILES = api.list_repo_files(DATASET, repo_type="dataset", revision=dataset_sha)
CONFIGS = {c["config_name"]: c for c in info.card_data.to_dict()["configs"]}
fs = HfFileSystem()

def test_files(config: str):
    patterns = []
    for entry in CONFIGS[config]["data_files"]:
        if entry["split"] == "test":
            patterns += entry["path"] if isinstance(entry["path"], list) else [entry["path"]]
    files = sorted(f for f in REPO_FILES if any(fnmatch.fnmatch(f, p) for p in patterns))
    assert files, f"no test files for {config}"
    return files

def test_rows(config: str):
    for name in test_files(config):
        with fs.open(f"datasets/{DATASET}@{dataset_sha}/{name}", "rb") as f:
            for batch in pq.ParquetFile(f).iter_batches(batch_size=32, columns=["id", "speaker_id", "transcription", "audio"]):
                yield from batch.to_pylist()

def pick_sample(config: str):
    heap, total = [], 0
    for row in test_rows(config):
        total += 1
        key = hashlib.sha256(f"{SEED}:{row['id']}".encode()).hexdigest()
        item = (key, row["id"], row["speaker_id"], row["transcription"], row["audio"]["bytes"])
        if len(heap) < N_PER_LANGUAGE:
            heapq.heappush(heap, tuple([_neg(key)] + list(item)))
        elif _neg(key) > heap[0][0]:
            heapq.heapreplace(heap, tuple([_neg(key)] + list(item)))
    rows = sorted((h[1:] for h in heap), key=lambda r: r[0])
    return rows, total

def _neg(hexkey: str) -> int:
    # A max-heap on the key through negation, so the heap keeps the smallest keys.
    return -int(hexkey[:16], 16)

def load_audio(raw: bytes) -> np.ndarray:
    # The clips are MP3. Recent libsndfile reads MP3; if this one cannot, librosa decodes a temp
    # file through ffmpeg instead.
    try:
        wav, rate = sf.read(io.BytesIO(raw), dtype="float32", always_2d=False)
        if wav.ndim > 1:
            wav = wav.mean(axis=1)
        if rate != RATE:
            wav = librosa.resample(wav, orig_sr=rate, target_sr=RATE)
        return wav
    except Exception:
        import tempfile, os
        with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as f:
            f.write(raw)
            path = f.name
        try:
            wav, _ = librosa.load(path, sr=RATE, mono=True)
            return wav.astype("float32")
        finally:
            os.remove(path)

# %% [markdown]
# ## Transcribe and score

# %%
def transcribe(model_id: str, clips: list, batch: int = 4):
    processor = AutoProcessor.from_pretrained(model_id)
    model = Wav2Vec2BertForCTC.from_pretrained(model_id).to(DEVICE).eval()
    # Batch clips of similar length together (less padding, less memory), then restore the order.
    order = sorted(range(len(clips)), key=lambda i: len(clips[i]))
    out = [None] * len(clips)
    for start in range(0, len(order), batch):
        idx = order[start : start + batch]
        inputs = processor(audio=[clips[i] for i in idx], sampling_rate=RATE, return_tensors="pt", padding=True)
        inputs = {k: v.to(DEVICE) for k, v in inputs.items()}
        with torch.inference_mode():
            logits = model(**inputs).logits
        for i, text in zip(idx, processor.batch_decode(torch.argmax(logits, dim=-1))):
            out[i] = text
    del model
    return out

def errors(refs, hyps, level: str):
    """Per-utterance (errors, reference length) so corpus rates can be bootstrapped."""
    pairs = []
    for r, h in zip(refs, hyps):
        size = len(r.split()) if level == "word" else len(r)
        if not h.strip():
            pairs.append((size, size))  # nothing heard: every reference unit is a deletion
            continue
        o = jiwer.process_words(r, h) if level == "word" else jiwer.process_characters(r, h)
        pairs.append((o.substitutions + o.deletions + o.insertions, o.hits + o.substitutions + o.deletions))
    return np.array(pairs, dtype=float)

def rate_with_ci(pairs: np.ndarray):
    rng = np.random.default_rng(SEED)
    point = pairs[:, 0].sum() / pairs[:, 1].sum()
    idx = rng.integers(0, len(pairs), size=(BOOTSTRAP, len(pairs)))
    boots = pairs[idx, 0].sum(axis=1) / pairs[idx, 1].sum(axis=1)
    lo, hi = np.percentile(boots, [2.5, 97.5])
    return float(round(100 * point, 1)), float(round(100 * lo, 1)), float(round(100 * hi, 1))

# %%
results, per_clip, started = [], [], time.time()
for language, config, model_id, held_out in RUNS:
    if LANGUAGES and language not in LANGUAGES:
        continue
    t0 = time.time()
    rows, total = pick_sample(config)
    audio = [load_audio(r[4]) for r in rows]
    hyps = transcribe(model_id, audio)
    refs_raw = [r[3] for r in rows]
    assert all(norm_a(x) for x in refs_raw), "a sampled clip has an empty transcription"
    entry = {
        "language": language, "config": config, "model": model_id, "model_sha": api.model_info(model_id).sha,
        "held_out": held_out, "test_rows": total, "sampled": len(rows), "speakers": len({r[2] for r in rows}),
        "audio_hours": round(sum(len(a) for a in audio) / RATE / 3600, 2),
    }
    for name, fn in (("A", norm_a), ("B", norm_b)):
        refs = [fn(x) for x in refs_raw]
        hy = [fn(x) for x in hyps]
        entry[f"wer_{name}"] = rate_with_ci(errors(refs, hy, "word"))
        entry[f"cer_{name}"] = rate_with_ci(errors(refs, hy, "char"))
    entry["seconds"] = round(time.time() - t0)
    results.append(entry)
    for r, h in zip(rows, hyps):
        per_clip.append({"language": language, "id": r[1], "speaker_id": r[2], "reference": r[3], "hypothesis": h})
    print(json.dumps(entry, ensure_ascii=False))
    # Saved as each language finishes, so a later failure loses nothing already measured.
    with open(f"results_{config}.json", "w", encoding="utf-8") as f:
        json.dump(entry, f, ensure_ascii=False, indent=2)
    with open(f"per_clip_{config}.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["language", "id", "speaker_id", "reference", "hypothesis"])
        w.writeheader()
        w.writerows(c for c in per_clip if c["language"] == language)
    del audio
    if DEVICE == "cuda":
        torch.cuda.empty_cache()

# %%
meta = {
    "dataset": DATASET, "dataset_sha": dataset_sha, "split": "test", "seed": SEED, "per_language": N_PER_LANGUAGE,
    "bootstrap": BOOTSTRAP, "device": DEVICE, "python": platform.python_version(), "torch": torch.__version__,
    "transformers": transformers.__version__, "pyarrow": pyarrow.__version__, "languages": LANGUAGES or "all", "jiwer": jiwer.__version__ if hasattr(jiwer, "__version__") else "3.0.5",
    "decoding": "greedy CTC, no language model", "normalisation": {"A": "NFC, punctuation removed, upper case", "B": "NFC, punctuation except apostrophes removed, lower case"},
    "minutes": round((time.time() - started) / 60, 1),
}
with open("results.json", "w", encoding="utf-8") as f:
    json.dump({"meta": meta, "results": results}, f, ensure_ascii=False, indent=2)
with open("per_clip.csv", "w", encoding="utf-8", newline="") as f:
    w = csv.DictWriter(f, fieldnames=["language", "id", "speaker_id", "reference", "hypothesis"])
    w.writeheader()
    w.writerows(per_clip)
with open("sample_ids.txt", "w", encoding="utf-8") as f:
    f.write("\n".join(f"{c['language']}\t{c['id']}" for c in per_clip))

print("\n| Language | Held out | Clips | Speakers | WER A (95% CI) | CER A (95% CI) | WER B | CER B |")
print("|---|---|---|---|---|---|---|---|")
for e in results:
    fmt = lambda t: f"{t[0]} ({t[1]}–{t[2]})"
    print(f"| {e['language']} | {e['held_out']} | {e['sampled']} | {e['speakers']} | {fmt(e['wer_A'])} | {fmt(e['cer_A'])} | {e['wer_B'][0]} | {e['cer_B'][0]} |")
print("\nDone in", meta["minutes"], "minutes. Download results.json, per_clip.csv and sample_ids.txt from the Output panel.")
