import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm';
import { db } from '../db/client';
import {
  cropCalendar,
  demands,
  forecastLog,
  lots,
  outlookSwitches,
  priceObservations,
  type CropCalendarRow,
  type ForecastKind,
  type ForecastLogRow,
  type OutlookSwitch,
} from '../db/schema';
import { t } from '../i18n';
import { DomainError } from './errors';
import {
  dueForecasts,
  intervalCoverage,
  logForecast,
  median,
  resolveForecast,
  rollingOrigin,
  scoreMethod,
  SKILL_GATE,
  type ForecastMethod,
  type OriginResult,
  type SkillReport,
} from './priceBacktest';
import { estimatePrice, priceCacheEpochNow, priceTrend, seasonalRatios, trendText, type PriceTrend } from './priceIntel';
import { getCommodityByCode, getCommodityById, getRegion, listCommodities } from './registries';
import { formatGhs } from './types';

/**
 * Outlooks (docs/plans/intelligence.md, section 5): what the records say about the weeks and months ahead,
 * for prices, supply and demand, in one shape and behind one gate.
 *
 * An outlook is descriptive first ("usually lowest in October"), always carries its basis (how many records,
 * from how many people, how old), says "not enough data" as an ordinary answer, and shows a forward range only
 * when the method has beaten "same as now" on months it had not seen. Nothing here is a promise, and the
 * sentences never tell anyone what to do: they are catalogue keys (`outlook.*`) so that web, phone and calls
 * say the same thing.
 *
 * Layout: constants, types, pure gates and arithmetic, the price outlook and its backtest, the forecast log
 * (writing and resolving), staff switches and the calendar. Supply, demand and intentions are in
 * supplyOutlook.ts and use the same type and gate.
 */

// ── The numbers that are judgment ───────────────────────────────────────────
// Every value below is a judgment from docs/plans/intelligence.md section 5.2 (and the research note
// docs/research/intelligence-forecast.md, section 7.2), not a measurement. Each is to be tuned by the
// backtest harness (priceBacktest.ts) or the forecast log before anyone relies on it.

/** JUDGMENT, tune by backtest. A price trend needs this many observations in each 30-day window... */
export const TREND_MIN_OBS = 5;
/** JUDGMENT, tune by backtest. ...on at least this many distinct days. */
export const TREND_MIN_DAYS = 3;
/** JUDGMENT, tune by backtest. "Usually lowest in X, highest in Y" needs this many years of official data (the old outlook used 4). */
export const DESCRIPTOR_MIN_YEARS = 5;
/** JUDGMENT, tune by backtest. Shrinkage toward the zone pool: w = years / (years + SHRINK_K) (research note 1, Bunn and Vassilopoulos). */
export const SHRINK_K = 3;
/** JUDGMENT, tune by backtest. A forward move needs official data newer than this many days (about 3 months). */
export const OFFICIAL_MAX_AGE_DAYS = 92;
/** JUDGMENT, tune by backtest. The interval is an 80% one, worked out from past errors. */
export const INTERVAL_LEVEL = 0.8;
/** JUDGMENT, tune by backtest. The first this many errors only build an interval; coverage is counted after them. */
export const COVERAGE_PRIME = 10;
/** JUDGMENT, tune by backtest. Never narrower than this fraction either side of the point (same floor as the fair-price band). */
export const BAND_MIN_FRACTION = 0.08;
/** JUDGMENT, tune by backtest. 'medium' confidence needs at least twice the origins the gate asks for; otherwise 'low'. Never 'high'. */
export const CONFIDENCE_MEDIUM_ORIGINS = 2 * SKILL_GATE.minOrigins;
/** JUDGMENT, tune by backtest. A month of official prices counts only when this many markets reported it. */
export const SERIES_MIN_MARKETS = 2;

/**
 * JUDGMENT. Regions with one rainy season (FAO GIEWS country brief, 19 Aug 2025: "north has unimodal rainfall");
 * every other region this repo defines has two. Bono East, Oti and Savannah are transition zones in places: the
 * notes do not say, so Savannah is north (cereals sown May to July) and Bono East and Oti stay south.
 */
export const NORTH_REGIONS: readonly string[] = ['NORTHERN', 'SAVANNAH', 'NORTH_EAST', 'UPPER_EAST', 'UPPER_WEST'];
export type Zone = 'north' | 'south';
export const zoneOf = (regionCode: string): Zone => (NORTH_REGIONS.includes(regionCode) ? 'north' : 'south');

/** Supply, demand, intentions and cadence floors (plan 5.2). All JUDGMENT, tune by backtest. */
export const SUPPLY_MIN_LOTS = 5;
export const SUPPLY_MIN_FARMERS = 3;
/** A week of ready lots is shown on its own only when this many farmers are in it; otherwise it is folded into "other weeks". */
export const BUCKET_MIN_PEOPLE = 3;
export const SUPPLY_HORIZON_WEEKS = 12;
/** A perishable is never shown further ahead than this (lots.ts lists it for today or tomorrow only). */
export const PERISHABLE_SUPPLY_DAYS = 2;
export const INTENTIONS_MIN_FARMERS = 10;
/** Privacy floor, not from the plan: a month's kilograms are shown only when at least this many of the answering farmers said they will have some. */
export const INTENTIONS_MIN_PLANNED = 3;
export const DEMAND_MIN_REQUESTS = 4;
export const DEMAND_MIN_BUYERS = 3;
export const DEMAND_WINDOW_WEEKS = 8;
export const CADENCE_MIN_ORDERS = 4;
/** Privacy floor: a cadence is shown to anyone but the buyer only as an aggregate over at least this many buyers. */
export const CADENCE_MIN_BUYERS = 3;

export const OUTLOOK_DISCLAIMER_KEY = 'outlook.disclaimer';
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;

// ── Types ───────────────────────────────────────────────────────────────────

export type OutlookKind = ForecastKind;
export type OutlookStatus = 'ok' | 'not_enough_data' | 'no_better_than_baseline' | 'stale' | 'not_applicable';
export type OutlookMethod =
  | 'seasonal_descriptor'
  | 'seasonal_ratio_shrunk'
  | 'reported_ready_dates'
  | 'farmer_intentions'
  | 'open_requests'
  | 'buyer_cadence';

/** One shape for price, supply and demand (plan 5.3). Extra fields per kind extend it. */
export interface Outlook {
  kind: OutlookKind;
  status: OutlookStatus;
  commodityCode: string;
  regionCode: string | null;
  asOf: number;
  /** i18n keys (`outlook.reason.*`) saying why a status is not 'ok'. */
  reasonKeys: string[];
  method: OutlookMethod;
  /** 'reported' = what people told us or listed; 'estimated' = arithmetic on past records. Never mixed in one number. */
  nature: 'reported' | 'estimated';
  /** Pesewas per kg for a price outlook; kilograms for supply and demand. */
  point?: number;
  low?: number;
  high?: number;
  interval?: { level: number; empiricalCoverage: number | null; nErrors: number };
  /** Natural frequency, "7 of the last 9 years". */
  frequency?: { hits: number; years: number };
  basis: {
    /** Observations, lots, requests or answers used. */
    n: number;
    /** Sellers or buyers behind them (markets, for an official price series); never who they are. */
    distinctPeople: number;
    years?: number;
    newestAt: number | null;
    pooledFrom?: 'cell' | 'zone' | 'national';
    /** The source of the crop-calendar rows that apply, when any do. */
    calendarSource?: string;
  };
  skill?: {
    baseline: 'naive';
    horizonMonths: number;
    nOrigins: number;
    errMethod: number | null;
    errBaseline: number | null;
    winShare: number | null;
    beatsBaseline: boolean;
  };
  /** Only 'low' or 'medium': 'high' is not offered for anything forward-looking in the first year. */
  confidence?: 'low' | 'medium';
  sentence: string;
  /** The standing "a guide, not a promise, an estimate and not an official price" line, to show with any number. */
  disclaimerKey: string;
  /** The `forecast_log` row this was written to. Null when nothing numeric was forecast (a description of past orders). */
  forecastLogId: string | null;
}

export interface OutlookTrend {
  windowDays: number;
  direction: PriceTrend['direction'];
  change: number;
  currentPerKg: number;
  previousPerKg: number;
  counts: PriceTrend['counts'];
  sentence: string;
}

export interface MonthSpread {
  month: number;
  /** The month's seasonal index (1 = the year's usual level) and the 10th to 90th percentile of the yearly values behind it. */
  index: number;
  low: number;
  high: number;
  years: number;
}

export interface PriceDescriptor {
  years: number;
  lowMonth: number;
  highMonth: number;
  spread: MonthSpread[];
  /** "Maize prices are usually lowest in October and highest in June. In 7 of 9 years with records, ...": what happened, never what will. */
  sentence: string;
}

export interface ForwardMove {
  monthsAhead: 1 | 2;
  targetAt: number;
  /** Pesewas per kg. */
  point: number;
  low: number;
  high: number;
  /** Fractional move against where prices are now. */
  move: number;
  sentence: string;
  forecastLogId: string;
}

export interface PriceOutlook extends Outlook {
  kind: 'price';
  descriptor: PriceDescriptor | null;
  trend: OutlookTrend | null;
  /** Present only when this crop has beaten "same as now" in the backtest (and the data is fresh). */
  nextMonth?: ForwardMove;
  twoMonths?: ForwardMove;
  calendar: CalendarNote[];
}

export interface CalendarNote {
  kind: CropCalendarRow['kind'];
  zone: CropCalendarRow['zone'];
  monthFrom: number | null;
  monthTo: number | null;
  note: string | null;
  sourceTitle: string;
  sourceUrl: string;
  readOn: string;
}

// ── Pure gates and arithmetic (each tested on both sides of its threshold) ──

export const trendGate = (c: { current: number; previous: number; daysCurrent: number; daysPrevious: number }): boolean =>
  c.current >= TREND_MIN_OBS && c.previous >= TREND_MIN_OBS && c.daysCurrent >= TREND_MIN_DAYS && c.daysPrevious >= TREND_MIN_DAYS;
export const descriptorGate = (years: number): boolean => years >= DESCRIPTOR_MIN_YEARS;
export const supplyGate = (lotCount: number, farmers: number): boolean => lotCount >= SUPPLY_MIN_LOTS && farmers >= SUPPLY_MIN_FARMERS;
export const intentionsGate = (answered: number, planned: number): boolean => answered >= INTENTIONS_MIN_FARMERS && planned >= INTENTIONS_MIN_PLANNED;
export const demandGate = (requests: number, buyers: number): boolean => requests >= DEMAND_MIN_REQUESTS && buyers >= DEMAND_MIN_BUYERS;
export const cadenceGate = (settledOrders: number): boolean => settledOrders >= CADENCE_MIN_ORDERS;
/** A newest official reading this many ms old (or less) is fresh enough to stand behind a forward move. */
export const officialFresh = (newestAt: number | null, now: number): boolean => newestAt !== null && now - newestAt <= OFFICIAL_MAX_AGE_DAYS * DAY;
/** The 80% interval counted as honest when it held between the gate's coverage bounds. Unchecked (null) is not enough. */
export const coverageOk = (rate: number | null): boolean => rate !== null && rate >= SKILL_GATE.coverageLow && rate <= SKILL_GATE.coverageHigh;

/** How much of a cell's own seasonal index to trust: years / (years + SHRINK_K). Zero years: none, the pool speaks. */
export function shrinkWeight(cellYears: number): number {
  return cellYears <= 0 ? 0 : cellYears / (cellYears + SHRINK_K);
}
/** The cell's value pulled toward the pool's: w * cell + (1 - w) * pool. */
export function shrink(cell: number, pool: number, cellYears: number): number {
  const w = shrinkWeight(cellYears);
  return w * cell + (1 - w) * pool;
}

/** A quantile by linear interpolation; null for no values. */
export function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/**
 * Out-of-sample coverage of an 80% interval built from past errors: at each origin with at least `prime`
 * errors already known, take the 10th and 90th percentile of those actual/forecast ratios, widen nothing,
 * and ask whether the actual value fell inside. (An interval checked on the errors it was built from
 * would be right by construction.) An error is known at an origin only once its target month has
 * happened: two months ahead, last month's forecast has not been settled yet and is left out.
 */
export function rollingCoverage(results: OriginResult[], level = INTERVAL_LEVEL, prime = COVERAGE_PRIME): { n: number; covered: number; rate: number | null } {
  return intervalCoverage(rollingIntervals(results, level, prime));
}

/**
 * The interval rollingCoverage checks at each origin, with the origin it was built at. Each uses only the
 * errors whose target (origin + horizon, rollingOrigin's results say both) is at or before that origin, the
 * same rule as the evaluation harness (priceEval/evaluate.ts, addIntervals). `results` are in origin order.
 */
export function rollingIntervals(results: OriginResult[], level = INTERVAL_LEVEL, prime = COVERAGE_PRIME): Array<{ origin: number; low: number; high: number; actual: number }> {
  const ratios: number[] = [];
  const items: Array<{ origin: number; low: number; high: number; actual: number }> = [];
  let settled = 0; // results before this index have been looked at for a known error
  for (let k = 0; k < results.length; k += 1) {
    const r = results[k]!;
    while (settled < k && results[settled]!.origin + (results[settled]!.horizon ?? 1) <= r.origin) {
      const done = results[settled]!;
      if (done.forecast > 0) ratios.push(done.actual / done.forecast);
      settled += 1;
    }
    if (r.forecast > 0 && ratios.length >= prime) {
      items.push({ origin: r.origin, low: r.forecast * quantile(ratios, (1 - level) / 2)!, high: r.forecast * quantile(ratios, (1 + level) / 2)!, actual: r.actual });
    }
  }
  return items;
}

export const weekStart = (ms: number): number => {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
};
const dayStart = (ms: number): number => Math.floor(ms / DAY) * DAY;
const monthName = (month: number, locale: string) => t(locale, `outlook.month.${month}`);
const midMonth = (year: number, monthIndex: number) => Date.UTC(year, monthIndex, 15, 12);

// ── Shared: building, logging and the standing line ─────────────────────────

export interface MakeOutlookInput {
  kind: OutlookKind;
  commodityCode: string;
  regionCode: string | null;
  asOf: number;
  status: OutlookStatus;
  method: OutlookMethod;
  nature: 'reported' | 'estimated';
  reasonKeys?: string[];
  basis: Outlook['basis'];
  sentence: string;
  forecastLogId?: string | null;
  extra?: Partial<Pick<Outlook, 'point' | 'low' | 'high' | 'interval' | 'frequency' | 'skill' | 'confidence'>>;
}

export function makeOutlook(i: MakeOutlookInput): Outlook {
  return {
    kind: i.kind,
    status: i.status,
    commodityCode: i.commodityCode,
    regionCode: i.regionCode,
    asOf: i.asOf,
    reasonKeys: i.reasonKeys ?? [],
    method: i.method,
    nature: i.nature,
    ...i.extra,
    basis: i.basis,
    sentence: i.sentence,
    disclaimerKey: OUTLOOK_DISCLAIMER_KEY,
    forecastLogId: i.forecastLogId ?? null,
  };
}

export interface RecordOutlookInput {
  kind: OutlookKind;
  commodityId: string;
  regionCode: string | null;
  method: string;
  status: string;
  now: number;
  targetAt: number;
  point?: number | null;
  low?: number | null;
  high?: number | null;
  intervalLevel?: number | null;
  baselinePoint?: number | null;
  direction?: 'up' | 'down' | 'flat' | null;
  payload?: unknown;
}

/**
 * Write an outlook to the forecast log the moment it is served. The same outlook asked for again the same
 * day (same crop, place, method, status and target) updates its row instead of adding one, so a public page
 * that is read a thousand times is one row, holding the latest copy served that day.
 */
export async function recordOutlook(input: RecordOutlookInput): Promise<string> {
  const dayFrom = dayStart(input.now);
  const existing = (
    await db
      .select()
      .from(forecastLog)
      .where(
        and(
          eq(forecastLog.kind, input.kind),
          eq(forecastLog.commodityId, input.commodityId),
          input.regionCode === null ? sql`${forecastLog.regionCode} is null` : eq(forecastLog.regionCode, input.regionCode),
          eq(forecastLog.method, input.method),
          eq(forecastLog.status, input.status),
          eq(forecastLog.targetAt, input.targetAt),
          sql`${forecastLog.issuedAt} >= ${dayFrom}`,
          sql`${forecastLog.resolvedAt} is null`,
        ),
      )
      .limit(1)
  )[0];
  const values = {
    point: input.point ?? null,
    low: input.low ?? null,
    high: input.high ?? null,
    intervalLevel: input.intervalLevel ?? null,
    baselinePoint: input.baselinePoint ?? null,
    direction: input.direction ?? null,
    payload: JSON.stringify(input.payload ?? {}),
  };
  if (existing) {
    await db.update(forecastLog).set(values).where(eq(forecastLog.id, existing.id));
    return existing.id;
  }
  return (
    await logForecast({
      kind: input.kind,
      commodityId: input.commodityId,
      regionCode: input.regionCode,
      method: input.method,
      status: input.status,
      issuedAt: input.now,
      targetAt: input.targetAt,
      ...values,
      payload: input.payload,
    })
  ).id;
}

// ── Staff switches ──────────────────────────────────────────────────────────

export async function isSuppressed(commodityId: string, kind: OutlookKind): Promise<boolean> {
  const row = (await db.select().from(outlookSwitches).where(and(eq(outlookSwitches.commodityId, commodityId), eq(outlookSwitches.kind, kind))))[0];
  return row?.suppressed === true;
}

export async function listOutlookSwitches(): Promise<Array<OutlookSwitch & { commodityCode: string }>> {
  const rows = await db.select().from(outlookSwitches).orderBy(asc(outlookSwitches.updatedAt));
  return rows.map((r) => ({ ...r, commodityCode: getCommodityById(r.commodityId).code }));
}

/** Hide (or show again) one kind of outlook for one crop. A note is required: staff say why. */
export async function setOutlookSwitch(input: { commodityCode: string; kind: OutlookKind; suppressed: boolean; note: string; reviewer: string }): Promise<OutlookSwitch & { commodityCode: string }> {
  const note = input.note.trim();
  if (note.length < 3) throw new DomainError('Say why, in a few words', 'NOTE_REQUIRED', 400);
  const commodity = getCommodityByCode(input.commodityCode);
  const values = { commodityId: commodity.id, kind: input.kind, suppressed: input.suppressed, note, reviewer: input.reviewer, updatedAt: Date.now() };
  const row = (
    await db
      .insert(outlookSwitches)
      .values(values)
      .onConflictDoUpdate({ target: [outlookSwitches.commodityId, outlookSwitches.kind], set: { suppressed: values.suppressed, note, reviewer: input.reviewer, updatedAt: values.updatedAt } })
      .returning()
  )[0]!;
  return { ...row, commodityCode: commodity.code };
}

// ── Crop calendar ───────────────────────────────────────────────────────────

/** The calendar rows that apply to a crop in a region's zone: rows for the crop (or for no crop in particular), in that zone (or in no zone in particular). */
export async function calendarFor(commodityId: string, regionCode: string | null): Promise<CalendarNote[]> {
  const rows = await db.select().from(cropCalendar);
  const zone = regionCode ? zoneOf(regionCode) : null;
  return rows
    .filter((r) => (r.commodityId === null || r.commodityId === commodityId) && (r.regionCode === null || r.regionCode === regionCode) && (r.zone === null || zone === null || r.zone === zone))
    .map((r) => ({ kind: r.kind, zone: r.zone, monthFrom: r.monthFrom, monthTo: r.monthTo, note: r.note, sourceTitle: r.sourceTitle, sourceUrl: r.sourceUrl, readOn: r.readOn }));
}

// ── The price outlook ───────────────────────────────────────────────────────

interface OfficialRow {
  observedAt: number;
  pricePerKg: number;
  market: string | null;
  regionCode: string | null;
}

const CACHE_MS = 10 * 60_000;
const rowsCache = new Map<string, { epoch: number; at: number; rows: OfficialRow[] }>();
const skillCache = new Map<string, { epoch: number; at: number; value: CropSkill }>();

/** The official (WFP) monthly record for a crop, as the seasonal index has always used it. Cached for a few minutes. */
async function officialRows(commodityId: string): Promise<OfficialRow[]> {
  const hit = rowsCache.get(commodityId);
  if (hit && hit.epoch === priceCacheEpochNow() && Date.now() - hit.at < CACHE_MS) return hit.rows;
  const rows = (
    await db
      .select({ observedAt: priceObservations.observedAt, pricePerKg: priceObservations.pricePerKg, market: priceObservations.market, regionCode: priceObservations.regionCode })
      .from(priceObservations)
      .where(and(eq(priceObservations.commodityId, commodityId), eq(priceObservations.source, 'market'), eq(priceObservations.dataset, 'wfp'), eq(priceObservations.status, 'accepted')))
  ) as OfficialRow[];
  rowsCache.set(commodityId, { epoch: priceCacheEpochNow(), at: Date.now(), rows });
  return rows;
}

export interface MonthlySeries {
  startYear: number;
  /** 0 to 11. */
  startMonth: number;
  values: number[];
}

/**
 * One value per calendar month: the median of what the markets reported, for months at least SERIES_MIN_MARKETS
 * markets reported. The longest unbroken run (the latest, on a tie): "last month" means nothing across a gap.
 */
export function monthlySeries(rows: OfficialRow[]): MonthlySeries | null {
  const months = new Map<number, { values: number[]; markets: Set<string> }>();
  for (const r of rows) {
    const d = new Date(r.observedAt);
    const key = d.getUTCFullYear() * 12 + d.getUTCMonth();
    const slot = months.get(key) ?? { values: [], markets: new Set() };
    slot.values.push(r.pricePerKg);
    slot.markets.add(r.market ?? '?');
    months.set(key, slot);
  }
  const keys = [...months.entries()].filter(([, v]) => v.markets.size >= SERIES_MIN_MARKETS).map(([k]) => k).sort((a, b) => a - b);
  if (keys.length === 0) return null;
  let best: number[] = [];
  let run: number[] = [];
  for (const k of keys) {
    run = run.length > 0 && k === run[run.length - 1]! + 1 ? [...run, k] : [k];
    if (run.length >= best.length) best = run;
  }
  return { startYear: Math.floor(best[0]! / 12), startMonth: best[0]! % 12, values: best.map((k) => median(months.get(k)!.values)) };
}

/** The 12 calendar-month seasonal indices (mean 1) from ratio sets, or null when any month has none. */
function indexFrom(byMonth: Array<Array<{ ratio: number }>>): number[] | null {
  if (byMonth.some((m) => m.length === 0)) return null;
  return byMonth.map((m) => m.reduce((s, x) => s + x.ratio, 0) / m.length);
}

/**
 * The seasonal-ratio method, as a function of a monthly series: last value times the seasonal index of the
 * target month over the index of the last month, the index built from the past alone. The same arithmetic
 * the price outlook issues (there applied to F2M's current estimate, here to the last official month).
 * Null with fewer than DESCRIPTOR_MIN_YEARS years in `past`.
 */
export function seasonalRatioMethod(start: { year: number; month: number }): ForecastMethod {
  return (past, horizon) => {
    if (past.length < DESCRIPTOR_MIN_YEARS * 12) return null;
    const rows = past.map((v, i) => {
      const k = start.month + i;
      return { observedAt: Date.UTC(start.year + Math.floor(k / 12), k % 12, 15), pricePerKg: v, market: 'series' };
    });
    const { byMonth, years } = seasonalRatios(rows);
    const index = indexFrom(byMonth);
    if (!index || !descriptorGate(years.size)) return null;
    const m = (start.month + past.length - 1) % 12;
    return (past[past.length - 1]! * index[(m + horizon) % 12]!) / index[m]!;
  };
}

export interface HorizonSkill {
  horizonMonths: 1 | 2;
  report: SkillReport;
  coverage: { n: number; covered: number; rate: number | null };
  /** actual / forecast over the origins: what the interval is cut from. */
  ratios: number[];
  /** Whether this horizon may be shown: the skill gate and a trustworthy interval. */
  passes: boolean;
}

export interface CropSkill {
  commodityCode: string;
  months: number;
  newestAt: number | null;
  horizons: HorizonSkill[];
}

/** Score the seasonal-ratio method on one crop's national monthly series, one and two months ahead. Cached. */
export async function cropSkill(commodityCode: string): Promise<CropSkill> {
  const commodity = getCommodityByCode(commodityCode);
  const hit = skillCache.get(commodity.id);
  if (hit && hit.epoch === priceCacheEpochNow() && Date.now() - hit.at < CACHE_MS) return hit.value;
  const rows = await officialRows(commodity.id);
  const series = monthlySeries(rows);
  const newestAt = rows.length > 0 ? Math.max(...rows.map((r) => r.observedAt)) : null;
  const horizons: HorizonSkill[] = ([1, 2] as const).map((h) => {
    if (!series) {
      const empty = scoreMethod([], () => null, { horizon: h });
      return { horizonMonths: h, report: empty, coverage: { n: 0, covered: 0, rate: null }, ratios: [], passes: false };
    }
    const method = seasonalRatioMethod({ year: series.startYear, month: series.startMonth });
    const minTrain = DESCRIPTOR_MIN_YEARS * 12;
    const report = scoreMethod(series.values, method, { horizon: h, minTrain });
    const results = rollingOrigin(series.values, method, { horizon: h, minTrain });
    const coverage = rollingCoverage(results);
    return {
      horizonMonths: h,
      report,
      coverage,
      ratios: results.filter((r) => r.forecast > 0).map((r) => r.actual / r.forecast),
      passes: report.beatsBaseline && coverageOk(coverage.rate),
    };
  });
  const value: CropSkill = { commodityCode: commodity.code, months: series?.values.length ?? 0, newestAt, horizons };
  skillCache.set(commodity.id, { epoch: priceCacheEpochNow(), at: Date.now(), value });
  return value;
}

interface Profile {
  descriptor: PriceDescriptor;
  index: number[];
  frequency: { hits: number; years: number };
  pooledFrom: 'cell' | 'zone' | 'national';
  nRows: number;
  markets: number;
  newestAt: number;
}

const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;

/** year → the mean ratio of each calendar month across the markets that had it. */
function yearly(byMonth: Array<Array<{ year: number; ratio: number }>>): Map<number, Array<number | undefined>> {
  const out = new Map<number, Array<number[]>>();
  byMonth.forEach((list, m) => {
    for (const { year, ratio } of list) {
      const slot = out.get(year) ?? Array.from({ length: 12 }, () => [] as number[]);
      slot[m]!.push(ratio);
      out.set(year, slot);
    }
  });
  return new Map([...out].map(([y, months]) => [y, months.map((v) => (v.length ? mean(v) : undefined))]));
}

/**
 * The seasonal profile for one crop and place: each month's index, shrunk toward the pool of the same zone
 * (north has one season, south two: they are never pooled together), the spread of the yearly values behind
 * each month, and how often the highest month was above the lowest. Null when the pool lacks DESCRIPTOR_MIN_YEARS
 * years or a calendar month.
 */
export function buildProfile(rows: OfficialRow[], regionCode: string | null): Profile | null {
  const zone = regionCode ? zoneOf(regionCode) : null;
  const pool = zone ? rows.filter((r) => r.regionCode !== null && zoneOf(r.regionCode) === zone) : rows;
  if (pool.length === 0) return null;
  const poolR = seasonalRatios(pool);
  const poolIndex = indexFrom(poolR.byMonth);
  if (!poolIndex || !descriptorGate(poolR.years.size)) return null;

  const cell = regionCode ? pool.filter((r) => r.regionCode === regionCode) : pool;
  const cellR = regionCode ? seasonalRatios(cell) : poolR;
  const cellYears = regionCode ? cellR.years.size : poolR.years.size;
  // With no place asked for, the pool is the whole country and nothing is shrunk (w = 1).
  const w = regionCode ? shrinkWeight(cellYears) : 1;
  const cellMean = cellR.byMonth.map((m) => (m.length ? mean(m.map((x) => x.ratio)) : undefined));
  const index = poolIndex.map((p, m) => (cellMean[m] === undefined || !regionCode ? p : w * cellMean[m]! + (1 - w) * p));

  const poolYearly = yearly(poolR.byMonth);
  const cellYearly = regionCode ? yearly(cellR.byMonth) : poolYearly;
  const years = [...new Set([...poolYearly.keys(), ...cellYearly.keys()])].sort((a, b) => a - b);
  const blended = new Map<number, Array<number | undefined>>();
  for (const y of years) {
    blended.set(
      y,
      Array.from({ length: 12 }, (_, m) => {
        const c = cellYearly.get(y)?.[m];
        const p = poolYearly.get(y)?.[m];
        return c !== undefined && p !== undefined ? w * c + (1 - w) * p : (p ?? c);
      }),
    );
  }
  const highIdx = index.indexOf(Math.max(...index));
  const lowIdx = index.indexOf(Math.min(...index));
  let hits = 0;
  let counted = 0;
  for (const months of blended.values()) {
    const hi = months[highIdx];
    const lo = months[lowIdx];
    if (hi === undefined || lo === undefined) continue;
    counted += 1;
    if (hi > lo) hits += 1;
  }
  const round3 = (x: number) => Math.round(x * 1000) / 1000;
  const spread: MonthSpread[] = index.map((idx, m) => {
    const vals = [...blended.values()].map((months) => months[m]).filter((v): v is number => v !== undefined);
    return { month: m + 1, index: round3(idx), low: round3(quantile(vals, 0.1) ?? idx), high: round3(quantile(vals, 0.9) ?? idx), years: vals.length };
  });
  return {
    descriptor: { years: poolR.years.size, lowMonth: lowIdx + 1, highMonth: highIdx + 1, spread, sentence: '' },
    index,
    frequency: { hits, years: counted },
    pooledFrom: !regionCode ? 'national' : w >= 1 ? 'cell' : 'zone',
    nRows: pool.length,
    markets: new Set(pool.map((r) => r.market ?? '?')).size,
    newestAt: Math.max(...pool.map((r) => r.observedAt)),
  };
}

export interface PriceOutlookInput {
  commodityCode: string;
  regionCode?: string | null;
  now?: number;
  locale?: string;
}

/**
 * The price outlook for one crop (and place): what the records say about the usual season, always; a range for
 * next month and the month after, only when the method has been tested on months it had not seen and beaten
 * "same as now" (SKILL_GATE), the official data is fresh (OFFICIAL_MAX_AGE_DAYS), and there is a recent price
 * to start from. Every outlook is written to the forecast log.
 */
export async function priceOutlook(input: PriceOutlookInput): Promise<PriceOutlook> {
  const commodity = getCommodityByCode(input.commodityCode);
  const regionCode = input.regionCode ?? null;
  if (regionCode) getRegion(regionCode); // unknown places are a 404, not a quiet "no data"
  const now = input.now ?? Date.now();
  const locale = input.locale ?? 'en';
  const crop = t(locale, commodity.nameKey);
  const targetOf = (ahead: 1 | 2) => {
    const d = new Date(now);
    return midMonth(d.getUTCFullYear(), d.getUTCMonth() + ahead);
  };
  const calendar = await calendarFor(commodity.id, regionCode);
  const calendarSource = calendar[0]?.sourceUrl;
  const base = { kind: 'price' as const, commodityCode: commodity.code, regionCode, asOf: now, nature: 'estimated' as const };

  const finish = async (o: Outlook, rest: Pick<PriceOutlook, 'descriptor' | 'trend' | 'nextMonth' | 'twoMonths'>, logAs?: { method: string; point?: number | null; low?: number | null; high?: number | null }): Promise<PriceOutlook> => {
    // One log row for an outlook with no forward move (so "how often is it 'not enough data'?" is answerable); the forward ones log their own.
    if (!rest.nextMonth && !rest.twoMonths) {
      o.forecastLogId = await recordOutlook({
        kind: 'price',
        commodityId: commodity.id,
        regionCode,
        method: logAs?.method ?? o.method,
        status: o.status,
        now,
        targetAt: targetOf(1),
        payload: { sentence: o.sentence, reasonKeys: o.reasonKeys, basis: o.basis, skill: o.skill },
      });
    } else {
      o.forecastLogId = (rest.nextMonth ?? rest.twoMonths)!.forecastLogId;
    }
    return { ...(o as PriceOutlook), ...rest, kind: 'price', calendar };
  };

  if (await isSuppressed(commodity.id, 'price')) {
    const o = makeOutlook({ ...base, status: 'not_applicable', method: 'seasonal_descriptor', reasonKeys: ['outlook.reason.suppressed'], basis: { n: 0, distinctPeople: 0, newestAt: null }, sentence: t(locale, 'outlook.price.suppressed', { crop }) });
    return finish(o, { descriptor: null, trend: null });
  }

  // The trend stands on its own gate: F2M's own recent prices, whatever the official record says.
  const rawTrend = await priceTrend(commodity.id, { regionCode, now, minObs: TREND_MIN_OBS, minDays: TREND_MIN_DAYS });
  const trend: OutlookTrend | null =
    rawTrend && trendGate(rawTrend.counts)
      ? { windowDays: rawTrend.windowDays, direction: rawTrend.direction, change: rawTrend.change, currentPerKg: rawTrend.currentPerKg, previousPerKg: rawTrend.previousPerKg, counts: rawTrend.counts, sentence: trendText(rawTrend, locale) }
      : null;

  const rows = await officialRows(commodity.id);
  const profile = buildProfile(rows, regionCode);
  if (!profile) {
    const yearsHave = seasonalRatios(regionCode ? rows.filter((r) => r.regionCode !== null && zoneOf(r.regionCode) === zoneOf(regionCode)) : rows).years.size;
    const o = makeOutlook({
      ...base,
      status: 'not_enough_data',
      method: 'seasonal_descriptor',
      reasonKeys: ['outlook.reason.few_years'],
      basis: { n: rows.length, distinctPeople: new Set(rows.map((r) => r.market ?? '?')).size, years: yearsHave, newestAt: rows.length ? Math.max(...rows.map((r) => r.observedAt)) : null, calendarSource },
      sentence: t(locale, 'outlook.price.notEnough', { crop, years: yearsHave, need: DESCRIPTOR_MIN_YEARS }),
    });
    return finish(o, { descriptor: null, trend });
  }

  const { index, frequency } = profile;
  const usual = t(locale, 'outlook.price.usual', {
    crop,
    low: monthName(profile.descriptor.lowMonth, locale),
    high: monthName(profile.descriptor.highMonth, locale),
    hits: frequency.hits,
    years: frequency.years,
  });
  const descriptor: PriceDescriptor = { ...profile.descriptor, sentence: usual };
  const basis: Outlook['basis'] = { n: profile.nRows, distinctPeople: profile.markets, years: descriptor.years, newestAt: profile.newestAt, pooledFrom: profile.pooledFrom, calendarSource };
  const descriptive = (status: OutlookStatus, reasonKeys: string[], extraSentence: string, skill?: Outlook['skill']): Outlook =>
    makeOutlook({ ...base, status, method: 'seasonal_descriptor', reasonKeys, basis, sentence: `${usual} ${extraSentence}`.trim(), extra: { frequency, ...(skill ? { skill } : {}) } });

  // A forward move needs fresh official data...
  if (!officialFresh(profile.newestAt, now)) {
    const o = descriptive('stale', ['outlook.reason.official_old'], t(locale, 'outlook.price.stale', { date: new Date(profile.newestAt).toISOString().slice(0, 10) }));
    return finish(o, { descriptor, trend });
  }
  // ...a method that has beaten "same as now" on months it had not seen...
  const skill = await cropSkill(commodity.code);
  const h1 = skill.horizons[0]!;
  const skillBlock = (h: HorizonSkill): Outlook['skill'] => ({
    baseline: 'naive',
    horizonMonths: h.horizonMonths,
    nOrigins: h.report.nOrigins,
    errMethod: h.report.errMethod,
    errBaseline: h.report.baselines.naive.err,
    winShare: h.report.winShareVsNaive,
    beatsBaseline: h.report.beatsBaseline,
  });
  const passing = skill.horizons.filter((h) => h.passes);
  if (passing.length === 0) {
    const tooFew = h1.report.nOrigins < SKILL_GATE.minOrigins;
    const o = descriptive(
      tooFew ? 'not_enough_data' : 'no_better_than_baseline',
      [tooFew ? 'outlook.reason.few_origins' : h1.report.beatsBaseline ? 'outlook.reason.coverage' : 'outlook.reason.not_better'],
      tooFew ? t(locale, 'outlook.price.fewTests', { n: h1.report.nOrigins, need: SKILL_GATE.minOrigins }) : t(locale, 'outlook.price.notBetter'),
      skillBlock(h1),
    );
    return finish(o, { descriptor, trend });
  }
  // ...and a recent price to start from.
  const level = await estimatePrice(commodity.id, { regionCode, now });
  if (!level || level.confidence === 'reference') {
    const o = descriptive('not_enough_data', ['outlook.reason.no_current_price'], t(locale, 'outlook.price.noLevel'), skillBlock(passing[0]!));
    return finish(o, { descriptor, trend });
  }

  const m = new Date(now).getUTCMonth();
  const moves: Partial<Record<1 | 2, ForwardMove>> = {};
  for (const h of passing) {
    const ahead = h.horizonMonths;
    const point = Math.round((level.pricePerKg * index[(m + ahead) % 12]!) / index[m]!);
    const lowRatio = quantile(h.ratios, (1 - INTERVAL_LEVEL) / 2) ?? 1;
    const highRatio = quantile(h.ratios, (1 + INTERVAL_LEVEL) / 2) ?? 1;
    const low = Math.round(Math.min(point * lowRatio, point * (1 - BAND_MIN_FRACTION)));
    const high = Math.round(Math.max(point * highRatio, point * (1 + BAND_MIN_FRACTION)));
    const move = point / level.pricePerKg - 1;
    const targetAt = targetOf(ahead);
    const logId = await recordOutlook({
      kind: 'price',
      commodityId: commodity.id,
      regionCode,
      method: 'seasonal-ratio-shrunk-v1',
      status: 'ok',
      now,
      targetAt,
      point,
      low,
      high,
      intervalLevel: INTERVAL_LEVEL,
      baselinePoint: level.pricePerKg,
      direction: Math.abs(move) <= 0.04 ? 'flat' : move > 0 ? 'up' : 'down',
      payload: { monthsAhead: ahead, level: level.pricePerKg, skill: skillBlock(h), coverage: h.coverage, pooledFrom: profile.pooledFrom },
    });
    moves[ahead] = {
      monthsAhead: ahead,
      targetAt,
      point,
      low,
      high,
      move,
      forecastLogId: logId,
      sentence: t(locale, ahead === 1 ? 'outlook.price.next' : 'outlook.price.two', {
        low: formatGhs(low),
        high: formatGhs(high),
        n: h.report.nOrigins,
        win: Math.round((h.report.winShareVsNaive ?? 0) * 100),
      }),
    };
  }
  const first = (moves[1] ?? moves[2])!;
  const best = passing[0]!;
  const o = makeOutlook({
    ...base,
    status: 'ok',
    method: 'seasonal_ratio_shrunk',
    basis,
    sentence: `${usual} ${first.sentence}`,
    extra: {
      point: first.point,
      low: first.low,
      high: first.high,
      interval: { level: INTERVAL_LEVEL, empiricalCoverage: best.coverage.rate, nErrors: best.ratios.length },
      frequency,
      skill: skillBlock(best),
      confidence: best.report.nOrigins >= CONFIDENCE_MEDIUM_ORIGINS && level.confidence !== 'low' ? 'medium' : 'low',
    },
  });
  return finish(o, { descriptor, trend, nextMonth: moves[1], twoMonths: moves[2] });
}

// ── The public backtest ─────────────────────────────────────────────────────

export interface SkillView {
  commodityCode: string;
  /** 'ok' when there is a tested history; 'not_enough_history' when there is none (or too little to test). */
  status: 'ok' | 'not_enough_history';
  months: number;
  newestAt: number | null;
  horizons: Array<{
    monthsAhead: 1 | 2;
    origins: number;
    errMethod: number | null;
    errNaive: number | null;
    errSeasonalNaive: number | null;
    errTrailingMean: number | null;
    winShareVsNaive: number | null;
    direction: { right: number; moves: number };
    coverage: { level: number; n: number; rate: number | null };
    beatsBaseline: boolean;
    shown: boolean;
  }>;
  sentenceKey: string;
}

/** The backtest result per crop, in numbers a person can check: origins, errors against "same as now", coverage, and whether the gate is passed. */
export async function outlookSkill(commodityCode?: string): Promise<SkillView[]> {
  const codes = commodityCode ? [getCommodityByCode(commodityCode).code] : listCommodities().map((c) => c.code);
  const out: SkillView[] = [];
  for (const code of codes) {
    const s = await cropSkill(code);
    const tested = s.horizons.some((h) => h.report.nOrigins > 0);
    out.push({
      commodityCode: code,
      status: tested ? 'ok' : 'not_enough_history',
      months: s.months,
      newestAt: s.newestAt,
      horizons: s.horizons.map((h) => ({
        monthsAhead: h.horizonMonths,
        origins: h.report.nOrigins,
        errMethod: h.report.errMethod,
        errNaive: h.report.baselines.naive.err,
        errSeasonalNaive: h.report.baselines.seasonalNaive.err,
        errTrailingMean: h.report.baselines.trailingMean.err,
        winShareVsNaive: h.report.winShareVsNaive,
        direction: { right: h.report.direction.right, moves: h.report.direction.moves },
        coverage: { level: INTERVAL_LEVEL, n: h.coverage.n, rate: h.coverage.rate },
        beatsBaseline: h.report.beatsBaseline,
        shown: h.passes,
      })),
      sentenceKey: tested ? (s.horizons.some((h) => h.passes) ? 'outlook.skill.passes' : 'outlook.skill.fails') : 'outlook.skill.none',
    });
  }
  return out;
}

// ── Scoring what was forecast ───────────────────────────────────────────────

/** Give up on an outlook that could not be measured this long after its target date (the row is then closed with no actual). */
export const RESOLVE_GIVE_UP_DAYS = 45;
const RESOLVE_BATCH = 1000;

const kgOf = (rows: Array<{ kg: number }>) => Math.round(rows.reduce((s, r) => s + r.kg, 0));

/** What actually happened for one logged outlook, or null when it cannot be told (yet, or at all). */
export async function actualFor(row: ForecastLogRow): Promise<number | null> {
  if (row.kind === 'price') {
    const estimate = await estimatePrice(row.commodityId, { regionCode: row.regionCode, now: row.targetAt });
    return estimate && estimate.confidence !== 'reference' ? estimate.pricePerKg : null;
  }
  const payload = (() => {
    try {
      return JSON.parse(row.payload) as { horizon?: { from: number; to: number } };
    } catch {
      return {};
    }
  })() as { horizon?: { from: number; to: number } };
  const from = payload.horizon?.from;
  const to = payload.horizon?.to;
  if (from === undefined || to === undefined) return null;
  const region = row.regionCode ? [eq(row.kind === 'supply' ? lots.regionCode : demands.regionCode, row.regionCode)] : [];
  if (row.kind === 'supply') {
    // The kilograms listed as ready inside the window, as the records stand now; lots the farmer withdrew do not count.
    const found = await db
      .select({ kg: lots.quantityKg })
      .from(lots)
      .where(and(eq(lots.commodityId, row.commodityId), sql`${lots.readyDate} >= ${from}`, lte(lots.readyDate, to), sql`${lots.status} <> 'withdrawn'`, ...region));
    return kgOf(found);
  }
  // Demand: the kilograms buyers asked for whose delivery window touches the horizon (requests only, none cancelled).
  const found = await db
    .select({ kg: demands.quantityKg })
    .from(demands)
    .where(and(eq(demands.commodityId, row.commodityId), eq(demands.origin, 'request'), sql`${demands.status} <> 'cancelled'`, sql`${demands.windowEnd} >= ${from}`, lte(demands.windowStart, to), lte(demands.createdAt, to), ...region));
  return kgOf(found);
}

/**
 * Score every outlook whose target date has passed: price outlooks against what F2M's price estimate said at
 * the target date, supply and demand against what the records show for the window. One that cannot be
 * measured stays open and is tried again until RESOLVE_GIVE_UP_DAYS after its target, then closed with no
 * actual so that it stops being asked for. Safe to run every day (the sweep does).
 */
export async function resolveDueOutlooks(now = Date.now()): Promise<{ resolved: number; abandoned: number }> {
  const due = (await dueForecasts(now)).slice(0, RESOLVE_BATCH);
  let resolved = 0;
  let abandoned = 0;
  for (const row of due) {
    const actual = await actualFor(row);
    if (actual !== null) {
      await resolveForecast(row.id, actual, now);
      resolved += 1;
    } else if (now - row.targetAt > RESOLVE_GIVE_UP_DAYS * DAY) {
      await db.update(forecastLog).set({ resolvedAt: now }).where(and(eq(forecastLog.id, row.id), inArray(forecastLog.kind, ['price', 'supply', 'demand'])));
      abandoned += 1;
    }
  }
  return { resolved, abandoned };
}

export { weekStart as startOfWeek, WEEK as WEEK_MS, DAY as DAY_MS, dayStart, monthName, midMonth };

export interface UsualSeason {
  lowMonth: number;
  highMonth: number;
  years: number;
  newestAt: number;
}

/**
 * The usual season alone (the descriptor of `priceOutlook`, without a forward move and without writing to the
 * forecast log), for the advice engine. Null when staff have switched the crop's price outlook off, or when the
 * records have fewer than DESCRIPTOR_MIN_YEARS years or lack a calendar month.
 */
export async function usualSeason(commodityCode: string, regionCode: string | null): Promise<UsualSeason | null> {
  const commodity = getCommodityByCode(commodityCode);
  if (await isSuppressed(commodity.id, 'price')) return null;
  const profile = buildProfile(await officialRows(commodity.id), regionCode);
  if (!profile) return null;
  return { lowMonth: profile.descriptor.lowMonth, highMonth: profile.descriptor.highMonth, years: profile.descriptor.years, newestAt: profile.newestAt };
}
