import { describe, expect, it } from 'vitest';
import { addEnsemble, addIntervals, adoptionTests, cellMetrics, DEFAULT_OPTIONS, devScores, evaluatePanels, periodIndex, pooledMetrics, primarySeries, type HorizonRecords, type SeriesRecords } from './evaluate';
import { syntheticCsv } from './fixtures';
import type { MethodId } from './methods';
import { forecastDump, methodList, panelSummaries, renderMarkdown, summariseRun, bandCoverage, type ReportData } from './report';
import { buildPanels, monthIndex, parseWfpCsv, type Panel } from './wfpData';

/** A hand-made series: actual prices, naive = last month, and other methods given as multipliers of the actual. */
function fakeSeries(id: string, opts: { months: number; start: number; methods: Partial<Record<MethodId, (i: number, actual: number) => number>>; crop?: string; h?: number[] }): SeriesRecords {
  const hs = opts.h ?? [1, 2];
  const price = (i: number) => 100 * (1 + 0.1 * Math.sin(i / 2)) * 1.01 ** i;
  return {
    id,
    panelKey: id.split('|').slice(0, 3).join('|'),
    crop: opts.crop ?? 'MAIZE',
    commodity: 'Maize',
    unit: '100 KG',
    pricetype: 'Wholesale',
    level: 'national',
    market: null,
    regionCode: null,
    devObs: opts.months,
    holdoutObs: 12,
    flagged: false,
    byH: hs.map((h) => {
      const t = Array.from({ length: opts.months - h }, (_, i) => i);
      const acc: HorizonRecords = {
        h,
        t,
        target: t.map((i) => opts.start + i + h),
        last: t.map(price),
        actual: t.map((i) => price(i + h)),
        scale: t.map(() => 0.05),
        f: { naive: t.map(price) },
        lo: {},
        hi: {},
        bandLow: t.map(() => NaN),
        bandHigh: t.map(() => NaN),
      };
      for (const [m, fn] of Object.entries(opts.methods)) acc.f[m as MethodId] = t.map((i) => fn!(i, price(i + h)));
      return acc;
    }),
  };
}

const START = monthIndex(2015, 0);
const HOLDOUT = START + 60 - 12; // the last 12 target months of a 60-month series

describe('splitting and scoring', () => {
  const rec = fakeSeries('Wholesale|Maize|100 KG|national', { months: 60, start: START, methods: { ets: (i, a) => a * (1 + 0.01 * Math.sin(i)) } });
  const acc = rec.byH[0]!;

  it('puts a forecast in the held-out period by its target month', () => {
    const held = periodIndex(acc, 'holdout', HOLDOUT);
    expect(held.every((i) => acc.target[i]! >= HOLDOUT)).toBe(true);
    expect(periodIndex(acc, 'dev', HOLDOUT).every((i) => acc.target[i]! < HOLDOUT)).toBe(true);
    expect(held.length + periodIndex(acc, 'dev', HOLDOUT).length).toBe(acc.t.length);
    expect(held).toHaveLength(12);
  });

  it('naive against itself is 1; a near-perfect method wins', () => {
    const naive = cellMetrics(rec, acc, 'naive', 'dev', HOLDOUT, 0.04);
    expect(naive.relMase).toBeCloseTo(1, 12);
    expect(naive.dm).toBeNull();
    const ets = cellMetrics(rec, acc, 'ets', 'dev', HOLDOUT, 0.04);
    expect(ets.relMase!).toBeLessThan(0.5);
    expect(ets.winShare!).toBeGreaterThan(0.8);
    expect(ets.dm!.p).toBeLessThan(0.001);
    // MASE by hand: |ln(f/a)| / 0.05, averaged.
    const idx = periodIndex(acc, 'dev', HOLDOUT);
    const byHand = idx.reduce((s, i) => s + Math.abs(Math.log(acc.f.ets![i]! / acc.actual[i]!)) / 0.05, 0) / idx.length;
    expect(ets.mase).toBeCloseTo(byHand, 12);
  });
});

describe('intervals use only errors already known at the origin', () => {
  it('at two months ahead, the error of the previous origin is not yet known', () => {
    const rec = fakeSeries('Wholesale|Maize|100 KG|national', { months: 40, start: START, h: [2], methods: {} });
    const acc = rec.byH[0]!;
    addIntervals([rec], 0.8, 3);
    const lo = acc.lo.naive!;
    // Origins 0..4: errors known at origin k are those of origins j with j + 2 <= k. Three are needed: first at k = 4.
    expect(lo.slice(0, 4).every((x) => Number.isNaN(x))).toBe(true);
    expect(Number.isFinite(lo[4]!)).toBe(true);
    // Changing the actual of origin 3 (target 5) cannot move the interval at origin 4 (it is not known there).
    const before = lo[4];
    acc.actual[3] = acc.actual[3]! * 5;
    addIntervals([rec], 0.8, 3);
    expect(acc.lo.naive![4]).toBe(before);
  });
});

describe('ranking, the ensemble and adoption', () => {
  const good = (i: number, a: number) => a * (1 + 0.004 * Math.sin(i));
  const bad = (i: number, a: number) => a * (1 + 0.3 * Math.sin(i));
  const panels = [
    { key: 'Wholesale|Maize|100 KG', rows: new Array(500) },
    { key: 'Wholesale|Sorghum|109 KG', rows: new Array(300) },
    { key: 'Wholesale|Maize (yellow)|100 KG', rows: new Array(100) },
  ] as unknown as Panel[];

  it('scores a silent method as naive, so silence cannot win', () => {
    const rec = fakeSeries('Wholesale|Maize|100 KG|national', { months: 60, start: START, methods: { ets: good, f2mOutlook: (i, a) => (i < 50 ? NaN : a) } });
    const ranks = devScores([rec], ['naive', 'ets', 'f2mOutlook'], HOLDOUT);
    expect(ranks.map((r) => r.method)).toEqual(['ets', 'f2mOutlook']);
    expect(ranks[1]!.score).toBeCloseTo(1, 12); // never spoke in the development period
    expect(ranks[1]!.spoke).toBe(0);
  });

  it('the ensemble is the median of members that spoke, at least two', () => {
    const rec = fakeSeries('Wholesale|Maize|100 KG|national', { months: 20, start: START, methods: { ets: (_i, a) => a, pooled: (_i, a) => a * 1.1, seasonalIndexNaive: (i, a) => (i === 0 ? NaN : a * 1.3) } });
    addEnsemble([rec], ['ets', 'pooled', 'seasonalIndexNaive']);
    const acc = rec.byH[0]!;
    expect(acc.f.ensemble![0]).toBeCloseTo((acc.actual[0]! + acc.actual[0]! * 1.1) / 2, 9); // two spoke: their mean
    expect(acc.f.ensemble![1]).toBeCloseTo(acc.actual[1]! * 1.1, 9); // three: the middle one
  });

  it('chooses each crop\'s candidate on the development period and tests it once on the held-out months', () => {
    const maize = fakeSeries('Wholesale|Maize|100 KG|national', { months: 60, start: START, crop: 'MAIZE', methods: { ets: good, pooled: bad } });
    const yellow = fakeSeries('Wholesale|Maize (yellow)|100 KG|national', { months: 60, start: START, crop: 'MAIZE', methods: { ets: bad } });
    const sorghum = fakeSeries('Wholesale|Sorghum|109 KG|national', { months: 60, start: START, crop: 'SORGHUM', methods: { ets: bad, pooled: bad } });
    expect([...primarySeries([maize, yellow, sorghum], panels).values()].map((s) => s.id)).toEqual([maize.id, sorghum.id]);
    const tests = adoptionTests([maize, yellow, sorghum], panels, ['naive', 'ets', 'pooled'], ['ets'], HOLDOUT, 0.04);
    const m1 = tests.find((t) => t.crop === 'MAIZE' && t.h === 1)!;
    expect(m1.method).toBe('ets');
    expect(m1.holdout!.n).toBe(12);
    expect(m1.passes).toBe(true);
    expect(m1.pHolm!).toBeGreaterThanOrEqual(m1.holdout!.dm!.p);
    const s1 = tests.find((t) => t.crop === 'SORGHUM' && t.h === 1)!;
    expect(s1.skipped).toMatch(/no candidate beat naive/);
    expect(s1.passes).toBe(false);
    const pooled = tests.filter((t) => t.kind === 'pooled');
    expect(pooled.map((t) => t.h)).toEqual([1, 2]);
  });

  it('a candidate that won only in development fails on the held-out months', () => {
    const lucky = fakeSeries('Wholesale|Maize|100 KG|national', { months: 60, start: START, methods: { ets: (i, a) => (START + i + 1 >= HOLDOUT ? a * (1 + 0.3 * Math.sin(i)) : good(i, a)) } });
    const t = adoptionTests([lucky], panels, ['naive', 'ets'], [], HOLDOUT, 0.04).find((x) => x.h === 1)!;
    expect(t.method).toBe('ets');
    expect(t.passes).toBe(false);
  });

  it('pools by averaging across series within each target month first', () => {
    const a = fakeSeries('Wholesale|Maize|100 KG|national', { months: 60, start: START, methods: { ets: good } });
    const b = fakeSeries('Wholesale|Sorghum|109 KG|national', { months: 60, start: START, crop: 'SORGHUM', methods: { ets: good } });
    const p = pooledMetrics('national', [a, b], 'ets', 1, 'holdout', HOLDOUT, 0.04);
    expect(p.series).toBe(2);
    expect(p.n).toBe(24);
    expect(p.dm!.n).toBe(12); // twelve months, not twenty-four pairs
  });
});

describe('end to end on a made-up file', () => {
  it('evaluates, tests and renders a report with no holes', () => {
    const csv = [syntheticCsv({ years: 7 }), ...syntheticCsv({ years: 7, commodity: 'Sorghum', unit: '109 KG', base: 80, season: 0.05 }).split('\n').slice(2)].join('\n');
    const rows = parseWfpCsv(csv);
    const last = Math.max(...rows.map((r) => r.month));
    const holdoutStart = last - 11;
    const built = buildPanels(rows, 'Wholesale');
    const opts = { ...DEFAULT_OPTIONS, marketMinDev: 24, nationalMinDev: 24 };
    const w = evaluatePanels(built.panels, holdoutStart, opts);
    expect(w.ensembleMembers).toHaveLength(3);
    expect(w.series.filter((s) => s.level === 'national')).toHaveLength(2);
    const adoption = adoptionTests(w.series.filter((s) => s.level === 'national'), built.panels, w.methods, [w.devRanking[0]!.method, 'ensemble'], holdoutStart, opts.moveBand);
    expect(adoption.length).toBe(2 * 2 + 2 * 2);
    const retail = buildPanels(rows, 'Retail'); // none: the made-up file is wholesale only
    const r = evaluatePanels(retail.panels, holdoutStart, opts, w.ensembleMembers);
    const data: ReportData = {
      meta: {
        file: { name: 'made-up.csv', bytes: csv.length, sha256: '0'.repeat(64), rows: rows.length, firstDate: '2010-01-15', lastDate: '2016-12-15' },
        source: { dataset: 'made up', url: 'https://example.invalid', licence: 'none', credit: 'none', resourceModified: '-', retrievedOn: '-' },
        generatedOn: '2027-01-01',
        node: process.version,
        runtimeSeconds: 1,
        protocolCommit: null,
        codeCommit: null,
        options: opts,
        command: 'test',
      },
      devOnly: false,
      holdout: { start: '2016-01', end: '2016-12', months: 12 },
      methods: methodList(),
      wholesale: summariseRun(w),
      retail: summariseRun(r),
      adoption,
      dataCard: { cleaning: { wholesale: built.log, retail: retail.log }, panels: panelSummaries(built.panels, built.log), markets: [], repeats: { wholesale: [], retail: [] }, holdoutMoves: [] },
      counts: { descriptiveTests: 1, adoptionTestsRun: adoption.filter((t) => t.skipped === null).length, adoptionTestsPlanned: adoption.length },
      forecastsBand: bandCoverage([w], ['dev', 'holdout']),
      forecasts: forecastDump([w]),
    };
    const md = renderMarkdown(data);
    for (const heading of ['## In short', '## Headline', '## Protocol', '## The methods, in plain words', '## Results', '## Data card', '## Limitations', '## Reproduce this']) expect(md).toContain(heading);
    expect(md).not.toMatch(/undefined|NaN/);
    expect(JSON.parse(JSON.stringify(data.forecasts)).length).toBeGreaterThan(0);
  });
});
