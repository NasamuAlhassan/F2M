import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../db/client';
import { contracts, deliveryJobs, farmers, lots, payments } from '../db/schema';
import { allJournalsBalanced } from './ledger';
import { pilotSummary } from './pilotSummary';
import { buildBoard } from './priceBoard';
import { getCommodityById } from './registries';
import { orderTotal } from './settlement';

/**
 * F2M's impact on one screen (the public /impact page): what the market has done, in aggregates
 * only. No name, phone number or id leaves here: counts, sums, shares and medians, by crop and by
 * language at the finest.
 *
 * Built on the reviewers' pilot summary (pilotSummary) and the same tables. It says nothing about
 * income against a middleman's price or losses avoided: F2M holds no farm-gate prices, and no loss
 * figure is stated without a source (docs/OVERVIEW.md).
 */

/**
 * F2M has no real users yet: every trade counted here was made by made-up people (the demo world,
 * the practice simulation). The page says "Simulated data" at the top while this is true. Turn it
 * off only once real trades are counted apart from the simulation.
 */
export const IMPACT_SIMULATED = true;

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
/** The trades-per-week sparkline: this many weeks, the current one last. */
export const IMPACT_WEEKS = 8;

export interface ImpactSummary {
  asOf: number;
  simulated: boolean;
  trades: {
    completed: number;
    tonnes: number;
    /** Pesewas: the goods' value of the completed trades. */
    value: number;
    /** Completed trades per week, oldest first; the last is the week to date. */
    weekly: number[];
  };
  people: { farmers: number; buyers: number; drivers: number };
  /** How listings were made: the basic-phone share is USSD and voice calls together. */
  listings: { total: number; ussd: number; voice: number; web: number; basicPhoneShare: number | null };
  /** The languages of the farmers who listed, most used first. */
  languages: Array<{ code: string; farmers: number }>;
  /** From the deal to the farmer's first money (the advance at pickup) and to being paid in full. Milliseconds. */
  payout: { advance: { medianMs: number | null; trades: number }; full: { medianMs: number | null; trades: number } };
  /**
   * Completed trades' agreed price per kg against the newest published market price (MoFA, WFP) for the crop.
   * While `simulated`, the page draws none of it: a made-up price beside a real one would read as
   * farmers earning more (apps/web/src/lib/impact.ts, priceComparison).
   */
  prices: Array<{
    commodityCode: string;
    trades: number;
    agreedPerKg: number;
    publishedPerKg: number;
    /** The published figure's day, its source and the credit it must carry; `old` when it is past the crop's stale limit. */
    publishedDay: string;
    source: string;
    credit: string | null;
    old: boolean;
    /** Agreed against published, in whole percent: +5 = 5% above. */
    gapPct: number;
  }>;
  /** The ledger check: every journal's debits equal its credits. */
  books: { balanced: boolean };
  drivers: { trips: number; km: number; earnings: number };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export async function impactSummary(now = Date.now()): Promise<ImpactSummary> {
  const pilot = await pilotSummary(now);
  const settled = await db.select().from(contracts).where(eq(contracts.state, 'SETTLED'));

  // Trades per week, the week to date last.
  const weekly = Array.from({ length: IMPACT_WEEKS }, () => 0);
  for (const c of settled) {
    const at = c.settledAt ?? c.closedAt ?? c.createdAt;
    const back = Math.floor((now - at) / WEEK);
    if (back >= 0 && back < IMPACT_WEEKS) weekly[IMPACT_WEEKS - 1 - back]! += 1;
  }

  // How listings were made, and the languages of the farmers who made them.
  const listingRows = await db.select({ channel: lots.channel, farmerId: lots.farmerId }).from(lots);
  const count = (ch: string) => listingRows.filter((l) => l.channel === ch).length;
  const ussd = count('ussd');
  const voice = count('ivr');
  const web = count('web');
  const listed = new Set(listingRows.map((l) => l.farmerId));
  const byLocale = new Map<string, number>();
  for (const f of await db.select({ id: farmers.id, locale: farmers.locale, phone: farmers.phone }).from(farmers)) {
    if (!listed.has(f.id) || f.phone?.startsWith('deleted:')) continue;
    byLocale.set(f.locale, (byLocale.get(f.locale) ?? 0) + 1);
  }

  // From the deal to the farmer's money. The advance: the first farmer payout that landed.
  const advances = await db
    .select({ contractId: payments.contractId, at: payments.updatedAt })
    .from(payments)
    .where(and(eq(payments.direction, 'disbursement'), eq(payments.kind, 'advance'), eq(payments.status, 'successful'), isNull(payments.jobId)));
  const firstAdvance = new Map<string, number>();
  for (const p of advances) firstAdvance.set(p.contractId, Math.min(firstAdvance.get(p.contractId) ?? Infinity, p.at));
  const dealAt = new Map<string, number>();
  for (const c of await db.select({ id: contracts.id, acceptedAt: contracts.acceptedAt, createdAt: contracts.createdAt }).from(contracts)) {
    dealAt.set(c.id, c.acceptedAt ?? c.createdAt);
  }
  const toAdvance = [...firstAdvance].flatMap(([id, at]) => (dealAt.has(id) && at >= dealAt.get(id)! ? [at - dealAt.get(id)!] : []));
  // Paid in full: the order settles the moment the farmer's last payout lands.
  const toFull = settled.flatMap((c) => (c.settledAt ? [c.settledAt - (c.acceptedAt ?? c.createdAt)] : [])).filter((ms) => ms >= 0);

  // Agreed prices against the newest published price for each crop traded.
  const agreed = new Map<string, number[]>();
  for (const c of settled) {
    const total = orderTotal(c);
    if (total <= 0 || c.quantityKg <= 0) continue;
    const list = agreed.get(c.commodityId) ?? [];
    list.push(total / c.quantityKg);
    agreed.set(c.commodityId, list);
  }
  const prices: ImpactSummary['prices'] = [];
  if (agreed.size > 0) {
    const board = await buildBoard({ now });
    for (const [commodityId, perKg] of agreed) {
      const code = getCommodityById(commodityId).code;
      const official = board.crops.find((c) => c.commodityCode === code)?.lines.official;
      if (!official || official.pricePerKg === null || official.pricePerKg <= 0) continue;
      const mid = median(perKg.map((v) => Math.round(v)))!;
      prices.push({
        commodityCode: code,
        trades: perKg.length,
        agreedPerKg: mid,
        publishedPerKg: official.pricePerKg,
        publishedDay: official.day,
        source: official.source,
        credit: official.credit,
        old: official.old,
        gapPct: Math.round((mid / official.pricePerKg - 1) * 100),
      });
    }
    prices.sort((a, b) => b.trades - a.trades || a.commodityCode.localeCompare(b.commodityCode));
  }

  // The drivers' trips that were paid for, and what reached them.
  const trips = await db.select({ km: deliveryJobs.distanceKm }).from(deliveryJobs).where(eq(deliveryJobs.state, 'PAID'));
  const driverPay = await db
    .select({ amount: payments.amount })
    .from(payments)
    .where(and(eq(payments.direction, 'disbursement'), eq(payments.status, 'successful'), isNotNull(payments.jobId)));

  return {
    asOf: now,
    simulated: IMPACT_SIMULATED,
    trades: {
      completed: pilot.orders.completed,
      tonnes: Math.round(settled.reduce((kg, c) => kg + c.quantityKg, 0) / 100) / 10,
      value: pilot.orders.completedValue,
      weekly,
    },
    people: { farmers: pilot.people.farmers, buyers: pilot.people.buyers, drivers: pilot.people.drivers },
    listings: { total: listingRows.length, ussd, voice, web, basicPhoneShare: listingRows.length ? (ussd + voice) / listingRows.length : null },
    languages: [...byLocale].map(([code, n]) => ({ code, farmers: n })).sort((a, b) => b.farmers - a.farmers || a.code.localeCompare(b.code)),
    payout: {
      advance: { medianMs: median(toAdvance), trades: toAdvance.length },
      full: { medianMs: median(toFull), trades: toFull.length },
    },
    prices,
    books: { balanced: await allJournalsBalanced() },
    drivers: {
      trips: trips.length,
      km: Math.round(trips.reduce((km, j) => km + j.km, 0)),
      earnings: driverPay.reduce((sum, p) => sum + p.amount, 0),
    },
  };
}
