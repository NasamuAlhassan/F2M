/**
 * Which English sentence each drafted translation was made from.
 *
 * The drafter fills in what is missing, so without this a sentence rewritten in
 * en.json keeps its old translation for good: the farmer hears yesterday's
 * promise ("pays {amount}") after the English has moved on ("an advance now,
 * the rest on delivery"). A stamp of the English is kept per locale and key;
 * when it no longer matches, the translation is out of date.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export type DraftSources = Record<string, Record<string, string>>;

const FILE = fileURLToPath(new URL('./drafted-from.json', import.meta.url));

export const englishStamp = (english: string): string => createHash('sha1').update(english, 'utf8').digest('hex').slice(0, 8);

/** True only when we know what it was translated from, and that is not what English says now. */
export function isOutOfDate(sources: DraftSources, locale: string, key: string, english: string): boolean {
  const stamp = sources[locale]?.[key];
  return stamp !== undefined && stamp !== englishStamp(english);
}

export function loadDraftSources(): DraftSources {
  return fs.existsSync(FILE) ? (JSON.parse(fs.readFileSync(FILE, 'utf8')) as DraftSources) : {};
}

export function saveDraftSources(sources: DraftSources): void {
  fs.writeFileSync(FILE, JSON.stringify(sources, null, 2) + '\n', 'utf8');
}
