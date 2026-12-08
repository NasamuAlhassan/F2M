// `npm run voice:import -- <locale> <folder>`
// Puts people's recordings of call prompts into the media store set in .env, where they take the
// machine voice's place. Each file is named after its line, as on the recording sheet
// (voice.join.name.m4a). Any format ffmpeg reads; it must be installed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AVAILABLE_LOCALES, hasKey } from '../i18n/index';
import { isFixedLine, recordingKey, recordingStampKey } from '../providers/tts/prompt';
import { CLIP_RATE, decodeWav } from '../providers/tts/wav';
import { getMediaStore } from '../storage/index';

const [locale, given] = process.argv.slice(2);
if (!locale || !given || !AVAILABLE_LOCALES.some((l) => l.code === locale)) {
  console.error(`Usage: npm run voice:import -- <${AVAILABLE_LOCALES.map((l) => l.code).join('|')}> <folder of recordings>`);
  process.exit(1);
}
const folder = path.resolve(process.env.INIT_CWD ?? process.cwd(), given);
const store = getMediaStore();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'f2m-voice-'));
let added = 0;
const skipped: string[] = [];
for (const name of fs.readdirSync(folder)) {
  const key = name.replace(/\.[^.]+$/, '');
  if (!key.startsWith('voice.') || !hasKey('en', key) || !isFixedLine(key)) {
    skipped.push(name);
    continue;
  }
  const out = path.join(work, 'clip.wav');
  try {
    // Phone-friendly: mono, one rate, quiet stretches at either end trimmed, loudness evened out.
    const trim = 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,loudnorm';
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(folder, name), '-af', trim, '-ac', '1', '-ar', String(CLIP_RATE), '-c:a', 'pcm_s16le', out]);
    const clip = fs.readFileSync(out);
    const audio = decodeWav(clip);
    // A muted microphone leaves nothing after trimming: the machine voice is better than silence.
    if (!audio || audio.samples.length < audio.rate * 0.3) {
      skipped.push(`${name} (nothing to hear: record it again)`);
      continue;
    }
    await store.put(recordingKey(locale, key), clip, 'audio/wav');
    added += 1;
  } catch (err) {
    skipped.push(`${name} (${err instanceof Error ? err.message.split('\n')[0] : err})`);
  }
}
fs.rmSync(work, { recursive: true, force: true });
if (added) await store.put(recordingStampKey(locale), Buffer.from(String(Date.now())), 'text/plain');
console.log(`${added} recording(s) added for ${locale} to the ${store.name} store.`);
if (skipped.length) console.log(`Skipped: ${skipped.join(', ')}`);
process.exit(0);
