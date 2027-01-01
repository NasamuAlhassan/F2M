import { describe, expect, it } from 'vitest';
import { etsForecast, etsInit, fitEts, fitEtsForm, trimLeading } from './ets';

const season = (m: number) => 0.1 * Math.sin((2 * Math.PI * m) / 12);

describe('exponential smoothing on log prices', () => {
  it('a flat series forecasts itself, whatever the form', () => {
    const y = Array.from({ length: 40 }, () => Math.log(500));
    for (const form of ['ANN', 'AAdN', 'ANA', 'AAdA'] as const) {
      const fit = fitEtsForm(y, 0, form)!;
      expect(Math.exp(etsForecast(y, 0, fit, 3)!)).toBeCloseTo(500, 6);
    }
  });

  it('follows steady growth, and the damping holds it back a little', () => {
    const y = Array.from({ length: 48 }, (_, i) => Math.log(100) + 0.02 * i);
    const fit = fitEtsForm(y, 0, 'AAdN')!;
    const f = etsForecast(y, 0, fit, 3)!;
    const straight = Math.log(100) + 0.02 * 50;
    expect(f).toBeGreaterThan(y[47]!); // keeps rising...
    expect(f).toBeLessThanOrEqual(straight + 1e-9); // ...but not faster than the straight line
    expect(Math.abs(f - straight)).toBeLessThan(0.02);
  });

  it('picks a seasonal form for a clean season and forecasts it', () => {
    const y = Array.from({ length: 60 }, (_, i) => Math.log(200) + season(i));
    const fit = fitEts(y, 0)!;
    expect(['ANA', 'AAdA']).toContain(fit.form);
    for (const h of [1, 2, 3]) expect(etsForecast(y, 0, fit, h)!).toBeCloseTo(Math.log(200) + season(60 + h - 1), 2);
  });

  it('does not offer a seasonal form with under two years of months', () => {
    const y = Array.from({ length: 20 }, (_, i) => Math.log(200) + season(i));
    expect(['ANN', 'AAdN']).toContain(fitEts(y, 0)!.form);
  });

  it('steps over missing months and over a late start', () => {
    const y = Array.from({ length: 48 }, (_, i) => (i % 7 === 3 ? NaN : Math.log(300) + season(i)));
    const fit = fitEts(y, 0)!;
    expect(Number.isFinite(etsForecast(y, 0, fit, 1)!)).toBe(true);
    const late = [NaN, NaN, NaN, ...y];
    const lateFit = fitEts(late, 9)!; // three empty months from October: the data starts in January
    expect(lateFit.form).toBe(fit.form);
    expect(etsForecast(late, 9, lateFit, 2)).toBeCloseTo(etsForecast(y, 0, fit, 2)!, 12);
    expect(trimLeading([NaN, 1, 2], 11)).toEqual({ y: [1, 2], startCal: 0 });
  });

  it('starts from a line through the first two years', () => {
    const y = Array.from({ length: 24 }, (_, i) => 1 + 0.1 * i);
    const init = etsInit(y, 0, 'AAdN')!;
    expect(init.b0).toBeCloseTo(0.1, 12);
    expect(init.l0 + init.b0).toBeCloseTo(1, 12); // the state just before position 0 forecasts position 0
    expect(etsInit([NaN, NaN], 0, 'ANN')).toBeNull();
  });
});
