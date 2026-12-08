import { DomainError, getContract, getDealView, dealRoleOf, listDealsFor, pinDealSpot, rateOnDeal } from '@ftm/core';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';

/**
 * The deal page (one page per sale for its buyer, farmer and driver). Anyone
 * who is not a party gets 404, not 403: a stranger should not even learn the
 * deal exists.
 */
export async function dealRoutes(app: FastifyInstance): Promise<void> {
  app.get('/deals', { preHandler: [app.authAnyRole] }, async (req) => {
    const login = { kind: req.user.kind, sub: req.user.sub };
    return {
      deals: await Promise.all((await listDealsFor(login)).map(async (id) => {
                const view = await getDealView(id, (await dealRoleOf(await getContract(id), login))!);
                return { ...view.deal, viewer: view.viewer, next: view.next, people: view.people, money: view.money };
              })),
    };
  });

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
