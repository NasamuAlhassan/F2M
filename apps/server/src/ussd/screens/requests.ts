import {
  db,
  formatGhs,
  getBuyerById,
  getCommodityById,
  getDemand,
  getLot,
  listLotsByFarmer,
  listOpenRequests,
  offerOnRequest,
  priceTermsSchema,
  schema,
  t,
  unitsAvailable,
  type GradeBand,
  type Lot,
} from '@ftm/core';
import { eq } from 'drizzle-orm';
import type { UssdCtx, UssdScreen } from '../machine';
import { invalid, listLines, pageKeys, paginate, parseCount, parseGhs, parseSelection, shortName } from './common';

/**
 * Buyer requests (Phase 1): what buyers want right now, public to every
 * farmer. Pick one, pick which of your listings to offer from, then quantity
 * and price per unit — the same offerOnRequest the web calls.
 */

/** Requests on one screen: each line names a buyer. */
const PER_PAGE = 3;
/** Her listings to offer from, on the one screen that asks. */
const MAX_LOTS = 5;

async function unitOf(lot: Lot) {
  return (await db.select().from(schema.units).where(eq(schema.units.id, lot.unitId)))[0]!;
}

function shortDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** The most a listing can offer on a request, in whole units: what is left of it, and no more than the buyer still needs. */
async function offerable(lot: Lot, remainingKg: number): Promise<number> {
  return Math.min(unitsAvailable(lot), Math.floor(remainingKg / (await unitOf(lot)).kgPerUnit + 1e-9));
}

/** The most this farmer can offer from the chosen listing on the chosen request. */
async function maxUnits(ctx: UssdCtx): Promise<number> {
  return offerable(await getLot(String(ctx.data.requestLotId)), (await getDemand(String(ctx.data.requestId))).remainingKg);
}

export const requestsList: UssdScreen = {
  key: 'requests_list',
  render: async (ctx) => {
    const open = await listOpenRequests();
    ctx.data.requestIds = open.map((d) => d.id);
    if (open.length === 0) return [{ key: 'ussd.requests.none' }, { key: 'ussd.common.back' }];
    const { pageItems, hasMore, page } = paginate(open, (ctx.data.requestsPage as number) ?? 0, PER_PAGE);
    ctx.data.requestsPage = page;
    return [
      { key: 'ussd.requests.title' },
      ...listLines(
        await Promise.all(pageItems.map(async (d) => {
                    const buyer = await getBuyerById(d.buyerId);
                    return t(ctx.locale, 'ussd.requests.item', {
                      kg: Math.round(d.remainingKg),
                      commodity: t(ctx.locale, getCommodityById(d.commodityId).nameKey),
                      buyer: shortName(buyer?.company ?? buyer?.name ?? ''),
                    });
                  })),
        { hasMore },
      ),
    ];
  },
  handleInput: (input, ctx) => {
    const ids = (ctx.data.requestIds as string[]) ?? [];
    const { pageItems, hasMore, start } = paginate(ids, (ctx.data.requestsPage as number) ?? 0, PER_PAGE);
    const turn = pageKeys(input, ctx, 'requestsPage', hasMore);
    if (turn === 'leave') return { next: 'home' };
    if (turn) return { next: 'requests_list' };
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.requestId = ids[idx];
    return { next: 'request_detail' };
  },
};

export const requestDetail: UssdScreen = {
  key: 'request_detail',
  render: async (ctx) => {
    const d = await getDemand(String(ctx.data.requestId));
    const buyer = await getBuyerById(d.buyerId);
    const terms = priceTermsSchema.parse(JSON.parse(d.priceTerms));
    return [
      {
        key: 'ussd.requests.detail',
        params: {
          buyer: shortName(buyer?.company ?? buyer?.name ?? ''),
          kg: Math.round(d.remainingKg),
          commodity: t(ctx.locale, getCommodityById(d.commodityId).nameKey),
          band: t(ctx.locale, `band.${d.minBand}`),
          price: formatGhs(terms[d.minBand as GradeBand] ?? 0),
          end: shortDate(d.windowEnd),
        },
      },
      { key: 'ussd.requests.offer' },
      { key: 'ussd.common.back' },
    ];
  },
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'requests_list' };
    if (input !== '1' || !ctx.farmer) return invalid();
    const d = await getDemand(String(ctx.data.requestId));
    const mine = (await listLotsByFarmer(ctx.farmer.id)).filter(
      (l) => l.commodityId === d.commodityId && (l.status === 'registered' || l.status === 'matched') && unitsAvailable(l) > 0,
    );
    if (mine.length === 0) {
      return { end: [{ key: 'ussd.requests.noLot', params: { commodity: t(ctx.locale, getCommodityById(d.commodityId).nameKey) } }] };
    }
    // Only a listing that can offer at least one whole unit: a request with 40kg left has no answer in 50kg bags.
    const fits: Lot[] = [];
    for (const lot of mine) if ((await offerable(lot, d.remainingKg)) >= 1) fits.push(lot);
    if (fits.length === 0) {
      const unit = t(ctx.locale, (await unitOf(mine[0]!)).nameKey);
      return { end: [{ key: 'ussd.requests.tooSmall', params: { kg: Math.round(d.remainingKg), unit } }] };
    }
    ctx.data.requestLotIds = fits.slice(0, MAX_LOTS).map((l) => l.id);
    return { next: 'request_pick_lot' };
  },
};

export const requestPickLot: UssdScreen = {
  key: 'request_pick_lot',
  render: async (ctx) => {
    const ids = (ctx.data.requestLotIds as string[]) ?? [];
    return [
      { key: 'ussd.requests.pickLot' },
      ...listLines(
        await Promise.all(ids.map(async (id) => {
                    const lot = await getLot(id);
                    return t(ctx.locale, 'ussd.requests.lotItem', {
                      code: lot.lotCode,
                      units: unitsAvailable(lot),
                      unit: t(ctx.locale, (await unitOf(lot)).nameKey),
                    });
                  })),
        { hasMore: false },
      ),
    ];
  },
  handleInput: (input, ctx) => {
    if (input === '0') return { next: 'request_detail' };
    const ids = (ctx.data.requestLotIds as string[]) ?? [];
    const idx = parseSelection(input, ids.length, 0);
    if (idx === null) return invalid();
    ctx.data.requestLotId = ids[idx];
    return { next: 'request_units' };
  },
};

export const requestUnits: UssdScreen = {
  key: 'request_units',
  render: async (ctx) => {
    const lot = await getLot(String(ctx.data.requestLotId));
    return [{ key: 'ussd.requests.units', params: { unit: t(ctx.locale, (await unitOf(lot)).nameKey), max: await maxUnits(ctx) } }];
  },
  handleInput: async (input, ctx) => {
    const n = parseCount(input, { whole: true });
    if (n === null || n < 1 || n > await maxUnits(ctx)) return { error: { key: 'ussd.sell.qtyInvalid' } };
    ctx.data.requestUnits = n;
    return { next: 'request_price' };
  },
};

export const requestPrice: UssdScreen = {
  key: 'request_price',
  render: async (ctx) => {
    const lot = await getLot(String(ctx.data.requestLotId));
    return [{ key: 'ussd.requests.price', params: { unit: t(ctx.locale, (await unitOf(lot)).nameKey) } }];
  },
  handleInput: (input, ctx) => {
    const pesewas = parseGhs(input);
    if (pesewas === null) return { error: { key: 'ussd.offer.priceInvalid' } };
    ctx.data.requestPrice = pesewas;
    return { next: 'request_confirm' };
  },
};

export const requestConfirm: UssdScreen = {
  key: 'request_confirm',
  render: async (ctx) => {
    const lot = await getLot(String(ctx.data.requestLotId));
    const d = await getDemand(String(ctx.data.requestId));
    const buyer = await getBuyerById(d.buyerId);
    const units = Number(ctx.data.requestUnits);
    const price = Number(ctx.data.requestPrice);
    return [
      {
        key: 'ussd.requests.confirm',
        params: {
          units,
          unit: t(ctx.locale, (await unitOf(lot)).nameKey),
          commodity: t(ctx.locale, getCommodityById(lot.commodityId).nameKey),
          buyer: shortName(buyer?.company ?? buyer?.name ?? ''),
          price: formatGhs(price),
          total: formatGhs(units * price),
        },
      },
      ...(d.combinedMinKg !== null ? [{ key: 'ussd.offer.combinedNote' }] : []),
      { key: 'ussd.common.confirm' },
      { key: 'ussd.common.cancel' },
    ];
  },
  handleInput: async (input, ctx) => {
    if (input === '2') return { end: [{ key: 'ussd.common.cancelled' }] };
    if (input !== '1' || !ctx.farmer) return invalid();
    const offer = await offerOnRequest({
          farmerId: ctx.farmer.id,
          demandId: String(ctx.data.requestId),
          lotId: String(ctx.data.requestLotId),
          units: Number(ctx.data.requestUnits),
          pricePerUnit: Number(ctx.data.requestPrice),
          channel: 'ussd',
        });
    if ((await getDemand(offer.demandId!)).combinedMinKg !== null) return { end: [{ key: 'ussd.offer.combinedAgreed' }] };
    const buyer = await getBuyerById(offer.buyerId);
    return { end: [{ key: 'ussd.offer.counterSent', params: { buyer: shortName(buyer?.company ?? buyer?.name ?? '') } }] };
  },
};
