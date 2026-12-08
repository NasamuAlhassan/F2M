import { and, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { deliveryJobs, type DeliveryJob, type DeliveryJobState, type LotEventType } from '../db/schema';
import { DomainError, notFound } from '../domain/errors';
import { appendLotEvent, type DbLike } from '../domain/trace';

export interface JobActor {
  type: 'driver' | 'buyer' | 'system';
  id?: string;
}

/** Allowed transitions and who may drive them. */
const TRANSITIONS: Record<string, { actors: Array<JobActor['type']> }> = {
  'REQUESTED>ASSIGNED': { actors: ['driver'] }, // accept a live dispatch offer
  'REQUESTED>NO_DRIVER': { actors: ['system'] }, // candidates exhausted
  'REQUESTED>CANCELLED': { actors: ['buyer', 'system'] },
  'NO_DRIVER>REQUESTED': { actors: ['buyer'] }, // retry dispatch
  'NO_DRIVER>CANCELLED': { actors: ['buyer', 'system'] },
  'ASSIGNED>FUNDS_HELD': { actors: ['system'] }, // fee collection confirmed
  'ASSIGNED>FUNDING_FAILED': { actors: ['system'] },
  'ASSIGNED>CANCELLED': { actors: ['system'] }, // the order died while the fee was still coming
  // The driver gave the job back, or never came: it goes out again, the fee still held for it.
  'FUNDS_HELD>REQUESTED': { actors: ['driver', 'system'] },
  // A fee held for a job that found no replacement driver goes back.
  'REQUESTED>CANCELLED_REFUNDED': { actors: ['system'] },
  'NO_DRIVER>CANCELLED_REFUNDED': { actors: ['system'] },
  'FUNDING_FAILED>ASSIGNED': { actors: ['system'] }, // one retry, fresh reference
  'FUNDING_FAILED>CANCELLED': { actors: ['system'] },
  'FUNDS_HELD>PICKED_UP': { actors: ['driver'] },
  'FUNDS_HELD>CANCELLED_REFUNDED': { actors: ['system'] }, // produce contract died
  'PICKED_UP>DELIVERED': { actors: ['buyer'] }, // receipt verification — the release trigger
  // Phase 3: the driver says they are at the destination; the buyer's receipt
  // (or the order's 24 h clock) then makes it delivered and pays the driver.
  'PICKED_UP>ARRIVED': { actors: ['driver'] },
  'ARRIVED>DELIVERED': { actors: ['buyer', 'system'] },
  'DELIVERED>PAID': { actors: ['system'] }, // disbursement confirmed
};

const EVENT_FOR_STATE: Record<DeliveryJobState, LotEventType | null> = {
  REQUESTED: 'TRANSPORT_REQUESTED', // appended at creation, not via transition
  ASSIGNED: 'DRIVER_ASSIGNED',
  NO_DRIVER: 'TRANSPORT_CANCELLED',
  FUNDING_FAILED: null, // noisy — the retry/cancel outcome is what matters
  FUNDS_HELD: 'TRANSPORT_FUNDED',
  PICKED_UP: 'IN_TRANSIT',
  ARRIVED: 'DRIVER_ARRIVED',
  DELIVERED: 'TRANSPORT_DELIVERED',
  PAID: 'DRIVER_PAID',
  CANCELLED: 'TRANSPORT_CANCELLED',
  CANCELLED_REFUNDED: 'TRANSPORT_CANCELLED',
};

const TERMINAL_STATES: DeliveryJobState[] = ['PAID', 'CANCELLED', 'CANCELLED_REFUNDED', 'NO_DRIVER'];

export interface JobTransitionExtra {
  /** Set on REQUESTED>ASSIGNED — the accepting driver. */
  driverId?: string;
  payload?: Record<string, unknown>;
  /** Move only if the job is still like this: for sweeps and refunds acting on a row read earlier. */
  only?: { state: DeliveryJobState; driverId?: string | null };
  /** Extra work (offer rows, ledger postings) that must commit atomically. */
  also?: (tx: DbLike, job: DeliveryJob) => void | Promise<void>;
}

/**
 * Guarded delivery-job transition — the job update, its side effects, and the
 * lot trace event commit in ONE transaction (same shape as transitionContract).
 */
export async function transitionJob(
  jobId: string,
  to: DeliveryJobState,
  actor: JobActor,
  extra: JobTransitionExtra = {},
): Promise<DeliveryJob> {
  return db.transaction(async (tx) => {
    const job = (await tx.select().from(deliveryJobs).where(eq(deliveryJobs.id, jobId)))[0];
    if (!job) throw notFound('delivery job');
    if (extra.only && (job.state !== extra.only.state || (extra.only.driverId !== undefined && job.driverId !== extra.only.driverId))) {
      throw new DomainError(`Cannot move job to ${to}: it has just changed`, 'STATE_CHANGED', 409);
    }

    const rule = TRANSITIONS[`${job.state}>${to}`];
    if (!rule) {
      throw new DomainError(`Cannot move job from ${job.state} to ${to}`, 'INVALID_TRANSITION', 409);
    }
    if (!rule.actors.includes(actor.type)) {
      throw new DomainError(`${actor.type} may not perform this action`, 'FORBIDDEN_ACTOR', 403);
    }
    // A driver may only act on their own job — except the accept, which claims it.
    if (actor.type === 'driver' && job.driverId && actor.id !== job.driverId) {
      throw new DomainError('Not your job', 'FORBIDDEN_ACTOR', 403);
    }
    if (actor.type === 'buyer' && actor.id !== job.buyerId) {
      throw new DomainError('Not your job', 'FORBIDDEN_ACTOR', 403);
    }

    const now = Date.now();
    const updates: Partial<typeof deliveryJobs.$inferInsert> = { state: to };
    if (to === 'REQUESTED') {
      updates.driverId = null;
      updates.assignedAt = null;
      updates.closedAt = null; // a search that had given up is open again
    }
    if (to === 'ASSIGNED') {
      updates.assignedAt = now;
      if (extra.driverId) updates.driverId = extra.driverId;
    }
    if (to === 'FUNDS_HELD') updates.fundedAt = now;
    if (to === 'PICKED_UP') updates.pickedUpAt = now;
    if (to === 'DELIVERED') updates.deliveredAt = now;
    if (to === 'PAID') {
      updates.paidAt = now;
      updates.closedAt = now;
    }
    if (TERMINAL_STATES.includes(to) && to !== 'PAID') updates.closedAt = now;
    // The driver's position is for the road only; it goes when the job arrives, ends or changes hands.
    if (to !== 'FUNDS_HELD' && to !== 'PICKED_UP') Object.assign(updates, { driverLat: null, driverLng: null, driverSeenAt: null, driverStoppedAt: null });

    // Moved only from the state we just checked: of two drivers accepting at the same
    // moment, or two servers settling the same fee, the second matches no row and stops.
    const updated = (await tx.update(deliveryJobs).set(updates).where(and(eq(deliveryJobs.id, jobId), eq(deliveryJobs.state, job.state))).returning())[0];
    if (!updated) throw new DomainError(`Cannot move job to ${to}: it has just changed`, 'STATE_CHANGED', 409);
    // Awaited inside the transaction: the ledger lines commit with the state change, or neither does.
    await extra.also?.(tx, updated);

    const eventType = EVENT_FOR_STATE[to];
    if (eventType && to !== 'REQUESTED') {
      await appendLotEvent(tx, {
                lotId: job.lotId,
                type: eventType,
                actorType: actor.type === 'driver' ? 'system' : actor.type, // lot_events actor enum has no driver; payload carries it
                actorId: actor.id ?? null,
                payload: {
                  jobId,
                  jobCode: job.jobCode,
                  ...(actor.type === 'driver' ? { driverActor: actor.id } : {}),
                  ...(extra.payload ?? {}),
                },
              });
    }
    return updated;
  });
}
