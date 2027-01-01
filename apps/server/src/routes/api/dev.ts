import { config, demoModeSafe, DomainError, listClaimsForReview, listNotificationsForPhone, listVoiceCallsForPhone, normalizePhone, resolveClaim } from '@ftm/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { presenterOnly } from '../../demo/presenter';
import { sweepOnce, withSweepLease } from '../../jobs/sweep';
import { endUssdSession } from '../../ussd/machine';

const sweepSchema = z.object({ now: z.number().optional() }).default({});

/** Dev/test-only helpers — deterministic clock control + the tester's SMS inbox. */
export async function devRoutes(app: FastifyInstance): Promise<void> {
  // Deciding a claim and moving the clock touch money: with real payments (manual or MoMo) they
  // are F2M's reviewer's and the scheduler's alone, even while the simulator is on.
  const mockMoneyOnly = async (_req: FastifyRequest, reply: FastifyReply) => {
    if (config.PAYMENT_PROVIDER !== 'mock') return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    return undefined;
  };

  // Phase 3: F2M's decision on a claim (a deduction from 0 to what the buyer
  // asked), standing in for the Phase 4 reviewer screen. Simulator only, like
  // every /api/dev route, and mock payments only.
  // In demo mode, and whenever DEMO_PRESENTER_KEY is set, the presenter's alone (demo/presenter.ts).
  app.post('/dev/claims/:id/resolve', { preHandler: [mockMoneyOnly, presenterOnly] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { deduction?: number; note?: string };
    return { claim: await resolveClaim(id, { deduction: body.deduction, note: body.note, reviewer: 'simulator' }) };
  });

  app.get('/dev/claims', { preHandler: mockMoneyOnly }, async () => ({ claims: await listClaimsForReview() }));

  // A later `now` moves the clock for every order at once; the presenter's per-order skip is /api/demo/orders/:id/skip.
  app.post('/dev/sweep', { preHandler: [mockMoneyOnly, presenterOnly] }, async (req) => {
    const { now } = sweepSchema.parse(req.body ?? {});
    if (!demoModeSafe()) return sweepOnce(now ?? Date.now());
    // On a demo the timers and pg_cron run too: through their lease, so texts never go out twice.
    const held = await withSweepLease(() => sweepOnce(now ?? Date.now()));
    if (!held.ran) throw new DomainError('A sweep is running. Try again in a few seconds.', 'SWEEP_BUSY', 409);
    return held.value;
  });

  // The handset's End key. A real carrier reports the abandoned dial itself;
  // the simulator has to say so, or the session outlives the caller's intent.
  app.post('/dev/ussd-end', async (req) => {
    const { sessionId } = z.object({ sessionId: z.string().min(1) }).parse(req.body ?? {});
    await endUssdSession(sessionId);
    return { ok: true };
  });

  // Powers the incoming-call panel in ivr-tester.html.
  app.get('/dev/voice-calls', async (req) => {
    const { phone } = req.query as { phone?: string };
    if (!phone) return { calls: [] };
    let normalized: string;
    try {
      normalized = normalizePhone(phone);
    } catch {
      return { calls: [] };
    }
    return {
      calls: (await listVoiceCallsForPhone(normalized)).map((c) => ({
        id: c.id,
        flow: c.flow,
        status: c.status,
        createdAt: c.createdAt,
      })),
    };
  });

  // Powers the SMS inbox panel in ussd-tester.html.
  app.get('/dev/sms', async (req) => {
    const { phone } = req.query as { phone?: string };
    if (!phone) return { messages: [] };
    let normalized: string;
    try {
      normalized = normalizePhone(phone);
    } catch {
      return { messages: [] };
    }
    return {
      messages: (await listNotificationsForPhone(normalized)).map((n) => ({
        message: n.message,
        status: n.status,
        createdAt: n.createdAt,
      })),
    };
  });
}
