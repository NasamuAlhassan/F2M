import {
  acceptedVersion,
  cancelDeletion,
  deletionBlockers,
  exportData,
  pendingDeletion,
  PRIVACY_NOTICE,
  PRIVACY_VERSION,
  recordConsent,
  requestDeletion,
} from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

/** The privacy notice, consent, a copy of your data, and asking for deletion. */
export async function privacyRoutes(app: FastifyInstance): Promise<void> {
  const me = (req: FastifyRequest) => ({ kind: req.user.kind, id: req.user.sub });
  const status = async (req: FastifyRequest) => {
    const request = await pendingDeletion(me(req));
    return {
      version: PRIVACY_VERSION,
      acceptedVersion: await acceptedVersion(me(req)),
      deletion: request ? { requestedAt: request.createdAt, blockers: await deletionBlockers(me(req)) } : null,
    };
  };

  // Readable before signing up.
  app.get('/public/privacy', async () => ({ version: PRIVACY_VERSION, notice: PRIVACY_NOTICE }));

  app.get('/privacy', { preHandler: [app.authAnyRole] }, status);

  app.post('/privacy/consent', { preHandler: [app.authAnyRole] }, async (req) => {
    const { version } = z.object({ version: z.string().max(20) }).parse(req.body ?? {});
    await recordConsent(me(req), version, 'web');
    return status(req);
  });

  app.get('/privacy/export', { preHandler: [app.authAnyRole] }, async (req) => exportData(me(req)));

  app.post('/privacy/delete-request', { preHandler: [app.authAnyRole] }, async (req) => {
    z.object({ confirm: z.literal('DELETE') }).parse(req.body ?? {});
    await requestDeletion(me(req), 'web');
    return status(req);
  });

  app.delete('/privacy/delete-request', { preHandler: [app.authAnyRole] }, async (req) => {
    await cancelDeletion(me(req));
    return status(req);
  });
}
