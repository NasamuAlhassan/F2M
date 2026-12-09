import { db, DomainError, formatGhs, getCommodityByCode, listCommodities, listMarketPrices, listUnits, schema, submitReport, t, normaliseMarket } from '@ftm/core';
import { and, desc, eq, gte, isNotNull } from 'drizzle-orm';
import type { UssdCtx, UssdScreen } from '../machine';
import { DAY_MS, invalid, listLines, paginate, parseSelection } from './common';
import { parseGhs } from './offers';

/**
 * Price reports from a phone a reviewer appointed (docs/plans/intelligence.md, section 4). Only for a
 * registered reporter's number: the entry is the reporter's own first screen, or line 10 on a
 * farmer's home menu when that farmer is also a reporter. Crop, unit, market, price, send. The same
 * `submitReport` the web calls decides whether it is recorded, held for a check, or refused.
 * Nothing is paid or promised for a report here.
 */

const MAX_MARKETS = 5;

/** A cancelled report ends the call for a reporter-only number, and goes home for a farmer. */
function leave(ctx: UssdCtx) {
  return ctx.farmer ? { next: 'home' } : { end: [{ key: 'ussd.common.cancelled' }] };
}

export const reportCommodity: UssdScreen = {
  key: 'report_commodity',
  render: (ctx) => {
    if (!ctx.reporter) return [{ key: 'ussd.common.invalid' }];
    const page = (ctx.data.reportPage as number) ?? 0;
    const { pageItems, hasMore } = paginate(listCommodities(), page);
    return [{ key: 'ussd.report.price.commodity' }, ...listLines(pageItems.map((c) => t(ctx.locale, c.nameKey)), { hasMore })];
  },
  handleInput: (input, ctx) => {
    if (!ctx.reporter) return { end: [{ key: 'ussd.common.invalid' }] };
    if (input === '0') return leave(ctx);
    const page = (ctx.data.reportPage as number) ?? 0;
    const all = listCommodities();
    const { pageItems, hasMore, start } = paginate(all, page);
    if (input === '9' && hasMore) {
      ctx.data.reportPage = page + 1;
      return { next: 'report_commodity' };
    }
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.reportCommodity = all[idx]!.code;
    return { next: 'report_unit' };
  },
};

function unitsFor(ctx: UssdCtx) {
  const commodity = getCommodityByCode(String(ctx.data.reportCommodity));
  return { commodity, units: listUnits(commodity.id) };
}

export const reportUnit: UssdScreen = {
  key: 'report_unit',
  render: (ctx) => [{ key: 'ussd.report.price.unit' }, ...listLines(unitsFor(ctx).units.map((u) => t(ctx.locale, u.nameKey)), { hasMore: false })],
  handleInput: (input, ctx) => {
    if (input === '0') return { next: 'report_commodity' };
    const { units } = unitsFor(ctx);
    const idx = parseSelection(input, units.length, 0);
    if (idx === null) return invalid();
    ctx.data.reportUnit = units[idx]!.code;
    return { next: 'report_market' };
  },
};

/** The markets this reporter's region already has prices for, newest first, so most reports are one tap. */
async function marketsIn(regionCode: string): Promise<string[]> {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (name: string | null | undefined) => {
    const market = name ? normaliseMarket(name) : '';
    if (market && !seen.has(market.toLowerCase())) {
      seen.add(market.toLowerCase());
      out.push(market);
    }
  };
  const recent = await db
    .select({ market: schema.priceObservations.market })
    .from(schema.priceObservations)
    .where(
      and(
        eq(schema.priceObservations.regionCode, regionCode),
        eq(schema.priceObservations.status, 'accepted'),
        isNotNull(schema.priceObservations.market),
        gte(schema.priceObservations.observedAt, Date.now() - 60 * DAY_MS),
      ),
    )
    .orderBy(desc(schema.priceObservations.observedAt))
    .limit(60);
  for (const r of recent) add(r.market);
  for (const c of listCommodities().slice(0, 1)) for (const p of await listMarketPrices(c.id)) if (p.regionCode === regionCode) add(p.market);
  return out.slice(0, MAX_MARKETS);
}

export const reportMarket: UssdScreen = {
  key: 'report_market',
  render: async (ctx) => {
    const markets = await marketsIn(ctx.reporter!.regionCode);
    ctx.data.reportMarkets = markets;
    return [
      { key: 'ussd.report.price.market' },
      ...listLines(markets, { hasMore: false, back: false }),
      { key: 'ussd.report.price.otherMarket', params: { n: markets.length + 1 } },
      { key: 'ussd.common.back' },
    ];
  },
  handleInput: (input, ctx) => {
    if (input === '0') return { next: 'report_unit' };
    const markets = (ctx.data.reportMarkets as string[]) ?? [];
    if (Number(input) === markets.length + 1) return { next: 'report_market_name' };
    const idx = parseSelection(input, markets.length, 0);
    if (idx === null) return invalid();
    ctx.data.reportMarket = markets[idx];
    return { next: 'report_price' };
  },
};

export const reportMarketName: UssdScreen = {
  key: 'report_market_name',
  render: () => [{ key: 'ussd.report.price.typeMarket' }, { key: 'ussd.common.back' }],
  handleInput: (input, ctx) => {
    if (input === '0') return { next: 'report_market' };
    const market = normaliseMarket(input);
    if (!/^[\p{L}][\p{L} .'-]{1,59}$/u.test(market)) return invalid();
    ctx.data.reportMarket = market;
    return { next: 'report_price' };
  },
};

export const reportPrice: UssdScreen = {
  key: 'report_price',
  render: (ctx) => {
    const unit = unitsFor(ctx).units.find((u) => u.code === ctx.data.reportUnit)!;
    return [{ key: 'ussd.report.price.amount', params: { unit: t(ctx.locale, unit.nameKey) } }, { key: 'ussd.common.back' }];
  },
  handleInput: (input, ctx) => {
    if (input === '0') return { next: 'report_market' };
    const pesewas = parseGhs(input);
    if (pesewas === null) return invalid();
    ctx.data.reportPrice = pesewas;
    return { next: 'report_confirm' };
  },
};

export const reportConfirm: UssdScreen = {
  key: 'report_confirm',
  render: (ctx) => {
    const { commodity, units } = unitsFor(ctx);
    const unit = units.find((u) => u.code === ctx.data.reportUnit)!;
    return [
      {
        key: 'ussd.report.price.confirm',
        params: { commodity: t(ctx.locale, commodity.nameKey), market: String(ctx.data.reportMarket), price: formatGhs(Number(ctx.data.reportPrice)), unit: t(ctx.locale, unit.nameKey) },
      },
      { key: 'ussd.common.confirm' },
      { key: 'ussd.common.cancel' },
    ];
  },
  handleInput: async (input, ctx) => {
    if (input === '2') return leave(ctx);
    if (input !== '1' || !ctx.reporter) return invalid();
    try {
      const outcome = await submitReport(ctx.reporter, {
        commodityCode: String(ctx.data.reportCommodity),
        regionCode: ctx.reporter.regionCode,
        market: String(ctx.data.reportMarket),
        unitCode: String(ctx.data.reportUnit),
        price: Number(ctx.data.reportPrice),
      });
      const key = outcome.status === 'accepted' ? 'ussd.report.price.done' : outcome.status === 'held' ? 'ussd.report.price.held' : 'ussd.report.price.rejected';
      return { end: [{ key }] };
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      return { end: [{ key: 'ussd.report.price.limit', params: { reason: err.message } }] };
    }
  },
};
