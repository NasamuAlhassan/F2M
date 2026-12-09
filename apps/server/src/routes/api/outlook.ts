import { buyerCadences, cadenceOutlook, demandOutlook, intentionsOutlook, outlookSkill, priceOutlook, supplyOutlook, t } from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const query = z.object({
  commodity: z.string().trim().min(1).max(40),
  regionCode: z.string().trim().min(1).max(40).optional(),
  locale: z.string().max(8).default('en'),
});

/**
 * Outlooks (docs/plans/intelligence.md, section 5): what the records say about the coming weeks and months,
 * for prices, supply and demand. Public, like the notice board: totals and aggregates only, never a name, a
 * phone number or an id, and every answer says "not enough data" when that is the case, with the standing line
 * ("a guide, not a promise; an estimate, not an official price"). A buyer may read their own repeat-order
 * cadence and nobody else's.
 */
export async function outlookRoutes(app: FastifyInstance): Promise<void> {
  // Price: the usual season always (when there are enough years); a range for next month and the month after
  // only for a crop whose forecast has beaten "same as now" on past months.
  app.get('/outlook/price', async (req) => {
    const q = query.parse(req.query);
    const outlook = await priceOutlook({ commodityCode: q.commodity.toUpperCase(), regionCode: q.regionCode, locale: q.locale });
    return { generatedAt: outlook.asOf, outlook, disclaimer: t(q.locale, outlook.disclaimerKey) };
  });

  // Supply: what farmers listed as ready by week (`reported`), and what farmers say they expect (`farmersSay`), each with its own gate.
  app.get('/outlook/supply', async (req) => {
    const q = query.parse(req.query);
    const input = { commodityCode: q.commodity.toUpperCase(), regionCode: q.regionCode, locale: q.locale };
    const reported = await supplyOutlook(input);
    const farmersSay = await intentionsOutlook(input);
    return { generatedAt: reported.asOf, reported, farmersSay, disclaimer: t(q.locale, reported.disclaimerKey) };
  });

  // Demand: what buyers have asked for by delivery week (`requests`), and how often repeat buyers usually order (`cadence`, an aggregate).
  app.get('/outlook/demand', async (req) => {
    const q = query.parse(req.query);
    const input = { commodityCode: q.commodity.toUpperCase(), regionCode: q.regionCode, locale: q.locale };
    const requests = await demandOutlook(input);
    const cadence = await cadenceOutlook(input);
    return { generatedAt: requests.asOf, requests, cadence, disclaimer: t(q.locale, requests.disclaimerKey) };
  });

  // The backtest behind all of it, in the open: for each crop, how many past months were tested, how the method's errors compare
  // with "same as now", how often its ranges held, and whether it is shown. 'not_enough_history' when there is nothing to test.
  app.get('/outlook/skill', async (req) => {
    const q = z.object({ commodity: z.string().trim().min(1).max(40).optional() }).parse(req.query);
    return { generatedAt: Date.now(), crops: await outlookSkill(q.commodity?.toUpperCase()) };
  });

  // A buyer's own order rhythm, crop by crop, for crops with enough completed orders. Theirs alone.
  app.get('/buyer/outlook/cadence', { preHandler: [app.authBuyer] }, async (req) => {
    const locale = z.object({ locale: z.string().max(8).default('en') }).parse(req.query).locale;
    const own = await buyerCadences(req.user.sub, locale);
    return { generatedAt: Date.now(), ...own, disclaimer: t(locale, own.disclaimerKey) };
  });
}
