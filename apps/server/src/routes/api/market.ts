import {
  reputationMap,
  verificationMap,
  db,
  DomainError,
  getCommodityById,
  getRegion,
  getUnitById,
  haversineKm,
  listAllMarketPrices,
  resolvePoint,
  schema,
  t,
  mediaUrl,
} from '@ftm/core';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * The marketplace browse view (prototype Frame 01): every open lot as a card a
 * buyer can bid on. "Bidding" is our demand+engine model — the card's action
 * pre-fills a demand — so this endpoint only reads; no new write paths.
 */
export async function marketRoutes(app: FastifyInstance): Promise<void> {
  // The list, or one lot by id (`GET /market/lots/:id`, the same card: 404 once it is off the market).
  const lotCards = async (req: FastifyRequest, onlyId?: string) => {
    const buyer = (await db.select().from(schema.buyers).where(eq(schema.buyers.id, req.user.sub)))[0];
    const buyerPoint = resolvePoint(buyer?.gpsLat ?? null, buyer?.gpsLng ?? null, buyer?.regionCode ?? 'GREATER_ACCRA');
    const now = Date.now();

    // What the page shows, in six queries however many lots there are. One lookup per lot for
    // the farmer, the unit, the photo, the prices and the bids made it 300 round trips for a
    // full page, one after another on the single database connection: seconds, on every refresh.
    const open = (await db
              .select()
              .from(schema.lots)
              .where(and(inArray(schema.lots.status, ['registered', 'matched']), gt(schema.lots.remainingKg, 0), onlyId ? eq(schema.lots.id, onlyId) : undefined))
              .orderBy(desc(schema.lots.createdAt))
              .limit(60));
    const lotIds = open.map((l) => l.id);
    const farmerIds = [...new Set(open.map((l) => l.farmerId))];
    const [farmerRows, photoRows, priceRows, offerRows] = lotIds.length
      ? await Promise.all([
          db.select().from(schema.farmers).where(inArray(schema.farmers.id, farmerIds)),
          // Listing photos only (pickup photos carry a contract), newest first.
          db.select().from(schema.photos).where(and(inArray(schema.photos.lotId, lotIds), isNull(schema.photos.contractId))).orderBy(desc(schema.photos.createdAt)),
          listAllMarketPrices(),
          db.select().from(schema.offers).where(and(inArray(schema.offers.lotId, lotIds), eq(schema.offers.status, 'open'))),
        ])
      : [[], [], [], []];
    const farmerById = new Map(farmerRows.map((f) => [f.id, f]));
    const farmerStanding = await verificationMap('farmer', farmerIds);
    const farmerRating = await reputationMap('farmer', farmerIds);
    const photoByLot = new Map<string, (typeof photoRows)[number]>();
    for (const p of photoRows) if (!photoByLot.has(p.lotId)) photoByLot.set(p.lotId, p);
    const pricesByCrop = new Map<string, number[]>();
    for (const p of priceRows) pricesByCrop.set(p.commodityId, [...(pricesByCrop.get(p.commodityId) ?? []), p.pricePerKg]);
    const offersByLot = new Map<string, typeof offerRows>();
    for (const o of offerRows) offersByLot.set(o.lotId, [...(offersByLot.get(o.lotId) ?? []), o]);
    const unitOf = (id: string) => {
      try {
        return getUnitById(id); // the registry, already in memory
      } catch {
        return undefined;
      }
    };

    const lots = open.map((l) => {
            const commodity = getCommodityById(l.commodityId);
            const farmer = farmerById.get(l.farmerId);
            const unit = unitOf(l.unitId);
            const kgPerUnit = unit?.kgPerUnit ?? 0;

            const photo = photoByLot.get(l.id);
            const prices = pricesByCrop.get(l.commodityId) ?? [];
            const marketAvgPerKg = prices.length ? Math.round(prices.reduce((s, p) => s + p, 0) / prices.length) : null;
            const pricePerKg = l.askingPricePerKg ?? marketAvgPerKg;
            const threads = offersByLot.get(l.id) ?? [];
            const mine = threads.find((o) => o.buyerId === req.user.sub);

            return {
              id: l.id,
              lotCode: l.lotCode,
              status: l.status,
              commodityCode: commodity.code,
              commodityName: t('en', commodity.nameKey),
              clockType: commodity.clockType,
              // A future ready date is a forward listing; anything ready now trades same-day.
              listingType: l.readyDate > now + 24 * 60 * 60 * 1000 ? 'FORWARD' : 'SAME_DAY',
              declaredBand: l.declaredBand,
              // False = the farmer was not asked (short voice listing): show "not yet graded", not the band.
              qualityDeclared: l.qualityDeclared,
              remainingKg: l.remainingKg,
              unitCode: unit?.code ?? null,
              unitName: unit ? t('en', unit.nameKey) : 'unit',
              kgPerUnit,
              // Whole units only, the same sum a bid is checked against: never a bag that is not there.
              unitsRemaining: kgPerUnit > 0 ? Math.floor(l.remainingKg / kgPerUnit + 1e-9) : null,
              pricePerKg,
              pricePerUnit: l.askingPricePerUnit ?? (pricePerKg !== null && kgPerUnit > 0 ? Math.round(pricePerKg * kgPerUnit) : null),
              // Phase 1: the farmer's own price per unit, where the produce is, and the live negotiation.
              askingPricePerUnit: l.askingPricePerUnit,
              harvestedAt: l.harvestedAt,
              community: l.community,
              landmark: l.landmark,
              expiresAt: l.expiresAt,
              openBids: threads.length,
              myOffer: mine ? { id: mine.id, status: mine.status, turn: mine.turn } : null,
              priceSource: l.askingPricePerKg !== null ? 'asking' : marketAvgPerKg !== null ? 'market' : null,
              fairPrice: pricePerKg !== null && marketAvgPerKg !== null && pricePerKg <= marketAvgPerKg,
              farmerName: farmer?.name ?? null,
              farmerVerification: farmer ? (farmerStanding.get(farmer.id) ?? null) : null,
              farmerRating: farmer ? (farmerRating.get(farmer.id) ?? null) : null,
              channel: l.channel,
              photoUrl: photo ? mediaUrl(photo.path) : null,
              // USSD/IVR farmers may not read SMS — buyers call them directly to
              // negotiate (D-036). Web sellers are reachable in-app; no phone shown.
              farmerPhone: l.channel !== 'web' ? (farmer?.phone ?? null) : null,
              district: farmer?.district ?? null,
              regionCode: l.regionCode,
              regionName: t('en', getRegion(l.regionCode).nameKey),
              distanceKm: Math.round(haversineKm(resolvePoint(l.gpsLat, l.gpsLng, l.regionCode), buyerPoint)),
              readyDate: l.readyDate,
              createdAt: l.createdAt,
            };
          });

    return lots;
  };

  app.get('/market/lots', { preHandler: [app.authBuyer] }, async (req) => ({ lots: await lotCards(req) }));

  app.get('/market/lots/:id', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    const lot = (await lotCards(req, id))[0];
    if (!lot) throw new DomainError('This lot is no longer on the market', 'NOT_FOUND', 404);
    return { lot };
  });
}
