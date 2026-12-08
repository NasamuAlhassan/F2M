import { and, eq, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import { db } from '../db/client';
import { contracts, deliveryJobs, demands, drivers, lots, type DeliveryJob, type DeliveryJobState } from '../db/schema';
import { DomainError, notFound } from './errors';
import { haversineKm, type GeoPoint } from './geo';
import { getCommodityById } from './registries';

/**
 * Where the driver is, for the two people waiting on the truck (D-066). Only the latest
 * point is kept, only while the job is under way, and the driver turns it on and can turn
 * it off. The job machine clears it when the job moves past the road.
 */
export const TRACKED_STATES: DeliveryJobState[] = ['FUNDS_HELD', 'PICKED_UP'];

/** An older point says little about where the truck is now. */
export const TRACKING_STALE_MS = 6 * 60 * 60 * 1000;

/** What the buyer and farmer are told: where the driver is (for the map), how far, and how fresh. */
export interface Tracking extends GeoPoint {
  at: number;
  towards: 'pickup' | 'dropoff';
  /** Straight-line kilometres to that point, or null when nobody has pinned it (only the region is known). */
  distanceKm: number | null;
}

/**
 * `start`: the driver has just switched sharing on. Without it a position is refused once they
 * have switched it off, so a page left open elsewhere cannot turn it back on.
 */
export async function shareDriverLocation(jobId: string, driverId: string, point: GeoPoint, opts: { start?: boolean } = {}): Promise<void> {
  const mine = and(eq(deliveryJobs.id, jobId), eq(deliveryJobs.driverId, driverId), inArray(deliveryJobs.state, TRACKED_STATES));
  const moved = await db
    .update(deliveryJobs)
    .set({ driverLat: point.lat, driverLng: point.lng, driverSeenAt: Date.now(), driverStoppedAt: null })
    .where(opts.start ? mine : and(mine, isNull(deliveryJobs.driverStoppedAt)))
    .returning({ id: deliveryJobs.id });
  if (moved.length > 0) return;
  if ((await db.select({ id: deliveryJobs.id }).from(deliveryJobs).where(mine)).length > 0) {
    throw new DomainError('Sharing is off. Switch it on again to share your location', 'SHARING_OFF', 409);
  }
  throw new DomainError('You can share your location only on your own job, once the fee is held and until you arrive', 'NOT_TRACKABLE', 409);
}

/** The position goes at once; that the driver chose to stop is kept until the trip ends. */
export async function stopSharingLocation(jobId: string, driverId: string): Promise<void> {
  const mine = and(eq(deliveryJobs.id, jobId), eq(deliveryJobs.driverId, driverId));
  // Only something that was on can be turned off.
  await db
    .update(deliveryJobs)
    .set({ driverStoppedAt: Date.now() })
    .where(and(mine, isNotNull(deliveryJobs.driverSeenAt), inArray(deliveryJobs.state, TRACKED_STATES)));
  await db.update(deliveryJobs).set({ driverLat: null, driverLng: null, driverSeenAt: null }).where(mine);
}

/** A phone that closed never says stop, so old positions are deleted, not only hidden. */
export async function forgetStaleLocations(now = Date.now()): Promise<void> {
  await db
    .update(deliveryJobs)
    .set({ driverLat: null, driverLng: null, driverSeenAt: null })
    .where(lt(deliveryJobs.driverSeenAt, now - TRACKING_STALE_MS));
}

export async function driverTracking(job: DeliveryJob, now = Date.now()): Promise<Tracking | null> {
  if (!TRACKED_STATES.includes(job.state) || job.driverLat === null || job.driverLng === null || job.driverSeenAt === null) return null;
  if (now - job.driverSeenAt > TRACKING_STALE_MS) return null;
  const towards = job.state === 'PICKED_UP' ? 'dropoff' : 'pickup';
  const here = { lat: job.driverLat, lng: job.driverLng };
  const pinned = await pinnedSpot(job.contractId, towards === 'pickup' ? 'farmer' : 'buyer');
  return { ...here, at: job.driverSeenAt, towards, distanceKm: pinned ? Math.round(haversineKm(here, pinned) * 10) / 10 : null };
}

/** The farmer's pickup point or the buyer's delivery point, when someone has pinned one. */
export async function pinnedSpot(contractId: string, side: 'farmer' | 'buyer'): Promise<GeoPoint | null> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) return null;
  const row =
    side === 'farmer'
      ? (await db.select({ lat: lots.gpsLat, lng: lots.gpsLng }).from(lots).where(eq(lots.id, contract.lotId)))[0]
      : (await db.select({ lat: demands.gpsLat, lng: demands.gpsLng }).from(demands).where(eq(demands.id, contract.demandId)))[0];
  return row && row.lat !== null && row.lng !== null ? { lat: row.lat, lng: row.lng } : null;
}

/** What a buyer or farmer is shown of their own end: whether it is saved, and where. */
export async function ownSpot(contractId: string, side: 'farmer' | 'buyer'): Promise<{ pinned: boolean; lat: number | null; lng: number | null }> {
  const spot = await pinnedSpot(contractId, side);
  return { pinned: spot !== null, lat: spot?.lat ?? null, lng: spot?.lng ?? null };
}

/** Deliveries on the road now, for the reviewer who may need to find one. */
export async function liveTrips(now = Date.now()) {
  const jobs = await db.select().from(deliveryJobs).where(inArray(deliveryJobs.state, TRACKED_STATES));
  return Promise.all(
    jobs.map(async (job) => {
      const contract = (await db.select().from(contracts).where(eq(contracts.id, job.contractId)))[0]!;
      const driver = job.driverId ? (await db.select().from(drivers).where(eq(drivers.id, job.driverId)))[0] : undefined;
      const track = await driverTracking(job, now);
      const [farm, door] = [await pinnedSpot(job.contractId, 'farmer'), await pinnedSpot(job.contractId, 'buyer')];
      return {
        jobId: job.id,
        jobCode: job.jobCode,
        contractId: job.contractId,
        state: job.state,
        towards: job.state === 'PICKED_UP' ? ('dropoff' as const) : ('pickup' as const),
        crop: getCommodityById(contract.commodityId).code,
        quantityKg: contract.quantityKg,
        driver: driver ? { name: driver.name, phone: driver.phone } : null,
        position: track ? { lat: track.lat, lng: track.lng, at: track.at } : null,
        sharingStoppedAt: job.driverStoppedAt,
        distanceKm: track?.distanceKm ?? null,
        pickup: { lat: job.pickupLat, lng: job.pickupLng, pinned: farm !== null },
        dropoff: { lat: job.dropoffLat, lng: job.dropoffLng, pinned: door !== null },
      };
    }),
  );
}

/**
 * "I am standing at the place": the farmer pins the pickup point, the buyer the delivery point.
 * A job already agreed keeps its distance and fee; only where the point is changes. Each place
 * is saved once: someone who could move it about could work out the farm's or the driver's
 * position from the distances.
 */
export async function pinDealSpot(contractId: string, side: 'farmer' | 'buyer', point: GeoPoint): Promise<void> {
  await db.transaction(async (tx) => {
    const contract = (await tx.select().from(contracts).where(eq(contracts.id, contractId)))[0];
    if (!contract) throw notFound('deal');
    const saved =
      side === 'farmer'
        ? (await tx.select({ lat: lots.gpsLat }).from(lots).where(eq(lots.id, contract.lotId)).for('update'))[0]
        : (await tx.select({ lat: demands.gpsLat }).from(demands).where(eq(demands.id, contract.demandId)).for('update'))[0];
    if (saved && saved.lat !== null) throw new DomainError('That place is already saved', 'ALREADY_PINNED', 409);
    const moved = await tx
      .update(deliveryJobs)
      .set(side === 'farmer' ? { pickupLat: point.lat, pickupLng: point.lng } : { dropoffLat: point.lat, dropoffLng: point.lng })
      .where(and(eq(deliveryJobs.contractId, contractId), inArray(deliveryJobs.state, ['REQUESTED', 'NO_DRIVER', 'ASSIGNED', 'FUNDING_FAILED', ...TRACKED_STATES])))
      .returning({ id: deliveryJobs.id });
    if (moved.length === 0) throw new DomainError('You can save the place once a delivery is arranged and before it arrives', 'NO_DELIVERY', 409);
    if (side === 'farmer') {
      await tx.update(lots).set({ gpsLat: point.lat, gpsLng: point.lng }).where(eq(lots.id, contract.lotId));
    } else {
      await tx.update(demands).set({ gpsLat: point.lat, gpsLng: point.lng }).where(eq(demands.id, contract.demandId));
    }
  });
}
