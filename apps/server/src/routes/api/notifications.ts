import { getDriverById, getFarmerById, listBuyerNotifications, listInbox, markInboxRead, markNotificationsRead, unreadNotificationCount } from '@ftm/core';
import type { FastifyRequest } from 'fastify';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const readSchema = z.object({ ids: z.array(z.string()).optional() }).default({});

export async function notificationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/notifications', { preHandler: [app.authBuyer] }, async (req) => {
    const buyerId = req.user.sub;
    return {
      unread: await unreadNotificationCount(buyerId),
      notifications: (await listBuyerNotifications(buyerId)).map((n) => ({
        id: n.id,
        templateKey: n.templateKey,
        message: n.message,
        contractId: n.contractId,
        lotId: n.lotId,
        jobId: n.jobId,
        readAt: n.readAt,
        createdAt: n.createdAt,
      })),
    };
  });

  app.post('/notifications/read', { preHandler: [app.authBuyer] }, async (req) => {
    const { ids } = readSchema.parse(req.body ?? {});
    return { marked: await markNotificationsRead(req.user.sub, ids) };
  });

  // What F2M has told a farmer or a driver (the SMS their phone got), for the one signed in
  // with that phone. Buyers have /notifications above; here they get an empty list.
  const inboxOwner = async (req: FastifyRequest): Promise<{ phone: string; owner: string } | null> => {
    if (req.user.kind === 'buyer') return null;
    const person = req.user.kind === 'farmer' ? await getFarmerById(req.user.sub) : await getDriverById(req.user.sub);
    return person ? { phone: person.phone, owner: `${req.user.kind}:${req.user.sub}` } : null;
  };

  app.get('/messages', { preHandler: [app.authAnyRole] }, async (req) => {
    const who = await inboxOwner(req);
    return who ? listInbox(who) : { unread: 0, messages: [] };
  });

  app.post('/messages/read', { preHandler: [app.authAnyRole] }, async (req) => {
    const who = await inboxOwner(req);
    // `upTo`: the createdAt of the newest message the screen showed. Without it, everything so far.
    const { upTo } = z.object({ upTo: z.number().int().positive().optional() }).parse(req.body ?? {});
    const readUpTo = who ? await markInboxRead(who.owner, upTo) : 0;
    return { ok: true, readUpTo };
  });
}
