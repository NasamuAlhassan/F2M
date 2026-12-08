/**
 * Just enough WAV handling to join spoken lines into one clip: read PCM or float audio at any rate,
 * and write 16 kHz mono 16-bit, which phone gateways and browsers both play.
 */
export const CLIP_RATE = 16000;

/** Mono samples in [-1, 1] and their rate, or null for a file this cannot read. */
export function decodeWav(bytes: Buffer): { samples: Float32Array; rate: number } | null {
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') return null;
  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let data: Buffer | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = bytes.toString('ascii', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const body = bytes.subarray(at + 8, Math.min(at + 8 + size, bytes.length));
    if (id === 'fmt ' && body.length >= 16) {
      format = body.readUInt16LE(0);
      channels = body.readUInt16LE(2);
      rate = body.readUInt32LE(4);
      bits = body.readUInt16LE(14);
      // The "extensible" kind names the real sample type further in.
      if (format === 0xfffe && body.length >= 26) format = body.readUInt16LE(24);
    }
    if (id === 'data') data = body;
    at += 8 + size + (size % 2); // chunks are padded to an even length
  }
  const pcm = format === 1 && bits === 16;
  const float = format === 3 && bits === 32;
  if (!data || !channels || !rate || (!pcm && !float)) return null;
  const width = bits / 8;
  const frames = Math.floor(data.length / (width * channels));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) {
    let sum = 0;
    for (let c = 0; c < channels; c += 1) {
      const at = (i * channels + c) * width;
      sum += pcm ? data.readInt16LE(at) / 32768 : data.readFloatLE(at);
    }
    samples[i] = sum / channels;
  }
  return { samples, rate };
}

function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const out = new Float32Array(Math.round((samples.length * to) / from));
  for (let i = 0; i < out.length; i += 1) {
    const at = (i * from) / to;
    const left = Math.floor(at);
    const a = samples[left] ?? 0;
    const b = samples[left + 1] ?? a;
    out[i] = a + (b - a) * (at - left);
  }
  return out;
}

export function encodeWav(samples: Float32Array, rate = CLIP_RATE): Buffer {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write('WAVEfmt ', 8, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i += 1) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), 44 + i * 2);
  return out;
}

/** The clips one after another with a short breath between, or null if any cannot be read. */
export function joinWavs(clips: Buffer[], gapMs = 250): Buffer | null {
  const parts: Float32Array[] = [];
  for (const clip of clips) {
    const audio = decodeWav(clip);
    if (!audio) return null;
    if (parts.length) parts.push(new Float32Array(Math.round((CLIP_RATE * gapMs) / 1000)));
    parts.push(resample(audio.samples, audio.rate, CLIP_RATE));
  }
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return encodeWav(all);
}
