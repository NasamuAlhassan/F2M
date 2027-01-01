import { aiTrail, DomainError, getContract, getDealView, dealRoleOf, listDealSummaries, pinDealSpot, rateOnDeal } from '@ftm/core';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * The deal page (one page per sale for its buyer, farmer and driver). Anyone
 * who is not a party gets 404, not 403: a stranger should not even learn the
 * deal exists.
 */
export async function dealRoutes(app: FastifyInstance): Promise<void> {
  /** Which party of the deal this login is; a stranger gets 404. */
  const partyOf = async (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    const role = await getContract(id)
      .then((contract) => dealRoleOf(contract, { kind: req.user.kind, sub: req.user.sub }))
      .catch(() => null);
    if (!role) throw new DomainError('Deal not found', 'NOT_FOUND', 404);
    return role;
  };

  // Each deal's line, viewer, next step, people and money, as on its deal page: only the login's own deals.
  app.get('/deals', { preHandler: [app.authAnyRole] }, async (req) => ({
    deals: await listDealSummaries({ kind: req.user.kind, sub: req.user.sub }),
  }));

  app.get('/deals/:id', { preHandler: [app.authAnyRole] }, async (req) => {
    const { id } = req.params as { id: string };
    let role = null;
    try {
      role = await dealRoleOf(await getContract(id), { kind: req.user.kind, sub: req.user.sub });
    } catch {
      role = null;
    }
    if (!role) throw new DomainError('Deal not found', 'NOT_FOUND', 404);
    return getDealView(id, role);
  });

  // "AI at work": what F2M's models and rules did on this sale, and who decided each step.
  // Its own request: it changes only when the sale is graded, so the page need not poll it.
  app.get('/deals/:id/trail', { preHandler: [app.authAnyRole] }, async (req) => aiTrail((req.params as { id: string }).id, await partyOf(req)));

  // "I am here": the farmer pins the pickup point, the buyer the delivery point.
  app.post('/deals/:id/spot', { preHandler: [app.authBuyerOrFarmer] }, async (req) => {
    const { id } = req.params as { id: string };
    const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).parse(req.body ?? {});
    const role = await getContract(id)
      .then((contract) => dealRoleOf(contract, { kind: req.user.kind, sub: req.user.sub }))
      .catch(() => null);
    if (role !== 'buyer' && role !== 'farmer') throw new DomainError('Deal not found', 'NOT_FOUND', 404);
    await pinDealSpot(id, role, point);
    return { ok: true };
  });

  // Rate someone on a deal that has been received. Once per person per deal; it cannot be changed.
  app.post('/deals/:id/ratings', { preHandler: [app.authAnyRole] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ about: z.enum(['farmer', 'buyer', 'driver']), stars: z.number().int().min(1).max(5), comment: z.string().max(300).optional() })
      .parse(req.body ?? {});
    await rateOnDeal({ contractId: id, rater: { kind: req.user.kind, id: req.user.sub }, about: body.about, stars: body.stars, comment: body.comment });
    return reply.code(201).send({ ok: true });
  });
}
