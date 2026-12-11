import {
  attachVoiceNote,
  config,
  findCommodity,
  getCommodityByCode,
  listCommodities,
  listLotsByFarmer,
  listUnits,
  parseListingDraft,
  priceGuidance,
  getUnitById,
  t,
  type Unit,
} from '@ftm/core';
import type { IvrCtx, IvrNode, IvrResult } from '../machine';
import { again, cropSay, farmerOf, flash, HINT_AGAIN, HINT_KEY, HINT_NUMBER, takeFlash, typedCount, typedPrice, unitSay } from './common';
import { draftOf, publishListing, type ListingState } from './listing';

/**
 * The short listing (docs/PHASE2.md, "The short listing"): crop, how many,
 * price, confirm. Every answer that decides money is a key press, because a
 * typed 20 is always 20 and a heard one is not: the speech models for these
 * languages are not accurate enough to stake a price on, and the studies of
 * farmers using voice lines say the same (keypad beat speech even at 94%
 * recognition, and one mis-hearing halved the calls that finished).
 *
 * What the long flow asked and this one does not:
 *  - the unit: the one this farmer used last for the crop, or the crop's usual
 *    one, named aloud in the question and the read-back, changeable from the
 *    change menu;
 *  - harvest and ready dates: listed as ready now;
 *  - quality: not asked. The listing says "not yet graded" (`qualityDeclared`
 *    false); the grade at pickup decides the payout either way;
 *  - place: where the farmer registered.
 *
 * Speech has one job left, after the listing is already live: the farmer may
 * say the listing in their own words. It is kept with the listing and checked
 * against what was typed (`attachVoiceNote`). It never changes the listing.
 */

/** Two or three choices are as many as a listener keeps in mind (the field studies agree); the crop list reads three at a time. */
const CROP_PAGE = 3;

/**
 * A price as it is said, not as it is printed: "350 Ghana cedis", never
 * "GHS 350.00". A voice reading the printed form spells the letters and says
 * "point zero zero", and the currency is the word that guards against old cedis.
 */
function sayCedis(ctx: IvrCtx, pesewas: number): string {
  const cedis = Math.floor(pesewas / 100);
  const rest = Math.round(pesewas - cedis * 100);
  return rest === 0 ? t(ctx.locale, 'voice.short.cedis', { cedis }) : t(ctx.locale, 'voice.short.cedisPesewas', { cedis, pesewas: rest });
}

/**
 * The crops in the order this farmer is likeliest to want them: the ones they
 * have listed before (latest first), then the rest in the usual order. Most
 * farmers sell two or three crops, so theirs are on the first page.
 */
async function cropsFor(ctx: IvrCtx): Promise<ReturnType<typeof listCommodities>> {
  const all = listCommodities();
  const farmer = await farmerOf(ctx);
  if (!farmer) return all;
  const mine: string[] = [];
  for (const lot of await listLotsByFarmer(farmer.id)) if (!mine.includes(lot.commodityId)) mine.push(lot.commodityId);
  return [...mine.map((id) => all.find((c) => c.id === id)).filter((c): c is (typeof all)[number] => Boolean(c)), ...all.filter((c) => !mine.includes(c.id))];
}
const st = (ctx: IvrCtx) => ctx.state as ListingState & { lastCrop?: string; listedLotId?: string; usualPrice?: number } & Record<string, unknown>;

/** The unit to assume: what this farmer listed the crop in last time, else the crop's largest standard one. */
async function usualUnit(ctx: IvrCtx, commodityCode: string): Promise<Unit> {
  const commodity = getCommodityByCode(commodityCode);
  const farmer = await farmerOf(ctx);
  const last = farmer ? (await listLotsByFarmer(farmer.id)).find((l) => l.commodityId === commodity.id) : undefined;
  if (last) {
    try {
      return getUnitById(last.unitId);
    } catch {
      // the unit was retired: fall through to the crop's usual one
    }
  }
  const all = listUnits(commodity.id);
  const formal = all.filter((u) => !u.isInformal);
  return [...(formal.length > 0 ? formal : all)].sort((a, b) => b.kgPerUnit - a.kgPerUnit)[0]!;
}

async function chooseCrop(ctx: IvrCtx, commodityCode: string): Promise<IvrResult> {
  const d = draftOf(ctx);
  if (d.commodityCode !== commodityCode) {
    d.commodityCode = commodityCode;
    d.unitCode = (await usualUnit(ctx, commodityCode)).code;
    delete d.unitQty;
    delete d.pricePerUnit;
  }
  return next(ctx);
}

/** The next question, or the read-back once the three answers are in. */
function next(ctx: IvrCtx): { next: string } {
  const d = draftOf(ctx);
  if (!d.commodityCode || !d.unitCode) return { next: 'short_crop' };
  if (d.unitQty === undefined) return { next: 'short_qty' };
  if (d.pricePerUnit === undefined) return { next: 'short_price' };
  return { next: 'short_review' };
}

/**
 * Where a listing call starts in keypad mode: with the crop this farmer listed
 * last ("maize again?"), or the crop list for a first listing.
 */
export async function shortListingEntry(ctx: IvrCtx): Promise<string> {
  const farmer = await farmerOf(ctx);
  if (!farmer) return 'short_crop'; // its guard says "not registered"
  const d = draftOf(ctx);
  if (d.commodityCode) return next(ctx).next; // coming back into a listing already begun
  const last = (await listLotsByFarmer(farmer.id))[0];
  if (!last) return 'short_crop';
  st(ctx).lastCrop = listCommodities().find((c) => c.id === last.commodityId)?.code;
  return st(ctx).lastCrop ? 'short_crop_again' : 'short_crop';
}

// ── 1. crop ──────────────────────────────────────────────────────────────
const cropAgain: IvrNode = {
  key: 'short_crop_again',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.short.cropAgain', params: { commodity: cropSay(ctx, st(ctx).lastCrop!) } }],
  onDigits: (digits, ctx) => {
    if (digits === '1') return chooseCrop(ctx, st(ctx).lastCrop!);
    if (digits === '2') return { next: 'short_crop' };
    return again('short_crop_again');
  },
};

const crop: IvrNode = {
  key: 'short_crop',
  guard: async (ctx) => ((await farmerOf(ctx)) ? null : [{ key: 'voice.list.notRegistered', params: { code: config.USSD_SHORTCODE } }]),
  say: async (ctx) => {
    const all = await cropsFor(ctx);
    const page = st(ctx).cropPage ?? 0;
    const items = all.slice(page * CROP_PAGE, page * CROP_PAGE + CROP_PAGE);
    const farmer = await farmerOf(ctx);
    const firstListing = page === 0 && farmer !== undefined && (await listLotsByFarmer(farmer.id)).length === 0;
    return [
      ...takeFlash(ctx),
      // Someone listing for the first time is told, once, how this call is answered.
      ...(firstListing ? [{ key: 'voice.short.keysHint' }] : []),
      { key: 'voice.listing.pickCrop' },
      ...items.map((c, i) => ({ key: 'voice.common.option', params: { n: i + 1, label: t(ctx.locale, c.nameKey) } })),
      ...((page + 1) * CROP_PAGE < all.length ? [{ key: 'voice.listing.moreCrops' }] : []),
      // 0 goes back a page, or from the first page to the listing line's menu; a callback has nothing before it.
      page > 0 || ctx.call.flow === 'line' ? HINT_KEY : HINT_AGAIN,
    ];
  },
  onDigits: async (digits, ctx) => {
    const all = await cropsFor(ctx);
    const page = st(ctx).cropPage ?? 0;
    if (digits === '8' && (page + 1) * CROP_PAGE < all.length) {
      st(ctx).cropPage = page + 1;
      return { next: 'short_crop' };
    }
    if (digits === '0') {
      if (page === 0 && ctx.call.flow === 'line') return { next: 'line_menu' };
      st(ctx).cropPage = Math.max(0, page - 1);
      return page > 0 ? { next: 'short_crop' } : again('short_crop');
    }
    const pick = all[page * CROP_PAGE + Number(digits) - 1];
    if (!/^[1-3]$/.test(digits) || !pick) return again('short_crop');
    st(ctx).cropPage = 0;
    return chooseCrop(ctx, pick.code);
  },
};

// ── 2. how many ──────────────────────────────────────────────────────────
const qty: IvrNode = {
  key: 'short_qty',
  input: 'number',
  say: (ctx) => {
    const d = draftOf(ctx);
    return [...takeFlash(ctx), { key: 'voice.short.askQty', params: { unit: unitSay(ctx, d.unitCode!), commodity: cropSay(ctx, d.commodityCode!) } }, HINT_NUMBER];
  },
  onDigits: (digits, ctx) => {
    const n = typedCount(digits);
    if (n === null) {
      flash(ctx, 'voice.common.sorry');
      return again('short_qty');
    }
    draftOf(ctx).unitQty = n;
    return next(ctx);
  },
};

// ── 3. price ─────────────────────────────────────────────────────────────
/** Far enough from the usual price to be a slip: an extra zero, or old cedis (10,000 to one). */
const UNUSUAL_ABOVE = 7; // more than eight times the usual price
const UNUSUAL_BELOW = -0.875; // less than an eighth of it

/** The usual price for one unit when the typed one is far off it, else null. A check, never a block. */
async function unusualAgainst(ctx: IvrCtx, pricePerUnit: number): Promise<number | null> {
  const d = draftOf(ctx);
  try {
    const farmer = await farmerOf(ctx);
    const g = await priceGuidance({ commodityCode: d.commodityCode!, unitCode: d.unitCode, regionCode: farmer?.regionCode, price: pricePerUnit, side: 'sell' });
    if (g.deviation === null || !g.suggested?.perUnit) return null;
    return g.deviation > UNUSUAL_ABOVE || g.deviation < UNUSUAL_BELOW ? g.suggested.perUnit.mid : null;
  } catch {
    return null; // no price data is no reason to stop a listing
  }
}

const price: IvrNode = {
  key: 'short_price',
  input: 'number',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.short.askPrice', params: { unit: unitSay(ctx, draftOf(ctx).unitCode!) } }, HINT_NUMBER],
  onDigits: async (digits, ctx) => {
    const typed = typedPrice(digits);
    if (typed === undefined) {
      flash(ctx, 'voice.common.sorry');
      return again('short_price');
    }
    draftOf(ctx).pricePerUnit = typed; // null = let buyers make offers
    if (typed !== null) {
      const usual = await unusualAgainst(ctx, typed);
      if (usual !== null) {
        st(ctx).usualPrice = usual;
        return { next: 'short_price_check' };
      }
    }
    return next(ctx);
  },
};

const priceCheck: IvrNode = {
  key: 'short_price_check',
  say: (ctx) => {
    const d = draftOf(ctx);
    return [{ key: 'voice.short.priceUnusual', params: { price: sayCedis(ctx, d.pricePerUnit!), usual: sayCedis(ctx, Math.round((st(ctx).usualPrice ?? 0) / 100) * 100), unit: unitSay(ctx, d.unitCode!) } }];
  },
  onDigits: (digits, ctx) => {
    if (digits === '1') return { next: 'short_review' };
    if (digits === '2') {
      delete draftOf(ctx).pricePerUnit;
      return { next: 'short_price' };
    }
    return again('short_price_check');
  },
};

// ── 4. read back, publish ────────────────────────────────────────────────
const review: IvrNode = {
  key: 'short_review',
  say: (ctx) => {
    const d = draftOf(ctx);
    const unit = unitSay(ctx, d.unitCode!);
    return [
      ...takeFlash(ctx),
      { key: 'voice.short.reviewItem', params: { units: d.unitQty!, unit, commodity: cropSay(ctx, d.commodityCode!) } },
      d.pricePerUnit ? { key: 'voice.short.reviewPrice', params: { unit, price: sayCedis(ctx, d.pricePerUnit) } } : { key: 'voice.listing.reviewNoPrice' },
      { key: 'voice.short.reviewMenu' },
    ];
  },
  onDigits: async (digits, ctx) => {
    if (digits === '2') return { next: 'short_change' };
    if (digits === '3') return { end: [{ key: 'voice.listing.cancelled' }], outcome: { result: 'cancelled' } };
    if (digits !== '1') return again('short_review');
    // What the short flow does not ask, said plainly in the saved listing.
    const d = draftOf(ctx);
    d.declaredBand = 'B'; // a neutral placeholder for matching; `qualityDeclared: false` is what screens show
    d.readyInDays = 0;
    d.harvestedDaysAgo = -1; // not asked
    d.placeOk = true;
    return publishListing(ctx, {
      qualityDeclared: false,
      then: (lotId) => {
        st(ctx).listedLotId = lotId;
        return 'short_voice_note';
      },
    });
  },
};

const change: IvrNode = {
  key: 'short_change',
  back: 'short_review',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.short.changeMenu' }, HINT_KEY],
  onDigits: (digits, ctx) => {
    const d = draftOf(ctx);
    switch (digits) {
      case '1':
        delete d.commodityCode;
        delete d.unitCode;
        delete d.unitQty;
        delete d.pricePerUnit;
        return { next: 'short_crop' };
      case '2':
        delete d.unitQty;
        return { next: 'short_qty' };
      case '3':
        delete d.pricePerUnit;
        return { next: 'short_price' };
      case '4':
        return { next: 'short_unit' };
      default:
        return again('short_change');
    }
  },
};

const unit: IvrNode = {
  key: 'short_unit',
  back: 'short_review',
  say: (ctx) => {
    const d = draftOf(ctx);
    const units = listUnits(getCommodityByCode(d.commodityCode!).id);
    return [
      ...takeFlash(ctx),
      { key: 'voice.listing.askUnit', params: { commodity: cropSay(ctx, d.commodityCode!) } },
      ...units.map((u, i) => ({ key: 'voice.common.option', params: { n: i + 1, label: t(ctx.locale, u.nameKey) } })),
      HINT_KEY,
    ];
  },
  onDigits: (digits, ctx) => {
    const d = draftOf(ctx);
    const pick = /^[1-8]$/.test(digits) ? listUnits(getCommodityByCode(d.commodityCode!).id)[Number(digits) - 1] : undefined;
    if (!pick) return again('short_unit');
    if (pick.code !== d.unitCode) {
      // A different size of bag: the count and the price were for the old one.
      d.unitCode = pick.code;
      delete d.unitQty;
      delete d.pricePerUnit;
    }
    return next(ctx);
  },
};

// ── after publishing: the farmer's own words, kept and checked ───────────
const done = (ctx: IvrCtx): IvrResult =>
  ctx.call.flow === 'line' ? { next: 'line_menu' } : { end: [{ key: 'voice.short.thanks' }], outcome: { result: 'listed', lotId: st(ctx).listedLotId } };

const voiceNote: IvrNode = {
  key: 'short_voice_note',
  input: 'speech',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.short.voiceNote' }],
  // A key instead of speaking (the gateway sends the hash as digits): no note, and that is fine.
  onDigits: (_digits, ctx) => done(ctx),
  onSpeech: async (heard, ctx) => {
    const lotId = st(ctx).listedLotId;
    if (heard && lotId) {
      const d = draftOf(ctx);
      const said = parseListingDraft(heard.english, { commodityCode: findCommodity(heard.english).code });
      await attachVoiceNote({
        lotId,
        heard,
        typed: { commodityCode: d.commodityCode!, unitQty: d.unitQty!, pricePerUnit: d.pricePerUnit ?? null },
        said: { commodityCode: said.commodityCode, unitQty: said.unitQty, pricePerUnit: said.pricePerUnit },
      });
    }
    return done(ctx);
  },
};

export const shortListingNodes: IvrNode[] = [cropAgain, crop, qty, price, priceCheck, review, change, unit, voiceNote];
