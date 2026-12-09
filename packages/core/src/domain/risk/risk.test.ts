import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ACTION_KEYS, FIXED_KEYS, HARMLESS_KEYS, RULE_TITLE_KEYS, SENTENCE_KEYS } from './explain';
import { RULE_IDS } from './rules';

/**
 * The words of the risk checks (docs/plans/intelligence.md, section 7): neutral on purpose. A flag says "worth a
 * look" and "unusual"; it never says what a person is.
 */

const here = fileURLToPath(new URL('.', import.meta.url));
const en = JSON.parse(readFileSync(`${here}../../i18n/catalogs/en.json`, 'utf8')) as Record<string, string>;
const riskEntries = Object.entries(en).filter(([key]) => key.startsWith('risk.'));

/** Words that name a person's character or a crime. A flag is a question about a pattern, never an accusation. */
const FORBIDDEN = [
  'fraud',
  'fraudster',
  'fraudulent',
  'scam',
  'scammer',
  'cheat',
  'cheater',
  'liar',
  'lying',
  'lie',
  'guilty',
  'suspicious',
  'suspect',
  'fake',
  'steal',
  'stealing',
  'thief',
  'dishonest',
  'criminal',
  'crook',
  'bogus',
  'swindle',
  'deceive',
  'deceit',
];

describe('risk.* catalogue', () => {
  it('has wording, and plenty of it', () => {
    expect(riskEntries.length).toBeGreaterThan(100);
    for (const [key, value] of riskEntries) expect(value.trim().length, key).toBeGreaterThan(0);
  });

  it('uses none of the forbidden words, in any of its text', () => {
    for (const [key, value] of riskEntries) {
      for (const word of FORBIDDEN) {
        expect(new RegExp(`\\b${word}\\b`, 'i').test(value), `${key} says "${word}": ${value}`).toBe(false);
      }
    }
  });

  it('never calls a person bad or a flag a finding: no verdict words', () => {
    for (const [key, value] of riskEntries) {
      expect(/\b(proved|proven|proof|convicted|blacklist(ed)?|banned|ban)\b/i.test(value), `${key}: ${value}`).toBe(false);
    }
  });

  it('has every key the code can emit, and no key the code cannot', () => {
    const known = new Set<string>([...Object.values(RULE_TITLE_KEYS), ...SENTENCE_KEYS, ...HARMLESS_KEYS, ...ACTION_KEYS, ...FIXED_KEYS]);
    for (const key of known) expect(en[key], `missing ${key}`).toBeTruthy();
    for (const [key] of riskEntries) expect(known.has(key), `${key} is not used by any rule`).toBe(true);
  });

  it('has a title for every rule, and a sentence for it', () => {
    for (const rule of RULE_IDS) {
      expect(RULE_TITLE_KEYS[rule], rule).toBeTruthy();
      const code = rule.split('_')[0]!;
      expect(SENTENCE_KEYS.some((k) => k.startsWith(`risk.sentence.${code}`)), `no sentence for ${rule}`).toBe(true);
    }
  });

  it('every risk.* key written in the rules, engine and service is in the catalogue', () => {
    for (const file of ['rules.ts', 'engine.ts', 'service.ts', 'explain.ts']) {
      const text = readFileSync(`${here}${file}`, 'utf8');
      for (const m of text.matchAll(/'(risk\.[A-Za-z0-9_.]*[A-Za-z0-9_])'/g)) expect(en[m[1]!], `${file} writes ${m[1]}`).toBeTruthy();
    }
  });

  it('shows no raw {placeholder}: each one a sentence uses is a parameter its rule passes', () => {
    const S1 = ['failed', 'total', 'sharePercent', 'hours'];
    const passed: Record<string, string[]> = {
      'risk.sentence.R1_high': ['times', 'low', 'high'],
      'risk.sentence.R1_low': ['times', 'low', 'high'],
      'risk.sentence.R2': ['times', 'priorMaxKg'],
      'risk.sentence.R3': ['hours', 'sizeGapPercent'],
      'risk.sentence.R4': ['orderedKg', 'listedKg', 'orders'],
      'risk.sentence.R5': ['orders', 'failures', 'recent', 'days'],
      'risk.sentence.R6': ['orders', 'unpaid'],
      'risk.sentence.R7': ['times', 'farmers'],
      'risk.sentence.R9': ['orders', 'below'],
      'risk.sentence.R10_shared': ['accounts'],
      'risk.sentence.R10_pair': ['sharedBoth'],
      'risk.sentence.R11_pair': ['times', 'deals', 'days'],
      'risk.sentence.R11_share': ['sharePercent', 'reports', 'days'],
      'risk.sentence.R12': ['reporters', 'days'],
      'risk.sentence.R14': ['lots', 'crops'],
      'risk.sentence.R15': ['calls', 'days'],
      'risk.sentence.S1_funding': S1,
      'risk.sentence.S1_grading': S1,
      'risk.sentence.S1_delivery': S1,
      'risk.sentence.S1_voice': S1,
    };
    expect(Object.keys(passed).sort()).toEqual([...SENTENCE_KEYS].sort());
    for (const key of SENTENCE_KEYS) {
      for (const m of en[key]!.matchAll(/\{(\w+)\}/g)) expect(passed[key], `${key} uses {${m[1]}}`).toContain(m[1]);
    }
  });
});
