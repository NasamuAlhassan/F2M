import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { splitMenuNumber } from './draftPlaceholders';

const load = (code: string) => JSON.parse(fs.readFileSync(new URL(`./catalogs/${code}.json`, import.meta.url), 'utf8')) as Record<string, string>;

describe('crop and unit names', () => {
  it('never gives two crops, or two units, the same word', () => {
    const shared: string[] = [];
    for (const code of ['en', 'tw', 'ee', 'dag', 'ha', 'kus']) {
      const catalog = load(code);
      for (const kind of ['commodity.', 'unit.']) {
        const seen = new Map<string, string>();
        for (const [key, name] of Object.entries(catalog)) {
          if (!key.startsWith(kind)) continue;
          const word = name.trim().toLowerCase();
          if (seen.has(word)) shared.push(`${code}: ${seen.get(word)} and ${key} are both "${name}"`);
          seen.set(word, key);
        }
      }
    }
    expect(shared).toEqual([]);
  });
});

/**
 * A machine draft can give two choices the same words ("press 1 for yes, press 2 for yes"), and the
 * farmer then commits produce while meaning to refuse. This catches identical wording only: a draft
 * that says the wrong thing in different words still needs a speaker to find it.
 */
describe('choices a farmer must tell apart', () => {
  const MENUS = [
    'voice.offer.menu', 'voice.bid.menu2', 'voice.bid.combinedMenu', 'voice.claim.menu', 'voice.grade.menu',
    'voice.common.yesNo', 'voice.listing.reviewMenu', 'voice.short.reviewMenu', 'voice.listing.changeMenu',
    'voice.listing.askHarvest', 'voice.listing.askReady', 'voice.listing.askReadyPerishable', 'voice.line.lotMenu',
  ];
  const PAIRS = [
    ['ussd.offer.yes', 'ussd.offer.no'],
    ['ussd.group.join', 'ussd.group.decline'],
    ['ussd.common.confirm', 'ussd.common.cancel'],
    ['ussd.offer.accept', 'ussd.offer.decline'],
    ['ussd.claim.accept', 'ussd.claim.refuse'],
    ['ussd.grade.agree', 'ussd.grade.dispute'],
    ['ussd.resume.yes', 'ussd.resume.again'],
  ];
  /** The words that follow each number, without punctuation or a trailing "or". */
  const options = (text: string) =>
    text
      .split(/\b\d\b/)
      .slice(1)
      .map((part) => part.replace(/[.,;:!?]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/ (or|anaa|alo|bee|bɛɛ|ko)$/, ''));

  it('never words two numbered choices the same way', () => {
    const same: string[] = [];
    for (const code of ['en', 'tw', 'ee', 'dag', 'ha', 'kus']) {
      const catalog = load(code);
      for (const key of MENUS) {
        const text = catalog[key];
        // Half-translated lines keep the English "Press 1 for the …", which repeats by nature.
        if (text === undefined || /press \d for the/i.test(text)) continue;
        const said = options(text);
        if (new Set(said).size < said.length) same.push(`${code} ${key}: ${text}`);
      }
      for (const [a, b] of PAIRS) {
        const first = (key: string) => catalog[key!]?.slice(3).trim().toLowerCase().split(/[ ,]/)[0];
        if (first(a!) !== undefined && first(a!) === first(b!)) same.push(`${code}: ${a} and ${b} both start "${first(a!)}"`);
      }
    }
    expect(same).toEqual([]);
  });
});

describe('opposite directions', () => {
  const OPPOSITES = [
    ['price.board.change.up', 'price.board.change.down'],
    ['advice.context.below', 'advice.context.above'],
    ['price.hint.sell.high', 'price.hint.sell.low'],
    ['price.hint.sell.very_high', 'price.hint.sell.very_low'],
    ['price.hint.buy.high', 'price.hint.buy.low'],
    ['price.hint.buy.very_high', 'price.hint.buy.very_low'],
  ];

  it('never words "up" and "down", or "above" and "below", the same way', () => {
    const same: string[] = [];
    for (const code of ['en', 'tw', 'ee', 'dag', 'ha', 'kus']) {
      const catalog = load(code);
      for (const [a, b] of OPPOSITES) {
        if (catalog[a!] !== undefined && catalog[a!]!.toLowerCase() === catalog[b!]!.toLowerCase()) same.push(`${code}: ${a} and ${b}`);
        // The words before the first blank must differ too: that is where "up" or "above" sits.
        const lead = (text: string | undefined) => (text ?? '').split(/\{/)[0]!.trim().toLowerCase();
        if (lead(catalog[a!]) !== '' && lead(catalog[a!]) === lead(catalog[b!])) same.push(`${code}: ${a} and ${b} open the same way`);
      }
    }
    expect(same).toEqual([]);
  });
});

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
