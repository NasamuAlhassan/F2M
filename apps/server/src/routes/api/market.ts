import {
  estimatePrice,
  AVAILABLE_LOCALES,
  reputationMap,
  verificationMap,
  db,
  DomainError,
  getCommodityById,
  getRegion,
  getUnitById,
  haversineKm,
  listAllMarketPrices,
  listVehicleClasses,
  priceGuidance,
  resolvePoint,
  schema,
  t,
  mediaUrl,
  transportFare,
} from '@ftm/core';
import { and, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const PAGE_SIZE = 60;
const SIMILAR_LOTS = 4;
const ON_THE_MARKET = ['registered', 'matched'] as const;

/** `crop=MAIZE,RICE` — a comma-separated list, upper-cased. */
const codeList = z
  .string()
  .optional()
  .transform((v) => new Set((v ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)));

const searchQuery = z.object({
  q: z.string().trim().max(100).optional(),
  crop: codeList,
  grade: codeList,
  region: codeList,
  type: z.enum(['perishable', 'storable']).optional(),
  when: z.enum(['now', 'later']).optional(),
  km: z.coerce.number().positive().optional(),
  minKg: z.coerce.number().positive().optional(),
  maxPrice: z.coerce.number().int().positive().optional(), // pesewas per kg
  verified: z.enum(['1', 'true']).optional(),
  sort: z.enum(['newest', 'nearest', 'largest', 'cheapest']).default('newest'),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE).default(PAGE_SIZE),
  offset: z.coerce.number().int().min(0).default(0),
});
type Search = z.infer<typeof searchQuery>;

type LotRow = typeof schema.lots.$inferSelect;
/** A lot with the facts search and sort read, before the page's photos, offers and ratings are fetched. */
interface Candidate {
  lot: LotRow;
  farmer: typeof schema.farmers.$inferSelect | undefined;
  pricePerKg: number | null;
  marketAvgPerKg: number | null;
  distanceKm: number;
}

async function buyerPointOf(buyerId: string) {
  const buyer = (await db.select().from(schema.buyers).where(eq(schema.buyers.id, buyerId)))[0];
  return resolvePoint(buyer?.gpsLat ?? null, buyer?.gpsLng ?? null, buyer?.regionCode ?? 'GREATER_ACCRA');
}

const unitOf = (id: string) => {
  try {
    return getUnitById(id); // the registry, already in memory
  } catch {
    return undefined;
  }
};

/** Every open lot (or one), newest first, with its seller, price and distance from this buyer. */
async function openLots(buyerId: string, onlyId?: string): Promise<Candidate[]> {
  const buyerPoint = await buyerPointOf(buyerId);
  const open = await db
    .select()
    .from(schema.lots)
    .where(and(inArray(schema.lots.status, [...ON_THE_MARKET]), gt(schema.lots.remainingKg, 0), onlyId ? eq(schema.lots.id, onlyId) : undefined))
    .orderBy(desc(schema.lots.createdAt));
  if (open.length === 0) return [];
  const [farmerRows, priceRows] = await Promise.all([
    db.select().from(schema.farmers).where(inArray(schema.farmers.id, [...new Set(open.map((l) => l.farmerId))])),
    listAllMarketPrices(),
  ]);
  const farmerById = new Map(farmerRows.map((f) => [f.id, f]));
  const pricesByCrop = new Map<string, number[]>();
  // Never the seed's sample figures: they would price a lot and call it fair on nobody's word.
  for (const p of priceRows) if (!p.sample) pricesByCrop.set(p.commodityId, [...(pricesByCrop.get(p.commodityId) ?? []), p.pricePerKg]);
  // A crop no market has reported takes the figure from recent deals and reports, where there are any.
  for (const commodityId of new Set(open.map((l) => l.commodityId))) {
    if (pricesByCrop.has(commodityId)) continue;
    const live = await estimatePrice(commodityId);
    if (live && live.confidence !== 'reference') pricesByCrop.set(commodityId, [live.pricePerKg]);
  }

  return open.map((lot) => {
    const prices = pricesByCrop.get(lot.commodityId) ?? [];
    const marketAvgPerKg = prices.length ? Math.round(prices.reduce((s, p) => s + p, 0) / prices.length) : null;
    return {
      lot,
      farmer: farmerById.get(lot.farmerId),
      marketAvgPerKg,
      pricePerKg: lot.askingPricePerKg ?? marketAvgPerKg,
      distanceKm: Math.round(haversineKm(resolvePoint(lot.gpsLat, lot.gpsLng, lot.regionCode), buyerPoint)),
    };
  });
}

/** Everything a buyer might type for a lot, including the crop's name in each interface language. */
function searchText({ lot, farmer }: Candidate): string {
  const commodity = getCommodityById(lot.commodityId);
  const cropNames = AVAILABLE_LOCALES.map((l) => t(l.code, commodity.nameKey));
  return [...cropNames, farmer?.name, t('en', getRegion(lot.regionCode).nameKey), farmer?.district, lot.community, lot.lotCode]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

async function search(buyerId: string, s: Search): Promise<{ page: Candidate[]; total: number }> {
  const words = (s.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const soon = Date.now() + 24 * 60 * 60 * 1000;
  let found = (await openLots(buyerId)).filter((c) => {
    const { lot } = c;
    const commodity = getCommodityById(lot.commodityId);
    if (s.crop.size && !s.crop.has(commodity.code)) return false;
    if (s.region.size && !s.region.has(lot.regionCode)) return false;
    // A lot whose farmer was never asked about quality has no grade to match.
    if (s.grade.size && (!lot.qualityDeclared || !s.grade.has(lot.declaredBand))) return false;
    if (s.type && commodity.clockType !== s.type) return false;
    if (s.when && (lot.readyDate > soon ? 'later' : 'now') !== s.when) return false;
    if (s.km !== undefined && c.distanceKm > s.km) return false;
    if (s.minKg !== undefined && lot.remainingKg < s.minKg) return false;
    if (s.maxPrice !== undefined && (c.pricePerKg === null || c.pricePerKg > s.maxPrice)) return false;
    if (words.length) {
      const text = searchText(c);
      if (!words.every((w) => text.includes(w))) return false;
    }
    return true;
  });
  if (s.verified) {
    const standing = await verificationMap('farmer', found.map((c) => c.lot.farmerId));
    found = found.filter((c) => standing.get(c.lot.farmerId)?.level === 'verified');
  }
  // `found` is newest first and the sort is stable, so ties stay newest first.
  if (s.sort === 'nearest') found.sort((a, b) => a.distanceKm - b.distanceKm);
  if (s.sort === 'largest') found.sort((a, b) => b.lot.remainingKg - a.lot.remainingKg);
  if (s.sort === 'cheapest') found.sort((a, b) => (a.pricePerKg ?? Infinity) - (b.pricePerKg ?? Infinity));
  return { page: found.slice(s.offset, s.offset + s.limit), total: found.length };
}

/**
 * The cards for one page of lots. A fixed number of queries however many lots there are: one lookup
 * per lot made it hundreds of round trips on the single database connection, on every refresh.
 */
async function cards(buyerId: string, page: Candidate[]) {
  if (page.length === 0) return [];
  const lotIds = page.map((c) => c.lot.id);
  const farmerIds = [...new Set(page.map((c) => c.lot.farmerId))];
  const [photoRows, offerRows, farmerStanding, farmerRating] = await Promise.all([
    // Listing photos only (pickup photos carry a contract), newest first.
    db.select().from(schema.photos).where(and(inArray(schema.photos.lotId, lotIds), isNull(schema.photos.contractId))).orderBy(desc(schema.photos.createdAt)),
    db.select().from(schema.offers).where(and(inArray(schema.offers.lotId, lotIds), eq(schema.offers.status, 'open'))),
    verificationMap('farmer', farmerIds),
    reputationMap('farmer', farmerIds),
  ]);
  const photoByLot = new Map<string, (typeof photoRows)[number]>();
  for (const p of photoRows) if (!photoByLot.has(p.lotId)) photoByLot.set(p.lotId, p);
  const offersByLot = new Map<string, typeof offerRows>();
  for (const o of offerRows) offersByLot.set(o.lotId, [...(offersByLot.get(o.lotId) ?? []), o]);
  const now = Date.now();

  return page.map(({ lot: l, farmer, pricePerKg, marketAvgPerKg, distanceKm }) => {
    const commodity = getCommodityById(l.commodityId);
    const unit = unitOf(l.unitId);
    const kgPerUnit = unit?.kgPerUnit ?? 0;
    const photo = photoByLot.get(l.id);
    const threads = offersByLot.get(l.id) ?? [];
    const mine = threads.find((o) => o.buyerId === buyerId);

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
      distanceKm,
      readyDate: l.readyDate,
      createdAt: l.createdAt,
    };
  });
}

/** What a buyer weighs on one listing beyond its card: photos, the seller's record, the market and the haul. */
async function listingDetail(buyerId: string, c: Candidate, forKg: number) {
  const { lot, farmer, distanceKm } = c;
  const commodity = getCommodityById(lot.commodityId);
  const unit = unitOf(lot.unitId);
  const [photos, completed, vehicles, guidance, everyOpen] = await Promise.all([
    db.select().from(schema.photos).where(and(eq(schema.photos.lotId, lot.id), isNull(schema.photos.contractId))).orderBy(desc(schema.photos.createdAt)),
    db.select({ id: schema.contracts.id }).from(schema.contracts).where(and(eq(schema.contracts.farmerId, lot.farmerId), inArray(schema.contracts.state, ['RECEIVED', 'SETTLED']))),
    listVehicleClasses(),
    priceGuidance({ commodityCode: commodity.code, side: 'buy', unitCode: unit?.code, regionCode: lot.regionCode, price: lot.askingPricePerUnit }),
    openLots(buyerId),
  ]);

  return {
    photos: photos.map((p) => mediaUrl(p.path)),
    seller: {
      completedOrders: completed.length,
      memberSince: farmer?.createdAt ?? null,
      otherOpenLots: everyOpen.filter((o) => o.lot.farmerId === lot.farmerId && o.lot.id !== lot.id).length,
    },
    // The market's recent range for this crop, and where the farmer's asking price sits in it.
    price: guidance,
    // One trip from the farm to the buyer's own location at the published rates. The order's quote
    // uses its delivery address, so this is a guide. No option means it needs more than one trip.
    transport: {
      distanceKm,
      forKg,
      options: vehicles
        .filter((v) => v.capacityKg >= forKg)
        .map((v) => ({ vehicleClassCode: v.code, name: t('en', v.nameKey), capacityKg: v.capacityKg, fee: transportFare(v, distanceKm) })),
    },
    similar: await cards(
      buyerId,
      everyOpen
        .filter((o) => o.lot.commodityId === lot.commodityId && o.lot.id !== lot.id)
        .sort((a, b) => a.distanceKm - b.distanceKm)
        .slice(0, SIMILAR_LOTS),
    ),
  };
}

/**
 * The marketplace browse view (prototype Frame 01): every open lot as a card a
 * buyer can bid on. "Bidding" is our demand+engine model — the card's action
 * pre-fills a demand — so this endpoint only reads; no new write paths.
 */
export async function marketRoutes(app: FastifyInstance): Promise<void> {
  // Search over every open lot. With no parameters: the newest page.
  app.get('/market/lots', { preHandler: [app.authBuyer] }, async (req) => {
    const s = searchQuery.parse(req.query);
    const { page, total } = await search(req.user.sub, s);
    const next = s.offset + page.length;
    return { lots: await cards(req.user.sub, page), total, nextOffset: next < total ? next : null };
  });

  // One lot: the same card as in the list, plus its detail. 404 once it is off the market.
  // `?kg=` prices the haul for part of the lot.
  app.get('/market/lots/:id', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    const { kg } = z.object({ kg: z.coerce.number().positive().optional() }).parse(req.query);
    const found = (await openLots(req.user.sub, id))[0];
    if (!found) throw new DomainError('This lot is no longer on the market', 'NOT_FOUND', 404);
    const forKg = Math.min(kg ?? found.lot.remainingKg, found.lot.remainingKg);
    return { lot: (await cards(req.user.sub, [found]))[0]!, detail: await listingDetail(req.user.sub, found, forKg) };
  });
}
