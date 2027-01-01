import { demoModeSafe, impactSummary, type ImpactSummary } from '@ftm/core';
import type { FastifyInstance } from 'fastify';

/** How long one count serves every visitor: the page is read by many, and the numbers move slowly. */
export const IMPACT_CACHE_MS = 60_000;

let cached: { at: number; body: ImpactSummary & { demo: boolean } } | null = null;

/** Forget the cached count (tests, after changing the data under it). */
export function clearImpactCache(): void {
  cached = null;
}

/**
 * The public impact page's numbers (/impact): aggregates only, no login. Counted at most once a
 * minute per server, and browsers and the edge may keep a copy for as long. `demo` says the
 * demo clocks run fast (DEMO_MODE), so the page can say the payout times are compressed.
 */
export async function impactRoutes(app: FastifyInstance): Promise<void> {
  app.get('/public/impact', async (_req, reply) => {
    const now = Date.now();
    if (!cached || now - cached.at >= IMPACT_CACHE_MS) {
      cached = { at: now, body: { ...(await impactSummary(now)), demo: demoModeSafe() } };
    }
    reply.header('Cache-Control', `public, max-age=${IMPACT_CACHE_MS / 1000}`);
    return cached.body;
  });
}
