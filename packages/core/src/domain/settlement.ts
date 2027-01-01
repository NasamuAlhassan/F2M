import { and, eq, inArray, sql } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import {
  buyers,
  contracts,
  farmers,
  lots,
  orderClaims,
  payments,
  CLAIM_REASONS,
  type Contract,
  type OrderClaim,
  type Payment,
} from '../db/schema';
import { t } from '../i18n';
import { getPaymentProvider } from '../providers/payment/index';
import { transitionContract } from '../state/contractMachine';
import { transitionJob } from '../state/deliveryJobMachine';
import { queueBuyerNotification } from './buyerNotifications';
import { DomainError, eachOnItsOwn, notFound } from './errors';
import { collectedOn, type PaymentClaim } from './payments';
import { ACCOUNTS, postJournal } from './ledger';
import { refundHold } from './paymentFlow';
import { endWaitingReject, liveTransport, rejectWaitsUntil } from './gradingFlow';
import { inspectionsForContract } from './inspections';
import { getJobForContract, initiateJobRelease } from './logistics';
import { queueSms } from './notifications';
import { getCommodityById } from './registries';
import { appendLotEvent } from './trace';
import { formatGhs } from './types';
import { queueVoiceCall } from './voiceCalls';

/**
 * Phase 3 settlement (docs/PHASE3.md, the owner's rules of 2026-11-14):
 * the farmer is paid an advance at pickup and the balance on receipt; the
 * buyer has 24 hours from delivery to confirm or report a problem; a claim
 * proposes a deduction the farmer accepts or refuses, and F2M reviews every
 * claim; the driver is paid on delivery.
 *
 * Money rule: the escrow holds the order total. Advance + balance(s) go to the
 * farmer, the deduction (and any legacy hold-minus-total difference) back to
 * the buyer, and the escrow ends at zero. A deduction never exceeds what is
 * still held: the advance is already on the farmer's phone.
 */

export { CLAIM_REASONS, type OrderClaim } from '../db/schema';

const HOUR_MS = 60 * 60 * 1000;
export type ClaimReason = (typeof CLAIM_REASONS)[number];
/** Reasons that put the transport itself in question: the driver's pay waits for F2M's review. */
const TRANSPORT_REASONS: ClaimReason[] = ['not_delivered', 'damaged'];

async function contractRow(contractId: string): Promise<Contract> {
  const c = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!c) throw notFound('contract');
  return c;
}

/** What the farmer is owed for the order: the agreed total (legacy per-grade orders: the graded amount). */
export function orderTotal(c: Contract): number {
  return c.agreedTotal ?? c.finalAmount ?? 0;
}

/** F2M's fee on an order of this size, in pesewas, at the current PLATFORM_FEE_PERCENT. */
export function platformFeeFor(total: number): number {
  return Math.round((total * config.PLATFORM_FEE_PERCENT) / 100);
}

/** What the buyer pays in all: the goods and F2M's fee. */
export function buyerPays(c: Contract): number {
  return c.holdAmount + c.platformFee;
}

export function advanceFor(c: Contract): number {
  return Math.round((orderTotal(c) * config.FARMER_ADVANCE_PERCENT) / 100);
}

async function farmerPayouts(contractId: string): Promise<Payment[]> {
  return (await db
      .select()
      .from(payments)
      .where(and(eq(payments.contractId, contractId), eq(payments.direction, 'disbursement'))))
    .filter((p) => p.jobId === null); // jobId rows are the DRIVER's fee
}

function sumPayouts(payouts: Payment[]): { landed: number; pending: number } {
  let landed = 0;
  let pending = 0;
  for (const p of payouts) {
    if (p.status === 'successful') landed += p.amount;
    else if (p.status === 'pending') pending += p.amount;
  }
  return { landed, pending };
}

/** Paid to the farmer so far (landed), and on its way (pending). */
export async function farmerPaid(contractId: string): Promise<{ landed: number; pending: number }> {
  return sumPayouts(await farmerPayouts(contractId));
}

/** farmerPaid for many orders in one query, by order id. */
export async function farmerPaidFor(contractIds: string[]): Promise<Map<string, { landed: number; pending: number }>> {
  const unique = [...new Set(contractIds)];
  const rows = unique.length
    ? await db.select().from(payments).where(and(inArray(payments.contractId, unique), eq(payments.direction, 'disbursement')))
    : [];
  return new Map(unique.map((id) => [id, sumPayouts(rows.filter((p) => p.contractId === id && p.jobId === null))])); // jobId rows are the DRIVER's fee
}

/** The most a claim may deduct: what has not gone to the farmer yet. */
export async function stillHeld(c: Contract): Promise<number> {
  // A closed order holds nothing: what the farmer was not paid went back to the buyer.
  if (c.state === 'SETTLED' || c.state === 'CANCELLED_REFUNDED') return 0;
  return stillHeldFrom(c, await farmerPaid(c.id));
}

/** stillHeld, from what the farmer has been paid (farmerPaid). */
export function stillHeldFrom(c: Contract, paid: { landed: number; pending: number }): number {
  if (c.state === 'SETTLED' || c.state === 'CANCELLED_REFUNDED') return 0;
  return Math.max(0, orderTotal(c) - paid.landed - paid.pending);
}

/**
 * Send the farmer money. The amount is decided, and the payment row written,
 * under a lock on the order: whatever the caller worked out, the farmer's
 * payouts (landed and on their way) never add up to more than the order total,
 * less any deduction agreed, and an advance is never sent while another is landed or on its way. Two
 * servers reaching here together (a receipt and the sweep, say) take turns, and
 * the second sees the first one's row. The provider is called only after that
 * has committed. Resolves null when there is nothing left to send.
 *
 * Never call this inside a transaction: it would join it, and the provider
 * would be asked to send money before the row that records it is committed.
 */
async function payFarmer(c: Contract, kind: 'advance' | 'balance', amount: number): Promise<Payment | null> {
  if (amount <= 0) return null;
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  if (!farmer) throw notFound('farmer');
  const provider = getPaymentProvider();
  const referenceId = crypto.randomUUID();
  const payment = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payout:${c.id}`}, 0))`);
    if (!(await collectedOn(provider.name, c.id, null, tx))) return null;
    const payouts = await farmerPayouts(c.id);
    if (kind === 'advance' && payouts.some((p) => p.kind === 'advance' && p.status !== 'failed')) return null;
    const committed = payouts.filter((p) => p.status !== 'failed').reduce((sum, p) => sum + p.amount, 0);
    // The order as it stands now, not as the caller read it: a deduction agreed a moment ago is the buyer's money.
    const fresh = (await tx.select().from(contracts).where(eq(contracts.id, c.id)))[0] ?? c;
    const pay = Math.min(amount, orderTotal(fresh) - (fresh.deductionAmount ?? 0) - committed);
    if (pay <= 0) return null;
    return (await tx
          .insert(payments)
          .values({
            contractId: c.id,
            direction: 'disbursement',
            kind,
            provider: provider.name,
            providerRef: referenceId,
            amount: pay,
            currency: provider.settlementCurrency,
            counterpartyMsisdn: farmer.momoMsisdn,
            status: 'pending',
          })
          .returning())[0]!;
  });
  if (!payment) return null;
  await appendLotEvent(db, { lotId: c.lotId, type: 'PAYMENT_RELEASED', actorType: 'system', payload: { paymentId: payment.id, amount: payment.amount, kind } });
  // Written only while still pending: the poll may already have settled it, and a late
  // "failed" over a "successful" would have the sweep pay the farmer a second time.
  const stillPending = and(eq(payments.id, payment.id), eq(payments.status, 'pending'));
  try {
    const result = await provider.disburse({
      referenceId,
      msisdn: farmer.momoMsisdn,
      amount: payment.amount,
      currency: provider.settlementCurrency,
      externalId: c.id,
      note: `FTM ${kind} ${c.id.slice(0, 8)}`,
    });
    if (result.status === 'failed') {
      (await db.update(payments).set({ status: 'failed', raw: JSON.stringify(result.raw ?? null), updatedAt: Date.now() }).where(stillPending));
    }
  } catch (err) {
    (await db.update(payments).set({ raw: JSON.stringify({ initiateError: String(err) }), updatedAt: Date.now() }).where(stillPending));
  }
  return payment;
}

/**
 * The advance, at grading (any grade but REJECT). Idempotent: an advance on
 * its way or landed is not sent twice; a failed one is sent again.
 */
export async function payAdvance(contractId: string): Promise<Payment | null> {
  const c = await contractRow(contractId);
  if (!['GRADED', 'DELIVERED', 'CLAIMED', 'RECEIVED'].includes(c.state) || c.finalGrade === 'REJECT') return null;
  if ((await farmerPayouts(c.id)).some((p) => p.kind === 'advance' && p.status !== 'failed')) return null;
  // Never more than is still owed. An advance that kept failing until the buyer confirmed
  // receipt was made up for by the balance, which then carried the whole total; sending the
  // advance again after that would pay the farmer more than the order is worth.
  return payFarmer(c, 'advance', Math.min(advanceFor(c), await balanceOwed(c)));
}

/** What the farmer is still owed after any deduction, minus what is already on its way. */
async function balanceOwed(c: Contract): Promise<number> {
  const { landed, pending } = await farmerPaid(c.id);
  return Math.max(0, orderTotal(c) - (c.deductionAmount ?? 0) - landed - pending);
}

/** Send what is owed now, or settle the order if nothing is left to send. */
async function releaseBalance(contractId: string): Promise<void> {
  const c = await contractRow(contractId);
  if (c.state !== 'RECEIVED') return;
  const owed = await balanceOwed(c);
  if (owed > 0) {
    await payFarmer(c, 'balance', owed);
    return;
  }
  if ((await farmerPaid(c.id)).pending === 0) await settle(c.id);
}

/**
 * The order is done: the buyer gets back the deduction (and any legacy hold
 * difference), the escrow empties, and both sides are told.
 */
async function settle(contractId: string): Promise<Contract> {
  const c = await contractRow(contractId);
  const { landed } = await farmerPaid(c.id);
  const refund = c.holdAmount - landed;
  const settled = await transitionContract(c.id, 'SETTLED', { type: 'system' }, {
      payload: { paidToFarmer: landed, refunded: refund, deduction: c.deductionAmount ?? 0 },
      also: async (tx) => {
        await postJournal(tx, c.id, [
                  { account: ACCOUNTS.escrow(c.id), debit: refund, memoKey: 'ledger.refundRemainder' },
                  { account: ACCOUNTS.buyerRefunds(c.buyerId), credit: refund, memoKey: 'ledger.refundRemainder' },
                ]);
        // The order was delivered and paid for: F2M's fee is earned.
        if (c.platformFee > 0) {
          await postJournal(tx, c.id, [
                  { account: ACCOUNTS.platformFeeHeld(c.id), debit: c.platformFee, memoKey: 'ledger.feeEarned' },
                  { account: ACCOUNTS.platformRevenue, credit: c.platformFee, memoKey: 'ledger.feeEarned' },
                ]);
        }
      },
    });
  await queueBuyerNotification({
        buyerId: c.buyerId,
        templateKey: 'notif.settled',
        params: { amount: formatGhs(landed), refunded: formatGhs(refund) },
        contractId: c.id,
        lotId: c.lotId,
      });
  return settled;
}

/**
 * A farmer payout landed or failed — called from pollPaymentsOnce for every
 * disbursement that is not a driver fee. The ledger records each payout as it
 * lands; the last one settles the order.
 */
export async function onFarmerPayout(payment: Payment, status: 'successful' | 'failed', claim: PaymentClaim): Promise<void> {
  if (status !== 'successful') {
    const order = await contractRow(payment.contractId);
    if (order.state !== 'CANCELLED_REFUNDED') {
      await claim(db);
      return; // a failed payout is sent again by the sweep (retryFarmerPayouts)
    }
    // Rejected while the advance was on its way: the refund left that part out. It never
    // left, and will not be sent again, so it is the buyer's.
    await db.transaction(async (tx) => {
      await claim(tx);
      await postJournal(tx, order.id, [
        { account: ACCOUNTS.escrow(order.id), debit: payment.amount, memoKey: 'ledger.refund' },
        { account: ACCOUNTS.buyerRefunds(order.buyerId), credit: payment.amount, memoKey: 'ledger.refund' },
      ]);
    });
    return;
  }
  const c = await contractRow(payment.contractId);
  await db.transaction(async (tx) => {
        // The payment's status and its ledger lines together (payments.ts): never one without the other, never twice.
        await claim(tx);
        await postJournal(tx, c.id, [
                { account: ACCOUNTS.escrow(c.id), debit: payment.amount, memoKey: payment.kind === 'advance' ? 'ledger.advance' : 'ledger.payout' },
                { account: ACCOUNTS.farmerPayable(c.farmerId), credit: payment.amount, memoKey: payment.kind === 'advance' ? 'ledger.advance' : 'ledger.payout' },
              ]);
        if (payment.kind === 'advance') (await tx.update(contracts).set({ advanceAmount: payment.amount }).where(eq(contracts.id, c.id)));
      });
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  if (farmer) {
    await queueSms({ phone: farmer.phone, locale: farmer.locale, templateKey: 'sms.paid', params: { amount: formatGhs(payment.amount) }, contractId: c.id, lotId: c.lotId });
  }
  if (payment.kind !== 'advance') await releaseBalance(c.id);
}

/** A received order with nothing on its way is left alone this long before the sweep finishes it: a receipt being confirmed right now is still mid-step. */
const RECEIVED_SETTLE_GRACE_MS = 2 * 60_000;

/** Sweep: send again a farmer payout that failed (an advance, or a balance owed on a received order). */
export async function retryFarmerPayouts(now = Date.now()): Promise<number> {
  let sent = 0;
  const items = eachOnItsOwn();
  for (const c of (await db.select().from(contracts).where(inArray(contracts.state, ['GRADED', 'DELIVERED', 'CLAIMED', 'RECEIVED'])))) {
    await items.run(async () => {
      const payouts = await farmerPayouts(c.id);
      if (c.finalGrade !== 'REJECT' && !payouts.some((p) => p.kind === 'advance' && p.status !== 'failed') && payouts.some((p) => p.kind === 'advance')) {
        if (await payAdvance(c.id)) sent++;
      }
      if (c.state !== 'RECEIVED') return;
      if (await balanceOwed(c) > 0 && payouts.some((p) => p.status === 'failed' && p.kind === 'balance')) {
        await releaseBalance(c.id);
        sent++;
      } else if (!payouts.some((p) => p.status === 'pending') && c.receivedAt !== null && now - c.receivedAt > RECEIVED_SETTLE_GRACE_MS) {
        // Received, and nothing on its way: the step that follows a receipt or a landed payout
        // (send the balance, or settle once it is all paid) never ran, because the server
        // handling it stopped between the two. Finish it, or the order waits here for ever.
        await releaseBalance(c.id);
      }
    }, { stillDue: async () => (await contractRow(c.id)).state === c.state });
  }
  items.done();
  return sent;
}

// ── delivery and receipt ─────────────────────────────────────────────────

/** The produce is at the buyer: the 24 h receipt clock starts. */
export async function markDelivered(contractId: string, via: 'driver' | 'no_transport'): Promise<Contract> {
  const c = await contractRow(contractId);
  if (c.finalGrade === 'REJECT') throw new DomainError('Rejected produce is not delivered or paid for', 'INVALID_STATE', 409);
  const receiptDueAt = Date.now() + config.RECEIPT_WINDOW_HOURS * HOUR_MS;
  const delivered = await transitionContract(c.id, 'DELIVERED', { type: 'system' }, { receiptDueAt, payload: { via } });
  const lot = (await db.select().from(lots).where(eq(lots.id, c.lotId)))[0]!;
  await queueBuyerNotification({
        buyerId: c.buyerId,
        templateKey: 'notif.arrived',
        params: { lotCode: lot.lotCode, hours: config.RECEIPT_WINDOW_HOURS },
        contractId: c.id,
        lotId: c.lotId,
      });
  return delivered;
}

/**
 * Pay the driver: their job becomes delivered and the fee goes out (the owner's "driver paid on delivery").
 * "Delivery" here is the delivery confirmed, not the driver's own "arrived": the buyer's receipt, the
 * automatic receipt when the buyer stays silent past RECEIPT_WINDOW_HOURS, or a claim about the produce
 * rather than the transport (fileClaim). A claim about the transport waits for F2M's review of it (resolveClaim).
 */
async function payDriver(contractId: string, actor: { type: 'buyer' | 'system'; id?: string }): Promise<void> {
  const job = await getJobForContract(contractId);
  if (!job) return;
  // Before the driver says "arrived", only the buyer's own receipt can close the job.
  if (job.state === 'PICKED_UP' && !(actor.type === 'buyer' && actor.id)) return;
  if (job.state !== 'ARRIVED' && job.state !== 'PICKED_UP') return;
  await transitionJob(job.id, 'DELIVERED', actor.type === 'buyer' ? { type: 'buyer', id: actor.id } : { type: 'system' });
  await initiateJobRelease(job.id);
}

/**
 * The buyer has the produce and is satisfied — or said nothing for 24 hours.
 * The driver is paid and the farmer's balance goes out.
 */
export async function confirmReceipt(contractId: string, actor: { type: 'buyer'; id: string } | { type: 'system' }): Promise<Contract> {
  const c = await contractRow(contractId);
  if (actor.type === 'buyer' && c.buyerId !== actor.id) throw new DomainError('Not your order', 'FORBIDDEN', 403);
  if (c.state !== 'DELIVERED') throw new DomainError('This order is not waiting for your receipt', 'INVALID_STATE', 409);
  const received = await transitionContract(c.id, 'RECEIVED', actor, { payload: { auto: actor.type === 'system' } });
  const job = await getJobForContract(c.id);
  if (job && (job.state === 'ARRIVED' || (job.state === 'PICKED_UP' && actor.type === 'buyer'))) {
    await payDriver(c.id, actor.type === 'buyer' ? actor : { type: 'system' });
  }
  await notifyFarmerReceived(received);
  if (actor.type === 'system') {
    const lot = (await db.select().from(lots).where(eq(lots.id, c.lotId)))[0]!;
    await queueBuyerNotification({
            buyerId: c.buyerId,
            templateKey: 'notif.autoReceived',
            params: { lotCode: lot.lotCode, hours: config.RECEIPT_WINDOW_HOURS },
            contractId: c.id,
            lotId: c.lotId,
          });
  }
  await releaseBalance(c.id);
  return contractRow(c.id);
}

async function notifyFarmerReceived(c: Contract): Promise<void> {
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  if (!farmer) return;
  await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey: 'sms.received',
        params: { commodity: t(farmer.locale, getCommodityById(c.commodityId).nameKey), amount: formatGhs(await balanceOwed(c)) },
        contractId: c.id,
        lotId: c.lotId,
      });
}

// ── claims ───────────────────────────────────────────────────────────────

export interface FileClaimInput {
  contractId: string;
  buyerId: string;
  reason: ClaimReason;
  note?: string;
  /** Pesewas the buyer asks to deduct; at most what is still held. */
  deduction: number;
}

export async function getClaim(id: string): Promise<OrderClaim> {
  const claim = (await db.select().from(orderClaims).where(eq(orderClaims.id, id)))[0];
  if (!claim) throw notFound('claim');
  return claim;
}

export async function listClaimsForContract(contractId: string): Promise<OrderClaim[]> {
  return (await db.select().from(orderClaims).where(eq(orderClaims.contractId, contractId)));
}

export async function listClaimsForFarmer(farmerId: string, status?: OrderClaim['status']): Promise<Array<OrderClaim & { contract: Contract }>> {
  return (await db
      .select()
      .from(orderClaims)
      .innerJoin(contracts, eq(orderClaims.contractId, contracts.id))
      .where(eq(contracts.farmerId, farmerId)))
    .map((r) => ({ ...r.order_claims, contract: r.contracts }))
    .filter((r) => !status || r.status === status);
}

/** Every claim F2M has not reviewed yet — the Phase 4 reviewer's queue. */
export async function listClaimsForReview(): Promise<OrderClaim[]> {
  return (await db.select().from(orderClaims).where(eq(orderClaims.reviewStatus, 'pending')));
}

/** A claim with what a reviewer needs to decide it: the order, both people, and the money. */
export interface ClaimCase {
  claim: OrderClaim;
  order: {
    id: string;
    state: Contract['state'];
    commodity: string;
    quantityKg: number;
    total: number;
    advancePaid: number;
    paidToFarmer: number;
    /** Not yet sent to the farmer: the most a decision can take off. */
    stillHeld: number;
    deliveredAt: number | null;
  };
  buyer: { id: string; name: string; phone: string | null } | null;
  farmer: { id: string; name: string; phone: string } | null;
  inspections: Awaited<ReturnType<typeof inspectionsForContract>>;
}

export async function claimCase(claim: OrderClaim): Promise<ClaimCase> {
  const c = await contractRow(claim.contractId);
  const [buyer, farmer, paid] = await Promise.all([
    db.select().from(buyers).where(eq(buyers.id, c.buyerId)),
    db.select().from(farmers).where(eq(farmers.id, c.farmerId)),
    farmerPaid(c.id),
  ]);
  return {
    claim,
    order: {
      id: c.id,
      state: c.state,
      commodity: getCommodityById(c.commodityId).code,
      quantityKg: c.quantityKg,
      total: orderTotal(c),
      advancePaid: advanceFor(c),
      paidToFarmer: paid.landed,
      stillHeld: await stillHeld(c),
      deliveredAt: c.deliveredAt,
    },
    buyer: buyer[0] ? { id: buyer[0].id, name: buyer[0].name, phone: buyer[0].phone ?? null } : null,
    farmer: farmer[0] ? { id: farmer[0].id, name: farmer[0].name, phone: farmer[0].phone } : null,
    inspections: await inspectionsForContract(c.id), // what an independent inspector found, if anyone went
  };
}

/**
 * The reviewer's queue, oldest first: disputed claims waiting for a decision,
 * and, when `all`, accepted ones still to be marked reviewed (no money moves,
 * but an accepted transport claim holds the driver's fee until it is).
 */
export async function claimReviewQueue(opts: { all?: boolean } = {}): Promise<ClaimCase[]> {
  const rows = (await listClaimsForReview())
    .filter((cl) => cl.status === 'awaiting_review' || (opts.all && cl.status === 'accepted'))
    .sort((a, b) => a.createdAt - b.createdAt);
  return Promise.all(rows.map(claimCase));
}

/**
 * A claim as its buyer or farmer may see it: never who at F2M reviewed it. The reviewer's note
 * is shown only on a decided dispute (both sides are owed the reason); a note made while
 * auditing an accepted claim stays inside F2M.
 */
export function claimForParty<T extends OrderClaim>(claim: T): T {
  return { ...claim, reviewedBy: null, reviewNote: claim.status === 'resolved' ? claim.reviewNote : null };
}

/** The buyer reports a problem on a delivered order, within the 24 h clock (vision §20). */
export async function fileClaim(input: FileClaimInput): Promise<OrderClaim> {
  const c = await contractRow(input.contractId);
  if (c.buyerId !== input.buyerId) throw new DomainError('Not your order', 'FORBIDDEN', 403);
  if (c.state !== 'DELIVERED') throw new DomainError('A problem can be reported once the produce has arrived', 'INVALID_STATE', 409);
  if (c.receiptDueAt && Date.now() > c.receiptDueAt) {
    throw new DomainError(`The ${config.RECEIPT_WINDOW_HOURS} hours to report a problem have passed`, 'CLAIM_WINDOW_CLOSED', 409);
  }
  if (!CLAIM_REASONS.includes(input.reason)) throw new DomainError('Say what is wrong', 'VALIDATION', 400);
  const held = await stillHeld(c);
  if (!Number.isInteger(input.deduction) || input.deduction < 0 || input.deduction > held) {
    throw new DomainError(`You can ask to deduct at most ${formatGhs(held)}: the rest is already paid to the farmer`, 'DEDUCTION_TOO_LARGE', 409);
  }
  const now = Date.now();
  // The claim and the order's move to CLAIMED are one step, with the order's row held: a second
  // tap, or the 24 h clock confirming receipt at this moment, waits, finds the order no longer
  // DELIVERED and leaves no claim behind that the order knows nothing of.
  const claim = await db.transaction(async (tx) => {
      const current = (await tx.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, c.id)).for('update'))[0];
      if (current?.state !== 'DELIVERED') throw new DomainError('A problem can be reported once the produce has arrived', 'INVALID_STATE', 409);
      const row = (await tx
                  .insert(orderClaims)
                  .values({
                    contractId: c.id,
                    buyerId: c.buyerId,
                    reason: input.reason,
                    note: input.note?.trim().slice(0, 500) || null,
                    proposedDeduction: input.deduction,
                    answerDueAt: now + config.CLAIM_ANSWER_HOURS * HOUR_MS,
                  })
                  .returning())[0]!;
      await transitionContract(c.id, 'CLAIMED', { type: 'buyer', id: input.buyerId }, {
            payload: { claimId: row.id, reason: input.reason, deduction: input.deduction },
          });
      return row;
    });
  // A quality or weight problem is not the driver's doing: they are paid now.
  if (!TRANSPORT_REASONS.includes(input.reason)) await payDriver(c.id, { type: 'buyer', id: input.buyerId }).catch(() => {});

  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, c.buyerId)))[0];
  if (farmer) {
    await queueSms({
            phone: farmer.phone,
            locale: farmer.locale,
            templateKey: 'sms.claimRaised',
            params: {
              buyer: buyer?.company ?? buyer?.name ?? 'The buyer',
              commodity: t(farmer.locale, getCommodityById(c.commodityId).nameKey),
              reason: t(farmer.locale, `claim.reason.${input.reason}`),
              amount: formatGhs(input.deduction),
              rest: formatGhs(held),
              hours: config.CLAIM_ANSWER_HOURS,
              code: config.USSD_SHORTCODE,
            },
            contractId: c.id,
            lotId: c.lotId,
          });
    await queueVoiceCall({ phone: farmer.phone, locale: farmer.locale, flow: 'claim', contractId: c.id });
  }
  return claim;
}

/** The claim waiting on this order, if any. */
export async function openClaimFor(contractId: string): Promise<OrderClaim | undefined> {
  return (await listClaimsForContract(contractId)).find((cl) => cl.status === 'awaiting_farmer');
}

/**
 * The farmer answers a claim. Accept: the order settles with the buyer's
 * deduction. Refuse (or no answer): the part not in question is paid now and
 * F2M decides the rest.
 */
export async function answerClaim(claimId: string, farmerId: string | null, accept: boolean): Promise<OrderClaim> {
  const claim = await getClaim(claimId);
  const c = await contractRow(claim.contractId);
  if (farmerId !== null && c.farmerId !== farmerId) throw new DomainError('Not your order', 'FORBIDDEN', 403);
  if (claim.status !== 'awaiting_farmer') throw new DomainError('This claim has already been answered', 'CLAIM_ANSWERED', 409);
  const now = Date.now();
  const answer = accept ? 'accepted' : farmerId === null ? 'no_answer' : 'refused';
  // Answered once: the farmer pressing "refuse" as the 24 h clock answers for her must
  // not pay the undisputed part out twice. Only the update that finds it still waiting goes on.
  // The answer and, on accept, the order's move to RECEIVED are one step with the order's row
  // held: a server stopping between them would leave an accepted claim on an order still CLAIMED.
  await db.transaction(async (tx) => {
    await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.id, c.id)).for('update');
    const answered = (await tx.update(orderClaims)
          .set({ status: accept ? 'accepted' : 'awaiting_review', farmerAnswer: answer, answeredAt: now, ...(accept ? { finalDeduction: claim.proposedDeduction } : {}) })
          .where(and(eq(orderClaims.id, claim.id), eq(orderClaims.status, 'awaiting_farmer')))
          .returning({ id: orderClaims.id }));
    if (answered.length === 0) throw new DomainError('This claim has already been answered', 'CLAIM_ANSWERED', 409);
    await appendLotEvent(tx, { lotId: c.lotId, type: 'CLAIM_ANSWERED', actorType: farmerId ? 'farmer' : 'system', actorId: farmerId, payload: { claimId, answer } });
    if (accept) await transitionContract(c.id, 'RECEIVED', { type: 'system' }, { deductionAmount: claim.proposedDeduction, payload: { claimId, by: 'farmer' } });
  });

  if (accept) {
    // The farmer agreeing settles the farmer's side only. A claim about the
    // transport itself still waits for F2M's review before the driver is paid.
    if (!TRANSPORT_REASONS.includes(claim.reason)) await payDriver(c.id, { type: 'system' }).catch(() => {});
    await queueBuyerNotification({ buyerId: c.buyerId, templateKey: 'notif.claimAccepted', params: { amount: formatGhs(claim.proposedDeduction) }, contractId: c.id, lotId: c.lotId });
    await releaseBalance(c.id);
  } else {
    // The undisputed part goes out now; the disputed amount stays held for F2M.
    const undisputed = Math.max(0, await stillHeld(c) - claim.proposedDeduction);
    await payFarmer(c, 'balance', undisputed);
    // A farmer who never answered is not told, nor said to the buyer, to have refused.
    const silent = answer === 'no_answer';
    await queueBuyerNotification({ buyerId: c.buyerId, templateKey: silent ? 'notif.claimNoAnswer' : 'notif.claimRefused', params: { amount: formatGhs(claim.proposedDeduction) }, contractId: c.id, lotId: c.lotId });
    const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
    if (farmer) {
      await queueSms({
                phone: farmer.phone,
                locale: farmer.locale,
                templateKey: silent ? 'sms.claimNoAnswer' : 'sms.claimReview',
                params: { amount: formatGhs(undisputed), disputed: formatGhs(claim.proposedDeduction) },
                contractId: c.id,
                lotId: c.lotId,
              });
    }
  }
  return getClaim(claim.id);
}

/**
 * F2M's decision on a refused claim: a deduction from 0 up to what the buyer
 * asked. Also used to mark an accepted claim as reviewed (no money moves).
 * The Phase 4 admin screen calls this; until then a simulator-only route.
 */
export async function resolveClaim(claimId: string, input: { deduction?: number; note?: string; reviewer: string }): Promise<OrderClaim> {
  const claim = await getClaim(claimId);
  const c = await contractRow(claim.contractId);
  const now = Date.now();
  if (claim.status === 'accepted' || claim.status === 'resolved') {
    // The first reviewer's note and name stand: marking it again changes nothing.
    (await db.update(orderClaims).set({ reviewStatus: 'reviewed', reviewNote: input.note ?? null, reviewedBy: input.reviewer, reviewedAt: now }).where(and(eq(orderClaims.id, claim.id), eq(orderClaims.reviewStatus, 'pending'))));
    // Reviewing an accepted transport claim is what releases the driver's fee.
    if (claim.status === 'accepted' && TRANSPORT_REASONS.includes(claim.reason)) await payDriver(c.id, { type: 'system' }).catch(() => {});
    return getClaim(claim.id);
  }
  if (claim.status !== 'awaiting_review') throw new DomainError('The farmer has not answered this claim yet', 'CLAIM_NOT_READY', 409);
  const deduction = input.deduction ?? 0;
  if (!Number.isInteger(deduction) || deduction < 0 || deduction > claim.proposedDeduction) {
    throw new DomainError(`The deduction must be between 0 and ${formatGhs(claim.proposedDeduction)}`, 'VALIDATION', 400);
  }
  // The decision and the order's move to RECEIVED are one step with the order's row held: a
  // decided claim on an order still CLAIMED could never be decided again, and nothing would pay.
  await db.transaction(async (tx) => {
    await tx.select({ id: contracts.id }).from(contracts).where(eq(contracts.id, c.id)).for('update');
    const decided = (await tx.update(orderClaims)
          .set({ status: 'resolved', finalDeduction: deduction, reviewStatus: 'reviewed', reviewNote: input.note ?? null, reviewedBy: input.reviewer, reviewedAt: now })
          .where(and(eq(orderClaims.id, claim.id), eq(orderClaims.status, 'awaiting_review')))
          .returning({ id: orderClaims.id }));
    if (decided.length === 0) throw new DomainError('This claim has already been decided', 'CLAIM_RESOLVED', 409);
    await appendLotEvent(tx, { lotId: c.lotId, type: 'CLAIM_RESOLVED', actorType: 'system', payload: { claimId, deduction } });
    await transitionContract(c.id, 'RECEIVED', { type: 'system' }, { deductionAmount: deduction, payload: { claimId, by: 'f2m' } });
  });
  await payDriver(c.id, { type: 'system' }).catch(() => {});
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  if (farmer) {
    await queueSms({
            phone: farmer.phone,
            locale: farmer.locale,
            templateKey: 'sms.claimDecided',
            params: { commodity: t(farmer.locale, getCommodityById(c.commodityId).nameKey), deduction: formatGhs(deduction), amount: formatGhs(await balanceOwed(await contractRow(c.id))) },
            contractId: c.id,
            lotId: c.lotId,
          });
  }
  await queueBuyerNotification({ buyerId: c.buyerId, templateKey: 'notif.claimDecided', params: { amount: formatGhs(deduction) }, contractId: c.id, lotId: c.lotId });
  await releaseBalance(c.id);
  return getClaim(claim.id);
}

/**
 * Sweep: deliveries whose 24 h clock ran out are received; claims the farmer
 * did not answer in time go to F2M's review as refused.
 */
export async function sweepSettlement(now = Date.now()): Promise<{ autoReceived: number; unanswered: number }> {
  // Graded orders with no transport job: once the farmer's grade-dispute
  // window has passed, the buyer has the produce and the 24 h clock starts.
  const windowMs = config.DISPUTE_WINDOW_MINUTES * 60 * 1000;
  // Each order on its own: one the buyer or farmer acted on at the very moment its clock ran
  // out is theirs, and one that fails must not stop the orders after it from being worked.
  const items = eachOnItsOwn();
  for (const c of (await db.select().from(contracts).where(eq(contracts.state, 'GRADED')))) {
    if (c.finalGrade === 'REJECT') {
      // A model's REJECT waits through the farmer's window (the owner's rule, 2027-01-01); once it
      // closes with no dispute, the buyer is refunded and both sides are told.
      const waitsUntil = await rejectWaitsUntil(c);
      if (waitsUntil !== null) {
        if (now >= waitsUntil) await items.run(() => endWaitingReject(c.id), { stillDue: async () => (await contractRow(c.id)).state === 'GRADED' });
        continue;
      }
      // Any other REJECT still here: the refund was cut off before grading became one step. Finish it.
      await items.run(() => refundHold(c.id, { reason: 'grade_reject' }), { stillDue: async () => (await contractRow(c.id)).state === 'GRADED' });
      continue;
    }
    if (c.gradedAt !== null && now - c.gradedAt >= windowMs && !await liveTransport(c.id)) await items.run(() => markDelivered(c.id, 'no_transport'), { stillDue: async () => (await contractRow(c.id)).state === 'GRADED' });
  }
  let autoReceived = 0;
  for (const c of (await db.select().from(contracts).where(eq(contracts.state, 'DELIVERED')))) {
    if (c.receiptDueAt !== null && c.receiptDueAt <= now) {
      if (await items.run(() => confirmReceipt(c.id, { type: 'system' }), { stillDue: async () => (await contractRow(c.id)).state === 'DELIVERED' })) autoReceived++;
    }
  }
  let unanswered = 0;
  for (const claim of (await db.select().from(orderClaims).where(eq(orderClaims.status, 'awaiting_farmer')))) {
    if (claim.answerDueAt <= now) {
      if (await items.run(() => answerClaim(claim.id, null, false), { stillDue: async () => (await getClaim(claim.id)).status === 'awaiting_farmer' })) unanswered++;
    }
  }
  items.done();
  return { autoReceived, unanswered };
}
