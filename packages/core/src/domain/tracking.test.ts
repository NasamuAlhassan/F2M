import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { drivers as driversTable, lotEvents, lots, notifications } from '../db/schema';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { acceptFor, testBuyer } from '../testing/fixtures';
import { getDealView } from './deals';
import { createDemand } from './demands';
import { registerDriver } from './drivers';
import { registerFarmer } from './farmers';
import { acceptJob, confirmJobPickup, driverArrived, driverAtPickup, driverDeparted, getJob, releaseJob, requestTransport } from './logistics';
import { registerLot } from './lots';
import { pollPaymentsOnce } from './paymentFlow';
import { exportData } from './privacy';
import { driverTracking, forgetStaleLocations, liveTrips, pinDealSpot, shareDriverLocation, stopSharingLocation, TRACKING_STALE_MS } from './tracking';

const DAY = 24 * 60 * 60 * 1000;
const KUMASI = { lat: 6.69, lng: -1.62 };
const NEAR_KUMASI = { lat: 6.78, lng: -1.62 }; // about 10 km north

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(() => {
  setPaymentProvider(null);
});

let phoneCounter = 800;
const nextPhone = (prefix: string) => `${prefix}${String((phoneCounter += 1)).padStart(6, '0')}9`;

/** A funded delivery job in a van, with only this test's driver there to take it. */
async function onTheRoad() {
  await db.update(driversTable).set({ active: false });
  await db.update(lots).set({ status: 'withdrawn' }).where(eq(lots.status, 'registered'));
  const driver = await registerDriver({ phone: nextPhone('054'), name: 'Road Driver', regionCode: 'ASHANTI', vehicleClassCode: 'van', pin: '1234' });
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: nextPhone('024'), name: 'Road Farmer', regionCode: 'ASHANTI' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
  await createDemand({ buyerId: buyer.id, commodityCode: 'YAM', quantityKg: 500, minBand: 'B', basePricePerKg: 400, windowStart: Date.now(), windowEnd: Date.now() + 7 * DAY, regionCode: 'GREATER_ACCRA' });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  const job = await requestTransport(order.id, buyer.id);
  await acceptJob(job.id, driver.id);
  await pollPaymentsOnce();
  expect((await getJob(job.id)).state).toBe('FUNDS_HELD');
  return { driver, buyer, farmer, contractId: order.id, jobId: job.id };
}

const seenBy = async (contractId: string, viewer: 'buyer' | 'farmer' | 'driver') => (await getDealView(contractId, viewer)).tracking;

describe('following the driver', () => {
  it('shows the buyer and farmer the latest position, and only them', async () => {
    const t = await onTheRoad();
    expect(await seenBy(t.contractId, 'buyer')).toBeNull(); // nothing until the driver turns it on
    await shareDriverLocation(t.jobId, t.driver.id, KUMASI);
    await shareDriverLocation(t.jobId, t.driver.id, NEAR_KUMASI);
    expect(await getJob(t.jobId)).toMatchObject({ driverLat: NEAR_KUMASI.lat }); // the latest only
    for (const viewer of ['buyer', 'farmer'] as const) {
      expect(await seenBy(t.contractId, viewer)).toMatchObject(NEAR_KUMASI);
    }
    expect((await seenBy(t.contractId, 'buyer'))!.towards).toBe('pickup');
    expect(await seenBy(t.contractId, 'driver')).toBeNull();
  });

  it('gives a distance only once the place the driver is heading for is pinned', async () => {
    const t = await onTheRoad();
    await shareDriverLocation(t.jobId, t.driver.id, NEAR_KUMASI);
    expect((await seenBy(t.contractId, 'farmer'))!.distanceKm).toBeNull();
    expect((await getDealView(t.contractId, 'farmer')).spot).toEqual({ pinned: false, lat: null, lng: null });
    const fee = (await getJob(t.jobId)).quoteAmount;
    await pinDealSpot(t.contractId, 'farmer', KUMASI);
    expect((await seenBy(t.contractId, 'farmer'))!.distanceKm).toBeCloseTo(10, 0);
    expect((await getDealView(t.contractId, 'farmer')).spot).toEqual({ pinned: true, ...KUMASI });
    expect((await getDealView(t.contractId, 'buyer')).spot!.pinned).toBe(false); // the farm's point is not the buyer's to see
    expect(await getJob(t.jobId)).toMatchObject({ pickupLat: KUMASI.lat, quoteAmount: fee }); // the agreed fee stands
    // Saved once: moving it about would give away where the driver is.
    await expect(pinDealSpot(t.contractId, 'farmer', NEAR_KUMASI)).rejects.toMatchObject({ code: 'ALREADY_PINNED' });
  });

  it('follows to the buyer after loading and forgets the position on arrival', async () => {
    const t = await onTheRoad();
    await pinDealSpot(t.contractId, 'buyer', KUMASI);
    await shareDriverLocation(t.jobId, t.driver.id, NEAR_KUMASI);
    await confirmJobPickup(t.jobId, t.driver.id);
    expect(await seenBy(t.contractId, 'buyer')).toMatchObject({ towards: 'dropoff' });
    await driverArrived(t.jobId, t.driver.id);
    expect(await getJob(t.jobId)).toMatchObject({ driverLat: null, driverLng: null, driverSeenAt: null });
    await expect(shareDriverLocation(t.jobId, t.driver.id, NEAR_KUMASI)).rejects.toMatchObject({ code: 'NOT_TRACKABLE' });
    // Nothing left to track, so the place cannot be moved either.
    await expect(pinDealSpot(t.contractId, 'farmer', NEAR_KUMASI)).rejects.toMatchObject({ code: 'NO_DELIVERY' });
  });

  it('stops when the driver turns it off, gives the job back, or goes quiet', async () => {
    const t = await onTheRoad();
    await shareDriverLocation(t.jobId, t.driver.id, KUMASI);
    expect((await exportData({ kind: 'driver', id: t.driver.id })).deliveries[0]!.sharedLocation).toMatchObject(KUMASI);
    const later = Date.now() + TRACKING_STALE_MS + 1000;
    expect(await driverTracking(await getJob(t.jobId), later)).toBeNull();
    await forgetStaleLocations(later);
    expect(await getJob(t.jobId)).toMatchObject({ driverLat: null, driverSeenAt: null });
    await shareDriverLocation(t.jobId, t.driver.id, KUMASI);
    expect((await liveTrips()).find((x) => x.jobId === t.jobId)).toMatchObject({ towards: 'pickup', position: KUMASI });
    await stopSharingLocation(t.jobId, t.driver.id);
    expect(await seenBy(t.contractId, 'buyer')).toBeNull();
    expect((await getDealView(t.contractId, 'buyer')).sharingStoppedAt).toEqual(expect.any(Number)); // and they are told
    // A page left open elsewhere cannot turn it back on; only the driver can.
    await expect(shareDriverLocation(t.jobId, t.driver.id, KUMASI)).rejects.toMatchObject({ code: 'SHARING_OFF' });
    expect(await seenBy(t.contractId, 'buyer')).toBeNull();
    await shareDriverLocation(t.jobId, t.driver.id, KUMASI, { start: true });
    expect((await getDealView(t.contractId, 'buyer')).sharingStoppedAt).toBeNull();
    await releaseJob(t.jobId, t.driver.id);
    expect(await getJob(t.jobId)).toMatchObject({ driverLat: null });
  });

  it('takes a position only from the job’s own driver', async () => {
    const t = await onTheRoad();
    const other = await registerDriver({ phone: nextPhone('054'), name: 'Someone Else', regionCode: 'ASHANTI', vehicleClassCode: 'van', pin: '1234' });
    await expect(shareDriverLocation(t.jobId, other.id, KUMASI)).rejects.toMatchObject({ code: 'NOT_TRACKABLE' });
  });
});

describe('a driver step sent twice', () => {
  it('answers again without telling anyone twice', async () => {
    const t = await onTheRoad();
    const texts = async () => (await db.select().from(notifications).where(eq(notifications.phone, t.farmer.phone))).length;
    const steps = async (type: 'DRIVER_AT_PICKUP' | 'DRIVER_DEPARTED') => {
      const { lotId } = await getJob(t.jobId);
      return (await db.select().from(lotEvents).where(and(eq(lotEvents.lotId, lotId), eq(lotEvents.type, type)))).length;
    };
    await driverAtPickup(t.jobId, t.driver.id);
    const sent = await texts();
    await driverAtPickup(t.jobId, t.driver.id);
    expect(await texts()).toBe(sent);
    expect(await steps('DRIVER_AT_PICKUP')).toBe(1);

    await confirmJobPickup(t.jobId, t.driver.id);
    await expect(driverAtPickup(t.jobId, t.driver.id)).resolves.toMatchObject({ id: t.jobId }); // already past it
    await driverDeparted(t.jobId, t.driver.id);
    await driverDeparted(t.jobId, t.driver.id);
    expect(await steps('DRIVER_DEPARTED')).toBe(1);

    await driverArrived(t.jobId, t.driver.id);
    await expect(driverArrived(t.jobId, t.driver.id)).resolves.toMatchObject({ id: t.jobId });
    await expect(driverDeparted(t.jobId, t.driver.id)).resolves.toMatchObject({ id: t.jobId });
  });
});
