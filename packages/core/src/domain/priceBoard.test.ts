import { describe, expect, it } from 'vitest';
import {
  BAND_MIN_FRACTION,
  baselineMedian,
  boardSentence,
  buildBoard,
  evaluateCrop,
  outlierVerdict,
  reporterFactor,
  sparklineSentence,
  type BoardRow,
  type CropCtx,
} from './priceBoard';
import { recordPrice } from './priceIntel';
import { recordFetch } from './sourceFetches';
import { getCommodityByCode } from './registries';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 9, 15, 0, 0);

const REGIONS = [
  { code: 'ASHANTI', name: 'Ashanti', lat: 6.75, lng: -1.52 },
  { code: 'BONO', name: 'Bono', lat: 7.34, lng: -2.33 },
  { code: 'NORTHERN', name: 'Northern', lat: 9.4, lng: -0.84 },
];

let seq = 0;
/** An observation `ago` days before NOW. Defaults: a reporter's market report in Ashanti, with its own key. */
function row(over: Partial<BoardRow> & { pricePerKg: number; ago?: number }): BoardRow {
  const { ago = 0, ...rest } = over;
  seq += 1;
  return {
    id: `row-${seq}`,
    regionCode: 'ASHANTI',
    market: null,
    source: 'market',
    dataset: 'reporter',
    reporterKey: `reporter:p${seq}`,
    status: 'accepted',
    observedAt: NOW - ago * DAY,
    ...rest,
  };
}
const reports = (prices: number[], over: Partial<BoardRow> & { ago?: number } = {}) => prices.map((p) => row({ pricePerKg: p, ...over }));
const ctx = (over: Partial<CropCtx> = {}): CropCtx => ({ now: NOW, perishable: false, regionCode: 'ASHANTI', regions: REGIONS, practice: false, ...over });

describe('the gate', () => {
  it('confirms a figure only with three independent people and one firm source', () => {
    const r = evaluateCrop(reports([100, 102, 104]), ctx());
    expect(r.status).toBe('confirmed');
    expect(r.headline).toMatchObject({ pricePerKg: 102, nReporters: 3, nReports: 3 });
    expect(r.headline!.kinds).toEqual(['report']);
  });

  it('shows only a range for two people, with no price and no arrow', () => {
    const r = evaluateCrop(reports([100, 110]), ctx());
    expect(r.status).toBe('thin');
    expect(r.headline!.pricePerKg).toBeNull();
    expect(r.headline!.low).toBeLessThanOrEqual(100);
    expect(r.headline!.high).toBeGreaterThanOrEqual(110);
    expect(r.change).toBeNull();
  });

  it('shows nothing for one person', () => {
    const r = evaluateCrop(reports([100]), ctx());
    expect(r.status).toBe('none');
    expect(r.headline).toBeNull();
    expect(r.observed).toBeNull();
  });

  it('never lets asks and offers publish a headline alone, however many there are', () => {
    const asks = Array.from({ length: 8 }, (_, i) => row({ pricePerKg: 100 + i, source: 'ask', dataset: null, reporterKey: `farmer:f${i}` }));
    const r = evaluateCrop(asks, ctx());
    expect(r.status).toBe('thin');
    expect(r.headline!.pricePerKg).toBeNull();
    expect(r.headline!.kinds).toEqual(['ask']);
  });

  it('counts a request or an offer as an ask, never as money', () => {
    const rows = [
      row({ pricePerKg: 100, source: 'request', dataset: null, reporterKey: 'buyer:a' }),
      row({ pricePerKg: 101, source: 'offer', dataset: null, reporterKey: 'buyer:b' }),
      row({ pricePerKg: 102, source: 'ask', dataset: null, reporterKey: 'farmer:c' }),
    ];
    expect(evaluateCrop(rows, ctx()).status).toBe('thin');
  });

  it('carries the last confirmed day greyed for 30 days for a grain, then nothing', () => {
    const old = (days: number) => reports([100, 101, 102], { ago: days });
    const at = (days: number) => evaluateCrop(old(days), ctx());
    const stale = at(12); // outside the 10-day window, inside 30 days
    expect(stale.status).toBe('stale');
    expect(stale.headline).toBeNull();
    expect(stale.lastConfirmed!.pricePerKg).toBe(101);
    expect(stale.change).toBeNull();
    expect(at(29).status).toBe('stale');
    expect(at(45).status).toBe('none');
    expect(at(45).lastConfirmed).toBeNull();
  });

  it('carries it for 14 days for a perishable', () => {
    const at = (days: number) => evaluateCrop(reports([100, 101, 102], { ago: days }), ctx({ perishable: true }));
    expect(at(10).status).toBe('stale');
    expect(at(20).status).toBe('none');
  });
});

describe('windows by kind of crop', () => {
  it('a perishable forgets a report after 4 days; a grain keeps it for 10', () => {
    const fiveDays = reports([100, 101, 102], { ago: 5 });
    expect(evaluateCrop(fiveDays, ctx({ perishable: true })).status).toBe('stale');
    expect(evaluateCrop(fiveDays, ctx({ perishable: false })).status).toBe('confirmed');
  });

  it('decays by half-life: a fresh report pulls harder than an old one', () => {
    // Three old reports at 100 against three fresh ones at 120: with equal weights the figure would sit at 110.
    const rows = [...reports([100, 100, 100], { ago: 9 }), ...reports([120, 120, 120], { ago: 0 })];
    const r = evaluateCrop(rows, ctx());
    expect(r.headline!.pricePerKg).toBeGreaterThan(114);
  });
});

describe('who counts as one voice', () => {
  it('takes one vote per reporter per day: ten reports from one person are one reporter', () => {
    const one = Array.from({ length: 10 }, (_, i) => row({ pricePerKg: 100 + i, reporterKey: 'reporter:same' }));
    const r = evaluateCrop(one, ctx());
    expect(r.status).toBe('none');
    expect(r.headline).toBeNull();
  });

  it('does not let one person carry more than a quarter of the weight', () => {
    // One person reports 200 every day for a week; three others say 100 once.
    const loud = Array.from({ length: 6 }, (_, i) => row({ pricePerKg: 200, reporterKey: 'reporter:loud', ago: i }));
    const rows = [...loud, ...reports([100, 100, 100, 100], { ago: 1 })];
    const r = evaluateCrop(rows, ctx());
    expect(r.status).toBe('confirmed');
    expect(r.headline!.pricePerKg).toBeLessThan(150);
  });

  it('keeps asks and offers to 40% of the weight', () => {
    // Three reports at 100; six asks at 130. Uncapped, the asks would outweigh the reports and set the median.
    const rows = [...reports([100, 100, 100]), ...Array.from({ length: 6 }, (_, i) => row({ pricePerKg: 130, source: 'ask', dataset: null, reporterKey: `farmer:a${i}` }))];
    const r = evaluateCrop(rows, ctx());
    expect(r.status).toBe('confirmed');
    expect(r.headline!.pricePerKg).toBe(100);
    expect(r.headline!.kinds).toEqual(['report', 'ask']);
  });

  it('keeps asks to 40% even when one firm source stands among many asking people', () => {
    // One deal at 100 and six farmers asking 150: the per-person cap alone would leave the asks with most of the
    // weight and the asks would set the "confirmed" figure on their own. With the asks held to 40%, the deal leads.
    const rows = [
      row({ pricePerKg: 100, source: 'deal', dataset: null, reporterKey: 'deal:one' }),
      ...Array.from({ length: 6 }, (_, i) => row({ pricePerKg: 150, source: 'ask', dataset: null, reporterKey: `farmer:loud${i}` })),
    ];
    const r = evaluateCrop(rows, ctx());
    expect(r.status).toBe('confirmed');
    expect(r.headline!.pricePerKg).toBeLessThan(150);
    expect(r.observed!.kind).toBe('deal');
  });

  it('counts two deals between the same accounts within a week as one report', () => {
    const deals = [row({ pricePerKg: 100, source: 'deal', dataset: null, reporterKey: 'deal:c1', ago: 1 }), row({ pricePerKg: 101, source: 'deal', dataset: null, reporterKey: 'deal:c2', ago: 3 })];
    const parties = (key: string) => (key.startsWith('deal:') ? { pair: 'buyerA|farmerB', linked: false } : null);
    const withReport = [...deals, ...reports([102])];
    const r = evaluateCrop(withReport, ctx({ dealParties: parties }));
    expect(r.status).toBe('thin'); // one pair plus one reporter is two people
    expect(r.headline!.nReporters).toBe(2);
    expect(evaluateCrop(withReport, ctx()).headline!.nReporters).toBe(3); // without the link, three deals-or-reports
  });

  it('counts the same pair again after a week', () => {
    const rows = [
      row({ pricePerKg: 100, source: 'deal', dataset: null, reporterKey: 'deal:c1', ago: 9 }),
      row({ pricePerKg: 101, source: 'deal', dataset: null, reporterKey: 'deal:c2', ago: 0 }),
    ];
    const r = evaluateCrop(rows, ctx({ dealParties: () => ({ pair: 'a|b', linked: false }) }));
    expect(r.status).toBe('thin');
    expect(r.headline!.nReporters).toBe(2);
  });

  it('ignores a deal between accounts that are one person (a wash trade)', () => {
    const deals = [1, 2, 3].map((i) => row({ pricePerKg: 100, source: 'deal', dataset: null, reporterKey: `deal:w${i}` }));
    const r = evaluateCrop(deals, ctx({ dealParties: () => ({ pair: 'x|y', linked: true }) }));
    expect(r.status).toBe('none');
  });

  it('counts people who share a phone as one', () => {
    const rows = [
      row({ pricePerKg: 100, source: 'ask', dataset: null, reporterKey: 'farmer:f1' }),
      row({ pricePerKg: 101, source: 'request', dataset: null, reporterKey: 'buyer:b1' }),
      ...reports([102]),
    ];
    const same = ctx({ identityOf: (k) => (k === 'farmer:f1' || k === 'buyer:b1' ? 'phone:+233200000001' : k) });
    expect(evaluateCrop(rows, same).headline!.nReporters).toBe(2);
    expect(evaluateCrop(rows, ctx()).headline!.nReporters).toBe(3);
  });

  it('counts a row with no reporter as its own person at half weight, and says so', () => {
    const rows = [100, 100, 100].map((p) => row({ pricePerKg: p, reporterKey: null }));
    const r = evaluateCrop(rows, ctx());
    expect(r.status).toBe('confirmed');
    expect(r.headline!.unattributed).toBe(3);
    const known = evaluateCrop(reports([100, 100, 100]), ctx());
    expect(known.headline!.unattributed).toBe(0);
  });

  it('weighs a new reporter below an old one', () => {
    const ramp = (key: string) => (key === 'reporter:new' ? 0.25 : 1);
    const rows = [row({ pricePerKg: 120, reporterKey: 'reporter:new' }), row({ pricePerKg: 100, reporterKey: 'reporter:old1' }), row({ pricePerKg: 100, reporterKey: 'reporter:old2' }), row({ pricePerKg: 100, reporterKey: 'reporter:old3' })];
    expect(evaluateCrop(rows, ctx({ reporterFactor: ramp })).headline!.pricePerKg).toBe(100);
  });
});

describe('outliers', () => {
  it('rejects a price beyond three times the usual', () => {
    const rows = [...reports([100, 100, 100, 100]), row({ pricePerKg: 400, source: 'deal', dataset: null, reporterKey: 'deal:typo' })];
    const r = evaluateCrop(rows, ctx());
    expect(r.rejectedOut).toBe(1);
    expect(r.headline!.nReporters).toBe(4);
  });

  it('holds an ask beyond 1.6 times the usual, but a deal at that level still counts', () => {
    const base = reports([100, 100, 100, 100]);
    const ask = evaluateCrop([...base, row({ pricePerKg: 190, source: 'ask', dataset: null, reporterKey: 'farmer:hi' })], ctx());
    expect(ask.heldOut).toBe(1);
    expect(ask.headline!.nReporters).toBe(4);
    const deal = evaluateCrop([...base, row({ pricePerKg: 190, source: 'deal', dataset: null, reporterKey: 'deal:real' })], ctx());
    expect(deal.headline!.nReporters).toBe(5);
  });

  it('drops a robust-z outlier once six people have reported', () => {
    const rows = [...reports([100, 101, 99, 100, 102, 98]), row({ pricePerKg: 155 })]; // 1.55x: not held, but far from the rest
    const r = evaluateCrop(rows, ctx());
    expect(r.headline!.nReporters).toBe(6);
    expect(r.headline!.pricePerKg).toBeLessThan(110);
  });

  it('uses the baseline verdicts as documented', () => {
    expect(outlierVerdict(100, 100)).toBe('ok');
    expect(outlierVerdict(170, 100)).toBe('hold');
    expect(outlierVerdict(59, 100)).toBe('hold');
    expect(outlierVerdict(301, 100)).toBe('reject');
    expect(outlierVerdict(33, 100)).toBe('reject');
    expect(outlierVerdict(5000, null)).toBe('ok');
  });

  it('does not let a flood of asks set the usual price', () => {
    const rows = [...reports([100, 100, 100]), ...Array.from({ length: 30 }, (_, i) => row({ pricePerKg: 300, source: 'ask', dataset: null, reporterKey: `farmer:z${i}` }))];
    expect(baselineMedian(rows, NOW)).toBeLessThan(200);
  });
});

describe('the figure and its band', () => {
  it('is never narrower than eight percent either side', () => {
    const r = evaluateCrop(reports([100, 100, 100]), ctx());
    expect(r.headline!.low).toBe(Math.round(100 * (1 - BAND_MIN_FRACTION)));
    expect(r.headline!.high).toBe(Math.round(100 * (1 + BAND_MIN_FRACTION)));
  });

  it('widens to the 25th to 75th percentile when the reports spread further', () => {
    const r = evaluateCrop(reports([80, 100, 120, 90, 110, 100]), ctx());
    expect(r.headline!.low).toBeLessThan(95);
    expect(r.headline!.high).toBeGreaterThan(105);
  });
});

describe('what never counts', () => {
  it('gives practice rows no weight, and shows them only as practice', () => {
    const sim = Array.from({ length: 6 }, (_, i) => row({ pricePerKg: 100 + i, dataset: 'sim', reporterKey: `reporter:s${i}` }));
    const real = evaluateCrop(sim, ctx());
    expect(real.status).toBe('none');
    expect(real.observed).toBeNull();
    const practice = evaluateCrop(sim, ctx({ practice: true }));
    expect(practice.status).toBe('none');
    expect(practice.observed!.kind).toBe('practice');
  });

  it('labels every F2M line practice on a practice server', () => {
    const r = evaluateCrop(reports([100, 101, 102]), ctx({ practice: true }));
    expect(r.status).toBe('confirmed');
    expect(r.observed!.kind).toBe('practice');
  });

  it('leaves held and rejected rows out', () => {
    const rows = [...reports([100, 101]), row({ pricePerKg: 102, status: 'held' }), row({ pricePerKg: 103, status: 'rejected' })];
    const r = evaluateCrop(rows, ctx());
    expect(r.status).toBe('thin');
  });

  it('never lets sample (reference) rows reach the board', () => {
    const seed = Array.from({ length: 5 }, (_, i) => row({ pricePerKg: 100, source: 'reference', dataset: 'seed', reporterKey: `seed:${i}` }));
    const r = evaluateCrop(seed, ctx());
    expect(r.status).toBe('none');
    expect(r.official).toBeNull();
  });

  it('keeps a published source on its own line: it never makes a crop confirmed, never moves the arrow', () => {
    const mofa = Array.from({ length: 12 }, (_, i) =>
      row({ pricePerKg: 600 + i, source: 'reference', dataset: 'mofa-srid', reporterKey: null, market: 'Kumasi', ago: 400 + i }),
    );
    const r = evaluateCrop(mofa, ctx());
    expect(r.status).toBe('none');
    expect(r.headline).toBeNull();
    expect(r.change).toBeNull();
    expect(r.official).toMatchObject({ kind: 'official', dataset: 'mofa-srid', market: 'Kumasi' });
    expect(r.official!.ageDays).toBeGreaterThan(300);
  });

  it('keeps published figures out of the usual price used by the outlier rules', () => {
    const mofa = Array.from({ length: 12 }, () => row({ pricePerKg: 900, source: 'reference', dataset: 'mofa-srid', reporterKey: null }));
    expect(baselineMedian(mofa, NOW)).toBeNull();
  });
});

describe('the change arrow', () => {
  it('appears only when both days are confirmed', () => {
    // Yesterday three people; today three more at a higher price, so both days are confirmed.
    const rows = [...reports([100, 100, 100], { ago: 2 }), ...reports([130, 130, 130], { ago: 0 })];
    const r = evaluateCrop(rows, ctx());
    expect(r.status).toBe('confirmed');
    expect(r.change).not.toBeNull();
    expect(r.change!.pct).toBeGreaterThan(0);
    expect(r.change!.fromDay).toBe('2026-12-08');
  });

  it('is absent when yesterday was thin', () => {
    const rows = [...reports([100, 100], { ago: 3 }), ...reports([130, 130, 130, 130], { ago: 0 })];
    expect(evaluateCrop(rows, ctx({ perishable: true })).change).toBeNull();
  });

  it('lists confirmed and thin days in the series, with no price on a thin day', () => {
    const rows = [...reports([100, 100], { ago: 6 }), ...reports([100, 100, 100], { ago: 0 })];
    const r = evaluateCrop(rows, ctx({ perishable: true }));
    const thin = r.series.find((p) => p.status === 'thin');
    expect(thin).toBeDefined();
    expect(thin!.pricePerKg).toBeNull();
    expect(r.series.at(-1)).toMatchObject({ status: 'confirmed', pricePerKg: 100 });
  });
});

describe('the nearest market', () => {
  it('points to the nearest place with reports, labelled as another place', () => {
    const rows = [...reports([100, 101, 102], { regionCode: 'BONO' }), ...reports([300, 301, 302], { regionCode: 'NORTHERN' })];
    const r = evaluateCrop(rows, ctx());
    expect(r.status).toBe('none');
    expect(r.nearest).toMatchObject({ regionCode: 'BONO', name: 'Bono', status: 'confirmed', pricePerKg: 101 });
    expect(r.nearest!.distanceKm).toBeGreaterThan(50);
    expect(r.nearest!.distanceKm).toBeLessThan(150);
  });

  it('is skipped when the region has its own figure, and for the whole country', () => {
    const rows = [...reports([100, 101, 102]), ...reports([200, 201, 202], { regionCode: 'BONO' })];
    expect(evaluateCrop(rows, ctx()).nearest).toBeNull();
    expect(evaluateCrop(rows, ctx({ regionCode: null })).nearest).toBeNull();
  });

  it('falls back to a thin neighbour only when no neighbour is confirmed', () => {
    const rows = [...reports([100, 110], { regionCode: 'NORTHERN' })];
    const r = evaluateCrop(rows, ctx());
    expect(r.nearest).toMatchObject({ regionCode: 'NORTHERN', status: 'thin', pricePerKg: null });
  });
});

describe('a reporter\'s weight', () => {
  it('starts at a quarter and ramps to one over two weeks, scaled by reliability', () => {
    const r = (days: number, reliability: number, status: 'active' | 'paused' = 'active') => reporterFactor({ rampStart: NOW - days * DAY, reliability, status }, NOW);
    expect(r(0, 1)).toBeCloseTo(0.25);
    expect(r(7, 1)).toBeCloseTo(0.625);
    expect(r(14, 1)).toBeCloseTo(1);
    expect(r(30, 1)).toBeCloseTo(1);
    expect(r(30, 0)).toBeCloseTo(0.5);
    expect(r(30, 0.5)).toBeCloseTo(0.75);
    expect(r(30, 1, 'paused')).toBe(0);
  });
});

describe('the sentences', () => {
  // The sentences name the year only for dates outside the current one, so pin the clock to the
  // year the sample dates are in rather than depending on when the suite runs.
  const NOW = Date.UTC(2026, 11, 15);
  const crop = (over: Record<string, unknown>) =>
    ({ commodityName: 'Maize', status: 'none', headline: null, change: null, lastConfirmed: null, lines: { observed: null, official: null, estimate: null }, nearest: null, series: [], ...over }) as never;

  it('says who and how many, and nothing about what to do', () => {
    const r = evaluateCrop(reports([100, 102, 104]), ctx());
    const text = boardSentence(
      crop({ status: r.status, headline: { ...r.headline!, pricePerUnit: null }, change: { pct: 0.05, fromDay: '2026-12-08' } }),
      'en',
      'Ashanti',
      NOW,
    );
    expect(text).toContain('Maize, Ashanti');
    expect(text).toContain('3 reports from 3 people');
    expect(text).toContain('Up 5% since 8 Dec');
    expect(text).not.toMatch(/sell|hold|accept|counter|should|could|good price/i);
  });

  it('says "not enough yet" for a range and "last confirmed" for a stale crop', () => {
    expect(boardSentence(crop({ status: 'thin', headline: { low: 9000, high: 11000, nReports: 2, nReporters: 2, unattributed: 0 } }), 'en', 'Ashanti')).toContain('not enough yet for one price');
    expect(boardSentence(crop({ status: 'stale', lastConfirmed: { day: '2026-11-30', pricePerKg: 10100 } }), 'en', 'Ashanti', NOW)).toContain('Last confirmed 30 Nov: GHS 101.00 per kg');
    const nextYear = Date.UTC(2027, 0, 5);
    expect(boardSentence(crop({ status: 'stale', lastConfirmed: { day: '2026-11-30', pricePerKg: 10100 } }), 'en', 'Ashanti', nextYear)).toContain('Last confirmed 30 Nov 2026: GHS 101.00 per kg');
  });

  it('credits a published source, with its date, and calls an old record old', () => {
    const official = { pricePerKg: 700, day: '2025-10-31', old: true, credit: 'Source: Ministry of Food and Agriculture, SRID' };
    const text = boardSentence(crop({ lines: { observed: null, official, estimate: null } }), 'en', 'Ghana');
    expect(text).toContain('31 Oct 2025 (old data)');
    expect(text).toContain('Source: Ministry of Food and Agriculture, SRID');
  });

  it('describes the line in words', () => {
    expect(sparklineSentence(crop({}), 'en')).toMatch(/Not enough confirmed days/);
    const series = [
      { day: '2026-12-01', pricePerKg: 100, n: 3, status: 'confirmed' },
      { day: '2026-12-09', pricePerKg: 120, n: 3, status: 'confirmed' },
    ];
    expect(sparklineSentence(crop({ series }), 'en')).toContain('lowest GHS 1.00, highest GHS 1.20');
  });
});

// ── from the database ───────────────────────────────────────────────────────

describe('the board from the database', () => {
  const crop = (code: string) => getCommodityByCode(code).id;
  const FUTURE = Date.now() + 500 * DAY; // far enough ahead that the seed's reference rows are not in play anyway

  it('builds a confirmed row from reports and deals, with provenance on every line', async () => {
    const c = crop('SORGHUM');
    const now = Date.now();
    for (let i = 0; i < 3; i += 1) {
      await recordPrice({ commodityId: c, regionCode: 'NORTHERN', market: 'Tamale', pricePerKg: 500 + i, source: 'market', dataset: 'reporter', refId: `bd-rep-${i}`, reporterKey: `reporter:bd${i}`, observedAt: now - i * 1000 });
    }
    const board = await buildBoard({ regionCode: 'NORTHERN', now });
    const row = board.crops.find((x) => x.commodityCode === 'SORGHUM')!;
    expect(row.status).toBe('confirmed');
    expect(row.headline).toMatchObject({ pricePerKg: 501, nReporters: 3 });
    expect(row.headline!.pricePerUnit).toBe(Math.round(501 * row.unit!.kgPerUnit));
    expect(row.lines.observed).toMatchObject({ kind: 'report', unit: 'kg', n: 3, ageDays: 0, source: 'f2m', place: 'Northern' });
    expect(row.sentence).toContain('3 reports from 3 people');
    expect(board.simulated).toBe(false);
    // The estimate is its own line, labelled so.
    expect(row.lines.estimate!.kind).toBe('estimate');
  });

  it('leaves held and rejected reports out', async () => {
    const c = crop('MILLET');
    const now = Date.now();
    for (let i = 0; i < 3; i += 1) {
      await recordPrice({ commodityId: c, regionCode: 'NORTHERN', pricePerKg: 700 + i, source: 'market', dataset: 'reporter', refId: `bd-h-${i}`, reporterKey: `reporter:h${i}`, status: i === 0 ? 'held' : i === 1 ? 'rejected' : 'accepted', observedAt: now });
    }
    const row = (await buildBoard({ regionCode: 'NORTHERN', now })).crops.find((x) => x.commodityCode === 'MILLET')!;
    expect(row.status).toBe('none');
  });

  it('puts the MoFA file on the official line, credited and dated, and never in the headline', async () => {
    const c = crop('COWPEA');
    const day = Date.UTC(2025, 9, 31, 12);
    for (let i = 0; i < 4; i += 1) {
      await recordPrice({ commodityId: c, regionCode: 'ASHANTI', market: 'Kumasi Central', pricePerKg: 900 + i * 10, source: 'reference', dataset: 'mofa-srid', refId: `bd-mofa-${i}`, observedAt: day });
    }
    await recordFetch('mofa-srid', { ok: true, rows: 4, dataDate: '2025-10-31', at: Date.UTC(2026, 11, 8) });
    const row = (await buildBoard({ regionCode: 'ASHANTI', locale: 'en' })).crops.find((x) => x.commodityCode === 'COWPEA')!;
    expect(row.status).toBe('none');
    expect(row.headline).toBeNull();
    expect(row.lines.observed).toBeNull();
    expect(row.lines.official).toMatchObject({ kind: 'official', source: 'mofa-srid', day: '2025-10-31', old: true, dataThrough: '2025-10-31', updatedAt: Date.UTC(2026, 11, 8), place: 'Kumasi Central' });
    expect(row.lines.official!.credit).toBe('Source: Ministry of Food and Agriculture, SRID');
    expect(row.sentence).toContain('(old data)');
    expect(row.sentence).toContain('Source: Ministry of Food and Agriculture, SRID');
  });

  it('ignores the seed placeholders and says nothing for a crop with no data', async () => {
    const row = (await buildBoard({ regionCode: 'ASHANTI', now: FUTURE })).crops.find((x) => x.commodityCode === 'SOYBEAN')!;
    expect(row.status).toBe('none');
    expect(row.lines.estimate).toBeNull();
    expect(row.sentence).toMatch(/no recent reports/);
  });

  it('reads the crop\'s clock for its window', async () => {
    const board = await buildBoard({ now: Date.now() });
    expect(board.crops.find((x) => x.commodityCode === 'TOMATO')!.perishable).toBe(true);
    expect(board.crops.find((x) => x.commodityCode === 'MAIZE')!.perishable).toBe(false);
  });

  it('refuses an unknown region', async () => {
    await expect(buildBoard({ regionCode: 'ATLANTIS' })).rejects.toThrow();
  });
});
