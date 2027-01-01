import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { buyers, contracts, farmers, priceObservations, priceReporters, type PriceObservationStatus, type PriceSource } from '../db/schema';
import { t } from '../i18n';
import { haversineKm } from './geo';
import { practicePricesCount } from './practice';
import { estimatePrices, PRACTICE_DATASET_NAMES, SOURCE_WEIGHT, weightedQuantile } from './priceIntel';
import { getFetches } from './sourceFetches';
import { getRegion, listCommodities, listRegions, listUnits } from './registries';
import { formatGhs } from './types';

/**
 * The daily price board (docs/plans/intelligence.md, section 4).
 *
 * One row per crop per region: a headline price only when enough independent people support it,
 * otherwise a range, otherwise "last confirmed" greyed out, otherwise nothing. Three lines are
 * kept apart and never merged: what F2M itself observed (deals, reports, asks), what a published
 * source says (MoFA, WFP), and F2M's own estimate. Everything is arithmetic over `price_observations`;
 * no model decides a number, and every sentence is a catalogue key.
 *
 * The board is computed from the evidence on every read, so a deal or a report moves it at once.
 *
 * Layout: constants, pure engine (`evaluateDay`, `evaluateCrop`, no database), then the loader
 * (`buildBoard`) and the sentences.
 */

// ── The numbers that are judgment ───────────────────────────────────────────
// Every value in this block is a judgment from docs/plans/intelligence.md section 4.2, not a measurement.
// Each is to be tuned by backtest (priceBacktest.ts) or a shadow run before anyone relies on it.

/** JUDGMENT, tune by backtest. Perishables (clockType 'perishable') look back this many days... */
export const PERISHABLE_WINDOW_DAYS = 4;
/** JUDGMENT, tune by backtest. ...and a report loses half its weight every this many days. */
export const PERISHABLE_HALF_LIFE_DAYS = 2;
/** JUDGMENT, tune by backtest. Grains, tubers and legumes look back this many days... */
export const DURABLE_WINDOW_DAYS = 10;
/** JUDGMENT, tune by backtest. ...with this half-life. */
export const DURABLE_HALF_LIFE_DAYS = 5;
/** JUDGMENT, tune by backtest. No single reporter may carry more than this share of the total weight. */
export const REPORTER_CAP_SHARE = 0.25;
/** JUDGMENT, tune by backtest. Asks and offers together may carry at most this share, and never publish a headline alone. */
export const SOFT_CAP_SHARE = 0.4;
/** JUDGMENT, tune by backtest. Beyond this many times the 90-day weighted median (or under its reciprocal) a price is rejected. */
export const REJECT_FACTOR = 3;
/** JUDGMENT, tune by backtest. Beyond this many times it, a price is held for confirmation (only a deal or an accepted report still counts). */
export const HOLD_FACTOR = 1.6;
/** JUDGMENT, tune by backtest. With this many independent reporters, also drop votes whose robust z (median/MAD) exceeds MAD_Z_CUTOFF. */
export const MAD_MIN_REPORTERS = 6;
export const MAD_Z_CUTOFF = 3.5;
/** JUDGMENT, tune by backtest. How far back the "usual price" that the outlier rules compare against looks, and how fast it forgets. */
export const BASELINE_DAYS = 90;
export const BASELINE_HALF_LIFE_DAYS = 30;
/** The band is the 25th to 75th percentile, never narrower than this fraction either side (same rule as the fair-price band). */
export const BAND_MIN_FRACTION = 0.08;
/** JUDGMENT, tune by backtest. Independent reporters needed for 'confirmed' (with at least one firm source) and for 'thin'. */
export const CONFIRMED_MIN_REPORTERS = 3;
export const THIN_MIN_REPORTERS = 2;
/** JUDGMENT, tune by backtest. "Last confirmed" is shown greyed for at most this many days, then nothing. */
export const STALE_DAYS_PERISHABLE = 14;
export const STALE_DAYS_DURABLE = 30;
/** JUDGMENT, tune by backtest. A new reporter's weight starts here and ramps linearly to 1 over RAMP_DAYS. */
export const RAMP_START_WEIGHT = 0.25;
export const RAMP_DAYS = 14;
/** JUDGMENT, tune by backtest. A reporter's reliability (0..1) scales their weight between this floor and 1. */
export const RELIABILITY_FLOOR = 0.5;
/** JUDGMENT, tune by backtest. A row with no reporter key counts as its own reporter, at this fraction of weight. */
export const UNATTRIBUTED_FACTOR = 0.5;
/** JUDGMENT, tune by backtest. Two deals between the same pair of accounts inside this many days count as one report. */
export const DEAL_PAIR_DAYS = 7;
/** How many days of confirmed/thin days the board returns as a series. */
export const SERIES_DAYS = 14;
/** Moves smaller than this many whole percent read as "little changed". */
export const FLAT_PCT = 1;

/** Datasets that carry a different kind of data than F2M's own: never in the headline, never in a gate. */
export const OFFICIAL_DATASETS: Record<string, { fetchSource: string; creditKey: string }> = {
  'mofa-srid': { fetchSource: 'mofa-srid', creditKey: 'price.board.credit.mofa-srid' },
  wfp: { fetchSource: 'wfp-hdx', creditKey: 'price.board.credit.wfp' },
  fpma: { fetchSource: 'fpma', creditKey: 'price.board.credit.fpma' },
};
/** Made-up data from the practice simulation: weight 0, shown only as 'practice'. */
export const PRACTICE_DATASETS = new Set<string>(PRACTICE_DATASET_NAMES);

const DAY = 24 * 60 * 60 * 1000;

// ── Types ───────────────────────────────────────────────────────────────────

export type ProvenanceKind = 'report' | 'deal' | 'ask' | 'estimate' | 'official' | 'practice';
export type BoardStatus = 'confirmed' | 'thin' | 'stale' | 'none';

/** The few columns of an observation the engine reads. */
export interface BoardRow {
  id: string;
  regionCode: string | null;
  market: string | null;
  pricePerKg: number;
  source: PriceSource;
  dataset: string | null;
  reporterKey: string | null;
  status: PriceObservationStatus;
  observedAt: number;
}

type Class = 'deal' | 'report' | 'ask' | 'official' | 'practice' | 'excluded';

/** What a row is, for the board. Held and rejected rows, reference (sample) rows and unknown sources are 'excluded'. */
export function classify(r: Pick<BoardRow, 'source' | 'dataset' | 'status'>): Class {
  if (r.status !== 'accepted') return 'excluded';
  if (r.dataset && PRACTICE_DATASETS.has(r.dataset)) return 'practice';
  if (r.dataset && r.dataset in OFFICIAL_DATASETS) return 'official';
  switch (r.source) {
    case 'deal':
      return 'deal';
    case 'market':
      return 'report';
    case 'ask':
    case 'offer':
    case 'request':
      return 'ask';
    default:
      return 'excluded'; // 'reference' is sample data: it never reaches the board
  }
}

const isFirm = (c: Class) => c === 'deal' || c === 'report';

/**
 * A deal between accounts that share a phone is one person trading with themselves: it counts for nothing on the
 * board (a wash trade). The risk checks (domain/risk) reuse this rule so that a deal the board already ignores is
 * not also read as a price signal.
 */
export function isWashTrade(farmerPhone: string | null | undefined, buyerPhone: string | null | undefined): boolean {
  return !!farmerPhone && !!buyerPhone && farmerPhone === buyerPhone;
}

/** Who stands behind a deal key: the pair of accounts, and whether they are one person. */
export interface DealParties {
  pair: string;
  linked: boolean;
}

export interface CropCtx {
  now: number;
  /** commodities.clockType === 'perishable'. */
  perishable: boolean;
  /** The price area asked for, or null for all of Ghana. */
  regionCode: string | null;
  /** Every region's centre, for the nearest-market fallback. */
  regions: Array<{ code: string; name: string; lat: number; lng: number }>;
  /** Weight factor for a reporter key at a moment: ramp times reliability, 0 when paused. Default 1. */
  reporterFactor?: (key: string, asOf: number) => number;
  /** The accounts behind 'deal:<id>'. Null when unknown (then the deal stands alone). */
  dealParties?: (key: string) => DealParties | null;
  /** Reporters sharing a phone count as one: maps a key to the identity that stands behind it. */
  identityOf?: (key: string) => string;
  /** True on a practice server: every F2M line is labelled 'practice'. */
  practice: boolean;
}

export interface DayEval {
  asOf: number;
  /** 'sparse' is 0 or 1 reporters: not enough for a range. */
  state: 'confirmed' | 'thin' | 'sparse';
  pricePerKg: number | null;
  low: number | null;
  high: number | null;
  nReports: number;
  nReporters: number;
  kinds: Array<'deal' | 'report' | 'ask'>;
  /** The kind carrying the most weight. */
  dominantKind: 'deal' | 'report' | 'ask' | null;
  /** Votes that came from a row with no reporter key. */
  unattributed: number;
  newestAt: number | null;
  /** Rows kept out for being far from the usual price. */
  heldOut: number;
  rejectedOut: number;
}

const dayStr = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/**
 * A day as a person would say it ("9 Dec", or "31 Oct 2025" when it is not this year), for the
 * sentences that web, USSD and voice read out. The structured `day` fields stay ISO for screens.
 */
const spoken = (day: string, now: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  const thisYear = d.getUTCFullYear() === new Date(now).getUTCFullYear();
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
};
const dayIndex = (ms: number) => Math.floor(ms / DAY);

/** The moment to evaluate `daysBack` days ago: now for 0, the last millisecond of that UTC day otherwise. */
const asOfFor = (now: number, daysBack: number) => (daysBack === 0 ? now : (dayIndex(now) - daysBack + 1) * DAY - 1);

function plainMedian(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

// ── Outlier rules ───────────────────────────────────────────────────────────

/**
 * The "usual price" that the outlier rules compare against: the weighted median of F2M's own evidence
 * (deals, reports, asks) over the last 90 days, recent evidence counting more. Null when there is none.
 */
export function baselineMedian(rows: Array<Pick<BoardRow, 'pricePerKg' | 'source' | 'dataset' | 'status' | 'observedAt'>>, asOf: number): number | null {
  const firm: Array<{ v: number; w: number }> = [];
  const soft: Array<{ v: number; w: number }> = [];
  for (const r of rows) {
    const c = classify(r);
    if (c === 'official' || c === 'practice' || c === 'excluded') continue;
    const age = (asOf - r.observedAt) / DAY;
    if (age < 0 || age > BASELINE_DAYS) continue;
    (isFirm(c) ? firm : soft).push({ v: r.pricePerKg, w: SOURCE_WEIGHT[r.source] * 0.5 ** (age / BASELINE_HALF_LIFE_DAYS) });
  }
  // Asks and offers speak for at most their capped share here too, or a flood of them would set "the usual price".
  const firmW = firm.reduce((s, i) => s + i.w, 0);
  const softW = soft.reduce((s, i) => s + i.w, 0);
  const limit = (SOFT_CAP_SHARE / (1 - SOFT_CAP_SHARE)) * firmW;
  const k = firmW > 0 && softW > limit ? limit / softW : 1;
  const items = [...firm, ...soft.map((i) => ({ v: i.v, w: i.w * k }))];
  return items.length === 0 ? null : weightedQuantile(items, 0.5);
}

/** How a price compares with the usual: 'ok', 'hold' (beyond HOLD_FACTOR) or 'reject' (beyond REJECT_FACTOR). */
export function outlierVerdict(pricePerKg: number, baseline: number | null): 'ok' | 'hold' | 'reject' {
  if (baseline === null || baseline <= 0) return 'ok';
  const ratio = pricePerKg / baseline;
  if (ratio > REJECT_FACTOR || ratio < 1 / REJECT_FACTOR) return 'reject';
  if (ratio > HOLD_FACTOR || ratio < 1 / HOLD_FACTOR) return 'hold';
  return 'ok';
}

/**
 * Reporters' weight at a moment: from RAMP_START_WEIGHT to 1 over RAMP_DAYS from the day they were
 * appointed, times a reliability factor that runs from RELIABILITY_FLOOR (reliability 0) to 1
 * (reliability 1). A paused reporter has no weight. (Documented for staff in priceReporters.ts.)
 */
export function reporterFactor(r: { rampStart: number; reliability: number; status: 'active' | 'paused' }, asOf: number): number {
  if (r.status !== 'active') return 0;
  const progress = Math.min(1, Math.max(0, (asOf - r.rampStart) / (RAMP_DAYS * DAY)));
  const ramp = RAMP_START_WEIGHT + (1 - RAMP_START_WEIGHT) * progress;
  const reliability = RELIABILITY_FLOOR + (1 - RELIABILITY_FLOOR) * Math.min(1, Math.max(0, r.reliability));
  return ramp * reliability;
}

// ── One day, as the board would have read it ───────────────────────────────

interface Vote {
  identity: string;
  day: number;
  v: number;
  kind: 'deal' | 'report' | 'ask';
  w: number;
  rows: number;
  unattributed: boolean;
  t: number;
}

/** Scale weights so that no identity exceeds its cap and asks together stay under theirs. Iterates to a fixed point. */
function capWeights(votes: Vote[]): void {
  /** Scale the asks down to their share; returns how much they shrank (0 when already within it). */
  const capSoft = (): number => {
    const soft = votes.filter((v) => v.kind === 'ask').reduce((s, v) => s + v.w, 0);
    const firm = votes.reduce((s, v) => s + v.w, 0) - soft;
    // Relative tolerance: when the two caps cannot both hold, the loop shrinks every weight towards zero.
    if (!(firm > 0 && soft > (SOFT_CAP_SHARE / (1 - SOFT_CAP_SHARE)) * firm * (1 + 1e-9))) return 0;
    const k = ((SOFT_CAP_SHARE / (1 - SOFT_CAP_SHARE)) * firm) / soft;
    for (const v of votes) if (v.kind === 'ask') v.w *= k;
    return 1 - k;
  };
  for (let iter = 0; iter < 40; iter += 1) {
    let changed = capSoft();
    const total = votes.reduce((s, v) => s + v.w, 0);
    const sums = new Map<string, number>();
    for (const v of votes) sums.set(v.identity, (sums.get(v.identity) ?? 0) + v.w);
    // With fewer than four people nobody can sit under a quarter: the share is then an equal split.
    const share = Math.max(REPORTER_CAP_SHARE, 1 / sums.size);
    const limit = share * total;
    for (const [identity, sum] of sums) {
      if (sum > limit * (1 + 1e-9)) {
        const k = limit / sum;
        for (const v of votes) if (v.identity === identity) v.w *= k;
        changed += 1 - k;
      }
    }
    if (changed < 1e-9) break;
  }
  // When both caps cannot hold at once (one firm source among many asking people), the asks' cap wins:
  // asks never carry more than their share, so they never set the figure on their own.
  capSoft();
}

function evaluateDay(rows: BoardRow[], ctx: CropCtx, asOf: number): DayEval {
  const windowDays = ctx.perishable ? PERISHABLE_WINDOW_DAYS : DURABLE_WINDOW_DAYS;
  const halfLife = ctx.perishable ? PERISHABLE_HALF_LIFE_DAYS : DURABLE_HALF_LIFE_DAYS;
  const upToNow = rows.filter((r) => r.observedAt <= asOf);
  const here = ctx.regionCode ? upToNow.filter((r) => r.regionCode === ctx.regionCode) : upToNow;
  // The usual price: this area's own evidence when it has some, else all of Ghana's.
  const regional = baselineMedian(here, asOf);
  const baseline = here.filter((r) => isFirmOrSoft(r)).length >= 3 && regional !== null ? regional : baselineMedian(upToNow, asOf);

  let heldOut = 0;
  let rejectedOut = 0;
  const kept: Array<{ row: BoardRow; kind: 'deal' | 'report' | 'ask' }> = [];
  for (const row of here) {
    const c = classify(row);
    if (c === 'official' || c === 'practice' || c === 'excluded') continue;
    const age = (asOf - row.observedAt) / DAY;
    if (age < 0 || age >= windowDays) continue;
    const verdict = outlierVerdict(row.pricePerKg, baseline);
    if (verdict === 'reject') {
      rejectedOut += 1;
      continue;
    }
    // Far from usual: only money that changed hands, or a report a person confirmed, still counts.
    if (verdict === 'hold' && !isFirm(c)) {
      heldOut += 1;
      continue;
    }
    kept.push({ row, kind: c as 'deal' | 'report' | 'ask' });
  }

  // Who stands behind each row. Deals between the same two accounts within DEAL_PAIR_DAYS are one report;
  // a deal between accounts that are one person is not a report at all.
  const identities = new Map<string, string>();
  const dealsByPair = new Map<string, Array<{ row: BoardRow }>>();
  const dropped = new Set<string>();
  for (const { row, kind } of kept) {
    if (kind === 'deal' && row.reporterKey) {
      const parties = ctx.dealParties?.(row.reporterKey) ?? null;
      if (parties?.linked) {
        dropped.add(row.id);
        continue;
      }
      if (parties) {
        const list = dealsByPair.get(parties.pair) ?? [];
        list.push({ row });
        dealsByPair.set(parties.pair, list);
        continue;
      }
    }
    identities.set(row.id, row.reporterKey ? (ctx.identityOf?.(row.reporterKey) ?? row.reporterKey) : `anon:${row.id}`);
  }
  for (const [pair, list] of dealsByPair) {
    list.sort((a, b) => a.row.observedAt - b.row.observedAt);
    let clusterStart = -Infinity;
    for (const { row } of list) {
      if (row.observedAt - clusterStart > DEAL_PAIR_DAYS * DAY) clusterStart = row.observedAt;
      identities.set(row.id, `pair:${pair}:${clusterStart}`);
    }
  }

  // One vote per reporter per day: the median of what that person said that day, as the firmest kind they used.
  const groups = new Map<string, Array<{ row: BoardRow; kind: 'deal' | 'report' | 'ask' }>>();
  for (const k of kept) {
    if (dropped.has(k.row.id)) continue;
    const key = `${identities.get(k.row.id)}|${dayIndex(k.row.observedAt)}`;
    const list = groups.get(key) ?? [];
    list.push(k);
    groups.set(key, list);
  }
  let votes: Vote[] = [];
  for (const list of groups.values()) {
    const rank = { deal: 3, report: 2, ask: 1 } as const;
    const best = [...list].sort((a, b) => rank[b.kind] - rank[a.kind] || SOURCE_WEIGHT[b.row.source] - SOURCE_WEIGHT[a.row.source])[0]!;
    const top = list.filter((x) => x.kind === best.kind);
    const t = Math.max(...top.map((x) => x.row.observedAt));
    const anon = !best.row.reporterKey;
    const factor = (best.row.reporterKey && ctx.reporterFactor ? ctx.reporterFactor(best.row.reporterKey, asOf) : 1) * (anon ? UNATTRIBUTED_FACTOR : 1);
    votes.push({
      identity: identities.get(best.row.id)!,
      day: dayIndex(best.row.observedAt),
      v: plainMedian(top.map((x) => x.row.pricePerKg)),
      kind: best.kind,
      w: SOURCE_WEIGHT[best.row.source] * 0.5 ** (Math.max(0, asOf - t) / DAY / halfLife) * factor,
      rows: list.length,
      unattributed: anon,
      t,
    });
  }
  votes = votes.filter((v) => v.w > 0);

  // A robust z-score screen once there are enough people for it to mean something.
  if (new Set(votes.map((v) => v.identity)).size >= MAD_MIN_REPORTERS) {
    const med = plainMedian(votes.map((v) => v.v));
    const mad = plainMedian(votes.map((v) => Math.abs(v.v - med)));
    if (mad > 0) votes = votes.filter((v) => Math.abs((0.6745 * (v.v - med)) / mad) <= MAD_Z_CUTOFF);
  }

  const empty: DayEval = {
    asOf, state: 'sparse', pricePerKg: null, low: null, high: null, nReports: 0, nReporters: 0, kinds: [], dominantKind: null,
    unattributed: 0, newestAt: null, heldOut, rejectedOut,
  };
  if (votes.length === 0) return empty;

  capWeights(votes);
  const nReporters = new Set(votes.map((v) => v.identity)).size;
  const firm = votes.some((v) => v.kind !== 'ask');
  const state: DayEval['state'] = nReporters >= CONFIRMED_MIN_REPORTERS && firm ? 'confirmed' : nReporters >= THIN_MIN_REPORTERS ? 'thin' : 'sparse';
  const kindWeight = { deal: 0, report: 0, ask: 0 };
  for (const v of votes) kindWeight[v.kind] += v.w;
  const dominantKind = (['deal', 'report', 'ask'] as const).reduce((a, b) => (kindWeight[b] > kindWeight[a] ? b : a));
  const base: DayEval = {
    ...empty,
    state,
    nReports: votes.reduce((s, v) => s + v.rows, 0),
    nReporters,
    kinds: (['deal', 'report', 'ask'] as const).filter((k) => votes.some((v) => v.kind === k)),
    dominantKind,
    unattributed: votes.filter((v) => v.unattributed).length,
    newestAt: Math.max(...votes.map((v) => v.t)),
  };
  if (state === 'sparse') return base; // one person's number is not a range
  const items = votes.map((v) => ({ v: v.v, w: v.w }));
  const median = weightedQuantile(items, 0.5);
  return {
    ...base,
    pricePerKg: Math.round(median),
    low: Math.round(Math.min(weightedQuantile(items, 0.25), median * (1 - BAND_MIN_FRACTION))),
    high: Math.round(Math.max(weightedQuantile(items, 0.75), median * (1 + BAND_MIN_FRACTION))),
  };
}

const isFirmOrSoft = (r: BoardRow) => {
  const c = classify(r);
  return c === 'deal' || c === 'report' || c === 'ask';
};

// ── One crop ────────────────────────────────────────────────────────────────

export interface LineCore {
  pricePerKg: number | null;
  low: number;
  high: number;
  day: string;
  ageDays: number;
  n: number;
  kind: ProvenanceKind;
  /** The market, when the line rests on one. */
  market: string | null;
  /** For a published line, which dataset. */
  dataset: string | null;
}

export interface CropResult {
  status: BoardStatus;
  headline: {
    pricePerKg: number | null;
    low: number;
    high: number;
    day: string;
    ageDays: number;
    nReports: number;
    nReporters: number;
    kinds: Array<'deal' | 'report' | 'ask'>;
    /** Reports in it with no named reporter: each counted as its own person at half weight. */
    unattributed: number;
  } | null;
  change: { pct: number; fromDay: string } | null;
  lastConfirmed: { day: string; pricePerKg: number } | null;
  observed: LineCore | null;
  official: LineCore | null;
  nearest: {
    regionCode: string;
    name: string;
    distanceKm: number;
    status: 'confirmed' | 'thin';
    pricePerKg: number | null;
    low: number;
    high: number;
    day: string;
    kind: ProvenanceKind;
  } | null;
  series: Array<{ day: string; pricePerKg: number | null; n: number; status: 'confirmed' | 'thin' }>;
  /** Rows kept out of today's figure for being far from the usual price. */
  heldOut: number;
  rejectedOut: number;
}

const ageDaysOf = (now: number, t: number) => Math.max(0, dayIndex(now) - dayIndex(t));

function headlineOf(ev: DayEval, now: number): NonNullable<CropResult['headline']> {
  return {
    pricePerKg: ev.state === 'confirmed' ? ev.pricePerKg : null,
    low: ev.low!,
    high: ev.high!,
    day: dayStr(ev.newestAt!),
    ageDays: ageDaysOf(now, ev.newestAt!),
    nReports: ev.nReports,
    nReporters: ev.nReporters,
    kinds: ev.kinds,
    unattributed: ev.unattributed,
  };
}

/** The newest published figure for one area: the median of the newest day's rows from the published datasets. */
function officialLine(rows: BoardRow[], regionCode: string | null, now: number): LineCore | null {
  const mine = rows.filter((r) => classify(r) === 'official' && r.observedAt <= now && (!regionCode || r.regionCode === regionCode));
  if (mine.length === 0) return null;
  const newest = Math.max(...mine.map((r) => r.observedAt));
  // One dataset speaks at a time: the one with the newest data.
  const dataset = mine.find((r) => r.observedAt === newest)!.dataset!;
  const day = dayIndex(newest);
  const todays = mine.filter((r) => r.dataset === dataset && dayIndex(r.observedAt) === day);
  const items = todays.map((r) => ({ v: r.pricePerKg, w: 1 }));
  const markets = new Set(todays.map((r) => r.market).filter(Boolean));
  return {
    pricePerKg: Math.round(weightedQuantile(items, 0.5)),
    low: Math.round(weightedQuantile(items, 0.25)),
    high: Math.round(weightedQuantile(items, 0.75)),
    day: dayStr(newest),
    ageDays: ageDaysOf(now, newest),
    n: todays.length,
    kind: 'official',
    market: markets.size === 1 ? [...markets][0]! : null,
    dataset,
  };
}

/** The practice simulation's own figure, so a practice screen is not empty. Never a gate input. */
function practiceLine(rows: BoardRow[], ctx: CropCtx): LineCore | null {
  const windowMs = (ctx.perishable ? PERISHABLE_WINDOW_DAYS : DURABLE_WINDOW_DAYS) * DAY;
  const mine = rows.filter(
    (r) => classify(r) === 'practice' && r.observedAt <= ctx.now && ctx.now - r.observedAt < windowMs && (!ctx.regionCode || r.regionCode === ctx.regionCode),
  );
  if (mine.length === 0) return null;
  const items = mine.map((r) => ({ v: r.pricePerKg, w: 1 }));
  const newest = Math.max(...mine.map((r) => r.observedAt));
  return {
    pricePerKg: Math.round(weightedQuantile(items, 0.5)),
    low: Math.round(weightedQuantile(items, 0.25)),
    high: Math.round(weightedQuantile(items, 0.75)),
    day: dayStr(newest),
    ageDays: ageDaysOf(ctx.now, newest),
    n: mine.length,
    kind: 'practice',
    market: null,
    dataset: null,
  };
}

/**
 * Everything the board says about one crop in one area, from its observations. Pure: no database, no clock
 * (`ctx.now`), no words. `rows` are the crop's observations of every region (the outlier rules and the
 * nearest-market fallback need the others); published-source rows may be included and are used for the
 * `official` line only.
 */
export function evaluateCrop(rows: BoardRow[], ctx: CropCtx): CropResult {
  const staleDays = ctx.perishable ? STALE_DAYS_PERISHABLE : STALE_DAYS_DURABLE;
  const memo = new Map<number, DayEval>();
  const at = (daysBack: number): DayEval => {
    let ev = memo.get(daysBack);
    if (!ev) {
      ev = evaluateDay(rows, ctx, asOfFor(ctx.now, daysBack));
      memo.set(daysBack, ev);
    }
    return ev;
  };

  const today = at(0);
  const official = officialLine(rows, ctx.regionCode, ctx.now);

  let lastConfirmed: CropResult['lastConfirmed'] = null;
  if (today.state !== 'confirmed') {
    for (let d = 1; d <= staleDays; d += 1) {
      const ev = at(d);
      if (ev.state === 'confirmed') {
        lastConfirmed = { day: dayStr(asOfFor(ctx.now, d)), pricePerKg: ev.pricePerKg! };
        break;
      }
    }
  }
  const status: BoardStatus = today.state === 'confirmed' ? 'confirmed' : today.state === 'thin' ? 'thin' : lastConfirmed ? 'stale' : 'none';

  // The arrow needs two confirmed days: today and yesterday.
  const yesterday = at(1);
  const change =
    today.state === 'confirmed' && yesterday.state === 'confirmed'
      ? { pct: today.pricePerKg! / yesterday.pricePerKg! - 1, fromDay: dayStr(asOfFor(ctx.now, 1)) }
      : null;

  const series: CropResult['series'] = [];
  for (let d = SERIES_DAYS - 1; d >= 0; d -= 1) {
    const ev = at(d);
    if (ev.state === 'confirmed' || ev.state === 'thin') {
      series.push({ day: dayStr(asOfFor(ctx.now, d)), pricePerKg: ev.state === 'confirmed' ? ev.pricePerKg : null, n: ev.nReports, status: ev.state });
    }
  }

  const headline = today.state === 'sparse' ? null : headlineOf(today, ctx.now);
  let observed: LineCore | null =
    today.state === 'sparse'
      ? null
      : {
          pricePerKg: headline!.pricePerKg,
          low: headline!.low,
          high: headline!.high,
          day: headline!.day,
          ageDays: headline!.ageDays,
          n: today.nReports,
          kind: ctx.practice ? 'practice' : today.dominantKind!,
          market: null,
          dataset: null,
        };
  if (!observed && ctx.practice) observed = practiceLine(rows, ctx);

  // Nowhere near enough here: say what the nearest place with reports says, labelled as another place.
  let nearest: CropResult['nearest'] = null;
  if (ctx.regionCode && (status === 'none' || status === 'stale')) {
    const me = ctx.regions.find((r) => r.code === ctx.regionCode);
    if (me) {
      const others = ctx.regions
        .filter((r) => r.code !== me.code)
        .map((r) => ({ r, km: haversineKm(me, r) }))
        .sort((a, b) => a.km - b.km);
      for (const wanted of ['confirmed', 'thin'] as const) {
        for (const { r, km } of others) {
          const ev = evaluateDay(rows, { ...ctx, regionCode: r.code }, ctx.now);
          if (ev.state !== wanted) continue;
          nearest = {
            regionCode: r.code,
            name: r.name,
            distanceKm: Math.round(km),
            status: wanted,
            pricePerKg: wanted === 'confirmed' ? ev.pricePerKg : null,
            low: ev.low!,
            high: ev.high!,
            day: dayStr(ev.newestAt!),
            kind: ctx.practice ? 'practice' : ev.dominantKind!,
          };
          break;
        }
        if (nearest) break;
      }
    }
  }

  return { status, headline, change, lastConfirmed, observed, official, nearest, series, heldOut: today.heldOut, rejectedOut: today.rejectedOut };
}

// ── The board, from the database ───────────────────────────────────────────

export interface BoardUnit {
  code: string;
  name: string;
  kgPerUnit: number;
}

/** One price with where it came from (the provenance block of docs/plans/intelligence.md, section 4.3). */
export interface Line {
  pricePerKg: number | null;
  low: number;
  high: number;
  day: string;
  ageDays: number;
  n: number;
  kind: ProvenanceKind;
  place: string;
  /** Prices are always normalised to kg. */
  unit: 'kg';
  /** 'f2m', 'f2m-estimate', or the published dataset ('mofa-srid', 'wfp'). */
  source: string;
  /** For a published source: when F2M last fetched it successfully, and the newest date in its data. */
  updatedAt: number | null;
  dataThrough: string | null;
  /** The credit a published line must carry, in the reader's language. */
  credit: string | null;
  /** A published line older than the crop's stale limit: say so plainly, never lead with it. */
  old: boolean;
}

export interface BoardCrop {
  commodityCode: string;
  commodityName: string;
  perishable: boolean;
  unit: BoardUnit | null;
  status: BoardStatus;
  headline:
    | (Omit<NonNullable<CropResult['headline']>, 'pricePerKg'> & { pricePerKg: number | null; pricePerUnit: number | null })
    | null;
  change: CropResult['change'];
  lastConfirmed: CropResult['lastConfirmed'];
  lines: { observed: Line | null; official: Line | null; estimate: Line | null };
  nearest: CropResult['nearest'];
  series: CropResult['series'];
  sentence: string;
  sparklineSentence: string;
}

export interface Board {
  generatedAt: number;
  simulated: boolean;
  regionCode: string | null;
  crops: BoardCrop[];
}

function primaryUnit(commodityId: string): BoardUnit | null {
  const all = listUnits(commodityId);
  const formal = all.filter((u) => !u.isInformal);
  const pool = formal.length > 0 ? formal : all;
  const unit = [...pool].sort((a, b) => b.kgPerUnit - a.kgPerUnit)[0];
  return unit ? { code: unit.code, name: t('en', unit.nameKey), kgPerUnit: unit.kgPerUnit } : null;
}

const CHUNK = 400;
async function inChunks<T>(ids: string[], load: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...(await load(ids.slice(i, i + CHUNK))));
  return out;
}

/** Everything the engine needs to know about the people behind reporter keys, read once for all crops. */
async function loadPeople(rows: BoardRow[]) {
  const keys = new Set(rows.map((r) => r.reporterKey).filter((k): k is string => !!k));
  const idsOf = (prefix: string) => [...keys].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));

  const reporters = await db.select().from(priceReporters);
  const reporterById = new Map(reporters.map((r) => [`reporter:${r.id}`, r]));

  const farmerPhones = new Map(
    (await inChunks(idsOf('farmer:'), (p) => db.select({ id: farmers.id, phone: farmers.phone }).from(farmers).where(inArray(farmers.id, p)))).map((f) => [f.id, f.phone]),
  );
  const buyerPhones = new Map(
    (await inChunks(idsOf('buyer:'), (p) => db.select({ id: buyers.id, phone: buyers.phone }).from(buyers).where(inArray(buyers.id, p)))).map((b) => [b.id, b.phone]),
  );
  const dealRows = await inChunks(idsOf('deal:'), (p) =>
    db.select({ id: contracts.id, buyerId: contracts.buyerId, farmerId: contracts.farmerId }).from(contracts).where(inArray(contracts.id, p)),
  );
  const dealBuyerIds = [...new Set(dealRows.map((d) => d.buyerId))].filter((id) => !buyerPhones.has(id));
  const dealFarmerIds = [...new Set(dealRows.map((d) => d.farmerId))].filter((id) => !farmerPhones.has(id));
  for (const b of await inChunks(dealBuyerIds, (p) => db.select({ id: buyers.id, phone: buyers.phone }).from(buyers).where(inArray(buyers.id, p)))) buyerPhones.set(b.id, b.phone);
  for (const f of await inChunks(dealFarmerIds, (p) => db.select({ id: farmers.id, phone: farmers.phone }).from(farmers).where(inArray(farmers.id, p)))) farmerPhones.set(f.id, f.phone);
  const deals = new Map(dealRows.map((d) => [`deal:${d.id}`, d]));

  const identityOf = (key: string): string => {
    if (key.startsWith('reporter:')) {
      const r = reporterById.get(key);
      return r ? `phone:${r.phone}` : key;
    }
    if (key.startsWith('farmer:')) {
      const phone = farmerPhones.get(key.slice(7));
      return phone ? `phone:${phone}` : key;
    }
    if (key.startsWith('buyer:')) {
      const phone = buyerPhones.get(key.slice(6));
      return phone ? `phone:${phone}` : key;
    }
    return key;
  };
  return {
    identityOf,
    reporterFactor: (key: string, asOf: number) => {
      const r = reporterById.get(key);
      return r ? reporterFactor(r, asOf) : 1;
    },
    dealParties: (key: string): DealParties | null => {
      const d = deals.get(key);
      if (!d) return null;
      const fp = farmerPhones.get(d.farmerId);
      const bp = buyerPhones.get(d.buyerId);
      return { pair: `${d.buyerId}|${d.farmerId}`, linked: isWashTrade(fp, bp) };
    },
  };
}

/**
 * Each published source's newest stretch for each crop: its 90 days up to its newest accepted row,
 * however old that is. One query for every crop and source together.
 */
export async function publishedStretches(): Promise<Array<typeof priceObservations.$inferSelect>> {
  const newestPerSet = db
    .select({ commodityId: priceObservations.commodityId, dataset: priceObservations.dataset, newest: sql<number>`max(${priceObservations.observedAt})`.as('newest') })
    .from(priceObservations)
    .where(and(inArray(priceObservations.dataset, Object.keys(OFFICIAL_DATASETS)), eq(priceObservations.status, 'accepted')))
    .groupBy(priceObservations.commodityId, priceObservations.dataset)
    .as('newest_per_set');
  return (
    await db
      .select({ row: priceObservations })
      .from(priceObservations)
      .innerJoin(newestPerSet, and(eq(priceObservations.commodityId, newestPerSet.commodityId), eq(priceObservations.dataset, newestPerSet.dataset)))
      .where(and(eq(priceObservations.status, 'accepted'), gte(priceObservations.observedAt, sql`${newestPerSet.newest} - ${sql.raw(String(90 * DAY))}`)))
  ).map((r) => r.row);
}

export async function buildBoard(opts: { regionCode?: string | null; locale?: string; now?: number; simulated?: boolean } = {}): Promise<Board> {
  const now = opts.now ?? Date.now();
  const locale = opts.locale ?? 'en';
  const regionCode = opts.regionCode ?? null;
  if (regionCode) getRegion(regionCode); // an unknown region is a 404, not an empty board

  // F2M's own evidence and any practice rows: far enough back for the 90-day baseline of a day a month ago.
  const since = now - (BASELINE_DAYS + STALE_DAYS_DURABLE + DURABLE_WINDOW_DAYS) * DAY;
  const recent = await db
    .select()
    .from(priceObservations)
    .where(and(gte(priceObservations.observedAt, since), eq(priceObservations.status, 'accepted')));
  // Published sources: the newest stretch of each, however old (the board says how old).
  const published = await publishedStretches();
  const seen = new Set<string>();
  const toRow = (r: typeof priceObservations.$inferSelect): BoardRow => ({
    id: r.id,
    regionCode: r.regionCode,
    market: r.market,
    pricePerKg: r.pricePerKg,
    source: r.source,
    dataset: r.dataset,
    reporterKey: r.reporterKey,
    status: r.status,
    observedAt: r.observedAt,
  });
  const all: Array<BoardRow & { commodityId: string }> = [];
  for (const r of [...recent, ...published]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    all.push({ ...toRow(r), commodityId: r.commodityId });
  }
  const people = await loadPeople(all);
  const fetches = new Map((await getFetches()).map((f) => [f.source, f]));
  const regionPoints = listRegions().map((r) => ({ code: r.code, name: t('en', r.nameKey), lat: r.lat, lng: r.lng }));
  const place = regionCode ? t(locale, getRegion(regionCode).nameKey) : t(locale, 'price.board.place.national');
  // Wherever practice prices may count (the practice server, demo mode) every F2M line is labelled practice, whatever the caller said.
  const simulated = (opts.simulated ?? false) || practicePricesCount();

  // Every crop's estimate in one query.
  const estimates = await estimatePrices(listCommodities().map((c) => c.id), { regionCode, now });

  const crops: BoardCrop[] = [];
  for (const commodity of listCommodities()) {
    const rows = all.filter((r) => r.commodityId === commodity.id);
    const perishable = commodity.clockType === 'perishable';
    const ctx: CropCtx = {
      now,
      perishable,
      regionCode,
      regions: regionPoints,
      reporterFactor: people.reporterFactor,
      dealParties: people.dealParties,
      identityOf: people.identityOf,
      practice: simulated,
    };
    const result = evaluateCrop(rows, ctx);
    const unit = primaryUnit(commodity.id);
    const staleDays = perishable ? STALE_DAYS_PERISHABLE : STALE_DAYS_DURABLE;
    const toLine = (l: LineCore | null, extra: Partial<Line> = {}): Line | null =>
      l && {
        pricePerKg: l.pricePerKg,
        low: l.low,
        high: l.high,
        day: l.day,
        ageDays: l.ageDays,
        n: l.n,
        kind: l.kind,
        place: l.market ?? place,
        unit: 'kg',
        source: 'f2m',
        updatedAt: null,
        dataThrough: null,
        credit: null,
        old: false,
        ...extra,
      };
    let official: Line | null = null;
    if (result.official) {
      const meta = OFFICIAL_DATASETS[result.official.dataset!]!;
      const fetch = fetches.get(meta.fetchSource);
      official = toLine(result.official, {
        source: result.official.dataset!,
        updatedAt: fetch?.lastOkAt ?? null,
        dataThrough: fetch?.lastDataDate ?? result.official.day,
        credit: t(locale, meta.creditKey),
        old: result.official.ageDays > staleDays,
      });
    }
    let estimateLine: Line | null = null;
    const estimate = estimates.get(commodity.id) ?? null;
    if (estimate && estimate.confidence !== 'reference') {
      const newest = estimate.newestAt;
      estimateLine = toLine(
        {
          pricePerKg: estimate.pricePerKg,
          low: estimate.lowPerKg,
          high: estimate.highPerKg,
          day: dayStr(newest),
          ageDays: ageDaysOf(now, newest),
          n: estimate.count,
          kind: simulated ? 'practice' : 'estimate',
          market: null,
          dataset: null,
        },
        { source: 'f2m-estimate', place: estimate.scope === 'region' ? place : t(locale, 'price.board.place.national') },
      );
    }
    const headline = result.headline && {
      ...result.headline,
      pricePerUnit: unit && result.headline.pricePerKg !== null ? Math.round(result.headline.pricePerKg * unit.kgPerUnit) : null,
    };
    const crop: BoardCrop = {
      commodityCode: commodity.code,
      commodityName: t(locale, commodity.nameKey),
      perishable,
      unit,
      status: result.status,
      headline,
      change: result.change,
      lastConfirmed: result.lastConfirmed,
      lines: { observed: toLine(result.observed), official, estimate: estimateLine },
      nearest: result.nearest,
      series: result.series,
      sentence: '',
      sparklineSentence: '',
    };
    crop.sentence = boardSentence(crop, locale, place, now);
    crop.sparklineSentence = sparklineSentence(crop, locale, now);
    crops.push(crop);
  }
  return { generatedAt: now, simulated, regionCode, crops };
}

// ── Words ───────────────────────────────────────────────────────────────────

/**
 * One sentence (or two) about a crop, built from catalogue keys, so the web, USSD and voice say the same
 * thing. It states what is known and from how many people; it never says what to do about it.
 */
export function boardSentence(crop: BoardCrop, locale: string, place: string, now = Date.now()): string {
  const say = (day: string) => spoken(day, now);
  const base = { crop: crop.commodityName, place };
  const money = (p: number) => formatGhs(p);
  const parts: string[] = [];
  const h = crop.headline;
  if (crop.status === 'confirmed' && h && h.pricePerKg !== null) {
    parts.push(t(locale, 'price.board.sentence.confirmed', { ...base, date: say(h.day), price: money(h.pricePerKg), low: money(h.low), high: money(h.high), n: h.nReports, k: h.nReporters }));
    if (crop.change) {
      const pct = Math.round(Math.abs(crop.change.pct) * 100);
      const key = pct < FLAT_PCT ? 'flat' : crop.change.pct > 0 ? 'up' : 'down';
      parts.push(t(locale, `price.board.change.${key}`, { pct, date: say(crop.change.fromDay) }));
    }
    if (h.unattributed > 0) parts.push(t(locale, 'price.board.unattributed', { count: h.unattributed }));
  } else if (crop.status === 'thin' && h) {
    parts.push(t(locale, 'price.board.sentence.thin', { ...base, low: money(h.low), high: money(h.high), n: h.nReports, k: h.nReporters }));
    if (h.unattributed > 0) parts.push(t(locale, 'price.board.unattributed', { count: h.unattributed }));
  } else if (crop.status === 'stale' && crop.lastConfirmed) {
    parts.push(t(locale, 'price.board.sentence.stale', { ...base, date: say(crop.lastConfirmed.day), price: money(crop.lastConfirmed.pricePerKg) }));
  } else if (crop.lines.observed?.kind === 'practice' && crop.lines.observed.pricePerKg !== null) {
    parts.push(t(locale, 'price.board.sentence.practice', { ...base, date: say(crop.lines.observed.day), price: money(crop.lines.observed.pricePerKg) }));
  } else {
    parts.push(t(locale, 'price.board.sentence.none', base));
  }
  if (crop.status === 'none' || crop.status === 'stale') {
    const n = crop.nearest;
    if (n) {
      parts.push(
        n.status === 'confirmed' && n.pricePerKg !== null
          ? t(locale, 'price.board.sentence.nearest.confirmed', { name: n.name, km: n.distanceKm, date: say(n.day), price: money(n.pricePerKg) })
          : t(locale, 'price.board.sentence.nearest.thin', { name: n.name, km: n.distanceKm, date: say(n.day), low: money(n.low), high: money(n.high) }),
      );
    }
    const o = crop.lines.official;
    if (o && o.pricePerKg !== null) {
      parts.push(t(locale, o.old ? 'price.board.official.old' : 'price.board.official.current', { date: say(o.day), price: money(o.pricePerKg), credit: o.credit ?? '' }).trim());
    }
  }
  return parts.join(' ');
}

/** The sparkline in words, for a screen reader or a voice. */
export function sparklineSentence(crop: BoardCrop, locale: string, now = Date.now()): string {
  const say = (day: string) => spoken(day, now);
  const points = crop.series.filter((p) => p.pricePerKg !== null) as Array<{ day: string; pricePerKg: number }>;
  if (points.length === 0) return t(locale, 'price.board.spark.none');
  if (points.length === 1) return t(locale, 'price.board.spark.one', { price: formatGhs(points[0]!.pricePerKg), date: say(points[0]!.day) });
  const values = points.map((p) => p.pricePerKg);
  return t(locale, 'price.board.spark', {
    from: say(points[0]!.day),
    to: say(points[points.length - 1]!.day),
    first: formatGhs(values[0]!),
    last: formatGhs(values[values.length - 1]!),
    min: formatGhs(Math.min(...values)),
    max: formatGhs(Math.max(...values)),
  });
}

