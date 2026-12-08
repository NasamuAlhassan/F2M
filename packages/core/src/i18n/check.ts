/**
 * `npm run i18n:check` — which phone prompts need a native speaker's eye.
 *
 * The local-language catalogs are machine drafts (D-040, D-049). A farmer acts
 * on what a call says: "press 1 to publish" in a language she does not speak,
 * or a menu whose "publish" and "cancel" options are worded the same, turns the
 * one safeguard against a wrong listing into a coin toss. This cannot judge a
 * translation, but it can point at the lines that are certainly wrong:
 *
 *  - missing:   no translation at all (the call says it in English);
 *  - english:   the "translation" is the English sentence, word for word;
 *  - leftover:  English instruction words still inside it (press, type, hash…);
 *  - repeated:  a menu in which two numbered options have the same wording;
 *  - params:    a {placeholder} the English has and the translation lost;
 *  - outdated:  English was rewritten after it was drafted (i18n:draft redoes these).
 *
 * Voice prompts by default, since a caller cannot re-read them; pass a prefix
 * to look elsewhere: `npm run i18n:check -- ussd.` or `-- sms.`. Add `--all`
 * to print every key rather than the first few. Exits 0 always: it is a
 * worklist, not a gate.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AVAILABLE_LOCALES } from './index';
import { isOutOfDate, loadDraftSources } from './draftSources';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'catalogs');
const load = (code: string): Record<string, string> => JSON.parse(fs.readFileSync(path.join(DIR, `${code}.json`), 'utf8'));

const args = process.argv.slice(2);
const showAll = args.includes('--all');
const prefix = args.find((a) => !a.startsWith('--')) ?? 'voice.';

const LEFTOVER = /\b(press|type|hash|to publish|to cancel|make changes|offers?|listing|buyers?)\b/i;
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

/** The wording of each numbered option in a menu ("Press 1 to …, 2 to …"), without the digits. */
function optionWordings(text: string): string[] {
  return text
    .split(/\b\d\b/)
    .slice(1)
    .map((part) => part.replace(/[.,;:!?]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase())
    .map((part) => part.replace(/\s+\S+$/, '')) // the last word usually belongs to the next option ("…, bee")
    .filter((part) => part.length > 5);
}

const en = load('en');
const keys = Object.keys(en).filter((k) => k.startsWith(prefix));
console.log(`${keys.length} "${prefix}" phrases in English.\n`);

const sources = loadDraftSources();

for (const { code } of AVAILABLE_LOCALES.filter((l) => l.code !== 'en')) {
  const catalog = load(code);
  const found: Record<string, string[]> = { missing: [], english: [], leftover: [], repeated: [], params: [], outdated: [] };
  for (const key of keys) {
    const text = catalog[key];
    if (text === undefined) {
      found.missing!.push(key);
      continue;
    }
    if (text === en[key] && /[a-z]{4,}/i.test(text)) found.english!.push(key);
    else if (LEFTOVER.test(text)) found.leftover!.push(key);
    const options = optionWordings(text);
    if (options.length >= 2 && new Set(options).size < options.length) found.repeated!.push(key);
    if (placeholders(text).join() !== placeholders(en[key]!).join()) found.params!.push(key);
    if (isOutOfDate(sources, code, key, en[key]!)) found.outdated!.push(key);
  }
  const total = new Set(Object.values(found).flat()).size;
  console.log(`${code}: ${total} of ${keys.length} need a look`);
  for (const [kind, list] of Object.entries(found)) {
    if (list.length === 0) continue;
    const shown = showAll ? list : list.slice(0, 6);
    console.log(`  ${kind.padEnd(9)} ${String(list.length).padStart(3)}  ${shown.join(', ')}${list.length > shown.length ? ', …' : ''}`);
  }
  console.log('');
}
