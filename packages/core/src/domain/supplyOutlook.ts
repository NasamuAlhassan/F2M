import { and, eq, gt, gte, inArray, ne } from 'drizzle-orm';
import { db } from '../db/client';
import { contracts, demands, farmers, lots, supplyIntentions, type SupplyIntention } from '../db/schema';
import { t } from '../i18n';
import { DomainError, notFound } from './errors';
import {
  BUCKET_MIN_PEOPLE,
  CADENCE_MIN_BUYERS,
  CADENCE_MIN_ORDERS,
  DAY_MS,
  DEMAND_MIN_BUYERS,
  DEMAND_MIN_REQUESTS,
  DEMAND_WINDOW_WEEKS,
  INTENTIONS_MIN_FARMERS,
  INTENTIONS_MIN_PLANNED,
  PERISHABLE_SUPPLY_DAYS,
  SUPPLY_HORIZON_WEEKS,
  SUPPLY_MIN_FARMERS,
  SUPPLY_MIN_LOTS,
  WEEK_MS,
  cadenceGate,
  dayStart,
  demandGate,
  intentionsGate,
  isSuppressed,
  makeOutlook,
  monthName,
  recordOutlook,
  startOfWeek,
  supplyGate,
  type Outlook,
} from './outlook';
import { median } from './priceBacktest';
import { convertToKg, getCommodityByCode, getCommodityById, getRegion, getUnit } from './registries';

/**
 * Supply, demand and intentions outlooks (docs/plans/intelligence.md, section 5; research note
 * docs/research/intelligence-forecast.md, sections 2 and 3). Everything here is reported, not forecast:
 * what farmers listed as ready, what buyers asked for, what farmers said they expect. Totals only: no
 * response carries a name, a phone number or an id, and a week with too few people in it is folded into
 * "other weeks" so that one farmer's lot cannot be read off it.
 */

export interface Bucket {
  /** Start of the week (Monday, UTC) in ms; for fresh produce, the start of today. */
  weekStart: number;
  kg: number;
  lots: number;
  people: number;
}

export interface BucketedOutlook extends Outlook {
  perishable: boolean;
  /** Kilograms in the whole horizon (shown weeks and folded ones). */
  totalKg: number;
  weeks: Bucket[];
  /** Kilograms in weeks that had too few people to show on their own, and anything beyond the horizon. */
  otherKg: number;
  horizon: { from: number; to: number };
}

export type SupplyOutlook = BucketedOutlook & { kind: 'supply' };
export type DemandOutlook = BucketedOutlook & { kind: 'demand' };

interface Item {
  at: number;
  kg: number;
  person: string;
}

/** Group by week, fold the weeks with too few people. `person` is only counted, never returned. */
function bucketize(items: Item[], bucketOf: (at: number) => number): { weeks: Bucket[]; otherKg: number } {
  const map = new Map<number, { kg: number; lots: number; people: Set<string> }>();
  for (const i of items) {
    const key = bucketOf(i.at);
    const slot = map.get(key) ?? { kg: 0, lots: 0, people: new Set<string>() };
    slot.kg += i.kg;
    slot.lots += 1;
    slot.people.add(i.person);
    map.set(key, slot);
  }
  const weeks: Bucket[] = [];
  let otherKg = 0;
  for (const [weekStart, s] of [...map].sort((a, b) => a[0] - b[0])) {
    if (s.people.size >= BUCKET_MIN_PEOPLE) weeks.push({ weekStart, kg: Math.round(s.kg), lots: s.lots, people: s.people.size });
    else otherKg += s.kg;
  }
  return { weeks, otherKg: Math.round(otherKg) };
}

export interface MarketOutlookInput {
  commodityCode: string;
  regionCode?: string | null;
  now?: number;
  locale?: string;
}

function resolveInput(input: MarketOutlookInput) {
  const commodity = getCommodityByCode(input.commodityCode);
  const regionCode = input.regionCode ?? null;
  if (regionCode) getRegion(regionCode);
  return { commodity, regionCode, now: input.now ?? Date.now(), locale: input.locale ?? 'en' };
}

/**
 * Kilograms listed as ready, by ready-date week, from open lots. A crop that spoils is never shown further
 * ahead than PERISHABLE_SUPPLY_DAYS (lots.ts lists it for today or tomorrow only): the horizon is read from
 * the crop's clock type. Shown only for SUPPLY_MIN_LOTS lots from SUPPLY_MIN_FARMERS farmers.
 */
export async function supplyOutlook(input: MarketOutlookInput): Promise<SupplyOutlook> {
  const { commodity, regionCode, now, locale } = resolveInput(input);
  const crop = t(locale, commodity.nameKey);
  const perishable = commodity.clockType === 'perishable';
  const from = dayStart(now);
  // Day-aligned (today and tomorrow): a horizon that moved with the clock gave every read its own forecast-log row.
  const to = perishable ? from + PERISHABLE_SUPPLY_DAYS * DAY_MS : startOfWeek(now) + SUPPLY_HORIZON_WEEKS * WEEK_MS;
  const base = { kind: 'supply' as const, commodityCode: commodity.code, regionCode, asOf: now, nature: 'reported' as const, method: 'reported_ready_dates' as const };
  const empty = { perishable, totalKg: 0, weeks: [] as Bucket[], otherKg: 0, horizon: { from, to } };
  const log = async (status: string, point: number | null, o: { sentence: string; reasonKeys: string[] }) =>
    recordOutlook({ kind: 'supply', commodityId: commodity.id, regionCode, method: 'reported-ready-dates-v1', status, now, targetAt: to, point, payload: { ...o, horizon: { from, to } } });

  if (await isSuppressed(commodity.id, 'supply')) {
    const sentence = t(locale, 'outlook.supply.suppressed', { crop });
    const reasonKeys = ['outlook.reason.suppressed'];
    const id = await log('not_applicable', null, { sentence, reasonKeys });
    return { ...makeOutlook({ ...base, status: 'not_applicable', reasonKeys, basis: { n: 0, distinctPeople: 0, newestAt: null }, sentence, forecastLogId: id }), ...empty, kind: 'supply' };
  }

  const open = (
    await db
      .select()
      .from(lots)
      .where(and(eq(lots.commodityId, commodity.id), inArray(lots.status, ['registered', 'matched']), gt(lots.remainingKg, 0), ...(regionCode ? [eq(lots.regionCode, regionCode)] : [])))
  ).filter((l) => (l.expiresAt === null || l.expiresAt > now) && l.readyDate <= to);
  const farmerCount = new Set(open.map((l) => l.farmerId)).size;
  const totalKg = Math.round(open.reduce((s, l) => s + l.remainingKg, 0));
  const basis = { n: open.length, distinctPeople: farmerCount, newestAt: open.length ? Math.max(...open.map((l) => l.createdAt)) : null };

  if (!supplyGate(open.length, farmerCount)) {
    const sentence = t(locale, 'outlook.supply.notEnough', { crop, lots: open.length, farmers: farmerCount, needLots: SUPPLY_MIN_LOTS, needFarmers: SUPPLY_MIN_FARMERS });
    const reasonKeys = perishable ? ['outlook.reason.few_lots', 'outlook.reason.perishable_window'] : ['outlook.reason.few_lots'];
    const id = await log('not_enough_data', null, { sentence, reasonKeys });
    return { ...makeOutlook({ ...base, status: 'not_enough_data', reasonKeys, basis, sentence, forecastLogId: id }), ...empty, kind: 'supply' };
  }

  const items: Item[] = open.map((l) => ({ at: Math.max(l.readyDate, from), kg: l.remainingKg, person: l.farmerId }));
  const { weeks, otherKg } = bucketize(items, perishable ? () => from : startOfWeek);
  const sentence = t(locale, perishable ? 'outlook.supply.perishable' : 'outlook.supply.summary', { crop, kg: totalKg, lots: open.length, farmers: farmerCount, weeks: SUPPLY_HORIZON_WEEKS });
  const id = await log('ok', totalKg, { sentence, reasonKeys: [] });
  return { ...makeOutlook({ ...base, status: 'ok', basis, sentence, forecastLogId: id, extra: { point: totalKg } }), perishable, totalKg, weeks, otherKg, horizon: { from, to }, kind: 'supply' };
}

/**
 * Kilograms buyers have asked for, by delivery-window week (the week the window opens, or this week when it
 * already has), from open requests. Shown only when DEMAND_MIN_REQUESTS requests from DEMAND_MIN_BUYERS buyers
 * were made in the last DEMAND_WINDOW_WEEKS weeks. A request counts when it was made, whether or not it was
 * met or has since lapsed: demand nobody could fill is still demand (a cancelled one is not counted).
 */
export async function demandOutlook(input: MarketOutlookInput): Promise<DemandOutlook> {
  const { commodity, regionCode, now, locale } = resolveInput(input);
  const crop = t(locale, commodity.nameKey);
  const from = dayStart(now);
  const to = startOfWeek(now) + SUPPLY_HORIZON_WEEKS * WEEK_MS;
  const base = { kind: 'demand' as const, commodityCode: commodity.code, regionCode, asOf: now, nature: 'reported' as const, method: 'open_requests' as const };
  const empty = { perishable: commodity.clockType === 'perishable', totalKg: 0, weeks: [] as Bucket[], otherKg: 0, horizon: { from, to } };
  const log = async (status: string, point: number | null, o: { sentence: string; reasonKeys: string[] }) =>
    recordOutlook({ kind: 'demand', commodityId: commodity.id, regionCode, method: 'open-requests-v1', status, now, targetAt: to, point, payload: { ...o, horizon: { from, to } } });

  if (await isSuppressed(commodity.id, 'demand')) {
    const sentence = t(locale, 'outlook.demand.suppressed', { crop });
    const reasonKeys = ['outlook.reason.suppressed'];
    const id = await log('not_applicable', null, { sentence, reasonKeys });
    return { ...makeOutlook({ ...base, status: 'not_applicable', reasonKeys, basis: { n: 0, distinctPeople: 0, newestAt: null }, sentence, forecastLogId: id }), ...empty, kind: 'demand' };
  }

  const recent = await db
    .select()
    .from(demands)
    .where(
      and(
        eq(demands.commodityId, commodity.id),
        eq(demands.origin, 'request'),
        ne(demands.status, 'cancelled'),
        gte(demands.createdAt, now - DEMAND_WINDOW_WEEKS * WEEK_MS),
        ...(regionCode ? [eq(demands.regionCode, regionCode)] : []),
      ),
    );
  const buyerCount = new Set(recent.map((d) => d.buyerId)).size;
  const basis = { n: recent.length, distinctPeople: buyerCount, newestAt: recent.length ? Math.max(...recent.map((d) => d.createdAt)) : null };

  if (!demandGate(recent.length, buyerCount)) {
    const sentence = t(locale, 'outlook.demand.notEnough', { crop, requests: recent.length, buyers: buyerCount, needRequests: DEMAND_MIN_REQUESTS, needBuyers: DEMAND_MIN_BUYERS, weeks: DEMAND_WINDOW_WEEKS });
    const reasonKeys = ['outlook.reason.few_requests'];
    const id = await log('not_enough_data', null, { sentence, reasonKeys });
    return { ...makeOutlook({ ...base, status: 'not_enough_data', reasonKeys, basis, sentence, forecastLogId: id }), ...empty, kind: 'demand' };
  }

  const wanted = recent.filter((d) => ['open', 'partially_matched'].includes(d.status) && d.remainingKg > 0 && d.windowEnd > now);
  const inside = wanted.filter((d) => d.windowStart <= to);
  const { weeks, otherKg: folded } = bucketize(
    inside.map((d) => ({ at: Math.max(d.windowStart, from), kg: d.remainingKg, person: d.buyerId })),
    startOfWeek,
  );
  const beyond = Math.round(wanted.filter((d) => d.windowStart > to).reduce((s, d) => s + d.remainingKg, 0));
  const totalKg = Math.round(wanted.reduce((s, d) => s + d.remainingKg, 0));
  const sentence = t(locale, 'outlook.demand.summary', { crop, kg: totalKg, requests: recent.length, buyers: buyerCount, weeks: DEMAND_WINDOW_WEEKS });
  const id = await log('ok', totalKg, { sentence, reasonKeys: [] });
  return { ...makeOutlook({ ...base, status: 'ok', basis, sentence, forecastLogId: id, extra: { point: totalKg } }), perishable: empty.perishable, totalKg, weeks, otherKg: folded + beyond, horizon: { from, to }, kind: 'demand' };
}

// ── Repeat-buyer cadence ────────────────────────────────────────────────────

export interface Cadence {
  orders: number;
  /** Days between consecutive settled orders: the median and the median absolute deviation. */
  medianGapDays: number;
  madDays: number;
  lastOrderAt: number;
  /** Last order plus the median gap, and the window of one MAD either side. */
  expectedNextAt: number;
  windowFrom: number;
  windowTo: number;
  typicalKg: number;
}

/** The cadence in a buyer's settled orders of one crop (times and kilograms, any order); null under CADENCE_MIN_ORDERS orders. Pure. */
export function cadenceOf(orders: Array<{ at: number; kg: number }>): Cadence | null {
  if (!cadenceGate(orders.length)) return null;
  const sorted = [...orders].sort((a, b) => a.at - b.at);
  const gaps = sorted.slice(1).map((o, i) => (o.at - sorted[i]!.at) / DAY_MS);
  const med = median(gaps);
  const mad = median(gaps.map((g) => Math.abs(g - med)));
  const last = sorted[sorted.length - 1]!.at;
  const round1 = (x: number) => Math.round(x * 10) / 10;
  return {
    orders: sorted.length,
    medianGapDays: round1(med),
    madDays: round1(mad),
    lastOrderAt: last,
    expectedNextAt: Math.round(last + med * DAY_MS),
    windowFrom: Math.round(last + (med - mad) * DAY_MS),
    windowTo: Math.round(last + (med + mad) * DAY_MS),
    typicalKg: Math.round(median(sorted.map((o) => o.kg))),
  };
}

/** Settled orders (the order's date: when it was accepted) by buyer and crop. */
async function settledOrders(filter: { buyerId?: string; commodityId?: string }) {
  return db
    .select({
      buyerId: contracts.buyerId,
      commodityId: contracts.commodityId,
      demandId: contracts.demandId,
      kg: contracts.quantityKg,
      acceptedAt: contracts.acceptedAt,
      createdAt: contracts.createdAt,
    })
    .from(contracts)
    .where(and(eq(contracts.state, 'SETTLED'), ...(filter.buyerId ? [eq(contracts.buyerId, filter.buyerId)] : []), ...(filter.commodityId ? [eq(contracts.commodityId, filter.commodityId)] : [])));
}

export interface OwnCadence extends Cadence {
  commodityCode: string;
  sentence: string;
}

/** A buyer's own cadence, crop by crop: only theirs, only to them. Crops with fewer than CADENCE_MIN_ORDERS settled orders are listed with the count and no cadence. */
export async function buyerCadences(buyerId: string, locale = 'en'): Promise<{ cadences: OwnCadence[]; notEnough: Array<{ commodityCode: string; orders: number; needed: number }>; disclaimerKey: string }> {
  const rows = await settledOrders({ buyerId });
  const byCrop = new Map<string, Array<{ at: number; kg: number }>>();
  for (const r of rows) byCrop.set(r.commodityId, [...(byCrop.get(r.commodityId) ?? []), { at: r.acceptedAt ?? r.createdAt, kg: r.kg }]);
  const cadences: OwnCadence[] = [];
  const notEnough: Array<{ commodityCode: string; orders: number; needed: number }> = [];
  for (const [commodityId, orders] of byCrop) {
    const commodity = getCommodityByCode(commodityCodeOf(commodityId));
    const c = cadenceOf(orders);
    if (c) cadences.push({ ...c, commodityCode: commodity.code, sentence: t(locale, 'outlook.cadence.own', { crop: t(locale, commodity.nameKey), orders: c.orders, days: Math.round(c.medianGapDays), mad: Math.round(c.madDays) }) });
    else notEnough.push({ commodityCode: commodity.code, orders: orders.length, needed: CADENCE_MIN_ORDERS });
  }
  return { cadences, notEnough, disclaimerKey: 'outlook.disclaimer' };
}

const commodityCodeOf = (id: string) => getCommodityById(id).code;

export interface CadenceOutlook extends Outlook {
  kind: 'demand';
  method: 'buyer_cadence';
  /** How many repeat buyers the aggregate rests on, and the typical gap between their orders, in days. */
  buyers: number;
  medianGapDays: number | null;
}

/**
 * How often repeat buyers of a crop usually order, as an aggregate only: the middle of their individual
 * median gaps, shown when at least CADENCE_MIN_BUYERS buyers each have CADENCE_MIN_ORDERS settled orders.
 * No buyer is named or identifiable. Not written to the forecast log: it describes past orders and
 * forecasts nothing.
 */
export async function cadenceOutlook(input: MarketOutlookInput): Promise<CadenceOutlook> {
  const { commodity, regionCode, now, locale } = resolveInput(input);
  const crop = t(locale, commodity.nameKey);
  const base = { kind: 'demand' as const, commodityCode: commodity.code, regionCode, asOf: now, nature: 'estimated' as const, method: 'buyer_cadence' as const };
  const done = (o: Outlook, buyers: number, medianGapDays: number | null): CadenceOutlook => ({ ...o, kind: 'demand', method: 'buyer_cadence', buyers, medianGapDays });
  if (await isSuppressed(commodity.id, 'demand')) {
    return done(makeOutlook({ ...base, status: 'not_applicable', reasonKeys: ['outlook.reason.suppressed'], basis: { n: 0, distinctPeople: 0, newestAt: null }, sentence: t(locale, 'outlook.demand.suppressed', { crop }) }), 0, null);
  }
  let rows = await settledOrders({ commodityId: commodity.id });
  if (regionCode) {
    const wanted = new Set((await db.select({ id: demands.id, region: demands.regionCode }).from(demands).where(and(eq(demands.commodityId, commodity.id), eq(demands.regionCode, regionCode)))).map((d) => d.id));
    rows = rows.filter((r) => wanted.has(r.demandId));
  }
  const perBuyer = new Map<string, Array<{ at: number; kg: number }>>();
  for (const r of rows) perBuyer.set(r.buyerId, [...(perBuyer.get(r.buyerId) ?? []), { at: r.acceptedAt ?? r.createdAt, kg: r.kg }]);
  const cadences = [...perBuyer.values()].map(cadenceOf).filter((c): c is Cadence => c !== null);
  const basis = { n: cadences.reduce((s, c) => s + c.orders, 0), distinctPeople: cadences.length, newestAt: rows.length ? Math.max(...rows.map((r) => r.acceptedAt ?? r.createdAt)) : null };
  if (cadences.length < CADENCE_MIN_BUYERS) {
    return done(
      makeOutlook({ ...base, status: 'not_enough_data', reasonKeys: ['outlook.reason.few_orders'], basis, sentence: t(locale, 'outlook.cadence.notEnough', { crop, buyers: cadences.length, needBuyers: CADENCE_MIN_BUYERS, orders: CADENCE_MIN_ORDERS }) }),
      cadences.length,
      null,
    );
  }
  const medianGapDays = Math.round(median(cadences.map((c) => c.medianGapDays)));
  return done(makeOutlook({ ...base, status: 'ok', basis, sentence: t(locale, 'outlook.cadence.summary', { crop, buyers: cadences.length, days: medianGapDays }) }), cadences.length, medianGapDays);
}

// ── What farmers say they will have ─────────────────────────────────────────

const ymd = (ms: number, add = 0) => {
  const d = new Date(ms);
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + add, 1));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** The month a farmer's answer is about: 1 = next month, 2 = in two months. */
export const intentionMonth = (now: number, monthsAhead: 1 | 2): string => ymd(now, monthsAhead);

/**
 * Record what a farmer says she will have. `kg` of 0 is "not planting": it is recorded for both months asked
 * about. An earlier answer for the same crop and month is kept on record, marked superseded.
 */
export async function recordIntention(input: { farmerId: string; commodityCode: string; monthsAhead: 1 | 2; unitCode?: string; quantity?: number; now?: number }): Promise<SupplyIntention[]> {
  const now = input.now ?? Date.now();
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, input.farmerId)))[0];
  if (!farmer) throw notFound('farmer');
  const commodity = getCommodityByCode(input.commodityCode);
  const none = input.quantity === undefined || input.quantity === 0;
  let kg = 0;
  if (!none) {
    if (!input.unitCode) throw new DomainError('Say which unit', 'UNIT_REQUIRED', 400);
    if (!Number.isFinite(input.quantity) || input.quantity! <= 0) throw new DomainError('Enter a number above zero', 'INVALID_QUANTITY', 400);
    kg = convertToKg(getUnit(commodity.id, input.unitCode), input.quantity!);
    if (kg > 1_000_000) throw new DomainError('That is too large to be right: check the number', 'INVALID_QUANTITY', 400);
  }
  const months = none ? [intentionMonth(now, 1), intentionMonth(now, 2)] : [intentionMonth(now, input.monthsAhead)];
  return db.transaction(async (tx) => {
    const made: SupplyIntention[] = [];
    for (const month of months) {
      await tx
        .update(supplyIntentions)
        .set({ status: 'superseded' })
        .where(and(eq(supplyIntentions.farmerId, farmer.id), eq(supplyIntentions.commodityId, commodity.id), eq(supplyIntentions.expectedMonth, month), ne(supplyIntentions.status, 'superseded')));
      made.push(
        (
          await tx
            .insert(supplyIntentions)
            .values({ farmerId: farmer.id, commodityId: commodity.id, regionCode: farmer.regionCode, expectedKg: kg, expectedMonth: month, status: none ? 'not_planting' : 'planned', createdAt: now })
            .returning()
        )[0]!,
      );
    }
    return made;
  });
}

/** Has this farmer answered the ask for any crop in the last `days`? The USSD home line is offered only to those who have not. */
export async function answeredRecently(farmerId: string, days: number, now = Date.now()): Promise<boolean> {
  const rows = await db.select({ id: supplyIntentions.id }).from(supplyIntentions).where(and(eq(supplyIntentions.farmerId, farmerId), gte(supplyIntentions.createdAt, now - days * DAY_MS))).limit(1);
  return rows.length > 0;
}

export interface IntentionMonth {
  /** 'YYYY-MM'. */
  month: string;
  /** Farmers who said they will have some, and how many farmers answered at all (including "not planting"). */
  farmers: number;
  answered: number;
  kg: number;
}

export interface IntentionsOutlook extends Outlook {
  kind: 'supply';
  method: 'farmer_intentions';
  months: IntentionMonth[];
}

/**
 * A summary of what farmers say they expect to have, by month, labelled "farmers say" (nature 'reported'). A
 * month is shown only when INTENTIONS_MIN_FARMERS farmers answered and at least INTENTIONS_MIN_PLANNED of them
 * expect some. It is what the farmers who answered said: not a count of the market, and not scaled up.
 */
export async function intentionsOutlook(input: MarketOutlookInput): Promise<IntentionsOutlook> {
  const { commodity, regionCode, now, locale } = resolveInput(input);
  const crop = t(locale, commodity.nameKey);
  const base = { kind: 'supply' as const, commodityCode: commodity.code, regionCode, asOf: now, nature: 'reported' as const, method: 'farmer_intentions' as const };
  const nextEnd = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 2, 1) - 1;
  const from = dayStart(now);
  const log = async (status: string, to: number, point: number | null, o: { sentence: string; reasonKeys: string[] }) =>
    recordOutlook({ kind: 'supply', commodityId: commodity.id, regionCode, method: 'farmer-intentions-v1', status, now, targetAt: to, point, payload: { ...o, horizon: { from, to } } });
  const done = (o: Outlook, months: IntentionMonth[]): IntentionsOutlook => ({ ...o, kind: 'supply', method: 'farmer_intentions', months });

  if (await isSuppressed(commodity.id, 'supply')) {
    const sentence = t(locale, 'outlook.supply.suppressed', { crop });
    const id = await log('not_applicable', nextEnd, null, { sentence, reasonKeys: ['outlook.reason.suppressed'] });
    return done(makeOutlook({ ...base, status: 'not_applicable', reasonKeys: ['outlook.reason.suppressed'], basis: { n: 0, distinctPeople: 0, newestAt: null }, sentence, forecastLogId: id }), []);
  }

  const rows = await db
    .select()
    .from(supplyIntentions)
    .where(and(eq(supplyIntentions.commodityId, commodity.id), ne(supplyIntentions.status, 'superseded'), gte(supplyIntentions.expectedMonth, ymd(now)), ...(regionCode ? [eq(supplyIntentions.regionCode, regionCode)] : [])));
  const byMonth = new Map<string, typeof rows>();
  for (const r of rows) byMonth.set(r.expectedMonth, [...(byMonth.get(r.expectedMonth) ?? []), r]);
  const all: IntentionMonth[] = [...byMonth]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([month, list]) => ({
      month,
      answered: new Set(list.map((r) => r.farmerId)).size,
      farmers: new Set(list.filter((r) => r.status === 'planned' && r.expectedKg > 0).map((r) => r.farmerId)).size,
      kg: Math.round(list.filter((r) => r.status === 'planned').reduce((s, r) => s + r.expectedKg, 0)),
    }));
  const shown = all.filter((m) => intentionsGate(m.answered, m.farmers));
  const basis = { n: rows.length, distinctPeople: new Set(rows.map((r) => r.farmerId)).size, newestAt: rows.length ? Math.max(...rows.map((r) => r.createdAt)) : null };

  if (shown.length === 0) {
    const answered = Math.max(0, ...all.map((m) => m.answered));
    const sentence = t(locale, 'outlook.intent.notEnough', { crop, farmers: answered, need: INTENTIONS_MIN_FARMERS });
    const id = await log('not_enough_data', nextEnd, null, { sentence, reasonKeys: ['outlook.reason.few_answers'] });
    return done(makeOutlook({ ...base, status: 'not_enough_data', reasonKeys: ['outlook.reason.few_answers'], basis, sentence, forecastLogId: id }), []);
  }
  const first = shown[0]!;
  const [year, month] = first.month.split('-').map(Number) as [number, number];
  const sentence = t(locale, 'outlook.intent.summary', { crop, farmers: first.farmers, kg: first.kg, month: monthName(month, locale), answered: first.answered });
  const to = Date.UTC(year, month, 1) - 1;
  const id = await log('ok', to, first.kg, { sentence, reasonKeys: [] });
  return done(makeOutlook({ ...base, status: 'ok', basis, sentence, forecastLogId: id, extra: { point: first.kg } }), shown);
}
