import { and, asc, eq, isNull, lte } from 'drizzle-orm';
import { db } from '../db/client';
import { forecastLog, priceObservations, type ForecastKind, type ForecastLogRow } from '../db/schema';
import { estimatePrice, outlookFrom } from './priceIntel';
import { listCommodities } from './registries';

/**
 * How good is the price guide on months it has not seen? For each recent month of official (WFP)
 * history, the estimate and the seasonal hint are worked out using only what was known before that
 * month, then compared with what the month turned out to be. The yardstick is the laziest guess
 * there is, "same as last month": a model that cannot beat it is not adding anything.
 */
export interface CropBacktest {
  commodityCode: string;
  months: number;
  /** Median of |estimate − actual| / actual, over the months tested. */
  estimateError: number;
  /** The same for "last month's price". */
  lastMonthError: number;
  /** Share of months whose price fell inside the "fair" band shown to people. */
  insideBand: number;
  /** The same error for last month moved by the usual seasonal change; null without four years of history. */
  seasonalError: number | null;
  /** Of months that moved more than 4%, how often the seasonal hint pointed the right way. */
  seasonalDirection: { right: number; moves: number } | null;
}

const MOVE = 0.04;
const MIN_MARKETS = 2;

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const monthStart = (ms: number) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};

export async function backtestPrices(opts: { months?: number } = {}): Promise<CropBacktest[]> {
  const wanted = opts.months ?? 12;
  const results: CropBacktest[] = [];
  for (const commodity of listCommodities()) {
    const rows = await db
      .select()
      .from(priceObservations)
      .where(and(eq(priceObservations.commodityId, commodity.id), eq(priceObservations.dataset, 'wfp')))
      .orderBy(asc(priceObservations.observedAt));
    const byMonth = new Map<number, number[]>();
    for (const r of rows) byMonth.set(monthStart(r.observedAt), [...(byMonth.get(monthStart(r.observedAt)) ?? []), r.pricePerKg]);
    // A month with one market is that market's price, not the crop's.
    const months = [...byMonth.entries()].filter(([, v]) => v.length >= MIN_MARKETS).map(([m, v]) => [m, median(v)] as const);

    const estimate: number[] = [];
    const naive: number[] = [];
    const seasonal: number[] = [];
    let inside = 0;
    let right = 0;
    let moves = 0;
    for (let i = Math.max(1, months.length - wanted); i < months.length; i += 1) {
      const [start, actual] = months[i]!;
      const [previousStart, previous] = months[i - 1]!;
      // Only a month that directly follows another: across a gap "last month" means nothing.
      if (monthStart(start - 1) !== previousStart) continue;
      const asOf = start - 1;
      const guess = await estimatePrice(commodity.id, { now: asOf });
      if (!guess) continue;
      estimate.push(Math.abs(guess.pricePerKg - actual) / actual);
      naive.push(Math.abs(previous - actual) / actual);
      if (actual >= guess.lowPerKg && actual <= guess.highPerKg) inside += 1;
      const outlook = outlookFrom(rows.filter((r) => r.observedAt <= asOf), asOf);
      if (outlook) {
        seasonal.push(Math.abs(previous * (1 + outlook.nextMonth) - actual) / actual);
        const change = actual / previous - 1;
        if (Math.abs(change) > MOVE) {
          moves += 1;
          if (Math.sign(outlook.nextMonth) === Math.sign(change)) right += 1;
        }
      }
    }
    if (estimate.length === 0) continue;
    results.push({
      commodityCode: commodity.code,
      months: estimate.length,
      estimateError: median(estimate),
      lastMonthError: median(naive),
      insideBand: inside / estimate.length,
      seasonalError: seasonal.length ? median(seasonal) : null,
      seasonalDirection: seasonal.length ? { right, moves } : null,
    });
  }
  return results;
}

// ── Rolling-origin harness (docs/plans/intelligence.md, section 5) ──────────
//
// Pure functions: a series in, scores out. The harness walks an origin through the series; at each origin
// it hands only the past to a method, asks for a forecast `horizon` steps ahead, and compares it with
// what happened. Every method is scored against three baselines that need no model: naive ("same as the
// last value"), seasonal naive ("same as a year ago") and the trailing mean. A forecast that does not
// beat them is not shown (the gate below).

/** JUDGMENT, tune by backtest. What a forward move must show before it may be published (plan section 5.2). */
export const SKILL_GATE = {
  minOrigins: 24,
  /** The method's median error must be at least this fraction below the baseline's... */
  minImprovement: 0.1,
  /** ...and it must win in at least this share of origins. */
  minWinShare: 0.6,
  /** An 80% interval is credible only if it held between these shares of the time. */
  coverageLow: 0.7,
  coverageHigh: 0.9,
} as const;

/** A method looks at the past only and says what the value will be `horizon` steps after the last one. Null = no forecast. */
export type ForecastMethod = (past: number[], horizon: number) => number | null;

export const naive: ForecastMethod = (past) => (past.length > 0 ? past[past.length - 1]! : null);

/** The value one season before the target: past[n + h - 1 - period]. Null without a full season of history. */
export function seasonalNaive(period = 12): ForecastMethod {
  return (past, horizon) => {
    const i = past.length + horizon - 1 - period;
    return i >= 0 && i < past.length ? past[i]! : null;
  };
}

/** The mean of the last `k` values. */
export function trailingMean(k = 3): ForecastMethod {
  return (past) => (past.length < k ? null : past.slice(-k).reduce((s, v) => s + v, 0) / k);
}

export interface OriginResult {
  /** Index of the last value the method saw. */
  origin: number;
  /** Steps from the origin to the value forecast: its outcome is known only at origin + horizon. Read as 1 when absent. */
  horizon?: number;
  /** The value at the origin: where "up" and "down" are measured from. */
  last: number;
  forecast: number;
  actual: number;
}

/**
 * Walk the origin through `series`, from `minTrain` values onward, forecasting `horizon` steps ahead each
 * time (stepping `step` values between origins). Origins whose forecast is null, or whose target lies
 * beyond the series, are skipped.
 */
export function rollingOrigin(series: number[], method: ForecastMethod, opts: { horizon?: number; minTrain?: number; step?: number } = {}): OriginResult[] {
  const horizon = opts.horizon ?? 1;
  const minTrain = opts.minTrain ?? 3;
  const step = opts.step ?? 1;
  const out: OriginResult[] = [];
  for (let n = minTrain; n + horizon <= series.length; n += step) {
    const past = series.slice(0, n);
    const forecast = method(past, horizon);
    if (forecast === null || !Number.isFinite(forecast)) continue;
    out.push({ origin: n - 1, horizon, last: past[n - 1]!, forecast, actual: series[n - 1 + horizon]! });
  }
  return out;
}

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

/** Median of |forecast - actual| / actual: the error in the units people think in. Null with no origins. */
export function medianPercentError(results: OriginResult[]): number | null {
  const errs = results.filter((r) => r.actual !== 0).map((r) => Math.abs(r.forecast - r.actual) / Math.abs(r.actual));
  return errs.length === 0 ? null : median(errs);
}

/**
 * Mean absolute scaled error: the method's mean absolute error over the mean absolute error of the
 * (seasonal) naive step on the training series. Under 1 beats naive on average. Null when it cannot be
 * scaled (too short a series, or a flat one with no naive error).
 */
export function mase(results: OriginResult[], train: number[], season = 1): number | null {
  if (results.length === 0 || train.length <= season) return null;
  const naiveErr = mean(train.slice(season).map((v, i) => Math.abs(v - train[i]!)));
  if (!(naiveErr > 0)) return null;
  return mean(results.map((r) => Math.abs(r.forecast - r.actual))) / naiveErr;
}

export interface DirectionCounts {
  /** Origins where the actual value moved more than `band` (as a fraction) from the last one. */
  moves: number;
  right: number;
  wrong: number;
  /** Origins where the forecast itself said "little change" (within the band) while the actual moved. */
  missed: number;
  /** Origins where nothing moved: not counted as moves. */
  flat: number;
}

/** How often the forecast pointed the right way, among origins that really moved. */
export function directionCounts(results: OriginResult[], band = MOVE): DirectionCounts {
  const out: DirectionCounts = { moves: 0, right: 0, wrong: 0, missed: 0, flat: 0 };
  for (const r of results) {
    const actualMove = r.actual / r.last - 1;
    if (Math.abs(actualMove) <= band) {
      out.flat += 1;
      continue;
    }
    out.moves += 1;
    const forecastMove = r.forecast / r.last - 1;
    if (Math.abs(forecastMove) <= band) out.missed += 1;
    else if (Math.sign(forecastMove) === Math.sign(actualMove)) out.right += 1;
    else out.wrong += 1;
  }
  return out;
}

/** How often the actual value fell inside the stated interval. */
export function intervalCoverage(items: Array<{ low: number; high: number; actual: number }>): { n: number; covered: number; rate: number | null } {
  const covered = items.filter((i) => i.actual >= i.low && i.actual <= i.high).length;
  return { n: items.length, covered, rate: items.length === 0 ? null : covered / items.length };
}

export interface SkillReport {
  nOrigins: number;
  /** Median percent error of the method and of each baseline over the same origins. */
  errMethod: number | null;
  baselines: Record<'naive' | 'seasonalNaive' | 'trailingMean', { err: number | null; nOrigins: number }>;
  /** MASE against the one-step naive error of the training part of the series. */
  mase: number | null;
  direction: DirectionCounts;
  /** Share of origins where the method's error was lower than naive's. */
  winShareVsNaive: number | null;
  /** Whether the method clears SKILL_GATE against the best baseline. */
  beatsBaseline: boolean;
}

/**
 * Score a method on a series against the three baselines, over origins where all four have a forecast
 * (so they are compared on the same months). `beatsBaseline` applies SKILL_GATE to the best baseline.
 */
export function scoreMethod(series: number[], method: ForecastMethod, opts: { horizon?: number; minTrain?: number; season?: number } = {}): SkillReport {
  const horizon = opts.horizon ?? 1;
  const season = opts.season ?? 12;
  const minTrain = opts.minTrain ?? 3;
  const methods = { method, naive, seasonalNaive: seasonalNaive(season), trailingMean: trailingMean(3) };
  const runs = Object.fromEntries(Object.entries(methods).map(([k, m]) => [k, rollingOrigin(series, m, { horizon, minTrain })])) as Record<keyof typeof methods, OriginResult[]>;
  const common = new Set(runs.method.map((r) => r.origin));
  for (const k of ['naive', 'seasonalNaive', 'trailingMean'] as const) {
    const have = new Set(runs[k].map((r) => r.origin));
    for (const o of [...common]) if (!have.has(o)) common.delete(o);
  }
  const only = (rs: OriginResult[]) => rs.filter((r) => common.has(r.origin));
  const m = only(runs.method);
  const base = {
    naive: { err: medianPercentError(only(runs.naive)), nOrigins: only(runs.naive).length },
    seasonalNaive: { err: medianPercentError(only(runs.seasonalNaive)), nOrigins: only(runs.seasonalNaive).length },
    trailingMean: { err: medianPercentError(only(runs.trailingMean)), nOrigins: only(runs.trailingMean).length },
  };
  const errMethod = medianPercentError(m);
  const bestBaseline = Math.min(...Object.values(base).map((b) => b.err ?? Infinity));
  const naiveByOrigin = new Map(only(runs.naive).map((r) => [r.origin, r]));
  const wins = m.filter((r) => Math.abs(r.forecast - r.actual) < Math.abs(naiveByOrigin.get(r.origin)!.forecast - r.actual)).length;
  const winShareVsNaive = m.length === 0 ? null : wins / m.length;
  const beatsBaseline =
    m.length >= SKILL_GATE.minOrigins &&
    errMethod !== null &&
    Number.isFinite(bestBaseline) &&
    errMethod <= bestBaseline * (1 - SKILL_GATE.minImprovement) &&
    (winShareVsNaive ?? 0) >= SKILL_GATE.minWinShare;
  return {
    nOrigins: m.length,
    errMethod,
    baselines: base,
    mase: mase(m, series.slice(0, Math.max(minTrain, series.length - m.length)), 1),
    direction: directionCounts(m),
    winShareVsNaive,
    beatsBaseline,
  };
}

// ── The forecast log ────────────────────────────────────────────────────────

export interface ForecastLogInput {
  kind: ForecastKind;
  commodityId: string;
  regionCode?: string | null;
  method: string;
  status: string;
  issuedAt?: number;
  targetAt: number;
  point?: number | null;
  low?: number | null;
  high?: number | null;
  intervalLevel?: number | null;
  baselinePoint?: number | null;
  direction?: 'up' | 'down' | 'flat' | null;
  /** The whole outlook as served. */
  payload?: unknown;
}

/** Record an outlook the moment it is issued (including "not enough data" ones: we should know how often that is). */
export async function logForecast(input: ForecastLogInput): Promise<ForecastLogRow> {
  return (
    await db
      .insert(forecastLog)
      .values({
        kind: input.kind,
        commodityId: input.commodityId,
        regionCode: input.regionCode ?? null,
        method: input.method,
        status: input.status,
        issuedAt: input.issuedAt ?? Date.now(),
        targetAt: input.targetAt,
        point: input.point ?? null,
        low: input.low ?? null,
        high: input.high ?? null,
        intervalLevel: input.intervalLevel ?? null,
        baselinePoint: input.baselinePoint ?? null,
        direction: input.direction ?? null,
        payload: JSON.stringify(input.payload ?? {}),
      })
      .returning()
  )[0]!;
}

/** Forecasts whose target date has passed and that have not been marked with what happened. */
export async function dueForecasts(now = Date.now()): Promise<ForecastLogRow[]> {
  return db.select().from(forecastLog).where(and(isNull(forecastLog.resolvedAt), lte(forecastLog.targetAt, now))).orderBy(asc(forecastLog.targetAt));
}

/** Mark one forecast with what actually happened. */
export async function resolveForecast(id: string, actual: number, at = Date.now()): Promise<void> {
  await db.update(forecastLog).set({ actual: Math.round(actual), resolvedAt: at }).where(eq(forecastLog.id, id));
}
