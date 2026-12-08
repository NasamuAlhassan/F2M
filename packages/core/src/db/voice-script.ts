// `npm run voice:script`
// Writes the sheets people record from (docs/recording/): one per language with every fixed line a
// call says, and the listing sentences used to measure how well calls understand people.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AVAILABLE_LOCALES, englishKeys, hasOwnText, t, tDraft } from '../i18n/index';
import { isFixedLine } from '../providers/tts/prompt';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/recording');

/** The lines a caller hears most come first, so a speaker who stops halfway has done the useful half. */
const ORDER = ['voice.common.', 'voice.join.', 'voice.line.', 'voice.short.', 'voice.listing.', 'voice.offer.', 'voice.bid.', 'voice.grade.'];
const rank = (key: string) => {
  const i = ORDER.findIndex((p) => key.startsWith(p));
  return i < 0 ? ORDER.length : i;
};

/** A spreadsheet cell, quoted so commas and quotes survive. */
const cell = (v: string) => `"${v.replaceAll('"', '""')}"`;
/** The byte-order mark makes Excel read ɛ, ɔ and ŋ correctly. */
const write = (name: string, rows: string[][]) => fs.writeFileSync(path.join(OUT, name), `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`, 'utf8');

fs.mkdirSync(OUT, { recursive: true });
const keys = englishKeys()
  .filter((k) => k.startsWith('voice.') && isFixedLine(k))
  .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

for (const { code, label } of AVAILABLE_LOCALES) {
  write(`prompts-${code}.csv`, [
    code === 'en' ? ['File name', 'Say this', 'Recorded by'] : ['File name', 'English (the meaning)', `${label} draft (correct it if wrong)`, 'What you actually said', 'Recorded by'],
    ...keys.map((k) => (code === 'en' ? [k, t('en', k), ''] : [k, t('en', k), hasOwnText(code, k) ? tDraft(code, k) : '', '', ''])),
  ]);
}

// What a farmer might say when listing produce. `meant` is what the app should take from it.
const SENTENCES: Array<{ say: string; meant: { crop?: string; unit?: string; quantity?: number; price?: number } }> = [
  { say: 'I have ten bags of maize.', meant: { crop: 'MAIZE', quantity: 10 } },
  { say: 'I want to sell five fifty kilo bags of maize at three hundred cedis each.', meant: { crop: 'MAIZE', unit: 'BAG_50KG', quantity: 5, price: 300 } },
  { say: 'I have twenty crates of tomatoes.', meant: { crop: 'TOMATO', quantity: 20 } },
  { say: 'My tomatoes are ready, eight crates, six hundred cedis a crate.', meant: { crop: 'TOMATO', quantity: 8, price: 600 } },
  { say: 'I have two hundred tubers of yam.', meant: { crop: 'YAM' } },
  { say: 'I am selling fifteen bags of rice.', meant: { crop: 'RICE', quantity: 15 } },
  { say: 'There are four bags of groundnuts to sell, five hundred cedis each.', meant: { crop: 'GROUNDNUT', quantity: 4, price: 500 } },
  { say: 'I have onions, twelve bags.', meant: { crop: 'ONION', quantity: 12 } },
  { say: 'Seven bags of soya beans, ready next week.', meant: { crop: 'SOYBEAN', quantity: 7 } },
  { say: 'I harvested yesterday, thirty bags of millet.', meant: { crop: 'MILLET', quantity: 30 } },
  { say: 'I have three bags of cowpea and the buyers can make me an offer.', meant: { crop: 'COWPEA', quantity: 3 } },
  { say: 'Six bags of sorghum, good quality.', meant: { crop: 'SORGHUM', quantity: 6 } },
  { say: 'I have cassava, nine bags.', meant: { crop: 'CASSAVA', quantity: 9 } },
  { say: 'Pepper, ten bags, four hundred cedis for one.', meant: { crop: 'PEPPER', quantity: 10, price: 400 } },
  { say: 'I have fifty bunches of plantain.', meant: { crop: 'PLANTAIN', quantity: 50 } },
];

write('listing-sentences.csv', [
  ['Number', 'Say this in your own words, in your language', 'What you actually said', 'Spoken by'],
  ...SENTENCES.map((s, i) => [String(i + 1).padStart(2, '0'), s.say, '', '']),
]);
fs.writeFileSync(
  path.join(OUT, 'cases.json'),
  `${JSON.stringify(
    AVAILABLE_LOCALES.flatMap((l) => SENTENCES.map((s, i) => ({ file: `${l.code}-speaker1-${String(i + 1).padStart(2, '0')}.wav`, locale: l.code, expect: s.meant }))),
    null,
    1,
  )}\n`,
);
console.log(`${keys.length} prompt lines per language and ${SENTENCES.length} listing sentences written to docs/recording/.`);
