import {
  reputationMap,
  verificationMap,
  acceptJob,
  confirmJobDelivery,
  confirmJobPickup,
  driverArrived,
  driverAtPickup,
  driverDeparted,
  declineJob,
  DomainError,
  driverRouteRegions,
  getBuyerById,
  getContract,
  getDemand,
  getDriverById,
  getFarmerById,
  getLot,
  getRegion,
  getJobForContract,
  cancelWaitingJob,
  headedTo,
  isReturnLoad,
  jobSummary,
  listAvailableDrivers,
  listJobsForDriver,
  listOffersForDriver,
  listOpenRequestsForDriver,
  listVehicleClasses,
  pausedUntil,
  quoteTransportOptions,
  releaseJob,
  requestTransport,
  retryDispatch,
  shareDriverLocation,
  stopSharingLocation,
  t,
  updateDriverProfile,
  type DeliveryJob,
} from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const requestTransportSchema = z
  .object({ vehicleClassCode: z.string().optional(), preferredDriverId: z.string().optional() })
  .default({});
const profileSchema = z.object({
  vehicleClassCode: z.string().optional(),
  active: z.boolean().optional(),
  routeRegions: z.array(z.string()).max(16).optional(),
  locale: z.string().optional(), // SMS + call language (D-040)
});

// States in which a driver is carrying (or about to collect) this load.
const WORKING_STATES = new Set<DeliveryJob['state']>(['ASSIGNED', 'FUNDS_HELD', 'PICKED_UP', 'ARRIVED']);

/**
 * Where the load starts and ends, in words a driver can judge an offer by.
 * District, region and community are fine on an offer the driver has not
 * taken; the landmark ("behind the Methodist school") finds one farmer's
 * gate, so only the driver the job is assigned to sees it, and only while
 * the job is live.
 */
async function jobPlaces(job: DeliveryJob, viewerDriverId?: string) {
  const lot = await getLot(job.lotId).catch(() => undefined);
  const farmer = lot ? await getFarmerById(lot.farmerId) : undefined;
  const contract = await getContract(job.contractId).catch(() => undefined);
  const demand = contract?.demandId ? await getDemand(contract.demandId).catch(() => undefined) : undefined;
  const buyer = !demand && contract ? await getBuyerById(contract.buyerId) : undefined;
  const regionName = (code: string | null | undefined) => (code ? t('en', getRegion(code).nameKey) : null);
  const assignedToViewer = Boolean(viewerDriverId && job.driverId === viewerDriverId && WORKING_STATES.has(job.state));
  return {
    pickup: lot
      ? {
          regionName: regionName(lot.regionCode),
          district: farmer?.district ?? null,
          community: lot.community ?? null,
          landmark: assignedToViewer ? (lot.landmark ?? null) : null,
        }
      : null,
    dropoff: { regionName: regionName(demand?.regionCode ?? buyer?.regionCode) },
  };
}

async function jobView(job: DeliveryJob, viewerDriverId?: string) {
  const driver = job.driverId ? await getDriverById(job.driverId) : undefined;
  const { commodityCode, quantityKg } = await jobSummary(job);
  const places = await jobPlaces(job, viewerDriverId);
  return {
    id: job.id,
    jobCode: job.jobCode,
    contractId: job.contractId,
    lotId: job.lotId,
    state: job.state,
    vehicleClassCode: job.vehicleClassCode,
    vehicleClassName: t('en', `vehicle.${job.vehicleClassCode}`),
    distanceKm: job.distanceKm,
    quoteAmount: job.quoteAmount,
    commodityCode,
    quantityKg,
    driver: driver ? { name: driver.name, phone: driver.phone } : null,
    assignedAt: job.assignedAt,
    pickedUpAt: job.pickedUpAt,
    deliveredAt: job.deliveredAt,
    paidAt: job.paidAt,
    createdAt: job.createdAt,
    pickup: places.pickup,
    dropoff: places.dropoff,
  };
}

export async function logisticsRoutes(app: FastifyInstance): Promise<void> {
  // ---- Buyer side ----
  // Instant quotes for every vehicle class that fits the load — the buyer picks.
  app.get('/contracts/:id/transport-quote', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    const contract = await getContract(id);
    if (contract.buyerId !== req.user.sub) throw new DomainError('Not your contract', 'FORBIDDEN', 403);
    return {
      quotes: (await quoteTransportOptions(id)).map((quote) => ({
        vehicleClassCode: quote.vehicleClass.code,
        vehicleClassName: t('en', quote.vehicleClass.nameKey),
        capacityKg: quote.vehicleClass.capacityKg,
        baseFee: quote.vehicleClass.baseFee,
        perKmRate: quote.vehicleClass.perKmRate,
        distanceKm: quote.distanceKm,
        quoteAmount: quote.quoteAmount,
      })),
    };
  });

  app.post('/contracts/:id/transport', { preHandler: [app.authBuyer] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { vehicleClassCode, preferredDriverId } = requestTransportSchema.parse(req.body ?? {});
    const job = await requestTransport(id, req.user.sub, vehicleClassCode, preferredDriverId);
    return reply.code(201).send({ job: await jobView(job) });
  });

  // The side-hustle directory (D-037): online drivers, browsable by buyers AND
  // sellers — call to inquire, or hire directly on a funded contract.
  app.get('/drivers/available', { preHandler: [app.authBuyerOrFarmer] }, async () => {
    const classes = new Map((await listVehicleClasses()).map((v) => [v.code, v]));
    const available = await listAvailableDrivers();
    const standing = await verificationMap('driver', available.map((d) => d.id));
    const reputation = await reputationMap('driver', available.map((d) => d.id));
    return {
      drivers: available.map((d) => {
        const vc = classes.get(d.vehicleClassCode);
        return {
          ...d,
          verification: standing.get(d.id),
          rating: reputation.get(d.id),
          vehicleClassName: vc ? t('en', vc.nameKey) : d.vehicleClassCode,
          capacityKg: vc?.capacityKg ?? 0,
        };
      }),
    };
  });

  app.get('/contracts/:id/transport', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    const contract = await getContract(id);
    if (contract.buyerId !== req.user.sub) throw new DomainError('Not your contract', 'FORBIDDEN', 403);
    const job = await getJobForContract(id);
    return { job: job ? await jobView(job) : null };
  });

  // Stop looking for a driver; any fee held goes back.
  app.post('/jobs/:id/cancel', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    const job = await cancelWaitingJob(id, req.user.sub);
    return { ok: true, state: job.state };
  });

  app.post('/jobs/:id/retry-dispatch', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    return { job: await jobView(await retryDispatch(id, req.user.sub)) };
  });

  app.post('/jobs/:id/deliver', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    const job = await confirmJobDelivery(id, req.user.sub);
    return { job: await jobView(job) };
  });

  // ---- Driver side (same domain calls the USSD screens make) ----
  app.get('/driver/jobs', { preHandler: [app.authDriver] }, async (req) => {
    const driverId = req.user.sub;
    const from = await headedTo(driverId);
    return {
      // Set when the driver has left jobs too often: no new offers until then.
      pausedUntil: await pausedUntil(driverId),
      offers: await Promise.all((await listOffersForDriver(driverId)).map(async (o) => ({
                jobId: o.jobId,
                expiresAt: o.expiresAt,
                ...await jobView(o.job, driverId),
              }))),
      // Read-only queue behind the sequential dispatcher (D-023) — the board's
      // "open requests" section.
      // `returnLoad`: it starts near where the current or last trip ends; those come first.
      openRequests: (await Promise.all((await listOpenRequestsForDriver(driverId)).map(async (j) => ({ ...(await jobView(j, driverId)), returnLoad: isReturnLoad(j, from) }))))
        .sort((a, b) => Number(b.returnLoad) - Number(a.returnLoad)),
      jobs: await Promise.all((await listJobsForDriver(driverId)).map((j) => jobView(j, driverId))),
    };
  });

  app.get('/driver/profile', { preHandler: [app.authDriver] }, async (req) => {
    const driver = await getDriverById(req.user.sub);
    if (!driver) throw new DomainError('Driver not found', 'NOT_FOUND', 404);
    return {
      profile: {
        name: driver.name,
        phone: driver.phone,
        regionCode: driver.regionCode,
        vehicleClassCode: driver.vehicleClassCode,
        active: driver.active,
        routeRegions: driverRouteRegions(driver),
        locale: driver.locale,
      },
    };
  });

  app.put('/driver/profile', { preHandler: [app.authDriver] }, async (req) => {
    const input = profileSchema.parse(req.body ?? {});
    const driver = await updateDriverProfile(req.user.sub, input);
    return {
      profile: {
        name: driver.name,
        phone: driver.phone,
        regionCode: driver.regionCode,
        vehicleClassCode: driver.vehicleClassCode,
        active: driver.active,
        routeRegions: driverRouteRegions(driver),
        locale: driver.locale,
      },
    };
  });

  app.post('/jobs/:id/accept', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    const job = await acceptJob(id, req.user.sub);
    return { job: await jobView(job, req.user.sub) };
  });

  app.post('/jobs/:id/decline', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    await declineJob(id, req.user.sub);
    return { ok: true };
  });

  // The driver's own choice to let the buyer and farmer follow them; the page posts while it is open.
  app.post('/jobs/:id/location', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    const { start, ...point } = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), start: z.boolean().optional() }).parse(req.body ?? {});
    await shareDriverLocation(id, req.user.sub, point, { start });
    return { ok: true };
  });
  app.delete('/jobs/:id/location', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    await stopSharingLocation(id, req.user.sub);
    return { ok: true };
  });

  // "I cannot make it": allowed once funded and before loading.
  app.post('/jobs/:id/release', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    await releaseJob(id, req.user.sub);
    return { ok: true, pausedUntil: await pausedUntil(req.user.sub) };
  });

  app.post('/jobs/:id/pickup', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    const job = await confirmJobPickup(id, req.user.sub);
    return { job: await jobView(job, req.user.sub) };
  });

  // Phase 3 (vision §10.4): the driver's other milestones.
  app.post('/jobs/:id/at-pickup', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    return { job: await jobView(await driverAtPickup(id, req.user.sub), req.user.sub) };
  });
  app.post('/jobs/:id/departed', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    return { job: await jobView(await driverDeparted(id, req.user.sub), req.user.sub) };
  });
  app.post('/jobs/:id/arrived', { preHandler: [app.authDriver] }, async (req) => {
    const { id } = req.params as { id: string };
    return { job: await jobView(await driverArrived(id, req.user.sub), req.user.sub) };
  });
}
