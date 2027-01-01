import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS, runPanel, seriesFor } from './evaluate';
import { syntheticCsv } from './fixtures';
import { BASE_METHODS, cmaSeasonalIndex, naiveMethod, poolFeatures, POOL_FEATURES, seasonalIndexNaiveMethod, seasonalNaiveMethod, solveRidge, type OriginView } from './methods';
import { buildPanels, monthIndex, parseWfpCsv } from './wfpData';

const view = (series: number[], startCal = 0): OriginView => ({
  panel: { key: 'k', start: 0, markets: [], national: new Float64Array(), hub: new Float64Array(), rows: [] },
  series: Float64Array.from(series),
  t: series.length - 1,
  startCal,
  level: 'national',
  market: null,
  regionCode: null,
  seriesId: 's',
  cache: new Map(),
});

describe('simple methods', () => {
  it('naive and seasonal naive', () => {
    const s = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(naiveMethod.forecast(view(s), 2)).toBe(129);
    expect(seasonalNaiveMethod.forecast(view(s), 1)).toBe(s[30 - 12]!); // the target is position 30, a year earlier is 18
    expect(seasonalNaiveMethod.forecast(view(s.slice(0, 10)), 1)).toBeNull();
  });
});

describe('the seasonal index', () => {
  // Five years: a season of +-20% on log prices around 1.5% monthly growth.
  const shape = (m: number) => 0.2 * Math.cos((2 * Math.PI * m) / 12);
  const s = Array.from({ length: 60 }, (_, i) => Math.exp(Math.log(100) + 0.015 * i + shape(i)));

  it('recovers the season under inflation, shrunk by years / (years + 3)', () => {
    const idx = cmaSeasonalIndex(s, 0)!;
    // Gaps exist at positions 6 to 53: four per calendar month, so the shrink factor is 4/7. A 2x12 average
    // of a cosine is not exactly zero, so allow a little.
    for (let m = 0; m < 12; m += 1) expect(idx[m]!).toBeCloseTo((4 / 7) * shape(m), 2);
    expect(idx.reduce((a, x) => a + x, 0)).toBeCloseTo(0, 12);
  });

  it('the seasonal-index naive moves last month by the index', () => {
    const idx = cmaSeasonalIndex(s, 0)!;
    const m = 59 % 12;
    expect(seasonalIndexNaiveMethod.forecast(view(s), 2)).toBeCloseTo(s[59]! * Math.exp(idx[(m + 2) % 12]! - idx[m]!), 9);
  });

  it('needs every calendar month', () => {
    expect(cmaSeasonalIndex(s.slice(0, 20), 0)).toBeNull();
  });
});

describe('the pooled model pieces', () => {
  it('solves a ridge system', () => {
    const x = solveRidge([[2, 1], [1, 3]], [3, 5], [0, 0])!;
    expect(x[0]).toBeCloseTo(0.8, 12);
    expect(x[1]).toBeCloseTo(1.4, 12);
    expect(solveRidge([[1, 1], [1, 1]], [1, 1], [0, 0])).toBeNull();
  });
  it('builds features from the origin and earlier only', () => {
    const v = Array.from({ length: 20 }, (_, i) => 100 * 1.01 ** i);
    const hub = v.map((x) => x / 1.1);
    const x = poolFeatures(v, hub, 15, 0, 2)!;
    expect(x).toHaveLength(POOL_FEATURES);
    expect(x.slice(0, 12).reduce((a, b) => a + b, 0)).toBe(1);
    expect(x[15 % 12]).toBe(1);
    expect(x[12]).toBeCloseTo(Math.log(1.01), 12);
    expect(x[13]).toBeCloseTo(Math.log(1.01) * 2, 12);
    expect(x[14]).toBeCloseTo(Math.log(1.1), 12);
    expect(poolFeatures(v, hub, 11, 0, 1)).toBeNull(); // no year-ago value yet
    expect(poolFeatures([...v.slice(0, 14), NaN, ...v.slice(15)], hub, 15, 0, 1)).toBeNull();
  });
});

describe('no method can see the future', () => {
  it('forecasts made at an origin do not change when every later month is changed', () => {
    const cut = monthIndex(2016, 5); // origins up to June 2016 must not move
    const opts = { ...DEFAULT_OPTIONS, minTrainObs: 24 };
    const run = (csv: string) => {
      const { panels } = buildPanels(parseWfpCsv(csv), 'Wholesale');
      const p = panels[0]!;
      const specs = seriesFor(panels, monthIndex(2017, 6), { ...opts, marketMinDev: 24, marketMinHoldout: 1, nationalMinDev: 24 });
      return { p, recs: runPanel(p, specs, BASE_METHODS, opts, new Map()) };
    };
    const a = run(syntheticCsv({ years: 8 }));
    const b = run(syntheticCsv({ years: 8, tweak: ({ year, month0, market, price }) => (year * 12 + month0 > cut ? price * (1.5 + 0.3 * Math.sin(month0 + market.length)) : price) }));
    expect(a.recs.length).toBeGreaterThan(3); // national and the markets
    let compared = 0;
    const spoke = new Set<string>();
    for (let k = 0; k < a.recs.length; k += 1) {
      for (let j = 0; j < a.recs[k]!.byH.length; j += 1) {
        const ha = a.recs[k]!.byH[j]!;
        const hb = b.recs[k]!.byH[j]!;
        ha.t.forEach((t, i) => {
          if (a.p.start + t > cut) return;
          expect(hb.t[i]).toBe(t);
          for (const m of BASE_METHODS) {
            const fa = ha.f[m.id]![i]!;
            const fb = hb.f[m.id]![i]!;
            if (Number.isFinite(fa)) spoke.add(m.id);
            expect(Number.isNaN(fa) ? 'none' : fa, `${a.recs[k]!.id} ${m.id} h=${ha.h} t=${t}`).toBe(Number.isNaN(fb) ? 'none' : fb);
            compared += 1;
          }
        });
      }
    }
    expect(compared).toBeGreaterThan(1000);
    // Every method spoke somewhere before the cut, so the check is not vacuous (F2M's outlook needs five years: 2010-2014).
    expect([...spoke].sort()).toEqual(BASE_METHODS.map((m) => m.id).sort());
  });
});
