import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { ledgerEntries, type LedgerEntry } from '../db/schema';
import { DomainError } from './errors';
import type { DbLike } from './trace';

export interface JournalLine {
  account: string;
  debit?: number; // pesewas — exactly one of debit/credit per line
  credit?: number;
  memoKey?: string;
}

export const ACCOUNTS = {
  external: 'external:momo',
  escrow: (contractId: string) => `escrow:contract:${contractId}`,
  escrowJob: (jobId: string) => `escrow:job:${jobId}`,
  farmerPayable: (farmerId: string) => `farmer:${farmerId}:payable`,
  driverPayable: (driverId: string) => `driver:${driverId}:payable`,
  /** The fee collected with the buyer's payment, held until the order settles (refunded if it is cancelled). */
  platformFeeHeld: (contractId: string) => `fee:contract:${contractId}:held`,
  /** F2M's earned fees. */
  platformRevenue: 'f2m:revenue:fees',
  buyerRefunds: (buyerId: string) => `buyer:${buyerId}:refunds`,
};

/** Post a balanced journal. Every journal MUST sum to zero (D-010). */
export async function postJournal(tx: DbLike, contractId: string, lines: JournalLine[], jobId?: string): Promise<string> {
  const journalId = crypto.randomUUID();
  // A journal where nothing moved has nothing to record — refunding a hold of
  // zero, say. Throwing on it stranded the contract instead: runGrading commits
  // the GRADED transition in its own transaction, so a refund blowing up right
  // after left a REJECT lot no sweep would ever refund OR release. Genuinely
  // unbalanced journals below still throw.
  if (lines.every((l) => (l.debit ?? 0) === 0 && (l.credit ?? 0) === 0)) return journalId;
  let debits = 0;
  let credits = 0;
  for (const line of lines) {
    const debit = line.debit ?? 0;
    const credit = line.credit ?? 0;
    if ((debit === 0) === (credit === 0)) {
      throw new DomainError('Each journal line needs exactly one of debit/credit', 'UNBALANCED_JOURNAL', 500);
    }
    debits += debit;
    credits += credit;
  }
  if (debits !== credits || debits === 0) {
    throw new DomainError(`Journal does not balance: ${debits} != ${credits}`, 'UNBALANCED_JOURNAL', 500);
  }
  for (const line of lines) {
    (await tx.insert(ledgerEntries)
            .values({
              journalId,
              account: line.account,
              debit: line.debit ?? 0,
              credit: line.credit ?? 0,
              contractId,
              jobId: jobId ?? null,
              memoKey: line.memoKey ?? null,
            }));
  }
  return journalId;
}

export async function jobEscrowBalance(jobId: string): Promise<number> {
  return accountBalance(ACCOUNTS.escrowJob(jobId));
}

/** Credit-minus-debit balance (escrow and payable accounts are liabilities). */
export async function accountBalance(account: string): Promise<number> {
  return (await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.account, account)))
    .reduce((sum, e) => sum + e.credit - e.debit, 0);
}

export async function contractLedger(contractId: string): Promise<LedgerEntry[]> {
  return (await db.select().from(ledgerEntries).where(eq(ledgerEntries.contractId, contractId)));
}

export async function contractEscrowBalance(contractId: string): Promise<number> {
  return accountBalance(ACCOUNTS.escrow(contractId));
}

/** Test invariant helper: every journal in the book sums to zero. */
export async function allJournalsBalanced(): Promise<boolean> {
  const byJournal = new Map<string, number>();
  for (const e of (await db.select().from(ledgerEntries))) {
    byJournal.set(e.journalId, (byJournal.get(e.journalId) ?? 0) + e.debit - e.credit);
  }
  return [...byJournal.values()].every((v) => v === 0);
}
