import { and, desc, eq, inArray, isNull, lt, notInArray, sql } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import {
  buyers,
  contracts,
  demands,
  farmers,
  lots,
  matches,
  offerEvents,
  offers,
  organisations,
  units,
  type Demand,
  type Lot,
  type Offer,
  type OfferEvent,
} from '../db/schema';
import { t } from '../i18n';
import { queueBuyerNotification } from './buyerNotifications';
import { noteIfCombinedReady } from './combined';
import { DomainError, notFound } from './errors';
import { haversineKm, resolvePoint } from './geo';
import { clockCompatible, farmerStats, gradeAccepted, scoreLotForDemand } from './matching';
import { queueSms } from './notifications';
import { publishLive } from './events';
import { observePrice } from './priceIntel';
import { getCommodityById, getRegion, getUnitById } from './registries';
import { appendLotEvent, type DbLike } from './trace';
import { formatGhs } from './types';
import { platformFeeFor } from './settlement';
import { queueVoiceCall } from './voiceCalls';

/**
 * Offer threads (Phase 1, docs/PHASE1.md): every offer is a negotiation
 * between one buyer and one farmer about one listing. The party whose turn it
 * is accepts, counters or rejects; the waiting party may withdraw; a proposal
 * lapses on the commodity's offer clock, restarted by each counter. Accepting
 * creates the order — a contract in ACCEPTED with the exact agreed total —
 * and every later step (payment, pickup, grading, transport) is unchanged.
 */

export type Party = 'buyer' | 'farmer';
export type Channel = 'web' | 'ussd' | 'ivr' | 'system';

const HOUR_MS = 60 * 60 * 1000;
/** A proposal waiting this long on the farmer gets one reminder SMS. */
export const OFFER_REMINDER_AFTER_MS = 3 * HOUR_MS;
/** How long a farmer's yes to a combined order waits for the rest of it (never past the delivery window). */
export const COMBINED_YES_MS = 72 * HOUR_MS;

// ── reading ────────────────────────────────────────────────────────────────

interface LotUnit {
  code: string;
  nameKey: string;
  kgPerUnit: number;
}

// Units are registry data (cached in memory), so these stay synchronous.
function lotUnit(lot: Lot): LotUnit {
  const unit = getUnitById(lot.unitId);
  return { code: unit.code, nameKey: unit.nameKey, kgPerUnit: unit.kgPerUnit };
}

/** Whole units still on the listing (a part-unit left over never sells on its own). */
export function unitsAvailable(lot: Lot): number {
  const { kgPerUnit } = lotUnit(lot);
  return kgPerUnit > 0 ? Math.floor(lot.remainingKg / kgPerUnit + 1e-9) : 0;
}

export async function getOffer(id: string): Promise<Offer> {
  const offer = (await db.select().from(offers).where(eq(offers.id, id)))[0];
  if (!offer) throw notFound('offer');
  return offer;
}

export async function listOfferEvents(offerId: string): Promise<OfferEvent[]> {
  return (await db.select().from(offerEvents).where(eq(offerEvents.offerId, offerId)).orderBy(offerEvents.createdAt));
}

async function listOffers(where: ReturnType<typeof eq>, status?: 'open' | 'closed'): Promise<Offer[]> {
  const rows = (await db.select().from(offers).where(where).orderBy(desc(offers.updatedAt)));
  if (status === 'open') return rows.filter((o) => o.status === 'open');
  if (status === 'closed') return rows.filter((o) => o.status !== 'open');
  return rows;
}

export const listOffersForBuyer = (buyerId: string, status?: 'open' | 'closed') => listOffers(eq(offers.buyerId, buyerId), status);
export const listOffersForFarmer = (farmerId: string, status?: 'open' | 'closed') => listOffers(eq(offers.farmerId, farmerId), status);
/** Every thread a buyer request started or that answers it (engine bids and farmers' offers), newest first. */
export const listOffersForDemand = (demandId: string, status?: 'open' | 'closed') => listOffers(eq(offers.demandId, demandId), status);
export const listOpenOffersForLot = async (lotId: string) =>
  (await db.select().from(offers).where(and(eq(offers.lotId, lotId), eq(offers.status, 'open'))));

/** Everything a screen needs to draw one thread — the shape agreed with the web (docs/PHASE1.md). */
export interface OfferView {
  id: string;
  status: Offer['status'];
  turn: Offer['turn'];
  lot: {
    id: string;
    lotCode: string;
    commodityCode: string;
    commodityName: string;
    unitCode: string;
    unitName: string;
    kgPerUnit: number;
    askingPricePerUnit: number | null;
    unitsAvailable: number;
    declaredBand: string;
    /** False = the farmer was not asked about quality: show "not yet graded", not the band. */
    qualityDeclared: boolean;
    community: string | null;
    regionName: string;
  };
  buyer: { id: string; name: string; company: string | null };
  farmer: { id: string; name: string; regionName: string };
  requestId: string | null;
  /** Set when this is one part of a combined order: it becomes a sale only when the buyer confirms the whole. */
  combined: { minKg: number; confirmed: boolean } | null;
  /** The group that put this listing forward, if one did. */
  group: { id: string; name: string; kind: string; verified: boolean } | null;
  current: { units: number; pricePerUnit: number; total: number; by: Party; at: number };
  expiresAt: number | null;
  contractId: string | null;
  history: Array<{
    by: OfferEvent['by'];
    action: OfferEvent['action'];
    units: number | null;
    pricePerUnit: number | null;
    total: number | null;
    /** The price before this move, so a screen can say "up GHS 20". */
    previousPricePerUnit: number | null;
    channel: OfferEvent['channel'];
    at: number;
  }>;
  createdAt: number;
}

export async function describeOffer(offer: Offer, opts: { photoUrl?: (lotId: string) => string | null | Promise<string | null> } = {}): Promise<OfferView & { lot: { photoUrl: string | null } }> {
  const photoUrls = opts.photoUrl ? async ([lotId]: string[]) => new Map([[lotId!, (await opts.photoUrl!(lotId!)) ?? null]]) : undefined;
  return (await describeOffers([offer], { photoUrls }))[0]!;
}

/**
 * `describeOffer` for a whole list, in the list's order: a fixed number of queries however long
 * the list is (one per table, not one per table per thread). `photoUrls` gets every lot id at once.
 */
export async function describeOffers(
  list: Offer[],
  opts: { photoUrls?: (lotIds: string[]) => Promise<Map<string, string | null>> } = {},
): Promise<Array<OfferView & { lot: { photoUrl: string | null } }>> {
  if (list.length === 0) return [];
  const ids = (pick: (o: Offer) => string | null) => [...new Set(list.map(pick).filter((id): id is string => id !== null))];
  const lotIds = ids((o) => o.lotId);
  const demandIds = ids((o) => o.demandId);
  const orgIds = ids((o) => o.organisationId);
  const [lotRows, buyerRows, farmerRows, eventRows, demandRows, orgRows, photoUrls] = await Promise.all([
    db.select().from(lots).where(inArray(lots.id, lotIds)),
    db.select().from(buyers).where(inArray(buyers.id, ids((o) => o.buyerId))),
    db.select().from(farmers).where(inArray(farmers.id, ids((o) => o.farmerId))),
    db.select().from(offerEvents).where(inArray(offerEvents.offerId, ids((o) => o.id))).orderBy(offerEvents.createdAt),
    demandIds.length ? db.select().from(demands).where(inArray(demands.id, demandIds)) : [],
    orgIds.length ? db.select().from(organisations).where(inArray(organisations.id, orgIds)) : [],
    opts.photoUrls?.(lotIds),
  ]);
  const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
  const lotById = byId(lotRows);
  const buyerById = byId(buyerRows);
  const farmerById = byId(farmerRows);
  const demandById = byId(demandRows);
  const orgById = byId(orgRows);
  const eventsByOffer = new Map<string, OfferEvent[]>();
  for (const e of eventRows) eventsByOffer.set(e.offerId, [...(eventsByOffer.get(e.offerId) ?? []), e]);

  return list.map((offer) => {
    const lot = lotById.get(offer.lotId)!;
    const commodity = getCommodityById(lot.commodityId);
    const unit = lotUnit(lot);
    const buyer = buyerById.get(offer.buyerId);
    const farmer = farmerById.get(offer.farmerId);
    let lastPrice: number | null = null;
    const history = (eventsByOffer.get(offer.id) ?? []).map((e) => {
      const previous = e.pricePerUnit !== null ? lastPrice : null;
      if (e.pricePerUnit !== null) lastPrice = e.pricePerUnit;
      return {
        by: e.by,
        action: e.action,
        units: e.units,
        pricePerUnit: e.pricePerUnit,
        total: e.units !== null && e.pricePerUnit !== null ? Math.round(e.units * e.pricePerUnit) : null,
        previousPricePerUnit: e.action === 'counter' ? previous : null,
        channel: e.channel,
        at: e.createdAt,
      };
    });
    // As combinedOf and groupOf, from the rows read above.
    const demand = offer.demandId ? demandById.get(offer.demandId) : undefined;
    const combined = demand && demand.combinedMinKg !== null ? demand : null;
    const org = offer.organisationId ? orgById.get(offer.organisationId) : undefined;
    return {
      id: offer.id,
      status: offer.status,
      turn: offer.turn,
      lot: {
        id: lot.id,
        lotCode: lot.lotCode,
        commodityCode: commodity.code,
        commodityName: t('en', commodity.nameKey),
        unitCode: unit.code,
        unitName: t('en', unit.nameKey),
        kgPerUnit: unit.kgPerUnit,
        askingPricePerUnit: lot.askingPricePerUnit,
        unitsAvailable: ['registered', 'matched'].includes(lot.status) ? unitsAvailable(lot) : 0,
        declaredBand: lot.declaredBand,
        qualityDeclared: lot.qualityDeclared,
        community: lot.community,
        regionName: t('en', getRegion(lot.regionCode).nameKey),
        photoUrl: photoUrls?.get(lot.id) ?? null,
      },
      buyer: { id: offer.buyerId, name: buyer?.name ?? 'Buyer', company: buyer?.company ?? null },
      farmer: {
        id: offer.farmerId,
        name: farmer?.name ?? 'Farmer',
        regionName: farmer ? t('en', getRegion(farmer.regionCode).nameKey) : '',
      },
      requestId: offer.demandId,
      combined: combined ? { minKg: combined.combinedMinKg!, confirmed: combined.combinedConfirmedAt !== null } : null,
      group: org ? { id: org.id, name: org.name, kind: org.kind, verified: org.verifiedAt !== null } : null,
      current: {
        units: offer.units,
        pricePerUnit: offer.pricePerUnit,
        total: Math.round(offer.units * offer.pricePerUnit),
        by: offer.proposedBy,
        at: offer.proposedAt,
      },
      expiresAt: offer.status === 'open' ? offer.expiresAt : null,
      contractId: offer.contractId,
      history,
      createdAt: offer.createdAt,
    };
  });
}

// ── combined orders (docs/specs/groups.md) ────────────────────────────────

/** The request behind this thread when it asks for one combined order, else null. */
export async function combinedOf(offer: Pick<Offer, 'demandId'>): Promise<Demand | null> {
  if (!offer.demandId) return null;
  const demand = (await db.select().from(demands).where(eq(demands.id, offer.demandId)))[0];
  return demand && demand.combinedMinKg !== null ? demand : null;
}

export async function groupOf(organisationId: string | null): Promise<OfferView['group']> {
  if (!organisationId) return null;
  const org = (await db.select().from(organisations).where(eq(organisations.id, organisationId)))[0];
  return org ? { id: org.id, name: org.name, kind: org.kind, verified: org.verifiedAt !== null } : null;
}

function combinedYesUntil(demand: Demand, lot: Lot, now: number): number {
  return Math.min(demand.windowEnd, now + Math.max(proposalTtlMs(lot), COMBINED_YES_MS));
}

/** A thread on a request ends with the request's window if that comes before its own clock. */
function requestThreadUntil(demand: Demand, lot: Lot, now: number): number {
  return Math.min(now + proposalTtlMs(lot), demand.windowEnd);
}

/** No yes is taken for an order that can no longer be confirmed. */
function assertStillWanted(demand: Demand): void {
  if (demand.status === 'cancelled' || demand.status === 'expired' || demand.windowEnd <= Date.now()) {
    throw new DomainError('The buyer has closed this request', 'OFFER_CLOSED', 409);
  }
}

/**
 * A farmer's yes to a combined order must be given knowing that is what it is. A yes
 * (or a counter, which is a yes at another price) by IVR is taken only from a call that
 * has said so (`toldCombined`); otherwise the farmer is texted where to answer.
 */
async function assertToldCombined(offer: Offer, channel: Channel, toldCombined: boolean): Promise<void> {
  if (channel !== 'ivr' || toldCombined) return;
  await notifyFarmerSms(offer, 'sms.combinedUseUssd');
  // The one code the voice flows already treat as "not here, not now".
  throw new DomainError('Answer a combined order by dialling the short code', 'NOT_YOUR_TURN', 409);
}

// ── validation helpers ────────────────────────────────────────────────────

function proposalTtlMs(lot: Lot): number {
  return getCommodityById(lot.commodityId).clock.offerTtlMinutes * 60 * 1000;
}

async function assertProposal(lot: Lot, unitsWanted: number, pricePerUnit: number): Promise<void> {
  if (!Number.isFinite(unitsWanted) || unitsWanted <= 0 || !Number.isInteger(unitsWanted)) {
    throw new DomainError('Offer a whole number of units — at least 1', 'INVALID_UNITS');
  }
  if (!Number.isInteger(pricePerUnit) || pricePerUnit <= 0) {
    throw new DomainError('Enter a price above zero', 'INVALID_PRICE');
  }
  if (lot.status !== 'registered' && lot.status !== 'matched') {
    throw new DomainError('This listing is no longer on the market', 'LOT_CLOSED', 409);
  }
  const left = await unitsAvailable(lot);
  if (unitsWanted > left) {
    const unit = await lotUnit(lot);
    throw new DomainError(
      left > 0 ? `Only ${left} ${t('en', unit.nameKey)}${left === 1 ? '' : 's'} left on this listing now` : 'Nothing is left on this listing now',
      'NOT_ENOUGH_LEFT',
      409,
    );
  }
}

async function record(offerId: string, by: OfferEvent['by'], action: OfferEvent['action'], channel: Channel, units?: number, price?: number): Promise<void> {
  (await db.insert(offerEvents)
        .values({ offerId, by, action, channel, units: units ?? null, pricePerUnit: price ?? null }));
  const thread = (await db.select().from(offers).where(eq(offers.id, offerId)))[0];
  if (thread) publishLive({ topic: 'offers', audience: [`farmer:${thread.farmerId}`, `buyer:${thread.buyerId}`], ref: { offerId } });
  // What people propose and agree is the freshest price signal the platform has (D-053).
  // The engine's own opening bids are derived from a request, not a person's offer — skip them.
  if (price !== undefined && channel !== 'system' && (action === 'bid' || action === 'counter' || action === 'accept')) {
    const offer = (await db.select().from(offers).where(eq(offers.id, offerId)))[0];
    const lot = offer ? (await db.select().from(lots).where(eq(lots.id, offer.lotId)))[0] : undefined;
    if (lot && offer) {
      // A deal is one report, keyed by the contract it made; two deals between the same pair of accounts
      // within a week are collapsed into one by the board (domain/priceBoard.ts). A bid or counter is the
      // hope of the side that made it. A deal with no contract yet falls back to the offer it came from.
      const reporterKey =
        action === 'accept' ? `deal:${offer.contractId ?? offerId}` : by === 'buyer' ? `buyer:${offer.buyerId}` : `farmer:${offer.farmerId}`;
      await observePrice({
                commodityId: lot.commodityId,
                regionCode: lot.regionCode,
                pricePerKg: Math.round(price / (await lotUnit(lot)).kgPerUnit),
                source: action === 'accept' ? 'deal' : 'offer',
                refId: offerId,
                reporterKey,
              });
    }
  }
}

/**
 * Give back request kilograms a thread was holding (reject, withdraw, expire).
 * One statement, worked out by the database from the row as it is at that
 * moment: a read-then-write here could put "open" back on a request the buyer
 * withdrew in between, and a reopened request can be bid on and charged for.
 */
async function releaseHeldDemand(offer: Offer): Promise<void> {
  if (!offer.demandId || offer.heldDemandKg <= 0) return;
  const freed = sql`least(${demands.quantityKg}, ${demands.remainingKg} + ${offer.heldDemandKg})`;
  (await db.update(demands)
        .set({ remainingKg: freed, status: sql`case when ${freed} >= ${demands.quantityKg} then 'open' else 'partially_matched' end` })
        // A confirmed combined order is closed: nothing reopens it.
        .where(and(eq(demands.id, offer.demandId), notInArray(demands.status, ['expired', 'cancelled']), isNull(demands.combinedConfirmedAt))));
}

/**
 * Take kilograms of a request for a new negotiation. The request row is locked
 * and read afresh inside the caller's transaction: what the caller read earlier
 * may be minutes old (the matching engine lists requests long before it bids),
 * and by now the buyer may have withdrawn it or another bid taken the kilos.
 * Without this a withdrawn request is reopened by the write, or two bids
 * together promise more than the buyer asked for.
 */
async function holdDemandKg(tx: DbLike, demandId: string, kg: number): Promise<Demand> {
  const demand = (await tx.select().from(demands).where(eq(demands.id, demandId)).for('update'))[0];
  if (!demand || (demand.status !== 'open' && demand.status !== 'partially_matched')) {
    throw new DomainError('This request is no longer open', 'REQUEST_CLOSED', 409);
  }
  if (kg > demand.remainingKg + 1e-9) {
    throw new DomainError(`The buyer needs only ${Math.floor(demand.remainingKg)}kg more`, 'MORE_THAN_NEEDED', 409);
  }
  const remaining = Math.max(0, demand.remainingKg - kg);
  (await tx.update(demands)
        .set({ remainingKg: remaining, status: remaining <= 0 ? 'fulfilled' : 'partially_matched' })
        .where(eq(demands.id, demand.id)));
  return { ...demand, remainingKg: remaining };
}

// ── notifications ─────────────────────────────────────────────────────────

async function sayUnits(locale: string, offer: Pick<Offer, 'units'>, lot: Lot): Promise<{ units: number; unit: string }> {
  return { units: offer.units, unit: t(locale, (await lotUnit(lot)).nameKey) };
}

/** Tell the farmer it is their turn: SMS always, and a call they can answer by keypad. */
async function notifyFarmerTurn(offer: Offer, templateKey: 'sms.bidReceived' | 'sms.counterReceived'): Promise<void> {
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, offer.farmerId)))[0];
  const lot = (await db.select().from(lots).where(eq(lots.id, offer.lotId)))[0];
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, offer.buyerId)))[0];
  if (!farmer || !lot) return;
  const commodity = getCommodityById(lot.commodityId);
  const combined = await combinedOf(offer);
  const group = await groupOf(offer.organisationId);
  await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey: combined && templateKey === 'sms.bidReceived' ? (group ? 'sms.groupAsk' : 'sms.combinedAsk') : templateKey,
        params: {
          buyer: buyer?.company ?? buyer?.name ?? 'A buyer',
          group: group?.name ?? '',
          ...await sayUnits(farmer.locale, offer, lot),
          commodity: t(farmer.locale, commodity.nameKey),
          price: formatGhs(offer.pricePerUnit),
          total: formatGhs(Math.round(offer.units * offer.pricePerUnit)),
          code: config.USSD_SHORTCODE,
        },
        lotId: lot.id,
      });
  // No automatic call for a combined part; a farmer who calls in can answer it.
  if (!combined) await queueVoiceCall({ phone: farmer.phone, locale: farmer.locale, flow: 'bid', offerId: offer.id });
}

async function notifyBuyer(offer: Offer, templateKey: string, extra: Record<string, string | number> = {}): Promise<void> {
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, offer.farmerId)))[0];
  const lot = (await db.select().from(lots).where(eq(lots.id, offer.lotId)))[0];
  if (!lot) return;
  const commodity = getCommodityById(lot.commodityId);
  await queueBuyerNotification({
        buyerId: offer.buyerId,
        templateKey,
        params: {
          farmer: farmer?.name ?? 'The farmer',
          ...await sayUnits('en', offer, lot),
          commodity: t('en', commodity.nameKey),
          price: formatGhs(offer.pricePerUnit),
          total: formatGhs(Math.round(offer.units * offer.pricePerUnit)),
          ...extra,
        },
        lotId: lot.id,
        contractId: offer.contractId ?? undefined,
      });
}

export async function notifyFarmerSms(offer: Offer, templateKey: string, extra: Record<string, string> = {}): Promise<void> {
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, offer.farmerId)))[0];
  const lot = (await db.select().from(lots).where(eq(lots.id, offer.lotId)))[0];
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, offer.buyerId)))[0];
  if (!farmer || !lot) return;
  const commodity = getCommodityById(lot.commodityId);
  await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey,
        params: {
          buyer: buyer?.company ?? buyer?.name ?? 'The buyer',
          ...await sayUnits(farmer.locale, offer, lot),
          commodity: t(farmer.locale, commodity.nameKey),
          price: formatGhs(offer.pricePerUnit),
          total: formatGhs(Math.round(offer.units * offer.pricePerUnit)),
          code: config.USSD_SHORTCODE,
          ...extra,
        },
        lotId: lot.id,
        contractId: offer.contractId ?? undefined,
      });
}

// ── starting a thread ─────────────────────────────────────────────────────

export interface BidInput {
  buyerId: string;
  lotId: string;
  units: number;
  pricePerUnit: number;
  channel?: Channel;
}

/** A buyer bids on a listing. Nothing is reserved: many buyers may bid; the first acceptance wins. */
export async function placeBid(input: BidInput): Promise<Offer> {
  const lot = (await db.select().from(lots).where(eq(lots.id, input.lotId)))[0];
  if (!lot) throw notFound('lot');
  await assertProposal(lot, input.units, input.pricePerUnit);

  const now = Date.now();
  // Bids on one listing take turns (its row is held to the end): a double tap, or a retry
  // landing with the first, finds the first bid instead of making a second offer.
  const offer = await db.transaction(async (tx) => {
    await tx.select({ id: lots.id }).from(lots).where(eq(lots.id, lot.id)).for('update');
    const open = (await tx
        .select()
        .from(offers)
        .where(and(eq(offers.lotId, lot.id), eq(offers.buyerId, input.buyerId), eq(offers.status, 'open'))))[0];
    if (open) throw new DomainError('You already have an open offer on this listing — answer or change that one', 'OFFER_EXISTS', 409);
    return (await tx
        .insert(offers)
        .values({
          lotId: lot.id,
          buyerId: input.buyerId,
          farmerId: lot.farmerId,
          turn: 'farmer',
          units: input.units,
          pricePerUnit: input.pricePerUnit,
          proposedBy: 'buyer',
          proposedAt: now,
          expiresAt: now + proposalTtlMs(lot),
        })
        .returning())[0]!;
  });
  await record(offer.id, 'buyer', 'bid', input.channel ?? 'web', input.units, input.pricePerUnit);
  await notifyFarmerTurn(offer, 'sms.bidReceived');
  return offer;
}

export interface RequestOfferInput {
  farmerId: string;
  demandId: string;
  lotId: string;
  units: number;
  pricePerUnit: number;
  channel?: Channel;
}

/** A farmer answers a buyer request with one of their listings. Holds that many kg of the request. */
export async function offerOnRequest(input: RequestOfferInput): Promise<Offer> {
  const lot = (await db.select().from(lots).where(eq(lots.id, input.lotId)))[0];
  if (!lot) throw notFound('lot');
  if (lot.farmerId !== input.farmerId) throw new DomainError('Not your listing', 'FORBIDDEN', 403);
  const demand = (await db.select().from(demands).where(eq(demands.id, input.demandId)))[0];
  if (!demand || demand.origin !== 'request') throw notFound('request');
  if (demand.status !== 'open' && demand.status !== 'partially_matched') {
    throw new DomainError('This request is no longer open', 'REQUEST_CLOSED', 409);
  }
  if (demand.commodityId !== lot.commodityId) throw new DomainError('That listing is a different crop from the request', 'WRONG_CROP');
  await assertProposal(lot, input.units, input.pricePerUnit);
  const combined = demand.combinedMinKg !== null;
  // Parts of one order go to one buyer together, so each must meet what was asked.
  if (combined && !(gradeAccepted(lot, demand) && clockCompatible(lot, demand, getCommodityById(lot.commodityId).clock))) {
    throw new DomainError('That listing does not meet the grade or date this order asks for', 'DOES_NOT_FIT', 409);
  }
  const kg = input.units * (await lotUnit(lot)).kgPerUnit;
  if (kg > demand.remainingKg + 1e-9) {
    throw new DomainError(`The buyer needs only ${Math.floor(demand.remainingKg)}kg more`, 'MORE_THAN_NEEDED', 409);
  }
  const already = (await db
      .select()
      .from(offers)
      .where(and(eq(offers.lotId, lot.id), eq(offers.demandId, demand.id), eq(offers.status, 'open'))))[0];
  if (already) throw new DomainError('You already have an open offer on this request — answer or change that one', 'OFFER_EXISTS', 409);

  const now = Date.now();
  const offer = await db.transaction(async (tx) => {
      await holdDemandKg(tx, demand.id, kg); // the request as it is now, not as read above
      // Asked again with the request held: a double tap that passed the check above together
      // with the first finds the first offer now, and the kilos it would have held go back.
      const twice = (await tx
          .select({ id: offers.id })
          .from(offers)
          .where(and(eq(offers.lotId, lot.id), eq(offers.demandId, demand.id), eq(offers.status, 'open'))))[0];
      if (twice) throw new DomainError('You already have an open offer on this request — answer or change that one', 'OFFER_EXISTS', 409);
      const row = (await tx
                  .insert(offers)
                  .values({
                    lotId: lot.id,
                    buyerId: demand.buyerId,
                    farmerId: lot.farmerId,
                    demandId: demand.id,
                    turn: 'buyer',
                    units: input.units,
                    pricePerUnit: input.pricePerUnit,
                    proposedBy: 'farmer',
                    proposedAt: now,
                    expiresAt: combined ? combinedYesUntil(demand, lot, now) : requestThreadUntil(demand, lot, now),
                    heldDemandKg: kg,
                  })
                  .returning())[0]!;
      return row;
    });
  await record(offer.id, 'farmer', 'bid', input.channel ?? 'web', input.units, input.pricePerUnit);
  if (combined) {
    await notifyFarmerSms(offer, 'sms.combinedAgreed');
    await noteIfCombinedReady(demand.id);
  } else {
    await notifyBuyer(offer, 'notif.farmerOffered');
  }
  return offer;
}

/**
 * The matching engine's suggestion (D-016 one shot per lot+request kept): a
 * request that fits a listing becomes a buyer bid at the request's price for
 * the listing's declared grade, holding that many kg of the request.
 */
export async function engineBid(args: { demandId: string; lot: Lot; units: number; pricePerUnit: number; organisationId?: string }): Promise<Offer> {
  const { lot } = args;
  const demand = (await db.select().from(demands).where(eq(demands.id, args.demandId)))[0]!;
  const kg = args.units * (await lotUnit(lot)).kgPerUnit;
  const now = Date.now();
  const offer = await db.transaction(async (tx) => {
      // Throws REQUEST_CLOSED / MORE_THAN_NEEDED when the request moved since the engine listed it.
      await holdDemandKg(tx, demand.id, kg);
      const row = (await tx
                  .insert(offers)
                  .values({
                    lotId: lot.id,
                    buyerId: demand.buyerId,
                    farmerId: lot.farmerId,
                    demandId: demand.id,
                    organisationId: args.organisationId ?? null,
                    turn: 'farmer',
                    units: args.units,
                    pricePerUnit: args.pricePerUnit,
                    proposedBy: 'buyer',
                    proposedAt: now,
                    expiresAt: requestThreadUntil(demand, lot, now),
                    heldDemandKg: kg,
                  })
                  .returning())[0]!;
      await appendLotEvent(tx, {
              lotId: lot.id,
              type: 'MATCHED',
              actorType: 'system',
              payload: { demandId: demand.id, offerId: row.id, allocatedKg: kg },
            });
      return row;
    });
  await record(offer.id, 'system', 'bid', 'system', args.units, args.pricePerUnit);
  await notifyFarmerTurn(offer, 'sms.bidReceived');
  return offer;
}

// ── moves ─────────────────────────────────────────────────────────────────

function partyId(offer: Offer, party: Party): string {
  return party === 'buyer' ? offer.buyerId : offer.farmerId;
}

async function loadForMove(offerId: string, party: Party, actorId: string): Promise<Offer> {
  const offer = await getOffer(offerId);
  if (partyId(offer, party) !== actorId) throw new DomainError('Not your offer', 'FORBIDDEN', 403);
  if (offer.status !== 'open') throw new DomainError(`This offer is already ${offer.status}`, 'OFFER_CLOSED', 409);
  if (offer.expiresAt !== null && offer.expiresAt < Date.now()) {
    await expireOffer(offer);
    throw new DomainError('This offer has lapsed — make a new one', 'OFFER_EXPIRED', 409);
  }
  return offer;
}

function assertTurn(offer: Offer, party: Party): void {
  if (offer.turn !== party) throw new DomainError('It is the other side’s turn to answer', 'NOT_YOUR_TURN', 409);
}

export async function counterOffer(
  offerId: string,
  party: Party,
  actorId: string,
  input: { units?: number; pricePerUnit: number },
  channel: Channel = 'web',
  opts: { toldCombined?: boolean } = {},
): Promise<Offer> {
  const offer = await loadForMove(offerId, party, actorId);
  assertTurn(offer, party);
  const combined = await combinedOf(offer);
  const farmerInCombined = combined !== null && party === 'farmer';
  if (farmerInCombined) {
    assertStillWanted(combined);
    await assertToldCombined(offer, channel, opts.toldCombined ?? false);
  }
  const lot = (await db.select().from(lots).where(eq(lots.id, offer.lotId)))[0]!;
  // A thread on a request lives inside the request's window: once that has closed, or the buyer
  // has closed the request, no counter restarts its clock (acceptProposal refuses the same).
  const request = offer.demandId ? (await db.select().from(demands).where(eq(demands.id, offer.demandId)))[0] : undefined;
  if (offer.demandId && (!request || request.status === 'cancelled' || request.status === 'expired' || request.windowEnd <= Date.now())) {
    throw new DomainError('The buyer has closed this request', 'REQUEST_CLOSED', 409);
  }
  const unitsNext = input.units ?? offer.units;
  await assertProposal(lot, unitsNext, input.pricePerUnit);
  if (offer.demandId) {
    // A request-held thread may shrink, never grow past what it already holds.
    const kgNext = unitsNext * (await lotUnit(lot)).kgPerUnit;
    if (kgNext > offer.heldDemandKg + 1e-9) {
      throw new DomainError(`The buyer's request covers only ${offer.units} ${t('en', (await lotUnit(lot)).nameKey)}s here`, 'MORE_THAN_NEEDED', 409);
    }
  }
  const now = Date.now();
  const next = party === 'buyer' ? 'farmer' : 'buyer';
  const updated = (await db
      .update(offers)
      .set({
        units: unitsNext,
        pricePerUnit: input.pricePerUnit,
        proposedBy: party,
        proposedAt: now,
        turn: next,
        expiresAt: farmerInCombined ? combinedYesUntil(combined, lot, now) : request ? requestThreadUntil(request, lot, now) : now + proposalTtlMs(lot),
        reminderSentAt: null,
        updatedAt: now,
      })
      // Only while it is still open: a counter that lands just after the other side accepted
      // or withdrew must not rewrite the price on an offer that is already settled.
      .where(and(eq(offers.id, offer.id), eq(offers.status, 'open')))
      .returning())[0];
  if (!updated) throw justChanged();
  await record(offer.id, party, 'counter', channel, unitsNext, input.pricePerUnit);
  if (next === 'farmer') await notifyFarmerTurn(updated, 'sms.counterReceived');
  else await notifyBuyer(updated, 'notif.farmerCountered');
  if (farmerInCombined) {
    await notifyFarmerSms(updated, 'sms.combinedAgreed');
    await noteIfCombinedReady(combined.id);
  }
  return updated;
}

/**
 * A farmer's yes to be part of a combined order, on the terms in front of them.
 * Nothing is sold and nothing is charged: the thread now waits on the buyer, who
 * confirms all the parts together (domain/combined.ts).
 */
export async function agreeCombinedPart(offerId: string, farmerId: string, channel: Channel = 'web', opts: { toldCombined?: boolean } = {}): Promise<Offer> {
  const offer = await loadForMove(offerId, 'farmer', farmerId);
  assertTurn(offer, 'farmer');
  const demand = await combinedOf(offer);
  if (!demand) throw new DomainError('This offer is not part of a combined order', 'NOT_COMBINED', 409);
  assertStillWanted(demand);
  await assertToldCombined(offer, channel, opts.toldCombined ?? false);
  const lot = (await db.select().from(lots).where(eq(lots.id, offer.lotId)))[0]!;
  await assertProposal(lot, offer.units, offer.pricePerUnit);
  const now = Date.now();
  const agreed = (await db
      .update(offers)
      .set({ turn: 'buyer', proposedBy: 'farmer', proposedAt: now, expiresAt: combinedYesUntil(demand, lot, now), reminderSentAt: null, updatedAt: now })
      .where(and(eq(offers.id, offer.id), eq(offers.status, 'open'), eq(offers.turn, 'farmer')))
      .returning())[0];
  if (!agreed) throw justChanged();
  await record(offer.id, 'farmer', 'agree', channel, offer.units, offer.pricePerUnit);
  await notifyFarmerSms(agreed, 'sms.combinedAgreed');
  await noteIfCombinedReady(demand.id);
  return agreed;
}

/**
 * End a negotiation. Only one that is still open: an offer the other side
 * accepted a moment ago is an order now, and writing "withdrawn" over it would
 * leave a buyer charged for something the screen says never happened. Resolves
 * null when it was no longer open; nothing is released or said then.
 */
async function close(offer: Offer, status: 'rejected' | 'withdrawn' | 'expired'): Promise<Offer | null> {
  const updated = (await db
      .update(offers)
      .set({ status, turn: null, updatedAt: Date.now() })
      .where(and(eq(offers.id, offer.id), eq(offers.status, 'open')))
      .returning())[0];
  if (!updated) return null;
  await releaseHeldDemand(offer);
  return updated;
}

const justChanged = () => new DomainError('This offer has just changed. Look again before answering.', 'STATE_CHANGED', 409);

export async function rejectOffer(offerId: string, party: Party, actorId: string, channel: Channel = 'web'): Promise<Offer> {
  const offer = await loadForMove(offerId, party, actorId);
  assertTurn(offer, party);
  const closed = await close(offer, 'rejected');
  if (!closed) throw justChanged();
  await record(offer.id, party, 'reject', channel);
  if (party === 'farmer') await notifyBuyer(closed, 'notif.offerRejected');
  else await notifyFarmerSms(closed, 'sms.offerEnded');
  return closed;
}

/** The waiting party takes back their proposal. */
export async function withdrawOffer(offerId: string, party: Party, actorId: string, channel: Channel = 'web'): Promise<Offer> {
  const offer = await loadForMove(offerId, party, actorId);
  if (offer.turn === party) throw new DomainError('It is your turn — reject the offer instead', 'USE_REJECT', 409);
  const closed = await close(offer, 'withdrawn');
  if (!closed) throw justChanged();
  await record(offer.id, party, 'withdraw', channel);
  if (party === 'buyer') await notifyFarmerSms(closed, 'sms.offerEnded');
  else await notifyBuyer(closed, 'notif.offerWithdrawn');
  return closed;
}

async function expireOffer(offer: Offer): Promise<Offer> {
  const closed = await close(offer, 'expired');
  if (!closed) return getOffer(offer.id); // answered as its clock ran out: not lapsed after all
  await record(offer.id, 'system', 'expire', 'system');
  // Both sides hear about every move (PHASE1.md), and the wording depends on
  // who let the clock run out: the side whose turn it was.
  const farmerMissedIt = offer.turn === 'farmer';
  await notifyBuyer(closed, farmerMissedIt ? 'notif.offerLapsed' : 'notif.proposalLapsed');
  await notifyFarmerSms(closed, farmerMissedIt ? 'sms.offerLapsed' : 'sms.proposalLapsed');
  return closed;
}

// ── accepting: the order ──────────────────────────────────────────────────

/**
 * The party whose turn it is accepts the current proposal: one transaction
 * creates the order (demand → match → contract in ACCEPTED, exact agreed
 * total), takes the units off the listing and closes the thread. The caller
 * then starts the payment hold (acceptOfferThread in paymentFlow does both).
 * A part of a combined order is accepted only with the others (confirmCombinedOrder).
 */
export async function acceptProposal(
  offerId: string,
  party: Party,
  actorId: string,
  channel: Channel = 'web',
  opts: { withWholeOrder?: boolean } = {},
): Promise<{ offer: Offer; contractId: string }> {
  const offer = await loadForMove(offerId, party, actorId);
  assertTurn(offer, party);
  if (!opts.withWholeOrder && (await combinedOf(offer))) {
    throw new DomainError('This is part of a combined order: it is confirmed with the other parts, not on its own', 'COMBINED_ORDER', 409);
  }
  const now = Date.now();

  const result = await db.transaction(async (tx) => {
      // The request first, and held: a buyer withdrawing it at this moment and a farmer accepting
      // must take turns, or an order is made (and the buyer charged) for a request just cancelled.
      if (offer.demandId) {
        const request = (await tx.select().from(demands).where(eq(demands.id, offer.demandId)).for('update'))[0];
        // A request still "fulfilled" by open bids has no sweep to expire it: its window is the clock.
        if (!request || request.status === 'cancelled' || request.status === 'expired' || request.windowEnd <= now) {
          throw new DomainError('The buyer has closed this request', 'REQUEST_CLOSED', 409);
        }
      }
      // The offer is taken only while it is still open: whoever ended it first (withdrew,
      // rejected, let it lapse) keeps that, and everything below is undone with this throw.
      const taken = (await tx
              .update(offers)
              .set({ status: 'accepted', turn: null, heldDemandKg: 0, updatedAt: now })
              .where(and(eq(offers.id, offer.id), eq(offers.status, 'open'), eq(offers.units, offer.units), eq(offers.pricePerUnit, offer.pricePerUnit)))
              .returning({ id: offers.id }));
      if (taken.length === 0) throw justChanged();
      const lot = (await tx.select().from(lots).where(eq(lots.id, offer.lotId)))[0]!;
      await assertProposal(lot, offer.units, offer.pricePerUnit); // still on the market, still enough left
      const unit = await lotUnit(lot);
      const kg = offer.units * unit.kgPerUnit;
      const total = Math.round(offer.units * offer.pricePerUnit);
      const perKg = Math.round(offer.pricePerUnit / unit.kgPerUnit);
      const priceTerms = JSON.stringify({ A: perKg, B: perKg, C: perKg, REJECT: 0 });
      const commodity = getCommodityById(lot.commodityId);
      const buyer = (await tx.select().from(buyers).where(eq(buyers.id, offer.buyerId)))[0]!;

      // Every order rides a demand and a match, as orders always have.
      let demandId = offer.demandId;
      if (demandId) {
        const demand = (await tx.select().from(demands).where(eq(demands.id, demandId)))[0]!;
        // The held kg become the order; any shrink in the haggle goes back to the request.
        const giveBack = Math.max(0, offer.heldDemandKg - kg);
        if (giveBack > 0) {
          const remaining = Math.min(demand.quantityKg, demand.remainingKg + giveBack);
          (await tx.update(demands)
                      .set({ remainingKg: remaining, status: remaining > 0 ? 'partially_matched' : 'fulfilled' })
                      .where(eq(demands.id, demandId)));
        }
      } else {
        demandId = (await tx
                        .insert(demands)
                        .values({
                          buyerId: offer.buyerId,
                          commodityId: lot.commodityId,
                          quantityKg: kg,
                          remainingKg: 0,
                          minBand: lot.declaredBand,
                          priceTerms,
                          windowStart: Math.max(now, lot.readyDate),
                          windowEnd: Math.max(now, lot.readyDate) + commodity.clock.maxWindowDays * 24 * HOUR_MS,
                          regionCode: buyer.regionCode ?? lot.regionCode,
                          gpsLat: buyer.gpsLat,
                          gpsLng: buyer.gpsLng,
                          status: 'fulfilled',
                          origin: 'deal',
                        })
                        .returning())[0]!.id;
      }
      const demand = (await tx.select().from(demands).where(eq(demands.id, demandId)))[0]!;
      const { score, breakdown } = scoreLotForDemand({
        lot,
        demand: { ...demand, remainingKg: kg },
        clockType: commodity.clockType,
        clock: commodity.clock,
        distanceKm: haversineKm(resolvePoint(lot.gpsLat, lot.gpsLng, lot.regionCode), resolvePoint(demand.gpsLat, demand.gpsLng, demand.regionCode)),
        stats: await farmerStats(lot.farmerId),
      });
      const match = (await tx
                  .insert(matches)
                  .values({ demandId, lotId: lot.id, allocatedKg: kg, score, scoreBreakdown: JSON.stringify(breakdown), status: 'accepted', offeredAt: now })
                  .returning())[0]!;
      const contract = (await tx
                  .insert(contracts)
                  .values({
                    matchId: match.id,
                    demandId,
                    lotId: lot.id,
                    buyerId: offer.buyerId,
                    farmerId: offer.farmerId,
                    commodityId: lot.commodityId,
                    quantityKg: kg,
                    priceTerms,
                    holdAmount: total,
                    platformFee: platformFeeFor(total),
                    agreedTotal: total,
                    state: 'ACCEPTED',
                    acceptedAt: now,
                  })
                  .returning())[0]!;

      // Taken from what is there now, in one statement: another sale of this listing may have
      // gone through since it was read above, and two must never sell the same bags.
      const left = sql`greatest(0, ${lots.remainingKg} - ${kg}::double precision)`;
      const reduced = (await tx.update(lots)
              .set({ remainingKg: left, status: sql`case when ${left} > 1e-9 then ${lots.status} else 'contracted' end` })
              .where(and(eq(lots.id, lot.id), inArray(lots.status, ['registered', 'matched']), sql`${lots.remainingKg} >= ${kg - 1e-9}::double precision`))
              .returning({ remainingKg: lots.remainingKg }))[0];
      if (!reduced) throw new DomainError('Not enough is left on this listing now', 'NOT_ENOUGH_LEFT', 409);
      (await tx.update(offers).set({ contractId: contract.id }).where(eq(offers.id, offer.id)));
      await appendLotEvent(tx, {
              lotId: lot.id,
              type: 'CONTRACT_ACCEPTED',
              actorType: party,
              actorId,
              payload: { contractId: contract.id, offerId: offer.id, allocatedKg: kg, units: offer.units },
            });
      return { contractId: contract.id, soldOut: reduced.remainingKg <= 1e-9 };
    });

  await record(offer.id, party, 'accept', channel, offer.units, offer.pricePerUnit);
  const closed = await getOffer(offer.id);
  await notifyFarmerSms(closed, 'sms.offerAgreed');
  await notifyBuyer(closed, 'notif.dealAgreed');
  // Nothing left to sell: the other bids end now, not hours later on their own
  // clock, so those buyers can look elsewhere and any request kg they held free up.
  // A combined order does this once all its parts are committed (domain/combined.ts).
  if (result.soldOut && !opts.withWholeOrder) await closeOffersForLot(offer.lotId, 'withdrawn');
  return { offer: closed, contractId: result.contractId };
}

// ── the sweep ─────────────────────────────────────────────────────────────

/** Close proposals past their clock; nudge farmers who have kept a buyer waiting. */
export async function sweepOffers(now = Date.now()): Promise<{ expired: number; reminded: number }> {
  const lapsed = (await db
      .select()
      .from(offers)
      .where(and(eq(offers.status, 'open'), lt(offers.expiresAt, now))));
  for (const offer of lapsed) await expireOffer(offer);

  const waiting = (await db
      .select()
      .from(offers)
      .where(
        and(
          eq(offers.status, 'open'),
          eq(offers.turn, 'farmer'),
          isNull(offers.reminderSentAt),
          lt(offers.proposedAt, now - OFFER_REMINDER_AFTER_MS),
        ),
      ))
    .filter((o) => o.expiresAt === null || o.expiresAt > now);
  for (const offer of waiting) {
    await notifyFarmerSms(offer, 'sms.offerReminder');
    (await db.update(offers).set({ reminderSentAt: now }).where(eq(offers.id, offer.id)));
  }
  return { expired: lapsed.length, reminded: waiting.length };
}

/** Orders that are over: a request with only these behind it has nothing in motion. */
const FINISHED_ORDER_STATES = ['DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED', 'SETTLED'];

/**
 * A buyer takes a request off the market. Only while nothing is in motion on
 * it: an order still being paid for, collected or delivered must run its
 * course first (409). Every negotiation the request started or received is
 * closed, and each farmer is told the buyer closed the offer; the request then
 * stops matching, and the engine stops bidding for it.
 */
export async function withdrawDemand(demandId: string, buyerId: string): Promise<Demand> {
  const { closed, ended } = await db.transaction(async (tx) => {
    // Held for the whole of it (acceptProposal takes the same lock first): checked, cancelled and
    // its negotiations ended as one step. A server that stops half-way leaves nothing half-done.
    const demand = (await tx.select().from(demands).where(eq(demands.id, demandId)).for('update'))[0];
    if (!demand || demand.origin !== 'request') throw notFound('request');
    if (demand.buyerId !== buyerId) throw new DomainError('Not your request', 'FORBIDDEN', 403);
    if (demand.status === 'expired' || demand.status === 'cancelled') {
      throw new DomainError('This request is already closed', 'REQUEST_CLOSED', 409);
    }
    const live = (await tx.select().from(contracts).where(eq(contracts.demandId, demandId))).filter((c) => !FINISHED_ORDER_STATES.includes(c.state));
    if (live.length > 0) {
      throw new DomainError('An order from this request is still in progress. It can be withdrawn once that order is finished.', 'REQUEST_IN_USE', 409);
    }
    const open = (await tx.select().from(offers).where(and(eq(offers.demandId, demandId), eq(offers.status, 'open'))));
    // 'fulfilled' has two meanings: every kilo bought (done: nothing to take back), or kilos
    // still spoken for by a negotiation that is open (the engine's bid holds them) — that one is live.
    if (demand.status === 'fulfilled' && !open.some((o) => o.heldDemandKg > 0)) {
      throw new DomainError('This request is already complete', 'REQUEST_CLOSED', 409);
    }
    // Cancelled before its threads are ended, so the kilos they give back do not reopen it.
    const cancelled = (await tx.update(demands).set({ status: 'cancelled' }).where(eq(demands.id, demandId)).returning())[0]!;
    const done: Offer[] = [];
    for (const offer of open) {
      const was = await close(offer, 'withdrawn');
      if (!was) continue;
      await record(offer.id, 'buyer', 'withdraw', 'web');
      done.push(was);
    }
    return { closed: cancelled, ended: done };
  });
  // Said only once it is true.
  for (const offer of ended) await notifyFarmerSms(offer, 'sms.offerEnded');
  publishLive({ topic: 'demands', audience: [`buyer:${buyerId}`, 'role:farmer'] });
  return closed;
}

/** A combined order has been confirmed: the parts the buyer did not take are over. */
export async function closeUnconfirmedParts(demandId: string): Promise<void> {
  for (const offer of await db.select().from(offers).where(and(eq(offers.demandId, demandId), eq(offers.status, 'open')))) {
    const closed = await close(offer, 'withdrawn');
    if (!closed) continue;
    await record(offer.id, 'buyer', 'withdraw', 'web');
    await notifyFarmerSms(closed, 'sms.offerEnded');
  }
}

/** Open threads on a listing that is leaving the market are closed with it. */
export async function closeOffersForLot(lotId: string, reason: 'withdrawn' | 'expired'): Promise<number> {
  const open = (await db
      .select()
      .from(offers)
      .where(and(eq(offers.lotId, lotId), inArray(offers.status, ['open']))));
  for (const offer of open) {
    const closed = await close(offer, reason);
    if (!closed) continue;
    await record(offer.id, 'system', reason === 'withdrawn' ? 'withdraw' : 'expire', 'system');
    await notifyBuyer(closed, 'notif.listingClosed');
  }
  return open.length;
}
