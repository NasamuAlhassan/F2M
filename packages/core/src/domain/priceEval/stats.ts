/**
 * Small, dependency-free statistics for the price-forecast evaluation (docs/research/price-forecast-evaluation.md).
 * Everything here is a pure function of its arguments; nothing reads a clock, a file or a random source.
 */

export const mean = (v: readonly number[]): number => (v.length === 0 ? NaN : v.reduce((s, x) => s + x, 0) / v.length);

export function median(v: readonly number[]): number {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Quantile by linear interpolation between order statistics (type 7, R's default). NaN for no values. */
export function quantile(v: readonly number[], q: number): number {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/** exp(mean(log x)): the average of ratios that treats "half as big" and "twice as big" symmetrically. */
export function geometricMean(v: readonly number[]): number {
  const ok = v.filter((x) => x > 0 && Number.isFinite(x));
  return ok.length === 0 ? NaN : Math.exp(mean(ok.map(Math.log)));
}

// ── Special functions ───────────────────────────────────────────────────────

/** ln Γ(x) for x > 0 (Lanczos, g = 7, n = 9; about 15 significant digits). */
export function lnGamma(x: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012,
    9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const z = x - 1;
  let a = c[0]!;
  const t = z + 7.5;
  for (let i = 1; i < 9; i += 1) a += c[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Continued fraction for the incomplete beta function (modified Lentz). */
function betaContinuedFraction(a: number, b: number, x: number): number {
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 500; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}

/** The regularised incomplete beta function I_x(a, b). */
export function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaContinuedFraction(a, b, x)) / a : 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b;
}

/** Two-sided p-value of a Student t statistic with `df` degrees of freedom. */
export function studentTTwoSided(t: number, df: number): number {
  if (!Number.isFinite(t)) return 0;
  if (df <= 0) return NaN;
  return incompleteBeta(df / (df + t * t), df / 2, 0.5);
}

// ── Tests ───────────────────────────────────────────────────────────────────

export interface DmResult {
  /** Pairs compared. */
  n: number;
  /** Mean loss differential (method minus baseline): below zero, the method lost less. */
  meanDiff: number;
  /** The Harvey-Leybourne-Newbold corrected statistic, compared with Student t on n - 1 degrees of freedom. */
  stat: number;
  /** Two-sided p-value. */
  p: number;
}

/**
 * Diebold-Mariano test of equal forecast accuracy, with the Harvey, Leybourne and Newbold (1997) small-sample
 * correction. `diff` is the loss differential series d_t = L(method) - L(baseline), in time order; `h` is the
 * forecast horizon, so autocovariances up to lag h - 1 enter the long-run variance (rectangular kernel, as in
 * the original test). If that variance comes out non-positive, the lag-0 variance is used instead.
 * Null when there are fewer than three pairs.
 */
export function dieboldMariano(diff: readonly number[], h: number): DmResult | null {
  const n = diff.length;
  if (n < 3) return null;
  const dbar = mean(diff);
  const gamma = (k: number) => {
    let s = 0;
    for (let t = k; t < n; t += 1) s += (diff[t]! - dbar) * (diff[t - k]! - dbar);
    return s / n;
  };
  const g0 = gamma(0);
  let lrv = g0;
  for (let k = 1; k < Math.min(h, n); k += 1) lrv += 2 * gamma(k);
  if (!(lrv > 0)) lrv = g0;
  if (!(lrv > 0)) {
    // Every differential identical: no variance. Equal forecasts are "no difference"; a constant gap is certain.
    return { n, meanDiff: dbar, stat: dbar === 0 ? 0 : dbar < 0 ? -Infinity : Infinity, p: dbar === 0 ? 1 : 0 };
  }
  const dm = dbar / Math.sqrt(lrv / n);
  const correction = Math.sqrt((n + 1 - 2 * h + (h * (h - 1)) / n) / n);
  const stat = dm * (Number.isFinite(correction) && correction > 0 ? correction : 1);
  return { n, meanDiff: dbar, stat, p: studentTTwoSided(stat, n - 1) };
}

/** Wilson score interval for a proportion (z = 1.96 gives 95%). */
export function wilson(successes: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n === 0) return null;
  const p = successes / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/** Exact two-sided binomial test of k successes in n trials against probability p0 (sum of outcomes no more likely than k). */
export function binomialTwoSided(k: number, n: number, p0 = 0.5): number {
  if (n === 0) return 1;
  const logPmf = (i: number) => lnGamma(n + 1) - lnGamma(i + 1) - lnGamma(n - i + 1) + i * Math.log(p0) + (n - i) * Math.log(1 - p0);
  const observed = logPmf(k);
  let p = 0;
  for (let i = 0; i <= n; i += 1) {
    const lp = logPmf(i);
    if (lp <= observed + 1e-9) p += Math.exp(lp);
  }
  return Math.min(1, p);
}

/** Holm-Bonferroni adjusted p-values, in the order given. NaN stays NaN and is not counted. */
export function holm(ps: readonly number[]): number[] {
  const idx = ps.map((p, i) => [p, i] as const).filter(([p]) => Number.isFinite(p)).sort((a, b) => a[0] - b[0]);
  const m = idx.length;
  const out = ps.map(() => NaN);
  let running = 0;
  idx.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * p));
    out[i] = running;
  });
  return out;
}
