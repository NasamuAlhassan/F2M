import {
  acceptOfferAndHold,
  addLotPhoto,
  bestBand,
  contractPriceTerms,
  db,
  declineOffer,
  DomainError,
  getCommodityById,
  getContract,
  getFarmerById,
  gradeBandSchema,
  listContractsForFarmer,
  listListingPhotosFor,
  listLotsByFarmer,
  farmerEarnings,
  listPaymentsForFarmer,
  registerLot,
  schema,
  suggestTransport,
  contractsWithTransportSuggested,
  t,
  markLotSold,
  updateFarmerProfile,
  updateLot,
  withdrawLot,
  listOffersForFarmer,
  answerClaim,
  getClaim,
  claimForParty,
  listClaimsForFarmer,
  mediaUrl,
  getUnitById,
  notFound,
} from '@ftm/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { offerViews } from './offers';

const listLotSchema = z.object({
  commodityCode: z.string(),
  unitCode: z.string(),
  unitQty: z.number().positive(),
  declaredBand: gradeBandSchema,
  askingPricePerKg: z.number().int().positive().optional(), // pesewas
  askingPricePerUnit: z.number().int().positive().optional(), // pesewas per unit (bag…) — preferred (Phase 1)
  readyDate: z.number().optional(),
  harvestedAt: z.number().optional(),
  community: z.string().max(80).optional(),
  landmark: z.string().max(120).optional(),
  /** Names this request: sending the same key twice makes one listing. Optional. */
  clientKey: z.string().trim().min(1).max(120).optional(),
});

const updateLotSchema = z
  .object({
    units: z.number().positive().optional(),
    askingPricePerUnit: z.number().int().positive().nullable().optional(),
    readyDate: z.number().optional(),
    community: z.string().max(80).optional(),
    landmark: z.string().max(120).optional(),
  })
  .strict();

/**
 * The farmer's web portal (prototype Frame 07): the same actions the USSD tree
 * offers — list a lot, see offers ("incoming bids"), accept or decline, watch
 * payouts — through the same domain calls. Feature parity, third surface.
 */
export async function farmerPortalRoutes(app: FastifyInstance): Promise<void> {
  app.get('/farmer/dashboard', { preHandler: [app.authFarmer] }, async (req) => {
    const farmer = await getFarmerById(req.user.sub);
    if (!farmer) throw new DomainError('Farmer not found', 'NOT_FOUND', 404);

    // A fixed number of queries however many listings, orders and payouts she has: each lookup
    // below is one query for the whole list, not one per row.
    const farmerLots = await listLotsByFarmer(farmer.id);
    const lotIds = farmerLots.map((l) => l.id);
    const unitIds = [...new Set(farmerLots.map((l) => l.unitId))];
    const [unitRows, openOffers, listingPhotos] = await Promise.all([
      unitIds.length ? db.select().from(schema.units).where(inArray(schema.units.id, unitIds)) : [],
      // Open negotiations on each listing (Phase 1). Matches only exist once a deal is agreed.
      lotIds.length ? db.select({ lotId: schema.offers.lotId }).from(schema.offers).where(and(inArray(schema.offers.lotId, lotIds), eq(schema.offers.status, 'open'))) : [],
      listListingPhotosFor(lotIds),
    ]);
    const unitById = new Map(unitRows.map((u) => [u.id, u]));
    const lots = farmerLots.map((l) => {
      const commodity = getCommodityById(l.commodityId);
      const unit = unitById.get(l.unitId);
      const bids = openOffers.filter((o) => o.lotId === l.id).length;
      const photo = listingPhotos.get(l.id)?.[0];
      return {
        id: l.id,
        lotCode: l.lotCode,
        commodityCode: commodity.code,
        commodityName: t('en', commodity.nameKey),
        quantityKg: l.quantityKg,
        remainingKg: l.remainingKg,
        unitName: unit ? t('en', unit.nameKey) : 'unit',
        declaredBand: l.declaredBand,
        qualityDeclared: l.qualityDeclared,
        askingPricePerKg: l.askingPricePerKg,
        askingPricePerUnit: l.askingPricePerUnit,
        harvestedAt: l.harvestedAt,
        community: l.community,
        landmark: l.landmark,
        expiresAt: l.expiresAt,
        status: l.status,
        channel: l.channel,
        photoUrl: photo ? mediaUrl(photo.path) : null,
        bids,
        createdAt: l.createdAt,
      };
    });

    const farmerContracts = await listContractsForFarmer(farmer.id);
    const transportSuggested = await contractsWithTransportSuggested(farmerContracts);
    // What each order has paid her and what is on its way, and the unit it was listed in:
    // two queries for the whole list, not two per row.
    const orderIds = farmerContracts.map((c) => c.id);
    const orderPayouts = orderIds.length
      ? (await db.select().from(schema.payments).where(and(inArray(schema.payments.contractId, orderIds), eq(schema.payments.direction, 'disbursement')))).filter((pay) => pay.jobId === null)
      : [];
    const orderLots = orderIds.length
      ? await db.select({ id: schema.lots.id, unitId: schema.lots.unitId, lotCode: schema.lots.lotCode }).from(schema.lots).where(inArray(schema.lots.id, [...new Set(farmerContracts.map((c) => c.lotId))]))
      : [];
    // Each order's buyer and match, one query each.
    const [buyerRows, matchRows] = orderIds.length
      ? await Promise.all([
          db.select().from(schema.buyers).where(inArray(schema.buyers.id, [...new Set(farmerContracts.map((c) => c.buyerId))])),
          db.select().from(schema.matches).where(inArray(schema.matches.id, [...new Set(farmerContracts.map((c) => c.matchId))])),
        ])
      : [[], []];
    const buyerById = new Map(buyerRows.map((b) => [b.id, b]));
    const matchById = new Map(matchRows.map((m) => [m.id, m]));
    const paidOn = (orderId: string, status: 'successful' | 'pending') =>
      orderPayouts.filter((pay) => pay.contractId === orderId && pay.status === status).reduce((sum, pay) => sum + pay.amount, 0);
    const unitOfOrder = (lotId: string) => {
      const unitId = orderLots.find((l) => l.id === lotId)?.unitId;
      try {
        return unitId ? getUnitById(unitId) : undefined;
      } catch {
        return undefined;
      }
    };
    const contracts = farmerContracts.map((c) => {
      const commodity = getCommodityById(c.commodityId);
      const buyer = buyerById.get(c.buyerId);
      const terms = contractPriceTerms(c);
      const match = matchById.get(c.matchId);
      if (!match) throw notFound('match');
      return {
        id: c.id,
        state: c.state,
        commodityCode: commodity.code,
        commodityName: t('en', commodity.nameKey),
        quantityKg: c.quantityKg,
        bestPricePerKg: terms[bestBand(terms)] ?? 0,
        holdAmount: c.holdAmount,
        finalAmount: c.finalAmount,
        finalGrade: c.finalGrade,
        buyerName: buyer?.company ?? buyer?.name ?? 'Buyer',
        lotId: c.lotId,
        expiresAt: match.expiresAt,
        createdAt: c.createdAt,
        // The farmer already asked for a driver on this order: no need to offer the button again.
        transportSuggested: transportSuggested.has(c.id),
        // One price per grade (what the buyer pays for A, B, C), pesewas per kg.
        priceTerms: terms,
        // Pesewas: landed on her phone, and sent but not yet confirmed.
        paidSoFar: paidOn(c.id, 'successful'),
        payingNow: paidOn(c.id, 'pending'),
        unitCode: unitOfOrder(c.lotId)?.code ?? null,
        kgPerUnit: unitOfOrder(c.lotId)?.kgPerUnit ?? null,
      };
    });

    // Her payouts are on her own orders, read above; one she was paid on since then is read here.
    const recentPayouts = await listPaymentsForFarmer(farmer.id, 50);
    const orderById = new Map(farmerContracts.map((c) => [c.id, c]));
    for (const id of new Set(recentPayouts.map((p) => p.contractId))) if (!orderById.has(id)) orderById.set(id, await getContract(id));
    const lotCodeById = new Map(orderLots.map((l) => [l.id, l.lotCode]));
    const unread = [...new Set([...orderById.values()].map((c) => c.lotId))].filter((id) => !lotCodeById.has(id));
    if (unread.length) {
      for (const l of await db.select({ id: schema.lots.id, lotCode: schema.lots.lotCode }).from(schema.lots).where(inArray(schema.lots.id, unread))) lotCodeById.set(l.id, l.lotCode);
    }
    const payouts = recentPayouts.map((p) => ({
      id: p.id,
      lotCode: lotCodeById.get(orderById.get(p.contractId)!.lotId) ?? '—',
      amount: p.amount,
      status: p.status,
      provider: p.provider,
      providerRef: p.providerRef,
      counterpartyMsisdn: p.counterpartyMsisdn,
      createdAt: p.createdAt,
    }));

    // Every sale still under way: from her yes until it is settled or closed (a failed payment can still be retried).
    const closedStates = ['OFFERED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED', 'SETTLED'];
    return {
      profile: {
        name: farmer.name,
        phone: farmer.phone,
        regionCode: farmer.regionCode,
        district: farmer.district,
        momoMsisdn: farmer.momoMsisdn,
        locale: farmer.locale,
      },
      stats: {
        activeListings: lots.filter((l) => ['registered', 'matched'].includes(l.status) && l.remainingKg > 0).length,
        matchedContracts: contracts.filter((c) => !closedStates.includes(c.state)).length,
        totalEarned: await farmerEarnings(farmer.id),
      },
      offers: contracts.filter((c) => c.state === 'OFFERED'), // legacy system offers — superseded by offerThreads (Phase 1)
      offerThreads: await offerViews(await listOffersForFarmer(farmer.id, 'open')),
      contracts: contracts.filter((c) => c.state !== 'OFFERED').slice(0, 15),
      lots,
      payouts,
    };
  });

  // SMS & call language (D-040) — the one profile field a farmer can change.
  app.patch('/farmer/profile', { preHandler: [app.authFarmer] }, async (req) => {
    const input = z.object({ locale: z.string() }).parse(req.body ?? {});
    const farmer = await updateFarmerProfile(req.user.sub, { locale: input.locale });
    return { profile: { locale: farmer.locale } };
  });

  // "List a New Lot" — same registerLot the USSD tree calls, now with the web
  // form's optional ask price (USSD keeps its shorter flow).
  app.post('/farmer/lots', { preHandler: [app.authFarmer] }, async (req, reply) => {
    const lot = await registerLot({ ...listLotSchema.parse(req.body), farmerId: req.user.sub, channel: 'web' });
    return reply.code(201).send({ lot });
  });

  // Change a listing (Phase 1): quantity, asking price per unit, ready date, place. Renews it too.
  app.patch('/farmer/lots/:id', { preHandler: [app.authFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    const lot = await updateLot(id, req.user.sub, updateLotSchema.parse(req.body ?? {}));
    return { lot };
  });

  // Sold elsewhere: off the market, open offers on it closed and their buyers told.
  app.post('/farmer/lots/:id/sold', { preHandler: [app.authFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    const lot = await markLotSold(id, req.user.sub);
    return { lot: { id: lot.id, lotCode: lot.lotCode, status: lot.status } };
  });

  // Take a listing off the market — the same withdrawLot the USSD "My lots" menu calls.
  app.post('/farmer/lots/:id/withdraw', { preHandler: [app.authFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    const lot = await withdrawLot(id, req.user.sub);
    return { lot: { id: lot.id, lotCode: lot.lotCode, status: lot.status } };
  });

  // Listing photos (D-036): the smartphone seller's card art.
  app.post('/farmer/lots/:id/photos', { preHandler: [app.authFarmer] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const file = await req.file();
    if (!file) throw new DomainError('Attach a photo file', 'NO_FILE', 400);
    const photo = await addLotPhoto({ lotId: id, farmerId: req.user.sub, buffer: await file.toBuffer() });
    return reply.code(201).send({ photo: { id: photo.id, url: mediaUrl(photo.path), createdAt: photo.createdAt } });
  });

  // Accept/decline an incoming bid — the exact calls USSD "My offers" makes.
  // Phase 3: a buyer's claims on this farmer's orders, and the answer (same move as USSD My lots).
  app.get('/farmer/claims', { preHandler: [app.authFarmer] }, async (req) => ({
    claims: (await listClaimsForFarmer(req.user.sub)).map(({ contract, ...claim }) => ({ ...claimForParty(claim), lotId: contract.lotId, contractState: contract.state })),
  }));

  app.post('/farmer/claims/:id/answer', { preHandler: [app.authFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    const { accept } = z.object({ accept: z.boolean() }).parse(req.body ?? {});
    await getClaim(id); // 404 before 403
    return { claim: await answerClaim(id, req.user.sub, accept) };
  });

  app.post('/farmer/contracts/:id/accept', { preHandler: [app.authFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    const contract = await acceptOfferAndHold(id, req.user.sub);
    return { contract: { id: contract.id, state: contract.state } };
  });

  app.post('/farmer/contracts/:id/decline', { preHandler: [app.authFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    const contract = await declineOffer(id, req.user.sub);
    return { contract: { id: contract.id, state: contract.state } };
  });

  // "Arrange delivery" (D-037): the farmer asks; the buyer approves and funds.
  app.post('/farmer/contracts/:id/suggest-transport', { preHandler: [app.authFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    await suggestTransport(id, req.user.sub);
    return { ok: true };
  });
}
