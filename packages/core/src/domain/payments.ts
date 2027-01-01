import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { DomainError } from './errors';
import type { DbLike } from './trace';
import { contracts, payments, type Payment } from '../db/schema';

// Payment orchestration (hold/release + ledger) arrives in M4; these queries serve every surface.

/**
 * Everything that has landed on this farmer's phone, pesewas: every successful payout on her orders, however
 * many. (The payout list is capped; a total read from it would stop counting at the cap.) Driver fees on the
 * same orders and the buyer's held money are not hers and are left out.
 */
export async function farmerEarnings(farmerId: string): Promise<number> {
  const row = (await db
      .select({ total: sql<string | number | null>`coalesce(sum(${payments.amount}), 0)` })
      .from(payments)
      .innerJoin(contracts, eq(contracts.id, payments.contractId))
      .where(and(eq(contracts.farmerId, farmerId), eq(payments.direction, 'disbursement'), eq(payments.status, 'successful'), isNull(payments.jobId))))[0];
  return Number(row?.total ?? 0);
}

export async function listPaymentsForFarmer(farmerId: string, limit = 3): Promise<Payment[]> {
  const farmerContracts = (await db
      .select({ id: contracts.id })
      .from(contracts)
      .where(eq(contracts.farmerId, farmerId)));
  if (farmerContracts.length === 0) return [];
  return (await db
      .select()
      .from(payments)
      .where(
        inArray(
          payments.contractId,
          farmerContracts.map((c) => c.id),
        ),
      )
      .orderBy(desc(payments.createdAt)))
    // Exclude jobId payments — driver payouts share the contractId but are not the farmer's money.
    .filter((p) => p.direction === 'disbursement' && p.jobId === null)
    .slice(0, limit);
}

export async function listPaymentsForContract(contractId: string): Promise<Payment[]> {
  return (await db.select().from(payments).where(eq(payments.contractId, contractId)).orderBy(desc(payments.createdAt)));
}

/**
 * Settle a payment, once. Returns a function to call INSIDE the transaction
 * that writes what the outcome means (the order's new state, the ledger lines):
 * the payment's status then commits with them or not at all. If that work
 * fails, the payment is still pending and the next poll tries again; if
 * another server already settled it, this throws PAYMENT_TAKEN and the whole
 * transaction (ledger lines included) is undone. Either way the ledger is
 * posted exactly once per payment.
 */
export type PaymentClaim = (tx: DbLike) => Promise<void>;

export function paymentClaim(paymentId: string, status: 'successful' | 'failed', raw: unknown, now = Date.now()): PaymentClaim {
  return async (tx) => {
    const rows = await tx
      .update(payments)
      .set({ status, raw: JSON.stringify(raw ?? null), updatedAt: now })
      .where(and(eq(payments.id, paymentId), eq(payments.status, 'pending')))
      .returning({ id: payments.id });
    if (rows.length === 0) throw new DomainError('This payment has already been settled', 'PAYMENT_TAKEN', 409);
  };
}

/**
 * Money is sent on the manual rail only for money that came in on it. After a switch from the
 * mock rail, an order the mock funded would otherwise put a real "send GHS X" task in front
 * of a reviewer for money that was never collected. `jobId` null is the order's own hold; a
 * job id is that job's transport fee. The mock rail moves no money, so it is always allowed.
 * A refusal is logged and the payout skipped: the order waits for a person, while the
 * receipt or grade that led here still stands.
 */
export async function collectedOn(rail: string, contractId: string, jobId: string | null, tx: DbLike = db): Promise<boolean> {
  if (rail === 'mock') return true;
  const held = (await tx
    .select({ provider: payments.provider })
    .from(payments)
    .where(and(
      eq(payments.contractId, contractId),
      eq(payments.direction, 'collection'),
      eq(payments.status, 'successful'),
      jobId ? eq(payments.jobId, jobId) : isNull(payments.jobId),
    )));
  if (held.some((p) => p.provider === rail)) return true;
  console.error(`[payouts] ${jobId ? `job ${jobId}` : `order ${contractId}`}: not collected on the ${rail} rail, so no payout is sent`);
  return false;
}
