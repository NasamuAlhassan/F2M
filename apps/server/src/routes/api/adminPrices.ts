import {
  AUTO_PRICE_SOURCES,
  MANUAL_PRICE_SOURCES,
  addReporter,
  decideReport,
  getFetches,
  listOutlookSwitches,
  listReporters,
  listReports,
  PRICE_OBSERVATION_STATUSES,
  PRICE_REPORTER_KINDS,
  priceFetchEnabled,
  reporterEvents,
  runPriceFetch,
  setOutlookSwitch,
  setReporterReliability,
  setReporterStatus,
} from '@ftm/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

/** Who did it, as recorded: the Supabase user id from the verified token. No phone number is stored. */
const reviewerOf = (req: FastifyRequest) => `admin:${req.login.authUserId}`;

const note = z.string().trim().min(3, 'Say why, in a few words').max(500);

/**
 * F2M's reviewers manage the people who report market prices, and decide the reports that look far from
 * usual (docs/plans/intelligence.md, section 4). Every change needs a note and is written to an
 * append-only record. Nothing here pays anyone: rewards are the owner's decision.
 */
export async function adminPriceRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/reporters', { preHandler: [app.authAdmin] }, async () => ({ reporters: await listReporters() }));

  app.get('/admin/reporters/:id/events', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    return { events: await reporterEvents(id) };
  });

  app.post('/admin/reporters', { preHandler: [app.authAdmin] }, async (req, reply) => {
    const body = z
      .object({
        phone: z.string().trim().min(9).max(20),
        name: z.string().trim().min(2).max(80),
        regionCode: z.string().min(1).max(40),
        kind: z.enum(PRICE_REPORTER_KINDS),
        userId: z.string().trim().min(1).max(80).optional(),
        reliability: z.number().min(0).max(1).optional(),
        note,
      })
      .parse(req.body ?? {});
    const { userId, ...rest } = body;
    const reporter = await addReporter({ ...rest, authUserId: userId, reviewer: reviewerOf(req) });
    return reply.code(201).send({ reporter });
  });

  // Pause or resume, or set the reliability score (0 to 1); one change at a time, each with its reason.
  app.post('/admin/reporters/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = z
      .object({ status: z.enum(['active', 'paused']).optional(), reliability: z.number().min(0).max(1).optional(), note })
      .refine((b) => (b.status === undefined) !== (b.reliability === undefined), { message: 'Change the status or the reliability, one at a time' })
      .parse(req.body ?? {});
    const by = { reviewer: reviewerOf(req), note: body.note };
    const reporter = body.status ? await setReporterStatus(id, body.status, by) : await setReporterReliability(id, body.reliability!, by);
    return { reporter };
  });

  // Reports waiting for a person (default), or any other status.
  app.get('/admin/price-reports', { preHandler: [app.authAdmin] }, async (req) => {
    const { status } = z.object({ status: z.enum(PRICE_OBSERVATION_STATUSES).default('held') }).parse(req.query ?? {});
    return { reports: await listReports({ status }) };
  });

  app.post('/admin/price-reports/:id', { preHandler: [app.authAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    const body = z.object({ to: z.enum(['accepted', 'rejected']), note }).parse(req.body ?? {});
    const row = await decideReport(id, body.to, { reviewer: reviewerOf(req), note: body.note });
    return { report: { id: row.id, status: row.status } };
  });

  // Published price sources: when each was last fetched, how far its data reaches, and what went wrong.
  // 'worldbank' is listed as a manual source; nothing fetches it (domain/priceFetch.ts says why).
  app.get('/admin/price-sources', { preHandler: [app.authAdmin] }, async () => {
    const rows = new Map((await getFetches()).map((f) => [f.source, f]));
    const view = (source: string, label: string, note: string, manual: boolean) => {
      const f = rows.get(source);
      return {
        source,
        label,
        note,
        manual,
        lastRunAt: f?.lastRunAt ?? null,
        lastOkAt: f?.lastOkAt ?? null,
        lastRows: f?.lastRows ?? null,
        lastDataDate: f?.lastDataDate ?? null,
        lastError: f?.lastError ?? null,
      };
    };
    return {
      fetchEnabled: priceFetchEnabled(),
      sources: [
        ...AUTO_PRICE_SOURCES.map((s) => view(s.source, s.label, s.note, false)),
        ...MANUAL_PRICE_SOURCES.map((s) => view(s.source, s.label, s.note, true)),
      ],
    };
  });

  // Fetch one source now, ignoring the 20-hour gap (not PRICE_FETCH, and never on the practice server).
  app.post('/admin/price-sources/:source/fetch', { preHandler: [app.authAdmin] }, async (req, reply) => {
    const { source } = req.params as { source: string };
    const body = z.object({ note }).parse(req.body ?? {});
    if (MANUAL_PRICE_SOURCES.some((s) => s.source === source)) {
      return reply.code(400).send({ error: { code: 'MANUAL_SOURCE', message: 'This source is imported by hand; it cannot be fetched.' } });
    }
    const auto = AUTO_PRICE_SOURCES.find((s) => s.source === source);
    if (!auto) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'No such price source' } });
    req.log.info({ source, reviewer: reviewerOf(req), note: body.note }, 'price source fetch forced');
    const outcome = await runPriceFetch(auto.source, { force: true });
    if (outcome.status === 'skipped') {
      return reply.code(409).send({ error: { code: 'FETCH_OFF', message: 'Fetching is switched off on this server (PRICE_FETCH, or the practice server).' }, outcome });
    }
    return { outcome, source: (await getFetches()).find((f) => f.source === auto.source) ?? null };
  });

  // The kill switch for outlooks (docs/plans/intelligence.md, section 5.3): hide one kind of outlook for one crop, with a reason.
  app.get('/admin/outlook-switches', { preHandler: [app.authAdmin] }, async () => ({
    switches: (await listOutlookSwitches()).map((s) => ({ commodityCode: s.commodityCode, kind: s.kind, suppressed: s.suppressed, note: s.note, reviewer: s.reviewer, updatedAt: s.updatedAt })),
  }));

  app.post('/admin/outlook-switches', { preHandler: [app.authAdmin] }, async (req) => {
    const body = z
      .object({ commodityCode: z.string().trim().min(1).max(40), kind: z.enum(['price', 'supply', 'demand']), suppressed: z.boolean(), note })
      .parse(req.body ?? {});
    const row = await setOutlookSwitch({ commodityCode: body.commodityCode.toUpperCase(), kind: body.kind, suppressed: body.suppressed, note: body.note, reviewer: reviewerOf(req) });
    return { switch: { commodityCode: row.commodityCode, kind: row.kind, suppressed: row.suppressed, note: row.note, reviewer: row.reviewer, updatedAt: row.updatedAt } };
  });
}
