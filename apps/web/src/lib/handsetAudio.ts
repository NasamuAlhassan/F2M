/**
 * The practice phone's sound: one audio element for every clip, the browser's own voice for
 * lines that arrive as text, a beep, and a microphone that stops by itself when the speaker does.
 *
 * Mobile browsers (iPhone above all) only let a page make sound that a tap started. The call
 * plays its clips seconds after the tap, so unlockSound() runs inside the tap and everything
 * later goes through the element and audio context it woke.
 */

/** A few samples of silence, enough for the browser to count the element as played. */
const SILENCE = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';

let player: HTMLAudioElement | null = null;
let context: AudioContext | null = null;
let unlocked = false;
/** Ends whatever is sounding now; null when nothing is. */
let cut: (() => void) | null = null;

function audioContext(): AudioContext | null {
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  context ??= new Ctor();
  if (context.state === 'suspended') void context.resume().catch(() => undefined);
  return context;
}

/** Call from a tap or key press, before anything is awaited. */
export function unlockSound(): void {
  audioContext();
  if (unlocked) return;
  unlocked = true;
  player ??= new Audio();
  player.src = SILENCE;
  void player.play().catch((err: unknown) => {
    // Not a real tap after all: try again on the next one.
    if (err instanceof DOMException && err.name === 'NotAllowedError') unlocked = false;
  });
  if ('speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(''));
}

export function stopSound(): void {
  cut?.();
  // Leave the unlocking silence to run: stopping it can undo the unlock.
  if (player && !player.src.startsWith('data:')) player.pause();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

export type Played = 'done' | 'stopped' | 'refused';

/** One clip, to its end. 'refused' means the browser wants a tap first. */
export function playClip(url: string): Promise<Played> {
  stopSound();
  const audio = (player ??= new Audio());
  return new Promise((resolve) => {
    const finish = (how: Played) => {
      if (cut !== stop) return;
      cut = null;
      audio.onended = audio.onerror = null;
      resolve(how);
    };
    const stop = () => finish('stopped');
    cut = stop;
    audio.onended = audio.onerror = () => finish('done');
    audio.src = url;
    audio.play().catch((err: unknown) => finish(err instanceof DOMException && err.name === 'NotAllowedError' ? 'refused' : 'done'));
  });
}

/** Reads a line the server sent as text, in the browser's English voice, as a carrier would. */
export function sayAloud(text: string): Promise<Played> {
  stopSound();
  if (!('speechSynthesis' in window)) return Promise.resolve('done');
  // Sentence by sentence: some browsers cut a long utterance off part-way.
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  return new Promise((resolve) => {
    let timer = 0;
    const finish = (how: Played) => {
      if (cut !== stop) return;
      cut = null;
      window.clearTimeout(timer);
      resolve(how);
    };
    const stop = () => finish('stopped');
    cut = stop;
    const next = (i: number) => {
      if (cut !== stop) return;
      const line = sentences[i];
      if (!line) return finish('done');
      const words = new SpeechSynthesisUtterance(line);
      words.lang = 'en-GB';
      let moved = false;
      const go = () => {
        if (moved) return;
        moved = true;
        window.clearTimeout(timer);
        next(i + 1);
      };
      words.onend = words.onerror = go;
      // A browser with no voice installed never says it finished.
      timer = window.setTimeout(go, 2000 + line.length * 100);
      window.speechSynthesis.speak(words);
    };
    next(0);
  });
}

/** The short tone before a recording starts, as the gateway plays it. */
export function beep(): void {
  const ctx = audioContext();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = 1000;
  gain.gain.value = 0.06;
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + 0.18);
}

export interface Listening {
  /** The recording, or null if nothing was said or it was dropped. Rejects if the microphone cannot be used. */
  done: Promise<Blob | null>;
  /** Stop now and keep what was recorded. */
  finish(): void;
  /** Stop now and throw it away. */
  cancel(): void;
}

const TICK_MS = 100;

/**
 * Records one answer and stops by itself: after `quietMs` of silence once something was said,
 * or with nothing if the speaker has not started within `waitMs`.
 */
export function listen({ quietMs = 1500, waitMs = 8000, maxMs = 20000 } = {}): Listening {
  let ending: 'keep' | 'drop' | null = null;
  let stopNow: (() => void) | null = null;
  const end = (how: 'keep' | 'drop') => {
    ending ??= how;
    stopNow?.();
  };

  const done = (async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const release = () => stream.getTracks().forEach((track) => track.stop());
    if (ending === 'drop') {
      release();
      return null;
    }
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    const stopped = new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true }));

    // Loudness, to tell speaking from silence. Without it, only the tap or the limit stops.
    const ctx = audioContext();
    const analyser = ctx?.createAnalyser() ?? null;
    const source = ctx && analyser ? ctx.createMediaStreamSource(stream) : null;
    if (analyser) source?.connect(analyser);
    const samples = new Float32Array(analyser?.fftSize ?? 0);
    const started = Date.now();
    let floor = 1;
    let loudRun = 0;
    let lastLoud = 0;

    const timer = window.setInterval(() => {
      const age = Date.now() - started;
      if (age > maxMs) return end('keep');
      if (!analyser || ctx?.state !== 'running') return;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) sum += s * s;
      const level = Math.sqrt(sum / samples.length);
      floor = Math.min(floor, level);
      loudRun = level > Math.max(0.015, Math.min(floor * 3, 0.06)) ? loudRun + 1 : 0;
      if (loudRun >= 2) lastLoud = Date.now();
      if (lastLoud && Date.now() - lastLoud > quietMs) end('keep');
      else if (!lastLoud && age > waitMs) end('drop');
    }, TICK_MS);

    stopNow = () => {
      if (recorder.state !== 'inactive') recorder.stop();
    };
    recorder.start();
    if (ending) stopNow();
    await stopped;
    window.clearInterval(timer);
    source?.disconnect();
    release();
    return (ending as 'keep' | 'drop' | null) === 'drop' || !chunks.length ? null : new Blob(chunks, { type: recorder.mimeType });
  })();

  return { done, finish: () => end('keep'), cancel: () => end('drop') };
}
