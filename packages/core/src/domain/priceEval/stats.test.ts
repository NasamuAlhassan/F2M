import { describe, expect, it } from 'vitest';
import { binomialTwoSided, dieboldMariano, geometricMean, holm, incompleteBeta, lnGamma, median, quantile, studentTTwoSided, wilson } from './stats';

describe('special functions', () => {
  it('ln gamma matches factorials', () => {
    expect(Math.exp(lnGamma(5))).toBeCloseTo(24, 8);
    expect(Math.exp(lnGamma(0.5))).toBeCloseTo(Math.sqrt(Math.PI), 10);
  });
  it('the incomplete beta is symmetric where it should be', () => {
    expect(incompleteBeta(0.5, 3, 3)).toBeCloseTo(0.5, 12);
    expect(incompleteBeta(0.3, 2, 5)).toBeCloseTo(1 - incompleteBeta(0.7, 5, 2), 12);
    expect(incompleteBeta(0, 2, 2)).toBe(0);
    expect(incompleteBeta(1, 2, 2)).toBe(1);
  });
  it('Student t p-values match tables', () => {
    expect(studentTTwoSided(2.228, 10)).toBeCloseTo(0.05, 3);
    expect(studentTTwoSided(2.086, 20)).toBeCloseTo(0.05, 3);
    expect(studentTTwoSided(1.96, 1e7)).toBeCloseTo(0.05, 3);
    expect(studentTTwoSided(0, 5)).toBeCloseTo(1, 12);
    expect(studentTTwoSided(-2.228, 10)).toBeCloseTo(studentTTwoSided(2.228, 10), 12);
  });
});

describe('Diebold-Mariano with the small-sample correction', () => {
  it('at horizon 1 it is the one-sample t test of the loss differential', () => {
    const d = [-0.3, 0.1, -0.5, -0.2, 0.05, -0.4, -0.1, -0.25];
    const n = d.length;
    const m = d.reduce((s, x) => s + x, 0) / n;
    const sd = Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1));
    const t = m / (sd / Math.sqrt(n));
    const r = dieboldMariano(d, 1)!;
    expect(r.stat).toBeCloseTo(t, 10);
    expect(r.p).toBeCloseTo(studentTTwoSided(t, n - 1), 10);
    expect(r.meanDiff).toBeCloseTo(m, 12);
  });

  it('at horizon 2 it adds the lag-1 autocovariance and the HLN factor', () => {
    const d = [1, 2, 0, 3, 1, -1, 2, 1, 0, 2];
    const n = d.length;
    const m = d.reduce((s, x) => s + x, 0) / n;
    const g = (k: number) => d.slice(k).reduce((s, x, i) => s + (x - m) * (d[i]! - m), 0) / n;
    const lrv = g(0) + 2 * g(1);
    const dm = m / Math.sqrt(lrv / n);
    const hln = dm * Math.sqrt((n + 1 - 4 + 2 / n) / n);
    expect(dieboldMariano(d, 2)!.stat).toBeCloseTo(hln, 10);
  });

  it('equal forecasts are no difference; too few pairs is no test', () => {
    expect(dieboldMariano([0, 0, 0, 0], 1)).toMatchObject({ stat: 0, p: 1 });
    expect(dieboldMariano([-1, 1], 1)).toBeNull();
  });

  it('a method that is always better gets a small p', () => {
    const d = Array.from({ length: 30 }, (_, i) => -0.2 + 0.05 * Math.sin(i));
    const r = dieboldMariano(d, 1)!;
    expect(r.meanDiff).toBeLessThan(0);
    expect(r.p).toBeLessThan(0.001);
  });
});

describe('proportions and multiplicity', () => {
  it('Wilson interval for 8 of 10', () => {
    const w = wilson(8, 10)!;
    expect(w.low).toBeCloseTo(0.4902, 3);
    expect(w.high).toBeCloseTo(0.9433, 3);
    expect(wilson(0, 0)).toBeNull();
  });
  it('exact binomial test', () => {
    expect(binomialTwoSided(9, 10)).toBeCloseTo(22 / 1024, 10);
    expect(binomialTwoSided(5, 10)).toBeCloseTo(1, 10);
  });
  it('Holm keeps the order and never lowers a p-value', () => {
    const adj = holm([0.01, 0.04, 0.03, NaN]);
    expect(adj[0]).toBeCloseTo(0.03, 12);
    expect(adj[1]).toBeCloseTo(0.06, 12);
    expect(adj[2]).toBeCloseTo(0.06, 12);
    expect(adj[3]).toBeNaN();
  });
});

describe('summaries', () => {
  it('median, quantile and geometric mean', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5], 0.1)).toBeCloseTo(1.4, 12);
    expect(geometricMean([0.5, 2])).toBeCloseTo(1, 12);
    expect(median([])).toBeNaN();
  });
});
