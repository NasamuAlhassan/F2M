import type { PriceObservation } from '../../db/schema';
import { buildProfile } from '../outlook';
import { estimateFrom } from '../priceIntel';
import { etsForecast, fitEts, type EtsFit } from './ets';
import { median } from './stats';
import { monthEnd, monthMid, type PanelRow } from './wfpData';

/**
 * The candidate forecasting methods of the evaluation. Each sees an OriginView: every array in it ends at the
 * origin month (typed-array views cut at the origin, so a later month is not there to read). A method returns
 * the price it expects `h` months after the origin, in pesewas per kg, or null when it cannot say.
 */

export interface PanelView {
  key: string;
  /** Month index of position 0. */
  start: number;
  markets: ReadonlyArray<{ market: string; regionCode: string | null; values: Float64Array }>;
  national: Float64Array;
  hub: Float64Array;
  /** Kept market-months up to and including the origin, oldest first. */
  rows: readonly PanelRow[];
}

export interface OriginView {
  panel: PanelView;
  /** The series being forecast, ending at the origin (its last value is the origin month's, always observed). */
  series: Float64Array;
  /** Origin position (series.length - 1). */
  t: number;
  /** Calendar month (0-11) of position 0. */
  startCal: number;
  level: 'national' | 'market';
  market: string | null;
  regionCode: string | null;
  seriesId: string;
  /** Shared across one run. A key must name everything its value depends on. */
  cache: Map<string, unknown>;
}

export type MethodId = 'naive' | 'seasonalNaive' | 'f2mEstimate' | 'f2mOutlook' | 'seasonalIndexNaive' | 'ets' | 'pooled' | 'ensemble';

export interface Method {
  id: MethodId;
  label: string;
  /** What it does, in plain words, for the report. */
  plain: string;
  forecast(v: OriginView, h: number): number | null;
}

const last = (a: Float64Array) => a[a.length - 1]!;

export const naiveMethod: Method = {
  id: 'naive',
  label: 'Same as last month (naive)',
  plain: 'Next month, and the months after, cost what this month cost. The yardstick every other method must beat.',
  forecast: (v) => last(v.series),
};

export const seasonalNaiveMethod: Method = {
  id: 'seasonalNaive',
  label: 'Same month last year (seasonal naive)',
  plain: 'The price in the target month one year earlier. Strong when the year repeats itself; blind to inflation.',
  forecast: (v, h) => {
    const i = v.t + h - 12;
    return i >= 0 && i <= v.t && !Number.isNaN(v.series[i]!) ? v.series[i]! : null;
  },
};

/** The product's observations, as estimateFrom reads them: official market readings of the last few months. */
function observations(rows: readonly PanelRow[], start: number, fromIndex: number): PriceObservation[] {
  const out: PriceObservation[] = [];
  for (const r of rows) {
    if (r.i < fromIndex) continue;
    out.push({ source: 'market', pricePerKg: r.pricePerKg, regionCode: r.regionCode, observedAt: monthMid(start + r.i), market: r.market } as unknown as PriceObservation);
  }
  return out;
}

/** F2M's own fair-price estimate at the end of the origin month (cached per panel, origin and place). */
export function f2mEstimateAt(v: OriginView): { point: number; low: number; high: number } | null {
  const place = v.level === 'market' ? (v.regionCode ?? 'none') : 'national';
  const key = `est|${v.panel.key}|${v.t}|${place}`;
  if (v.cache.has(key)) return v.cache.get(key) as { point: number; low: number; high: number } | null;
  // estimateFrom looks back 180 days: seven months of readings is enough.
  const est = estimateFrom(observations(v.panel.rows, v.panel.start, v.t - 7), monthEnd(v.panel.start + v.t), v.level === 'market' ? v.regionCode : undefined);
  const value = est ? { point: est.pricePerKg, low: est.lowPerKg, high: est.highPerKg } : null;
  v.cache.set(key, value);
  return value;
}

export const f2mEstimateMethod: Method = {
  id: 'f2mEstimate',
  label: "F2M's current estimate",
  plain:
    "The product's fair-price estimate (priceIntel.estimatePrice) at the end of the origin month, held flat: a weighted median of the last 180 days of market readings, weight halving every 21 days, readings from other regions at 0.6 weight for a market's own forecast, strays beyond 3x the median trimmed.",
  forecast: (v) => f2mEstimateAt(v)?.point ?? null,
};

export const f2mOutlookMethod: Method = {
  id: 'f2mOutlook',
  label: "F2M's seasonal outlook",
  plain:
    "What the product's price outlook issues (outlook.priceOutlook): F2M's estimate moved by the seasonal index of the target month over that of the origin month. The index divides each market's monthly price by a line between neighbouring years' averages, averages by calendar month, and (for a market) is shrunk toward its north/south zone. Needs five years of records.",
  forecast: (v, h) => {
    const est = f2mEstimateAt(v);
    if (!est) return null;
    const region = v.level === 'market' ? v.regionCode : null;
    const key = `profile|${v.panel.key}|${v.t}|${region ?? 'national'}`;
    let index = v.cache.get(key) as number[] | null | undefined;
    if (index === undefined) {
      const rows = v.panel.rows.map((r) => ({ observedAt: monthMid(v.panel.start + r.i), pricePerKg: r.pricePerKg, market: r.market, regionCode: r.regionCode }));
      index = buildProfile(rows, region)?.index ?? null;
      v.cache.set(key, index);
    }
    if (!index) return null;
    const m = (v.startCal + v.t) % 12;
    return (est.point * index[(m + h) % 12]!) / index[m]!;
  },
};

/** JUDGMENT. The seasonal index is pulled toward "no season": weight years / (years + SHRINK), as the product's outlook does (SHRINK_K = 3). */
export const SEASONAL_SHRINK = 3;

/**
 * A seasonal index on the log scale that inflation cannot fake: each month's log price minus a centred 12-month
 * moving average (2x12, so half weight at both ends), which only exists where the whole window is in the past.
 * Each calendar month's index is the median of its gaps, shrunk toward zero by years / (years + SEASONAL_SHRINK),
 * then centred. Null unless every calendar month has at least one gap.
 */
export function cmaSeasonalIndex(values: ArrayLike<number>, startCal: number, shrink = SEASONAL_SHRINK): number[] | null {
  const n = values.length;
  const gaps: number[][] = Array.from({ length: 12 }, () => []);
  for (let i = 6; i + 6 < n; i += 1) {
    let sum = 0;
    let ok = true;
    for (let j = i - 6; j <= i + 6; j += 1) {
      const x = values[j]!;
      if (Number.isNaN(x) || x <= 0) {
        ok = false;
        break;
      }
      sum += (j === i - 6 || j === i + 6 ? 0.5 : 1) * Math.log(x);
    }
    if (!ok) continue;
    gaps[(startCal + i) % 12]!.push(Math.log(values[i]!) - sum / 12);
  }
  if (gaps.some((g) => g.length === 0)) return null;
  const s = gaps.map((g) => (g.length / (g.length + shrink)) * median(g));
  const centre = s.reduce((a, x) => a + x, 0) / 12;
  return s.map((x) => x - centre);
}

export const seasonalIndexNaiveMethod: Method = {
  id: 'seasonalIndexNaive',
  label: 'Seasonal-index naive',
  plain:
    "Last month's price moved by the usual seasonal change from this calendar month to the target month. The season is measured against a centred 12-month moving average of log prices (so steady inflation is not mistaken for season), as the median of each calendar month's gaps, and pulled toward no season when there are few years.",
  forecast: (v, h) => {
    const s = cmaSeasonalIndex(v.series, v.startCal);
    if (!s) return null;
    const m = (v.startCal + v.t) % 12;
    return last(v.series) * Math.exp(s[(m + h) % 12]! - s[m]!);
  },
};

/** ETS is re-fitted at each December origin (and at the first origin it is asked about), on the data up to that origin. */
function etsRefitPoint(v: OriginView): number {
  for (let t = v.t; t >= 0; t -= 1) if ((v.startCal + t) % 12 === 11) return t;
  return v.t;
}

export const etsMethod: Method = {
  id: 'ets',
  label: 'Exponential smoothing (ETS)',
  plain:
    'Exponential smoothing on log prices: a level, optionally a damped trend (a growth rate that fades) and a monthly seasonal term, each updated a little every month. The form (level only, damped trend, seasonal, or both) is picked by AICc and its smoothing weights by the smallest one-step error, on a fixed grid, re-fitted every December on the data up to then.',
  forecast: (v, h) => {
    const logs = Float64Array.from(v.series, (x) => (x > 0 ? Math.log(x) : NaN));
    const at = etsRefitPoint(v);
    const key = `ets|${v.seriesId}|${at}`;
    let fit = v.cache.get(key) as EtsFit | null | undefined;
    if (fit === undefined) {
      fit = fitEts(logs.subarray(0, at + 1), v.startCal);
      v.cache.set(key, fit);
    }
    if (!fit) return null;
    const f = etsForecast(logs, v.startCal, fit, h);
    return f === null ? null : Math.exp(f);
  },
};

// ── The pooled cross-market model ───────────────────────────────────────────

/** Features: 12 calendar-month dummies (of the origin), the last monthly change, the yearly trend scaled to h, and the gap to the hubs. */
export const POOL_FEATURES = 15;
/** JUDGMENT. Ridge on the month dummies pulls them toward "no move" when the history is thin (in rows' worth). */
export const POOL_DUMMY_RIDGE = 4;
/** Training rows needed before the model speaks (about three per feature). */
export const POOL_MIN_ROWS = 45;

/** The pooled model's features for a series at position s (all from s or earlier), or null when one is missing. */
export function poolFeatures(v: ArrayLike<number>, hub: ArrayLike<number>, s: number, startCal: number, h: number): number[] | null {
  if (s < 12) return null;
  const now = v[s]!;
  const prev = v[s - 1]!;
  const yearAgo = v[s - 12]!;
  const hb = hub[s]!;
  if ([now, prev, yearAgo, hb].some((x) => Number.isNaN(x) || !(x > 0))) return null;
  const x = Array.from({ length: POOL_FEATURES }, () => 0);
  x[(startCal + s) % 12] = 1;
  x[12] = Math.log(now / prev);
  x[13] = (Math.log(now / yearAgo) / 12) * h;
  x[14] = Math.log(now / hb);
  return x;
}

/** Solve (A + diag(lambda)) x = b by Gaussian elimination with partial pivoting. Null if singular. */
export function solveRidge(a: number[][], b: number[], lambda: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row.map((x, j) => x + (i === j ? lambda[i]! : 0)), b[i]!]);
  for (let col = 0; col < n; col += 1) {
    let piv = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(m[r]![col]!) > Math.abs(m[piv]![col]!)) piv = r;
    if (Math.abs(m[piv]![col]!) < 1e-12) return null;
    [m[col], m[piv]] = [m[piv]!, m[col]!];
    for (let r = col + 1; r < n; r += 1) {
      const f = m[r]![col]! / m[col]![col]!;
      if (f === 0) continue;
      for (let c = col; c <= n; c += 1) m[r]![c] = m[r]![c]! - f * m[col]![c]!;
    }
  }
  const x = Array.from({ length: n }, () => 0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let s = m[r]![n]!;
    for (let c = r + 1; c < n; c += 1) s -= m[r]![c]! * x[c]!;
    x[r] = s / m[r]![r]!;
  }
  return x;
}

interface PoolAcc {
  /** Rows whose target position is at most this have been added. */
  upTo: number;
  xtx: number[][];
  xty: number[];
  rows: number;
  /** Coefficients at `upTo` (recomputed when rows are added). */
  beta: number[] | null;
}

/**
 * The pooled model's coefficients at an origin: one regression over every market of the panel, of the h-month
 * log change on the features, using only rows whose target month is at or before the origin. Kept as running
 * sums, so each origin adds only the rows that have just become known.
 */
function poolCoefficients(v: OriginView, h: number): number[] | null {
  const key = `pool|${v.panel.key}|${h}`;
  let acc = v.cache.get(key) as PoolAcc | undefined;
  if (!acc || acc.upTo > v.t) {
    acc = { upTo: -1, xtx: Array.from({ length: POOL_FEATURES }, () => Array.from({ length: POOL_FEATURES }, () => 0)), xty: Array.from({ length: POOL_FEATURES }, () => 0), rows: 0, beta: null };
    v.cache.set(key, acc);
  }
  if (acc.upTo < v.t) {
    for (let target = acc.upTo + 1; target <= v.t; target += 1) {
      const s = target - h;
      if (s < 0) continue;
      for (const mk of v.panel.markets) {
        const y1 = mk.values[target]!;
        if (Number.isNaN(y1)) continue;
        const x = poolFeatures(mk.values, v.panel.hub, s, v.startCal, h);
        if (!x) continue;
        const y = Math.log(y1 / mk.values[s]!);
        for (let i = 0; i < POOL_FEATURES; i += 1) {
          acc.xty[i] = acc.xty[i]! + x[i]! * y;
          for (let j = 0; j < POOL_FEATURES; j += 1) acc.xtx[i]![j] = acc.xtx[i]![j]! + x[i]! * x[j]!;
        }
        acc.rows += 1;
      }
    }
    acc.upTo = v.t;
    const lambda = Array.from({ length: POOL_FEATURES }, (_, i) => (i < 12 ? POOL_DUMMY_RIDGE : 1e-6));
    acc.beta = acc.rows >= POOL_MIN_ROWS ? solveRidge(acc.xtx, acc.xty, lambda) : null;
  }
  return acc.beta;
}

export const pooledMethod: Method = {
  id: 'pooled',
  label: 'Pooled cross-market regression',
  plain:
    "One regression for all markets of a crop: the price change over the next h months explained by the calendar month, last month's change, the past year's trend, and how far the market sits above or below the hub markets (Kumasi, Techiman, Tamale). Fitted by least squares (month effects gently pulled toward zero) on every past market-month whose outcome is already known; applied to a market, or to the national median.",
  forecast: (v, h) => {
    const beta = poolCoefficients(v, h);
    if (!beta) return null;
    const x = poolFeatures(v.series, v.panel.hub, v.t, v.startCal, h);
    if (!x) return null;
    let z = 0;
    for (let i = 0; i < POOL_FEATURES; i += 1) z += beta[i]! * x[i]!;
    return last(v.series) * Math.exp(z);
  },
};

/** Candidate methods in report order. The ensemble is assembled by the evaluation from members chosen on the development period. */
export const BASE_METHODS: readonly Method[] = [naiveMethod, seasonalNaiveMethod, f2mEstimateMethod, f2mOutlookMethod, seasonalIndexNaiveMethod, etsMethod, pooledMethod];

export const ENSEMBLE_PLAIN =
  'The median of the three methods that did best on the development period (pooled over crops and horizons, wholesale national series), chosen before the held-out months were scored.';
