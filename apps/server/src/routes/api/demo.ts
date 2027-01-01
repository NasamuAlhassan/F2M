import { config, DomainError, normalizePhone } from '@ftm/core';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { fastForwardOrder, listOpenOrders } from '../../demo/fastForward';
import { presenterInspects } from '../../demo/inspector';
import { presenterOnly } from '../../demo/presenter';
import { resetDemoScene } from '../../demo/reset';
import { seedDemoWorld } from '../../demo/world';
import { warmUp } from '../../demo/warmup';
import { sweepTick } from '../../jobs/sweep';

/**
 * The presenter panel's server side (/demo/panel, docs/DEMO.md). Registered with the simulator's
 * routes; every one asks for the presenter key (demo/presenter.ts), and everything that moves a
 * clock works on simulated money only.
 */

/**
 * What fills the demo scene after a reset: the made-up demo world (demo/world.ts), small size. The full
 * world takes about 27,000 queries, too many for one hosted request (60 s); the small one about 3,800,
 * with every order stage still present. `npm run demo:world` builds the full one on a local database.
 */
const seedScene = async (): Promise<void> => {
  await seedDemoWorld({ size: 'small' });
};

export async function demoRoutes(app: FastifyInstance, opts: { seed?: () => Promise<void> } = {}): Promise<void> {
  const seed = opts.seed ?? seedScene;
  const mockMoneyOnly = async (_req: FastifyRequest, reply: FastifyReply) => {
    if (config.PAYMENT_PROVIDER !== 'mock') return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    return undefined;
  };
  const guarded = { preHandler: [mockMoneyOnly, presenterOnly] };

  // The orders still in motion, each with the clock it waits on. The stage asks for its own only:
  // its Demo phone's farmer and its buyer (either alone when only one is known).
  app.get('/demo/orders', guarded, async (req) => {
    const q = z
      .object({ farmerPhone: z.string().trim().min(1).max(20).optional(), buyerId: z.string().trim().min(1).max(64).optional() })
      .parse(req.query ?? {});
    let farmerPhone: string | undefined;
    if (q.farmerPhone !== undefined) {
      try {
        farmerPhone = normalizePhone(q.farmerPhone);
      } catch {
        throw new DomainError('Not a Ghana phone number', 'VALIDATION', 400);
      }
    }
    return { orders: await listOpenOrders(40, { farmerPhone, buyerId: q.buyerId }) };
  });

  // One order's running clock moved to now, then one sweep through the lease, which acts on it
  // exactly as it would have when the clock ran out by itself.
  app.post('/demo/orders/:id/skip', guarded, async (req) => {
    const { id } = req.params as { id: string };
    const { moved } = await fastForwardOrder(id);
    const tick = await sweepTick('slow');
    const after = (await listOpenOrders(200)).find((o) => o.id === id);
    req.log.info({ contractId: id, moved, ran: tick.ran }, 'demo: order skipped ahead');
    return { id, moved, state: after?.state ?? null, tick: { ran: tick.ran } };
  });

  // The simulated inspector (demo/inspector.ts): the presenter gives the finding on the order's open
  // inspection, a disputed grade's included, and it counts exactly as a real inspector's report.
  app.post('/demo/orders/:id/inspect', guarded, async (req) => {
    const { id } = req.params as { id: string };
    const { gradeBand } = z.object({ gradeBand: z.enum(['A', 'B', 'C', 'REJECT']) }).parse(req.body ?? {});
    const { appliedAsGrade, contract } = await presenterInspects(id, gradeBand);
    req.log.info({ contractId: id, gradeBand, appliedAsGrade }, 'demo: simulated inspector reported');
    return { id, state: contract.state, appliedAsGrade };
  });

  // One full sweep now, through the same lease as the timers and pg_cron.
  app.post('/demo/sweep', guarded, async (req) => {
    const tick = await sweepTick('slow');
    req.log.info({ ran: tick.ran }, 'demo: sweep run by the presenter');
    return { ok: true, ...tick, lane: 'slow' as const };
  });

  // Start the scene again. Demo mode only (resetDemoScene refuses otherwise).
  app.post('/demo/reset', { preHandler: [mockMoneyOnly, presenterOnly] }, async (req) => {
    const result = await resetDemoScene(seed);
    app.forgetAccounts(); // a login remembered from before the reset must be looked up again
    req.log.warn({ removed: result.removed }, 'demo: scene reset by the presenter');
    return { ok: true, ...result };
  });

  // Status lights for the model hosts, and the nudge that wakes a sleeping Space.
  app.post('/demo/warmup', { preHandler: [presenterOnly] }, async () => warmUp());
}
