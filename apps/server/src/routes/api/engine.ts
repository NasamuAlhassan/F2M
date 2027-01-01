import {
  acceptOfferAndHold,
  acceptOfferThread,
  describeOffer,
  describeOffers,
  getOffer,
  listOffersForBuyer,
  AVAILABLE_LOCALES,
  assessLotForDemand,
  bestBand,
  config,
  contractPriceTerms,
  db,
  DomainError,
  fitForContractFrom,
  formatGhs,
  getCommodityById,
  getContract,
  getFarmerById,
  getLot,
  getRegion,
  phonesVisible,
  listNotificationsForPhone,
  listVoiceCallsForPhone,
  listVehicleClasses,
  matchWhy,
  transportQuoteFor,
  schema,
  scoreBreakdownSchema,
  isLocaleReviewed,
  t,
  tDraft,
  verificationMap,
} from '@ftm/core';
import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

// Phase 1: offers are threads; contractId stays accepted for the older drawer until the web moves.
const simulateSchema = z.object({ offerId: z.string().optional(), contractId: z.string().optional() });
const previewSchema = z.object({ offerId: z.string().optional(), contractId: z.string().optional(), locale: z.string().default('en') });

/** Farmers by id, in one query. */
async function farmersById(ids: string[]) {
  const unique = [...new Set(ids)];
  const rows = unique.length ? await db.select().from(schema.farmers).where(inArray(schema.farmers.id, unique)) : [];
  return new Map(rows.map((f) => [f.id, f]));
}

/**
 * The AI Intent & Auto-Matching Engine's window: the live intent feed (buy
 * orders vs produce listings), the engine's matches with scores and logistics
 * estimates, and the multilingual alert simulation.
 */
export async function engineRoutes(app: FastifyInstance): Promise<void> {
  app.get('/engine/feed', { preHandler: [app.authBuyer] }, async (req) => {
    const buyerId = req.user.sub;

    // The newest 20 on the market, filtered and cut in the database (not every lot ever listed, then cut here).
    const now = Date.now();
    const lotRows = await db
      .select()
      .from(schema.lots)
      .where(and(
            inArray(schema.lots.status, ['registered', 'matched']),
            gt(schema.lots.remainingKg, 0),
            or(isNull(schema.lots.expiresAt), gt(schema.lots.expiresAt, now)),
          ))
      .orderBy(desc(schema.lots.createdAt))
      .limit(20);
    const sellers = await farmersById(lotRows.map((l) => l.farmerId));
    const lots = lotRows.map((l) => {
      const commodity = getCommodityById(l.commodityId);
      const farmer = sellers.get(l.farmerId);
      return {
        lotCode: l.lotCode,
        commodityName: t('en', commodity.nameKey),
        remainingKg: l.remainingKg,
        declaredBand: l.declaredBand,
        qualityDeclared: l.qualityDeclared,
        regionCode: l.regionCode,
        regionName: t('en', getRegion(l.regionCode).nameKey),
        readyDate: l.readyDate,
        farmerName: farmer?.name ?? null,
        createdAt: l.createdAt,
      };
    });

    const demands = (await db
          .select()
          .from(schema.demands)
          .where(and(gt(schema.demands.remainingKg, 0), inArray(schema.demands.status, ['open', 'partially_matched'])))
          .orderBy(desc(schema.demands.createdAt))
          .limit(20))
      .map((d) => {
        const commodity = getCommodityById(d.commodityId);
        const terms = JSON.parse(d.priceTerms) as Record<string, number>;
        return {
          commodityName: t('en', commodity.nameKey),
          remainingKg: d.remainingKg,
          minBand: d.minBand,
          minPricePerKg: terms[d.minBand] ?? 0,
          windowStart: d.windowStart,
          windowEnd: d.windowEnd,
          regionCode: d.regionCode,
          regionName: t('en', getRegion(d.regionCode).nameKey),
          mine: d.buyerId === buyerId,
          createdAt: d.createdAt,
        };
      });

    // The buyer's newest 8 orders, with what each needs read once for all of them.
    const recent = await db
      .select()
      .from(schema.contracts)
      .where(eq(schema.contracts.buyerId, buyerId))
      .orderBy(desc(schema.contracts.createdAt))
      .limit(8);
    const [matchRows, orderFarmers, orderLots, orderDemands, vehicles] = recent.length
      ? await Promise.all([
          db.select().from(schema.matches).where(inArray(schema.matches.id, recent.map((c) => c.matchId))),
          farmersById(recent.map((c) => c.farmerId)),
          db.select().from(schema.lots).where(inArray(schema.lots.id, [...new Set(recent.map((c) => c.lotId))])),
          db.select().from(schema.demands).where(inArray(schema.demands.id, [...new Set(recent.map((c) => c.demandId))])),
          listVehicleClasses(),
        ])
      : [[], new Map(), [], [], []];
    const matchById = new Map(matchRows.map((m) => [m.id, m]));
    const lotById = new Map(orderLots.map((l) => [l.id, l]));
    const demandById = new Map(orderDemands.map((d) => [d.id, d]));
    const matches = recent.map((c) => {
      const match = matchById.get(c.matchId);
      const breakdown = match ? scoreBreakdownSchema.parse(JSON.parse(match.scoreBreakdown)) : null;
      const commodity = getCommodityById(c.commodityId);
      const farmer = orderFarmers.get(c.farmerId);
      const lot = lotById.get(c.lotId);
      const demand = demandById.get(c.demandId);
      // The trip in the cheapest vehicle that carries it (vehicles come cheapest first), as quoteTransportOptions prices it.
      let logisticsEstimate: number | null = null;
      try {
        const vehicle = vehicles.find((v) => v.capacityKg >= c.quantityKg);
        logisticsEstimate = vehicle ? transportQuoteFor(c, lot!, demand!, vehicle).quoteAmount : null;
      } catch {
        logisticsEstimate = null;
      }
      const terms = contractPriceTerms(c);
      // Exact or partial, the gaps, what is missing, and the one-line reason (added; the fields below are as before).
      const fit = fitForContractFrom(c, lot, demand);
      // The five factors the engine scored, and the price gap, for the "F2M matching rules" card.
      const why = breakdown
        ? matchWhy(breakdown, lot && demand ? assessLotForDemand(lot, demand, { supplyKg: c.quantityKg, wantedKg: demand.quantityKg }) : null)
        : null;
      return {
        contractId: c.id,
        state: c.state,
        scorePct: match ? Math.round(match.score * 100) : null,
        commodityName: t('en', commodity.nameKey),
        quantityKg: c.quantityKg,
        bestPricePerKg: terms[bestBand(terms)] ?? 0,
        holdAmount: c.holdAmount,
        farmerId: c.farmerId,
        farmerName: farmer?.name ?? null,
        lotCode: lot?.lotCode ?? null,
        distanceKm: breakdown?.distanceKm ?? null,
        logisticsEstimate,
        createdAt: c.createdAt,
        fit: fit?.fit ?? null,
        gaps: fit?.gaps ?? [],
        missing: fit?.missing ?? [],
        explain: fit?.explain ?? null,
        why,
      };
    });

    const offers = await describeOffers(await listOffersForBuyer(buyerId, 'open'));
    // So the buyer's list can say who has not been verified yet, as the market does.
    const standing = await verificationMap('farmer', matches.map((m) => m.farmerId));
    const marked = matches.map(({ farmerId, ...m }) => ({ ...m, farmerVerification: standing.get(farmerId) ?? null }));
    return { lots, demands, matches: marked, offers, simulateEnabled: config.PAYMENT_PROVIDER === 'mock' && config.simulatorEnabled };
  });

  // The Voice & SMS simulation: render the exact alert templates for a match
  // in any supported locale — what a Twi/Ewe/Dagbani farmer would receive.
  app.get('/engine/alert-preview', { preHandler: [app.authBuyer] }, async (req) => {
    const { offerId, contractId: legacyContractId, locale } = previewSchema.parse(req.query ?? {});
    if (offerId) {
      const offer = await getOffer(offerId);
      if (offer.buyerId !== req.user.sub) throw new DomainError('Not your offer', 'FORBIDDEN', 403);
      const v = await describeOffer(offer);
      const farmer = await getFarmerById(offer.farmerId);
      const lot = await getLot(offer.lotId);
      const params = {
        buyer: v.buyer.company ?? v.buyer.name,
        units: v.current.units,
        unit: tDraft(locale, `unit.${v.lot.unitCode}`),
        commodity: tDraft(locale, `commodity.${v.lot.commodityCode}`),
        price: formatGhs(v.current.pricePerUnit),
        total: formatGhs(v.current.total),
        code: config.USSD_SHORTCODE,
      };
      const smsRecord = farmer ? (await listNotificationsForPhone(farmer.phone, 20)).find((n) => n.templateKey === 'sms.bidReceived' && n.lotId === offer.lotId) : undefined;
      const callRecord = farmer ? (await listVoiceCallsForPhone(farmer.phone, 20)).find((c) => c.flow === 'bid' && c.offerId === offer.id) : undefined;
      return {
        locales: AVAILABLE_LOCALES.map((l) => ({ ...l, reviewed: isLocaleReviewed(l.code) })),
        locale,
        reviewNote: !isLocaleReviewed(locale),
        farmerName: farmer?.name ?? null,
        // As on the market card: a basic-phone seller is called directly; a web seller's number waits for payment.
        farmerPhone: lot.channel !== 'web' ? (farmer?.phone ?? null) : null,
        sms: tDraft(locale, 'sms.bidReceived', params),
        voice: [tDraft(locale, 'voice.bid.intro', params), tDraft(locale, 'voice.bid.menu2', params)],
        smsStatus: smsRecord?.status ?? null,
        callStatus: callRecord?.status ?? null,
      };
    }
    if (!legacyContractId) throw new DomainError('Say which offer to preview', 'VALIDATION', 400);
    const contractId = legacyContractId;
    const contract = await getContract(contractId);
    if (contract.buyerId !== req.user.sub) throw new DomainError('Not your contract', 'FORBIDDEN', 403);
    const farmer = await getFarmerById(contract.farmerId);
    const lot = await getLot(contract.lotId);
    const commodity = getCommodityById(contract.commodityId);
    const buyer = (await db.select().from(schema.buyers).where(eq(schema.buyers.id, contract.buyerId)))[0];
    const terms = contractPriceTerms(contract);
    // tDraft: this drawer is the sanctioned PREVIEW surface (D-040) — it shows
    // machine-drafted text the review gate keeps off real farmer channels.
    const commodityName = tDraft(locale, commodity.nameKey);

    const sms = tDraft(locale, 'sms.newOffer', {
      kg: contract.quantityKg,
      commodity: commodityName,
      price: formatGhs(terms[bestBand(terms)] ?? 0),
      code: config.USSD_SHORTCODE,
    });
    const voice = [
      tDraft(locale, 'voice.offer.intro', {
        kg: contract.quantityKg,
        commodity: commodityName,
        buyer: buyer?.company ?? buyer?.name ?? '',
        amount: formatGhs(contract.holdAmount),
      }),
      tDraft(locale, 'voice.offer.menu'),
    ];

    const smsRecord = farmer
      ? (await listNotificationsForPhone(farmer.phone, 20)).find((n) => n.templateKey === 'sms.newOffer' && n.contractId === contractId)
      : undefined;
    const callRecord = farmer
      ? (await listVoiceCallsForPhone(farmer.phone, 20)).find((c) => c.flow === 'offer' && c.contractId === contractId)
      : undefined;

    return {
      locales: AVAILABLE_LOCALES.map((l) => ({ ...l, reviewed: isLocaleReviewed(l.code) })),
      locale,
      reviewNote: !isLocaleReviewed(locale),
      farmerName: farmer?.name ?? null,
      farmerPhone: lot.channel !== 'web' || phonesVisible(contract.state) ? (farmer?.phone ?? null) : null, // as the order page
      sms,
      voice,
      smsStatus: smsRecord?.status ?? null,
      callStatus: callRecord?.status ?? null,
    };
  });

  // Demo-only: play the farmer's "press 1" from the portal. Gated to mock
  // payment mode — in anything real, only the farmer accepts (USSD/IVR).
  app.post('/engine/simulate-accept', { preHandler: [app.authBuyer] }, async (req) => {
    // Demo-only (D-029): a buyer must never accept on a farmer's behalf where
    // money is real, nor outside the closed simulator test group (D-047).
    if (config.PAYMENT_PROVIDER !== 'mock' || !config.simulatorEnabled) {
      throw new DomainError('Simulated acceptance is available in simulator mode with simulated payments only', 'DEMO_ONLY', 403);
    }
    const { offerId, contractId } = simulateSchema.parse(req.body ?? {});
    if (offerId) {
      const offer = await getOffer(offerId);
      if (offer.buyerId !== req.user.sub) throw new DomainError('Not your offer', 'FORBIDDEN', 403);
      const { contract } = await acceptOfferThread(offerId, 'farmer', offer.farmerId, 'system');
      return { contract: contract && { id: contract.id, state: contract.state } };
    }
    if (!contractId) throw new DomainError('Say which offer to accept', 'VALIDATION', 400);
    const contract = await getContract(contractId);
    if (contract.buyerId !== req.user.sub) throw new DomainError('Not your contract', 'FORBIDDEN', 403);
    const accepted = await acceptOfferAndHold(contractId, contract.farmerId);
    return { contract: { id: accepted.id, state: accepted.state } };
  });
}
