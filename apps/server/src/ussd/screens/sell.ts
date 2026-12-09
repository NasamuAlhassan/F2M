import {
  formatGhs,
  getCommodityByCode,
  guidanceParams,
  listCommodities,
  listUnits,
  priceGuidance,
  queueVoiceCall,
  registerLot,
  t,
  type GradeBand,
} from '@ftm/core';
import type { UssdCtx, UssdScreen } from '../machine';
import { DAY_MS, invalid, listLines, paginate, parseSelection } from './common';
import { parseGhs } from './offers';

// '8' hands over to a voice call (Phase 2): F2M rings the farmer back and the
// call asks, reads back and publishes the listing, at no cost to the farmer —
// instead of the step-by-step
// menu below — only offered on page 0, since a farmer who has already paged
// through commodities is mid-flow, not looking for the shortcut. Kept clear
// of '9' (this screen's own Next-page key) and '0' (Back), the two digits
// every paginated screen already reserves.
export const sellCommodity: UssdScreen = {
  key: 'sell_commodity',
  render: (ctx) => {
    const page = (ctx.data.sellPage as number) ?? 0;
    const { pageItems, hasMore } = paginate(listCommodities(), page);
    return [
      { key: 'ussd.sell.commodity' },
      ...pageItems.map((c, i) => ({ key: 'ussd.listItem', params: { n: i + 1, label: t(ctx.locale, c.nameKey) } })),
      ...(page === 0 ? [{ key: 'ussd.sell.callInstead' }] : []),
      ...(hasMore ? [{ key: 'ussd.common.more' }] : []),
      { key: 'ussd.common.back' },
    ];
  },
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'home' };
    const page = (ctx.data.sellPage as number) ?? 0;
    const all = listCommodities();
    const { pageItems, hasMore, start } = paginate(all, page);
    if (input === '9' && hasMore) {
      ctx.data.sellPage = page + 1;
      return { next: 'sell_commodity' };
    }
    if (input === '8' && page === 0) {
      if (!ctx.farmer) return invalid();
      await queueVoiceCall({ phone: ctx.farmer.phone, locale: ctx.farmer.locale, flow: 'listing' });
      return { end: [{ key: 'ussd.sell.callingYou' }] };
    }
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.sellCommodity = all[idx]!.code;
    return { next: 'sell_unit' };
  },
};

function sellUnits(ctx: UssdCtx) {
  const commodity = getCommodityByCode(String(ctx.data.sellCommodity));
  return { commodity, units: listUnits(commodity.id) };
}

export const sellUnit: UssdScreen = {
  key: 'sell_unit',
  render: (ctx) => {
    const { units } = sellUnits(ctx);
    return [
      { key: 'ussd.sell.unit' },
      ...listLines(
        units.map((u) => t(ctx.locale, u.nameKey)),
        { hasMore: false },
      ),
    ];
  },
  handleInput: (input, ctx) => {
    if (input === '0') return { next: 'home' };
    const { units } = sellUnits(ctx);
    const idx = parseSelection(input, units.length, 0);
    if (idx === null) return invalid();
    ctx.data.sellUnit = units[idx]!.code;
    return { next: 'sell_qty' };
  },
};

export const sellQty: UssdScreen = {
  key: 'sell_qty',
  render: (ctx) => [
    { key: 'ussd.sell.qty', params: { unit: t(ctx.locale, `unit.${String(ctx.data.sellUnit)}`) } },
  ],
  handleInput: (input, ctx) => {
    const qty = Number(input);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000) {
      return { error: { key: 'ussd.sell.qtyInvalid' } };
    }
    ctx.data.sellQty = qty;
    return { next: 'sell_band' };
  },
};

export const sellBand: UssdScreen = {
  key: 'sell_band',
  render: () => [
    { key: 'ussd.sell.band' },
    { key: 'ussd.sell.bandA' },
    { key: 'ussd.sell.bandB' },
    { key: 'ussd.sell.bandC' },
  ],
  handleInput: (input, ctx) => {
    const band = ({ '1': 'A', '2': 'B', '3': 'C' } as Record<string, GradeBand>)[input];
    if (!band) return invalid();
    ctx.data.sellBand = band;
    return { next: 'sell_ready' };
  },
};

// Choice → days-from-now, gated by the commodity clock (D: perishables get today/tomorrow only).
const STORABLE_CHOICES: Array<{ key: string; days: number }> = [
  { key: 'ussd.sell.readyNow', days: 0 },
  { key: 'ussd.sell.readyWeek', days: 7 },
  { key: 'ussd.sell.readyTwoWeeks', days: 14 },
  { key: 'ussd.sell.readyMonth', days: 30 },
];
const PERISHABLE_CHOICES: Array<{ key: string; days: number }> = [
  { key: 'ussd.sell.readyToday', days: 0 },
  { key: 'ussd.sell.readyTomorrow', days: 1 },
];

function readyChoices(ctx: UssdCtx) {
  const commodity = getCommodityByCode(String(ctx.data.sellCommodity));
  return commodity.clock.allowsForward ? STORABLE_CHOICES : PERISHABLE_CHOICES;
}

export const sellReady: UssdScreen = {
  key: 'sell_ready',
  render: (ctx) => [
    { key: 'ussd.sell.ready' },
    ...readyChoices(ctx).map((c, i) => ({
      key: 'ussd.listItem',
      params: { n: i + 1, label: t(ctx.locale, c.key) },
    })),
  ],
  handleInput: (input, ctx) => {
    const choices = readyChoices(ctx);
    const idx = parseSelection(input, choices.length, 0);
    if (idx === null) return invalid();
    ctx.data.sellReadyDays = choices[idx]!.days;
    return { next: 'sell_price' };
  },
};

/** The farmer's own asking price per unit (Phase 1) — or 0 to let buyers make offers. */
export const sellPrice: UssdScreen = {
  key: 'sell_price',
  render: async (ctx) => {
    const lines: Array<{ key: string; params?: Record<string, string | number> }> = [
      { key: 'ussd.sell.price', params: { unit: t(ctx.locale, `unit.${String(ctx.data.sellUnit)}`) } },
    ];
    // What it has been fetching lately, so the farmer names a price knowing the market (D-053).
    const g = await sellGuidance(ctx, null);
    if (g?.messageKey === 'price.hint.range') lines.push({ key: g.messageKey, params: guidanceParams(g) });
    return lines;
  },
  handleInput: (input, ctx) => {
    if (input.trim() === '0') {
      ctx.data.sellPrice = null;
      return { next: 'sell_confirm' };
    }
    const pesewas = parseGhs(input);
    if (pesewas === null) return { error: { key: 'ussd.offer.priceInvalid' } };
    ctx.data.sellPrice = pesewas;
    return { next: 'sell_confirm' };
  },
};

/** Is the price on offer sensible? Null when the flow has no crop or unit yet. */
function sellGuidance(ctx: UssdCtx, price: number | null) {
  if (!ctx.data.sellCommodity || !ctx.data.sellUnit) return null;
  try {
    return priceGuidance({
      commodityCode: String(ctx.data.sellCommodity),
      unitCode: String(ctx.data.sellUnit),
      regionCode: ctx.farmer?.regionCode,
      price,
      side: 'sell',
    });
  } catch {
    return null; // advice must never get in the way of listing
  }
}

export const sellConfirm: UssdScreen = {
  key: 'sell_confirm',
  render: async (ctx) => [
    // A price well off the market is flagged before the farmer presses 1 (D-053).
    ...await (async () => {
            const g = ctx.data.sellPrice ? await sellGuidance(ctx, Number(ctx.data.sellPrice)) : null;
            return g && g.verdict !== 'fair' && g.verdict !== 'unknown' ? [{ key: g.messageKey, params: guidanceParams(g) }] : [];
          })(),
    {
      key: ctx.data.sellPrice ? 'ussd.sell.confirmPrice' : 'ussd.sell.confirm',
      params: {
        qty: Number(ctx.data.sellQty),
        unit: t(ctx.locale, `unit.${String(ctx.data.sellUnit)}`),
        commodity: t(ctx.locale, `commodity.${String(ctx.data.sellCommodity)}`),
        band: t(ctx.locale, `band.${String(ctx.data.sellBand)}`),
        price: ctx.data.sellPrice ? formatGhs(Number(ctx.data.sellPrice)) : '',
      },
    },
    { key: 'ussd.common.confirm' },
    { key: 'ussd.common.cancel' },
  ],
  handleInput: async (input, ctx) => {
    if (input === '2') return { end: [{ key: 'ussd.common.cancelled' }] };
    if (input !== '1') return invalid();
    if (!ctx.farmer) return { end: [{ key: 'ussd.common.error', params: { message: 'not registered' } }] };
    const lot = await registerLot({
          farmerId: ctx.farmer.id,
          commodityCode: String(ctx.data.sellCommodity),
          unitCode: String(ctx.data.sellUnit),
          unitQty: Number(ctx.data.sellQty),
          declaredBand: ctx.data.sellBand as GradeBand,
          readyDate: Date.now() + Number(ctx.data.sellReadyDays) * DAY_MS,
          askingPricePerUnit: ctx.data.sellPrice ? Number(ctx.data.sellPrice) : undefined,
          channel: 'ussd', // basic-phone listing — buyers see the phone, not photos (D-036)
          // The same request arriving twice (a gateway retry) is one lot, not two.
          ...(ctx.sessionId ? { clientKey: `ussd:${ctx.sessionId}` } : {}),
        });
    return {
      end: [
        {
          key: 'ussd.sell.done',
          params: {
            lotCode: lot.lotCode,
            qty: Number(ctx.data.sellQty),
            unit: t(ctx.locale, `unit.${String(ctx.data.sellUnit)}`),
            commodity: t(ctx.locale, `commodity.${String(ctx.data.sellCommodity)}`),
          },
        },
      ],
    };
  },
};
