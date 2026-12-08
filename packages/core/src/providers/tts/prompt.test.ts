import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { diskStore, setMediaStore } from '../../storage/index';
import { setTtsProvider, type TtsProvider } from './index';
import { isFixedLine, promptAudio, recordingKey, recordingStampKey } from './prompt';
import { CLIP_RATE, decodeWav, encodeWav, joinWavs } from './wav';

const tone = (ms: number, rate = CLIP_RATE) => encodeWav(new Float32Array((rate * ms) / 1000).fill(0.5), rate);
const seconds = (wav: Buffer) => decodeWav(wav)!.samples.length / decodeWav(wav)!.rate;

describe('joining clips', () => {
  it('puts clips end to end at one rate with a breath between', () => {
    const joined = joinWavs([tone(1000, 8000), tone(500, 24000)], 250)!;
    expect(decodeWav(joined)!.rate).toBe(CLIP_RATE);
    expect(seconds(joined)).toBeCloseTo(1.75, 2);
  });

  it('gives up rather than play half a prompt', () => {
    expect(joinWavs([tone(100), Buffer.from('not audio')])).toBeNull();
  });
});

describe('a prompt spoken line by line', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f2m-prompt-'));
  const store = diskStore(root);
  let made: string[] = [];
  /** A voice that can make anything except the word "silent". */
  const voice: TtsProvider = {
    name: 'space',
    clipKey: ({ text }) => `tts/test/${Buffer.from(text).toString('hex')}.wav`,
    async synthesize(opts) {
      if (opts.text === 'silent') return null;
      const key = this.clipKey!(opts)!;
      made.push(opts.text);
      await store.put(key, tone(200), 'audio/wav');
      return { url: store.url(key) };
    },
  };

  beforeEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    made = [];
    setMediaStore(store);
    setTtsProvider(voice);
  });
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
    setMediaStore(null);
    setTtsProvider(null);
  });

  const name = { key: 'voice.join.name', text: 'Say your name.' };
  const region = { key: 'voice.join.region', text: 'Choose your region.' };

  it('joins the lines into one clip the server serves', async () => {
    const out = await promptAudio([name, region], 'en');
    expect(out!.url).toContain('/tts/joined/');
    const file = await store.read(out!.url.slice(out!.url.indexOf('tts/joined/')));
    expect(seconds(file!)).toBeCloseTo(0.65, 2);
  });

  it('uses a person’s recording instead of the machine voice', async () => {
    await store.put(recordingKey('en', name.key), tone(900), 'audio/wav');
    const out = await promptAudio([name], 'en');
    expect(out!.url).toContain('/tts/recorded/en/voice.join.name.');
    expect(made).toEqual([]);
  });

  it('plays recordings even with no machine voice at all', async () => {
    setTtsProvider(null); // the default in tests: the mock, which makes nothing
    await store.put(recordingKey('en', name.key), tone(300), 'audio/wav');
    expect(await promptAudio([name], 'en')).not.toBeNull();
    expect(await promptAudio([name, region], 'en')).toBeNull();
  });

  it('is nothing when any line has no audio', async () => {
    expect(await promptAudio([name, { key: 'voice.join.region', text: 'silent' }], 'en')).toBeNull();
  });

  it('makes the prompt again after a line is re-recorded', async () => {
    await store.put(recordingKey('en', name.key), tone(900), 'audio/wav');
    const first = await promptAudio([name, region], 'en');
    await store.put(recordingKey('en', name.key), tone(400), 'audio/wav');
    await store.put(recordingStampKey('en'), Buffer.from('later'), 'text/plain');
    expect((await promptAudio([name, region], 'en'))!.url).not.toBe(first!.url);
  });

  it('does not keep a caller waiting on a slow voice', async () => {
    setTtsProvider({ ...voice, synthesize: () => new Promise(() => {}) });
    expect(await promptAudio([name], 'en', 20)).toBeNull();
  });

  it('never records a line with blanks to fill', () => {
    expect(isFixedLine('voice.join.name')).toBe(true);
    expect(isFixedLine('voice.list.confirm')).toBe(false);
  });
});
