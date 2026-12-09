import { describe, expect, it } from 'vitest';
import { getCommodityByCode } from './registries';
import {
  directionCounts,
  dueForecasts,
  intervalCoverage,
  logForecast,
  mase,
  medianPercentError,
  naive,
  resolveForecast,
  rollingOrigin,
  scoreMethod,
  seasonalNaive,
  SKILL_GATE,
  trailingMean,
} from './priceBacktest';

describe('baselines', () => {
  it('naive says "same as the last value"', () => {
    expect(naive([3, 4, 5], 2)).toBe(5);
    expect(naive([], 1)).toBeNull();
  });
  it('seasonal naive says "same as a season before the target"', () => {
    const s = Array.from({ length: 24 }, (_, i) => i);
    expect(seasonalNaive(12)(s, 1)).toBe(12); // target index 24, a season earlier is 12
    expect(seasonalNaive(12)(s.slice(0, 11), 1)).toBeNull(); // not a full season yet
  });
  it('trailing mean averages the last k', () => {
    expect(trailingMean(3)([1, 2, 3, 4, 8], 1)).toBe(5);
    expect(trailingMean(3)([1, 2], 1)).toBeNull();
  });
});

describe('rolling origin', () => {
  it('shows the method only the past, one origin at a time', () => {
    const seen: number[] = [];
    const out = rollingOrigin([1, 2, 3, 4, 5, 6], (past) => (seen.push(past.length), past[past.length - 1]!), { minTrain: 3 });
    expect(seen).toEqual([3, 4, 5]); // the last origin with a known target is n = 5 (target index 5)
    expect(out.map((r) => [r.origin, r.last, r.forecast, r.actual])).toEqual([
      [2, 3, 3, 4],
      [3, 4, 4, 5],
      [4, 5, 5, 6],
    ]);
  });
  it('looks the horizon ahead and skips origins with no forecast', () => {
    const out = rollingOrigin([1, 2, 3, 4, 5, 6, 7], (past) => (past.length === 4 ? null : past.at(-1)!), { horizon: 2, minTrain: 3 });
    expect(out.map((r) => r.actual)).toEqual([5, 7]); // origins at n=3 and n=5; n=4 was skipped
  });
});

describe('scores', () => {
  const results = [
    { origin: 0, last: 100, forecast: 110, actual: 100 },
    { origin: 1, last: 100, forecast: 90, actual: 80 },
  ];
  it('median percent error', () => {
    expect(medianPercentError(results)).toBeCloseTo((0.1 + 0.125) / 2);
  });
  it('MASE is the method\'s absolute error over naive\'s on the training series', () => {
    const train = [10, 12, 11, 13]; // naive errors 2, 1, 2: mean 5/3
    const r = [{ origin: 0, last: 1, forecast: 5, actual: 4 }]; // error 1
    expect(mase(r, train)).toBeCloseTo(1 / (5 / 3));
    expect(mase(r, [5, 5, 5])).toBeNull(); // a flat series cannot scale it
    expect(mase([], train)).toBeNull();
  });
  it('counts direction among real moves only', () => {
    const c = directionCounts([
      { origin: 0, last: 100, forecast: 110, actual: 120 }, // right
      { origin: 1, last: 100, forecast: 90, actual: 120 }, // wrong
      { origin: 2, last: 100, forecast: 101, actual: 80 }, // forecast said little change: missed
      { origin: 3, last: 100, forecast: 130, actual: 101 }, // nothing moved: flat
    ]);
    expect(c).toEqual({ moves: 3, right: 1, wrong: 1, missed: 1, flat: 1 });
  });
  it('coverage of an interval', () => {
    expect(intervalCoverage([{ low: 1, high: 3, actual: 2 }, { low: 1, high: 3, actual: 4 }, { low: 1, high: 3, actual: 3 }])).toEqual({ n: 3, covered: 2, rate: 2 / 3 });
    expect(intervalCoverage([]).rate).toBeNull();
  });
});

describe('skill against the baselines', () => {
  // A series with a clean yearly shape and a little growth: seasonal naive should do well, naive badly.
  const shape = [100, 95, 90, 85, 80, 85, 95, 110, 120, 125, 115, 105];
  const series = Array.from({ length: 60 }, (_, i) => shape[i % 12]! * (1 + 0.004 * i));
  const season = seasonalNaive(12);

  it('credits a method that beats every baseline in at least 24 origins', () => {
    const exact = (past: number[], h: number) => series[past.length + h - 1]!; // a method that cheats: sees the future
    const r = scoreMethod(series, exact, { minTrain: 12 });
    expect(r.nOrigins).toBeGreaterThanOrEqual(SKILL_GATE.minOrigins);
    expect(r.errMethod).toBe(0);
    expect(r.beatsBaseline).toBe(true);
    expect(r.winShareVsNaive).toBe(1);
  });

  it('does not credit a method that is no better than a baseline', () => {
    const r = scoreMethod(series, naive, { minTrain: 12 });
    expect(r.beatsBaseline).toBe(false);
    expect(r.baselines.seasonalNaive.err!).toBeLessThan(r.baselines.naive.err!);
    const s = scoreMethod(series, season, { minTrain: 12 });
    expect(s.beatsBaseline).toBe(false); // equal to a baseline is not 10% better than it
  });

  it('does not credit a good method on too few origins', () => {
    const short = series.slice(0, 30);
    const r = scoreMethod(short, (past, h) => short[past.length + h - 1]!, { minTrain: 12 });
    expect(r.nOrigins).toBeLessThan(SKILL_GATE.minOrigins);
    expect(r.beatsBaseline).toBe(false);
  });

  it('reports MASE and direction counts', () => {
    const r = scoreMethod(series, season, { minTrain: 12 });
    expect(r.mase).not.toBeNull();
    expect(r.direction.moves).toBeGreaterThan(0);
  });
});

describe('the forecast log', () => {
  it('records an outlook when issued and marks it with what happened', async () => {
    const maize = getCommodityByCode('MAIZE').id;
    const issuedAt = Date.now();
    const row = await logForecast({
      kind: 'price',
      commodityId: maize,
      regionCode: 'ASHANTI',
      method: 'seasonal-ratio-v1',
      status: 'ok',
      issuedAt,
      targetAt: issuedAt + 30 * 86_400_000,
      point: 500,
      low: 450,
      high: 560,
      intervalLevel: 0.8,
      baselinePoint: 480,
      direction: 'up',
      payload: { sentence: 'example' },
    });
    expect(row.resolvedAt).toBeNull();
    expect(JSON.parse(row.payload)).toEqual({ sentence: 'example' });
    expect((await dueForecasts(issuedAt + 31 * 86_400_000)).map((r) => r.id)).toContain(row.id);
    expect((await dueForecasts(issuedAt)).map((r) => r.id)).not.toContain(row.id);
    await resolveForecast(row.id, 510.4);
    expect((await dueForecasts(issuedAt + 31 * 86_400_000)).map((r) => r.id)).not.toContain(row.id);
  });

  it('records "not enough data" too, so we know how often it happens', async () => {
    const row = await logForecast({ kind: 'supply', commodityId: getCommodityByCode('YAM').id, method: 'none', status: 'not_enough_data', targetAt: Date.now() });
    expect(row.point).toBeNull();
    expect(row.status).toBe('not_enough_data');
  });
});
