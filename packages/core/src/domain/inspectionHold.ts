import { and, eq, inArray } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import { inspections, inspectors, type Contract, type Inspection } from '../db/schema';
import { DomainError } from './errors';
import { queueSms } from './notifications';

/** The request on an order that is still waiting for its finding, if any. */
export async function openInspection(contractId: string): Promise<Inspection | undefined> {
  return (
    await db
      .select()
      .from(inspections)
      .where(and(eq(inspections.contractId, contractId), inArray(inspections.status, ['requested', 'assigned'])))
  )[0];
}

/**
 * Whether the AI grade has to wait, and until when. It does when F2M has sent an inspector, or
 * when the farmer appealed a disputed grade to one, and only until that is due. A buyer's
 * request alone never delays the farmer's advance.
 */
export async function inspectionAhead(contract: Contract, now = Date.now()): Promise<(Inspection & { until: number }) | undefined> {
  return inspectionAheadFrom(contract, await openInspection(contract.id), now);
}

/** openInspection for many orders in one query, by order id (an order with none is left out). */
export async function openInspectionsFor(contractIds: string[]): Promise<Map<string, Inspection>> {
  const out = new Map<string, Inspection>();
  const unique = [...new Set(contractIds)];
  if (unique.length === 0) return out;
  const rows = await db
    .select()
    .from(inspections)
    .where(and(inArray(inspections.contractId, unique), inArray(inspections.status, ['requested', 'assigned'])));
  for (const r of rows) if (!out.has(r.contractId)) out.set(r.contractId, r);
  return out;
}

/** inspectionAhead, from the order's open inspection (openInspection). */
export function inspectionAheadFrom(contract: Pick<Contract, 'state'>, open: Inspection | undefined, now = Date.now()): (Inspection & { until: number }) | undefined {
  if (!open) return undefined;
  const sent = open.status === 'assigned' && now <= open.dueAt ? open.dueAt : null;
  const appeal = contract.state === 'DISPUTED' && open.appealDueAt !== null && now <= open.appealDueAt ? open.appealDueAt : null;
  const until = Math.max(sent ?? 0, appeal ?? 0);
  return until ? { ...open, until } : undefined;
}

/** Record the farmer's appeal against a disputed grade: once per order, so it cannot be restarted to delay for ever. */
export async function startAppeal(inspection: Pick<Inspection, 'id' | 'contractId'>): Promise<boolean> {
  const rows = await db.select({ appealDueAt: inspections.appealDueAt }).from(inspections).where(eq(inspections.contractId, inspection.contractId));
  if (rows.some((r) => r.appealDueAt !== null)) return false;
  await db.update(inspections).set({ appealDueAt: Date.now() + config.INSPECTION_DUE_HOURS * 60 * 60 * 1000 }).where(eq(inspections.id, inspection.id));
  return true;
}

/** Pickup has happened: an inspector already sent gets the full time from now, not from when they were sent. */
export async function restartInspectionClock(contractId: string): Promise<void> {
  await db
    .update(inspections)
    .set({ dueAt: Date.now() + config.INSPECTION_DUE_HOURS * 60 * 60 * 1000 })
    .where(and(eq(inspections.contractId, contractId), eq(inspections.status, 'assigned')));
}

export async function assertNoInspectionAhead(contract: Contract): Promise<void> {
  if (await inspectionAhead(contract)) {
    throw new DomainError('An independent inspector is due to grade this order. Their finding will be the grade.', 'INSPECTION_PENDING', 409);
  }
}

/** Tell the inspector who was expected that they need not go. */
export async function standDown(inspection: Pick<Inspection, 'inspectorId' | 'contractId'>): Promise<void> {
  if (!inspection.inspectorId) return;
  const who = (await db.select().from(inspectors).where(eq(inspectors.id, inspection.inspectorId)))[0];
  if (who) await queueSms({ phone: who.phone, locale: 'en', templateKey: 'sms.inspectorStandDown', params: {}, contractId: inspection.contractId });
}

/**
 * The order is over (received, settled or cancelled): nothing is left to inspect, so an open
 * request closes with it and the inspector no longer sees anyone's number.
 */
export async function closeInspections(contractId: string): Promise<void> {
  const closed = await db
    .update(inspections)
    .set({ status: 'cancelled', cancelReason: 'The order closed before the inspection' })
    .where(and(eq(inspections.contractId, contractId), inArray(inspections.status, ['requested', 'assigned'])))
    .returning();
  for (const inspection of closed) await standDown(inspection);
}
