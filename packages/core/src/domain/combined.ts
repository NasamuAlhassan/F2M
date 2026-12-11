import { and, asc, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '../db/client';
import { buyers, contracts, demands, farmers, lots, offers, payments, type ContractState, type Demand, type Offer } from '../db/schema';
import { t } from '../i18n';
import { transitionContract } from '../state/contractMachine';
import { queueBuyerNotification } from './buyerNotifications';
import { DomainError, eachOnItsOwn, notFound } from './errors';
import { COMBINED_SHORT } from './matching';
import { queueSms } from './notifications';
import { acceptProposal, closeOffersForLot, closeUnconfirmedParts, groupOf, type OfferView } from './offers';
import { initiateHold, refundHold } from './paymentFlow';
import { getCommodityById, getRegion, getUnitById } from './registries';
import { platformFeeFor } from './settlement';
import { formatGhs } from './types';

/**
 * One combined order from several farmers (docs/specs/groups.md). The buyer's
 * request carries the minimum they will take; each part is an ordinary offer
 * thread with one farmer. A farmer's yes sells nothing. The buyer confirms all
 * the parts at once, and each becomes an ordinary order with its own payment
 * hold and its own payout, so no money moves by any new route.
 */

export interface CombinedPart {
  offerId: string;
  /** asked: waiting for the farmer. agreed: the farmer said yes. ordered: the buyer confirmed it. */
  status: 'asked' | 'agreed' | 'ordered';
  farmerName: string;
  regionName: string;
  community: string | null;
  group: OfferView['group'];
  units: number;
  unitName: string;
  kg: number;
  pricePerUnit: number;
  total: number;
  grade: string;
  qualityDeclared: boolean;
  readyDate: number;
  expiresAt: number | null;
  contractId: string | null;
  contractState: ContractState | null;
}

export interface CombinedProposal {
  demandId: string;
  quantityKg: number;
  minKg: number;
  /** Kilograms and money of the agreed parts; once confirmed, of the ordered ones. */
  agreedKg: number;
  askedKg: number;
  /** The agreed parts reach the minimum: the buyer can confirm. */
  complete: boolean;
  confirmedAt: number | null;
  total: number;
  platformFee: number;
  buyerPays: number;
  parts: CombinedPart[];
}

const partTotal = (o: Pick<Offer, 'units' | 'pricePerUnit'>) => Math.round(o.units * o.pricePerUnit);

async function combinedDemand(demandId: string, buyerId?: string): Promise<Demand> {
  const demand = (await db.select().from(demands).where(eq(demands.id, demandId)))[0];
  if (!demand || demand.origin !== 'request') throw notFound('request');
  if (buyerId !== undefined && demand.buyerId !== buyerId) throw new DomainError('Not your request', 'FORBIDDEN', 403);
  if (demand.combinedMinKg === null) throw new DomainError('This request is not a combined order', 'NOT_COMBINED', 409);
  return demand;
}

async function partsOf(demandId: string, now = Date.now()): Promise<CombinedPart[]> {
  const rows = (await db.select().from(offers).where(and(eq(offers.demandId, demandId), inArray(offers.status, ['open', 'accepted']))).orderBy(offers.createdAt))
    .filter((o) => o.status === 'accepted' || o.expiresAt === null || o.expiresAt > now);
  const out: CombinedPart[] = [];
  for (const o of rows) {
    const lot = (await db.select().from(lots).where(eq(lots.id, o.lotId)))[0]!;
    const farmer = (await db.select().from(farmers).where(eq(farmers.id, o.farmerId)))[0]!;
    const unit = getUnitById(lot.unitId);
    const contract = o.contractId ? (await db.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, o.contractId)))[0] : undefined;
    out.push({
      offerId: o.id,
      status: o.status === 'accepted' ? 'ordered' : o.turn === 'buyer' ? 'agreed' : 'asked',
      farmerName: farmer.name,
      regionName: t('en', getRegion(lot.regionCode).nameKey),
      community: lot.community,
      group: await groupOf(o.organisationId),
      units: o.units,
      unitName: t('en', unit.nameKey),
      kg: o.units * unit.kgPerUnit,
      pricePerUnit: o.pricePerUnit,
      total: partTotal(o),
      grade: lot.declaredBand,
      qualityDeclared: lot.qualityDeclared,
      readyDate: lot.readyDate,
      expiresAt: o.status === 'open' ? o.expiresAt : null,
      contractId: o.contractId,
      contractState: contract?.state ?? null,
    });
  }
  return out;
}

/** The one proposal a buyer sees for a combined order. */
export async function getCombinedProposal(demandId: string, buyerId: string): Promise<CombinedProposal> {
  const demand = await combinedDemand(demandId, buyerId);
  const parts = await partsOf(demand.id);
  const counted = parts.filter((p) => p.status === (demand.combinedConfirmedAt ? 'ordered' : 'agreed'));
  const agreedKg = counted.reduce((sum, p) => sum + p.kg, 0);
  const total = counted.reduce((sum, p) => sum + p.total, 0);
  const platformFee = counted.reduce((sum, p) => sum + platformFeeFor(p.total), 0);
  return {
    demandId: demand.id,
    quantityKg: demand.quantityKg,
    minKg: demand.combinedMinKg!,
    agreedKg,
    askedKg: parts.filter((p) => p.status === 'asked').reduce((sum, p) => sum + p.kg, 0),
    complete: agreedKg >= demand.combinedMinKg! - 1e-9,
    confirmedAt: demand.combinedConfirmedAt,
    total,
    platformFee,
    buyerPays: total + platformFee,
    parts,
  };
}

/** Tell the buyer, once, that enough farmers have said yes. */
export async function noteIfCombinedReady(demandId: string): Promise<void> {
  const demand = await combinedDemand(demandId);
  if (demand.combinedConfirmedAt || demand.combinedReadyAt) return;
  const proposal = await getCombinedProposal(demandId, demand.buyerId);
  if (!proposal.complete) return;
  const first = await db
    .update(demands)
    .set({ combinedReadyAt: Date.now() })
    .where(and(eq(demands.id, demandId), isNull(demands.combinedReadyAt)))
    .returning({ id: demands.id });
  if (first.length === 0) return;
  await queueBuyerNotification({
    buyerId: demand.buyerId,
    templateKey: 'notif.combinedReady',
    params: {
      commodity: t('en', getCommodityById(demand.commodityId).nameKey),
      kg: Math.round(proposal.agreedKg),
      count: proposal.parts.filter((p) => p.status === 'agreed').length,
      total: formatGhs(proposal.total),
    },
    demandId,
  });
}

/**
 * The buyer takes the parts they were shown, at the total they were shown. All of
 * them become orders in one transaction or none does; only then is any money
 * asked for. Parts left out are closed, and the request is complete.
 */
export async function confirmCombinedOrder(
  demandId: string,
  buyerId: string,
  input: { offerIds: string[]; total: number },
): Promise<{ contractIds: string[] }> {
  const wanted = [...new Set(input.offerIds)];
  const changed = () => new DomainError('The proposal has changed. Look again before confirming.', 'STATE_CHANGED', 409);
  const contractIds = await db.transaction(async (tx) => {
    // Held to the end: a second tap, or the buyer withdrawing the request, waits its turn.
    await tx.select({ id: demands.id }).from(demands).where(eq(demands.id, demandId)).for('update');
    const demand = await combinedDemand(demandId, buyerId);
    const now = Date.now();
    if (demand.combinedConfirmedAt) throw new DomainError('This order is already confirmed', 'ALREADY_CONFIRMED', 409);
    if (demand.status === 'cancelled' || demand.status === 'expired' || demand.windowEnd < now) {
      throw new DomainError('This request is no longer open', 'REQUEST_CLOSED', 409);
    }
    const agreed = (await partsOf(demandId, now)).filter((p) => p.status === 'agreed');
    const lotIds = new Map(
      (await tx.select({ id: offers.id, lotId: offers.lotId }).from(offers).where(eq(offers.demandId, demandId))).map((o) => [o.id, o.lotId]),
    );
    // Listings are always taken in the same order, so two confirmations cannot wait on each other.
    const chosen = agreed.filter((p) => wanted.includes(p.offerId)).sort((a, b) => lotIds.get(a.offerId)!.localeCompare(lotIds.get(b.offerId)!));
    if (chosen.length !== wanted.length) throw changed();
    if (chosen.reduce((sum, p) => sum + p.total, 0) !== input.total) throw changed();
    const kg = chosen.reduce((sum, p) => sum + p.kg, 0);
    if (kg < demand.combinedMinKg! - 1e-9) {
      throw new DomainError(
        `These parts make ${Math.floor(kg)}kg. The order is confirmed only from ${Math.ceil(demand.combinedMinKg!)}kg.`,
        'NOT_COMPLETE',
        409,
      );
    }
    const made: string[] = [];
    for (const part of chosen) {
      // Throws if the produce has since sold elsewhere, and everything above is undone with it.
      const { contractId, offer } = await acceptProposal(part.offerId, 'buyer', buyerId, 'web', { withWholeOrder: true });
      // The order was made from the offer as it is now; the buyer agreed to the figure read above.
      if (Math.round(offer.units * offer.pricePerUnit) !== part.total) throw changed();
      made.push(contractId);
    }
    await closeUnconfirmedParts(demandId);
    await tx.update(demands).set({ combinedConfirmedAt: now, status: 'fulfilled', remainingKg: 0 }).where(eq(demands.id, demandId));
    return made;
  });
  // After the commit, not inside it: this reaches into other buyers' requests.
  const sold = await db.select({ lotId: contracts.lotId, left: lots.remainingKg }).from(contracts).innerJoin(lots, eq(lots.id, contracts.lotId)).where(inArray(contracts.id, contractIds));
  for (const lot of sold) if (lot.left <= 1e-9) await closeOffersForLot(lot.lotId, 'withdrawn');
  for (const contractId of contractIds) {
    // The sweep may have started this one while the earlier ones were going through.
    const started = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.contractId, contractId), eq(payments.direction, 'collection')));
    // One that cannot be started now is started by the sweep (recoverStuckFunding).
    if (started.length === 0) await initiateHold(contractId).catch(() => {});
  }
  return { contractIds };
}

/** How long the buyer has to pay for a part: two days or until delivery is due, and never under six hours. */
const PAY_WITHIN_MS = 48 * 60 * 60 * 1000;
const PAY_AT_LEAST_MS = 6 * 60 * 60 * 1000;
/** A part in one of these states can still be called off: nothing has been handed over. */
const CAN_CALL_OFF: ContractState[] = ['ACCEPTED', 'FUNDING_FAILED', 'FUNDS_HELD'];

/**
 * An order's payment is not coming: it is cancelled and, if that leaves a combined order below
 * the buyer's minimum, the other parts with it. All together or not at all, holding the request,
 * so that no part can be collected half-way through (contractMachine).
 */
export async function giveUpFunding(contractId: string, demandId: string): Promise<void> {
  const cancelled = await db.transaction(async (tx) => {
    await tx.select({ id: demands.id }).from(demands).where(eq(demands.id, demandId)).for('update');
    const state = (await tx.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, contractId)))[0]?.state;
    if (state === 'ACCEPTED') await transitionContract(contractId, 'FUNDING_FAILED', { type: 'system' });
    else if (state !== 'FUNDING_FAILED') return false; // paid, or already cancelled
    await transitionContract(contractId, 'CANCELLED', { type: 'system' });
    await unwindCombinedIfShort(demandId, [contractId]);
    return true;
  });
  if (!cancelled) return;
  // The farmer was told the deal was agreed and the buyer was paying: they must hear it is off,
  // or they may hand the produce over. A combined order that fell short with it told everyone already.
  const demand = (await db.select().from(demands).where(eq(demands.id, demandId)))[0];
  if (demand?.combinedConfirmedAt && demand.status === 'cancelled') return;
  const order = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  const farmer = order ? (await db.select().from(farmers).where(eq(farmers.id, order.farmerId)))[0] : undefined;
  if (!order || !farmer) return;
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, order.buyerId)))[0];
  await queueSms({
    phone: farmer.phone,
    locale: farmer.locale,
    templateKey: 'sms.orderUnpaid',
    params: { buyer: buyer?.company ?? buyer?.name ?? 'The buyer', commodity: t(farmer.locale, getCommodityById(order.commodityId).nameKey) },
    contractId,
    lotId: order.lotId,
  });
}

/**
 * Some part was never paid for. If the parts that were, or still may be, do not reach the
 * buyer's minimum, the buyer does not get the order they agreed to: what has not been handed
 * over is cancelled, and money held for it goes back. A part refunded later for its own reason
 * (rejected at grading, never collected) was paid, and takes nothing else down with it.
 * `justFailed` are the parts cancelled a moment ago, whose farmers are told with the rest.
 */
export async function unwindCombinedIfShort(demandId: string, justFailed: string[] = []): Promise<void> {
  await db.transaction(async (tx) => {
    const demand = (await tx.select().from(demands).where(eq(demands.id, demandId)).for('update'))[0];
    if (!demand?.combinedConfirmedAt || demand.combinedMinKg === null) return;
    const parts = await tx.select().from(contracts).where(eq(contracts.demandId, demandId)).orderBy(asc(contracts.lotId)).for('update');
    const paidOrPaying = parts.filter((c) => c.state !== 'CANCELLED');
    if (paidOrPaying.length === parts.length) return;
    if (paidOrPaying.reduce((sum, c) => sum + c.quantityKg, 0) >= demand.combinedMinKg - 1e-9) return;

    const calledOff = parts.filter((c) => justFailed.includes(c.id));
    for (const part of parts.filter((c) => CAN_CALL_OFF.includes(c.state))) {
      const system = { type: 'system' as const };
      if (part.state === 'FUNDS_HELD') {
        await refundHold(part.id, { reason: 'combined_order_short' }, COMBINED_SHORT);
      } else {
        // A hold still on its way lands on a cancelled order and is owed back (paymentFlow).
        if (part.state === 'ACCEPTED') await transitionContract(part.id, 'FUNDING_FAILED', system);
        await transitionContract(part.id, 'CANCELLED', system, { declineReasonKey: COMBINED_SHORT, endReason: 'combined_order_short' });
      }
      calledOff.push(part);
    }
    const closed = await tx
      .update(demands)
      .set({ status: 'cancelled' })
      .where(and(eq(demands.id, demandId), ne(demands.status, 'cancelled')))
      .returning({ id: demands.id });
    const commodity = getCommodityById(demand.commodityId);
    for (const part of calledOff) {
      const farmer = (await tx.select().from(farmers).where(eq(farmers.id, part.farmerId)))[0];
      if (!farmer) continue;
      await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey: 'sms.combinedCancelled',
        params: { commodity: t(farmer.locale, commodity.nameKey) },
        contractId: part.id,
        lotId: part.lotId,
      });
    }
    if (closed.length === 0) return;
    await queueBuyerNotification({
      buyerId: demand.buyerId,
      templateKey: 'notif.combinedCancelled',
      params: { commodity: t('en', commodity.nameKey) },
      demandId,
    });
  });
}

/**
 * Sweep. Gives up the parts whose money has not come in time (a hold nobody ever answers would
 * otherwise keep every paid farmer waiting), and finishes any unwinding left undone.
 */
export async function recoverCombinedOrders(now = Date.now()): Promise<void> {
  const items = eachOnItsOwn();
  const unpaid = await db
    .select({ id: contracts.id, demandId: contracts.demandId, confirmedAt: demands.combinedConfirmedAt, windowEnd: demands.windowEnd })
    .from(contracts)
    .innerJoin(demands, eq(demands.id, contracts.demandId))
    .where(and(inArray(contracts.state, ['ACCEPTED', 'FUNDING_FAILED']), isNotNull(demands.combinedConfirmedAt)));
  for (const part of unpaid) {
    const payBy = Math.max(part.confirmedAt! + PAY_AT_LEAST_MS, Math.min(part.confirmedAt! + PAY_WITHIN_MS, part.windowEnd));
    if (now > payBy) await items.run(() => giveUpFunding(part.id, part.demandId));
  }

  // Only orders with a part never paid for and another that could still be called off.
  const withUnpaid = db.select({ id: contracts.demandId }).from(contracts).where(eq(contracts.state, 'CANCELLED'));
  const open = await db
    .select({ demandId: contracts.demandId })
    .from(contracts)
    .innerJoin(demands, eq(demands.id, contracts.demandId))
    .where(and(inArray(contracts.state, CAN_CALL_OFF), isNotNull(demands.combinedConfirmedAt), inArray(contracts.demandId, withUnpaid)));
  for (const demandId of new Set(open.map((r) => r.demandId))) await items.run(() => unwindCombinedIfShort(demandId));
  items.done();
}
