import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const en = JSON.parse(fs.readFileSync(new URL('./catalogs/en.json', import.meta.url), 'utf8')) as Record<string, string>;

/**
 * docs/VISION.md, section 17: F2M never tells anyone to sell, hold, accept or counter, and never
 * calls a price good or bad. Price hints and advice give context and a range; the person decides.
 * docs/plans/intelligence.md, section 3.
 */
const FORBIDDEN = /\bgood price\b|\bbad price\b|\bgreat price\b|\baccept(ing)?\b|\bcounter(ing)?\b|\bsell now\b|\bhold (on|your|it|off)\b|\byou (could|should|must|ought)\b|ask for more|\bmay pass\b|\bsay no\b|unlikely to accept|paying too much/i;

/** The catalogue areas where wording is held to the rule: price hints, advice, the daily board and its reports. */
const GUARDED_PREFIXES = ['price.hint.', 'advice.', 'advice.rule.', 'advice.short.', 'price.board.', 'price.report.', 'ussd.report.price.', 'ussd.prices.', 'outlook.', 'ussd.intent.', 'match.'];

describe('wording that must not come back', () => {
  it('keeps price hints and advice to context, never a push to commit or a verdict on a deal', () => {
    const found = Object.entries(en)
      .filter(([key]) => GUARDED_PREFIXES.some((prefix) => key.startsWith(prefix)))
      .filter(([, text]) => FORBIDDEN.test(text))
      .map(([key, text]) => `${key}: ${text}`);
    expect(found).toEqual([]);
  });

  it('keeps outlook sentences free of any word that sounds like an instruction to trade', () => {
    const found = Object.entries(en)
      .filter(([key]) => key.startsWith('outlook.'))
      .filter(([, text]) => /\b(sell|selling|hold|holding|accept|counter|should|must)\b/i.test(text))
      .map(([key, text]) => `${key}: ${text}`);
    expect(found).toEqual([]);
    // Every number shown carries the standing line.
    expect(en['outlook.disclaimer']).toMatch(/not a promise/i);
    expect(en['outlook.disclaimer']).toMatch(/estimate, not an official price/i);
  });

  it("says an alert's price is F2M's estimate, and never pushes a trade", () => {
    // domain/alerts.ts fills these with estimatePrice: F2M's own figure from deals, reports, asks and offers.
    const keys = ['notif.priceWatchAbove', 'notif.priceWatchBelow', 'notif.priceUp', 'notif.priceDown', 'sms.priceWatchAbove', 'sms.priceWatchBelow', 'sms.priceUp', 'sms.priceDown', 'notif.priceNoteUnder', 'notif.priceNoteOver'];
    const said = (key: string) => (en[key] ?? '').replace(/Farm to Market/g, ''); // the name, not a claim about a price
    const found = keys.filter((key) => !en[key] || !/estimate/i.test(said(key)) || /market/i.test(said(key)) || FORBIDDEN.test(said(key))).map((key) => `${key}: ${en[key]}`);
    expect(found).toEqual([]);
  });

  it('has board sentences to hold to the rule', () => {
    expect(Object.keys(en).filter((key) => key.startsWith('price.board.')).length).toBeGreaterThan(10);
  });

  it('says where a USSD price comes from, when, and how many reports it rests on', () => {
    const line = en['ussd.prices.estimate']!;
    expect(line).toMatch(/estimate/i);
    expect(line).toContain('{date}');
    expect(line).toContain('{count}');
    expect(en['ussd.prices.market']).toBeUndefined();
  });
});
