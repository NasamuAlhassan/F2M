import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { splitMenuNumber } from './draftPlaceholders';

const load = (code: string) => JSON.parse(fs.readFileSync(new URL(`./catalogs/${code}.json`, import.meta.url), 'utf8')) as Record<string, string>;

describe('numbered menu lines', () => {
  it('holds the number aside from what gets translated', () => {
    expect(splitMenuNumber('2. Cancel')).toEqual({ number: '2. ', body: 'Cancel' });
    expect(splitMenuNumber('{count} offers')).toEqual({ number: '', body: '{count} offers' });
  });

  it('starts every translated menu line with the English number, once', () => {
    const en = load('en');
    const wrong: string[] = [];
    for (const code of ['tw', 'ee', 'dag', 'ha', 'kus']) {
      const catalog = load(code);
      for (const [key, english] of Object.entries(en)) {
        const { number } = splitMenuNumber(english);
        const text = catalog[key];
        if (!number || text === undefined) continue;
        if (!text.startsWith(number) || splitMenuNumber(text.slice(number.length)).number) wrong.push(`${code} ${key}: ${text}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
