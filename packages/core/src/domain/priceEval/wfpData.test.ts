import { describe, expect, it } from 'vitest';
import { syntheticCsv, WFP_HEADER } from './fixtures';
import { buildPanels, kgPerUnit, monthIndex, monthLabel, parseWfpCsv, qualityScreen, regionOf, repeatShare } from './wfpData';

const row = (date: string, market: string, commodity: string, unit: string, price: number | string, extra: { admin1?: string; pricetype?: string; currency?: string; flag?: string } = {}) =>
  `${date},${extra.admin1 ?? 'ASHANTI'},x,${market},1,0,0,cat,${commodity},1,${unit},${extra.flag ?? 'actual'},${extra.pricetype ?? 'Wholesale'},${extra.currency ?? 'GHS'},${price},0`;

describe('reading the file', () => {
  it('skips the HXL tag row and blanks, and keeps what it needs', () => {
    const rows = parseWfpCsv(syntheticCsv({ years: 1 }) + '\n\n');
    expect(rows).toHaveLength(48);
    expect(rows[0]).toMatchObject({ date: '2010-01-15', market: 'Kumasi', commodity: 'Maize', unit: '100 KG', pricetype: 'Wholesale', currency: 'GHS' });
    expect(rows[0]!.month).toBe(monthIndex(2010, 0));
    expect(monthLabel(rows[0]!.month)).toBe('2010-01');
  });
  it('refuses a file that is not WFP-shaped', () => {
    expect(() => parseWfpCsv('a,b,c\n1,2,3')).toThrow(/WFP/);
  });
  it('converts units and maps regions as the importer does', () => {
    expect(kgPerUnit('91 KG')).toBe(91);
    expect(kgPerUnit('KG')).toBe(1);
    expect(kgPerUnit('Bunch')).toBe(12);
    expect(kgPerUnit('100 Tubers')).toBe(250);
    expect(kgPerUnit('30 pcs')).toBeNull();
    expect(regionOf('Techiman', 'BRONG AHAFO')).toBe('BONO_EAST');
    expect(regionOf('Sunyani', 'BRONG AHAFO')).toBe('BONO');
    expect(regionOf('Kumasi', 'ASHANTI')).toBe('ASHANTI');
    expect(regionOf('Nowhere', 'ATLANTIS')).toBeNull();
  });
});

describe('cleaning into panels', () => {
  const csv = [
    WFP_HEADER,
    row('2020-01-15', 'Kumasi', 'Maize', '100 KG', 200),
    row('2020-01-15', 'Techiman', 'Maize', '100 KG', 180, { admin1: 'BRONG AHAFO' }),
    row('2020-01-15', 'Tamale', 'Maize', '100 KG', 220, { admin1: 'NORTHERN' }),
    row('2020-01-15', 'Accra', 'Maize', '100 KG', 2000, { admin1: 'GREATER ACCRA' }), // 10x the median: an outlier
    row('2020-01-15', 'Kumasi', 'Maize', '100 KG', 210), // a second reading for the same market-month: merged
    row('2020-02-15', 'Kumasi', 'Maize', '100 KG', 230), // one market only: no national value
    row('2020-01-15', 'Kumasi', 'Eggs', '30 pcs', 20), // not a crop F2M trades
    row('2020-01-15', 'Kumasi', 'Maize', '100 KG', 0), // no price
    row('2020-01-15', 'Kumasi', 'Maize', '100 KG', 5, { currency: 'USD' }), // not cedis
    row('2020-01-15', 'Kumasi', 'Maize', 'Sack', 5), // unknown unit
    row('2020-01-15', 'Kumasi', 'Maize', 'KG', 3, { pricetype: 'Retail' }), // the other price type
  ].join('\n');
  const { panels, log } = buildPanels(parseWfpCsv(csv), 'Wholesale');
  const reason = (r: RegExp) => log.dropped.find((d) => r.test(d.reason))?.rows ?? 0;

  it('counts every row it sets aside, by reason', () => {
    expect(log.rowsRead).toBe(11);
    expect(reason(/not a crop/)).toBe(1);
    expect(reason(/cedis/)).toBe(1);
    expect(reason(/missing, zero/)).toBe(1);
    expect(reason(/unit/)).toBe(1);
    expect(reason(/other price type/)).toBe(1);
    expect(reason(/median across markets/)).toBe(1);
    expect(log.duplicatesMerged).toBe(1);
    expect(log.notTraded).toEqual({ Eggs: 1 });
  });

  it('builds one panel per commodity and unit, in pesewas per kg', () => {
    expect(panels).toHaveLength(1);
    const p = panels[0]!;
    expect(p.key).toBe('Wholesale|Maize|100 KG');
    expect(p.start).toBe(monthIndex(2020, 0));
    expect(p.length).toBe(2);
    const kumasi = p.markets.find((m) => m.market === 'Kumasi')!;
    expect(kumasi.values[0]).toBeCloseTo(205, 6); // median of 200 and 210 cedis per 100 kg
    expect(p.markets.find((m) => m.market === 'Accra')?.values[0] ?? NaN).toBeNaN(); // the outlier is gone
    expect(p.national[0]).toBeCloseTo(205, 6); // median of 205, 180, 220
    expect(p.national[1]).toBeNaN(); // one market is not a national price
    expect(log.singleMarketMonths[p.key]).toBe(1);
    expect(p.hub[0]).toBeCloseTo(205, 6); // Kumasi, Techiman and Tamale are the hubs
    expect(p.markets.find((m) => m.market === 'Techiman')!.regionCode).toBe('BONO_EAST');
    expect(p.rows.map((r) => r.pricePerKg)).toEqual([205, 220, 180, 230]); // month by month, markets in name order
  });
});

describe('the quality screen', () => {
  it('flags unit breaks, counting only months before the cut-off', () => {
    // Every market switches to a unit 20 times bigger in odd months (the whole cross-section, as in the real file, so the outlier rule cannot catch it).
    const breaks = syntheticCsv({ years: 4, tweak: ({ year, month0, price }) => (month0 % 2 === 1 && year < 2013 ? price * 20 : price) });
    const rows = parseWfpCsv(breaks);
    const { panels } = buildPanels(rows, 'Wholesale');
    const before = qualityScreen(panels, monthIndex(2013, 0))[0]!;
    expect(before.flagged).toBe(true);
    expect(before.share).toBeGreaterThan(0.2);
    // A clean file is not flagged, and breaks after the cut-off are not seen.
    const late = buildPanels(parseWfpCsv(syntheticCsv({ years: 4, tweak: ({ year, price }) => (year === 2013 ? price * 20 : price) })), 'Wholesale');
    expect(qualityScreen(late.panels, monthIndex(2013, 0))[0]!.flagged).toBe(false);
  });

  it('counts exact repeats by price flag', () => {
    const csv = [WFP_HEADER, row('2020-01-15', 'Kumasi', 'Maize', '100 KG', 200), row('2020-02-15', 'Kumasi', 'Maize', '100 KG', 200, { flag: 'aggregate' }), row('2020-03-15', 'Kumasi', 'Maize', '100 KG', 210, { flag: 'aggregate' })].join('\n');
    const { panels } = buildPanels(parseWfpCsv(csv), 'Wholesale');
    expect(repeatShare(panels)).toEqual([{ flag: 'aggregate', pairs: 2, repeats: 1 }]);
  });
});
