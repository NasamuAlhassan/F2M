import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client';
import { deliveryJobs, drivers, driverStrikes, type DriverStrike } from '../db/schema';
import { DomainError, notFound } from './errors';

/**
 * What it costs a driver to leave a job they accepted. There is no money to take, so the cost is
 * work: enough points inside a month and no new jobs are offered for a week. Saying "I cannot make
 * it" costs half what silently not turning up does.
 */
export const STRIKE_POINTS: Record<DriverStrike['kind'], number> = { dropped: 1, no_show: 2 };
export const STRIKE_LIMIT = 2;
const DAY = 24 * 60 * 60 * 1000;
export const STRIKE_WINDOW_MS = 30 * DAY;
export const PAUSE_MS = 7 * DAY;

/** Until when each of these drivers gets no new jobs. A driver who is not paused is not in the map. */
export async function pausedDrivers(driverIds?: string[], now = Date.now()): Promise<Map<string, number>> {
  const paused = new Map<string, number>();
  if (driverIds && driverIds.length === 0) return paused;
  const rows = await db
    .select()
    .from(driverStrikes)
    .where(
      and(
        isNull(driverStrikes.waivedAt),
        // A pause can still be running from a strike whose points built up a window before it.
        gt(driverStrikes.createdAt, now - STRIKE_WINDOW_MS - PAUSE_MS),
        driverIds ? inArray(driverStrikes.driverId, driverIds) : undefined,
      ),
    )
    .orderBy(driverStrikes.createdAt);
  const history = new Map<string, DriverStrike[]>();
  for (const r of rows) history.set(r.driverId, [...(history.get(r.driverId) ?? []), r]);
  for (const [driverId, strikes] of history) {
    for (const s of strikes) {
      const points = strikes
        .filter((o) => o.createdAt <= s.createdAt && o.createdAt > s.createdAt - STRIKE_WINDOW_MS)
        .reduce((sum, o) => sum + STRIKE_POINTS[o.kind], 0);
      const until = s.createdAt + PAUSE_MS;
      if (points >= STRIKE_LIMIT && until > now) paused.set(driverId, Math.max(until, paused.get(driverId) ?? 0));
    }
  }
  return paused;
}

export async function pausedUntil(driverId: string, now = Date.now()): Promise<number | null> {
  return (await pausedDrivers([driverId], now)).get(driverId) ?? null;
}

/** The latest strikes, for a reviewer: who, which job, and whether it was forgiven. */
export async function listDriverStrikes(limit = 100) {
  return db
    .select({
      id: driverStrikes.id,
      kind: driverStrikes.kind,
      createdAt: driverStrikes.createdAt,
      waivedAt: driverStrikes.waivedAt,
      waivedBy: driverStrikes.waivedBy,
      driverId: driverStrikes.driverId,
      driverName: drivers.name,
      driverPhone: drivers.phone,
      jobCode: deliveryJobs.jobCode,
      contractId: deliveryJobs.contractId,
    })
    .from(driverStrikes)
    .innerJoin(drivers, eq(drivers.id, driverStrikes.driverId))
    .innerJoin(deliveryJobs, eq(deliveryJobs.id, driverStrikes.jobId))
    .orderBy(desc(driverStrikes.createdAt))
    .limit(limit);
}

/** A reviewer forgives one: the lorry broke down, or it was the farmer who was not there. */
export async function waiveStrike(strikeId: string, reviewer: string): Promise<void> {
  const done = await db
    .update(driverStrikes)
    .set({ waivedAt: Date.now(), waivedBy: reviewer })
    .where(and(eq(driverStrikes.id, strikeId), isNull(driverStrikes.waivedAt)))
    .returning({ id: driverStrikes.id });
  if (done.length > 0) return;
  if (!(await db.select({ id: driverStrikes.id }).from(driverStrikes).where(eq(driverStrikes.id, strikeId)))[0]) throw notFound('strike');
  throw new DomainError('That one was already forgiven', 'ALREADY_WAIVED', 409);
}
