import { createHash } from 'node:crypto';
import { speechLocale, t } from '../../i18n/index';
import { getMediaStore } from '../../storage/index';
import { getTtsProvider } from './index';
import { joinWavs } from './wav';

/**
 * A call's prompt, spoken line by line (D-065): a person's recording of a line where there is one,
 * the machine voice where there is not, joined into a single clip. Line by line so a recording can
 * replace the machine one sentence at a time, and so every fixed sentence can be made in advance.
 */
export interface SpokenLine {
  key: string;
  text: string;
}

const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 8);

/** A line with no blanks to fill: only these can be recorded or made in advance. */
export const isFixedLine = (key: string): boolean => !/\{\w+\}/.test(t('en', key));

/**
 * Where a person's recording of a line lives: under tts/, which the server serves to the gateway.
 * The English wording is part of the name, so a reworded line drops its old recording.
 */
export const recordingKey = (locale: string, key: string): string => `tts/recorded/${locale}/${key}.${short(t('en', key))}.wav`;

async function lineClip(line: SpokenLine, locale: string): Promise<string | null> {
  const store = getMediaStore();
  if (isFixedLine(line.key)) {
    const recorded = recordingKey(locale, line.key);
    if (await store.exists(recorded)) return recorded;
  }
  const tts = getTtsProvider();
  const opts = { text: line.text, locale };
  if (!tts.clipKey || !(await tts.synthesize(opts))) return null;
  return tts.clipKey(opts);
}

/** Written by voice:import each time, so prompts joined from older takes are made again. */
export const recordingStampKey = (locale: string): string => `tts/recorded/${locale}/stamp.txt`;

/** A caller is waiting: past this the gateway voice speaks, and the work carries on for next time. */
const PROMPT_BUDGET_MS = 8000;
/** Joins that could not be made, so each leg of a call does not try them again. */
const unjoinable = new Set<string>();

/** One address for the whole prompt, or null when some line has no audio (the caller then hears the gateway voice). */
export async function promptAudio(lines: SpokenLine[], callLocale: string, budgetMs = PROMPT_BUDGET_MS): Promise<{ url: string } | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
  });
  const out = await Promise.race([buildPrompt(lines, callLocale), late]);
  clearTimeout(timer);
  return out;
}

async function buildPrompt(lines: SpokenLine[], callLocale: string): Promise<{ url: string } | null> {
  if (lines.length === 0) return null;
  const locale = speechLocale(callLocale);
  const store = getMediaStore();
  try {
    const keys = await Promise.all(lines.map((l) => lineClip(l, locale)));
    if (keys.some((k) => k === null)) return null;
    const files = keys as string[];
    if (files.length === 1) return { url: store.url(files[0]!, { absolute: true }) };
    const stamp = files.some((f) => f.startsWith('tts/recorded/')) ? ((await store.read(recordingStampKey(locale)))?.toString() ?? '') : '';
    const joined = `tts/joined/${createHash('sha256').update([stamp, ...files].join('|')).digest('hex')}.wav`;
    if (unjoinable.has(joined)) return null;
    if (!(await store.exists(joined))) {
      const clips = await Promise.all(files.map((f) => store.read(f)));
      const wav = clips.every((c) => c !== null) ? joinWavs(clips as Buffer[]) : null;
      if (!wav) {
        if (clips.every((c) => c !== null)) unjoinable.add(joined); // readable files that are not audio we can join
        return null;
      }
      await store.put(joined, wav, 'audio/wav');
    }
    return { url: store.url(joined, { absolute: true }) };
  } catch {
    return null; // a broken clip never ends a call
  }
}

/** True while the machine voice for any of these lines is still being made. */
export function promptPending(lines: SpokenLine[], callLocale: string): boolean {
  const tts = getTtsProvider();
  const locale = speechLocale(callLocale);
  return lines.some((l) => tts.isPending?.({ text: l.text, locale }) ?? false);
}
