import {
  ADVICE_RATINGS,
  adviceFor,
  adviceForMany,
  adviceStanding,
  buyerAdviceFacts,
  cropAdviceFacts,
  demandAdviceFacts,
  farmerAdviceFacts,
  getDemand,
  getLot,
  listAdviceRules,
  lotAdviceFacts,
  MAX_FEEDBACK_NOTE,
  notFound,
  recordAdviceFeedback,
  setAdviceSwitch,
  practicePricesCount,
  type AdviceResult,
} from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

const reviewerOf = (req: FastifyRequest) => `admin:${req.login.authUserId}`;

const localeQuery = z.object({ locale: z.string().max(8).default('en'), limit: z.coerce.number().int().min(1).max(12).optional() });

/**
 * Advice (docs/plans/intelligence.md, section 6): context drawn from published research and from F2M's own records,
 * never an instruction to sell, hold, accept or counter. Every answer carries the standing sentences a screen shows
 * unchanged, the source of each item, and "not enough data" in words when that is the case. Nothing here changes a
 * lot, an offer, a price or a payment. A language that has not been reviewed is served in English.
 */
export async function adviceRoutes(app: FastifyInstance): Promise<void> {
  // simulated: practice prices may be behind the advice (the practice server, demo mode).
  const envelope = (result: AdviceResult) => ({ generatedAt: Date.now(), simulated: practicePricesCount(), ...result });

  app.get('/farmer/advice', { preHandler: [app.authFarmer] }, async (req) => {
    const q = localeQuery.parse(req.query);
    return envelope(await adviceForMany(await farmerAdviceFacts(req.user.sub), q.locale, q.limit));
  });

  // The owner's lot only. Someone else's lot is "not found", the same as a lot that does not exist.
  app.get<{ Params: { id: string } }>('/farmer/lots/:id/advice', { preHandler: [app.authFarmer] }, async (req) => {
    const q = localeQuery.parse(req.query);
    const lot = await getLot(req.params.id);
    if (lot.farmerId !== req.user.sub) throw notFound('lot');
    return { ...envelope(await adviceFor(await lotAdviceFacts(lot.id), q.locale)), lotId: lot.id };
  });

  // Public, no login, no personal data: crop-level advice, which is what the USSD "Advice for maize" line reads.
  app.get<{ Params: { code: string } }>('/prices/crop/:code/advice', async (req) => {
    const q = z
      .object({ regionCode: z.string().trim().min(1).max(40).optional(), locale: z.string().max(8).default('en'), audience: z.enum(['farmer', 'buyer']).optional() })
      .parse(req.query);
    const facts = await cropAdviceFacts(req.params.code, q.regionCode ?? null, { audience: q.audience ?? 'public' });
    return { ...envelope(await adviceFor(facts, q.locale)), commodityCode: facts.subject.commodityCode, regionCode: q.regionCode ?? null };
  });

  app.get('/buyer/advice', { preHandler: [app.authBuyer] }, async (req) => {
    const q = localeQuery.parse(req.query);
    return envelope(await adviceForMany(await buyerAdviceFacts(req.user.sub), q.locale, q.limit));
  });

  app.get<{ Params: { id: string } }>('/demands/:id/advice', { preHandler: [app.authBuyer] }, async (req) => {
    const q = localeQuery.parse(req.query);
    const demand = await getDemand(req.params.id);
    if (demand.buyerId !== req.user.sub) throw notFound('demand');
    return { ...envelope(await adviceFor(await demandAdviceFacts(demand.id), q.locale)), demandId: demand.id };
  });

  // Anyone signed in may mark an item helpful, not helpful or wrong. Nothing about who is stored: the kind of account only.
  app.post('/advice/feedback', { preHandler: [app.authAnyRole] }, async (req, reply) => {
    const body = z
      .object({ ruleId: z.string().trim().min(1).max(80), rating: z.enum(ADVICE_RATINGS), note: z.string().trim().max(MAX_FEEDBACK_NOTE).optional() })
      .parse(req.body ?? {});
    const saved = await recordAdviceFeedback({ ruleId: body.ruleId, rating: body.rating, note: body.note, role: req.user.kind as 'farmer' | 'buyer' | 'driver' });
    return reply.code(201).send({ ok: true, id: saved.id, standing: adviceStanding('en') });
  });

  // Staff: every rule, its state, version, source, expiry and how people rated it; and a switch to pull one at once.
  app.get('/admin/advice-rules', { preHandler: [app.authAdmin] }, async (req) => {
    const { locale } = z.object({ locale: z.string().max(8).default('en') }).parse(req.query);
    return listAdviceRules(locale);
  });

  app.post<{ Params: { id: string } }>('/admin/advice-rules/:id/suppress', { preHandler: [app.authAdmin] }, async (req) => {
    const body = z.object({ suppressed: z.boolean(), note: z.string().trim().min(3, 'Say why, in a few words').max(500) }).parse(req.body ?? {});
    return { rule: await setAdviceSwitch({ ruleId: req.params.id, suppressed: body.suppressed, note: body.note, reviewer: reviewerOf(req) }) };
  });
}
