import { demoModeSafe, DomainError } from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { countGuests, createGuest } from '../../demo/guest';
import { WindowLimiter } from '../../rateLimit';

/**
 * "Look around as a buyer / farmer / driver" (demo/guest.ts): no login, demo mode only.
 * Anywhere else this route does not exist.
 */

/**
 * Guests one address may make in ten minutes. Sized for a booth, not one person: the visitors at a
 * stand share the venue's Wi-Fi, so one address is a queue of people, and behind the hosted site's
 * proxy it may be everyone (see clientAddress). Thirty is a visit of every kind every minute.
 */
export const GUESTS_PER_ADDRESS = 30;
export const GUEST_WINDOW_MS = 10 * 60_000;
/**
 * Guests alive at once, whatever addresses they came from. The per-address count is only as good
 * as the address (behind the hosted site's proxy it may be one address for everyone), so this
 * ceiling is what bounds the database whatever the headers say. The sweep frees places as guests
 * reach two hours.
 */
export const MAX_GUESTS = 200;

const body = z.object({ role: z.enum(['buyer', 'farmer', 'driver']) }).strict();

/**
 * The address the per-address limit counts.
 *
 * On Vercel (VERCEL is set) its edge writes X-Vercel-Forwarded-For, and overwrites X-Forwarded-For and
 * X-Real-IP, with the address that connected to it, keeping no value sent from outside: a visitor cannot
 * choose them, so the first entry is used. Anywhere else those headers reach the server as the visitor
 * sent them (Fastify's trustProxy is off), so none is read and the connection's own address counts.
 *
 * What that address is on the hosted site: a browser on the web (f2m-web) reaches this server through
 * the web's rewrite to f2m-server.vercel.app (apps/web/vercel.json). The web's edge passes the visitor's
 * address on, but the server's edge replaces it with the address that connected, which is the web's
 * proxy, so every visitor through the web may count as one address (or a few, one per proxy). A call
 * straight to the server counts its own visitor. Hence a booth-sized limit per address, and MAX_GUESTS.
 */
export function clientAddress(req: FastifyRequest, env: NodeJS.ProcessEnv = process.env): string {
  if (env.VERCEL) {
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim() || undefined;
    const written = first(req.headers['x-vercel-forwarded-for']) ?? first(req.headers['x-real-ip']) ?? first(req.headers['x-forwarded-for']);
    if (written) return written;
  }
  return req.ip || 'unknown';
}

export async function guestRoutes(app: FastifyInstance): Promise<void> {
  const limiter = new WindowLimiter(GUESTS_PER_ADDRESS, GUEST_WINDOW_MS);

  app.post('/demo/guest', async (req, reply) => {
    if (!demoModeSafe()) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    const { role } = body.parse(req.body ?? {});
    const wait = limiter.hit(`guest:${clientAddress(req)}`);
    if (wait !== null) {
      reply.header('Retry-After', String(wait));
      throw new DomainError('Many visits have started from this network. Wait a few minutes, then try again.', 'RATE_LIMITED', 429);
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
