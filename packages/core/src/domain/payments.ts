import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client';
import { DomainError } from './errors';
import type { DbLike } from './trace';
import { contracts, payments, type Payment } from '../db/schema';

// Payment orchestration (hold/release + ledger) arrives in M4; these queries serve every surface.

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
