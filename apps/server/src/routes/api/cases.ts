import { addReporterNote, caseForReporter, CASE_CATEGORIES, listCasesFor, openCase } from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

const open = z.object({
  category: z.enum(CASE_CATEGORIES),
  contractId: z.string().max(80).optional(),
  description: z.string().max(1000).optional(),
});

/** Reports and requests for help, for whoever is signed in. They never move money (order claims do that). */
export async function caseRoutes(app: FastifyInstance): Promise<void> {
  const me = (req: FastifyRequest) => ({ kind: req.user.kind, id: req.user.sub });

  app.post('/cases', { preHandler: [app.authAnyRole] }, async (req, reply) => {
    const body = open.parse(req.body ?? {});
    const filed = await openCase({ reporter: me(req), channel: 'web', category: body.category, contractId: body.contractId, description: body.description });
    return reply.code(filed.duplicate ? 200 : 201).send({ case: { id: filed.case.id, reference: filed.case.reference, status: filed.case.status }, duplicate: filed.duplicate });
  });

  app.get('/cases', { preHandler: [app.authAnyRole] }, async (req) => ({
    cases: (await listCasesFor(me(req))).map((c) => ({ id: c.id, reference: c.reference, category: c.category, status: c.status, contractId: c.contractId, createdAt: c.createdAt, updatedAt: c.updatedAt })),
  }));

  app.get('/cases/:id', { preHandler: [app.authAnyRole] }, async (req) => {
    const { id } = req.params as { id: string };
    return caseForReporter(id, me(req));
  });

  app.post('/cases/:id/notes', { preHandler: [app.authAnyRole] }, async (req) => {
    const { id } = req.params as { id: string };
    const { text } = z.object({ text: z.string().max(1000) }).parse(req.body ?? {});
    await addReporterNote(id, me(req), text);
    return caseForReporter(id, me(req));
  });
}
