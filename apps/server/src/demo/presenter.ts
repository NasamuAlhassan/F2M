import { timingSafeEqual } from 'node:crypto';
import { config } from '@ftm/core';
import type { FastifyReply, FastifyRequest } from 'fastify';

export type PresenterVerdict = 'ok' | 'key-unset' | 'wrong-key';

/**
 * Whether a request may move the clock, decide a claim or reset the scene (docs/DEMO.md).
 *
 * - A key is set (DEMO_PRESENTER_KEY): the x-presenter-key header must match it, compared in
 *   constant time so the answer's timing says nothing about how much of a guess was right.
 * - No key, in demo mode: nobody may. At a booth anyone can reach the server, and these routes
 *   would let a stranger end everyone's orders.
 * - No key, outside demo mode: open, as the simulator has always been (the tests and the
 *   simulator's own tools rely on it).
 */
export function presenterVerdict(sent: string | string[] | undefined): PresenterVerdict {
  const key = config.DEMO_PRESENTER_KEY;
  if (!key) return config.demoMode ? 'key-unset' : 'ok';
  const given = Buffer.from(typeof sent === 'string' ? sent : '');
  const want = Buffer.from(key);
  return given.length === want.length && timingSafeEqual(given, want) ? 'ok' : 'wrong-key';
}

/** preHandler for the presenter's routes: 403 while demo mode has no key, 401 for a missing or wrong key. */
export async function presenterOnly(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const verdict = presenterVerdict(req.headers['x-presenter-key']);
  if (verdict === 'key-unset') {
    return reply.code(403).send({ error: { code: 'PRESENTER_KEY_UNSET', message: 'DEMO_PRESENTER_KEY is not set on the server, so the presenter controls are off' } });
  }
  if (verdict === 'wrong-key') {
    return reply.code(401).send({ error: { code: 'PRESENTER_ONLY', message: 'Presenter key required' } });
  }
  return undefined;
}
