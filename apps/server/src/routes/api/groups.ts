import {
  answerInvite,
  closeGroup,
  confirmCombinedOrder,
  createGroup,
  getCombinedProposal,
  getGroupView,
  inviteMember,
  leaveGroup,
  listGroupRequests,
  listGroupsForFarmer,
  listGroupsForReview,
  ORGANISATION_KINDS,
  putForward,
  removeMember,
  verifyGroup,
} from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { offerView } from './offers';

/** Farmer groups and combined orders (docs/specs/groups.md). */

const createSchema = z.object({
  name: z.string().min(1).max(100),
  kind: z.enum(ORGANISATION_KINDS),
  regionCode: z.string().optional(),
  community: z.string().max(60).optional(),
});
const confirmSchema = z.object({ offerIds: z.array(z.string().min(1)).min(1).max(200), total: z.number().int().positive() });

export async function groupRoutes(app: FastifyInstance): Promise<void> {
  // ── buyer: one proposal, one confirmation ──
  app.get('/demands/:id/combined', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    return { proposal: await getCombinedProposal(id, req.user.sub) };
  });
  app.post('/demands/:id/combined/confirm', { preHandler: [app.authBuyer] }, async (req) => {
    const { id } = req.params as { id: string };
    await confirmCombinedOrder(id, req.user.sub, confirmSchema.parse(req.body ?? {}));
    return { proposal: await getCombinedProposal(id, req.user.sub) };
  });

  // ── farmer, as member or representative ──
  const farmer = { preHandler: [app.authFarmer] };
  app.get('/farmer/groups', farmer, async (req) => ({ groups: await listGroupsForFarmer(req.user.sub) }));
  app.post('/farmer/groups', farmer, async (req, reply) => {
    const org = await createGroup(req.user.sub, createSchema.parse(req.body ?? {}));
    return reply.code(201).send(await getGroupView(org.id, req.user.sub));
  });
  app.get('/farmer/groups/:id', farmer, async (req) => {
    const { id } = req.params as { id: string };
    return getGroupView(id, req.user.sub);
  });
  app.post('/farmer/groups/:id/invites', farmer, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { phone } = z.object({ phone: z.string().min(1) }).parse(req.body ?? {});
    await inviteMember(id, req.user.sub, phone);
    return reply.code(201).send(await getGroupView(id, req.user.sub));
  });
  app.post('/farmer/groups/:id/answer', farmer, async (req) => {
    const { id } = req.params as { id: string };
    const { join } = z.object({ join: z.boolean() }).parse(req.body ?? {});
    await answerInvite(id, req.user.sub, join, 'web');
    return { groups: await listGroupsForFarmer(req.user.sub) };
  });
  app.post('/farmer/groups/:id/leave', farmer, async (req) => {
    const { id } = req.params as { id: string };
    await leaveGroup(id, req.user.sub);
    return { groups: await listGroupsForFarmer(req.user.sub) };
  });
  app.delete('/farmer/groups/:id/members/:memberId', farmer, async (req) => {
    const { id, memberId } = req.params as { id: string; memberId: string };
    await removeMember(id, req.user.sub, memberId);
    return getGroupView(id, req.user.sub);
  });
  app.post('/farmer/groups/:id/close', farmer, async (req) => {
    const { id } = req.params as { id: string };
    await closeGroup(id, req.user.sub);
    return { groups: await listGroupsForFarmer(req.user.sub) };
  });
  app.get('/farmer/groups/:id/requests', farmer, async (req) => {
    const { id } = req.params as { id: string };
    return { requests: await listGroupRequests(id, req.user.sub) };
  });
  app.post('/farmer/groups/:id/requests/:demandId/parts', farmer, async (req, reply) => {
    const { id, demandId } = req.params as { id: string; demandId: string };
    const body = z.object({ lotId: z.string().min(1), units: z.number().int().positive() }).parse(req.body ?? {});
    // The representative is not a party to the thread: only its summary goes back.
    const offer = await offerView(await putForward(id, req.user.sub, demandId, body));
    return reply.code(201).send({ part: { offerId: offer.id, status: 'asked', current: offer.current } });
  });

  // ── reviewer ──
  app.get('/admin/groups', { preHandler: [app.authAdmin] }, async () => ({ groups: await listGroupsForReview() }));
  app.post('/admin/groups/:id/verify', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    await verifyGroup(id, req.login.authUserId);
    return { groups: await listGroupsForReview() };
  });
}
