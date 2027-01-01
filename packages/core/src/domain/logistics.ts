import { and, desc, eq, gt, inArray, lt, or } from 'drizzle-orm';
import { collectedOn, type PaymentClaim } from './payments';
import { config } from '../config';
import { db } from '../db/client';
import {
  buyers,
  contracts,
  deliveryJobOffers,
  deliveryJobs,
  demands,
  drivers,
  driverStrikes,
  type DriverStrike,
  inspections,
  notifications,
  farmers,
  lots,
  payments,
  type DeliveryJob,
  type DeliveryJobOffer,
  type Payment,
  type VehicleClass,
  lotEvents,
  type Contract,
  type Demand,
  type Lot,
} from '../db/schema';
import { t } from '../i18n';
import { getPaymentProvider } from '../providers/payment/index';
import { combinedPayments, transitionContract } from '../state/contractMachine';
import { transitionJob } from '../state/deliveryJobMachine';
import { queueBuyerNotification } from './buyerNotifications';
import { driverRouteRegions, getDriverById, getVehicleClass, listVehicleClasses } from './drivers';
import { pausedDrivers, pausedUntil } from './driverStrikes';
import { openInspection } from './inspectionHold';
import { DomainError, eachOnItsOwn, notFound } from './errors';
import { getFarmerById } from './farmers';
import { generateJobCode } from './ids';
import { coarsePoint, haversineKm, resolvePoint, type GeoPoint } from './geo';
import { ACCOUNTS, jobEscrowBalance, postJournal } from './ledger';
import { queueSms } from './notifications';
import { getCommodityById } from './registries';
import { appendLotEvent } from './trace';
import { formatGhs } from './types';
import { confirmReceipt, markDelivered } from './settlement';

const MAX_JOB_FUNDING_ATTEMPTS = 2;
// A driver who has arrived is free to take the next load: only the buyer's confirmation and the pay are left.
const BUSY_STATES = ['ASSIGNED', 'FUNDS_HELD', 'PICKED_UP'] as const;
/** How long after a delivery a driver is taken to still be near where they dropped it. */
const STILL_THERE_MS = 24 * 60 * 60 * 1000;
/** A pickup this close to where the last load went counts as a load for the way back. */
export const RETURN_LOAD_KM = 60;
/** How long a held fee waits on a search that found nobody before it goes back to the buyer. */
const NO_DRIVER_HOLD_MS = 48 * 60 * 60 * 1000;
export const LIVE_JOB_STATES = ['REQUESTED', 'NO_DRIVER', 'ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD', 'PICKED_UP', 'ARRIVED', 'DELIVERED'] as const;

export interface TransportQuote {
  vehicleClass: VehicleClass;
  distanceKm: number;
  quoteAmount: number; // pesewas = base + round(perKm × km)
  pickup: GeoPoint;
  dropoff: GeoPoint;
}

export async function getJob(id: string): Promise<DeliveryJob> {
  const job = (await db.select().from(deliveryJobs).where(eq(deliveryJobs.id, id)))[0];
  if (!job) throw notFound('delivery job');
  return job;
}

export async function getJobForContract(contractId: string): Promise<DeliveryJob | undefined> {
  return (await db
      .select()
      .from(deliveryJobs)
      .where(eq(deliveryJobs.contractId, contractId))
      .orderBy(desc(deliveryJobs.createdAt)))[0];
}

/** getJobForContract for many orders in one query: each order's newest job, by order id (none: left out). */
export async function getJobsForContracts(contractIds: string[]): Promise<Map<string, DeliveryJob>> {
  const out = new Map<string, DeliveryJob>();
  const unique = [...new Set(contractIds)];
  if (unique.length === 0) return out;
  const rows = await db.select().from(deliveryJobs).where(inArray(deliveryJobs.contractId, unique)).orderBy(desc(deliveryJobs.createdAt));
  for (const job of rows) if (!out.has(job.contractId)) out.set(job.contractId, job);
  return out;
}

/** The published rate for one trip: the vehicle's base fee plus its rate per kilometre. Pesewas. */
export function transportFare(vehicle: Pick<VehicleClass, 'baseFee' | 'perKmRate'>, distanceKm: number): number {
  return vehicle.baseFee + Math.round(vehicle.perKmRate * distanceKm);
}

/**
 * Upfront quote (D-024), rate-card priced. Default = cheapest vehicle class
 * that carries the load; pass a class code to price a specific (fitting) one.
 */
export async function quoteTransport(contractId: string, vehicleClassCode?: string): Promise<TransportQuote> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) throw notFound('contract');
  const lot = (await db.select().from(lots).where(eq(lots.id, contract.lotId)))[0]!;
  const demand = (await db.select().from(demands).where(eq(demands.id, contract.demandId)))[0]!;

  const vehicleClass = vehicleClassCode
    ? await getVehicleClass(vehicleClassCode)
    : (await listVehicleClasses()).find((v) => v.capacityKg >= contract.quantityKg);
  if (!vehicleClass) {
    throw new DomainError('No vehicle class carries this load in one trip', 'NO_VEHICLE_CLASS', 409);
  }
  return transportQuoteFor(contract, lot, demand, vehicleClass);
}

/** quoteTransport's figures, from the order, its listing, its request and a vehicle class already read. */
export function transportQuoteFor(
  contract: Pick<Contract, 'quantityKg'>,
  lot: Pick<Lot, 'gpsLat' | 'gpsLng' | 'regionCode'>,
  demand: Pick<Demand, 'gpsLat' | 'gpsLng' | 'regionCode'>,
  vehicleClass: VehicleClass,
): TransportQuote {
  if (vehicleClass.capacityKg < contract.quantityKg) {
    throw new DomainError(`A ${vehicleClass.code} cannot carry ${contract.quantityKg}kg`, 'OVER_CAPACITY', 409);
  }
  // The farm to about a kilometre: a quote must not let a buyer work out exactly where it is.
  const pickup = coarsePoint(resolvePoint(lot.gpsLat, lot.gpsLng, lot.regionCode));
  const dropoff = resolvePoint(demand.gpsLat, demand.gpsLng, demand.regionCode);
  const distanceKm = Math.round(haversineKm(pickup, dropoff) * 10) / 10;
  const quoteAmount = transportFare(vehicleClass, distanceKm);
  return { vehicleClass, distanceKm, quoteAmount, pickup, dropoff };
}

/** Instant quotes for EVERY vehicle class that fits the load — the buyer picks. */
export async function quoteTransportOptions(contractId: string): Promise<TransportQuote[]> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) throw notFound('contract');
  return await Promise.all((await listVehicleClasses())
      .filter((v) => v.capacityKg >= contract.quantityKg)
      .map((v) => quoteTransport(contractId, v.code)));
}

/**
 * Buyer requests a verified pickup for a funded contract. Quote freezes here.
 * With `preferredDriverId` (D-037 direct hire), the quote prices that driver's
 * vehicle and dispatch offers them first; decline/TTL falls back to the ladder.
 */
export async function requestTransport(
  contractId: string,
  buyerId: string,
  vehicleClassCode?: string,
  preferredDriverId?: string,
): Promise<DeliveryJob> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) throw notFound('contract');
  if (contract.buyerId !== buyerId) throw new DomainError('Not your contract', 'FORBIDDEN', 403);
  if (contract.state !== 'FUNDS_HELD') {
    throw new DomainError('Transport is requested after the produce hold is secured', 'INVALID_STATE', 409);
  }
  const existing = await getJobForContract(contractId);
  if (existing && (LIVE_JOB_STATES as readonly string[]).includes(existing.state)) {
    throw new DomainError('A transport job already exists for this contract', 'JOB_EXISTS', 409);
  }

  if (preferredDriverId) {
    const driver = await getDriverById(preferredDriverId);
    if (!driver || !driver.active) throw new DomainError('This driver is not available right now', 'DRIVER_UNAVAILABLE', 409);
    if ((await busyDriverIds()).has(driver.id)) throw new DomainError('This driver is on another job', 'DRIVER_BUSY', 409);
    if (await pausedUntil(driver.id)) throw new DomainError('This driver is not available right now', 'DRIVER_UNAVAILABLE', 409);
    vehicleClassCode = driver.vehicleClassCode; // hire prices the driver's own vehicle (capacity-guarded below)
  }
  const quote = await quoteTransport(contractId, vehicleClassCode);
  const job = await db.transaction(async (tx) => {
      // Asked again with the order's row held to the end: a double tap that passed the checks
      // above together with the first finds its job, and no second driver or fee is asked for.
      const order = (await tx.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, contractId)).for('update'))[0];
      if (order?.state !== 'FUNDS_HELD') {
        throw new DomainError('Transport is requested after the produce hold is secured', 'INVALID_STATE', 409);
      }
      const live = await getJobForContract(contractId);
      if (live && (LIVE_JOB_STATES as readonly string[]).includes(live.state)) {
        throw new DomainError('A transport job already exists for this contract', 'JOB_EXISTS', 409);
      }
      let jobCode = generateJobCode();
      while ((await tx.select().from(deliveryJobs).where(eq(deliveryJobs.jobCode, jobCode)))[0]) jobCode = generateJobCode();
      const inserted = (await tx
                  .insert(deliveryJobs)
                  .values({
                    jobCode,
                    contractId,
                    lotId: contract.lotId,
                    buyerId: contract.buyerId,
                    farmerId: contract.farmerId,
                    vehicleClassCode: quote.vehicleClass.code,
                    distanceKm: quote.distanceKm,
                    quoteAmount: quote.quoteAmount,
                    pickupLat: quote.pickup.lat,
                    pickupLng: quote.pickup.lng,
                    dropoffLat: quote.dropoff.lat,
                    dropoffLng: quote.dropoff.lng,
                  })
                  .returning())[0]!;
      await appendLotEvent(tx, {
              lotId: contract.lotId,
              type: 'TRANSPORT_REQUESTED',
              actorType: 'buyer',
              actorId: buyerId,
              payload: {
                jobId: inserted.id,
                jobCode,
                vehicleClass: quote.vehicleClass.code,
                distanceKm: quote.distanceKm,
                quoteAmount: quote.quoteAmount,
              },
            });
      return inserted;
    });
  await dispatchJob(job.id, preferredDriverId);
  return getJob(job.id);
}

/** Buyer retries dispatch after NO_DRIVER. */
export async function retryDispatch(jobId: string, buyerId: string): Promise<DeliveryJob> {
  await transitionJob(jobId, 'REQUESTED', { type: 'buyer', id: buyerId });
  await dispatchJob(jobId);
  return getJob(jobId);
}

async function busyDriverIds(): Promise<Set<string>> {
  return new Set(
    (await db
            .select({ driverId: deliveryJobs.driverId })
            .from(deliveryJobs)
            .where(inArray(deliveryJobs.state, [...BUSY_STATES])))
      .map((r) => r.driverId)
      .filter((id): id is string => id !== null),
  );
}

async function awaitingCollection(contractId: string): Promise<boolean> {
  return (await db.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, contractId)))[0]?.state === 'FUNDS_HELD';
}

/** Where each driver who delivered within the last day put their last load down. */
async function recentDropoffs(now = Date.now()): Promise<Map<string, GeoPoint>> {
  const rows = await db
    .select()
    .from(deliveryJobs)
    .where(
      or(
        eq(deliveryJobs.state, 'ARRIVED'), // there now, however long the road was
        and(inArray(deliveryJobs.state, ['DELIVERED', 'PAID']), gt(deliveryJobs.deliveredAt, now - STILL_THERE_MS)),
      ),
    )
    .orderBy(deliveryJobs.pickedUpAt);
  return new Map(rows.filter((j) => j.driverId !== null).map((j) => [j.driverId!, { lat: j.dropoffLat, lng: j.dropoffLng }]));
}

/** Where this driver's next load would ideally start: where the current trip, or the one just made, ends. */
export async function headedTo(driverId: string): Promise<GeoPoint | null> {
  const onRoad = (await db
      .select()
      .from(deliveryJobs)
      .where(and(eq(deliveryJobs.driverId, driverId), inArray(deliveryJobs.state, ['FUNDS_HELD', 'PICKED_UP'])))
      .orderBy(desc(deliveryJobs.createdAt)))[0];
  if (onRoad) return { lat: onRoad.dropoffLat, lng: onRoad.dropoffLng };
  return (await recentDropoffs()).get(driverId) ?? null;
}

export function isReturnLoad(job: Pick<DeliveryJob, 'pickupLat' | 'pickupLng'>, from: GeoPoint | null): boolean {
  return from !== null && haversineKm(from, { lat: job.pickupLat, lng: job.pickupLng }) <= RETURN_LOAD_KM;
}

/**
 * Sequential nearest-first dispatch (D-023): ONE live offer at a time with a
 * TTL; declined/expired offers stay blocked (one shot per job+driver) and the
 * next-nearest candidate gets the job. No broadcast — no double-accept races.
 */
export async function dispatchJob(jobId: string, preferredDriverId?: string): Promise<DeliveryJobOffer | null> {
  const job = await getJob(jobId);
  if (job.state !== 'REQUESTED') return null;
  // Collected some other way, or the order is over: there is nothing to send a driver for.
  if (!(await awaitingCollection(job.contractId))) {
    await closeUnneededJob(job);
    return null;
  }
  const live = (await db
      .select()
      .from(deliveryJobOffers)
      .where(and(eq(deliveryJobOffers.jobId, jobId), eq(deliveryJobOffers.status, 'offered'))))[0];
  if (live) return live; // one live offer at a time

  const tried = new Set(
    (await db
            .select({ driverId: deliveryJobOffers.driverId })
            .from(deliveryJobOffers)
            .where(eq(deliveryJobOffers.jobId, jobId)))
      .map((r) => r.driverId),
  );
  const busy = await busyDriverIds();
  const paused = await pausedDrivers();
  // A driver who has just delivered is near there, not at home: that is what makes a return load.
  const dropped = await recentDropoffs();
  const pickup: GeoPoint = { lat: job.pickupLat, lng: job.pickupLng };
  const pickupRegion = (await db.select().from(lots).where(eq(lots.id, job.lotId)))[0]?.regionCode;

  const candidates = (await db
      .select()
      .from(drivers)
      .where(and(eq(drivers.vehicleClassCode, job.vehicleClassCode), eq(drivers.active, true))))
    .filter((d) => !tried.has(d.id) && !busy.has(d.id) && !paused.has(d.id))
    // Regional routes: an empty list serves anywhere; otherwise the pickup
    // region must be on the driver's route.
    .filter((d) => {
      const routes = driverRouteRegions(d);
      return routes.length === 0 || (pickupRegion !== undefined && routes.includes(pickupRegion));
    })
    .map((d) => ({ driver: d, km: haversineKm(dropped.get(d.id) ?? resolvePoint(d.gpsLat, d.gpsLng, d.regionCode), pickup) }))
    .sort((a, b) => a.km - b.km);

  // Direct hire (D-037): the chosen driver jumps the ladder for the FIRST
  // offer only — declines and expiries fall back to nearest-first.
  if (preferredDriverId) {
    const idx = candidates.findIndex((c) => c.driver.id === preferredDriverId);
    if (idx > 0) candidates.unshift(candidates.splice(idx, 1)[0]!);
  }

  const next = candidates[0];
  if (!next) {
    await transitionJob(jobId, 'NO_DRIVER', { type: 'system' }, { payload: { reason: 'no_available_driver' } });
    await queueBuyerNotification({
            buyerId: job.buyerId,
            templateKey: 'notif.noDriver',
            params: { jobCode: job.jobCode },
            contractId: job.contractId,
            jobId: job.id,
          });
    return null;
  }

  const now = Date.now();
  const offer = (await db
        .insert(deliveryJobOffers)
        .values({
          jobId,
          driverId: next.driver.id,
          offeredAt: now,
          expiresAt: now + config.DISPATCH_OFFER_TTL_MINUTES * 60 * 1000,
        })
        .returning())[0]!;

  await queueSms({
        phone: next.driver.phone,
        locale: next.driver.locale,
        templateKey: 'sms.jobOffer',
        params: {
          code: job.jobCode,
          kg: await getContractQuantity(job.contractId),
          km: job.distanceKm,
          fee: formatGhs(job.quoteAmount),
          ussd: config.USSD_SHORTCODE,
        },
        lotId: job.lotId,
      });
  return offer;
}

async function getContractQuantity(contractId: string): Promise<number> {
  return (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0]?.quantityKg ?? 0;
}

async function liveOfferFor(jobId: string, driverId: string): Promise<DeliveryJobOffer> {
  const offer = (await db
      .select()
      .from(deliveryJobOffers)
      .where(and(eq(deliveryJobOffers.jobId, jobId), eq(deliveryJobOffers.driverId, driverId))))[0];
  if (!offer || offer.status !== 'offered') {
    throw new DomainError('No live offer for this job', 'NO_LIVE_OFFER', 409);
  }
  return offer;
}

export async function listOffersForDriver(driverId: string): Promise<Array<DeliveryJobOffer & { job: DeliveryJob }>> {
  return (await Promise.all((await db
        .select()
        .from(deliveryJobOffers)
        .where(and(eq(deliveryJobOffers.driverId, driverId), eq(deliveryJobOffers.status, 'offered'))))
      .map(async (o) => ({ ...o, job: await getJob(o.jobId) }))))
    .filter((o) => o.job.state === 'REQUESTED');
}

export async function listJobsForDriver(driverId: string): Promise<DeliveryJob[]> {
  return (await db.select().from(deliveryJobs).where(eq(deliveryJobs.driverId, driverId)).orderBy(desc(deliveryJobs.createdAt)));
}

/**
 * The Dispatch Board's read-only "queued" section: open pickup requests that
 * match this driver's vehicle class and route, but aren't (yet) offered to
 * them — dispatch stays sequential nearest-first (D-023), the board just shows
 * the queue behind it.
 */
export async function listOpenRequestsForDriver(driverId: string): Promise<DeliveryJob[]> {
  const driver = await getDriverById(driverId);
  if (!driver) return [];
  const routes = driverRouteRegions(driver);
  const offeredToMe = new Set(
    (await db
            .select({ jobId: deliveryJobOffers.jobId })
            .from(deliveryJobOffers)
            .where(and(eq(deliveryJobOffers.driverId, driverId), eq(deliveryJobOffers.status, 'offered'))))
      .map((r) => r.jobId),
  );
  const candidates = (await db
      .select()
      .from(deliveryJobs)
      .where(eq(deliveryJobs.state, 'REQUESTED'))
      .orderBy(desc(deliveryJobs.createdAt)))
    .filter((j) => j.vehicleClassCode === driver.vehicleClassCode && !offeredToMe.has(j.id));
  if (routes.length === 0) return candidates.slice(0, 10);
  const lotRegions = new Map(
    (candidates.length ? await db.select({ id: lots.id, regionCode: lots.regionCode }).from(lots).where(inArray(lots.id, candidates.map((j) => j.lotId))) : []).map((l) => [l.id, l.regionCode]),
  );
  return candidates.filter((j) => routes.includes(lotRegions.get(j.lotId) ?? '')).slice(0, 10);
}

export async function acceptJob(jobId: string, driverId: string): Promise<DeliveryJob> {
  const offer = await liveOfferFor(jobId, driverId);
  if (offer.expiresAt < Date.now()) {
    (await db.update(deliveryJobOffers).set({ status: 'expired' }).where(eq(deliveryJobOffers.id, offer.id)));
    await dispatchJob(jobId);
    throw new DomainError('This job offer has expired', 'OFFER_EXPIRED', 409);
  }
  if (await pausedUntil(driverId)) {
    await db.update(deliveryJobOffers).set({ status: 'expired' }).where(eq(deliveryJobOffers.id, offer.id));
    await dispatchJob(jobId);
    throw new DomainError('You cannot take new jobs for now', 'DRIVER_UNAVAILABLE', 409);
  }
  // A job another driver gave back still has the buyer's fee held: it is funded already, and
  // both steps are taken together so it is never left waiting for money that will not be asked for.
  let funded = false;
  const job = await db.transaction(async (outer) => {
    const wanted = await getJob(jobId);
    // The order row is held until this commits, so a pickup confirmed at the same moment waits its turn.
    const order = (await outer.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, wanted.contractId)).for('update'))[0];
    if (wanted.state === 'REQUESTED' && order?.state !== 'FUNDS_HELD') return null;
    const assigned = await transitionJob(jobId, 'ASSIGNED', { type: 'driver', id: driverId }, {
      driverId,
      payload: { driverId },
      also: async (tx) => {
        (await tx.update(deliveryJobOffers).set({ status: 'accepted' }).where(eq(deliveryJobOffers.id, offer.id)));
      },
    });
    funded = (await jobEscrowBalance(jobId)) >= assigned.quoteAmount;
    if (funded) await transitionJob(jobId, 'FUNDS_HELD', { type: 'system' }, { payload: { amount: assigned.quoteAmount, alreadyHeld: true } });
    return assigned;
  });
  if (!job) {
    await closeUnneededJob(await getJob(jobId));
    throw new DomainError('This load has already been collected', 'JOB_GONE', 409);
  }

  // The farmer learns who is coming for her produce; the buyer sees the assignment.
  const farmer = await getFarmerById(job.farmerId);
  const driver = await getDriverById(driverId);
  if (driver) {
    await queueBuyerNotification({
            buyerId: job.buyerId,
            templateKey: 'notif.driverAssigned',
            params: { driver: driver.name, vehicle: t('en', `vehicle.${driver.vehicleClassCode}`), jobCode: job.jobCode },
            contractId: job.contractId,
            jobId: job.id,
          });
  }
  if (farmer && driver) {
    await queueSms({
            phone: farmer.phone,
            locale: farmer.locale,
            templateKey: 'sms.jobAssigned',
            params: {
              driver: driver.name,
              phone: driver.phone,
              vehicle: t(farmer.locale, `vehicle.${driver.vehicleClassCode}`),
              code: job.jobCode,
            },
            contractId: job.contractId,
            lotId: job.lotId,
          });
  }

  if (!funded) await initiateJobHold(jobId);
  return getJob(jobId);
}

export async function declineJob(jobId: string, driverId: string): Promise<void> {
  const offer = await liveOfferFor(jobId, driverId);
  (await db.update(deliveryJobOffers).set({ status: 'declined' }).where(eq(deliveryJobOffers.id, offer.id)));
  await dispatchJob(jobId);
}

/** Sweep: expire stale dispatch offers and move to the next-nearest driver. */
export async function expireJobOffers(now = Date.now()): Promise<number> {
  const expired = (await db
      .select()
      .from(deliveryJobOffers)
      .where(and(eq(deliveryJobOffers.status, 'offered'), lt(deliveryJobOffers.expiresAt, now))));
  for (const offer of expired) {
    (await db.update(deliveryJobOffers).set({ status: 'expired' }).where(eq(deliveryJobOffers.id, offer.id)));
    await dispatchJob(offer.jobId);
  }
  return expired.length;
}

/** Collect the transport fee from the requester (buyer) — fires at driver accept (D-024). */
export async function initiateJobHold(jobId: string): Promise<Payment> {
  const job = await getJob(jobId);
  if (job.state !== 'ASSIGNED') {
    throw new DomainError(`Cannot fund a job in ${job.state}`, 'INVALID_STATE', 409);
  }
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, job.buyerId)))[0];
  if (!buyer) throw notFound('buyer');

  const provider = getPaymentProvider();
  const referenceId = crypto.randomUUID();
  const payment = (await db
        .insert(payments)
        .values({
          contractId: job.contractId,
          jobId: job.id,
          direction: 'collection',
          provider: provider.name,
          providerRef: referenceId,
          amount: job.quoteAmount,
          currency: provider.settlementCurrency,
          counterpartyMsisdn: buyer.momoMsisdn,
          status: 'pending',
        })
        .returning())[0]!;

  try {
    const result = await provider.requestHold({
      referenceId,
      msisdn: buyer.momoMsisdn,
      amount: job.quoteAmount,
      currency: provider.settlementCurrency,
      externalId: job.id,
      note: `FTM transport ${job.jobCode}`,
    });
    if (result.status === 'failed') {
      // Only while still pending, and only then is it ours to follow up: the poll may have settled it already.
      const failed = (await db.update(payments)
                .set({ status: 'failed', raw: JSON.stringify(result.raw ?? null), updatedAt: Date.now() })
                .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending')))
                .returning({ id: payments.id }));
      if (failed.length > 0) await handleJobFundingFailure(job.id);
    }
  } catch (err) {
    // A note on a payment still pending only: one already settled keeps the provider's own answer.
    (await db.update(payments)
            .set({ raw: JSON.stringify({ initiateError: String(err) }), updatedAt: Date.now() })
            .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending'))));
  }
  return payment;
}

async function handleJobFundingFailure(jobId: string): Promise<void> {
  const job = await getJob(jobId);
  if (job.state !== 'ASSIGNED' && job.state !== 'FUNDING_FAILED') return;
  if (job.state === 'ASSIGNED') await transitionJob(jobId, 'FUNDING_FAILED', { type: 'system' });
  const attempts = job.fundingAttempts + 1;
  (await db.update(deliveryJobs).set({ fundingAttempts: attempts }).where(eq(deliveryJobs.id, jobId)));
  if (attempts < MAX_JOB_FUNDING_ATTEMPTS) {
    await transitionJob(jobId, 'ASSIGNED', { type: 'system' });
    // Awaited: on serverless a function may stop the moment it answers, taking unawaited work with it.
    await initiateJobHold(jobId).catch(() => {});
  } else {
    await transitionJob(jobId, 'CANCELLED', { type: 'system' }, { payload: { reason: 'funding_failed' } });
    await notifyDriverCancelled(jobId);
  }
}

async function notifyDriverCancelled(jobId: string): Promise<void> {
  const job = await getJob(jobId);
  const driver = job.driverId ? await getDriverById(job.driverId) : undefined;
  if (driver) {
    await queueSms({
            phone: driver.phone,
            locale: driver.locale,
            templateKey: 'sms.jobCancelled',
            params: { code: job.jobCode },
            lotId: job.lotId,
          });
  }
}

/**
 * Driver confirms goods are on the vehicle. If the produce contract is still
 * awaiting pickup confirmation, this confirms it too (D-025) — goods on a
 * truck means the pickup happened.
 */
const DEAD_ORDER: Contract['state'][] = ['DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED'];

export async function confirmJobPickup(jobId: string, driverId: string): Promise<DeliveryJob> {
  // Together: an order that refuses the pickup (a combined order not yet paid for) leaves the job as it was.
  const job = await db.transaction(async () => {
    const picked = await transitionJob(jobId, 'PICKED_UP', { type: 'driver', id: driverId });
    const contract = (await db.select().from(contracts).where(eq(contracts.id, picked.contractId)))[0];
    // An order cancelled and refunded moments ago, before the sweep closed its job: nothing to load.
    if (!contract || DEAD_ORDER.includes(contract.state)) {
      throw new DomainError('This order was cancelled. Do not load the produce.', 'ORDER_CLOSED', 409);
    }
    if (contract.state === 'FUNDS_HELD') {
      await transitionContract(picked.contractId, 'PICKUP_CONFIRMED', { type: 'system' }, { payload: { via: 'driver', jobId } });
    }
    return picked;
  });
  await queueBuyerNotification({
        buyerId: job.buyerId,
        templateKey: 'notif.inTransit',
        params: { jobCode: job.jobCode },
        contractId: job.contractId,
        jobId: job.id,
      });
  // The farmer hears that the produce left with the driver (vision §10.4).
  await notifyFarmerJob(job, 'sms.collected');
  return job;
}

async function notifyFarmerJob(job: DeliveryJob, templateKey: 'sms.collected' | 'sms.driverAtPickup'): Promise<void> {
  const farmer = await getFarmerById(job.farmerId);
  const lot = (await db.select().from(lots).where(eq(lots.id, job.lotId)))[0];
  if (!farmer || !lot) return;
  const driver = job.driverId ? await getDriverById(job.driverId) : undefined;
  await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey,
        params: { commodity: t(farmer.locale, getCommodityById(lot.commodityId).nameKey), driver: driver?.name ?? '', lotCode: lot.lotCode },
        contractId: job.contractId,
        lotId: job.lotId,
      });
}

/**
 * A driver milestone that is not a state change: reached the pickup, or set off (vision §10.4).
 * Phones with a weak signal send a step again when the reply is lost, so a step already taken,
 * or already passed, answers with the job and `fresh: false` and nobody is told twice.
 */
async function milestone(jobId: string, driverId: string, type: 'DRIVER_AT_PICKUP' | 'DRIVER_DEPARTED', states: string[], past: string[]): Promise<{ job: DeliveryJob; fresh: boolean }> {
  const job = await getJob(jobId);
  if (job.driverId !== driverId) throw new DomainError('Not your job', 'FORBIDDEN', 403);
  if (past.includes(job.state)) return { job, fresh: false };
  if (!states.includes(job.state)) throw new DomainError('That step does not fit this job now', 'INVALID_STATE', 409);
  const already = (await db.select().from(lotEvents).where(and(eq(lotEvents.lotId, job.lotId), eq(lotEvents.type, type)))).some((e) => {
    const p = (typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload) as { jobId?: string; driverId?: string } | null;
    return p?.jobId === jobId && p.driverId === driverId;
  });
  if (already) return { job, fresh: false };
  await appendLotEvent(db, { lotId: job.lotId, type, actorType: 'system', payload: { jobId, driverId } }); // the trace's actors are farmer/buyer/system; job steps log as system
  await queueBuyerNotification({
        buyerId: job.buyerId,
        templateKey: type === 'DRIVER_AT_PICKUP' ? 'notif.driverAtPickup' : 'notif.driverDeparted',
        params: { jobCode: job.jobCode },
        contractId: job.contractId,
        jobId: job.id,
      });
  return { job, fresh: true };
}

/** The driver is at the farmer's pickup point. */
export async function driverAtPickup(jobId: string, driverId: string): Promise<DeliveryJob> {
  const { job, fresh } = await milestone(jobId, driverId, 'DRIVER_AT_PICKUP', ['FUNDS_HELD'], ['PICKED_UP', 'ARRIVED', 'DELIVERED', 'PAID']);
  if (fresh) await notifyFarmerJob(job, 'sms.driverAtPickup');
  return job;
}

/** The driver has set off for the buyer. */
export async function driverDeparted(jobId: string, driverId: string): Promise<DeliveryJob> {
  return (await milestone(jobId, driverId, 'DRIVER_DEPARTED', ['PICKED_UP'], ['ARRIVED', 'DELIVERED', 'PAID'])).job;
}

/**
 * The driver is at the destination (Phase 3). The buyer's 24 h receipt clock
 * starts once the produce is graded (it usually already is: grading runs at pickup).
 */
export async function driverArrived(jobId: string, driverId: string): Promise<DeliveryJob> {
  const before = await getJob(jobId);
  // Said already: answer again rather than refuse (see `milestone`).
  const said = before.driverId === driverId && ['ARRIVED', 'DELIVERED', 'PAID'].includes(before.state);
  const job = said ? before : await transitionJob(jobId, 'ARRIVED', { type: 'driver', id: driverId });
  const contract = (await db.select().from(contracts).where(eq(contracts.id, job.contractId)))[0];
  // A REJECT waiting on the farmer's window is not delivered: it is refunded or re-graded first.
  if (contract?.state === 'GRADED' && contract.finalGrade !== 'REJECT') await markDelivered(contract.id, 'driver');
  return job;
}

/**
 * Buyer confirms the goods arrived. Since Phase 3 this is the buyer's receipt
 * of the whole order: the driver is paid and the farmer's balance goes out.
 * If the produce is not graded yet, only the driver is paid now; the order
 * catches up when the grade lands.
 */
export async function confirmJobDelivery(jobId: string, buyerId: string): Promise<DeliveryJob> {
  const job = await getJob(jobId);
  if (job.buyerId !== buyerId) throw new DomainError('Not your job', 'FORBIDDEN', 403);
  const contract = (await db.select().from(contracts).where(eq(contracts.id, job.contractId)))[0];
  // A REJECT waiting on the farmer's window is not delivered: it is refunded or re-graded first.
  if (contract?.state === 'GRADED' && contract.finalGrade !== 'REJECT') await markDelivered(contract.id, 'driver');
  const now = (await db.select().from(contracts).where(eq(contracts.id, job.contractId)))[0];
  if (now?.state === 'DELIVERED') {
    await confirmReceipt(now.id, { type: 'buyer', id: buyerId });
  } else {
    await transitionJob(jobId, 'DELIVERED', { type: 'buyer', id: buyerId });
    await initiateJobRelease(jobId);
  }
  return getJob(jobId);
}

/** Disburse the fee to the driver's MoMo. Idempotent like initiateRelease. */
export async function initiateJobRelease(jobId: string): Promise<Payment | null> {
  const job = await getJob(jobId);
  if (job.state !== 'DELIVERED') {
    throw new DomainError(`Cannot pay out a job in ${job.state}`, 'INVALID_STATE', 409);
  }
  const existing = (await db
      .select()
      .from(payments)
      .where(and(eq(payments.jobId, jobId), eq(payments.direction, 'disbursement'))))
    .find((p) => p.status !== 'failed');
  if (existing) return existing;

  const driver = job.driverId ? await getDriverById(job.driverId) : undefined;
  if (!driver) throw notFound('driver');

  const provider = getPaymentProvider();
  if (!(await collectedOn(provider.name, job.contractId, job.id))) return null;
  const referenceId = crypto.randomUUID();
  const payment = (await db
        .insert(payments)
        .values({
          contractId: job.contractId,
          jobId: job.id,
          direction: 'disbursement',
          provider: provider.name,
          providerRef: referenceId,
          amount: job.quoteAmount,
          currency: provider.settlementCurrency,
          counterpartyMsisdn: driver.momoMsisdn,
          status: 'pending',
        })
        .returning())[0]!;

  try {
    const result = await provider.disburse({
      referenceId,
      msisdn: driver.momoMsisdn,
      amount: job.quoteAmount,
      currency: provider.settlementCurrency,
      externalId: job.id,
      note: `FTM transport payout ${job.jobCode}`,
    });
    if (result.status === 'failed') {
      (await db.update(payments)
                .set({ status: 'failed', raw: JSON.stringify(result.raw ?? null), updatedAt: Date.now() })
                .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending'))));
    }
  } catch (err) {
    // A note on a payment still pending only: one already settled keeps the provider's own answer.
    (await db.update(payments)
            .set({ raw: JSON.stringify({ initiateError: String(err) }), updatedAt: Date.now() })
            .where(and(eq(payments.id, payment.id), eq(payments.status, 'pending'))));
  }
  return payment;
}

/**
 * Sweep: a driver's fee whose payout failed is sent again. The job waits at DELIVERED with the
 * fee held until a payout lands; nothing else sends it once the job is delivered. Only jobs whose
 * every payout failed: one on its way or landed is never sent twice.
 */
export async function retryDriverPayouts(): Promise<number> {
  let sent = 0;
  const items = eachOnItsOwn();
  for (const job of await db.select().from(deliveryJobs).where(eq(deliveryJobs.state, 'DELIVERED'))) {
    await items.run(async () => {
      const payouts = await db.select({ status: payments.status }).from(payments).where(and(eq(payments.jobId, job.id), eq(payments.direction, 'disbursement')));
      if (payouts.length === 0 || payouts.some((p) => p.status !== 'failed')) return;
      if (await initiateJobRelease(job.id)) sent += 1;
    }, { stillDue: async () => (await getJob(job.id)).state === 'DELIVERED' });
  }
  items.done();
  return sent;
}

/**
 * Payment-status resolution for job payments — called from pollPaymentsOnce.
 * `claim` writes the payment's own status (payments.ts): inside the job's
 * transition when the outcome moves money in the ledger, so the two land
 * together; on its own when there is nothing to post.
 */
export async function resolveJobPayment(payment: Payment, status: 'successful' | 'failed', claim: PaymentClaim): Promise<void> {
  if (!payment.jobId) return;
  const job = await getJob(payment.jobId);

  if (payment.direction === 'collection') {
    // Waiting for this money: ASSIGNED, or FUNDING_FAILED (between a failed hold and its retry).
    // A hold that lands then is the fee the job needs, whichever attempt it came from.
    if (status === 'successful' && (job.state === 'ASSIGNED' || job.state === 'FUNDING_FAILED')) {
      await db.transaction(async () => {
        if (job.state === 'FUNDING_FAILED') await transitionJob(job.id, 'ASSIGNED', { type: 'system' });
        await transitionJob(job.id, 'FUNDS_HELD', { type: 'system' }, {
                  payload: { paymentId: payment.id, amount: payment.amount },
                  also: async (tx) => {
                    await claim(tx);
                    await postJournal(
                                  tx,
                                  job.contractId,
                                  [
                                    { account: ACCOUNTS.external, debit: job.quoteAmount, memoKey: 'ledger.transportHold' },
                                    { account: ACCOUNTS.escrowJob(job.id), credit: job.quoteAmount, memoKey: 'ledger.transportHold' },
                                  ],
                                  job.id,
                                );
                  },
                });
      });
      return;
    }
    if (status === 'failed') {
      await claim(db);
      await handleJobFundingFailure(job.id);
      return;
    }
    // The buyer was charged the fee, and the job is not waiting for it: cancelled, or already
    // funded by an earlier hold. Received, and owed back to the buyer, in one step with the
    // payment's status (the same rule as an order's hold, paymentFlow.ts).
    await db.transaction(async (tx) => {
      await claim(tx);
      await postJournal(tx, job.contractId, [
        { account: ACCOUNTS.external, debit: payment.amount, memoKey: 'ledger.transportHold' },
        { account: ACCOUNTS.escrowJob(job.id), credit: payment.amount, memoKey: 'ledger.transportHold' },
      ], job.id);
      await postJournal(tx, job.contractId, [
        { account: ACCOUNTS.escrowJob(job.id), debit: payment.amount, memoKey: 'ledger.transportRefund' },
        { account: ACCOUNTS.buyerRefunds(job.buyerId), credit: payment.amount, memoKey: 'ledger.transportRefund' },
      ], job.id);
      await appendLotEvent(tx, { lotId: job.lotId, type: 'REFUNDED', actorType: 'system', payload: { contractId: job.contractId, jobId: job.id, paymentId: payment.id, amount: payment.amount, reason: 'hold_after_close' } });
    });
    await queueBuyerNotification({
      buyerId: job.buyerId,
      templateKey: 'notif.lateFeeRefunded',
      params: { amount: formatGhs(payment.amount), jobCode: job.jobCode },
      contractId: job.contractId,
      jobId: job.id,
    });
    return;
  }

  if (status === 'successful' && job.state === 'DELIVERED') {
    await transitionJob(job.id, 'PAID', { type: 'system' }, {
            payload: { paymentId: payment.id, amount: job.quoteAmount },
            also: async (tx) => {
              await claim(tx);
              await postJournal(
                          tx,
                          job.contractId,
                          [
                            { account: ACCOUNTS.escrowJob(job.id), debit: job.quoteAmount, memoKey: 'ledger.transportPayout' },
                            { account: ACCOUNTS.driverPayable(job.driverId!), credit: job.quoteAmount, memoKey: 'ledger.transportPayout' },
                          ],
                          job.id,
                        );
            },
          });
    const driver = job.driverId ? await getDriverById(job.driverId) : undefined;
    if (driver) {
      await queueSms({
                phone: driver.phone,
                locale: driver.locale,
                templateKey: 'sms.jobPaid',
                params: { amount: formatGhs(job.quoteAmount), code: job.jobCode },
                lotId: job.lotId,
              });
      await queueBuyerNotification({
                buyerId: job.buyerId,
                templateKey: 'notif.driverPaid',
                params: { jobCode: job.jobCode, fee: formatGhs(job.quoteAmount), driver: driver.name },
                contractId: job.contractId,
                jobId: job.id,
              });
    }
    return;
  }
  // A payout that failed (initiateJobRelease sends it again), or one with nothing left to post.
  await claim(db);
}

/**
 * Pick a failed fee hold's follow-up up where it stopped: the same rule as an
 * order's (paymentFlow.ts). An attempt is counted only for a failure not yet
 * counted; one already counted gets just the step that was to follow it.
 */
async function resumeJobFundingFailure(job: DeliveryJob, failedHolds: number): Promise<void> {
  if (failedHolds > job.fundingAttempts) return handleJobFundingFailure(job.id);
  if (job.fundingAttempts < MAX_JOB_FUNDING_ATTEMPTS) {
    if (job.state === 'FUNDING_FAILED') await transitionJob(job.id, 'ASSIGNED', { type: 'system' });
    await initiateJobHold(job.id);
  } else {
    if (job.state === 'ASSIGNED') await transitionJob(job.id, 'FUNDING_FAILED', { type: 'system' });
    await transitionJob(job.id, 'CANCELLED', { type: 'system' }, { payload: { reason: 'funding_failed' } });
    await notifyDriverCancelled(job.id);
  }
}

/** How long a job's funding may sit with nothing in flight before the sweep picks it up again. */
const STUCK_FUNDING_MS = 2 * 60_000;

/**
 * Sweep: a transport job whose fee hold failed, or was never started, with
 * nothing on its way. That happens when the server handling the failure stopped
 * before its follow-up (try once more, or cancel the job) ran. Left alone the
 * job would wait at "securing transport" for ever, the driver with it.
 */
export async function recoverStuckJobFunding(now = Date.now()): Promise<number> {
  let recovered = 0;
  const items = eachOnItsOwn();
  for (const job of (await db.select().from(deliveryJobs).where(inArray(deliveryJobs.state, ['ASSIGNED', 'FUNDING_FAILED'])))) {
    await items.run(async () => {
      // The produce order died: its transport is cancelled (cancelStaleJobs), never charged again.
      const order = (await db.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, job.contractId)))[0];
      if (order?.state === 'CANCELLED' || order?.state === 'CANCELLED_REFUNDED') return;
      const holds = (await db
          .select()
          .from(payments)
          .where(and(eq(payments.jobId, job.id), eq(payments.direction, 'collection')))
          .orderBy(desc(payments.createdAt)));
      if (holds.some((p) => p.status === 'pending')) return;
      const latest = holds[0];
      if (!latest) {
        // Assigned, and the hold was never started.
        if (job.state === 'ASSIGNED' && job.assignedAt !== null && now - job.assignedAt > STUCK_FUNDING_MS) {
          await initiateJobHold(job.id);
          recovered += 1;
        }
        return;
      }
      if (latest.status === 'failed' && now - latest.updatedAt > STUCK_FUNDING_MS) {
        await resumeJobFundingFailure(job, holds.filter((p) => p.status === 'failed').length);
        recovered += 1;
      }
    }, { stillDue: async () => (await getJob(job.id)).state === job.state });
  }
  items.done();
  return recovered;
}

/** Sweep: cancel jobs whose produce contract died; refund the fee if it was held. */
export async function cancelStaleJobs(): Promise<number> {
  const deadContracts = new Set(
    (await db
            .select({ id: contracts.id })
            .from(contracts)
            .where(inArray(contracts.state, ['CANCELLED', 'CANCELLED_REFUNDED'])))
      .map((r) => r.id),
  );
  const liveJobs = (await db
      .select()
      .from(deliveryJobs)
      .where(inArray(deliveryJobs.state, ['REQUESTED', 'NO_DRIVER', 'ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD'])))
    .filter((j) => deadContracts.has(j.contractId));

  const items = eachOnItsOwn();
  for (const job of liveJobs) {
    await items.run(async () => {
      await closeJob(job, 'contract_dead');
      await notifyDriverCancelled(job.id);
    }, { stillDue: async () => (await getJob(job.id)).state === job.state });
  }
  items.done();
  return liveJobs.length;
}

/** Cancel a job that has not loaded, giving back the fee if one is held. Returns whether money went back. */
async function closeJob(job: DeliveryJob, reason: string): Promise<boolean> {
  const held = (await jobEscrowBalance(job.id)) > 0;
  await db.transaction(async () => {
    if (held) await refundJob(job, reason);
    else await transitionJob(job.id, 'CANCELLED', { type: 'system' }, { payload: { reason }, only: { state: job.state } });
    await db.update(deliveryJobOffers).set({ status: 'expired' }).where(and(eq(deliveryJobOffers.jobId, job.id), eq(deliveryJobOffers.status, 'offered')));
  });
  return held;
}

async function tellFeeReturned(job: DeliveryJob): Promise<void> {
  await queueBuyerNotification({
    buyerId: job.buyerId,
    templateKey: 'notif.feeReturned',
    params: { amount: formatGhs(job.quoteAmount), jobCode: job.jobCode },
    contractId: job.contractId,
    jobId: job.id,
  });
}

/** A search for a driver whose order no longer needs one. */
async function closeUnneededJob(job: DeliveryJob): Promise<void> {
  if (job.state !== 'REQUESTED' && job.state !== 'NO_DRIVER') return;
  if (await closeJob(job, 'collected_without_driver')) await tellFeeReturned(job);
}

/** The buyer stops looking for a driver: to collect the produce themselves, or to ask afresh. */
export async function cancelWaitingJob(jobId: string, buyerId: string): Promise<DeliveryJob> {
  const job = await getJob(jobId);
  if (job.buyerId !== buyerId) throw new DomainError('Not your job', 'FORBIDDEN', 403);
  if (job.state !== 'REQUESTED' && job.state !== 'NO_DRIVER') {
    throw new DomainError('A driver already has this job', 'INVALID_STATE', 409);
  }
  if (await closeJob(job, 'buyer_cancelled')) await tellFeeReturned(job);
  return getJob(jobId);
}

async function refundJob(job: DeliveryJob, reason: string): Promise<void> {
  await transitionJob(job.id, 'CANCELLED_REFUNDED', { type: 'system' }, {
    payload: { reason },
    only: { state: job.state },
    also: async (tx) => {
      await postJournal(
        tx,
        job.contractId,
        [
          { account: ACCOUNTS.escrowJob(job.id), debit: job.quoteAmount, memoKey: 'ledger.transportRefund' },
          { account: ACCOUNTS.buyerRefunds(job.buyerId), credit: job.quoteAmount, memoKey: 'ledger.transportRefund' },
        ],
        job.id,
      );
    },
  });
}

/**
 * A fee kept for a replacement driver goes back to the buyer when there is nothing left for it to pay
 * for: the produce was collected some other way, or the search has found nobody for two days.
 */
export async function refundIdleFees(now = Date.now()): Promise<number> {
  let refunded = 0;
  const items = eachOnItsOwn();
  const waiting = await db.select().from(deliveryJobs).where(inArray(deliveryJobs.state, ['REQUESTED', 'NO_DRIVER']));
  for (const job of waiting) {
    await items.run(async () => {
      if ((await jobEscrowBalance(job.id)) <= 0) return;
      const collected = !(await awaitingCollection(job.contractId));
      // Counted from when the driver left, so looking again does not start the two days over.
      const left = await lastReleaseAt(job.id);
      const nobody = job.state === 'NO_DRIVER' && left !== null && now - left > NO_DRIVER_HOLD_MS;
      if (!collected && !nobody) return;
      await closeJob(job, collected ? 'collected_without_driver' : 'no_replacement');
      await tellFeeReturned(job);
      refunded += 1;
    }, { stillDue: async () => (await getJob(job.id)).state === job.state });
  }
  items.done();
  return refunded;
}

async function lastReleaseAt(jobId: string): Promise<number | null> {
  return (await db.select({ at: driverStrikes.createdAt }).from(driverStrikes).where(eq(driverStrikes.jobId, jobId)).orderBy(desc(driverStrikes.createdAt)))[0]?.at ?? null;
}

/** How long a search may sit with no offer out before the sweep makes one. */
const ORPHANED_MS = 2 * 60_000;

/**
 * Sweep: a search with no offer out and nothing coming, because the server stopped between giving a
 * job back (or creating it) and offering it. Left alone it would wait for ever.
 */
export async function redispatchOrphanedJobs(now = Date.now()): Promise<number> {
  let sent = 0;
  const items = eachOnItsOwn();
  for (const job of await db.select().from(deliveryJobs).where(eq(deliveryJobs.state, 'REQUESTED'))) {
    await items.run(async () => {
      const offers = await db.select().from(deliveryJobOffers).where(eq(deliveryJobOffers.jobId, job.id));
      if (offers.some((o) => o.status === 'offered')) return;
      const quietSince = Math.max(job.createdAt, (await lastReleaseAt(job.id)) ?? 0, ...offers.map((o) => o.offeredAt));
      if (now - quietSince <= ORPHANED_MS) return;
      await dispatchJob(job.id);
      sent += 1;
    }, { stillDue: async () => (await getJob(job.id)).state === 'REQUESTED' });
  }
  items.done();
  return sent;
}

/** The driver says they cannot make it. The job goes to someone else, and it counts against them. */
export async function releaseJob(jobId: string, driverId: string): Promise<DeliveryJob> {
  const job = await getJob(jobId);
  if (job.driverId !== driverId) throw new DomainError('Not your job', 'FORBIDDEN', 403);
  if (job.state !== 'FUNDS_HELD') {
    throw new DomainError('A job can be given back once it is funded and before the goods are loaded', 'INVALID_STATE', 409);
  }
  if (!(await giveBack(job, 'dropped'))) throw new DomainError('The goods have already been collected', 'INVALID_STATE', 409);
  return getJob(jobId);
}

/** Take the job off its driver, record why, tell everyone, and look for another. False if it has moved on. */
async function giveBack(job: DeliveryJob, kind: DriverStrike['kind']): Promise<boolean> {
  const driverId = job.driverId!;
  const done = await db.transaction(async (outer) => {
    const fresh = await getJob(job.id);
    const order = (await outer.select({ state: contracts.state }).from(contracts).where(eq(contracts.id, job.contractId)).for('update'))[0];
    if (fresh.state !== 'FUNDS_HELD' || fresh.driverId !== driverId || order?.state !== 'FUNDS_HELD') return false;
    const actor = kind === 'dropped' ? { type: 'driver' as const, id: driverId } : { type: 'system' as const };
    await transitionJob(job.id, 'REQUESTED', actor, {
      only: { state: 'FUNDS_HELD', driverId },
      also: async (tx) => {
        // Whoever passed on it the first time is asked again; only those who held it are left out.
        await tx.delete(deliveryJobOffers).where(and(eq(deliveryJobOffers.jobId, job.id), inArray(deliveryJobOffers.status, ['declined', 'expired'])));
        await tx.insert(driverStrikes).values({ driverId, jobId: job.id, kind });
        await appendLotEvent(tx, { lotId: job.lotId, type: 'DRIVER_RELEASED', actorType: 'system', payload: { jobId: job.id, jobCode: job.jobCode, driverId, reason: kind } });
      },
    });
    return true;
  });
  if (!done) return false;

  // The next offer first: a message that fails to queue must not leave the job unoffered.
  await dispatchJob(job.id);
  const driver = await getDriverById(driverId);
  if (driver) {
    const until = await pausedUntil(driverId);
    await queueSms({
      phone: driver.phone,
      locale: driver.locale,
      templateKey: until ? 'sms.driverPaused' : 'sms.driverReleased',
      params: { code: job.jobCode, ...(until ? { date: new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) } : {}) },
      lotId: job.lotId,
    });
  }
  const farmer = await getFarmerById(job.farmerId);
  if (farmer) {
    await queueSms({ phone: farmer.phone, locale: farmer.locale, templateKey: 'sms.driverChanged', params: { code: job.jobCode }, contractId: job.contractId, lotId: job.lotId });
  }
  await queueBuyerNotification({ buyerId: job.buyerId, templateKey: 'notif.driverReleased', params: { jobCode: job.jobCode }, contractId: job.contractId, jobId: job.id });
  return true;
}

/**
 * When the driver's time to collect started: the fee held, the produce ready, the buyer's window
 * open and any inspector finished with it, whichever came last.
 */
async function collectionClockStart(job: DeliveryJob): Promise<number> {
  const lot = (await db.select({ readyDate: lots.readyDate }).from(lots).where(eq(lots.id, job.lotId)))[0];
  const window = (await db
      .select({ demandId: demands.id, start: demands.windowStart })
      .from(contracts)
      .innerJoin(demands, eq(demands.id, contracts.demandId))
      .where(eq(contracts.id, job.contractId)))[0];
  const inspected = await db.select().from(inspections).where(eq(inspections.contractId, job.contractId));
  // A combined order cannot be collected until every part's payment is settled.
  const combined = window ? await combinedPayments(window.demandId) : null;
  return Math.max(job.fundedAt ?? 0, lot?.readyDate ?? 0, window?.start ?? 0, combined?.settledAt ?? 0, ...inspected.map((i) => i.completedAt ?? i.dueAt));
}

/** Whether collecting this order would be refused for now, through no fault of the driver's. */
async function heldForPayment(contractId: string): Promise<boolean> {
  const demandId = (await db.select({ id: contracts.demandId }).from(contracts).where(eq(contracts.id, contractId)))[0]?.id;
  return demandId ? ((await combinedPayments(demandId))?.unpaid ?? false) : false;
}

/** Tell the driver time is nearly up, and ask the farmer whether the produce has in fact gone. */
async function warnLateDriver(job: DeliveryJob): Promise<void> {
  const driver = await getDriverById(job.driverId!);
  if (driver) await queueSms({ phone: driver.phone, locale: driver.locale, templateKey: 'sms.driverDue', params: { code: job.jobCode }, lotId: job.lotId });
  const farmer = await getFarmerById(job.farmerId);
  if (farmer) {
    await queueSms({ phone: farmer.phone, locale: farmer.locale, templateKey: 'sms.driverDueFarmer', params: { code: job.jobCode }, contractId: job.contractId, lotId: job.lotId });
  }
}

/** When this driver was warned about this stretch of the job, if they were. */
async function warnedAt(job: DeliveryJob): Promise<number | null> {
  const driver = await getDriverById(job.driverId!);
  if (!driver) return null;
  const sent = await db
    .select({ at: notifications.createdAt })
    .from(notifications)
    .where(and(eq(notifications.phone, driver.phone), eq(notifications.lotId, job.lotId), eq(notifications.templateKey, 'sms.driverDue')))
    .orderBy(desc(notifications.createdAt));
  return sent.find((n) => n.at >= (job.fundedAt ?? 0))?.at ?? null;
}

/**
 * Sweep: drivers who never came. Three quarters of the way through their time they are warned and
 * the farmer is asked; only a warned driver is replaced, a quarter of the time later at the
 * earliest. A driver who reported being at the pickup point came, and one waiting on an inspector
 * is not at fault.
 */
export async function releaseNoShows(now = Date.now()): Promise<number> {
  let released = 0;
  const items = eachOnItsOwn();
  const due = config.DRIVER_PICKUP_DUE_HOURS * 60 * 60 * 1000;
  for (const job of await db.select().from(deliveryJobs).where(eq(deliveryJobs.state, 'FUNDS_HELD'))) {
    await items.run(async () => {
      if (job.fundedAt === null || job.driverId === null) return;
      const waited = now - (await collectionClockStart(job));
      if (waited <= due * 0.75) return;
      if (!(await awaitingCollection(job.contractId)) || (await heldForPayment(job.contractId))) return;
      const arrived = (await db.select().from(lotEvents).where(and(eq(lotEvents.lotId, job.lotId), eq(lotEvents.type, 'DRIVER_AT_PICKUP'))))
        .some((e) => {
          const p = (typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload) as { jobId?: string; driverId?: string } | null;
          return p?.jobId === job.id && p.driverId === job.driverId;
        });
      if (arrived || (await openInspection(job.contractId))) return;
      const warned = await warnedAt(job);
      if (warned === null) {
        await warnLateDriver(job);
        return;
      }
      if (waited <= due || now - warned < due / 4) return;
      if (await giveBack(job, 'no_show')) released += 1;
    }, { stillDue: async () => (await getJob(job.id)).state === 'FUNDS_HELD' });
  }
  items.done();
  return released;
}

/** Contracts whose produce is already on a truck must not be refunded as missed pickups. */
export async function contractsWithGoodsInTransit(): Promise<Set<string>> {
  return new Set(
    (await db
            .select({ contractId: deliveryJobs.contractId })
            .from(deliveryJobs)
            .where(inArray(deliveryJobs.state, ['PICKED_UP', 'ARRIVED', 'DELIVERED', 'PAID'])))
      .map((r) => r.contractId),
  );
}

export async function jobSummary(job: DeliveryJob): Promise<{
  commodityCode: string;
  quantityKg: number;
}> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, job.contractId)))[0]!;
  return { commodityCode: getCommodityById(contract.commodityId).code, quantityKg: contract.quantityKg };
}

/**
 * The side-hustle directory (D-037): every ONLINE driver with vehicle, routes,
 * and whether they're currently on a job — buyers and sellers browse this to
 * call or hire directly.
 */
export async function listAvailableDrivers(): Promise<Array<{
  id: string;
  name: string;
  phone: string;
  regionCode: string;
  vehicleClassCode: string;
  routeRegions: string[];
  busy: boolean;
}>> {
  const busy = await busyDriverIds();
  const paused = await pausedDrivers();
  return (await db
      .select()
      .from(drivers)
      .where(eq(drivers.active, true)))
    .filter((d) => !paused.has(d.id))
    .map((d) => ({
      id: d.id,
      name: d.name,
      phone: d.phone,
      regionCode: d.regionCode,
      vehicleClassCode: d.vehicleClassCode,
      routeRegions: driverRouteRegions(d),
      busy: busy.has(d.id),
    }))
    .sort((a, b) => Number(a.busy) - Number(b.busy) || a.name.localeCompare(b.name));
}

/**
 * A job the farmer's ask is still riding on. "No driver" is not one: the search came to
 * nothing, and a farmer left waiting must be able to ask again (the buyer is told, and can
 * look for a driver again or collect it themselves).
 */
const ASK_STILL_LIVE = LIVE_JOB_STATES.filter((state) => state !== 'NO_DRIVER') as readonly string[];

/** An ask the buyer has not acted on is taken as waiting for this long; after it the farmer may ask again. */
const SUGGESTION_WAITS_MS = 24 * 60 * 60 * 1000;

/**
 * Which of these orders have a transport request from the farmer still in play
 * (D-037), so a screen does not offer "ask for transport" again after every
 * refresh, and does offer it again when asking came to nothing. True when:
 *  - the farmer asked within the last day and no transport job has been made
 *    since (the buyer has not answered yet), or
 *  - the job made after the ask is still alive (not cancelled, not "no driver").
 * From the lot's own history: a TRANSPORT_SUGGESTED event naming the order, or
 * (events written before they carried the order's id) one on its lot made
 * after the order was.
 */
export async function contractsWithTransportSuggested(orders: Array<Pick<Contract, 'id' | 'lotId' | 'createdAt'>>, now = Date.now()): Promise<Set<string>> {
  const out = new Set<string>();
  if (orders.length === 0) return out;
  const events = (await db
      .select()
      .from(lotEvents)
      .where(and(eq(lotEvents.type, 'TRANSPORT_SUGGESTED'), inArray(lotEvents.lotId, [...new Set(orders.map((o) => o.lotId))]))));
  const askedAt = new Map<string, number>(); // order → the latest ask
  for (const ev of events) {
    let about: string | undefined;
    try {
      about = ev.payload ? (JSON.parse(ev.payload) as { contractId?: string }).contractId : undefined;
    } catch {
      about = undefined;
    }
    for (const o of orders) {
      if (about ? about === o.id : ev.lotId === o.lotId && ev.createdAt >= o.createdAt) askedAt.set(o.id, Math.max(askedAt.get(o.id) ?? 0, ev.createdAt));
    }
  }
  if (askedAt.size === 0) return out;
  const jobs = (await db.select().from(deliveryJobs).where(inArray(deliveryJobs.contractId, [...askedAt.keys()])));
  for (const [orderId, asked] of askedAt) {
    const since = jobs.filter((j) => j.contractId === orderId && j.createdAt >= asked).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (since ? ASK_STILL_LIVE.includes(since.state) : now - asked < SUGGESTION_WAITS_MS) out.add(orderId);
  }
  return out;
}

/**
 * Seller-arranged delivery (D-037): the FARMER asks for a driver; nothing moves
 * until the buyer approves and funds it. A trace event + a buyer alert with the
 * cheapest quote — no schema, no money.
 */
export async function suggestTransport(contractId: string, farmerId: string): Promise<void> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) throw notFound('contract');
  if (contract.farmerId !== farmerId) throw new DomainError('Not your contract', 'FORBIDDEN', 403);
  if (contract.state !== 'FUNDS_HELD') {
    throw new DomainError('Delivery can be arranged once the buyer hold is secured', 'INVALID_STATE', 409);
  }
  const existing = await getJobForContract(contractId);
  if (existing && ASK_STILL_LIVE.includes(existing.state)) {
    throw new DomainError('A transport job already exists for this contract', 'JOB_EXISTS', 409);
  }

  const farmer = await getFarmerById(farmerId);
  const lot = (await db.select().from(lots).where(eq(lots.id, contract.lotId)))[0]!;
  const cheapest = (await quoteTransportOptions(contractId))[0];
  await db.transaction(async (tx) => {
        await appendLotEvent(tx, {
                lotId: contract.lotId,
                type: 'TRANSPORT_SUGGESTED',
                actorType: 'farmer',
                actorId: farmerId,
                // contractId: a lot can be sold in parts, so the event says which order it is about.
                payload: cheapest
                  ? { contractId, vehicleClass: cheapest.vehicleClass.code, distanceKm: cheapest.distanceKm, quoteAmount: cheapest.quoteAmount }
                  : { contractId },
              });
      });
  await queueBuyerNotification({
        buyerId: contract.buyerId,
        templateKey: 'notif.transportSuggested',
        params: {
          farmer: farmer?.name ?? 'The farmer',
          lotCode: lot.lotCode,
          fee: cheapest ? formatGhs(cheapest.quoteAmount) : '—',
        },
        contractId,
        lotId: contract.lotId,
      });
}
