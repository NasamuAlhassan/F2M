import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { priceObservations } from '../db/schema';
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
