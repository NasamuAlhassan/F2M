import {
  FLAG_CATEGORIES,
  FLAG_SEVERITIES,
  FLAG_STATUSES,
  FLAG_SUBJECT_KINDS,
  REVIEW_STATUSES,
  flagsForPerson,
  getFlag,
  listFlags,
  moveFlag,
  riskFlagsMode,
  runRiskFlags,
} from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

/** Who did it, as recorded: the Supabase user id from the verified token. No phone number is stored. */
const reviewerOf = (req: FastifyRequest) => `admin:${req.login.authUserId}`;

const flag01 = z.enum(['0', '1', 'true', 'false']).transform((v) => v === '1' || v === 'true');

/**
 * Risk and anomaly flags for F2M's reviewers (docs/plans/intelligence.md, section 7; RISK_FLAGS says whether any
 * exist). A flag is a question for a person. Nothing here changes a farmer, a buyer, a lot, an order, a price, a rating
 * or a payment, and there is no route that could: the only write is a reviewer saying where a flag stands, with a
 * note, into an append-only record. Flags in shadow mode are listed only when `?shadow=1` asks for them. Nothing is
 * ever shown to the person a flag names or to any other user.
 */
export async function adminFlagRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/flags', { preHandler: [app.authAdmin] }, async (req) => {
    const q = z
      .object({
        status: z.enum(FLAG_STATUSES).optional(),
        severity: z.enum(FLAG_SEVERITIES).optional(),
        category: z.enum(FLAG_CATEGORIES).optional(),
        rule: z.string().trim().min(1).max(60).optional(),
        subjectKind: z.enum(FLAG_SUBJECT_KINDS).optional(),
        subjectId: z.string().trim().min(1).max(80).optional(),
        shadow: flag01.optional(),
        cursor: z.string().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .parse(req.query ?? {});
    return listFlags(q);
  });

  // A forced run now, for a reviewer or an engineer checking a rule. It follows RISK_FLAGS: off computes nothing.
  app.post('/admin/flags/run', { preHandler: [app.authAdmin] }, async (req, reply) => {
    const body = z.object({ note: z.string().trim().max(500).optional() }).parse(req.body ?? {});
    if (riskFlagsMode() === 'off') {
      return reply.code(409).send({ error: { code: 'FLAGS_OFF', message: 'Risk flags are switched off on this server (RISK_FLAGS).' } });
    }
    req.log.info({ reviewer: reviewerOf(req), note: body.note ?? null }, 'risk flags run forced');
    return { result: await runRiskFlags() };
  });

  app.get('/admin/flags/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const q = z.object({ shadow: flag01.optional() }).parse(req.query ?? {});
    return { flag: await getFlag(id, { shadow: q.shadow }) };
  });

  // Where a flag stands. The note is required; the flag and its event are all that change.
  app.post('/admin/flags/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = z.object({ to: z.enum(REVIEW_STATUSES), note: z.string().trim().min(3, 'Say why, in a few words').max(500) }).parse(req.body ?? {});
    return { flag: await moveFlag(id, body.to, { note: body.note, reviewer: reviewerOf(req) }) };
  });

  // Every flag about one person, closed ones too, with the flags on their lots and orders.
  app.get('/admin/people/:kind/:id/flags', { preHandler: [app.authAdmin] }, async (req) => {
    const params = z.object({ kind: z.enum(['farmer', 'buyer']), id: z.string().min(1).max(80) }).parse(req.params);
    const q = z.object({ shadow: flag01.optional() }).parse(req.query ?? {});
    return { flags: await flagsForPerson(params.kind, params.id, { shadow: q.shadow }) };
  });
}
