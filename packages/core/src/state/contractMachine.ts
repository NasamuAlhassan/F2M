import { and, eq, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/client';
import {
  contracts,
  demands,
  lots,
  matches,
  type Contract,
  type ContractState,
  type LotEventType,
} from '../db/schema';
import { closeInspections, restartInspectionClock } from '../domain/inspectionHold';
import { DomainError, notFound } from '../domain/errors';
import { appendLotEvent, type DbLike } from '../domain/trace';

export interface Actor {
  type: 'farmer' | 'buyer' | 'system';
  id?: string;
}

/** Allowed transitions and who may drive them. */
const TRANSITIONS: Record<string, { actors: Array<Actor['type']> }> = {
  'OFFERED>ACCEPTED': { actors: ['farmer'] },
  'OFFERED>DECLINED': { actors: ['farmer'] },
  'OFFERED>EXPIRED': { actors: ['system'] },
  'ACCEPTED>FUNDS_HELD': { actors: ['system'] },
  'ACCEPTED>FUNDING_FAILED': { actors: ['system'] },
  'FUNDING_FAILED>ACCEPTED': { actors: ['system'] }, // retry with a fresh reference
  'FUNDING_FAILED>CANCELLED': { actors: ['system'] },
  'FUNDS_HELD>PICKUP_CONFIRMED': { actors: ['farmer', 'buyer', 'system'] }, // system = driver pickup via logistics (D-025)
  'FUNDS_HELD>CANCELLED_REFUNDED': { actors: ['system'] }, // pickup window missed
  'PICKUP_CONFIRMED>GRADED': { actors: ['system'] },
  'GRADED>DISPUTED': { actors: ['farmer'] },
  'DISPUTED>GRADED': { actors: ['system'] }, // re-grade, final
  'DISPUTED>CANCELLED_REFUNDED': { actors: ['system'] },
  'GRADED>CANCELLED_REFUNDED': { actors: ['system'] }, // grade REJECT
  // Phase 3 (docs/PHASE3.md): the produce arrives, the buyer receives it or
  // reports a problem, and the farmer's balance settles the order.
  'GRADED>DELIVERED': { actors: ['system'] }, // driver arrived, or no transport job
  'DELIVERED>RECEIVED': { actors: ['buyer', 'system'] }, // buyer confirms, or the 24 h clock
  'DELIVERED>CLAIMED': { actors: ['buyer'] },
  'CLAIMED>RECEIVED': { actors: ['system'] }, // farmer accepted, or F2M decided
  'RECEIVED>SETTLED': { actors: ['system'] }, // the farmer's last payout landed
};

const EVENT_FOR_STATE: Record<ContractState, LotEventType | null> = {
  OFFERED: 'CONTRACT_OFFERED',
  ACCEPTED: 'CONTRACT_ACCEPTED',
  DECLINED: 'CONTRACT_DECLINED',
  EXPIRED: 'OFFER_EXPIRED',
  FUNDING_FAILED: 'FUNDING_FAILED',
  CANCELLED: 'CANCELLED',
  FUNDS_HELD: 'FUNDS_HELD',
  PICKUP_CONFIRMED: 'PICKUP_CONFIRMED',
  GRADED: 'GRADED',
  DISPUTED: 'DISPUTE_OPENED',
  DELIVERED: 'DELIVERED',
  CLAIMED: 'CLAIM_RAISED',
  RECEIVED: 'RECEIPT_CONFIRMED',
  CANCELLED_REFUNDED: 'REFUNDED',
  SETTLED: 'SETTLED',
};

const TERMINAL_RELEASING_STATES: ContractState[] = ['DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED'];

export interface TransitionExtra {
  finalGrade?: string;
  finalAmount?: number;
  declineReasonKey?: string;
  disputeNote?: string;
  /** DELIVERED: when the buyer's silence becomes a receipt. */
  receiptDueAt?: number;
  /** RECEIVED from a claim: the deduction agreed or decided. */
  deductionAmount?: number;
  /**
   * A move to DECLINED, EXPIRED, CANCELLED or CANCELLED_REFUNDED records who ended the order: by default the actor
   * making the move ('system' for a timer or the grader). A caller that knows better says so here; one that is
   * unsure passes nothing. Risk checks read it (domain/risk); it never changes what happens to the order.
   */
  endedBy?: Contract['endedBy'];
  /** ...and why, as a short code (contracts.endReasonKey). */
  endReason?: string;
  payload?: Record<string, unknown>;
  /** Extra work (e.g. ledger postings) that must commit atomically with the transition. */
  also?: (tx: DbLike, contract: Contract) => void | Promise<void>;
}

/**
 * Why an order ended when the caller said nothing: what the move itself tells. A pickup that never happened, a
 * grade of REJECT and a re-grade that came back REJECT all arrive as CANCELLED_REFUNDED, so callers name those.
 */
function defaultEndReason(from: ContractState, to: ContractState): string | null {
  if (to === 'DECLINED') return 'offer_declined';
  if (to === 'EXPIRED') return 'offer_expired';
  if (to === 'CANCELLED' && from === 'FUNDING_FAILED') return 'funding_failed';
  return null;
}

/**
 * For a confirmed combined order (domain/combined.ts): whether any part is still unpaid, so
 * that nothing can be collected, and when the last part's payment was settled one way or the
 * other, which is when the paid farmers and their drivers became free to act. Null for any
 * other order.
 */
export async function combinedPayments(demandId: string): Promise<{ unpaid: boolean; settledAt: number } | null> {
  const confirmedAt = (await db.select({ at: demands.combinedConfirmedAt }).from(demands).where(eq(demands.id, demandId)))[0]?.at;
  if (!confirmedAt) return null;
  const parts = await db
    .select({ state: contracts.state, fundedAt: contracts.fundedAt, closedAt: contracts.closedAt })
    .from(contracts)
    .where(eq(contracts.demandId, demandId));
  return {
    unpaid: parts.some((p) => p.state === 'ACCEPTED' || p.state === 'FUNDING_FAILED'),
    settledAt: Math.max(confirmedAt, ...parts.map((p) => p.fundedAt ?? (p.state === 'CANCELLED' ? (p.closedAt ?? 0) : 0))),
  };
}

/**
 * Apply a guarded contract state transition. The contract update, lot/demand
 * side effects, and the trace event all commit in ONE transaction.
 */
export async function transitionContract(
  contractId: string,
  to: ContractState,
  actor: Actor,
  extra: TransitionExtra = {},
): Promise<Contract> {
  return db.transaction(async (tx) => {
    const contract = (await tx.select().from(contracts).where(eq(contracts.id, contractId)))[0];
    if (!contract) throw notFound('contract');

    const rule = TRANSITIONS[`${contract.state}>${to}`];
    if (!rule) {
      throw new DomainError(`Cannot move contract from ${contract.state} to ${to}`, 'INVALID_TRANSITION', 409);
    }
    if (!rule.actors.includes(actor.type)) {
      throw new DomainError(`${actor.type} may not perform this action`, 'FORBIDDEN_ACTOR', 403);
    }
    // A farmer/buyer may only act on their own contract.
    if (actor.type === 'farmer' && actor.id !== contract.farmerId) {
      throw new DomainError('Not your contract', 'FORBIDDEN_ACTOR', 403);
    }
    if (actor.type === 'buyer' && actor.id !== contract.buyerId) {
      throw new DomainError('Not your contract', 'FORBIDDEN_ACTOR', 403);
    }

    // Combined order: nothing is handed over while another part's payment is unsettled, because
    // a payment that fails can still cancel the whole of it (domain/combined.ts). The request is
    // held first, so a part being given up right now finishes before this looks.
    if (to === 'PICKUP_CONFIRMED') {
      await tx.select({ id: demands.id }).from(demands).where(eq(demands.id, contract.demandId)).for('update');
      if ((await combinedPayments(contract.demandId))?.unpaid) {
        throw new DomainError('The buyer has not yet paid for every part of this combined order', 'COMBINED_NOT_PAID', 409);
      }
    }

    const now = Date.now();
    const updates: Partial<typeof contracts.$inferInsert> = { state: to };
    if (to === 'ACCEPTED' && !contract.acceptedAt) updates.acceptedAt = now;
    if (to === 'FUNDS_HELD') updates.fundedAt = now;
    if (to === 'PICKUP_CONFIRMED') updates.pickupConfirmedAt = now;
    if (to === 'GRADED') {
      updates.gradedAt = now;
      if (extra.finalGrade !== undefined) updates.finalGrade = extra.finalGrade;
      if (extra.finalAmount !== undefined) updates.finalAmount = extra.finalAmount;
    }
    if (to === 'DELIVERED') {
      updates.deliveredAt = now;
      if (extra.receiptDueAt !== undefined) updates.receiptDueAt = extra.receiptDueAt;
    }
    if (to === 'RECEIVED') {
      updates.receivedAt = now;
      if (extra.deductionAmount !== undefined) updates.deductionAmount = extra.deductionAmount;
    }
    if (to === 'SETTLED') {
      updates.settledAt = now;
      updates.closedAt = now;
    }
    if (TERMINAL_RELEASING_STATES.includes(to)) {
      updates.closedAt = now;
      updates.endedBy = extra.endedBy ?? actor.type;
      updates.endReasonKey = extra.endReason ?? defaultEndReason(contract.state, to);
    }
    if (extra.declineReasonKey) updates.declineReasonKey = extra.declineReasonKey;
    if (extra.disputeNote) updates.disputeNote = extra.disputeNote;

    // Moved only from the state we just checked. Two servers making the same move at the same
    // moment (the buyer's "received" and the 24 h clock, say) both pass the rule above; the
    // second one's update matches no row, and it stops here instead of paying out twice.
    const updated = (await tx.update(contracts).set(updates).where(and(eq(contracts.id, contractId), eq(contracts.state, contract.state))).returning())[0];
    if (!updated) throw new DomainError(`Cannot move contract to ${to}: it has just changed`, 'STATE_CHANGED', 409);

    await applySideEffects(tx, updated, to);
    // Awaited inside the transaction: the ledger lines commit with the state change, or neither does.
    await extra.also?.(tx, updated);

    const eventType = EVENT_FOR_STATE[to];
    if (eventType) {
      await appendLotEvent(tx, {
                lotId: contract.lotId,
                type: eventType,
                actorType: actor.type,
                actorId: actor.id ?? null,
                payload: {
                  contractId,
                  ...(extra.finalGrade ? { grade: extra.finalGrade } : {}),
                  ...(extra.finalAmount !== undefined ? { finalAmount: extra.finalAmount } : {}),
                  ...(extra.payload ?? {}),
                },
              });
    }
    return updated;
  });
}

/** Lot/demand/match bookkeeping that must ride in the same transaction. */
async function applySideEffects(tx: DbLike, contract: Contract, to: ContractState): Promise<void> {
  const setMatch = async (status: 'accepted' | 'declined' | 'expired') =>
    (await tx.update(matches).set({ status }).where(eq(matches.id, contract.matchId)));

  // A listing with bags still unsold stays on the market (Phase 1); its status
  // follows an order only once nothing is left on it.
  const lotIsEmpty = async () => ((await tx.select().from(lots).where(eq(lots.id, contract.lotId)))[0]?.remainingKg ?? 0) <= 1e-9;

  if (to === 'ACCEPTED') {
    await setMatch('accepted');
    if (await lotIsEmpty()) (await tx.update(lots).set({ status: 'contracted' }).where(eq(lots.id, contract.lotId)));
  }

  // `db` joins the ambient transaction, so these close with the state change.
  if (to === 'RECEIVED' || to === 'SETTLED' || to === 'CANCELLED' || to === 'CANCELLED_REFUNDED') await closeInspections(contract.id);
  if (to === 'PICKUP_CONFIRMED') await restartInspectionClock(contract.id);

  if (to === 'DECLINED' || to === 'EXPIRED' || to === 'CANCELLED' || to === 'CANCELLED_REFUNDED') {
    // Release the reservation taken at offer time, on both sides — the produce
    // still exists (declined/expired/rejected) and the buyer still needs the kg.
    await setMatch(to === 'DECLINED' ? 'declined' : 'expired');
    // A listing the farmer removed, sold elsewhere or let lapse stays off the market. One
    // statement, so a sale being made from the same listing at this moment is not written over.
    (await tx.update(lots)
              .set({
                remainingKg: sql`least(${lots.quantityKg}, ${lots.remainingKg} + ${contract.quantityKg})`,
                status: 'registered',
              })
              .where(and(eq(lots.id, contract.lotId), notInArray(lots.status, ['withdrawn', 'sold', 'expired']))));
    const demand = (await tx.select().from(demands).where(eq(demands.id, contract.demandId)))[0];
    if (demand?.origin === 'deal') {
      // The record behind a negotiated order is not a request: it never reopens.
      (await tx.update(demands).set({ status: 'cancelled' }).where(eq(demands.id, demand.id)));
    } else if (demand && demand.status !== 'expired' && demand.status !== 'cancelled' && !demand.combinedConfirmedAt) {
      const remaining = Math.min(demand.quantityKg, demand.remainingKg + contract.quantityKg);
      (await tx.update(demands)
                .set({ remainingKg: remaining, status: remaining >= demand.quantityKg ? 'open' : 'partially_matched' })
                .where(eq(demands.id, demand.id)));
    }
  }

  if (to === 'GRADED' && await lotIsEmpty()) {
    (await tx.update(lots).set({ status: 'graded' }).where(eq(lots.id, contract.lotId)));
  }
  if (to === 'SETTLED') {
    if (await lotIsEmpty()) (await tx.update(lots).set({ status: 'settled' }).where(eq(lots.id, contract.lotId)));
    const demand = (await tx.select().from(demands).where(eq(demands.id, contract.demandId)))[0];
    if (demand && demand.remainingKg <= 0) {
      (await tx.update(demands).set({ status: 'fulfilled' }).where(eq(demands.id, demand.id)));
    }
  }
}
