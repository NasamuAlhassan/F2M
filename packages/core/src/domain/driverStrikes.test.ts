import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { deliveryJobOffers, demands, drivers as driversTable, lots, notifications, payments } from '../db/schema';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { acceptFor, testBuyer } from '../testing/fixtures';
import { getDealView } from './deals';
import { createDemand } from './demands';
import { registerDriver } from './drivers';
import { listDriverStrikes, PAUSE_MS, pausedUntil, waiveStrike } from './driverStrikes';
import { registerFarmer } from './farmers';
import { allJournalsBalanced, jobEscrowBalance } from './ledger';
import {
  acceptJob,
  cancelStaleJobs,
  cancelWaitingJob,
  declineJob,
  redispatchOrphanedJobs,
  refundIdleFees,
  confirmJobDelivery,
  confirmJobPickup,
  driverArrived,
  driverAtPickup,
  getJob,
  headedTo,
  isReturnLoad,
  listAvailableDrivers,
  releaseJob,
  releaseNoShows,
  requestTransport,
} from './logistics';
import { registerLot } from './lots';
import { pollPaymentsOnce, refundHold } from './paymentFlow';
import { transitionContract } from '../state/contractMachine';
import { getCommodityByCode } from './registries';
import { getTrace } from './trace';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(() => {
  setPaymentProvider(null);
});

let phoneCounter = 500;
const nextPhone = (prefix: string) => `${prefix}${String((phoneCounter += 1)).padStart(6, '0')}9`;

/** A van driver, with every earlier one parked so each test controls who can be offered a job. */
const driver = (regionCode: string, name: string) => registerDriver({ phone: nextPhone('054'), name, regionCode, vehicleClassCode: 'van', pin: '1234' });
const parkAll = () => db.update(driversTable).set({ active: false });

/** A funded 500 kg yam order, farm in Ashanti, delivery in Accra. */
async function fundedOrder(farmRegion = 'ASHANTI', toRegion = 'GREATER_ACCRA') {
  const yam = getCommodityByCode('YAM');
  await db.update(demands).set({ status: 'cancelled' }).where(and(eq(demands.commodityId, yam.id), inArray(demands.status, ['open', 'partially_matched'])));
  await db.update(lots).set({ status: 'withdrawn' }).where(and(eq(lots.commodityId, yam.id), eq(lots.status, 'registered')));
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: nextPhone('024'), name: 'Strike Farmer', regionCode: farmRegion });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
  await createDemand({ buyerId: buyer.id, commodityCode: 'YAM', quantityKg: 500, minBand: 'B', basePricePerKg: 400, windowStart: Date.now(), windowEnd: Date.now() + 7 * DAY, regionCode: toRegion });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  return { buyer, farmer, lot, contractId: order.id };
}

/** A job accepted by `who`, with its fee held. */
async function fundedJob(who: { id: string }, order: Awaited<ReturnType<typeof fundedOrder>>) {
  const job = await requestTransport(order.contractId, order.buyer.id);
  await acceptJob(job.id, who.id);
  await pollPaymentsOnce();
  expect((await getJob(job.id)).state).toBe('FUNDS_HELD');
  return job;
}

const liveOffer = async (jobId: string) =>
  (await db.select().from(deliveryJobOffers).where(and(eq(deliveryJobOffers.jobId, jobId), eq(deliveryJobOffers.status, 'offered'))))[0];
const holdsFor = async (jobId: string) => (await db.select().from(payments).where(and(eq(payments.jobId, jobId), eq(payments.direction, 'collection')))).length;

describe('a driver who leaves a job', () => {
  it('giving it back offers it to the next driver, who is not charged for twice', async () => {
    await parkAll();
    const first = await driver('ASHANTI', 'First');
    const second = await driver('NORTHERN', 'Second');
    const order = await fundedOrder();
    const job = await fundedJob(first, order);

    await releaseJob(job.id, first.id);
    expect(await getJob(job.id)).toMatchObject({ state: 'REQUESTED', driverId: null });
    expect((await liveOffer(job.id))!.driverId).toBe(second.id);
    expect(await jobEscrowBalance(job.id)).toBe(job.quoteAmount);
    expect((await getTrace(job.lotId)).map((e) => e.type)).toContain('DRIVER_RELEASED');
    const seen = (await getDealView(order.contractId, 'buyer')).timeline.find((i) => i.kind === 'driver_released');
    expect(seen).toMatchObject({ actor: 'driver', data: { reason: 'dropped' } });
    expect(await pausedUntil(first.id)).toBeNull(); // one is a warning

    await acceptJob(job.id, second.id);
    expect(await getJob(job.id)).toMatchObject({ state: 'FUNDS_HELD', driverId: second.id });
    expect(await holdsFor(job.id)).toBe(1);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('only the assigned driver can give it back, and not once the goods are loaded', async () => {
    await parkAll();
    const mine = await driver('ASHANTI', 'Mine');
    const other = await driver('NORTHERN', 'Other');
    const job = await fundedJob(mine, await fundedOrder());
    await expect(releaseJob(job.id, other.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await confirmJobPickup(job.id, mine.id);
    await expect(releaseJob(job.id, mine.id)).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('not turning up replaces the driver and pauses them; a reviewer can forgive it', async () => {
    await parkAll();
    const ghost = await driver('ASHANTI', 'Ghost');
    await driver('NORTHERN', 'Backup');
    const job = await fundedJob(ghost, await fundedOrder());

    // Long past due but never warned: warned now, not yet replaced.
    await releaseNoShows(Date.now() + 19 * HOUR); // the sweep sees earlier tests' jobs too
    expect((await getJob(job.id)).state).toBe('FUNDS_HELD');
    expect((await db.select().from(notifications).where(eq(notifications.templateKey, 'sms.driverDue'))).some((n) => n.phone === ghost.phone)).toBe(true);
    await releaseNoShows(Date.now() + 25 * HOUR);
    expect((await getJob(job.id)).state).toBe('REQUESTED');
    const until = (await pausedUntil(ghost.id))!;
    expect(until).toBeGreaterThan(Date.now() + PAUSE_MS - HOUR);
    expect((await listAvailableDrivers()).map((d) => d.id)).not.toContain(ghost.id);
    expect(await pausedUntil(ghost.id, until + 1)).toBeNull();

    const strike = (await listDriverStrikes()).find((s) => s.driverId === ghost.id)!;
    expect(strike.kind).toBe('no_show');
    await waiveStrike(strike.id, 'admin:test');
    expect(await pausedUntil(ghost.id)).toBeNull();
    await expect(waiveStrike(strike.id, 'admin:test')).rejects.toMatchObject({ code: 'ALREADY_WAIVED' });
  });

  it('a driver who reported being at the farm is not a no-show', async () => {
    await parkAll();
    const there = await driver('ASHANTI', 'There');
    const job = await fundedJob(there, await fundedOrder());
    await driverAtPickup(job.id, there.id);
    await releaseNoShows(Date.now() + 19 * HOUR);
    await releaseNoShows(Date.now() + 25 * HOUR);
    expect(await getJob(job.id)).toMatchObject({ state: 'FUNDS_HELD', driverId: there.id });
  });

  it('with nobody to replace them, the fee goes back after two days', async () => {
    await parkAll();
    const only = await driver('ASHANTI', 'Only');
    const order = await fundedOrder();
    const job = await fundedJob(only, order);
    await releaseJob(job.id, only.id);
    expect((await getJob(job.id)).state).toBe('NO_DRIVER');
    expect(await jobEscrowBalance(job.id)).toBe(job.quoteAmount);

    await refundIdleFees(Date.now() + 47 * HOUR);
    expect((await getJob(job.id)).state).toBe('NO_DRIVER');
    await refundIdleFees(Date.now() + 49 * HOUR);
    expect((await getJob(job.id)).state).toBe('CANCELLED_REFUNDED');
    expect(await jobEscrowBalance(job.id)).toBe(0);
    expect(await allJournalsBalanced()).toBe(true);
  });
});

describe('what happens around a job given back', () => {
  it('a driver who passed the first time is asked again', async () => {
    await parkAll();
    const shy = await driver('ASHANTI', 'Shy');
    const keen = await driver('NORTHERN', 'Keen');
    const order = await fundedOrder();
    const job = await requestTransport(order.contractId, order.buyer.id);
    await declineJob(job.id, shy.id);
    await acceptJob(job.id, keen.id);
    await pollPaymentsOnce();
    await releaseJob(job.id, keen.id);
    expect((await liveOffer(job.id))!.driverId).toBe(shy.id);
  });

  it('cannot be accepted once the produce has gone, and the held fee goes back', async () => {
    await parkAll();
    const leaver = await driver('ASHANTI', 'Leaver');
    const late = await driver('NORTHERN', 'Late');
    const order = await fundedOrder();
    const job = await fundedJob(leaver, order);
    await releaseJob(job.id, leaver.id);
    await transitionContract(order.contractId, 'PICKUP_CONFIRMED', { type: 'system' });

    await expect(acceptJob(job.id, late.id)).rejects.toMatchObject({ code: 'JOB_GONE' });
    expect(await getJob(job.id)).toMatchObject({ state: 'CANCELLED_REFUNDED', driverId: null });
    expect(await jobEscrowBalance(job.id)).toBe(0);
    expect(await liveOffer(job.id)).toBeUndefined();
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('the buyer can stop the search and get the fee back, once', async () => {
    await parkAll();
    const leaver = await driver('ASHANTI', 'Gone');
    const order = await fundedOrder();
    const job = await fundedJob(leaver, order);
    await expect(cancelWaitingJob(job.id, order.buyer.id)).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await releaseJob(job.id, leaver.id);
    await cancelWaitingJob(job.id, order.buyer.id);
    expect((await getJob(job.id)).state).toBe('CANCELLED_REFUNDED');
    expect(await jobEscrowBalance(job.id)).toBe(0);
    await expect(cancelWaitingJob(job.id, order.buyer.id)).rejects.toMatchObject({ code: 'INVALID_STATE' });
    // A fresh search can now be started.
    await expect(requestTransport(order.contractId, order.buyer.id)).resolves.toMatchObject({ contractId: order.contractId });
  });

  it('a search left with no offer out is offered again by the sweep', async () => {
    await parkAll();
    const first = await driver('ASHANTI', 'Only One');
    const order = await fundedOrder();
    const job = await requestTransport(order.contractId, order.buyer.id);
    await db.delete(deliveryJobOffers).where(eq(deliveryJobOffers.jobId, job.id)); // as if the server stopped before offering
    await redispatchOrphanedJobs(Date.now() + HOUR);
    expect((await liveOffer(job.id))!.driverId).toBe(first.id);
  });

  it('an order that died while the fee was still coming does not block the sweep', async () => {
    await parkAll();
    const waiting = await driver('ASHANTI', 'Waiting');
    const order = await fundedOrder();
    const job = await requestTransport(order.contractId, order.buyer.id);
    await acceptJob(job.id, waiting.id); // ASSIGNED, the fee not yet confirmed
    await refundHold(order.contractId, { reason: 'pickup_window_missed' });
    await pollPaymentsOnce();
    await cancelStaleJobs();
    expect(['CANCELLED', 'CANCELLED_REFUNDED']).toContain((await getJob(job.id)).state);
    expect(await allJournalsBalanced()).toBe(true);
  });
});

describe('return loads', () => {
  it('a driver who has just delivered is offered loads from there before one based nearer home', async () => {
    await parkAll();
    const traveller = await driver('ASHANTI', 'Traveller');
    const outbound = await fundedOrder('ASHANTI', 'GREATER_ACCRA');
    const there = await fundedJob(traveller, outbound);
    // Heading for Accra already: a load starting there is one for the way back.
    const accra = (await headedTo(traveller.id))!;
    expect(isReturnLoad({ pickupLat: there.dropoffLat, pickupLng: there.dropoffLng }, accra)).toBe(true);
    expect(isReturnLoad(there, accra)).toBe(false);

    await confirmJobPickup(there.id, traveller.id);
    await driverArrived(there.id, traveller.id);

    // A driver based in the next region over from Accra, against one whose home is far away but who is in Accra now.
    const local = await driver('CENTRAL', 'Local');
    const back = await fundedOrder('GREATER_ACCRA', 'ASHANTI');
    const job = await requestTransport(back.contractId, back.buyer.id);
    expect((await liveOffer(job.id))!.driverId).toBe(traveller.id);
    expect(local.id).not.toBe(traveller.id);
    await confirmJobDelivery(there.id, outbound.buyer.id);
  });
});
