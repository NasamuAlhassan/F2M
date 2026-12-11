import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { buyers, contracts, demands, farmers, ledgerEntries, payments, refundRecords, type Contract, type Offer, type Payment } from '../db/schema';
import { getPaymentProvider } from '../providers/payment/index';
import { combinedPayments, transitionContract } from '../state/contractMachine';
import { DomainError, eachOnItsOwn, isTaken, notFound } from './errors';
import { paymentClaim, type PaymentClaim } from './payments';
import { ACCOUNTS, postJournal } from './ledger';
import { acceptOffer } from './matching';
import { acceptProposal, agreeCombinedPart, combinedOf, getOffer, type Channel, type Party } from './offers';
import { giveUpFunding, recoverCombinedOrders } from './combined';
import { queueBuyerNotification } from './buyerNotifications';
import { contractsWithGoodsInTransit, resolveJobPayment, retryDriverPayouts } from './logistics';
import { buyerPays, farmerPaid, onFarmerPayout, retryFarmerPayouts } from './settlement';
import { queueSms } from './notifications';
import { getCommodityById } from './registries';
import { appendLotEvent } from './trace';
import { formatGhs } from './types';
import { t } from '../i18n';
import { config } from '../config';

function smsDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

const MAX_FUNDING_ATTEMPTS = 2;

async function getContractRow(contractId: string): Promise<Contract> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) throw notFound('contract');
  return contract;
}

/**
 * Start the buyer-side hold (Collections requesttopay) for an ACCEPTED
 * contract. Status lands via pollPaymentsOnce, never via the initiate call.
 */
export async function initiateHold(contractId: string): Promise<Payment> {
  const contract = await getContractRow(contractId);
  if (contract.state !== 'ACCEPTED') {
    throw new DomainError(`Cannot fund a contract in ${contract.state}`, 'INVALID_STATE', 409);
  }
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, contract.buyerId)))[0];
  if (!buyer) throw notFound('buyer');

  const provider = getPaymentProvider();
  const referenceId = crypto.randomUUID();
  const payment = (await db
        .insert(payments)
        .values({
          contractId: contract.id,
          direction: 'collection',
          provider: provider.name,
          providerRef: referenceId,
          amount: buyerPays(contract),
          currency: provider.settlementCurrency,
          counterpartyMsisdn: buyer.momoMsisdn,
          status: 'pending',
        })
        .returning())[0]!;
  (await db.update(contracts).set({ settlementCurrency: provider.settlementCurrency }).where(eq(contracts.id, contract.id)));

  try {
    const result = await provider.requestHold({
      referenceId,
      msisdn: buyer.momoMsisdn,
      amount: buyerPays(contract),
      currency: provider.settlementCurrency,
      externalId: contract.id,
      note: `FTM hold ${contract.id.slice(0, 8)}`,
    });
    if (result.status === 'failed') {
      // Only while still pending, and only then is it ours to follow up: the poll may have settled it already.
      const failed = (await db.update(payments)
                .set({ status: 'failed', raw: JSON.stringify(result.raw ?? null), updatedAt: Date.now() })
                .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')))
                .returning({ id: payments.id }));
      if (failed.length > 0) await handleCollectionFailure(contract.id);
    }
  } catch (err) {
    // Network error at initiation: leave pending — the poll timeout will resolve it.
    // A note on a payment still pending only: one already settled keeps the provider's own answer.
    (await db.update(payments)
            .set({ raw: JSON.stringify({ initiateError: String(err) }), updatedAt: Date.now() })
            .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending'))));
  }
  return payment;
}

/**
 * Refund what is still held, with a balanced journal; ends CANCELLED_REFUNDED.
 * Normally the whole hold. If the farmer's advance already went out (a
 * disputed re-grade that came back REJECT), it is not pulled back (Phase 3,
 * the same rule as a claim): the buyer gets the rest.
 */
export async function refundHold(contractId: string, payload?: Record<string, unknown>, declineReasonKey?: string): Promise<Contract> {
  const contract = await getContractRow(contractId);
  const { landed, pending } = await farmerPaid(contractId);
  const refund = contract.holdAmount - landed - pending;
  const ended = await transitionContract(contractId, 'CANCELLED_REFUNDED', { type: 'system' }, {
    declineReasonKey,
    // A timer or the grader ends these: who acted is 'system'; the reason ('pickup_window_missed', 'grade_reject',
    // 'combined_order_short') is the caller's own, so a risk check can tell a missed pickup from a rejected grade.
    endReason: typeof payload?.reason === 'string' ? payload.reason : undefined,
    payload: { ...payload, ...(landed + pending > 0 ? { advanceKept: landed + pending } : {}) },
    also: async (tx) => {
      await postJournal(tx, contractId, [
                { account: ACCOUNTS.escrow(contractId), debit: refund, memoKey: 'ledger.refund' },
                { account: ACCOUNTS.buyerRefunds(contract.buyerId), credit: refund, memoKey: 'ledger.refund' },
              ]);
      // A cancelled order earns no fee: it goes back with the rest.
      if (contract.platformFee > 0) {
        await postJournal(tx, contractId, [
                { account: ACCOUNTS.platformFeeHeld(contractId), debit: contract.platformFee, memoKey: 'ledger.feeRefund' },
                { account: ACCOUNTS.buyerRefunds(contract.buyerId), credit: contract.platformFee, memoKey: 'ledger.feeRefund' },
              ]);
      }
    },
  });
  // Nobody collected in time: both sides hear the order is off. (A REJECT and a combined order
  // that fell short tell them in their own words: gradingFlow, combined.)
  if (payload?.reason === 'pickup_window_missed') await tellPickupMissed(ended, refund + contract.platformFee);
  return ended;
}

async function tellPickupMissed(contract: Contract, returned: number): Promise<void> {
  await queueBuyerNotification({
    buyerId: contract.buyerId,
    templateKey: 'notif.pickupMissed',
    params: { amount: formatGhs(returned) },
    contractId: contract.id,
    lotId: contract.lotId,
  });
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, contract.farmerId)))[0];
  if (!farmer) return;
  await queueSms({
    phone: farmer.phone,
    locale: farmer.locale,
    templateKey: 'sms.pickupMissed',
    params: { commodity: t(farmer.locale, getCommodityById(contract.commodityId).nameKey) },
    contractId: contract.id,
    lotId: contract.lotId,
  });
}

async function handleCollectionFailure(contractId: string): Promise<void> {
  const contract = await getContractRow(contractId);
  if (contract.state !== 'ACCEPTED' && contract.state !== 'FUNDING_FAILED') return;

  if (contract.state === 'ACCEPTED') {
    await transitionContract(contractId, 'FUNDING_FAILED', { type: 'system' });
  }
  const attempts = contract.fundingAttempts + 1;
  (await db.update(contracts).set({ fundingAttempts: attempts }).where(eq(contracts.id, contractId)));

  if (attempts < MAX_FUNDING_ATTEMPTS) {
    // One retry with a fresh reference UUID.
    await transitionContract(contractId, 'ACCEPTED', { type: 'system' });
    // Awaited: on serverless a function may stop the moment it answers, taking unawaited work with it.
    await initiateHold(contractId).catch(() => {});
  } else {
    await giveUpFunding(contractId, contract.demandId);
  }
}

/**
 * Pick a failed hold's follow-up up where it stopped. An attempt is counted
 * only for a failure that has not been counted yet (more failed holds than
 * attempts recorded). When the failure was already counted and the server
 * stopped before what was to follow, only that follow-up runs: the one retry
 * the buyer is owed is started, not spent a second time; or, with both
 * attempts truly used, the order is cancelled.
 */
async function resumeCollectionFailure(contract: Contract, failedHolds: number): Promise<void> {
  if (failedHolds > contract.fundingAttempts) return handleCollectionFailure(contract.id);
  if (contract.fundingAttempts < MAX_FUNDING_ATTEMPTS) {
    if (contract.state === 'FUNDING_FAILED') await transitionContract(contract.id, 'ACCEPTED', { type: 'system' });
    await initiateHold(contract.id);
  } else {
    await giveUpFunding(contract.id, contract.demandId);
  }
}

/** How long an order's funding may sit with nothing in flight before the sweep picks it up again. */
const STUCK_FUNDING_MS = 2 * 60_000;

/**
 * Sweep: an accepted order whose payment hold failed, or was never started,
 * with nothing on its way. That happens when the server handling the failure
 * stopped before its follow-up (try once more, or cancel the order) ran, or
 * when starting the hold itself failed. Left alone the order would wait at
 * "securing payment" for ever, and the farmer's produce with it.
 */
export async function recoverStuckFunding(now = Date.now()): Promise<number> {
  let recovered = 0;
  const items = eachOnItsOwn();
  for (const contract of (await db.select().from(contracts).where(inArray(contracts.state, ['ACCEPTED', 'FUNDING_FAILED'])))) {
    await items.run(async () => {
      const holds = (await db
          .select()
          .from(payments)
          .where(and(eq(payments.contractId, contract.id), eq(payments.direction, 'collection')))
          .orderBy(desc(payments.createdAt)))
        .filter((p) => p.jobId === null); // jobId rows are the transport fee
      if (holds.some((p) => p.status === 'pending')) return;
      const latest = holds[0];
      if (!latest) {
        // Accepted, and the hold was never started.
        if (contract.state === 'ACCEPTED' && contract.acceptedAt !== null && now - contract.acceptedAt > STUCK_FUNDING_MS) {
          await initiateHold(contract.id);
          recovered += 1;
        }
        return;
      }
      if (latest.status === 'failed' && now - latest.updatedAt > STUCK_FUNDING_MS) {
        await resumeCollectionFailure(contract, holds.filter((p) => p.status === 'failed').length);
        recovered += 1;
      }
    }, { stillDue: async () => (await getContractRow(contract.id)).state === contract.state });
  }
  // And combined orders: parts whose money has not come in time, and any unwinding left undone.
  await items.run(() => recoverCombinedOrders(now));
  items.done();
  return recovered;
}

/**
 * The poll loop — the single place payment statuses change contract state.
 * MoMo callbacks only trigger an immediate call of this for one reference.
 */
export async function pollPaymentsOnce(now = Date.now()): Promise<{ resolved: number }> {
  const provider = getPaymentProvider();
  // Only the rail that made a payment is asked about it. After a switch of PAYMENT_PROVIDER the
  // mock would otherwise report another rail's unknown references as paid.
  const pending = (await db.select().from(payments).where(and(eq(payments.status, 'pending'), eq(payments.provider, provider.name))));
  let resolved = 0;
  const items = eachOnItsOwn();

  for (const payment of pending) {
    let status: 'pending' | 'successful' | 'failed';
    let raw: unknown = null;
    try {
      const result =
        payment.direction === 'collection'
          ? await provider.getHoldStatus(payment.providerRef)
          : await provider.getDisburseStatus(payment.providerRef);
      status = result.status;
      raw = result.raw ?? null;
    } catch (err) {
      status = 'pending';
      raw = { pollError: String(err) };
    }

    // A hold stuck pending past the timeout counts as failed — the farmer
    // cannot wait forever on a buyer who never approves the charge.
    if (status === 'pending' && now - payment.createdAt > (provider.timeoutMs ?? config.PAYMENT_TIMEOUT_MS)) {
      status = 'failed';
      raw = { timeout: true };
    }
    if (status === 'pending') continue;

    // Each payment on its own: one that fails to apply stays pending for the next poll, is
    // reported once the loop is over, and does not hold up the payments after it.
    const outcome = status;
    if (await items.run(() => applyPaymentOutcome(payment, outcome, raw, now))) resolved += 1;
  }
  items.done();
  return { resolved };
}

/**
 * Pilot rail (PAYMENT_PROVIDER=manual): a reviewer records that the money did or
 * did not move. `reference` is the MoMo transaction id the reviewer saw; it is kept
 * with the payment as the proof. Runs the same code as a provider's answer, so the
 * order, the ledger and the messages follow exactly as they would for a live rail.
 */
export async function settlePaymentByHand(
  paymentId: string,
  outcome: 'successful' | 'failed',
  by: { reviewer: string; reference: string; note?: string; allowRepeat?: boolean },
): Promise<Payment> {
  const payment = (await db.select().from(payments).where(eq(payments.id, paymentId)))[0];
  if (!payment) throw notFound('payment');
  if (payment.provider !== 'manual') throw new DomainError('Only a manual payment is settled by hand', 'NOT_MANUAL', 409);
  if (payment.status !== 'pending') throw new DomainError('This payment has already been settled', 'PAYMENT_TAKEN', 409);
  if (outcome === 'successful' && by.reference.trim().length < 3) {
    throw new DomainError('Give the MoMo transaction reference as proof', 'VALIDATION', 400);
  }
  if (outcome === 'successful' && !by.allowRepeat) await assertReferenceUnused(by.reference);
  await applyPaymentOutcome(payment, outcome, { manual: true, outcome, reference: by.reference.trim(), note: by.note ?? null, by: by.reviewer, at: Date.now() }, Date.now());
  return (await db.select().from(payments).where(eq(payments.id, paymentId)))[0]!;
}

/** The same MoMo transaction recorded twice is usually a slip. Said so, unless the reviewer insists (one transfer covering two). */
async function assertReferenceUnused(reference: string): Promise<void> {
  const wanted = reference.trim().toLowerCase();
  const settled = await db.select({ raw: payments.raw }).from(payments).where(and(eq(payments.provider, 'manual'), eq(payments.status, 'successful')));
  const inPayments = settled.some((p) => {
    try {
      return String((JSON.parse(p.raw ?? 'null') as { reference?: string } | null)?.reference ?? '').toLowerCase() === wanted;
    } catch {
      return false;
    }
  });
  const inRefunds = (await db.select({ reference: refundRecords.reference }).from(refundRecords)).some((r) => r.reference.toLowerCase() === wanted);
  if (inPayments || inRefunds) {
    throw new DomainError('That MoMo reference is already recorded. If one transfer really covers both, say so and record it again.', 'DUPLICATE_REFERENCE', 409);
  }
}

/** What a person has to do by hand, oldest first: money to look for, and money to send. */
export interface ManualPaymentTask {
  payment: Payment;
  /** 'collect': a buyer should have paid F2M. 'send': F2M is to pay this person. */
  task: 'collect' | 'send';
  /** The person the money comes from (collect) or goes to (send). */
  party: 'buyer' | 'farmer' | 'driver';
  /** What to write in the MoMo note, so the payment can be matched. */
  reference: string;
  /** When it counts as overdue. Nothing happens to it then; a person decides. */
  dueBy: number;
  overdue: boolean;
}

export function manualReference(p: Pick<Payment, 'id'>): string {
  return `F2M-${p.id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}

const dueAfterMs = () => config.MANUAL_PAYMENT_DUE_HOURS * 60 * 60 * 1000;

export async function pendingManualPayments(now = Date.now()): Promise<ManualPaymentTask[]> {
  return (await db.select().from(payments).where(and(eq(payments.status, 'pending'), eq(payments.provider, 'manual'))).orderBy(payments.createdAt)).map((payment) => ({
    payment,
    task: payment.direction === 'collection' ? 'collect' : 'send',
    party: payment.direction === 'collection' ? 'buyer' : payment.jobId ? 'driver' : 'farmer',
    reference: manualReference(payment),
    dueBy: payment.createdAt + dueAfterMs(),
    overdue: now > payment.createdAt + dueAfterMs(),
  }));
}

/**
 * What a buyer is told to do for an order: where to send the MoMo payment and what to
 * write on it. Empty unless the order has money still to collect on the manual rail.
 */
export async function manualPayInstructions(contractId: string): Promise<Array<{ amount: number; payTo: string; payToName: string | null; reference: string; dueBy: number; forTransport: boolean }>> {
  if (getPaymentProvider().name !== 'manual' || !config.MANUAL_PAY_TO_NUMBER) return [];
  return (await db.select().from(payments).where(and(eq(payments.contractId, contractId), eq(payments.direction, 'collection'), eq(payments.status, 'pending'), eq(payments.provider, 'manual')))).map((p) => ({
    amount: p.amount,
    payTo: config.MANUAL_PAY_TO_NUMBER!,
    payToName: config.MANUAL_PAY_TO_NAME ?? null,
    reference: manualReference(p),
    dueBy: p.createdAt + dueAfterMs(),
    forTransport: p.jobId !== null,
  }));
}

// ── refunds on the manual rail ───────────────────────────────────────────

export interface OwedRefund {
  contractId: string;
  buyerId: string;
  name: string;
  msisdn: string;
  /** Pesewas F2M owes this buyer on this order. */
  amount: number;
}

/** What the books say is owed back to the buyer on one order and not yet sent. */
async function refundBalance(contractId: string, buyerId: string): Promise<number> {
  const rows = await db.select().from(ledgerEntries).where(and(eq(ledgerEntries.contractId, contractId), eq(ledgerEntries.account, ACCOUNTS.buyerRefunds(buyerId))));
  return rows.reduce((sum, e) => sum + e.credit - e.debit, 0);
}

/**
 * Money to send back by hand: a cancelled order, a claim's deduction, a payment that arrived
 * after its order closed. The ledger owes it the moment it happens; on the manual rail nothing
 * moves until a person sends it, so it is listed until they record that they did.
 */
export async function owedRefunds(buyerId?: string): Promise<OwedRefund[]> {
  const byHand = and(eq(payments.provider, 'manual'), eq(payments.direction, 'collection'), eq(payments.status, 'successful'));
  const manual = await db
    .select({ contractId: payments.contractId, msisdn: payments.counterpartyMsisdn })
    .from(payments)
    .innerJoin(contracts, eq(contracts.id, payments.contractId))
    .where(buyerId ? and(byHand, eq(contracts.buyerId, buyerId)) : byHand);
  // The number the money came from, which is kept with the payment whatever happens to the account.
  const numbers = new Map(manual.map((m) => [m.contractId, m.msisdn]));
  const out: OwedRefund[] = [];
  for (const [contractId, msisdn] of numbers) {
    const contract = await getContractRow(contractId);
    const amount = await refundBalance(contractId, contract.buyerId);
    if (amount <= 0) continue;
    const buyer = (await db.select().from(buyers).where(eq(buyers.id, contract.buyerId)))[0];
    out.push({ contractId, buyerId: contract.buyerId, name: buyer?.name ?? '', msisdn, amount });
  }
  return out;
}

/** Whether the buyer's money for this order came in by hand, so anything going back is sent by a person too. */
export async function paidByHand(contractId: string): Promise<boolean> {
  const manual = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.contractId, contractId), eq(payments.provider, 'manual'), eq(payments.direction, 'collection'), eq(payments.status, 'successful')));
  return manual.length > 0;
}

/**
 * What a refunded order gave back to its buyer: the hold less what the farmer was paid or
 * has on the way (refundHold), plus F2M's fee. An advance that fails later comes back too,
 * and drops out of `farmerPaid` with it. Null for an order that was not refunded.
 */
export async function refundedOn(contract: Pick<Contract, 'id' | 'state' | 'holdAmount' | 'platformFee'>): Promise<number | null> {
  if (contract.state !== 'CANCELLED_REFUNDED') return null;
  return refundedFrom(contract, await farmerPaid(contract.id));
}

/** refundedOn, from what the farmer has been paid (farmerPaid). */
export function refundedFrom(contract: Pick<Contract, 'state' | 'holdAmount' | 'platformFee'>, paid: { landed: number; pending: number }): number | null {
  if (contract.state !== 'CANCELLED_REFUNDED') return null;
  return Math.max(0, contract.holdAmount - paid.landed - paid.pending) + contract.platformFee;
}

/** What F2M still has to send this order's buyer by hand; 0 off the manual rail. */
export async function refundOwedOn(contract: Pick<Contract, 'id' | 'buyerId'>): Promise<number> {
  return (await paidByHand(contract.id)) ? Math.max(0, await refundBalance(contract.id, contract.buyerId)) : 0;
}

/** paidByHand for many orders in one query: the ids of those whose money came in by hand. */
export async function paidByHandFor(contractIds: string[]): Promise<Set<string>> {
  const unique = [...new Set(contractIds)];
  if (unique.length === 0) return new Set();
  const manual = await db
    .select({ contractId: payments.contractId })
    .from(payments)
    .where(and(inArray(payments.contractId, unique), eq(payments.provider, 'manual'), eq(payments.direction, 'collection'), eq(payments.status, 'successful')));
  return new Set(manual.map((m) => m.contractId));
}

/**
 * refundOwedOn for many orders, by order id: two queries in all, and only one off the manual rail.
 * `paidByHand`: paidByHandFor of (at least) these orders, when the caller has read it already.
 */
export async function refundsOwedOn(list: Array<Pick<Contract, 'id' | 'buyerId'>>, paidByHand?: Set<string>): Promise<Map<string, number>> {
  const out = new Map<string, number>(list.map((c) => [c.id, 0]));
  const byHand = paidByHand ?? (await paidByHandFor(list.map((c) => c.id)));
  const owed = list.filter((c) => byHand.has(c.id));
  if (owed.length === 0) return out;
  // By account as well as order: the ledger is indexed by account, not by order.
  const rows = await db
    .select()
    .from(ledgerEntries)
    .where(and(inArray(ledgerEntries.account, [...new Set(owed.map((c) => ACCOUNTS.buyerRefunds(c.buyerId)))]), inArray(ledgerEntries.contractId, [...new Set(owed.map((c) => c.id))])));
  for (const c of owed) {
    const balance = rows
      .filter((e) => e.contractId === c.id && e.account === ACCOUNTS.buyerRefunds(c.buyerId))
      .reduce((sum, e) => sum + e.credit - e.debit, 0);
    out.set(c.id, Math.max(0, balance));
  }
  return out;
}

/**
 * Record a refund a reviewer sent: what actually left the MoMo account. Less than is owed
 * leaves the rest on the list; more than is owed is refused.
 */
export async function recordRefundSent(
  contractId: string,
  by: { reviewer: string; reference: string; amount: number; note?: string; allowRepeat?: boolean },
): Promise<void> {
  const reference = by.reference.trim();
  if (reference.length < 3) throw new DomainError('Give the MoMo transaction reference as proof', 'VALIDATION', 400);
  const contract = await getContractRow(contractId);
  await db.transaction(async (tx) => {
    // Records of the same refund take turns, so a double tap is seen as a reference already used.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`refund:${contractId}`}))`);
    if (!by.allowRepeat) await assertReferenceUnused(reference);
    const owed = await refundBalance(contractId, contract.buyerId);
    if (by.amount <= 0 || by.amount > owed) throw new DomainError('That is more than is owed now. Reload and check.', 'REFUND_CHANGED', 409);
    await postJournal(tx, contractId, [
      { account: ACCOUNTS.buyerRefunds(contract.buyerId), debit: by.amount, memoKey: 'ledger.refundSent' },
      { account: ACCOUNTS.external, credit: by.amount, memoKey: 'ledger.refundSent' },
    ]);
    await tx.insert(refundRecords).values({ contractId, buyerId: contract.buyerId, amount: by.amount, reference, note: by.note ?? null, recordedBy: by.reviewer });
  });
}

/**
 * What a settled payment sets in motion. The payment's own status is written
 * inside the same transaction as the order's new state and the ledger lines
 * (`claim`, payments.ts), so they land together or not at all. Messages go out
 * after that has committed: a text that fails to queue must never undo a
 * payment that landed. Resolves true once the outcome is applied.
 */
async function applyPaymentOutcome(payment: Payment, status: 'successful' | 'failed', raw: unknown, now: number): Promise<true> {
  const settle = paymentClaim(payment.id, status, raw, now);
  let ours = false;
  const claim: PaymentClaim = async (tx) => {
    await settle(tx);
    ours = true;
  };
  try {
    return await applyOutcome(payment, status, claim);
  } catch (err) {
    // Two servers polling the same payment: the slower one usually fails before it reaches
    // its own claim, on the order having already moved ("cannot move from FUNDS_HELD to
    // FUNDS_HELD"). If this server never claimed the payment and it is no longer pending,
    // the other server applied it: a lost race, not a fault.
    if (!ours && !isTaken(err)) {
      const current = (await db.select({ status: payments.status }).from(payments).where(eq(payments.id, payment.id)))[0];
      if (current && current.status !== 'pending') throw new DomainError('This payment has already been settled', 'PAYMENT_TAKEN', 409);
    }
    throw err;
  }
}

async function applyOutcome(payment: Payment, status: 'successful' | 'failed', claim: PaymentClaim): Promise<true> {

  // Transport-fee payments resolve through the delivery-job machine.
  if (payment.jobId) {
    await resolveJobPayment({ ...payment, status }, status, claim);
    return true;
  }

  const contract = await getContractRow(payment.contractId);
  if (payment.direction === 'disbursement') {
    // A farmer payout (Phase 3: the advance at pickup or the balance on
    // receipt). Settlement records it in the ledger and settles the order
    // once the last one lands. A failed one is retried by the sweep.
    await onFarmerPayout({ ...payment, status }, status, claim);
    return true;
  }

  // Waiting for this money: ACCEPTED, or FUNDING_FAILED (an earlier hold failed and the retry
  // has not been made yet). A hold that lands then is the payment the order needs, whichever
  // attempt it came from: the order goes back to ACCEPTED and is funded, in one step.
  if (status === 'successful' && (contract.state === 'ACCEPTED' || contract.state === 'FUNDING_FAILED')) {
    await db.transaction(async () => {
      if (contract.state === 'FUNDING_FAILED') await transitionContract(contract.id, 'ACCEPTED', { type: 'system' });
      await transitionContract(contract.id, 'FUNDS_HELD', { type: 'system' }, {
        payload: { paymentId: payment.id, amount: payment.amount },
        also: async (tx) => {
          await claim(tx);
          await postJournal(tx, contract.id, [
            { account: ACCOUNTS.external, debit: buyerPays(contract), memoKey: 'ledger.hold' },
            { account: ACCOUNTS.escrow(contract.id), credit: contract.holdAmount, memoKey: 'ledger.hold' },
            ...(contract.platformFee > 0 ? [{ account: ACCOUNTS.platformFeeHeld(contract.id), credit: contract.platformFee, memoKey: 'ledger.fee' }] : []),
          ]);
        },
      });
    });
    const farmer = (await db.select().from(farmers).where(eq(farmers.id, contract.farmerId)))[0];
    const demand = (await db.select().from(demands).where(eq(demands.id, contract.demandId)))[0];
    if (farmer && demand) {
      await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey: 'sms.funded',
        params: {
          amount: formatGhs(contract.holdAmount),
          commodity: t(farmer.locale, getCommodityById(contract.commodityId).nameKey),
          start: smsDate(demand.windowStart),
          end: smsDate(demand.windowEnd),
        },
        contractId: contract.id,
        lotId: contract.lotId,
      });
    }
    await queueBuyerNotification({
      buyerId: contract.buyerId,
      templateKey: 'notif.fundsHeld',
      params: {
        amount: formatGhs(contract.holdAmount),
        kg: contract.quantityKg,
        commodity: t('en', getCommodityById(contract.commodityId).nameKey),
      },
      contractId: contract.id,
      lotId: contract.lotId,
    });
    return true;
  }

  if (status === 'failed') {
    // Nothing for the ledger. The status is recorded on its own, then the hold gets its retry.
    await claim(db);
    await handleCollectionFailure(contract.id);
    return true;
  }

  // The buyer was charged, and the order is not waiting for it: closed (cancelled after two
  // failed holds, say) or already funded by an earlier hold. This money has no order to pay
  // for. The books say so in full, in one step with the payment's status: received, and owed
  // back to the buyer. It must never sit as a charge the ledger knows nothing about.
  await db.transaction(async (tx) => {
    await claim(tx);
    await postJournal(tx, contract.id, [
      { account: ACCOUNTS.external, debit: payment.amount, memoKey: 'ledger.hold' },
      { account: ACCOUNTS.escrow(contract.id), credit: payment.amount, memoKey: 'ledger.hold' },
    ]);
    await postJournal(tx, contract.id, [
      { account: ACCOUNTS.escrow(contract.id), debit: payment.amount, memoKey: 'ledger.refund' },
      { account: ACCOUNTS.buyerRefunds(contract.buyerId), credit: payment.amount, memoKey: 'ledger.refund' },
    ]);
    await appendLotEvent(tx, { lotId: contract.lotId, type: 'REFUNDED', actorType: 'system', payload: { contractId: contract.id, paymentId: payment.id, amount: payment.amount, reason: 'hold_after_close' } });
  });
  await queueBuyerNotification({
    buyerId: contract.buyerId,
    templateKey: 'notif.lateHoldRefunded',
    params: { amount: formatGhs(payment.amount) },
    contractId: contract.id,
    lotId: contract.lotId,
  });
  return true;
}

/** Poll one reference immediately — what a MoMo callback triggers (D-009). */
export async function pollPaymentByReference(referenceId: string): Promise<void> {
  const payment = (await db.select().from(payments).where(eq(payments.providerRef, referenceId)))[0];
  if (!payment || payment.status !== 'pending') return;
  await pollPaymentsOnce();
}

/**
 * Either side accepts the other's proposal in an offer thread (Phase 1): the
 * order is created and the buyer's payment hold starts, exactly as accepting
 * a system offer always has.
 *
 * A farmer's yes to a part of a combined order is not a sale: `contract` is null
 * and nothing is charged until the buyer confirms the whole order.
 */
export async function acceptOfferThread(
  offerId: string,
  party: Party,
  actorId: string,
  channel: Channel = 'web',
  opts: { toldCombined?: boolean } = {},
): Promise<{ offer: Offer; contract: Contract | null }> {
  if (party === 'farmer' && (await combinedOf(await getOffer(offerId)))) {
    return { offer: await agreeCombinedPart(offerId, actorId, channel, opts), contract: null };
  }
  const { offer, contractId } = await acceptProposal(offerId, party, actorId, channel);
  await initiateHold(contractId);
  return { offer, contract: await getContractRow(contractId) };
}

/** Farmer accepts on USSD → the state transition and the funding hold, together. */
export async function acceptOfferAndHold(contractId: string, farmerId: string): Promise<Contract> {
  const contract = await acceptOffer(contractId, farmerId);
  await initiateHold(contractId);
  return contract;
}

const PICKUP_GRACE_MS = 24 * 60 * 60 * 1000; // one day beyond the delivery window

/**
 * Refund funded contracts whose pickup never happened — the delivery window
 * plus a day of grace has passed with no pickup confirmation. Sweep-driven.
 * Lands CANCELLED_REFUNDED, which also counts against the farmer's history.
 */
export async function refundMissedPickups(now = Date.now()): Promise<number> {
  const held = (await db.select().from(contracts).where(eq(contracts.state, 'FUNDS_HELD')));
  // Defensive (D-025): goods already on a truck are not a missed pickup, even
  // if the contract's own pickup confirmation hasn't landed yet.
  const inTransit = await contractsWithGoodsInTransit();
  let refunded = 0;
  for (const contract of held) {
    if (inTransit.has(contract.id)) continue;
    const demand = (await db.select().from(demands).where(eq(demands.id, contract.demandId)))[0];
    // A combined order: nobody could collect while a part was unpaid, so that is no miss of
    // this farmer's, and the day of grace counts from when the last payment was settled.
    const combined = demand ? await combinedPayments(demand.id) : null;
    if (combined?.unpaid) continue;
    // Nor can anyone collect before the money is held: money that came after the window closed
    // gets its day of grace from when it came, not a refund (and a mark against the farmer) at once.
    if (demand && now > Math.max(demand.windowEnd, contract.fundedAt ?? 0, combined?.settledAt ?? 0) + PICKUP_GRACE_MS) {
      await refundHold(contract.id, { reason: 'pickup_window_missed' });
      refunded += 1;
    }
  }
  return refunded;
}

/**
 * Sweep: farmer payouts that failed are sent again (Phase 3 — advances at
 * pickup, balances on receipt), and so are drivers' fees. Kept under its old
 * name for the sweep job. One failing does not stop the other.
 */
export async function releaseDuePayments(): Promise<number> {
  const items = eachOnItsOwn();
  const farmers = (await items.run(() => retryFarmerPayouts())) ?? 0;
  const drivers = (await items.run(() => retryDriverPayouts())) ?? 0;
  items.done();
  return farmers + drivers;
}
