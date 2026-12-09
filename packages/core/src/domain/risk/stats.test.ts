import { describe, expect, it } from 'vitest';
import { MODIFIED_Z_CUTOFF, Z_95, mad, median, modifiedZ, quantile, round2, wilsonLower } from './stats';

describe('median and MAD', () => {
  it('takes the middle, and the mean of the middle two when the count is even', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([7])).toBe(7);
    expect(median([])).toBeNaN();
  });

  it('is not moved by a few strange values, which a mean would be', () => {
    expect(median([10, 11, 12, 13, 1000])).toBe(12);
  });

  it('MAD is the median distance from the median', () => {
    // median 3; distances 2,1,0,1,2 -> median 1
    expect(mad([1, 2, 3, 4, 5])).toBe(1);
    // median 12; distances 2,1,0,1,988 -> median 1
    expect(mad([10, 11, 12, 13, 1000])).toBe(1);
    expect(mad([5, 5, 5, 5])).toBe(0);
    expect(mad([])).toBeNaN();
  });

  it('quantiles interpolate between ranks', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2);
    expect(quantile([10, 20], 0.5)).toBe(15);
    expect(quantile([], 0.5)).toBeNaN();
  });
});

describe('modified z-score', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9]; // median 5, MAD 2

  it('is 0.6745 * (x - median) / MAD, by hand', () => {
    expect(median(values)).toBe(5);
    expect(mad(values)).toBe(2);
    expect(modifiedZ(5, values)).toBe(0);
    expect(modifiedZ(9, values)).toBeCloseTo((0.6745 * 4) / 2, 10); // 1.349
    expect(modifiedZ(1, values)).toBeCloseTo(-1.349, 10);
    expect(modifiedZ(20, values)).toBeCloseTo((0.6745 * 15) / 2, 10); // 5.05875
  });

  it('the cutoff is 3.5 and sits between a mild and a strange value', () => {
    expect(MODIFIED_Z_CUTOFF).toBe(3.5);
    expect(Math.abs(modifiedZ(9, values))).toBeLessThan(MODIFIED_Z_CUTOFF);
    expect(Math.abs(modifiedZ(20, values))).toBeGreaterThan(MODIFIED_Z_CUTOFF);
  });

  it('a floor on the MAD stops identical values from dividing by zero or calling a small gap an outlier', () => {
    expect(modifiedZ(2, [1, 1, 1, 1, 1])).toBeNaN();
    expect(modifiedZ(1.5, [1, 1, 1, 1, 1], 0.05)).toBeCloseTo((0.6745 * 0.5) / 0.05, 10);
    // a floor larger than the real MAD wins, and a smaller one does not
    expect(modifiedZ(9, values, 4)).toBeCloseTo((0.6745 * 4) / 4, 10);
    expect(modifiedZ(9, values, 0.1)).toBeCloseTo((0.6745 * 4) / 2, 10);
  });
});

describe('Wilson lower bound', () => {
  it('uses z = 1.96', () => expect(Z_95).toBe(1.96));

  it('matches the worked values in the research note, by hand', () => {
    expect(round2(wilsonLower(4, 5))).toBe(0.38);
    expect(round2(wilsonLower(3, 5))).toBe(0.23);
    expect(round2(wilsonLower(4, 6))).toBe(0.3);
    expect(round2(wilsonLower(3, 10))).toBe(0.11);
    expect(round2(wilsonLower(5, 10))).toBe(0.24);
  });

  it('is cautious on small counts and closes in on the rate as evidence grows', () => {
    expect(wilsonLower(4, 5)).toBeLessThan(0.8);
    expect(wilsonLower(400, 500)).toBeGreaterThan(0.76);
    expect(wilsonLower(400, 500)).toBeGreaterThan(wilsonLower(4, 5));
  });

  it('no trials give 0, no failures give 0, and it never exceeds the observed rate', () => {
    expect(wilsonLower(0, 0)).toBe(0);
    expect(wilsonLower(0, 10)).toBe(0);
    for (const [k, n] of [[1, 3], [2, 2], [5, 5], [7, 20]] as const) expect(wilsonLower(k, n)).toBeLessThanOrEqual(k / n);
  });

  it('the exact figure for 4 of 5', () => {
    // centre 0.8 + 1.96^2/10 = 1.184160; margin 1.96*sqrt(0.032 + 1.96^2/100) = 0.520...; over 1 + 1.96^2/5 = 1.76832
    expect(wilsonLower(4, 5)).toBeCloseTo(0.3755, 3);
    expect(wilsonLower(3, 5)).toBeCloseTo(0.2307, 3);
  });
});
