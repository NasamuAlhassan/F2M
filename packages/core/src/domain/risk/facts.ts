import { and, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import { db } from '../../db/client';
import {
  buyers,
  contracts,
  farmers,
  gradings,
  lots,
  offerEvents,
  offers,
  organisationMembers,
  organisations,
  payments,
  priceObservations,
  supportCases,
  verifications,
  voiceCalls,
  deliveryJobs,
  type Contract,
  type Lot,
} from '../../db/schema';
import { practicePricesCount } from '../practice';
import { isWashTrade } from '../priceBoard';
import { PRACTICE_DATASET_NAMES, SOURCE_WEIGHT } from '../priceIntel';
import { getCommodityById, getUnitById, listUnits } from '../registries';
import {
  R1_MAX_POOL_AGE_DAYS,
  R1_MIN_OBS,
  R1_MIN_REPORTERS,
  R5_MIN_FAILURES,
  R5_WINDOW_DAYS,
  R6_MIN_FAILURES,
  R6_MIN_FUNDING_ATTEMPTS,
  R6_WINDOW_DAYS,
  R7_MAX_ACCOUNT_AGE_DAYS,
  R9_MIN_DOWNGRADES,
  R10_MIN_ACCOUNTS,
  R11_CONCENTRATION_DAYS,
  R11_PAIR_DAYS,
  R12_WINDOW_DAYS,
  R14_MAX_ACCOUNT_AGE_DAYS,
  R15_LOOKBACK_DAYS,
  SPIKES,
  bandRank,
  type BuyerFailureFacts,
  type BurstFacts,
  type ConcentrationFacts,
  type DoubleCommitFacts,
  type DuplicateFacts,
  type FarmerFailureFacts,
  type GradeFacts,
  type LotLite,
  type NewBuyerFacts,
  type PairDealFacts,
  type PriceFarFacts,
  type QuantityFacts,
  type SelfDealFacts,
  type SharedNumberFacts,
  type SpikeFamily,
  type TwoReportsFacts,
  type UnreachableFacts,
} from './rules';
import { median, quantile } from './stats';

/**
 * Everything the rules read, gathered from the database in one pass (docs/plans/intelligence.md, section 7).
 * Reading only: nothing in this file writes a row. Facts are held in memory for one run and never stored: what a
 * rule decides to keep goes into the flag through the rule's own `evidence` (ids and counts).
 *
 * Each gatherer stands alone, so one that fails costs only its own rules (`failed` says which).
 */

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** How far back each kind of record is read. Judgment: wide enough for the longest rule window, narrow enough to stay cheap. */
const LOT_LOOKBACK_DAYS = 365;
const CONTRACT_LOOKBACK_DAYS = 200;
const PRICE_LOOKBACK_DAYS = 90;
/** Lots newer than this are the ones R1 to R3 look at; older ones have had their chance. */
const NEW_LOT_DAYS = 30;
/** A price that would sit within this factor of the usual one under another unit is read as a unit slip, not an outlier. */
const UNIT_SLIP_BAND = 1.6;

export interface RiskFacts {
  now: number;
  priceFar: PriceFarFacts[];
  quantity: QuantityFacts[];
  duplicates: DuplicateFacts[];
  doubleCommit: DoubleCommitFacts[];
  farmerFailures: FarmerFailureFacts[];
  buyerFailures: BuyerFailureFacts[];
  newBuyers: NewBuyerFacts[];
  grades: GradeFacts[];
  sharedNumbers: SharedNumberFacts[];
  selfDealing: SelfDealFacts[];
  pairDeals: PairDealFacts[];
  concentration: ConcentrationFacts[];
  twoReports: TwoReportsFacts[];
  bursts: BurstFacts[];
  unreachable: UnreachableFacts[];
  /** Platform-wide counts per family, for the spike check. */
  spikeCounts: Record<SpikeFamily, { failed: number; total: number }>;
  /** Names of gatherers that threw: their rules did not run this time, and nothing they would have said is treated as cleared. */
  failed: string[];
}

const COMMITTED_STATES = ['ACCEPTED', 'FUNDING_FAILED', 'FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DISPUTED', 'DELIVERED', 'CLAIMED', 'RECEIVED', 'SETTLED'] as const;
const FUNDED_LIVE_STATES = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DISPUTED', 'DELIVERED', 'CLAIMED'] as const;
const LIVE_LOT_STATUSES = ['registered', 'matched', 'contracted', 'graded'] as const;
const OPEN_LOT_STATUSES = ['registered', 'matched'] as const;

const digits = (s: string | null | undefined): string => (s ?? '').replace(/\D/g, '');

/** Run one gatherer, remembering that it failed rather than letting it take the others down. */
async function guarded<T>(name: string, failed: string[], fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    failed.push(name);
    return fallback;
  }
}

/** A price report as the pool sees it. */
interface Obs {
  id: string;
  commodityId: string;
  regionCode: string | null;
  pricePerKg: number;
  source: string;
  reporterKey: string | null;
  refId: string | null;
  observedAt: number;
}

interface Pool {
  prices: number[];
  reporters: number;
  newestDays: number;
  scope: 'region' | 'national';
}

/** The shared data of one run, each piece read once and only if a gatherer asks for it. */
class Loader {
  private cache = new Map<string, Promise<unknown>>();
  constructor(readonly now: number) {}

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let p = this.cache.get(key) as Promise<T> | undefined;
    if (!p) {
      p = load();
      this.cache.set(key, p);
    }
    return p;
  }

  lots = () => this.once('lots', () => db.select().from(lots).where(gte(lots.createdAt, this.now - LOT_LOOKBACK_DAYS * DAY)));
  contracts = () => this.once('contracts', () => db.select().from(contracts).where(gte(contracts.createdAt, this.now - CONTRACT_LOOKBACK_DAYS * DAY)));
  farmers = () => this.once('farmers', async () => new Map((await db.select().from(farmers)).map((f) => [f.id, f])));
  buyers = () => this.once('buyers', async () => new Map((await db.select().from(buyers)).map((b) => [b.id, b])));
  observations = () =>
    this.once('obs', async (): Promise<Obs[]> =>
      (
        await db
          .select({
            id: priceObservations.id,
            commodityId: priceObservations.commodityId,
            regionCode: priceObservations.regionCode,
            pricePerKg: priceObservations.pricePerKg,
            source: priceObservations.source,
            reporterKey: priceObservations.reporterKey,
            refId: priceObservations.refId,
            observedAt: priceObservations.observedAt,
            dataset: priceObservations.dataset,
          })
          .from(priceObservations)
          .where(and(eq(priceObservations.status, 'accepted'), gte(priceObservations.observedAt, this.now - PRICE_LOOKBACK_DAYS * DAY)))
      )
        // Made-up practice prices are evidence of nothing, except on the practice server and in demo mode (domain/practice.ts).
        .filter((o) => practicePricesCount() || !o.dataset || !(PRACTICE_DATASET_NAMES as readonly string[]).includes(o.dataset))
        .filter((o) => o.source !== 'reference' && o.observedAt <= this.now),
    );
  /** farmerId -> organisation ids the farmer is an active member of, or represents. */
  groupsOf = () =>
    this.once('groups', async () => {
      const out = new Map<string, Set<string>>();
      const add = (farmerId: string, orgId: string) => out.set(farmerId, (out.get(farmerId) ?? new Set()).add(orgId));
      for (const m of await db.select().from(organisationMembers).where(eq(organisationMembers.status, 'active'))) add(m.farmerId, m.organisationId);
      for (const o of await db.select().from(organisations)) add(o.representativeFarmerId, o.id);
      return out;
    });
  /** lotId -> number of open negotiations on it. */
  openOffers = () =>
    this.once('openOffers', async () => {
      const out = new Map<string, number>();
      for (const o of await db.select({ lotId: offers.lotId }).from(offers).where(eq(offers.status, 'open'))) out.set(o.lotId, (out.get(o.lotId) ?? 0) + 1);
      return out;
    });
  /** farmerId -> failed outbound calls in the lookback, as { count, days }. Phones are matched here and dropped: only counts leave. */
  failedCalls = () =>
    this.once('calls', async () => {
      const calls = await db
        .select({ phone: voiceCalls.phone, createdAt: voiceCalls.createdAt })
        .from(voiceCalls)
        .where(and(eq(voiceCalls.direction, 'outbound'), inArray(voiceCalls.status, ['failed', 'no_answer']), gte(voiceCalls.createdAt, this.now - R15_LOOKBACK_DAYS * DAY)));
      const byPhone = new Map<string, { count: number; days: Set<number> }>();
      for (const c of calls) {
        const key = digits(c.phone);
        const entry = byPhone.get(key) ?? { count: 0, days: new Set<number>() };
        entry.count += 1;
        entry.days.add(Math.floor(c.createdAt / DAY));
        byPhone.set(key, entry);
      }
      const out = new Map<string, { count: number; days: number }>();
      for (const f of (await this.farmers()).values()) {
        const hit = byPhone.get(digits(f.phone));
        if (hit) out.set(f.id, { count: hit.count, days: hit.days.size });
      }
      return out;
    });
}

/** What the crop's other people report, for this lot's place: the region if it has enough, else the country. */
function poolFor(all: Obs[], commodityId: string, regionCode: string, now: number, skip: (o: Obs) => boolean): Pool {
  const crop = all.filter((o) => o.commodityId === commodityId && !skip(o));
  const regional = crop.filter((o) => o.regionCode === regionCode);
  const useRegion = regional.length >= 3;
  const rows = useRegion ? regional : crop;
  return {
    prices: rows.map((o) => o.pricePerKg),
    reporters: new Set(rows.map((o) => o.reporterKey ?? `anon:${o.id}`)).size,
    newestDays: rows.length ? (now - Math.max(...rows.map((o) => o.observedAt))) / DAY : Infinity,
    scope: useRegion ? 'region' : 'national',
  };
}

const poolStrongEnough = (p: Pool): boolean => p.prices.length >= R1_MIN_OBS && p.reporters >= R1_MIN_REPORTERS && p.newestDays <= R1_MAX_POOL_AGE_DAYS;

/** Would a price per unit sit near the usual price per kg if it had been typed for a different unit of the same crop? */
function unitSlipLikely(commodityId: string, typedUnitId: string, pricePerUnit: number | null, usualPerKg: number): boolean {
  if (!pricePerUnit || !(usualPerKg > 0)) return false;
  return listUnits(commodityId)
    .filter((u) => u.id !== typedUnitId)
    .some((u) => {
      const alt = pricePerUnit / u.kgPerUnit;
      return alt >= usualPerKg / UNIT_SLIP_BAND && alt <= usualPerKg * UNIT_SLIP_BAND;
    });
}

// ── The gatherers ────────────────────────────────────────────────────────────

async function gatherPriceFar(L: Loader): Promise<PriceFarFacts[]> {
  const out: PriceFarFacts[] = [];
  const all = await L.observations();
  for (const lot of await L.lots()) {
    if (!(OPEN_LOT_STATUSES as readonly string[]).includes(lot.status) || !lot.askingPricePerKg || lot.createdAt < L.now - NEW_LOT_DAYS * DAY) continue;
    // The lot's own ask, and anything else this farmer said, are not evidence about the market.
    const pool = poolFor(all, lot.commodityId, lot.regionCode, L.now, (o) => o.refId === lot.id || o.reporterKey === `farmer:${lot.farmerId}`);
    if (!poolStrongEnough(pool)) continue;
    const unit = getUnitById(lot.unitId);
    out.push({
      lotId: lot.id,
      commodityCode: getCommodityById(lot.commodityId).code,
      askPerKg: lot.askingPricePerKg,
      informalUnit: unit.isInformal,
      pool: pool.prices,
      poolReporters: pool.reporters,
      poolNewestDays: pool.newestDays,
      poolScope: pool.scope,
      unitSlip: unitSlipLikely(lot.commodityId, lot.unitId, lot.askingPricePerUnit, median(pool.prices)),
    });
  }
  return out;
}

async function gatherQuantity(L: Loader): Promise<QuantityFacts[]> {
  const out: QuantityFacts[] = [];
  const allLots = await L.lots();
  const groups = await L.groupsOf();
  const open = await L.openOffers();
  const orders = await L.contracts();
  const fundedLots = new Set(orders.filter((c) => c.fundedAt !== null).map((c) => c.lotId));
  const byCrop = new Map<string, number[]>();
  for (const l of allLots) byCrop.set(l.commodityId, [...(byCrop.get(l.commodityId) ?? []), l.quantityKg]);
  for (const lot of allLots) {
    if (!(LIVE_LOT_STATUSES as readonly string[]).includes(lot.status) || lot.createdAt < L.now - NEW_LOT_DAYS * DAY) continue;
    const prior = allLots.filter((o) => o.farmerId === lot.farmerId && o.commodityId === lot.commodityId && o.createdAt < lot.createdAt);
    const platform = byCrop.get(lot.commodityId) ?? [];
    out.push({
      lotId: lot.id,
      quantityKg: lot.quantityKg,
      informalUnit: getUnitById(lot.unitId).isInformal,
      priorLots: prior.length,
      priorMaxKg: prior.length ? Math.max(...prior.map((p) => p.quantityKg)) : 0,
      platformLots: platform.length,
      platformP95Kg: platform.length ? quantile(platform, 0.95) : 0,
      hasOffers: (open.get(lot.id) ?? 0) > 0,
      hasFundedOrder: fundedLots.has(lot.id),
      groupMember: (groups.get(lot.farmerId)?.size ?? 0) > 0,
      forwardListing: lot.readyDate > lot.createdAt + 14 * DAY,
    });
  }
  return out;
}

async function gatherDuplicates(L: Loader): Promise<DuplicateFacts[]> {
  const out: DuplicateFacts[] = [];
  const open = await L.openOffers();
  const orders = await L.contracts();
  const committedLots = new Set(orders.filter((c) => (COMMITTED_STATES as readonly string[]).includes(c.state)).map((c) => c.lotId));
  const fundedLots = new Set(orders.filter((c) => c.fundedAt !== null && (COMMITTED_STATES as readonly string[]).includes(c.state)).map((c) => c.lotId));
  const live = (await L.lots()).filter((l) => (OPEN_LOT_STATUSES as readonly string[]).includes(l.status) && l.createdAt >= L.now - NEW_LOT_DAYS * DAY);
  const groups = new Map<string, Lot[]>();
  for (const l of live) groups.set(`${l.farmerId}|${l.commodityId}|${l.regionCode}`, [...(groups.get(`${l.farmerId}|${l.commodityId}|${l.regionCode}`) ?? []), l]);
  const lite = (l: Lot): LotLite => ({
    id: l.id,
    quantityKg: l.quantityKg,
    createdAt: l.createdAt,
    community: l.community,
    clientKey: l.clientKey,
    openOffers: open.get(l.id) ?? 0,
    hasOrder: committedLots.has(l.id),
    funded: fundedLots.has(l.id),
  });
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => a.createdAt - b.createdAt);
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) out.push({ first: lite(sorted[i]!), second: lite(sorted[j]!) });
  }
  return out;
}

async function gatherDoubleCommit(L: Loader): Promise<DoubleCommitFacts[]> {
  const byLot = new Map<string, Contract[]>();
  for (const c of await L.contracts()) {
    if (!(COMMITTED_STATES as readonly string[]).includes(c.state)) continue;
    byLot.set(c.lotId, [...(byLot.get(c.lotId) ?? []), c]);
  }
  const lotsById = new Map((await L.lots()).map((l) => [l.id, l]));
  const out: DoubleCommitFacts[] = [];
  for (const [lotId, list] of byLot) {
    const lot = lotsById.get(lotId);
    if (!lot || list.length < 2) continue;
    out.push({ lotId, listedKg: lot.quantityKg, orders: list.map((c) => ({ id: c.id, quantityKg: c.quantityKg, funded: c.fundedAt !== null, holdAmount: c.holdAmount })) });
  }
  return out;
}

async function gatherFarmerFailures(L: Loader): Promise<FarmerFailureFacts[]> {
  const since = L.now - R5_WINDOW_DAYS * DAY;
  const all = await L.contracts();
  const paid = all.filter((c) => c.fundedAt !== null && c.fundedAt >= since);
  const missed = all.filter((c) => c.state === 'CANCELLED_REFUNDED' && c.endReasonKey === 'pickup_window_missed' && (c.closedAt ?? 0) >= since);
  const byFarmer = new Map<string, Contract[]>();
  for (const c of missed) byFarmer.set(c.farmerId, [...(byFarmer.get(c.farmerId) ?? []), c]);
  const candidates = [...byFarmer.entries()].filter(([, list]) => list.length >= R5_MIN_FAILURES);
  if (candidates.length === 0) return [];

  const missedIds = candidates.flatMap(([, list]) => list.map((c) => c.id));
  const jobs = new Set((await db.select({ contractId: deliveryJobs.contractId, driverId: deliveryJobs.driverId }).from(deliveryJobs).where(and(inArray(deliveryJobs.contractId, missedIds), isNotNull(deliveryJobs.driverId)))).map((j) => j.contractId));
  const cases = await db
    .select({ contractId: supportCases.contractId, reporterId: supportCases.reporterId, createdAt: supportCases.createdAt })
    .from(supportCases)
    .where(and(eq(supportCases.reporterKind, 'farmer'), inArray(supportCases.category, ['cancellation', 'delivery']), inArray(supportCases.contractId, missedIds)));
  const calls = await L.failedCalls();
  const people = await L.farmers();
  const sharedPayout = new Map<string, number>();
  for (const f of people.values()) if (f.momoMsisdn) sharedPayout.set(f.momoMsisdn, (sharedPayout.get(f.momoMsisdn) ?? 0) + 1);

  return candidates.map(([farmerId, list]) => {
    const farmer = people.get(farmerId);
    const call = calls.get(farmerId);
    return {
      farmerId,
      paidOrders: paid.filter((c) => c.farmerId === farmerId).length,
      missed: list.map((c) => ({
        contractId: c.id,
        endedAt: c.closedAt ?? 0,
        endedBy: c.endedBy,
        carrierInvolved: jobs.has(c.id),
        caseFiledByFarmer: cases.some((k) => k.contractId === c.id && k.reporterId === farmerId && k.createdAt <= (c.closedAt ?? Infinity)),
      })),
      platformPaid: paid.length,
      platformMissed: missed.length,
      unreachable: !!call && call.count >= 3 && call.days >= 2,
      sharedNumber: !!farmer && (sharedPayout.get(farmer.momoMsisdn) ?? 0) > 1,
      liveHeld: all.filter((c) => c.farmerId === farmerId && (FUNDED_LIVE_STATES as readonly string[]).includes(c.state)).reduce((s, c) => s + c.holdAmount, 0),
      now: L.now,
    };
  });
}

async function gatherBuyerFailures(L: Loader, fundingShare: number): Promise<BuyerFailureFacts[]> {
  const since = L.now - R6_WINDOW_DAYS * DAY;
  const all = await L.contracts();
  const unpaid = all.filter((c) => c.state === 'CANCELLED' && c.endReasonKey === 'funding_failed' && c.fundingAttempts >= R6_MIN_FUNDING_ATTEMPTS && (c.closedAt ?? 0) >= since);
  const byBuyer = new Map<string, Contract[]>();
  for (const c of unpaid) byBuyer.set(c.buyerId, [...(byBuyer.get(c.buyerId) ?? []), c]);
  const out: BuyerFailureFacts[] = [];
  for (const [buyerId, list] of byBuyer) {
    if (list.length < R6_MIN_FAILURES) continue;
    const waiting = all.filter((c) => c.buyerId === buyerId && (c.state === 'ACCEPTED' || c.state === 'FUNDING_FAILED'));
    out.push({
      buyerId,
      acceptedOrders: all.filter((c) => c.buyerId === buyerId && c.acceptedAt !== null && c.acceptedAt >= since).length,
      unpaid: list.map((c) => ({ contractId: c.id, endedAt: c.closedAt ?? 0, attempts: c.fundingAttempts })),
      waitingFarmers: new Set(waiting.map((c) => c.farmerId)).size,
      waitingAmount: waiting.reduce((s, c) => s + c.holdAmount, 0),
      platformFailureShare: fundingShare,
    });
  }
  return out;
}

async function gatherNewBuyers(L: Loader): Promise<NewBuyerFacts[]> {
  const young = [...(await L.buyers()).values()].filter((b) => L.now - b.createdAt < R7_MAX_ACCOUNT_AGE_DAYS * DAY);
  if (young.length === 0) return [];
  const ids = young.map((b) => b.id);
  const standing = new Map<string, 'unverified' | 'partly' | 'verified'>();
  for (const v of await db.select().from(verifications).where(and(eq(verifications.subjectKind, 'buyer'), inArray(verifications.subjectId, ids))).orderBy(verifications.createdAt)) standing.set(v.subjectId, v.level);
  const all = await L.contracts();
  const events = await db
    .select({ offerId: offerEvents.offerId, units: offerEvents.units, pricePerUnit: offerEvents.pricePerUnit, lotId: offers.lotId, farmerId: offers.farmerId, buyerId: offers.buyerId })
    .from(offerEvents)
    .innerJoin(offers, eq(offers.id, offerEvents.offerId))
    .where(and(inArray(offers.buyerId, ids), eq(offerEvents.by, 'buyer'), inArray(offerEvents.action, ['bid', 'counter'])));
  const lotsById = new Map((await L.lots()).map((l) => [l.id, l]));
  const obs = await L.observations();
  const out: NewBuyerFacts[] = [];
  for (const b of young) {
    const best = new Map<string, NewBuyerFacts['bids'][number]>();
    for (const e of events.filter((x) => x.buyerId === b.id && x.pricePerUnit)) {
      const lot = lotsById.get(e.lotId);
      if (!lot) continue;
      const pool = poolFor(obs, lot.commodityId, lot.regionCode, L.now, (o) => o.reporterKey === `buyer:${b.id}` || o.refId === e.offerId);
      if (!poolStrongEnough(pool)) continue;
      const unit = getUnitById(lot.unitId);
      const usual = median(pool.prices);
      const ratio = e.pricePerUnit! / unit.kgPerUnit / usual;
      const prev = best.get(lot.id);
      if (!prev || ratio > prev.ratio) {
        best.set(lot.id, { lotId: lot.id, farmerId: e.farmerId, ratio, informalUnit: unit.isInformal, unitSlip: unitSlipLikely(lot.commodityId, lot.unitId, e.pricePerUnit, usual) });
      }
    }
    out.push({
      buyerId: b.id,
      accountAgeDays: (L.now - b.createdAt) / DAY,
      level: standing.get(b.id) ?? 'unverified',
      fundedOrders: all.filter((c) => c.buyerId === b.id && c.fundedAt !== null).length,
      bids: [...best.values()],
    });
  }
  return out;
}

async function gatherGrades(L: Loader): Promise<GradeFacts[]> {
  const graded = (await L.contracts()).filter((c) => c.finalGrade !== null && c.gradedAt !== null);
  const lotsById = new Map((await L.lots()).map((l) => [l.id, l]));
  // Only farmers with enough downgrades to matter are looked at further.
  const byFarmer = new Map<string, Contract[]>();
  for (const c of graded) byFarmer.set(c.farmerId, [...(byFarmer.get(c.farmerId) ?? []), c]);
  const rows = [...byFarmer.entries()].filter(([, list]) =>
    list.filter((c) => {
      const lot = lotsById.get(c.lotId);
      const d = bandRank(lot?.declaredBand);
      const f = bandRank(c.finalGrade);
      return d !== null && f !== null && d - f >= 2;
    }).length >= R9_MIN_DOWNGRADES,
  );
  if (rows.length === 0) return [];
  const ids = rows.flatMap(([, list]) => list.map((c) => c.id));
  const latest = new Map<string, { provider: 'hf' | 'mock' | 'inspector'; confidence: number | null }>();
  for (const g of await db.select().from(gradings).where(and(inArray(gradings.contractId, ids), eq(gradings.status, 'completed'))).orderBy(desc(gradings.attempt))) {
    if (!latest.has(g.contractId)) latest.set(g.contractId, { provider: g.provider, confidence: g.confidence });
  }
  return rows.map(([farmerId, list]) => ({
    farmerId,
    orders: list.flatMap((c) => {
      const lot = lotsById.get(c.lotId);
      const g = latest.get(c.id);
      if (!lot || !g) return [];
      return [{ contractId: c.id, gradedAt: c.gradedAt!, declaredBand: lot.declaredBand, finalGrade: c.finalGrade, qualityDeclared: lot.qualityDeclared, provider: g.provider, confidence: g.confidence, disputed: c.disputeNote !== null }];
    }),
  }));
}

async function gatherSharedNumbers(L: Loader): Promise<SharedNumberFacts[]> {
  const groups = await L.groupsOf();
  const byNumber = new Map<string, Array<(typeof farmers.$inferSelect)>>();
  for (const f of (await L.farmers()).values()) if (f.momoMsisdn) byNumber.set(f.momoMsisdn, [...(byNumber.get(f.momoMsisdn) ?? []), f]);
  const out: SharedNumberFacts[] = [];
  for (const list of byNumber.values()) {
    if (list.length < R10_MIN_ACCOUNTS) continue;
    const orgSets = list.map((f) => groups.get(f.id) ?? new Set<string>());
    const common = [...orgSets[0]!].filter((o) => orgSets.every((s) => s.has(o)));
    const districts = list.map((f) => f.district?.trim().toLowerCase() ?? null);
    out.push({ farmerIds: list.map((f) => f.id), sameGroup: common.length > 0, sameDistrict: districts[0] !== null && districts.every((d) => d === districts[0]) });
  }
  return out;
}

async function gatherSelfDealing(L: Loader): Promise<SelfDealFacts[]> {
  const people = await L.farmers();
  const payers = await L.buyers();
  const out: SelfDealFacts[] = [];
  const skip = ['OFFERED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED', 'FUNDING_FAILED'];
  for (const c of await L.contracts()) {
    if (skip.includes(c.state)) continue;
    const f = people.get(c.farmerId);
    const b = payers.get(c.buyerId);
    if (!f || !b) continue;
    const match: Array<'phone' | 'payout'> = [];
    // The same rule the price board uses to leave a deal with oneself out of the price (priceBoard.isWashTrade).
    if (isWashTrade(f.phone, b.phone)) match.push('phone');
    const fm = digits(f.momoMsisdn);
    const bm = digits(b.momoMsisdn);
    if ((fm && bm && fm === bm) || (fm && fm === digits(b.phone)) || (bm && bm === digits(f.phone))) match.push('payout');
    if (match.length) out.push({ contractId: c.id, farmerId: f.id, buyerId: b.id, match, moneyInFlight: (['FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DISPUTED', 'DELIVERED', 'CLAIMED', 'RECEIVED'] as string[]).includes(c.state), amount: c.holdAmount });
  }
  return out;
}

async function gatherPairDeals(L: Loader): Promise<PairDealFacts[]> {
  const since = L.now - R11_PAIR_DAYS * DAY;
  const deals = (await L.contracts()).filter((c) => (c.acceptedAt ?? 0) >= since && !['DECLINED', 'EXPIRED', 'OFFERED'].includes(c.state));
  const byPair = new Map<string, Contract[]>();
  for (const c of deals) byPair.set(`${c.buyerId}|${c.farmerId}`, [...(byPair.get(`${c.buyerId}|${c.farmerId}`) ?? []), c]);
  const pairs = [...byPair.values()].filter((list) => list.length >= 3);
  if (pairs.length === 0) return [];
  const obs = await L.observations();
  const people = await L.farmers();
  const payers = await L.buyers();
  const out: PairDealFacts[] = [];
  for (const list of pairs) {
    const pairKeys = new Set(list.map((c) => `deal:${c.id}`));
    for (const c of list) {
      const deal = obs.find((o) => o.source === 'deal' && o.reporterKey === `deal:${c.id}`);
      if (!deal) continue;
      const pool = obs.filter((o) => o.commodityId === deal.commodityId && !(o.reporterKey && pairKeys.has(o.reporterKey)));
      out.push({
        contractId: c.id,
        buyerId: c.buyerId,
        farmerId: c.farmerId,
        dealPerKg: deal.pricePerKg,
        usualPerKg: pool.length ? median(pool.map((o) => o.pricePerKg)) : 0,
        poolCount: pool.length,
        pairDeals: list.length,
        washTrade: isWashTrade(people.get(c.farmerId)?.phone, payers.get(c.buyerId)?.phone),
      });
    }
  }
  return out;
}

async function gatherConcentration(L: Loader): Promise<ConcentrationFacts[]> {
  const since = L.now - R11_CONCENTRATION_DAYS * DAY;
  const recent = (await L.observations()).filter((o) => o.observedAt >= since);
  const byCrop = new Map<string, Obs[]>();
  for (const o of recent) byCrop.set(o.commodityId, [...(byCrop.get(o.commodityId) ?? []), o]);
  const out: ConcentrationFacts[] = [];
  for (const [commodityId, rows] of byCrop) {
    const weight = (o: Obs) => SOURCE_WEIGHT[o.source as keyof typeof SOURCE_WEIGHT] ?? 0;
    const total = rows.reduce((s, o) => s + weight(o), 0);
    if (!(total > 0)) continue;
    const byActor = new Map<string, Obs[]>();
    for (const o of rows) if (o.reporterKey && /^(farmer|buyer):/.test(o.reporterKey)) byActor.set(o.reporterKey, [...(byActor.get(o.reporterKey) ?? []), o]);
    for (const [key, list] of byActor) {
      const [kind, id] = key.split(':') as ['farmer' | 'buyer', string];
      out.push({ actorKind: kind, actorId: id, commodityCode: getCommodityById(commodityId).code, actorReports: list.length, share: list.reduce((s, o) => s + weight(o), 0) / total, poolReports: rows.length });
    }
  }
  return out;
}

async function gatherTwoReports(L: Loader): Promise<TwoReportsFacts[]> {
  const cases = await db
    .select()
    .from(supportCases)
    .where(and(eq(supportCases.category, 'fraud'), isNotNull(supportCases.contractId), gte(supportCases.createdAt, L.now - R12_WINDOW_DAYS * DAY)));
  if (cases.length === 0) return [];
  const orders = new Map((await L.contracts()).map((c) => [c.id, c]));
  const people = await L.farmers();
  const payers = await L.buyers();
  const groups = await L.groupsOf();
  const bySubject = new Map<string, { kind: 'farmer' | 'buyer'; id: string; reports: TwoReportsFacts['reports'] }>();
  for (const k of cases) {
    const order = orders.get(k.contractId!);
    if (!order || (k.reporterKind !== 'farmer' && k.reporterKind !== 'buyer')) continue;
    // The subject is the other side of the order the case names.
    const subject = k.reporterKind === 'farmer' ? { kind: 'buyer' as const, id: order.buyerId } : { kind: 'farmer' as const, id: order.farmerId };
    const phone = k.reporterKind === 'farmer' ? people.get(k.reporterId)?.phone : payers.get(k.reporterId)?.phone;
    const key = `${subject.kind}:${subject.id}`;
    const entry = bySubject.get(key) ?? { ...subject, reports: [] };
    entry.reports.push({
      caseId: k.id,
      reporterKey: `${k.reporterKind}:${k.reporterId}`,
      phoneGroup: digits(phone) || `none:${k.reporterId}`,
      groupId: null,
      orderFunded: order.fundedAt !== null,
    });
    bySubject.set(key, entry);
  }
  const out: TwoReportsFacts[] = [];
  for (const entry of bySubject.values()) {
    // One shared group across every farmer who reported means they reported as members of the same group.
    const farmerReporters = entry.reports.filter((r) => r.reporterKey.startsWith('farmer:')).map((r) => r.reporterKey.slice(7));
    if (farmerReporters.length === entry.reports.length && farmerReporters.length > 1) {
      const sets = farmerReporters.map((id) => groups.get(id) ?? new Set<string>());
      const common = [...sets[0]!].filter((o) => sets.every((s) => s.has(o)));
      if (common.length) for (const r of entry.reports) r.groupId = common[0]!;
    }
    out.push({ subjectKind: entry.kind, subjectId: entry.id, reports: entry.reports });
  }
  return out;
}

async function gatherBursts(L: Loader): Promise<BurstFacts[]> {
  const young = [...(await L.farmers()).values()].filter((f) => L.now - f.createdAt < R14_MAX_ACCOUNT_AGE_DAYS * DAY);
  if (young.length === 0) return [];
  const groups = await L.groupsOf();
  const all = await L.lots();
  const out: BurstFacts[] = [];
  for (const f of young) {
    const mine = all.filter((l) => l.farmerId === f.id).sort((a, b) => a.createdAt - b.createdAt);
    let best = { lots: 0, crops: 0 };
    for (let i = 0; i < mine.length; i++) {
      const window = mine.filter((l) => l.createdAt >= mine[i]!.createdAt && l.createdAt < mine[i]!.createdAt + 24 * HOUR);
      if (window.length > best.lots) best = { lots: window.length, crops: new Set(window.map((l) => l.commodityId)).size };
    }
    out.push({ farmerId: f.id, accountAgeDays: (L.now - f.createdAt) / DAY, lotsIn24h: best.lots, crops: best.crops, inGroup: (groups.get(f.id)?.size ?? 0) > 0 });
  }
  return out;
}

async function gatherUnreachable(L: Loader): Promise<UnreachableFacts[]> {
  const calls = await L.failedCalls();
  const all = await L.contracts();
  const live = ['ACCEPTED', 'FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DELIVERED'];
  const out: UnreachableFacts[] = [];
  for (const [farmerId, c] of calls) {
    const orders = all.filter((o) => o.farmerId === farmerId && live.includes(o.state));
    out.push({ farmerId, liveOrders: orders.length, failedCalls: c.count, distinctDays: c.days, heldAmount: orders.filter((o) => o.fundedAt !== null).reduce((s, o) => s + o.holdAmount, 0) });
  }
  return out;
}

async function gatherSpikeCounts(L: Loader): Promise<RiskFacts['spikeCounts']> {
  const since = (family: SpikeFamily) => L.now - SPIKES[family].hours * HOUR;
  const holds = await db
    .select({ status: payments.status })
    .from(payments)
    .where(and(eq(payments.direction, 'collection'), inArray(payments.status, ['successful', 'failed']), gte(payments.createdAt, since('funding'))));
  const all = await L.contracts();
  const lotsById = new Map((await L.lots()).map((l) => [l.id, l]));
  const gradedRecent = all.filter((c) => c.finalGrade !== null && c.gradedAt !== null && c.gradedAt >= since('grading'));
  const real = new Set<string>();
  if (gradedRecent.length) {
    for (const g of await db.select({ contractId: gradings.contractId, provider: gradings.provider }).from(gradings).where(and(inArray(gradings.contractId, gradedRecent.map((c) => c.id)), eq(gradings.status, 'completed')))) {
      if (g.provider !== 'mock') real.add(g.contractId);
    }
  }
  const graded = gradedRecent.filter((c) => real.has(c.id) && lotsById.get(c.lotId)?.qualityDeclared);
  const down = graded.filter((c) => {
    const d = bandRank(lotsById.get(c.lotId)?.declaredBand);
    const f = bandRank(c.finalGrade);
    return d !== null && f !== null && f < d;
  });
  const funded = all.filter((c) => c.fundedAt !== null && c.fundedAt >= since('delivery'));
  const calls = await db
    .select({ status: voiceCalls.status })
    .from(voiceCalls)
    .where(and(eq(voiceCalls.direction, 'outbound'), inArray(voiceCalls.status, ['completed', 'failed', 'no_answer']), gte(voiceCalls.createdAt, since('voice'))));
  return {
    funding: { failed: holds.filter((h) => h.status === 'failed').length, total: holds.length },
    grading: { failed: down.length, total: graded.length },
    delivery: { failed: funded.filter((c) => c.state === 'CANCELLED_REFUNDED' && c.endReasonKey === 'pickup_window_missed').length, total: funded.length },
    voice: { failed: calls.filter((c) => c.status !== 'completed').length, total: calls.length },
  };
}

/** Read everything the rules need. Never throws: a gatherer that fails is named in `failed` and its rules are skipped. */
export async function gatherRiskFacts(now = Date.now()): Promise<RiskFacts> {
  const L = new Loader(now);
  const failed: string[] = [];
  const spikeCounts = await guarded('spikes', failed, { funding: { failed: 0, total: 0 }, grading: { failed: 0, total: 0 }, delivery: { failed: 0, total: 0 }, voice: { failed: 0, total: 0 } }, () => gatherSpikeCounts(L));
  const fundingShare = spikeCounts.funding.total > 0 ? spikeCounts.funding.failed / spikeCounts.funding.total : 0;
  return {
    now,
    priceFar: await guarded('priceFar', failed, [], () => gatherPriceFar(L)),
    quantity: await guarded('quantity', failed, [], () => gatherQuantity(L)),
    duplicates: await guarded('duplicates', failed, [], () => gatherDuplicates(L)),
    doubleCommit: await guarded('doubleCommit', failed, [], () => gatherDoubleCommit(L)),
    farmerFailures: await guarded('farmerFailures', failed, [], () => gatherFarmerFailures(L)),
    buyerFailures: await guarded('buyerFailures', failed, [], () => gatherBuyerFailures(L, fundingShare)),
    newBuyers: await guarded('newBuyers', failed, [], () => gatherNewBuyers(L)),
    grades: await guarded('grades', failed, [], () => gatherGrades(L)),
    sharedNumbers: await guarded('sharedNumbers', failed, [], () => gatherSharedNumbers(L)),
    selfDealing: await guarded('selfDealing', failed, [], () => gatherSelfDealing(L)),
    pairDeals: await guarded('pairDeals', failed, [], () => gatherPairDeals(L)),
    concentration: await guarded('concentration', failed, [], () => gatherConcentration(L)),
    twoReports: await guarded('twoReports', failed, [], () => gatherTwoReports(L)),
    bursts: await guarded('bursts', failed, [], () => gatherBursts(L)),
    unreachable: await guarded('unreachable', failed, [], () => gatherUnreachable(L)),
    spikeCounts,
    failed,
  };
}
