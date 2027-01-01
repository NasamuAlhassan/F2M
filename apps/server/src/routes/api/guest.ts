import { demoModeSafe, DomainError } from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { countGuests, createGuest } from '../../demo/guest';
import { WindowLimiter } from '../../rateLimit';

/**
 * "Look around as a buyer / farmer / driver" (demo/guest.ts): no login, demo mode only.
 * Anywhere else this route does not exist.
 */

/** Guests one address may make in ten minutes: every role twice, with room for a retry. */
export const GUESTS_PER_ADDRESS = 8;
export const GUEST_WINDOW_MS = 10 * 60_000;
/**
 * Guests alive at once, whatever addresses they came from. The per-address count is only as good
 * as the address (behind the hosted site's proxy it may be one address for everyone), so this
 * ceiling is what bounds the database whatever the headers say. The sweep frees places as guests
 * reach two hours.
 */
export const MAX_GUESTS = 200;

const body = z.object({ role: z.enum(['buyer', 'farmer', 'driver']) }).strict();

/** The visitor's address as the nearest proxy reports it, else the connection's. */
export function clientAddress(req: FastifyRequest): string {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim() || undefined;
  return first(req.headers['x-vercel-forwarded-for']) ?? first(req.headers['x-real-ip']) ?? first(req.headers['x-forwarded-for']) ?? req.ip ?? 'unknown';
}

export async function guestRoutes(app: FastifyInstance): Promise<void> {
  const limiter = new WindowLimiter(GUESTS_PER_ADDRESS, GUEST_WINDOW_MS);

  app.post('/demo/guest', async (req, reply) => {
    if (!demoModeSafe()) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    const { role } = body.parse(req.body ?? {});
    const wait = limiter.hit(`guest:${clientAddress(req)}`);
    if (wait !== null) {
      reply.header('Retry-After', String(wait));
      throw new DomainError('You have started a few visits already. Wait a few minutes, then try again.', 'RATE_LIMITED', 429);
    }
    if ((await countGuests()) >= MAX_GUESTS) {
      reply.header('Retry-After', '300');
      throw new DomainError('The demo is full right now. Try again in a few minutes.', 'DEMO_FULL', 503);
    }
    const guest = await createGuest(role);
    req.log.info({ role }, 'demo: guest started');
    return reply.code(201).send(guest);
  });
}
