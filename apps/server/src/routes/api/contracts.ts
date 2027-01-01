import {
  buyerPays,
  manualPayInstructions,
  addPhoto,
  dealNextSteps,
  advanceFor,
  CLAIM_REASONS,
  confirmPickup,
  confirmReceipt,
  farmerPaid,
  fitForContractFrom,
  fileClaim,
  claimForParty,
  refundsOwedOn,
  refundedFrom,
  farmerPaidFor,
  listClaimsForContract,
  phonesVisible,
  orderTotal,
  stillHeldFrom,
  contractLedger,
  contractPriceTerms,
  db,
  DomainError,
  getCommodityById,
  getContract,
  getFarmerById,
  getLot,
  getMatch,
  getRegion,
  graderOf,
  listContractsForBuyer,
  listGradingsForContract,
  listPaymentsForContract,
  listPhotosForContract,
  queueVoiceCall,
  runGrading,
  t,
  type Contract,
  type Grading,
  mediaUrl,
  notFound,
  orderTrace,
  schema,
} from '@ftm/core';
import { eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

const claimSchema = z.object({
  reason: z.enum(CLAIM_REASONS),
  note: z.string().max(500).optional(),
  /** Pesewas to deduct, at most what is still held. */
  deduction: z.number().int().min(0),
});

/**
 * A grading as the buyer reads it: the grade, its reasons and who gave it (graderOf: the model
 * and when it read which photos, the stand-in, or an inspector). Never the raw reply or the photo hash.
 */
function gradingView(g: Grading) {
  const { rawResponse: _raw, photosHash: _hash, photoIds: _ids, readAt: _read, reusedFrom: _from, ...rest } = g;
  return { ...rest, reasons: g.reasons ? JSON.parse(g.reasons) : [], grader: graderOf(g) };
}

/** Phase 3: where the order's money stands — for the order page and the farmer's screens alike. */
export async function settlementView(contract: Contract) {
  const paid = await farmerPaid(contract.id);
  return {
    total: orderTotal(contract),
    /** F2M's fee, paid by the buyer on top of the total (0 when there is none), and what the buyer pays in all. */
    platformFee: contract.platformFee,
    buyerPays: buyerPays(contract),
    advance: advanceFor(contract),
    paidToFarmer: paid.landed,
    onTheWay: paid.pending,
    stillHeld: stillHeldFrom(contract, paid),
    deduction: contract.deductionAmount ?? 0,
    receiptDueAt: contract.receiptDueAt,
    deliveredAt: contract.deliveredAt,
    receivedAt: contract.receivedAt,
  };
}

async function ownedContract(req: FastifyRequest, id: string): Promise<Contract> {
  const contract = await getContract(id);
  if (contract.buyerId !== req.user.sub) {
    throw new DomainError('Not your contract', 'FORBIDDEN', 403);
  }
  return contract;
}

export async function contractRoutes(app: FastifyInstance): Promise<void> {
  // A fixed number of queries however many orders the buyer has: each lookup is one query for the whole list.
  app.get('/contracts', { preHandler: [app.authBuyer] }, async (req) => {
    const list = await listContractsForBuyer(req.user.sub);
    if (list.length === 0) return { contracts: [] };
    const [lotRows, farmerRows, nextSteps, refundOwed, paid] = await Promise.all([
      db.select().from(schema.lots).where(inArray(schema.lots.id, [...new Set(list.map((c) => c.lotId))])),
      db.select().from(schema.farmers).where(inArray(schema.farmers.id, [...new Set(list.map((c) => c.farmerId))])),
      // Whose move it is, the same answer the deal page gives (null once nothing is left to do).
      dealNextSteps(list),
      refundsOwedOn(list), // pilot rail: not yet sent back to the buyer
      farmerPaidFor(list.filter((c) => c.state === 'CANCELLED_REFUNDED').map((c) => c.id)),
    ]);
    const lotById = new Map(lotRows.map((l) => [l.id, l]));
    const farmerById = new Map(farmerRows.map((f) => [f.id, f]));
    return {
      contracts: list.map((c) => {
        const lot = lotById.get(c.lotId);
        if (!lot) throw notFound('lot');
        const commodity = getCommodityById(c.commodityId);
        const farmer = farmerById.get(c.farmerId);
        const next = nextSteps.get(c.id);
        return {
          ...c,
          priceTerms: contractPriceTerms(c),
          nextActor: next?.actor ?? null,
          nextAction: next?.action ?? null,
          nextDueAt: next?.dueAt ?? null,
          lotCode: lot.lotCode,
          commodityCode: commodity.code,
          commodityName: t('en', commodity.nameKey),
          farmerName: farmer?.name ?? null,
          refundOwed: refundOwed.get(c.id)!,
          // A refunded order: what went back to the buyer (an advance on its way stays out). Null otherwise.
          refundAmount: refundedFrom(c, paid.get(c.id) ?? { landed: 0, pending: 0 }),
        };
      }),
    };
  });

  app.get('/contracts/:id', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    const contract = await ownedContract(req, id);
    const lot = await getLot(contract.lotId);
    const farmer = await getFarmerById(contract.farmerId);
    const commodity = getCommodityById(contract.commodityId);
    const match = await getMatch(contract.matchId);
    const fit = fitForContractFrom(contract, lot, (await db.select().from(schema.demands).where(eq(schema.demands.id, contract.demandId)))[0]);
    return {
      contract: { ...contract, priceTerms: contractPriceTerms(contract) },
      match: {
        score: match.score,
        expiresAt: match.expiresAt,
        breakdown: JSON.parse(match.scoreBreakdown),
        fit: fit?.fit ?? null,
        gaps: fit?.gaps ?? [],
        missing: fit?.missing ?? [],
        explain: fit?.explain ?? null,
      },
      lot: { id: lot.id, lotCode: lot.lotCode, quantityKg: lot.quantityKg, declaredBand: lot.declaredBand, qualityDeclared: lot.qualityDeclared, status: lot.status },
      farmer: farmer
        ? {
            id: farmer.id,
            name: farmer.name,
            phone: phonesVisible(contract.state) ? farmer.phone : null,
            regionCode: farmer.regionCode,
            regionName: t('en', getRegion(farmer.regionCode).nameKey),
            district: farmer.district,
          }
        : null,
      commodity: { code: commodity.code, name: t('en', commodity.nameKey) },
      // The buyer's view of the money: never the reviewer's record (`raw`), nor a farmer's or driver's MoMo number.
      payments: (await listPaymentsForContract(contract.id)).map(({ raw: _raw, ...p }) => ({ ...p, counterpartyMsisdn: p.direction === 'collection' ? p.counterpartyMsisdn : '' })),
      payInstructions: await manualPayInstructions(contract.id), // pilot rail: where to send the MoMo payment (empty otherwise)
      settlement: await settlementView(contract),
      claims: (await listClaimsForContract(contract.id)).map(claimForParty),
      ledger: await contractLedger(contract.id),
      photos: (await listPhotosForContract(contract.id)).map((p) => ({ id: p.id, url: mediaUrl(p.path), createdAt: p.createdAt })),
      gradings: (await listGradingsForContract(contract.id)).map(gradingView),
      trace: await orderTrace(contract.lotId, [contract.id]), // this order's steps only: a lot can be sold in parts
    };
  });

  // The buyer/agent uploads pickup photos in v1 (D-014).
  app.post('/contracts/:id/photos', { preHandler: [app.authBuyer] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await ownedContract(req, id);
    const file = await req.file();
    if (!file) throw new DomainError('Attach a photo file', 'NO_FILE', 400);
    const photo = await addPhoto({
      contractId: id,
      buffer: await file.toBuffer(),
      actor: { type: 'buyer', id: req.user.sub },
    });
    return reply.code(201).send({ photo: { id: photo.id, url: mediaUrl(photo.path), bytes: photo.bytes } });
  });

  // Phase 3: the buyer confirms the produce arrived as agreed — the driver is
  // paid and the farmer's balance goes out. Silence does the same after 24 h.
  app.post('/contracts/:id/receive', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    await ownedContract(req, id);
    const contract = await confirmReceipt(id, { type: 'buyer', id: req.user.sub });
    return { contract: { id: contract.id, state: contract.state }, settlement: await settlementView(contract) };
  });

  // Phase 3 (vision §20): report a problem with a deduction; the farmer answers, F2M reviews.
  app.post('/contracts/:id/claims', { preHandler: [app.authBuyer] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await ownedContract(req, id);
    const input = claimSchema.parse(req.body ?? {});
    const claim = await fileClaim({ contractId: id, buyerId: req.user.sub, ...input });
    return reply.code(201).send({ claim });
  });

  app.post('/contracts/:id/confirm-pickup', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    await ownedContract(req, id);
    const contract = await confirmPickup(id, { type: 'buyer', id: req.user.sub });
    return { contract: { id: contract.id, state: contract.state } };
  });

  // Call-bridge stub (W4): queue a voice call to the farmer. Masking/translation
  // arrive with the language layer + AT Voice — the queue and provider plumbing are live now.
  app.post('/contracts/:id/call-farmer', { preHandler: [app.authBuyer] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const contract = await ownedContract(req, id);
    const farmer = await getFarmerById(contract.farmerId);
    if (!farmer) throw new DomainError('Farmer not found', 'NOT_FOUND', 404);
    const call = await queueVoiceCall({ phone: farmer.phone, locale: farmer.locale, flow: 'bridge', contractId: id });
    return reply.code(201).send({ call: { id: call.id, status: call.status, flow: call.flow } });
  });

  app.post('/contracts/:id/grade', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    await ownedContract(req, id);
    const grading = await runGrading(id);
    return {
      grading: gradingView(grading),
      contract: await (async () => {
              const c = await getContract(id);
              return { id: c.id, state: c.state, finalGrade: c.finalGrade, finalAmount: c.finalAmount };
            })(),
    };
  });
}
