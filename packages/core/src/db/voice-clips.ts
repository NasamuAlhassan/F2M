// `npm run voice:clips [-- --locale tw,ee]`
// Makes the machine voice for every fixed line a call can say, in each local language, with the
// owner's language Space, into the media store set in .env. Safe to stop and run again: lines
// already made are skipped. A person's recording of a line still takes its place (voice:import).
import { LOCALE_TO_SPACE } from '../providers/space';
import { getMediaStore } from '../storage/index';
import { AVAILABLE_LOCALES, englishKeys, hasOwnText, isLocaleLive, t } from '../i18n/index';
import { isFixedLine, recordingKey } from '../providers/tts/prompt';
import { SpaceTtsProvider } from '../providers/tts/index';

const args = process.argv.slice(2);
const asked = args[args.indexOf('--locale') + 1];
const locales = args.includes('--locale') && asked ? asked.split(',') : AVAILABLE_LOCALES.map((l) => l.code).filter((c) => c !== 'en' && LOCALE_TO_SPACE[c]);
const keys = englishKeys().filter((k) => k.startsWith('voice.') && isFixedLine(k));

const store = getMediaStore();
// A call cannot wait minutes for a line; this script can, including for the Space to wake.
const voice = new SpaceTtsProvider({ waitMs: 5 * 60_000 });
console.log(`${keys.length} fixed lines, ${locales.length} languages, into the ${store.name} store.`);

for (const locale of locales) {
  if (!isLocaleLive(locale)) {
    console.log(`${locale}: not live (unreviewed, and I18N_DRAFT_LOCALES_LIVE is off), so calls would speak English. Skipped.`);
    continue;
  }
  const mine = keys.filter((k) => hasOwnText(locale, k));
  let made = 0;
  let had = 0;
  let recorded = 0;
  const failed: string[] = [];
  for (const [i, key] of mine.entries()) {
    if (await store.exists(recordingKey(locale, key))) {
      recorded += 1;
      continue;
    }
    const text = t(locale, key);
    const file = voice.clipKey({ text, locale })!;
    if (await store.exists(file)) had += 1;
    else if (await voice.synthesize({ text, locale })) made += 1;
    else failed.push(key);
    if ((i + 1) % 20 === 0) console.log(`  ${locale}: ${i + 1}/${mine.length}`);
    if (failed.length >= 10 && made === 0) {
      console.log(`  ${locale}: ten failures and nothing made. Is the Space awake and does it speak this language?`);
      break;
    }
  }
  console.log(`${locale}: ${made} made, ${had} already there, ${recorded} recorded by a person, ${failed.length} failed, ${keys.length - mine.length} not translated.`);
  if (failed.length) console.log(`  failed: ${failed.join(', ')}`);
}
process.exit(0);
