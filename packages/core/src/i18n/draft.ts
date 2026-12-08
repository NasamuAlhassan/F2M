/**
 * Machine-draft the i18n catalogs from English with the owner's language
 * Space (D-040, D-045). Keyless — it always uses the Space, whatever
 * MT_PROVIDER says, so it works from a mock-mode checkout.
 *
 *   npm run i18n:draft                        # all non-en locales: missing, or English rewritten since
 *   npm run i18n:draft -- --locale tw,ee      # specific locales
 *   npm run i18n:draft -- --only voice.       # only keys with this prefix (several: voice.,sms.)
 *   npm run i18n:draft -- --except web.       # everything but these (the phone's words first)
 *   npm run i18n:draft -- --all               # redraft keys already present too
 *
 * A full draft is thousands of phrases at about a second each, over a home
 * connection to a free Space that sleeps and drops sockets. So it is built to
 * be interrupted:
 *
 *  - **Saved as it goes.** Every 25 phrases, and whenever it stops, what has been
 *    drafted is written into the catalog. Run it again and it carries on from
 *    there ("missing keys only" is the resume).
 *  - **A dropped connection is waited out**, not counted as a failed phrase: the
 *    same phrase is tried again after 5 s, 15 s, 30 s, then every minute. After
 *    five minutes without an answer the run stops and says so, with everything so
 *    far saved, rather than marching through a thousand phrases failing each.
 *  - **It says where it is**: a line every 25 phrases, with the pace and the time left.
 *  - **The phone's words first**: USSD, SMS and voice phrases are drafted before
 *    the web's, so the lines a farmer hears are never the ones left undone.
 *
 * A phrase whose English has changed since it was drafted is drafted again (see
 * draftSources.ts); if that fails, the old translation is removed, because
 * English is better than a sentence that no longer says the same thing.
 *
 * Writing merges into the catalog as it is on disk at that moment, so a run of
 * `i18n:extract` in the meantime is not undone.
 *
 * Every drafted catalog stays behind the review gate:
 * `_reviewed` is preserved (or ""), so nothing here reaches a farmer until a
 * native speaker signs off. Placeholders are masked as numeral sentinels for
 * the round-trip; keys whose placeholders don't survive two attempts are
 * LEFT OUT and reported — at runtime they fall back to English, safely.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpaceMtProvider, type MtProvider } from '../providers/mt/index';
import { LOCALE_TO_SPACE } from '../providers/space';
import { AVAILABLE_LOCALES } from './index';
import { isPurePlaceholder, protectPlaceholders, restorePlaceholders, splitMenuNumber } from './draftPlaceholders';
import { englishStamp, isOutOfDate, loadDraftSources, saveDraftSources } from './draftSources';

const CATALOG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'catalogs');
const CHECKPOINT_EVERY = 25;
/** Waits between tries of one phrase while the Space cannot be reached; the last value repeats. */
const BACKOFF_MS = [5_000, 15_000, 30_000, 60_000];
/** With no answer for this long, stop: the Space is down or the network is, and waiting longer will not draft anything. */
const GIVE_UP_AFTER_MS = 5 * 60_000;

function listArg(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1]!.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

function parseArgs(): { locales: string[]; all: boolean; only: string[]; except: string[] } {
  const args = process.argv.slice(2);
  const requested = listArg(args, '--locale');
  const locales = requested.length > 0 ? requested : AVAILABLE_LOCALES.filter((l) => l.code !== 'en').map((l) => l.code);
  for (const code of locales) {
    if (!AVAILABLE_LOCALES.some((l) => l.code === code) || code === 'en') {
      console.error(`Unknown target locale: ${code}`);
      process.exit(1);
    }
  }
  return { locales, all: args.includes('--all'), only: listArg(args, '--only'), except: listArg(args, '--except') };
}

const catalogFile = (code: string) => path.join(CATALOG_DIR, `${code}.json`);

function loadCatalog(code: string): Record<string, string> {
  const file = catalogFile(code);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>) : {};
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The Space could not be reached at all (as opposed to answering with an error about this phrase). */
const unreachable = (err: unknown) => err instanceof Error && /unreachable|did not answer|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|network/i.test(err.message);

class SpaceDown extends Error {}

/**
 * One phrase, however long the connection takes to come back (within reason).
 * A busy answer (429) and a dropped connection are both waited out; anything
 * the Space says about the phrase itself is thrown to the caller at once.
 */
async function translatePatiently(mt: MtProvider, text: string, to: string): Promise<string> {
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      return await mt.translate({ text, from: 'en', to });
    } catch (err) {
      const busy = err instanceof Error && err.message.includes('429');
      if (!busy && !unreachable(err)) throw err;
      if (Date.now() - started > GIVE_UP_AFTER_MS) {
        throw new SpaceDown(err instanceof Error ? err.message : String(err));
      }
      const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
      console.log(`  …the Space is not answering (${busy ? 'busy' : 'no connection'}); trying again in ${wait / 1000} s`);
      await sleep(wait);
    }
  }
}

const { locales, all, only, except } = parseArgs();
const mt: MtProvider = new SpaceMtProvider();
const engine = 'tekyerema-space';
const engineHasLocale = (code: string): boolean => Boolean(LOCALE_TO_SPACE[code]);
const en = loadCatalog('en');
const wanted = (key: string) => (only.length === 0 || only.some((p) => key.startsWith(p))) && !except.some((p) => key.startsWith(p));
// The phone's words (USSD, SMS, voice, names of crops and units) before the web's.
const enKeys = Object.keys(en)
  .filter((k) => !k.startsWith('_') && wanted(k))
  .sort((a, b) => Number(a.startsWith('web.')) - Number(b.startsWith('web.')));

const minutes = (ms: number) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
let stopped = false;

for (const code of locales) {
  if (stopped) break;
  const label = AVAILABLE_LOCALES.find((l) => l.code === code)!.label;
  console.log(`\n── ${label} (${code}) ──`);

  if (!engineHasLocale(code)) {
    console.log(`  UNSUPPORTED: ${engine} has no language code for '${code}' yet — catalog untouched, English fallback stands.`);
    continue;
  }

  // Probe: one live sentence proves the language pair AND the response parser.
  let probe: string;
  try {
    probe = await translatePatiently(mt, 'Thank you for selling on Farm to Market.', code);
  } catch (err) {
    if (err instanceof SpaceDown) {
      console.log(`  The Space could not be reached for ${minutes(GIVE_UP_AFTER_MS)} (${err.message}). Nothing was changed for ${label}. Run this again when it is back.`);
      stopped = true;
      break;
    }
    console.log(`  UNSUPPORTED: the Space would not translate into ${label} (${err instanceof Error ? err.message : err}) — catalog untouched.`);
    continue;
  }
  if (!probe.trim() || probe.includes('[object Object]')) {
    console.log(`  UNSUPPORTED: probe returned garbage (${JSON.stringify(probe.slice(0, 60))}) — catalog untouched.`);
    continue;
  }

  const before = loadCatalog(code);
  const sources = loadDraftSources();
  const outdated = new Set(enKeys.filter((key) => before[key] !== undefined && isOutOfDate(sources, code, key, en[key]!)));
  const todo = enKeys.filter((key) => all || before[key] === undefined || outdated.has(key));
  const kept = enKeys.length - todo.length;
  if (todo.length === 0) {
    console.log(`  nothing to draft: all ${enKeys.length} phrases are there already.`);
    continue;
  }
  console.log(`  ${todo.length} to draft, ${kept} already there.`);
  if (outdated.size > 0) console.log(`  ${outdated.size} of them because the English has changed since.`);

  const fresh: Record<string, string> = {}; // drafted since the last save
  const dropped: string[] = [];
  const retired = new Set<string>(); // old translations of rewritten English that could not be redrafted
  let drafted = 0;
  let copied = 0;

  /** Merge what is new into the catalog as it is on disk now, in the English catalog's order. */
  const save = () => {
    if (Object.keys(fresh).length === 0 && retired.size === 0) return;
    const onDisk = loadCatalog(code);
    const merged: Record<string, string> = {
      _note: `${label} — machine-drafted from en.json (${engine}). Native-speaker review required before farmer-facing use (D-040): set _reviewed when signed off.`,
      _machineDrafted: `${new Date().toISOString().slice(0, 10)} ${engine}`,
      _reviewed: onDisk['_reviewed'] ?? '',
    };
    const current = loadCatalog('en');
    for (const key of Object.keys(current)) {
      if (key.startsWith('_') || retired.has(key)) continue;
      const value = fresh[key] ?? onDisk[key];
      if (value !== undefined) merged[key] = value;
    }
    // Anything on disk that English no longer lists is kept as it was: removing phrases is extract's job.
    for (const [key, value] of Object.entries(onDisk)) if (!key.startsWith('_') && !retired.has(key) && merged[key] === undefined) merged[key] = value;
    fs.writeFileSync(catalogFile(code), JSON.stringify(merged, null, 2) + '\n', 'utf8');
    const stamps = loadDraftSources();
    const mine = (stamps[code] ??= {});
    for (const key of Object.keys(fresh)) mine[key] = englishStamp(en[key]!);
    for (const key of retired) delete mine[key];
    saveDraftSources(stamps);
    for (const key of Object.keys(fresh)) delete fresh[key];
    retired.clear();
  };

  const startedAt = Date.now();
  let done = 0;
  for (const key of todo) {
    const template = en[key]!;
    done += 1;
    // Proper nouns and pure-placeholder templates are copied, never translated.
    if (key.startsWith('region.') || isPurePlaceholder(template)) {
      fresh[key] = template;
      copied++;
      continue;
    }
    let restored: string | null = null;
    const { number, body } = splitMenuNumber(template);
    try {
      for (let family = 0; family < 2 && restored === null; family++) {
        const { masked, tokens } = protectPlaceholders(body, family);
        const translated = await translatePatiently(mt, masked, code);
        const words = restorePlaceholders(translated, tokens);
        restored = words === null ? null : number + splitMenuNumber(words).body;
        await sleep(300); // stay polite to the free API
      }
    } catch (err) {
      if (err instanceof SpaceDown) {
        save();
        console.log(`  The Space could not be reached for ${minutes(GIVE_UP_AFTER_MS)} (${err.message}).`);
        console.log(`  Stopped at ${done - 1} of ${todo.length} for ${label}; everything drafted so far is saved. Run this again to carry on.`);
        stopped = true;
        break;
      }
      console.log(`  error on ${key}: ${err instanceof Error ? err.message : err}`);
    }
    if (restored === null) {
      dropped.push(key); // runtime falls back to English — safe by construction
      if (outdated.has(key)) retired.add(key);
    } else {
      fresh[key] = restored;
      drafted++;
    }
    if (done % CHECKPOINT_EVERY === 0) {
      save();
      const perKey = (Date.now() - startedAt) / done;
      console.log(`  ${done} of ${todo.length} · about ${minutes(perKey * (todo.length - done))} left for ${label}`);
    }
  }
  save();
  if (stopped) break;

  console.log(`  drafted ${drafted} · kept ${kept} · copied ${copied} · left in English ${dropped.length} of ${enKeys.length}`);
  if (dropped.length > 0) console.log(`  left in English (a placeholder did not survive, or the Space refused the phrase): ${dropped.join(', ')}`);
}

console.log(
  stopped
    ? '\nStopped early. Nothing is lost: run the same command again to continue.'
    : '\nDone. Drafted catalogs remain gated (_reviewed: "") until native review flips them live.',
);
process.exit(stopped ? 1 : 0);
