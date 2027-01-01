import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { contracts, demands, farmers, forecastLog, lots, matches, buyers, priceObservations, cropCalendar, supplyIntentions } from '../db/schema';
import { intervalCoverage, rollingOrigin, SKILL_GATE, scoreMethod, type ForecastMethod } from './priceBacktest';
import {
  BAND_MIN_FRACTION,
  CADENCE_MIN_ORDERS,
  COVERAGE_PRIME,
  INTERVAL_LEVEL,
  DEMAND_MIN_BUYERS,
  DEMAND_MIN_REQUESTS,
  DESCRIPTOR_MIN_YEARS,
  INTENTIONS_MIN_FARMERS,
  INTENTIONS_MIN_PLANNED,
  NORTH_REGIONS,
  OFFICIAL_MAX_AGE_DAYS,
  OUTLOOK_DISCLAIMER_KEY,
  SUPPLY_MIN_FARMERS,
  SUPPLY_MIN_LOTS,
  TREND_MIN_DAYS,
  TREND_MIN_OBS,
  buildProfile,
  cadenceGate,
  calendarFor,
  coverageOk,
  cropSkill,
  demandGate,
  descriptorGate,
  intentionsGate,
  isSuppressed,
  monthlySeries,
  officialFresh,
  priceOutlook,
  quantile,
  resolveDueOutlooks,
  rollingCoverage,
  rollingIntervals,
  seasonalRatioMethod,
  setOutlookSwitch,
  shrink,
  shrinkWeight,
  supplyGate,
  trendGate,
  zoneOf,
} from './outlook';
import { clearPriceCaches, seasonalRatios } from './priceIntel';
import { getCommodityByCode, listRegions, listUnits } from './registries';
import { buyerCadences, cadenceOf, cadenceOutlook, demandOutlook, intentionsOutlook, recordIntention, supplyOutlook } from './supplyOutlook';

const DAY = 24 * 60 * 60 * 1000;
const crop = (code: string) => getCommodityByCode(code);

// ── Gates: each threshold on both sides ─────────────────────────────────────

describe('the gates', () => {
  it('trend needs the stated observations on the stated days in both windows', () => {
    const ok = { current: TREND_MIN_OBS, previous: TREND_MIN_OBS, daysCurrent: TREND_MIN_DAYS, daysPrevious: TREND_MIN_DAYS };
    expect(trendGate(ok)).toBe(true);
    expect(trendGate({ ...ok, current: TREND_MIN_OBS - 1 })).toBe(false);
    expect(trendGate({ ...ok, previous: TREND_MIN_OBS - 1 })).toBe(false);
    expect(trendGate({ ...ok, daysCurrent: TREND_MIN_DAYS - 1 })).toBe(false);
    expect(trendGate({ ...ok, daysPrevious: TREND_MIN_DAYS - 1 })).toBe(false);
    expect([TREND_MIN_OBS, TREND_MIN_DAYS]).toEqual([5, 3]);
  });

  it('the usual season needs five years of official data', () => {
    expect(DESCRIPTOR_MIN_YEARS).toBe(5);
    expect(descriptorGate(4)).toBe(false);
    expect(descriptorGate(5)).toBe(true);
  });

  it('a forward move needs official data under about three months old', () => {
    const now = Date.UTC(2026, 5, 1);
    expect(officialFresh(now - OFFICIAL_MAX_AGE_DAYS * DAY, now)).toBe(true);
    expect(officialFresh(now - OFFICIAL_MAX_AGE_DAYS * DAY - 1, now)).toBe(false);
    expect(officialFresh(null, now)).toBe(false);
    expect(OFFICIAL_MAX_AGE_DAYS).toBeGreaterThanOrEqual(90);
    expect(OFFICIAL_MAX_AGE_DAYS).toBeLessThanOrEqual(92);
  });

  it('an 80% interval counts only when it held 70% to 90% of the time, and "unchecked" is not enough', () => {
    expect(coverageOk(SKILL_GATE.coverageLow)).toBe(true);
    expect(coverageOk(SKILL_GATE.coverageLow - 0.01)).toBe(false);
    expect(coverageOk(SKILL_GATE.coverageHigh)).toBe(true);
    expect(coverageOk(SKILL_GATE.coverageHigh + 0.01)).toBe(false);
    expect(coverageOk(null)).toBe(false);
  });

  it('supply needs 5 lots from 3 farmers', () => {
    expect([SUPPLY_MIN_LOTS, SUPPLY_MIN_FARMERS]).toEqual([5, 3]);
    expect(supplyGate(5, 3)).toBe(true);
    expect(supplyGate(4, 3)).toBe(false);
    expect(supplyGate(5, 2)).toBe(false);
  });

  it('intentions need 10 farmers answering and 3 of them planning to have some', () => {
    expect([INTENTIONS_MIN_FARMERS, INTENTIONS_MIN_PLANNED]).toEqual([10, 3]);
    expect(intentionsGate(10, 3)).toBe(true);
    expect(intentionsGate(9, 3)).toBe(false);
    expect(intentionsGate(10, 2)).toBe(false);
  });

  it('demand needs 4 requests from 3 buyers', () => {
    expect([DEMAND_MIN_REQUESTS, DEMAND_MIN_BUYERS]).toEqual([4, 3]);
    expect(demandGate(4, 3)).toBe(true);
    expect(demandGate(3, 3)).toBe(false);
    expect(demandGate(4, 2)).toBe(false);
  });

  it('a cadence needs 4 settled orders', () => {
    expect(CADENCE_MIN_ORDERS).toBe(4);
    expect(cadenceGate(4)).toBe(true);
    expect(cadenceGate(3)).toBe(false);
  });
});

// ── Shrinkage arithmetic ────────────────────────────────────────────────────

describe('shrinkage toward the zone pool', () => {
  it('weighs a cell by years / (years + 3)', () => {
    expect(shrinkWeight(0)).toBe(0);
    expect(shrinkWeight(3)).toBe(0.5);
    expect(shrinkWeight(9)).toBe(0.75);
    expect(shrinkWeight(-2)).toBe(0);
  });
  it('is w * cell + (1 - w) * pool, and with no years the pool speaks', () => {
    expect(shrink(1.2, 1.0, 2)).toBeCloseTo(0.4 * 1.2 + 0.6 * 1.0, 10); // 1.08
    expect(shrink(1.2, 1.0, 3)).toBeCloseTo(1.1, 10);
    expect(shrink(1.2, 1.0, 0)).toBe(1.0);
  });
  it('keeps north (one season) and south (two seasons) apart, over regions the registry defines', () => {
    const codes = new Set(listRegions().map((r) => r.code));
    for (const r of NORTH_REGIONS) expect(codes.has(r)).toBe(true);
    expect(zoneOf('NORTHERN')).toBe('north');
    expect(zoneOf('UPPER_WEST')).toBe('north');
    expect(zoneOf('ASHANTI')).toBe('south');
    expect(zoneOf('BONO_EAST')).toBe('south');
  });
});

function lcg(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }; // mulberry32: a fixed pseudo-random stream, so the series below never changes
}

interface Row {
  observedAt: number;
  pricePerKg: number;
  market: string | null;
  regionCode: string | null;
}

/** A seasonal series with a slow drift and noise: `amp` is the seasonal swing, `peak` the month (0-11) it is highest. */
function series(opts: { from: number; to: number; amp: number; peak: number; noise: number; seed: number; market: string; regionCode: string | null; drift?: number }): Row[] {
  const rand = lcg(opts.seed);
  const rows: Row[] = [];
  let k = 0;
  for (let year = opts.from; year <= opts.to; year += 1) {
    for (let m = 0; m < 12; m += 1) {
      const season = 1 + opts.amp * Math.cos(((m - opts.peak) / 12) * 2 * Math.PI);
      const noise = 1 + opts.noise * (rand() * 2 - 1);
      const level = 400 * (1 + (opts.drift ?? 0.004) * k);
      rows.push({ observedAt: Date.UTC(year, m, 15), pricePerKg: Math.round(level * season * noise), market: opts.market, regionCode: opts.regionCode });
      k += 1;
    }
  }
  return rows;
}

async function insertWfp(code: string, rows: Row[]): Promise<void> {
  const commodityId = crop(code).id;
  await db.insert(priceObservations).values(
    rows.map((r, i) => ({
      commodityId,
      pricePerKg: r.pricePerKg,
      source: 'market' as const,
      dataset: 'wfp',
      market: r.market,
      regionCode: r.regionCode,
      refId: `outlooktest:${code}:${r.market}:${r.observedAt}:${i}`,
      observedAt: r.observedAt,
    })),
  );
  clearPriceCaches();
}

describe('buildProfile', () => {
  it('shrinks a thin cell toward the zone pool by years / (years + 3)', () => {
    // Five years of two northern regions, but NORTHERN itself has only the last two, with a stronger swing.
    const pool = [
      ...series({ from: 2016, to: 2020, amp: 0.15, peak: 6, noise: 0, seed: 1, market: 'Bolga', regionCode: 'UPPER_EAST' }),
      ...series({ from: 2019, to: 2020, amp: 0.3, peak: 6, noise: 0, seed: 2, market: 'Tamale', regionCode: 'NORTHERN' }),
    ];
    const profile = buildProfile(pool, 'NORTHERN')!;
    expect(profile.pooledFrom).toBe('zone');
    const poolR = seasonalRatios(pool);
    const cellR = seasonalRatios(pool.filter((r) => r.regionCode === 'NORTHERN'));
    expect(cellR.years.size).toBe(2);
    const avg = (xs: Array<{ ratio: number }>) => xs.reduce((s, x) => s + x.ratio, 0) / xs.length;
    for (let m = 0; m < 12; m += 1) {
      const expected = shrink(avg(cellR.byMonth[m]!), avg(poolR.byMonth[m]!), 2);
      expect(profile.descriptor.spread[m]!.index).toBeCloseTo(Math.round(expected * 1000) / 1000, 3);
    }
    expect(profile.descriptor.highMonth).toBe(7); // July: month index 6
    expect(profile.descriptor.years).toBe(5);
  });

  it('never pools a southern region with the north', () => {
    const rows = [
      ...series({ from: 2012, to: 2020, amp: 0.2, peak: 6, noise: 0, seed: 3, market: 'Tamale', regionCode: 'NORTHERN' }),
      ...series({ from: 2018, to: 2019, amp: 0.2, peak: 2, noise: 0, seed: 4, market: 'Techiman', regionCode: 'BONO_EAST' }),
    ];
    // The south has only two years of its own: its pool (south regions only) has fewer than five, so there is no usual season to state.
    expect(buildProfile(rows, 'BONO_EAST')).toBeNull();
    expect(buildProfile(rows, 'NORTHERN')).not.toBeNull();
  });

  it('with no place asked for, uses the whole country and says so', () => {
    const rows = series({ from: 2014, to: 2020, amp: 0.2, peak: 6, noise: 0, seed: 5, market: 'Tamale', regionCode: 'NORTHERN' });
    expect(buildProfile(rows, null)!.pooledFrom).toBe('national');
  });

  it('reports how often the highest month beat the lowest, in years', () => {
    const rows = series({ from: 2012, to: 2020, amp: 0.2, peak: 5, noise: 0, seed: 6, market: 'A', regionCode: null });
    const p = buildProfile(rows, null)!;
    expect(p.descriptor.highMonth).toBe(6);
    expect(p.frequency).toEqual({ hits: p.frequency.years, years: p.frequency.years });
    expect(p.frequency.years).toBeGreaterThanOrEqual(DESCRIPTOR_MIN_YEARS);
  });
});

describe('small arithmetic', () => {
  it('quantile interpolates', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([1, 2], 0.5)).toBe(1.5);
    expect(quantile([], 0.5)).toBeNull();
  });

  it('coverage is counted only after the first errors have built an interval, on errors the interval has not seen', () => {
    // Ratios 1.0 for 10 origins build a degenerate interval [1, 1]; then a value outside and one inside.
    const results = Array.from({ length: 10 }, (_, i) => ({ origin: i, last: 100, forecast: 100, actual: 100 }));
    expect(rollingCoverage(results).n).toBe(0);
    const more = [...results, { origin: 10, last: 100, forecast: 100, actual: 130 }, { origin: 11, last: 100, forecast: 100, actual: 100 }];
    const c = rollingCoverage(more);
    expect(c.n).toBe(2);
    expect(c.covered).toBe(1);
    expect(c.rate).toBe(0.5);
  });

  it('works out a repeat buyer’s cadence from at least four orders, and says nothing with fewer', () => {
    const at = [0, 10, 24, 36].map((d) => Date.UTC(2026, 0, 1) + d * DAY);
    const c = cadenceOf(at.map((t, i) => ({ at: t, kg: 100 + i * 100 })))!;
    expect(c.orders).toBe(4);
    expect(c.medianGapDays).toBe(12); // gaps 10, 14, 12
    expect(c.madDays).toBe(2);
    expect(c.expectedNextAt).toBe(at[3]! + 12 * DAY);
    expect(c.windowFrom).toBe(at[3]! + 10 * DAY);
    expect(c.windowTo).toBe(at[3]! + 14 * DAY);
    expect(c.typicalKg).toBe(250);
    expect(cadenceOf(at.slice(0, 3).map((t) => ({ at: t, kg: 1 })))).toBeNull();
  });

  it('keeps only months that two markets reported, and the longest unbroken run', () => {
    const rows: Row[] = [];
    const add = (year: number, month: number, markets: string[]) => markets.forEach((market) => rows.push({ observedAt: Date.UTC(year, month, 10), pricePerKg: 100 + month, market, regionCode: null }));
    for (let m = 0; m < 3; m += 1) add(2020, m, ['A', 'B']); // run of 3
    add(2020, 3, ['A']); // one market: dropped, and it breaks the run
    for (let m = 4; m < 10; m += 1) add(2020, m, ['A', 'B']); // run of 6
    const s = monthlySeries(rows)!;
    expect(s.startMonth).toBe(4);
    expect(s.values).toHaveLength(6);
  });
});

describe('the coverage check sees only what was known at each origin', () => {
  const naive: ForecastMethod = (past) => past[past.length - 1]!;
  const wobbly = (n: number) => {
    const rand = lcg(7);
    return Array.from({ length: n }, (_, i) => Math.round(400 * (1 + 0.004 * i) * (1 + 0.15 * (rand() * 2 - 1))));
  };

  it('two months ahead, changing prices after an origin moves no interval built at or before it', () => {
    const values = wobbly(48);
    const cut = 30;
    const changed = values.map((v, i) => (i > cut ? v * 3 : v));
    const upTo = (vs: number[]) =>
      rollingIntervals(rollingOrigin(vs, naive, { horizon: 2, minTrain: 3 }), INTERVAL_LEVEL, 5)
        .filter((x) => x.origin <= cut)
        .map((x) => [x.origin, x.low, x.high]);
    expect(upTo(values).length).toBeGreaterThanOrEqual(10);
    expect(upTo(changed)).toEqual(upTo(values));
  });

  it("one month ahead, last month's error is already known and is used", () => {
    const values = wobbly(30);
    const results = rollingOrigin(values, naive, { horizon: 1, minTrain: 3 });
    const intervals = rollingIntervals(results, INTERVAL_LEVEL, 5);
    // Origins 2, 3, 4, ...: the first interval is at the sixth origin, built from the five before it.
    expect(intervals[0]!.origin).toBe(results[5]!.origin);
  });

  it("the coverage a crop's forward range is gated on is counted the same way", async () => {
    const rows = [
      ...series({ from: 2014, to: 2022, amp: 0.2, peak: 7, noise: 0.06, seed: 21, market: 'Techiman', regionCode: 'BONO_EAST' }),
      ...series({ from: 2014, to: 2022, amp: 0.2, peak: 7, noise: 0.06, seed: 22, market: 'Kumasi', regionCode: 'ASHANTI' }),
    ];
    await insertWfp('CASSAVA', rows);
    const s = monthlySeries(rows)!;
    const results = rollingOrigin(s.values, seasonalRatioMethod({ year: s.startYear, month: s.startMonth }), { horizon: 2, minTrain: DESCRIPTOR_MIN_YEARS * 12 });
    // By hand: at origin k, only the errors of origins j whose target j + 2 had happened by k.
    const items: Array<{ low: number; high: number; actual: number }> = [];
    for (const r of results) {
      const known = results.filter((x) => x.forecast > 0 && x.origin + 2 <= r.origin).map((x) => x.actual / x.forecast);
      if (r.forecast > 0 && known.length >= COVERAGE_PRIME) {
        items.push({ low: r.forecast * quantile(known, (1 - INTERVAL_LEVEL) / 2)!, high: r.forecast * quantile(known, (1 + INTERVAL_LEVEL) / 2)!, actual: r.actual });
      }
    }
    expect(items.length).toBeGreaterThanOrEqual(10);
    expect((await cropSkill('CASSAVA')).horizons[1]!.coverage).toEqual(intervalCoverage(items));
  });
});

// ── The price outlook against records ───────────────────────────────────────

const jan2023 = Date.UTC(2023, 0, 20);

describe('price outlook: hidden unless it beats "same as now"', () => {
  const sorghum = () => [
    ...series({ from: 2014, to: 2022, amp: 0.22, peak: 6, noise: 0.03, seed: 11, market: 'Tamale', regionCode: 'NORTHERN' }),
    ...series({ from: 2014, to: 2022, amp: 0.22, peak: 6, noise: 0.03, seed: 12, market: 'Bolga', regionCode: 'UPPER_EAST' }),
  ];

  it('shows a range ahead for a crop whose season is clear, tested on past months, and logs it', async () => {
    // Nine years of a strong seasonal swing at two markets, with a little noise.
    await insertWfp('SORGHUM', sorghum());
    // The harness itself says this series clears the gate: more than 24 origins, 10% better than naive, winning at least 60%.
    const s = monthlySeries(sorghum())!;
    const report = scoreMethod(s.values, seasonalRatioMethod({ year: s.startYear, month: s.startMonth }), { horizon: 1, minTrain: 60 });
    expect(report.nOrigins).toBeGreaterThanOrEqual(SKILL_GATE.minOrigins);
    expect(report.beatsBaseline).toBe(true);
    expect(coverageOk(rollingCoverageOf(s.values, seasonalRatioMethod({ year: s.startYear, month: s.startMonth })))).toBe(true);

    const o = await priceOutlook({ commodityCode: 'SORGHUM', now: jan2023 });
    expect(o.status).toBe('ok');
    expect(o.method).toBe('seasonal_ratio_shrunk');
    expect(o.nature).toBe('estimated');
    expect(o.skill).toMatchObject({ baseline: 'naive', beatsBaseline: true, horizonMonths: 1 });
    expect(o.skill!.nOrigins).toBeGreaterThanOrEqual(SKILL_GATE.minOrigins);
    expect(o.skill!.errMethod!).toBeLessThanOrEqual(o.skill!.errBaseline! * (1 - SKILL_GATE.minImprovement));
    expect(o.descriptor!.highMonth).toBe(7);
    expect(o.descriptor!.sentence).toMatch(/usually lowest in .* and highest in July/);
    expect(o.disclaimerKey).toBe(OUTLOOK_DISCLAIMER_KEY);
    expect(o.basis.years).toBe(9);
    expect(o.basis.pooledFrom).toBe('national');
    // A range, never only a point, never narrower than 8% either side; confidence low or medium, never high.
    for (const move of [o.nextMonth!, o.twoMonths!]) {
      expect(move.low).toBeLessThanOrEqual(Math.round(move.point * (1 - BAND_MIN_FRACTION)));
      expect(move.high).toBeGreaterThanOrEqual(Math.round(move.point * (1 + BAND_MIN_FRACTION)));
      expect(move.sentence).toMatch(/based on past seasons/);
    }
    expect(['low', 'medium']).toContain(o.confidence);
    expect(o.interval).toMatchObject({ level: 0.8 });
    expect(coverageOk(o.interval!.empiricalCoverage)).toBe(true);
    expect(o.point).toBe(o.nextMonth!.point);
    // Every forward range is in the forecast log with what it said, to be scored when its month has passed.
    const logged = (await db.select().from(forecastLog).where(eq(forecastLog.id, o.nextMonth!.forecastLogId)))[0]!;
    expect(logged).toMatchObject({ kind: 'price', status: 'ok', method: 'seasonal-ratio-shrunk-v1', resolvedAt: null, point: o.nextMonth!.point, low: o.nextMonth!.low, high: o.nextMonth!.high, intervalLevel: 0.8 });
    expect(o.forecastLogId).toBe(o.nextMonth!.forecastLogId);
  });

  it('a regional ask is shrunk toward its zone, not the country', async () => {
    const o = await priceOutlook({ commodityCode: 'SORGHUM', regionCode: 'NORTHERN', now: jan2023 });
    expect(o.basis.pooledFrom).toBe('zone'); // nine cell years: w = 0.75, so the zone still counts
    expect(o.descriptor!.years).toBe(9);
    // The south has no records for this crop: no usual season is claimed for it from the north's.
    const south = await priceOutlook({ commodityCode: 'SORGHUM', regionCode: 'ASHANTI', now: jan2023 });
    expect(south.status).toBe('not_enough_data');
    expect(south.descriptor).toBeNull();
  });

  it('says "no better than the baseline" and shows no forward range when the season does not help', async () => {
    // Nine years with almost no seasonal swing and a lot of noise: guessing the season cannot beat "same as now".
    await insertWfp('MILLET', [
      ...series({ from: 2014, to: 2022, amp: 0.0, peak: 0, noise: 0.12, seed: 21, market: 'Tamale', regionCode: 'NORTHERN' }),
      ...series({ from: 2014, to: 2022, amp: 0.0, peak: 0, noise: 0.12, seed: 22, market: 'Bolga', regionCode: 'UPPER_EAST' }),
    ]);
    const o = await priceOutlook({ commodityCode: 'MILLET', now: jan2023 });
    expect(o.status).toBe('no_better_than_baseline');
    expect(o.skill!.beatsBaseline).toBe(false);
    expect(o.nextMonth).toBeUndefined();
    expect(o.twoMonths).toBeUndefined();
    expect(o.point).toBeUndefined();
    expect(o.reasonKeys).toContain('outlook.reason.not_better');
    // The usual season is still said, as what happened: it is not a forward move.
    expect(o.descriptor).not.toBeNull();
    expect(o.sentence).toContain('we do not predict');
  });

  it('says "stale" and shows no forward range when the official data is old', async () => {
    const o = await priceOutlook({ commodityCode: 'SORGHUM', now: Date.UTC(2023, 8, 20) }); // nine months after the last record
    expect(o.status).toBe('stale');
    expect(o.nextMonth).toBeUndefined();
    expect(o.descriptor).not.toBeNull();
    expect(o.reasonKeys).toEqual(['outlook.reason.official_old']);
  });

  it('says "not enough data" with fewer than five years', async () => {
    await insertWfp('COWPEA', series({ from: 2019, to: 2022, amp: 0.2, peak: 6, noise: 0.02, seed: 31, market: 'Tamale', regionCode: 'NORTHERN' }));
    const o = await priceOutlook({ commodityCode: 'COWPEA', now: jan2023 });
    expect(o.status).toBe('not_enough_data');
    expect(o.descriptor).toBeNull();
    expect(o.nextMonth).toBeUndefined();
    expect(o.basis.years).toBe(4);
    expect(o.reasonKeys).toEqual(['outlook.reason.few_years']);
  });

  it('is not a forward arrow for a crop with no official records at all', async () => {
    const o = await priceOutlook({ commodityCode: 'ONION', now: jan2023 });
    expect(o.status).toBe('not_enough_data');
    expect(o.point).toBeUndefined();
    expect(o.confidence).toBeUndefined();
  });

  it('refuses an unknown place', async () => {
    await expect(priceOutlook({ commodityCode: 'MAIZE', regionCode: 'ATLANTIS' })).rejects.toThrow();
  });
});

function rollingCoverageOf(values: number[], method: ReturnType<typeof seasonalRatioMethod>): number | null {
  const results = [] as Array<{ origin: number; last: number; forecast: number; actual: number }>;
  for (let n = 60; n + 1 <= values.length; n += 1) {
    const f = method(values.slice(0, n), 1);
    if (f !== null) results.push({ origin: n - 1, last: values[n - 1]!, forecast: f, actual: values[n]! });
  }
  return rollingCoverage(results).rate;
}

// ── The forecast log ────────────────────────────────────────────────────────

describe('the forecast log', () => {
  it('writes every outlook served (one row a day for the same one) and scores it when its date has passed', async () => {
    const before = (await db.select().from(forecastLog)).length;
    const first = await priceOutlook({ commodityCode: 'MILLET', now: jan2023 });
    const again = await priceOutlook({ commodityCode: 'MILLET', now: jan2023 + 3600_000 });
    expect(again.forecastLogId).toBe(first.forecastLogId);
    const after = (await db.select().from(forecastLog)).length;
    expect(after - before).toBeLessThanOrEqual(1);
    const row = (await db.select().from(forecastLog).where(eq(forecastLog.id, first.forecastLogId!)))[0]!;
    expect(row).toMatchObject({ kind: 'price', status: 'no_better_than_baseline', resolvedAt: null, actual: null });

    // Nothing is due before its target date...
    const early = await resolveDueOutlooks(jan2023 + DAY);
    expect(early.resolved).toBe(0);
    const stillOpen = (await db.select().from(forecastLog).where(eq(forecastLog.id, row.id)))[0]!;
    expect(stillOpen.resolvedAt).toBeNull();
    // ...and afterwards it is marked with what the price estimate said at the target date.
    const done = await resolveDueOutlooks(row.targetAt + DAY);
    expect(done.resolved).toBeGreaterThanOrEqual(1);
    const closed = (await db.select().from(forecastLog).where(eq(forecastLog.id, row.id)))[0]!;
    expect(closed.resolvedAt).not.toBeNull();
    expect(closed.actual).toEqual(expect.any(Number));
    // A second pass finds nothing left to do for it.
    expect((await db.select().from(forecastLog).where(and(eq(forecastLog.id, row.id), eq(forecastLog.resolvedAt, closed.resolvedAt!)))).length).toBe(1);
  });

  it('closes an outlook that can never be measured, after a grace period, so it is not asked for forever', async () => {
    const o = await priceOutlook({ commodityCode: 'PLANTAIN', now: Date.UTC(2031, 0, 20) }); // no prices anywhere near then
    const row = (await db.select().from(forecastLog).where(eq(forecastLog.id, o.forecastLogId!)))[0]!;
    await resolveDueOutlooks(row.targetAt + DAY);
    expect((await db.select().from(forecastLog).where(eq(forecastLog.id, row.id)))[0]!.resolvedAt).toBeNull(); // not given up on yet
    const late = await resolveDueOutlooks(row.targetAt + 60 * DAY);
    expect(late.abandoned).toBeGreaterThanOrEqual(1);
    const closed = (await db.select().from(forecastLog).where(eq(forecastLog.id, row.id)))[0]!;
    expect(closed.resolvedAt).not.toBeNull();
    expect(closed.actual).toBeNull();
  });
});

describe('the staff switch', () => {
  it('hides one kind of outlook for one crop, needs a reason, and can be switched back', async () => {
    await expect(setOutlookSwitch({ commodityCode: 'MILLET', kind: 'price', suppressed: true, note: ' ', reviewer: 'admin:x' })).rejects.toThrow(/why/i);
    expect(await isSuppressed(crop('MILLET').id, 'price')).toBe(false);
    await setOutlookSwitch({ commodityCode: 'MILLET', kind: 'price', suppressed: true, note: 'Prices look wrong this week', reviewer: 'admin:x' });
    expect(await isSuppressed(crop('MILLET').id, 'price')).toBe(true);
    const hidden = await priceOutlook({ commodityCode: 'MILLET', now: jan2023 });
    expect(hidden.status).toBe('not_applicable');
    expect(hidden.reasonKeys).toEqual(['outlook.reason.suppressed']);
    expect(hidden.descriptor).toBeNull();
    // Only that kind: supply for the same crop is untouched.
    expect(await isSuppressed(crop('MILLET').id, 'supply')).toBe(false);
    await setOutlookSwitch({ commodityCode: 'MILLET', kind: 'price', suppressed: false, note: 'Checked, fine', reviewer: 'admin:x' });
    expect((await priceOutlook({ commodityCode: 'MILLET', now: jan2023 })).status).not.toBe('not_applicable');
  });
});

// ── Supply, demand and intentions ───────────────────────────────────────────

let counter = 0;
async function makeFarmer(regionCode = 'ASHANTI') {
  counter += 1;
  return (await db.insert(farmers).values({ phone: `+2332460${String(counter).padStart(5, '0')}`, name: `Test Farmer ${counter}`, regionCode, momoMsisdn: `0246${String(counter).padStart(6, '0')}` }).returning())[0]!;
}
async function makeBuyer() {
  counter += 1;
  return (await db.insert(buyers).values({ name: `Test Buyer ${counter}`, phone: `+2332470${String(counter).padStart(5, '0')}`, momoMsisdn: `0247${String(counter).padStart(6, '0')}`, regionCode: 'GREATER_ACCRA' }).returning())[0]!;
}
async function makeLot(opts: { farmerId: string; code: string; regionCode?: string; kg: number; readyDate: number }) {
  const c = crop(opts.code);
  counter += 1;
  return (
    await db
      .insert(lots)
      .values({
        lotCode: `T-OUT${counter}`,
        farmerId: opts.farmerId,
        commodityId: c.id,
        quantityKg: opts.kg,
        remainingKg: opts.kg,
        unitId: listUnits(c.id)[0]!.id,
        unitQty: 1,
        declaredBand: 'A',
        readyDate: opts.readyDate,
        regionCode: opts.regionCode ?? 'ASHANTI',
      })
      .returning()
  )[0]!;
}
async function makeRequest(opts: { buyerId: string; code: string; kg: number; start: number; end: number; createdAt?: number; status?: 'open' | 'cancelled' | 'fulfilled'; regionCode?: string }) {
  const c = crop(opts.code);
  return (
    await db
      .insert(demands)
      .values({
        buyerId: opts.buyerId,
        commodityId: c.id,
        quantityKg: opts.kg,
        remainingKg: opts.status === 'fulfilled' ? 0 : opts.kg,
        minBand: 'C',
        priceTerms: '{}',
        windowStart: opts.start,
        windowEnd: opts.end,
        regionCode: opts.regionCode ?? 'GREATER_ACCRA',
        status: opts.status ?? 'open',
        createdAt: opts.createdAt ?? Date.now(),
      })
      .returning()
  )[0]!;
}

describe('supply outlook', () => {
  const now = Date.now();

  it('counts what farmers listed as ready, by week, and only with 5 lots from 3 farmers', async () => {
    const [a, b, c, d] = [await makeFarmer(), await makeFarmer(), await makeFarmer(), await makeFarmer()];
    const week2 = now + 14 * DAY;
    await makeLot({ farmerId: a.id, code: 'RICE', kg: 1000, readyDate: week2 });
    await makeLot({ farmerId: a.id, code: 'RICE', kg: 500, readyDate: week2 });
    await makeLot({ farmerId: b.id, code: 'RICE', kg: 800, readyDate: week2 });
    // Three lots from two farmers: not enough.
    expect((await supplyOutlook({ commodityCode: 'RICE', now })).status).toBe('not_enough_data');
    await makeLot({ farmerId: c.id, code: 'RICE', kg: 700, readyDate: week2 });
    // Four lots from three farmers: enough farmers, one lot short.
    const four = await supplyOutlook({ commodityCode: 'RICE', now });
    expect(four.status).toBe('not_enough_data');
    expect(four.basis).toMatchObject({ n: 4, distinctPeople: 3 });
    await makeLot({ farmerId: d.id, code: 'RICE', kg: 600, readyDate: week2 });
    const ok = await supplyOutlook({ commodityCode: 'RICE', now });
    expect(ok).toMatchObject({ status: 'ok', nature: 'reported', method: 'reported_ready_dates', perishable: false });
    expect(ok.totalKg).toBe(3600);
    expect(ok.basis).toMatchObject({ n: 5, distinctPeople: 4 });
    expect(ok.point).toBe(3600);
  });

  it('shows a week on its own only when three farmers are in it, and folds the rest into "other weeks"', async () => {
    const [a, b, c] = [await makeFarmer(), await makeFarmer(), await makeFarmer()];
    const wk = now + 21 * DAY;
    for (const f of [a, b, c]) await makeLot({ farmerId: f.id, code: 'SOYBEAN', kg: 400, readyDate: wk });
    await makeLot({ farmerId: a.id, code: 'SOYBEAN', kg: 250, readyDate: wk });
    await makeLot({ farmerId: b.id, code: 'SOYBEAN', kg: 123, readyDate: now + 49 * DAY }); // alone in its week
    const o = await supplyOutlook({ commodityCode: 'SOYBEAN', now });
    expect(o.status).toBe('ok');
    expect(o.weeks).toHaveLength(1);
    expect(o.weeks[0]).toMatchObject({ kg: 1450, lots: 4, people: 3 });
    expect(o.otherKg).toBe(123);
    expect(o.totalKg).toBe(1573);
  });

  it('never reaches further than two days for a perishable, whatever is listed', async () => {
    const people = [await makeFarmer(), await makeFarmer(), await makeFarmer()];
    // Five lots ready in five days: fresh produce is not listed that far ahead (lots.ts), so none count.
    for (let i = 0; i < 5; i += 1) await makeLot({ farmerId: people[i % 3]!.id, code: 'TOMATO', kg: 200, readyDate: now + 5 * DAY });
    const far = await supplyOutlook({ commodityCode: 'TOMATO', now });
    expect(far.perishable).toBe(true);
    expect(far.status).toBe('not_enough_data');
    expect(far.reasonKeys).toContain('outlook.reason.perishable_window');
    expect(far.totalKg).toBe(0);
    // Five lots ready within two days do count, and the far ones still do not.
    for (let i = 0; i < 5; i += 1) await makeLot({ farmerId: people[i % 3]!.id, code: 'TOMATO', kg: 100, readyDate: now + DAY });
    const near = await supplyOutlook({ commodityCode: 'TOMATO', now });
    expect(near.status).toBe('ok');
    expect(near.totalKg).toBe(500);
    expect(near.horizon.to - near.horizon.from).toBeLessThanOrEqual(3 * DAY);
    expect(near.sentence).toMatch(/today or tomorrow/);
    expect(near.weeks.length).toBeLessThanOrEqual(1);
  });

  it('a perishable outlook read again the same day is one forecast-log row, not one per read', async () => {
    const morning = Math.floor(now / DAY) * DAY + 8 * 60 * 60 * 1000;
    const first = await supplyOutlook({ commodityCode: 'PEPPER', now: morning });
    const again = await supplyOutlook({ commodityCode: 'PEPPER', now: morning + 90_000 });
    expect(again.perishable).toBe(true);
    expect(again.forecastLogId).toBe(first.forecastLogId);
    expect(again.horizon).toEqual(first.horizon);
  });

  it('is totals only: no id, phone or lot code of anyone appears in the answer', async () => {
    const a = await makeFarmer();
    const o = await supplyOutlook({ commodityCode: 'RICE', now });
    const text = JSON.stringify(o);
    const all = await db.select().from(farmers);
    for (const f of all) {
      expect(text).not.toContain(f.id);
      expect(text).not.toContain(f.phone);
      expect(text).not.toContain(f.name);
    }
    for (const l of await db.select().from(lots)) {
      expect(text).not.toContain(l.id);
      expect(text).not.toContain(l.lotCode);
    }
    expect(a.id).toBeTruthy();
  });

  it('writes the outlook to the forecast log and scores it later', async () => {
    const o = await supplyOutlook({ commodityCode: 'SOYBEAN', now });
    const row = (await db.select().from(forecastLog).where(eq(forecastLog.id, o.forecastLogId!)))[0]!;
    expect(row).toMatchObject({ kind: 'supply', method: 'reported-ready-dates-v1', status: 'ok', point: o.totalKg });
    const done = await resolveDueOutlooks(row.targetAt + DAY);
    expect(done.resolved).toBeGreaterThanOrEqual(1);
    const closed = (await db.select().from(forecastLog).where(eq(forecastLog.id, row.id)))[0]!;
    expect(closed.actual).toEqual(expect.any(Number));
  });

  it('can be switched off per crop', async () => {
    await setOutlookSwitch({ commodityCode: 'SOYBEAN', kind: 'supply', suppressed: true, note: 'Listings are being cleaned', reviewer: 'admin:x' });
    const o = await supplyOutlook({ commodityCode: 'SOYBEAN', now });
    expect(o.status).toBe('not_applicable');
    expect(o.weeks).toEqual([]);
    expect((await intentionsOutlook({ commodityCode: 'SOYBEAN', now })).status).toBe('not_applicable');
  });
});

describe('demand outlook and cadence', () => {
  const now = Date.now();

  it('counts requests from buyers in the last eight weeks, and shows by delivery week', async () => {
    const [a, b, c] = [await makeBuyer(), await makeBuyer(), await makeBuyer()];
    const win = (d: number) => ({ start: now + d * DAY, end: now + (d + 7) * DAY });
    await makeRequest({ buyerId: a.id, code: 'GROUNDNUT', kg: 500, ...win(7) });
    await makeRequest({ buyerId: b.id, code: 'GROUNDNUT', kg: 300, ...win(7) });
    await makeRequest({ buyerId: c.id, code: 'GROUNDNUT', kg: 200, ...win(7) });
    // Three requests: below the floor.
    const few = await demandOutlook({ commodityCode: 'GROUNDNUT', now });
    expect(few.status).toBe('not_enough_data');
    expect(few.basis).toMatchObject({ n: 3, distinctPeople: 3 });
    await makeRequest({ buyerId: a.id, code: 'GROUNDNUT', kg: 100, ...win(7) });
    const ok = await demandOutlook({ commodityCode: 'GROUNDNUT', now });
    expect(ok.status).toBe('ok');
    expect(ok.nature).toBe('reported');
    expect(ok.totalKg).toBe(1100);
    expect(ok.weeks).toHaveLength(1);
    expect(ok.weeks[0]).toMatchObject({ kg: 1100, lots: 4, people: 3 });
    const text = JSON.stringify(ok);
    for (const buyer of await db.select().from(buyers)) {
      expect(text).not.toContain(buyer.id);
      expect(text).not.toContain(buyer.phone!);
      expect(text).not.toContain(buyer.name);
    }
  });

  it('needs three buyers, not four requests from two', async () => {
    const [a, b] = [await makeBuyer(), await makeBuyer()];
    for (let i = 0; i < 4; i += 1) await makeRequest({ buyerId: i % 2 ? a.id : b.id, code: 'YAM', kg: 100, start: now, end: now + 7 * DAY });
    expect((await demandOutlook({ commodityCode: 'YAM', now })).status).toBe('not_enough_data');
  });

  it('does not count a request made more than eight weeks ago, or a cancelled one', async () => {
    const buyersList = [await makeBuyer(), await makeBuyer(), await makeBuyer()];
    await makeRequest({ buyerId: buyersList[0]!.id, code: 'CASSAVA', kg: 100, start: now, end: now + 7 * DAY });
    await makeRequest({ buyerId: buyersList[1]!.id, code: 'CASSAVA', kg: 100, start: now, end: now + 7 * DAY });
    await makeRequest({ buyerId: buyersList[2]!.id, code: 'CASSAVA', kg: 100, start: now, end: now + 7 * DAY });
    await makeRequest({ buyerId: buyersList[0]!.id, code: 'CASSAVA', kg: 100, start: now, end: now + 7 * DAY, createdAt: now - 9 * 7 * DAY });
    await makeRequest({ buyerId: buyersList[1]!.id, code: 'CASSAVA', kg: 100, start: now, end: now + 7 * DAY, status: 'cancelled' });
    const o = await demandOutlook({ commodityCode: 'CASSAVA', now });
    expect(o.basis.n).toBe(3);
    expect(o.status).toBe('not_enough_data');
  });

  async function settle(buyerId: string, code: string, farmerId: string, days: number[]) {
    const c = crop(code);
    for (const d of days) {
      const at = Date.UTC(2026, 0, 1) + d * DAY;
      const demand = await makeRequest({ buyerId, code, kg: 100, start: at, end: at + DAY, createdAt: at, regionCode: 'GREATER_ACCRA' });
      const lot = await makeLot({ farmerId, code, kg: 100, readyDate: at });
      const match = (await db.insert(matches).values({ demandId: demand.id, lotId: lot.id, allocatedKg: 100, score: 1, scoreBreakdown: '{}', status: 'accepted' }).returning())[0]!;
      await db.insert(contracts).values({ matchId: match.id, demandId: demand.id, lotId: lot.id, buyerId, farmerId, commodityId: c.id, quantityKg: 100, priceTerms: '{}', holdAmount: 1000, state: 'SETTLED', acceptedAt: at, createdAt: at });
    }
  }

  it('shows a cadence to others only as an aggregate of three repeat buyers, and to a buyer only their own', async () => {
    const farmer = await makeFarmer();
    const [a, b, c] = [await makeBuyer(), await makeBuyer(), await makeBuyer()];
    await settle(a.id, 'SORGHUM', farmer.id, [0, 10, 24, 36]); // gaps 10, 14, 12 -> 12
    await settle(b.id, 'SORGHUM', farmer.id, [0, 14, 28, 42]); // 14
    // Two repeat buyers: not enough for anyone but themselves.
    const two = await cadenceOutlook({ commodityCode: 'SORGHUM', now });
    expect(two.status).toBe('not_enough_data');
    expect(two.medianGapDays).toBeNull();
    await settle(c.id, 'SORGHUM', farmer.id, [0, 20, 40]); // only three orders: not a cadence
    expect((await cadenceOutlook({ commodityCode: 'SORGHUM', now })).buyers).toBe(2);
    await settle(c.id, 'SORGHUM', farmer.id, [60]); // a fourth
    const three = await cadenceOutlook({ commodityCode: 'SORGHUM', now });
    expect(three).toMatchObject({ status: 'ok', buyers: 3, kind: 'demand', method: 'buyer_cadence', forecastLogId: null });
    expect(three.medianGapDays).toBe(14); // buyer medians 12, 14, 20
    const text = JSON.stringify(three);
    for (const buyer of [a, b, c]) {
      expect(text).not.toContain(buyer.id);
      expect(text).not.toContain(buyer.phone!);
    }

    const own = await buyerCadences(a.id);
    expect(own.cadences).toHaveLength(1);
    expect(own.cadences[0]).toMatchObject({ commodityCode: 'SORGHUM', orders: 4, medianGapDays: 12, madDays: 2 });
    const ownText = JSON.stringify(own);
    expect(ownText).not.toContain(b.id);
    expect(ownText).not.toContain(c.id);
    // A buyer with a crop of fewer than four orders is told how many they have, not given a cadence.
    const d = await makeBuyer();
    await settle(d.id, 'SORGHUM', farmer.id, [0, 5, 9]);
    expect(await buyerCadences(d.id)).toMatchObject({ cadences: [], notEnough: [{ commodityCode: 'SORGHUM', orders: 3, needed: 4 }] });
  });
});

describe('what farmers say they will have', () => {
  const now = Date.UTC(2026, 11, 9);

  it('records "next month" with a quantity, supersedes an older answer, and records "not planting" for both months', async () => {
    const f = await makeFarmer();
    const [first] = await recordIntention({ farmerId: f.id, commodityCode: 'MAIZE', monthsAhead: 1, unitCode: 'BAG_100KG', quantity: 10, now });
    expect(first).toMatchObject({ expectedMonth: '2027-01', expectedKg: 1000, status: 'planned', regionCode: 'ASHANTI' });
    const [second] = await recordIntention({ farmerId: f.id, commodityCode: 'MAIZE', monthsAhead: 1, unitCode: 'BAG_100KG', quantity: 12, now });
    expect(second!.expectedKg).toBe(1200);
    const none = await recordIntention({ farmerId: f.id, commodityCode: 'MAIZE', monthsAhead: 1, now });
    expect(none.map((r) => [r.expectedMonth, r.status, r.expectedKg])).toEqual([
      ['2027-01', 'not_planting', 0],
      ['2027-02', 'not_planting', 0],
    ]);
    // The older answers stay on record, marked superseded; only the latest counts.
    const mine = await db.select().from(supplyIntentions).where(eq(supplyIntentions.farmerId, f.id));
    expect(mine.filter((r) => r.status === 'superseded')).toHaveLength(2);
    expect(mine.filter((r) => r.status !== 'superseded').map((r) => r.status)).toEqual(['not_planting', 'not_planting']);
    await expect(recordIntention({ farmerId: f.id, commodityCode: 'MAIZE', monthsAhead: 1, unitCode: 'BAG_100KG', quantity: -2, now })).rejects.toThrow();
  });

  it('shows a summary only at 10 farmers answering and 3 expecting some, labelled as what farmers say', async () => {
    const people = [] as Awaited<ReturnType<typeof makeFarmer>>[];
    for (let i = 0; i < 10; i += 1) people.push(await makeFarmer());
    // Nine answers, three of them planning: still below ten answering.
    for (let i = 0; i < 9; i += 1) {
      if (i < 3) await recordIntention({ farmerId: people[i]!.id, commodityCode: 'RICE', monthsAhead: 2, unitCode: 'BAG_50KG', quantity: 20, now });
      else await recordIntention({ farmerId: people[i]!.id, commodityCode: 'RICE', monthsAhead: 2, now });
    }
    const nine = await intentionsOutlook({ commodityCode: 'RICE', now });
    expect(nine.status).toBe('not_enough_data');
    expect(nine.months).toEqual([]);
    // The tenth answer, "not planting": answered = 10, planning = 3. Now it shows, in kilograms of the three who expect some.
    await recordIntention({ farmerId: people[9]!.id, commodityCode: 'RICE', monthsAhead: 2, now });
    const ten = await intentionsOutlook({ commodityCode: 'RICE', now });
    expect(ten).toMatchObject({ status: 'ok', nature: 'reported', method: 'farmer_intentions', kind: 'supply' });
    expect(ten.months[0]).toMatchObject({ month: '2027-02', answered: 10, farmers: 3, kg: 3000 });
    expect(ten.sentence).toMatch(/^Farmers say:/);
    expect(JSON.stringify(ten)).not.toContain(people[0]!.id);
  });

  it('has the three planned-but-too-few case: ten answered, two planning, no kilograms shown', async () => {
    const people = [] as Awaited<ReturnType<typeof makeFarmer>>[];
    for (let i = 0; i < 10; i += 1) people.push(await makeFarmer());
    for (let i = 0; i < 10; i += 1) {
      if (i < 2) await recordIntention({ farmerId: people[i]!.id, commodityCode: 'PEPPER', monthsAhead: 1, unitCode: 'SACK', quantity: 3, now });
      else await recordIntention({ farmerId: people[i]!.id, commodityCode: 'PEPPER', monthsAhead: 1, now });
    }
    expect((await intentionsOutlook({ commodityCode: 'PEPPER', now })).status).toBe('not_enough_data');
  });
});

describe('the crop calendar', () => {
  it('holds only rows with a source, a URL and the day it was read, and never an invented month', async () => {
    const rows = await db.select().from(cropCalendar);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const r of rows) {
      expect(r.sourceUrl).toMatch(/^https:\/\//);
      expect(r.readOn).toMatch(/^2026-12-0[89]$/);
      expect(r.sourceTitle.length).toBeGreaterThan(5);
      expect(r.monthFrom !== null || r.monthTo !== null).toBe(true);
      for (const m of [r.monthFrom, r.monthTo]) if (m !== null) expect(m >= 1 && m <= 12).toBe(true);
    }
  });

  it('gives the north its own rows and the south its own', async () => {
    const north = await calendarFor(crop('MAIZE').id, 'NORTHERN');
    const south = await calendarFor(crop('MAIZE').id, 'ASHANTI');
    expect(north.every((r) => r.zone !== 'south')).toBe(true);
    expect(south.every((r) => r.zone !== 'north')).toBe(true);
    expect(north.some((r) => r.kind === 'sowing' && r.monthFrom === 5 && r.monthTo === 7)).toBe(true);
    expect(south.some((r) => r.kind === 'harvest' && r.monthTo === 9)).toBe(true);
  });
});
