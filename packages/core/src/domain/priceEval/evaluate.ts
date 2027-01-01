import { directionCounts, type DirectionCounts } from '../priceBacktest';
import { BASE_METHODS, f2mEstimateAt, type Method, type MethodId, type OriginView, type PanelView } from './methods';
import { binomialTwoSided, dieboldMariano, geometricMean, holm, mean, median, wilson, type DmResult } from './stats';
import { observedCount, qualityScreen, type Panel, type PriceType, type QualityScreen } from './wfpData';

/**
 * The evaluation protocol (docs/research/price-forecast-evaluation.md), fixed in code before any held-out month was
 * scored:
 *
 * - Rolling origin, expanding window: at each origin month a method sees only that month and earlier (typed-array
 *   views cut at the origin), forecasts 1, 2 and 3 months ahead, and is compared with what happened.
 * - Held-out period: forecasts whose TARGET month falls in the last HOLDOUT_MONTHS months of the file. Nothing is
 *   chosen on them: the data-quality screen, the ensemble's members and each crop's candidate for the product are
 *   decided on the development period (every earlier target month) only.
 * - Series: the national monthly median and each market with enough history, per WFP commodity and unit;
 *   wholesale is the primary run, retail the robustness check. Panels that fail the quality screen (unit breaks)
 *   are scored and reported but kept out of pooled results, the ranking and adoption.
 * - Metrics: MAPE and median APE (levels); MASE on the log scale (|ln(forecast/actual)| over the in-sample mean
 *   |monthly log change| at the origin, so inflation does not inflate the scale); relative MASE (method over naive
 *   on the same origins); share of origins won; direction on moves above 4%; 80% interval coverage; and the
 *   Diebold-Mariano test (Harvey-Leybourne-Newbold correction) of each method against naive on that scaled error.
 * - Adoption: per crop and horizon 1 and 2 (what the product shows), the candidate with the lowest development
 *   relative MASE (below 1) is tested once on the held-out months; pooled, the best single method and the
 *   ensemble are tested across crops. A test passes with at least ADOPT_MIN_ORIGINS held-out origins, a lower
 *   mean loss than naive and p < 0.05. Holm-adjusted p-values over this family are reported beside the raw ones.
 */

export interface EvalOptions {
  horizons: number[];
  /** The held-out window: targets in the last this many months of the file. */
  holdoutMonths: number;
  /** A series is forecast from an origin only once it has this many observed months. */
  minTrainObs: number;
  /** A market joins the per-market run with this many observed months before the held-out window... */
  marketMinDev: number;
  /** ...and this many inside it. */
  marketMinHoldout: number;
  /** A national series needs this many observed months before the held-out window. */
  nationalMinDev: number;
  /** Nominal level of the empirical interval. */
  intervalLevel: number;
  /** An interval is built only from at least this many earlier out-of-sample errors whose outcome was known at the origin. */
  intervalMinErrors: number;
  /** A "move" for direction scoring is a change of more than this fraction (the product's MOVE). */
  moveBand: number;
  /** Development runs only: no held-out number is computed or written. */
  devOnly: boolean;
}

export const DEFAULT_OPTIONS: EvalOptions = {
  horizons: [1, 2, 3],
  holdoutMonths: 12,
  minTrainObs: 24,
  marketMinDev: 30,
  marketMinHoldout: 6,
  nationalMinDev: 30,
  intervalLevel: 0.8,
  intervalMinErrors: 10,
  moveBand: 0.04,
  devOnly: false,
};

/** Horizons the product shows (next month, two months): only these enter the adoption family. */
export const PRODUCT_HORIZONS = [1, 2] as const;
export const ADOPT_MIN_ORIGINS = 10;
export const ADOPT_P = 0.05;
/** Development cells with fewer common origins than this do not count toward a method's rank. */
export const RANK_MIN_ORIGINS = 6;
export const ENSEMBLE_SIZE = 3;

export type Period = 'dev' | 'holdout';

export interface SeriesSpec {
  id: string;
  panel: Panel;
  level: 'national' | 'market';
  market: string | null;
  regionCode: string | null;
  values: Float64Array;
  devObs: number;
  holdoutObs: number;
  /** The panel failed the quality screen. */
  flagged: boolean;
}

export interface HorizonRecords {
  h: number;
  /** Origin positions in the panel. */
  t: number[];
  /** Target month index (absolute). */
  target: number[];
  last: number[];
  actual: number[];
  /** In-sample mean absolute one-month log change at the origin (the MASE scale). */
  scale: number[];
  f: Partial<Record<MethodId, number[]>>;
  lo: Partial<Record<MethodId, number[]>>;
  hi: Partial<Record<MethodId, number[]>>;
  /** The product's stated fair band at the origin (F2M estimate's low and high). */
  bandLow: number[];
  bandHigh: number[];
}

export interface SeriesRecords {
  id: string;
  panelKey: string;
  crop: string;
  commodity: string;
  unit: string;
  pricetype: PriceType;
  level: 'national' | 'market';
  market: string | null;
  regionCode: string | null;
  devObs: number;
  holdoutObs: number;
  flagged: boolean;
  byH: HorizonRecords[];
}

/** The series to evaluate in a set of panels, by the pre-registered history rules. */
export function seriesFor(panels: Panel[], holdoutStart: number, opts: EvalOptions, flagged: ReadonlySet<string> = new Set()): SeriesSpec[] {
  const out: SeriesSpec[] = [];
  for (const p of panels) {
    const split = holdoutStart - p.start; // first held-out position
    const counts = (v: Float64Array) => ({ devObs: observedCount(v, 0, split - 1), holdoutObs: observedCount(v, split, p.length - 1) });
    const bad = flagged.has(p.key);
    const nat = counts(p.national);
    if (nat.devObs >= opts.nationalMinDev) out.push({ id: `${p.key}|national`, panel: p, level: 'national', market: null, regionCode: null, values: p.national, flagged: bad, ...nat });
    for (const m of p.markets) {
      const c = counts(m.values);
      if (c.devObs >= opts.marketMinDev && c.holdoutObs >= opts.marketMinHoldout) {
        out.push({ id: `${p.key}|${m.market}`, panel: p, level: 'market', market: m.market, regionCode: m.regionCode, values: m.values, flagged: bad, ...c });
      }
    }
  }
  return out;
}

const push = (o: Partial<Record<MethodId, number[]>>, id: MethodId, v: number) => (o[id] ??= []).push(v);
const clean = (x: number | null): number => (x !== null && Number.isFinite(x) && x > 0 ? x : NaN);

/** Walk every origin of one panel and record each method's forecasts for each of its series. */
export function runPanel(panel: Panel, specs: SeriesSpec[], methods: readonly Method[], opts: EvalOptions, cache: Map<string, unknown>): SeriesRecords[] {
  const recs: SeriesRecords[] = specs.map((s) => ({
    id: s.id,
    panelKey: panel.key,
    crop: panel.crop,
    commodity: panel.commodity,
    unit: panel.unit,
    pricetype: panel.pricetype,
    level: s.level,
    market: s.market,
    regionCode: s.regionCode,
    devObs: s.devObs,
    holdoutObs: s.holdoutObs,
    flagged: s.flagged,
    byH: opts.horizons.map((h) => ({ h, t: [], target: [], last: [], actual: [], scale: [], f: {}, lo: {}, hi: {}, bandLow: [], bandHigh: [] })),
  }));
  const obs = new Int32Array(specs.length);
  const scaleSum = new Float64Array(specs.length);
  const scaleN = new Int32Array(specs.length);
  let rowEnd = 0;
  const startCal = panel.start % 12;
  for (let t = 0; t < panel.length - 1; t += 1) {
    while (rowEnd < panel.rows.length && panel.rows[rowEnd]!.i <= t) rowEnd += 1;
    let view: PanelView | null = null;
    specs.forEach((s, k) => {
      const v = s.values;
      const now = v[t]!;
      if (!Number.isNaN(now)) obs[k] = obs[k]! + 1;
      if (t > 0 && !Number.isNaN(now) && !Number.isNaN(v[t - 1]!)) {
        scaleSum[k] = scaleSum[k]! + Math.abs(Math.log(now / v[t - 1]!));
        scaleN[k] = scaleN[k]! + 1;
      }
      if (Number.isNaN(now) || obs[k]! < opts.minTrainObs || scaleN[k] === 0 || !(scaleSum[k]! > 0)) return;
      const targets = opts.horizons.filter((h) => t + h < panel.length && !Number.isNaN(v[t + h]!));
      if (targets.length === 0) return;
      view ??= {
        key: panel.key,
        start: panel.start,
        markets: panel.markets.map((m) => ({ market: m.market, regionCode: m.regionCode, values: m.values.subarray(0, t + 1) })),
        national: panel.national.subarray(0, t + 1),
        hub: panel.hub.subarray(0, t + 1),
        rows: panel.rows.slice(0, rowEnd),
      };
      const ov: OriginView = { panel: view, series: v.subarray(0, t + 1), t, startCal, level: s.level, market: s.market, regionCode: s.regionCode, seriesId: s.id, cache };
      const band = f2mEstimateAt(ov);
      const scale = scaleSum[k]! / scaleN[k]!;
      for (const h of targets) {
        const acc = recs[k]!.byH[opts.horizons.indexOf(h)]!;
        acc.t.push(t);
        acc.target.push(panel.start + t + h);
        acc.last.push(now);
        acc.actual.push(v[t + h]!);
        acc.scale.push(scale);
        acc.bandLow.push(band ? band.low : NaN);
        acc.bandHigh.push(band ? band.high : NaN);
        for (const m of methods) push(acc.f, m.id, clean(m.forecast(ov, h)));
      }
    });
  }
  return recs;
}

/** Fill in the ensemble: the median of the members' forecasts where at least two of them spoke. */
export function addEnsemble(recs: SeriesRecords[], members: readonly MethodId[]): void {
  for (const r of recs) {
    for (const acc of r.byH) {
      acc.f.ensemble = acc.t.map((_, i) => {
        const vals = members.map((m) => acc.f[m]?.[i] ?? NaN).filter((x) => Number.isFinite(x));
        return vals.length >= 2 ? median(vals) : NaN;
      });
    }
  }
}

/**
 * Empirical intervals: at each origin, the 10th and 90th percentile (for 80%) of the method's own earlier log
 * errors on this series and horizon, counting only errors whose target month was already known at the origin.
 */
export function addIntervals(recs: SeriesRecords[], level: number, minErrors: number): void {
  const qLo = (1 - level) / 2;
  const qHi = (1 + level) / 2;
  for (const r of recs) {
    for (const acc of r.byH) {
      for (const id of Object.keys(acc.f) as MethodId[]) {
        const f = acc.f[id]!;
        const lo: number[] = [];
        const hi: number[] = [];
        const sorted: number[] = [];
        let ptr = 0;
        for (let k = 0; k < acc.t.length; k += 1) {
          while (ptr < k && acc.t[ptr]! + acc.h <= acc.t[k]!) {
            if (Number.isFinite(f[ptr]!)) {
              const e = Math.log(acc.actual[ptr]! / f[ptr]!);
              let pos = sorted.length;
              while (pos > 0 && sorted[pos - 1]! > e) pos -= 1;
              sorted.splice(pos, 0, e);
            }
            ptr += 1;
          }
          if (Number.isFinite(f[k]!) && sorted.length >= minErrors) {
            lo.push(f[k]! * Math.exp(sortedQuantile(sorted, qLo)));
            hi.push(f[k]! * Math.exp(sortedQuantile(sorted, qHi)));
          } else {
            lo.push(NaN);
            hi.push(NaN);
          }
        }
        acc.lo[id] = lo;
        acc.hi[id] = hi;
      }
    }
  }
}

function sortedQuantile(s: number[], q: number): number {
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

// ── Scoring ─────────────────────────────────────────────────────────────────

export interface CellMetrics {
  seriesId: string;
  method: MethodId;
  h: number;
  period: Period;
  /** Origins where the method (and naive) forecast. */
  n: number;
  mape: number | null;
  mdape: number | null;
  mase: number | null;
  naive: { mape: number | null; mdape: number | null; mase: number | null };
  /** Method MASE over naive MASE, same origins: under 1, the method erred less. */
  relMase: number | null;
  /** Share of origins where the method's error was strictly smaller than naive's. */
  winShare: number | null;
  direction: DirectionCounts;
  /** Two-sided binomial p of right against wrong among the moves the method called. */
  directionP: number | null;
  coverage: { n: number; covered: number; rate: number | null; low: number | null; high: number | null };
  dm: DmResult | null;
}

/** Indices of one horizon's origins in a period. */
export function periodIndex(acc: HorizonRecords, period: Period, holdoutStart: number): number[] {
  const out: number[] = [];
  acc.target.forEach((m, i) => {
    if ((m >= holdoutStart) === (period === 'holdout')) out.push(i);
  });
  return out;
}

/** Absolute scaled error on the log scale: |ln(forecast / actual)| over the in-sample mean |monthly log change|. */
export const ase = (acc: HorizonRecords, f: number[], i: number): number => Math.abs(Math.log(f[i]! / acc.actual[i]!)) / acc.scale[i]!;

export function cellMetrics(rec: SeriesRecords, acc: HorizonRecords, method: MethodId, period: Period, holdoutStart: number, moveBand: number): CellMetrics {
  const f = acc.f[method]!;
  const nf = acc.f.naive!;
  const idx = periodIndex(acc, period, holdoutStart).filter((i) => Number.isFinite(f[i]!) && Number.isFinite(nf[i]!));
  const n = idx.length;
  const apes = idx.map((i) => Math.abs(f[i]! - acc.actual[i]!) / acc.actual[i]!);
  const napes = idx.map((i) => Math.abs(nf[i]! - acc.actual[i]!) / acc.actual[i]!);
  const mase = mean(idx.map((i) => ase(acc, f, i)));
  const nmase = mean(idx.map((i) => ase(acc, nf, i)));
  const wins = idx.filter((i) => Math.abs(f[i]! - acc.actual[i]!) < Math.abs(nf[i]! - acc.actual[i]!)).length;
  const direction = directionCounts(
    idx.map((i) => ({ origin: acc.t[i]!, last: acc.last[i]!, forecast: f[i]!, actual: acc.actual[i]! })),
    moveBand,
  );
  const called = direction.right + direction.wrong;
  const cov = idx.filter((i) => Number.isFinite(acc.lo[method]?.[i] ?? NaN));
  const covered = cov.filter((i) => acc.actual[i]! >= acc.lo[method]![i]! && acc.actual[i]! <= acc.hi[method]![i]!).length;
  const w = wilson(covered, cov.length);
  const nn = (x: number) => (n === 0 || !Number.isFinite(x) ? null : x);
  return {
    seriesId: rec.id,
    method,
    h: acc.h,
    period,
    n,
    mape: nn(mean(apes)),
    mdape: nn(median(apes)),
    mase: nn(mase),
    naive: { mape: nn(mean(napes)), mdape: nn(median(napes)), mase: nn(nmase) },
    relMase: nn(nmase > 0 ? mase / nmase : NaN),
    winShare: nn(wins / n),
    direction,
    directionP: called > 0 ? binomialTwoSided(direction.right, called) : null,
    coverage: { n: cov.length, covered, rate: cov.length ? covered / cov.length : null, low: w?.low ?? null, high: w?.high ?? null },
    dm: method === 'naive' ? null : dieboldMariano(idx.map((i) => ase(acc, f, i) - ase(acc, nf, i)), acc.h),
  };
}

export interface PooledMetrics {
  scope: string;
  method: MethodId;
  h: number;
  period: Period;
  series: number;
  n: number;
  /** Geometric mean over series of relative MASE. */
  relMase: number | null;
  mase: number | null;
  naiveMase: number | null;
  mdape: number | null;
  naiveMdape: number | null;
  winShare: number | null;
  direction: { right: number; moves: number; wrong: number; missed: number };
  coverage: { n: number; covered: number; rate: number | null };
  /** Panel Diebold-Mariano: the cross-series mean loss differential per target month, tested as one series. */
  dm: DmResult | null;
}

/** Pool a set of series for one method, horizon and period. */
export function pooledMetrics(scope: string, recs: SeriesRecords[], method: MethodId, h: number, period: Period, holdoutStart: number, moveBand: number): PooledMetrics {
  const cells: CellMetrics[] = [];
  const byMonth = new Map<number, number[]>();
  const aseM: number[] = [];
  const aseN: number[] = [];
  const apeM: number[] = [];
  const apeN: number[] = [];
  let wins = 0;
  for (const r of recs) {
    const acc = r.byH.find((a) => a.h === h);
    if (!acc || !acc.f[method]) continue;
    const c = cellMetrics(r, acc, method, period, holdoutStart, moveBand);
    if (c.n === 0) continue;
    cells.push(c);
    const f = acc.f[method]!;
    const nf = acc.f.naive!;
    for (const i of periodIndex(acc, period, holdoutStart)) {
      if (!Number.isFinite(f[i]!) || !Number.isFinite(nf[i]!)) continue;
      const a = ase(acc, f, i);
      const b = ase(acc, nf, i);
      aseM.push(a);
      aseN.push(b);
      apeM.push(Math.abs(f[i]! - acc.actual[i]!) / acc.actual[i]!);
      apeN.push(Math.abs(nf[i]! - acc.actual[i]!) / acc.actual[i]!);
      if (Math.abs(f[i]! - acc.actual[i]!) < Math.abs(nf[i]! - acc.actual[i]!)) wins += 1;
      const slot = byMonth.get(acc.target[i]!) ?? [];
      slot.push(a - b);
      byMonth.set(acc.target[i]!, slot);
    }
  }
  const n = aseM.length;
  const months = [...byMonth.keys()].sort((a, b) => a - b);
  const dir = cells.reduce((s, c) => ({ right: s.right + c.direction.right, moves: s.moves + c.direction.moves, wrong: s.wrong + c.direction.wrong, missed: s.missed + c.direction.missed }), { right: 0, moves: 0, wrong: 0, missed: 0 });
  const cov = cells.reduce((s, c) => ({ n: s.n + c.coverage.n, covered: s.covered + c.coverage.covered }), { n: 0, covered: 0 });
  const rel = cells.length ? geometricMean(cells.map((c) => c.relMase ?? NaN)) : NaN;
  return {
    scope,
    method,
    h,
    period,
    series: cells.length,
    n,
    relMase: Number.isFinite(rel) ? rel : null,
    mase: n ? mean(aseM) : null,
    naiveMase: n ? mean(aseN) : null,
    mdape: n ? median(apeM) : null,
    naiveMdape: n ? median(apeN) : null,
    winShare: n ? wins / n : null,
    direction: dir,
    coverage: { ...cov, rate: cov.n ? cov.covered / cov.n : null },
    dm: method === 'naive' ? null : dieboldMariano(months.map((m) => mean(byMonth.get(m)!)), h),
  };
}

// ── Ranking and adoption ────────────────────────────────────────────────────

export interface DevScore {
  method: MethodId;
  /** Geometric mean over (series, horizon) cells of relative MASE, a silent method scored as naive. */
  score: number;
  cells: number;
  /** Cells where the method itself forecast at least once. */
  spoke: number;
}

/**
 * Rank methods on the development period, over the given series and every horizon. Where a method did not
 * forecast, it is scored as if it had said "same as last month", so a method that rarely speaks cannot win by
 * choosing easy months.
 */
export function devScores(recs: SeriesRecords[], methods: readonly MethodId[], holdoutStart: number): DevScore[] {
  return methods
    .filter((m) => m !== 'naive')
    .map((method) => {
      const ratios: number[] = [];
      let spoke = 0;
      for (const r of recs) {
        for (const acc of r.byH) {
          const f = acc.f[method];
          const nf = acc.f.naive!;
          if (!f) continue;
          const idx = periodIndex(acc, 'dev', holdoutStart).filter((i) => Number.isFinite(nf[i]!));
          if (idx.length < RANK_MIN_ORIGINS) continue;
          if (idx.some((i) => Number.isFinite(f[i]!))) spoke += 1;
          const m = mean(idx.map((i) => ase(acc, Number.isFinite(f[i]!) ? f : nf, i)));
          const b = mean(idx.map((i) => ase(acc, nf, i)));
          if (b > 0) ratios.push(m / b);
        }
      }
      return { method, score: geometricMean(ratios), cells: ratios.length, spoke };
    })
    .sort((a, b) => a.score - b.score || a.method.localeCompare(b.method));
}

export interface AdoptionTest {
  kind: 'crop' | 'pooled';
  crop: string | null;
  seriesId: string | null;
  h: number;
  method: MethodId | null;
  /** Why no test was run (no development candidate beat naive, too few origins). */
  skipped: string | null;
  devRelMase: number | null;
  devN: number;
  holdout: { n: number; relMase: number | null; mase: number | null; naiveMase: number | null; mdape: number | null; naiveMdape: number | null; coverage: number | null; coverageN: number; dm: DmResult | null } | null;
  /** Holm-adjusted over every test that ran in the family. */
  pHolm: number | null;
  passes: boolean;
}

/** The series that speaks for a crop in the adoption tests: its unflagged wholesale national series with held-out data and the most kept market-months. */
export function primarySeries(recs: SeriesRecords[], panels: Panel[]): Map<string, SeriesRecords> {
  const rows = new Map(panels.map((p) => [p.key, p.rows.length]));
  const out = new Map<string, SeriesRecords>();
  for (const r of recs) {
    if (r.level !== 'national' || r.flagged || r.holdoutObs < 1) continue;
    const have = out.get(r.crop);
    if (!have || (rows.get(r.panelKey) ?? 0) > (rows.get(have.panelKey) ?? 0)) out.set(r.crop, r);
  }
  return new Map([...out.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function adoptionTests(nationalRecs: SeriesRecords[], panels: Panel[], candidates: readonly MethodId[], pooledCandidates: readonly MethodId[], holdoutStart: number, moveBand: number): AdoptionTest[] {
  const tests: AdoptionTest[] = [];
  const primaries = primarySeries(nationalRecs, panels);
  for (const [crop, rec] of primaries) {
    for (const h of PRODUCT_HORIZONS) {
      const acc = rec.byH.find((a) => a.h === h);
      let best: { method: MethodId; rel: number; n: number } | null = null;
      for (const m of candidates) {
        if (m === 'naive' || !acc?.f[m]) continue;
        const c = cellMetrics(rec, acc, m, 'dev', holdoutStart, moveBand);
        if (c.n < RANK_MIN_ORIGINS || c.relMase === null) continue;
        if (!best || c.relMase < best.rel) best = { method: m, rel: c.relMase, n: c.n };
      }
      if (!acc || !best || best.rel >= 1) {
        tests.push({ kind: 'crop', crop, seriesId: rec.id, h, method: best?.method ?? null, skipped: 'no candidate beat naive on the development period', devRelMase: best?.rel ?? null, devN: best?.n ?? 0, holdout: null, pHolm: null, passes: false });
        continue;
      }
      const c = cellMetrics(rec, acc, best.method, 'holdout', holdoutStart, moveBand);
      tests.push({
        kind: 'crop',
        crop,
        seriesId: rec.id,
        h,
        method: best.method,
        skipped: c.n < ADOPT_MIN_ORIGINS ? `only ${c.n} held-out origins (needs ${ADOPT_MIN_ORIGINS})` : null,
        devRelMase: best.rel,
        devN: best.n,
        holdout: { n: c.n, relMase: c.relMase, mase: c.mase, naiveMase: c.naive.mase, mdape: c.mdape, naiveMdape: c.naive.mdape, coverage: c.coverage.rate, coverageN: c.coverage.n, dm: c.dm },
        pHolm: null,
        passes: false,
      });
    }
  }
  for (const m of pooledCandidates) {
    for (const h of PRODUCT_HORIZONS) {
      const p = pooledMetrics('primary national series', [...primaries.values()], m, h, 'holdout', holdoutStart, moveBand);
      const dev = pooledMetrics('primary national series', [...primaries.values()], m, h, 'dev', holdoutStart, moveBand);
      tests.push({
        kind: 'pooled',
        crop: null,
        seriesId: null,
        h,
        method: m,
        skipped: p.dm === null || p.dm.n < ADOPT_MIN_ORIGINS ? `only ${p.dm?.n ?? 0} held-out months (needs ${ADOPT_MIN_ORIGINS})` : null,
        devRelMase: dev.relMase,
        devN: dev.n,
        holdout: { n: p.n, relMase: p.relMase, mase: p.mase, naiveMase: p.naiveMase, mdape: p.mdape, naiveMdape: p.naiveMdape, coverage: p.coverage.rate, coverageN: p.coverage.n, dm: p.dm },
        pHolm: null,
        passes: false,
      });
    }
  }
  const ran = tests.map((t) => (t.skipped === null && t.holdout?.dm ? t.holdout.dm.p : NaN));
  const adj = holm(ran);
  tests.forEach((t, i) => {
    t.pHolm = Number.isFinite(adj[i]!) ? adj[i]! : null;
    const dm = t.holdout?.dm;
    t.passes = t.skipped === null && !!dm && dm.meanDiff < 0 && dm.p < ADOPT_P;
  });
  return tests;
}

// ── The whole run ───────────────────────────────────────────────────────────

export interface RunResult {
  pricetype: PriceType;
  holdoutStart: number;
  methods: MethodId[];
  ensembleMembers: MethodId[];
  devRanking: DevScore[];
  screen: QualityScreen[];
  series: SeriesRecords[];
  cells: CellMetrics[];
  /** Over unflagged series only. */
  pooled: PooledMetrics[];
  /** Per crop, its unflagged market series pooled (panel DM across the crop's markets). */
  cropMarketPanels: PooledMetrics[];
}

/**
 * Evaluate one price type. `ensembleMembers` fixes the ensemble (the retail robustness run reuses the members the
 * wholesale run chose); without it they are chosen here, on this run's unflagged national series, development
 * period only.
 */
export function evaluatePanels(panels: Panel[], holdoutStart: number, opts: EvalOptions, ensembleMembers?: MethodId[]): RunResult {
  const cache = new Map<string, unknown>();
  const screen = qualityScreen(panels, holdoutStart);
  const flagged = new Set(screen.filter((s) => s.flagged).map((s) => s.key));
  const specs = seriesFor(panels, holdoutStart, opts, flagged);
  const series: SeriesRecords[] = [];
  for (const p of panels) {
    const mine = specs.filter((s) => s.panel === p);
    if (mine.length) series.push(...runPanel(p, mine, BASE_METHODS, opts, cache));
  }
  const baseIds = BASE_METHODS.map((m) => m.id);
  const trusted = series.filter((s) => !s.flagged);
  const national = trusted.filter((s) => s.level === 'national');
  const devRanking = devScores(national, baseIds, holdoutStart);
  const members = ensembleMembers ?? devRanking.slice(0, ENSEMBLE_SIZE).map((d) => d.method);
  addEnsemble(series, members);
  const methods: MethodId[] = [...baseIds, 'ensemble'];
  addIntervals(series, opts.intervalLevel, opts.intervalMinErrors);

  const periods: Period[] = opts.devOnly ? ['dev'] : ['dev', 'holdout'];
  const cells: CellMetrics[] = [];
  for (const r of series) for (const acc of r.byH) for (const m of methods) for (const period of periods) cells.push(cellMetrics(r, acc, m, period, holdoutStart, opts.moveBand));
  const pooled: PooledMetrics[] = [];
  const cropMarketPanels: PooledMetrics[] = [];
  const markets = trusted.filter((s) => s.level === 'market');
  const crops = [...new Set(markets.map((s) => s.crop))].sort();
  for (const m of methods) {
    for (const h of opts.horizons) {
      for (const period of periods) {
        pooled.push(pooledMetrics('national', national, m, h, period, holdoutStart, opts.moveBand));
        pooled.push(pooledMetrics('market', markets, m, h, period, holdoutStart, opts.moveBand));
        for (const crop of crops) cropMarketPanels.push(pooledMetrics(crop, markets.filter((s) => s.crop === crop), m, h, period, holdoutStart, opts.moveBand));
      }
    }
  }
  return { pricetype: panels[0]?.pricetype ?? 'Wholesale', holdoutStart, methods, ensembleMembers: members, devRanking, screen, series, cells, pooled, cropMarketPanels };
}
