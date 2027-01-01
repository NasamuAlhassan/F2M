/**
 * The impact page's small sums: how a payout time reads, the listing shares that must add up to
 * 100, and the shared price axis.
 *
 *   npx vitest run apps/web/src/lib/impact.test.ts
 */
import { describe, expect, it } from 'vitest';
import { channelShares, durationParts, onAxis, priceAxis, priceComparison, wholeCedis, wholePct } from './impact';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe('the impact page’s sums', () => {
  it('reads a payout time in its two largest units', () => {
    expect(durationParts(19_236_335)).toEqual({ unit: 'hm', a: 5, b: 21 });
    expect(durationParts(2 * 24 * HOUR + 3 * HOUR + 10 * MIN)).toEqual({ unit: 'dh', a: 2, b: 3 });
    expect(durationParts(45 * MIN)).toEqual({ unit: 'm', a: 45, b: 0 });
    expect(durationParts(-5)).toEqual({ unit: 'm', a: 0, b: 0 });
  });

  it('gives the listing channels shares that add up to 100', () => {
    const parts = channelShares({ total: 21, ussd: 15, voice: 4, web: 2, basicPhoneShare: 19 / 21 });
    expect(parts.map((p) => p.key)).toEqual(['ussd', 'voice', 'web']);
    expect(parts.reduce((s, p) => s + p.pct, 0)).toBe(100);
    expect(parts.find((p) => p.key === 'voice')!.pct).toBe(19);
    expect(channelShares({ total: 3, ussd: 1, voice: 1, web: 1, basicPhoneShare: 2 / 3 }).reduce((s, p) => s + p.pct, 0)).toBe(100);
    expect(channelShares({ total: 0, ussd: 0, voice: 0, web: 0, basicPhoneShare: null }).every((p) => p.pct === 0)).toBe(true);
    expect(wholePct(0.905)).toBe(90);
    expect(wholePct(1)).toBe(100);
  });

  it('puts every price row on one axis with room at both ends', () => {
    const axis = priceAxis([
      { commodityCode: 'MAIZE', trades: 3, agreedPerKg: 650, publishedPerKg: 620, publishedDay: '2026-12-28', source: 'wfp', credit: null, old: false, gapPct: 5 },
      { commodityCode: 'RICE', trades: 1, agreedPerKg: 1200, publishedPerKg: 1300, publishedDay: '2026-12-28', source: 'wfp', credit: null, old: false, gapPct: -8 },
    ])!;
    expect(axis.min).toBeLessThan(620);
    expect(axis.max).toBeGreaterThan(1300);
    expect(onAxis(620, axis)).toBeGreaterThan(0);
    expect(onAxis(1300, axis)).toBeLessThan(100);
    expect(onAxis(99_999, axis)).toBe(100);
    expect(priceAxis([])).toBeNull();
  });

  it('never sets made-up trades against a real market price, and says so when there is nothing to compare', () => {
    const row = { commodityCode: 'MAIZE', trades: 3, agreedPerKg: 650, publishedPerKg: 620, publishedDay: '2026-12-28', source: 'wfp', credit: 'WFP', old: false, gapPct: 5 };
    // Made-up trades: no comparison drawn, whatever published prices exist.
    expect(priceComparison({ simulated: true, prices: [row] })).toBe('simulated');
    expect(priceComparison({ simulated: true, prices: [] })).toBe('simulated');
    // Real trades: drawn only where a published price exists.
    expect(priceComparison({ simulated: false, prices: [] })).toBe('none');
    expect(priceComparison({ simulated: false, prices: [row] })).toBe('rows');
  });

  it('writes a value at a glance in whole cedis', () => {
    expect(wholeCedis(4_313_400)).toBe('43,134');
  });
});
