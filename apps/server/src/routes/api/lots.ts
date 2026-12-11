import { DomainError, getLot, listContractsForLot, orderTrace } from '@ftm/core';
import type { FastifyInstance } from 'fastify';

/**
 * Lots are created through the channels that know who the farmer is — USSD,
 * the voice line, and the farmer's own portal (POST /farmer/lots) — never by
 * an anonymous API call (D-047). Anyone may read a lot's public, whitelisted
 * story at /public/trace/:lotId (D-033).
 */
export async function lotRoutes(app: FastifyInstance): Promise<void> {
  // The trace, money amounts included — only for a buyer trading on this lot, and only the
  // listing's own steps and this buyer's orders: a lot sold in parts also holds other buyers' orders.
  app.get('/lots/:id/trace', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    await getLot(id); // 404 on unknown lot
    const mine = (await listContractsForLot(id)).filter((c) => c.buyerId === req.user.sub);
    if (mine.length === 0) {
      throw new DomainError('Not your lot', 'FORBIDDEN', 403);
    }
    return { events: await orderTrace(id, mine.map((c) => c.id)) };
  });
}
