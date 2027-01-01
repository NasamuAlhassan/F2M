import {
  addInspector,
  aiTrail,
  listDriverStrikes,
  pilotSummary,
  liveTrips,
  waiveStrike,
  assignInspection,
  cancelInspection,
  inspectionQueue,
  listInspectors,
  setInspectorActive,
  completeDeletion,
  deletionQueue,
  caseForReview,
  caseQueue,
  CASE_STATUSES,
  reviewCase,
  claimCase,
  claimReviewQueue,
  getClaim,
  listPeopleForReview,
  owedRefunds,
  pendingManualPayments,
  recordRefundSent,
  resolveClaim,
  setVerification,
  settlePaymentByHand,
  VERIFICATION_CHECKS,
  VERIFICATION_LEVELS,
} from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

const decision = z.object({
  /** Pesewas to take off the farmer's pay, 0 up to what the buyer asked. Leave out on an accepted claim. */
  deduction: z.number().int().min(0).optional(),
  /** Why, in a sentence: it is the record of the decision (and what a dispute is answered with). */
  note: z.string().trim().min(3, 'Say why, in a few words').max(500),
});

const settle = z.object({
  outcome: z.enum(['successful', 'failed']),
  /** The MoMo transaction id the reviewer saw: the proof a payment happened. Required for 'successful'. */
  reference: z.string().trim().max(80).default(''),
  note: z.string().trim().max(500).optional(),
  /** Record a MoMo reference already used (one transfer covering two payments). */
  allowRepeat: z.boolean().optional(),
});

const refundSent = z.object({
  /** Pesewas actually sent. Less than is owed leaves the rest listed; more is refused. */
  amount: z.number().int().positive(),
  reference: z.string().trim().min(3).max(80),
  note: z.string().trim().max(500).optional(),
  allowRepeat: z.boolean().optional(),
});

const kind = z.enum(['farmer', 'buyer', 'driver']);
const verify = z.object({
  kind,
  id: z.string().min(1),
  level: z.enum(VERIFICATION_LEVELS),
  checks: z.array(z.enum(VERIFICATION_CHECKS)).default([]),
  note: z.string().trim().max(500).optional(),
});

/** Who did it, as recorded: the Supabase user id from the verified token. No phone number is stored. */
const reviewerOf = (req: FastifyRequest) => `admin:${req.login.authUserId}`;

/**
 * F2M's own reviewers (ADMIN_USER_IDS): who decides a refused claim once the
 * simulator is off. Every route needs a verified login on that list.
 */
export async function adminRoutes(app: FastifyInstance): Promise<void> {
  // 200 for a reviewer, 401/403 otherwise: how the web decides whether to show the reviewer desk.
  app.get('/admin/me', { preHandler: [app.authAdmin] }, async (req) => ({ reviewer: true, id: req.login.authUserId, phone: req.login.phone }));

  // The queue, oldest first. `?all=1` adds accepted claims that still need marking as reviewed.
  app.get('/admin/claims', { preHandler: [app.authAdmin] }, async (req) => {
    const { all } = z.object({ all: z.enum(['0', '1', 'true', 'false']).optional() }).parse(req.query ?? {});
    return { claims: await claimReviewQueue({ all: all === '1' || all === 'true' }) };
  });

  app.get('/admin/claims/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    return await claimCase(await getClaim(id));
  });

  // How the pilot is going, in a handful of numbers.
  app.get('/admin/summary', { preHandler: [app.authAdmin] }, async () => pilotSummary());
  // A sale's "AI at work" trail in full, with what the speech model heard (the farmer's own words).
  app.get('/admin/deals/:id/trail', { preHandler: [app.authAdmin] }, async (req) => aiTrail((req.params as { id: string }).id, 'staff'));
  // Deliveries on the road now, with the driver's last shared position.
  app.get('/admin/trips', { preHandler: [app.authAdmin] }, async () => ({ trips: await liveTrips() }));

  // The pilot rail (PAYMENT_PROVIDER=manual): money a person must look for or send by hand.
  app.get('/admin/driver-strikes', { preHandler: [app.authAdmin] }, async () => ({ strikes: await listDriverStrikes() }));

  app.post('/admin/driver-strikes/:id/waive', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    await waiveStrike(id, `admin:${req.login.authUserId}`);
    return { ok: true };
  });

  app.get('/admin/payments', { preHandler: [app.authAdmin] }, async () => ({
    tasks: (await pendingManualPayments()).map((t) => ({
      id: t.payment.id,
      task: t.task,
      party: t.party,
      reference: t.reference,
      amount: t.payment.amount,
      msisdn: t.payment.counterpartyMsisdn,
      contractId: t.payment.contractId,
      jobId: t.payment.jobId,
      kind: t.payment.kind,
      createdAt: t.payment.createdAt,
      dueBy: t.dueBy,
      overdue: t.overdue,
    })),
  }));

  app.post('/admin/payments/:id/settle', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = settle.parse(req.body ?? {});
    const payment = await settlePaymentByHand(id, body.outcome, { reviewer: reviewerOf(req), reference: body.reference, note: body.note, allowRepeat: body.allowRepeat });
    return { payment: { id: payment.id, status: payment.status } };
  });

  // Money owed back to buyers that a person has to send (cancellations, deductions, late payments).
  app.get('/admin/refunds', { preHandler: [app.authAdmin] }, async () => ({ refunds: await owedRefunds() }));

  app.post('/admin/refunds/:contractId/sent', { preHandler: [app.authAdmin] }, async (req) => {
    const { contractId } = req.params as { contractId: string };
    await recordRefundSent(contractId, { ...refundSent.parse(req.body ?? {}), reviewer: reviewerOf(req) });
    return { ok: true };
  });

  // Who F2M has checked: people of one kind with their standing, searchable by name or phone.
  app.get('/admin/people', { preHandler: [app.authAdmin] }, async (req) => {
    const q = z
      .object({ kind, q: z.string().max(60).optional(), level: z.enum(VERIFICATION_LEVELS).optional() })
      .parse(req.query ?? {});
    return { people: await listPeopleForReview(q.kind, { q: q.q, level: q.level }) };
  });

  // Set a standing. Appends to the record; it never overwrites who decided what before.
  app.post('/admin/verification', { preHandler: [app.authAdmin] }, async (req) => {
    const body = verify.parse(req.body ?? {});
    return { verification: await setVerification({ ...body, reviewer: reviewerOf(req) }) };
  });

  // Reports and requests for help. Escalated first, then oldest; resolved ones only with ?status=resolved.
  app.get('/admin/cases', { preHandler: [app.authAdmin] }, async (req) => {
    const { status } = z.object({ status: z.enum(CASE_STATUSES).optional() }).parse(req.query ?? {});
    return { cases: await caseQueue({ status }) };
  });

  app.get('/admin/cases/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    return caseForReview(id);
  });

  // `note` is private to reviewers; `answer` is sent to the person; resolving needs an answer.
  app.post('/admin/cases/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ status: z.enum(CASE_STATUSES).optional(), note: z.string().max(1000).optional(), answer: z.string().max(300).optional() })
      .parse(req.body ?? {});
    await reviewCase(id, { reviewer: reviewerOf(req), ...body });
    return caseForReview(id);
  });

  // Independent inspectors: appoint (or update) by Supabase user id, switch off, and send them out.
  app.get('/admin/inspectors', { preHandler: [app.authAdmin] }, async () => ({ inspectors: await listInspectors() }));

  app.post('/admin/inspectors', { preHandler: [app.authAdmin] }, async (req) => {
    const body = z
      .object({
        userId: z.string().trim().min(1).max(80),
        name: z.string().trim().min(2).max(80),
        phone: z.string().trim().min(9).max(20),
        regionCode: z.string().min(1).max(40),
        credentials: z.string().trim().min(3, 'Say what qualifies them').max(300),
      })
      .parse(req.body ?? {});
    const { userId, ...rest } = body;
    return { inspector: await addInspector({ ...rest, authUserId: userId, reviewer: reviewerOf(req) }) };
  });

  app.post('/admin/inspectors/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const { active } = z.object({ active: z.boolean() }).parse(req.body ?? {});
    return { inspector: await setInspectorActive(id, active) };
  });

  app.get('/admin/inspections', { preHandler: [app.authAdmin] }, async () => ({ inspections: await inspectionQueue() }));

  app.post('/admin/inspections/:id/assign', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const { inspectorId } = z.object({ inspectorId: z.string().min(1) }).parse(req.body ?? {});
    const inspection = await assignInspection(id, inspectorId);
    return { inspection: { id: inspection.id, status: inspection.status, dueAt: inspection.dueAt } };
  });

  app.post('/admin/inspections/:id/cancel', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body ?? {});
    await cancelInspection(id, reason);
    return { ok: true };
  });

  // People who asked for their account to be removed, with what still stands in the way.
  app.get('/admin/deletions', { preHandler: [app.authAdmin] }, async () => ({ requests: await deletionQueue() }));

  app.post('/admin/deletions/:id/complete', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    await completeDeletion(id, reviewerOf(req));
    return { ok: true };
  });

  app.post('/admin/claims/:id/resolve', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = decision.parse(req.body ?? {});
    return { claim: await resolveClaim(id, { deduction: body.deduction, note: body.note, reviewer: reviewerOf(req) }) };
  });
}
