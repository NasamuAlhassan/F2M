import {
  config,
  buildBoard,
  getCommodityByCode,
  guidanceText,
  ingestFeed,
  latestByMarket,
  listCommodities,
  listMarketPrices,
  listUnits,
  marketOverview,
  priceGuidance,
  priceOutlook,
  priceSeries,
  priceTrend,
  practicePricesCount,
  submitReport,
  supplyDemandByRegion,
  estimatePrice,
  t,
  t as translate,
  trendText,
  DomainError,
} from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

// `locale`: the language for the sentences (trendText, outlook.text). The figures and the
// `trend.direction` code are in every answer, for a screen that words them itself.
const regionQuery = z.object({ regionCode: z.string().optional(), locale: z.string().default('en') });

/** The unit a crop is usually sold in — the biggest formal one — so prices read "per bag", not only "per kg". */
function primaryUnit(commodityId: string) {
  const all = listUnits(commodityId);
  const formal = all.filter((u) => !u.isInformal);
  const pool = formal.length > 0 ? formal : all;
  const unit = [...pool].sort((a, b) => b.kgPerUnit - a.kgPerUnit)[0];
  return unit ? { code: unit.code, name: t('en', unit.nameKey), kgPerUnit: unit.kgPerUnit } : null;
}

const DAY = 24 * 60 * 60 * 1000;
/** The calendar day of a one-day bucket that began a millisecond before it. */
const dayOf = (bucketStart: number) => new Date(bucketStart + DAY - 1).toISOString().slice(0, 10);

/**
 * Prices (D-053) — public, like the notice board at the market gate. Everything
 * is computed from the price history; no endpoint here accepts a price except
 * the token-guarded feed.
 */
export async function priceRoutes(app: FastifyInstance): Promise<void> {
  // The whole market at a glance: price, trend, sparkline, and who has / wants what.
  app.get('/prices/overview', async (req) => {
    const { regionCode, locale } = regionQuery.parse(req.query);
    const now = Date.now();
    const rows = (await marketOverview({ regionCode, now })).map((o) => {
      const commodity = getCommodityByCode(o.commodityCode);
      return {
        ...o,
        commodityName: t('en', commodity.nameKey),
        unit: primaryUnit(commodity.id),
        trendText: trendText(o.trend, locale),
      };
    });
    // simulated: practice prices may be in these figures (the practice server, demo mode), so screens say "Practice".
    return { generatedAt: now, simulated: practicePricesCount(), crops: rows };
  });

  // The daily price board (docs/plans/intelligence.md, section 4): one row per crop, a headline only when
  // enough independent people support it, three separate lines (observed, official, estimate), computed
  // from the evidence on every read. Public, like the notice board at the market gate.
  app.get('/prices/board', async (req) => {
    const { regionCode, locale } = regionQuery.parse(req.query);
    const board = await buildBoard({ regionCode, locale, simulated: practicePricesCount() });
    return { generatedAt: board.generatedAt, simulated: board.simulated, regionCode: board.regionCode, crops: board.crops };
  });

  // Is this login a price reporter? 200 with the kind, or 403 for anyone else, so a screen can decide whether
  // to show the report form. It says nothing about what they have reported.
  app.get('/prices/reporter/me', { preHandler: [app.authReporter] }, async (req) => ({ kind: req.reporter.kind, status: req.reporter.status }));

  // A reporter's price for one crop in one market (price in pesewas per unit). Held or rejected when far from
  // the usual; it never reaches the board until a person confirms a held one. Nothing is paid or promised here.
  app.post('/prices/report', { preHandler: [app.authReporter] }, async (req, reply) => {
    const body = z
      .object({
        commodityCode: z.string().min(1).max(40),
        regionCode: z.string().min(1).max(40),
        market: z.string().trim().min(2).max(60),
        unitCode: z.string().min(1).max(40),
        price: z.number().int().positive(),
        observedAt: z.number().int().positive().optional(),
        // The language for `message`; `reasonKey` is there for a screen that words it itself.
        locale: z.string().max(10).default('en'),
      })
      .parse(req.body ?? {});
    const { locale, ...report } = body;
    const outcome = await submitReport(req.reporter, report);
    return reply.code(201).send({ status: outcome.status, reasonKey: outcome.reasonKey, message: translate(locale, outcome.reasonKey) });
  });

  // DEPRECATED: use /prices/board, which counts independent reporters and says when there is not enough data.
  // Day by day, and what changed since the last day with a price. Only days that have one.
  app.get('/prices/daily', async (req) => {
    const { regionCode } = regionQuery.parse(req.query);
    const now = Date.now();
    // Calendar days, which in Ghana are UTC days: count back from the last moment of today.
    const endOfToday = (Math.floor(now / DAY) + 1) * DAY - 1;
    const crops = await Promise.all(
      listCommodities().map(async (commodity) => {
        const points = (await priceSeries(commodity.id, { regionCode, days: 90, bucketDays: 1, now: endOfToday }))
          .slice(-30)
          .map((p) => ({ day: dayOf(p.t), pricePerKg: p.median, count: p.count }));
        const latest = points.at(-1) ?? null;
        const previous = points.at(-2) ?? null;
        return {
          commodityCode: commodity.code,
          commodityName: t('en', commodity.nameKey),
          unit: primaryUnit(commodity.id),
          latest: latest && { day: latest.day, pricePerKg: latest.pricePerKg },
          previous: previous && { day: previous.day, pricePerKg: previous.pricePerKg },
          change: latest && previous ? latest.pricePerKg / previous.pricePerKg - 1 : null,
          series: points,
        };
      }),
    );
    return { generatedAt: now, simulated: practicePricesCount(), crops };
  });

  // One crop in depth: this week's picture, the long history, the seasons, the markets.
  app.get<{ Params: { code: string } }>('/prices/crop/:code', async (req) => {
    const { regionCode, locale } = regionQuery.parse(req.query);
    const commodity = getCommodityByCode(req.params.code.toUpperCase());
    const now = Date.now();
    // The gated outlook (domain/outlook.ts): the usual season, and a range ahead only for a crop whose forecast has beaten "same as now".
    const outlook = await priceOutlook({ commodityCode: commodity.code, regionCode: regionCode ?? null, now, locale });
    return {
      commodityCode: commodity.code,
      commodityName: t('en', commodity.nameKey),
      unit: primaryUnit(commodity.id),
      estimate: await estimatePrice(commodity.id, { regionCode, now }),
      trend30: await priceTrend(commodity.id, { regionCode, windowDays: 30, now }),
      trend90: await priceTrend(commodity.id, { regionCode, windowDays: 90, now }),
      recent: await priceSeries(commodity.id, { regionCode, days: 120, bucketDays: 7, now }),
      history: await priceSeries(commodity.id, { regionCode, days: 365 * 6, bucketDays: 30, now }),
      markets: await (async () => {
              // Market reports first; the seed's reference quotes fill in markets nobody has reported.
              const reported = (await latestByMarket(commodity.id, now)).map((m) => ({ ...m, kind: 'report' as const }));
              const named = new Set(reported.map((m) => m.market));
              const reference = (await listMarketPrices(commodity.id))
                .filter((p) => !named.has(p.market))
                .map((p) => ({ market: p.market, regionCode: p.regionCode, pricePerKg: p.pricePerKg, observedAt: p.recordedAt, source: 'reference' as const, kind: 'reference' as const }));
              return [...reported, ...reference];
            })(),
      // The new gated shape (see /outlook/price). Four fields keep their old names because the web page reads them: `text` (now the
      // usual-season sentence, never a forward arrow), `years`, `peakMonth` and `lowMonth`; each is null when there is no descriptor.
      // `nextMonth` and `twoMonths` are objects now, and absent unless this crop's forecast passed its test.
      outlook: {
        ...outlook,
        text: outlook.descriptor?.sentence ?? null,
        years: outlook.descriptor?.years ?? null,
        peakMonth: outlook.descriptor?.highMonth ?? null,
        lowMonth: outlook.descriptor?.lowMonth ?? null,
        disclaimer: t(locale, outlook.disclaimerKey),
      },
      whereItIs: await supplyDemandByRegion(commodity.id, now),
      simulated: practicePricesCount(),
      generatedAt: now,
    };
  });

  // "Is this a sensible price?" — the same answer the phone and the call give.
  app.get('/prices/check', async (req) => {
    const q = z
      .object({
        commodity: z.string().min(1),
        unit: z.string().optional(),
        regionCode: z.string().optional(),
        price: z.coerce.number().int().positive().optional(), // pesewas, per unit if `unit` is given, else per kg
        side: z.enum(['sell', 'buy']).default('sell'),
        locale: z.string().default('en'),
      })
      .parse(req.query);
    const g = await priceGuidance({
          commodityCode: q.commodity.toUpperCase(),
          unitCode: q.unit,
          regionCode: q.regionCode,
          price: q.price ?? null,
          side: q.side,
        });
    return {
      ...g,
      simulated: practicePricesCount(),
      message: guidanceText(g, q.locale),
      trendText: trendText(g.trend, q.locale),
      ageDays: g.estimate ? Math.max(0, Math.round((Date.now() - g.estimate.newestAt) / DAY)) : null,
    };
  });

  // A partner's or collector's current prices, in the shape of docs/PRICES.md.
  // Closed unless PRICE_INGEST_TOKEN is set, and the token is compared in constant time.
  app.post('/feeds/prices', async (req, reply) => {
    const token = config.PRICE_INGEST_TOKEN;
    const sent = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    // Compared as bytes: timingSafeEqual throws on buffers of different length, and a header
    // the same length in characters can be longer in bytes.
    const a = Buffer.from(sent);
    const ok = token && a.length === Buffer.byteLength(token) && timingSafeEqual(a, Buffer.from(token));
    if (!ok) return reply.code(token ? 401 : 404).send({ error: { code: token ? 'UNAUTHORIZED' : 'NOT_FOUND', message: token ? 'Bad token' : 'Not found' } });
    const result = await ingestFeed(req.body);
    if (result.accepted === 0) throw new DomainError('No usable price rows: ' + JSON.stringify(result.rejected.slice(0, 3)), 'NO_VALID_ROWS', 422);
    return result;
  });
}
