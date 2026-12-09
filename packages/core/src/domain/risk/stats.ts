/**
 * The small statistics the risk rules lean on (docs/research/intelligence-risk.md, section 3). Plain arithmetic, no
 * library: median and MAD instead of mean and standard deviation (a few strange prices must not hide themselves),
 * and the Wilson lower bound for rates (4 failures out of 5 is far weaker evidence than 400 out of 500).
 */

/** The middle of a list; the mean of the two middle values when the count is even. NaN for an empty list. */
export function median(values: readonly number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Median absolute deviation: the median distance from the median. NaN for an empty list. */
export function mad(values: readonly number[]): number {
  if (values.length === 0) return NaN;
  const m = median(values);
  return median(values.map((v) => Math.abs(v - m)));
}

/** Iglewicz and Hoaglin's modified z-score: M = 0.6745 * (x - median) / MAD. Beyond 3.5 either way is a potential outlier. */
export const MODIFIED_Z_SCALE = 0.6745;
export const MODIFIED_Z_CUTOFF = 3.5;

/**
 * The modified z-score of `x` against `values`. `madFloor` stops a pool of identical values from dividing by zero
 * (and a nearly identical pool from calling a small difference an outlier): the MAD is never taken as smaller than it.
 */
export function modifiedZ(x: number, values: readonly number[], madFloor = 0): number {
  const m = median(values);
  const spread = Math.max(mad(values), madFloor);
  if (!(spread > 0)) return NaN;
  return (MODIFIED_Z_SCALE * (x - m)) / spread;
}

/** The z for a 95% interval. */
export const Z_95 = 1.96;

/**
 * The lower end of the Wilson score interval for `k` out of `n`: a cautious reading of a rate on a small count.
 * By hand, at z = 1.96: 4 of 5 gives 0.38, 3 of 5 gives 0.23, 3 of 10 gives 0.11, 5 of 10 gives 0.24.
 * Zero when there are no trials.
 */
export function wilsonLower(k: number, n: number, z = Z_95): number {
  if (n <= 0) return 0;
  const p = k / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - margin) / (1 + z2 / n));
}

/** A value rounded to two decimals, for storing in a flag's `found` and for showing. */
export const round2 = (x: number): number => Math.round(x * 100) / 100;

/** The q-th quantile (0..1) by linear interpolation between ranks. NaN for an empty list. */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}
