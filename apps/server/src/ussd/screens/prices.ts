import { estimatePrice, formatGhs, getCommodityByCode, listCommodities, listMarketPrices, practicePricesCount, priceTrend, t, trendText } from '@ftm/core';
import type { UssdScreen } from '../machine';
import { invalid, linesThatFit, listLines, pageKeys, paginate, parseSelection } from './common';

// Market prices work WITHOUT registration — a farmer should know what her
// onions fetch in Techiman before she gives anyone her name.

export const pricesCommodity: UssdScreen = {
  key: 'prices_commodity',
  render: (ctx) => {
    const page = (ctx.data.pricesPage as number) ?? 0;
    const { pageItems, hasMore } = paginate(listCommodities(), page);
    return [
      { key: 'ussd.prices.commodity' },
      ...listLines(
        pageItems.map((c) => t(ctx.locale, c.nameKey)),
        { hasMore },
      ),
    ];
  },
  handleInput: (input, ctx) => {
    const all = listCommodities();
    const { pageItems, hasMore, start } = paginate(all, (ctx.data.pricesPage as number) ?? 0);
    const turn = pageKeys(input, ctx, 'pricesPage', hasMore);
    if (turn === 'leave') return { next: ctx.farmer ? 'home' : ctx.driver ? 'driver_home' : 'welcome' };
    if (turn) return { next: 'prices_commodity' };
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.pricesCommodity = all[idx]!.code;
    return { next: 'prices_show' };
  },
};

export const pricesShow: UssdScreen = {
  key: 'prices_show',
  render: async (ctx) => {
    const commodity = getCommodityByCode(String(ctx.data.pricesCommodity));
    const listed = await listMarketPrices(commodity.id);
    const reported = listed.filter((p) => !p.sample);
    // The live number first — from recent deals and reports, with its direction (D-053). Where the
    // made-up world's practice prices count (demo mode, the practice server), it says "Practice", as the web does.
    const live = await estimatePrice(commodity.id, { regionCode: ctx.farmer?.regionCode });
    const liveLine =
      live && live.confidence !== 'reference'
        ? [
            {
              key: practicePricesCount() ? 'ussd.prices.estimatePractice' : 'ussd.prices.estimate',
              params: {
                date: new Date(live.newestAt).toISOString().slice(0, 10),
                price: formatGhs(live.pricePerKg),
                count: live.count,
                trend: trendText(await priceTrend(commodity.id, { regionCode: ctx.farmer?.regionCode }), ctx.locale),
              },
            },
          ]
        : [];
    // The sample figures show only when there is nothing real, and say what they are.
    const sampleOnly = reported.length === 0 && liveLine.length === 0;
    const prices = sampleOnly ? listed : reported;
    if (prices.length === 0 && liveLine.length === 0) {
      return [
        { key: 'ussd.prices.none', params: { commodity: t(ctx.locale, commodity.nameKey) } },
        { key: 'ussd.common.back' },
      ];
    }
    const head = [{ key: sampleOnly ? 'ussd.prices.sample' : 'ussd.prices.title', params: { commodity: t(ctx.locale, commodity.nameKey) } }, ...liveLine];
    const back = { key: 'ussd.common.back' };
    // As many markets as the screen holds: a crop sold in many markets must not push "0. Back" off it.
    const markets = prices.map((p) => ({ key: 'ussd.prices.item', params: { market: p.market, price: formatGhs(p.pricePerKg) } }));
    return [...head, ...linesThatFit(ctx.locale, [...head, back], markets), back];
  },
  handleInput: (input, ctx) => {
    // Back to the page the crop was picked from.
    return input === '0' ? { next: 'prices_commodity' } : invalid();
  },
};
