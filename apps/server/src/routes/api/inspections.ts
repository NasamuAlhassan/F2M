import {
  addPhoto,
  canDispute,
  disputeGrading,
  DomainError,
  getContract,
  INSPECTION_BANDS,
  inspectionsForContract,
  inspectorJobs,
  inspectorOpenOrder,
  mediaUrl,
  requestInspection,
  submitInspection,
} from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const finding = z.object({
  gradeBand: z.enum(INSPECTION_BANDS),
  /** What was seen, in a sentence or two: the reason both sides are given. */
  observations: z.string().trim().min(3, 'Say what you saw').max(500),
  // Only what was actually measured. Leave out otherwise: an estimate is not a measurement.
  measuredKg: z.number().positive().max(1_000_000).optional(),
  moisturePercent: z.number().min(0).max(100).optional(),
  /** How the sample was taken, e.g. "3 of 10 bags, top and middle". */
  sampleNote: z.string().trim().max(200).optional(),
});

/** Asking for an independent inspection, and the inspector's own jobs. */
export async function inspectionRoutes(app: FastifyInstance): Promise<void> {
  app.post('/deals/:id/inspection', { preHandler: [app.authBuyerOrFarmer] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { reason } = z.object({ reason: z.string().max(300).optional() }).parse(req.body ?? {});
    const kind = req.user.kind as 'buyer' | 'farmer';
    // A farmer who may still dispute the grade (a model's REJECT waiting on them, or any grade inside
    // their window): asking is the dispute, and the inspector's grade decides (D-069, D-070).
    const order = await getContract(id).catch(() => null);
    if (kind === 'farmer' && order?.farmerId === req.user.sub && (await canDispute(order))) {
      await disputeGrading(id, req.user.sub, reason, 'web');
      const asked = (await inspectionsForContract(id)).find((i) => i.status === 'requested' || i.status === 'assigned')!;
      return reply.code(201).send({ inspection: { id: asked.id, status: asked.status, dueAt: asked.dueAt }, already: false });
    }
    const { inspection, already } = await requestInspection({ contractId: id, by: { kind, id: req.user.sub }, channel: 'web', reason });
    return reply.code(already ? 200 : 201).send({ inspection: { id: inspection.id, status: inspection.status, dueAt: inspection.dueAt }, already });
  });

  // 200 for an appointed inspector: how the web decides whether to show the inspector's screens.
  app.get('/inspector/me', { preHandler: [app.authInspector] }, async (req) => ({
    inspector: { id: req.inspector.id, name: req.inspector.name, regionCode: req.inspector.regionCode, credentials: req.inspector.credentials },
  }));

  app.get('/inspector/jobs', { preHandler: [app.authInspector] }, async (req) => ({
    jobs: (await inspectorJobs(req.inspector)).map(({ photos, ...job }) => ({ ...job, photos: photos.map((p) => ({ id: p.id, url: mediaUrl(p.path), createdAt: p.createdAt })) })),
  }));

  app.post('/inspector/jobs/:id/photos', { preHandler: [app.authInspector] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const contractId = await inspectorOpenOrder(id, req.inspector);
    const file = await req.file();
    if (!file) throw new DomainError('Attach a photo file', 'NO_FILE', 400);
    const photo = await addPhoto({ contractId, buffer: await file.toBuffer(), actor: { type: 'inspector', id: req.inspector.id } });
    return reply.code(201).send({ photo: { id: photo.id, url: mediaUrl(photo.path) } });
  });

  app.post('/inspector/jobs/:id/report', { preHandler: [app.authInspector] }, async (req) => {
    const { id } = req.params as { id: string };
    const done = await submitInspection(id, req.inspector, finding.parse(req.body ?? {}));
    return { ok: true, appliedAsGrade: done.appliedAsGrade };
  });
}
