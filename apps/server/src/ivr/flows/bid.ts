import {
  acceptOfferThread,
  dialLine,
  counterOffer,
  describeOffer,
  DomainError,
  formatGhs,
  getOffer,
  parseCounterAnswer,
  rejectOffer,
  unitsAvailable,
  getLot,
  type I18nText,
} from '@ftm/core';
import type { IvrCtx, IvrFlow, IvrNode, IvrResult } from '../machine';
import { again, cropSay, farmerOf, flash, forgetTries, HINT_KEY, HINT_NUMBER, keysOnly, takeFlash, tried, typedCount, typedPrice, typeOrSay, unitSay } from './common';

/**
 * Hearing an offer (Phase 1, voice negotiation Phase 2 — vision §8): the call
 * reads the buyer's current proposal and takes 1 accept, 2 reject, 3 counter,
 * 4 (or 9) hear it again. A counter is a price per unit, typed or said ("I can
 * sell the 10 bags but I want 2,100 cedis a bag"), then the quantity, then a
 * readback before it is sent. Same core moves as USSD and the web.
 *
 * A part of a combined order (docs/specs/groups.md) is said to be one before the
 * farmer answers: a yes, or another price, holds their part and sells nothing
 * until the buyer confirms the whole. Only a call that has said so passes
 * `toldCombined`.
 *
 * Reached two ways: F2M rings the farmer about one offer (`call.offerId`), or
 * the farmer hears their waiting offers from the listing line
 * (`state.offerId`), in which case each answer returns to that list.
 */

const offerIdOf = (ctx: IvrCtx) => ctx.call.offerId ?? (ctx.state.offerId as string | undefined);
const fromLine = (ctx: IvrCtx) => ctx.call.flow === 'line';

type Counter = { pricePerUnit?: number; units?: number };
const counterOf = (ctx: IvrCtx): Counter => (ctx.state.counter ??= {}) as Counter;

const GONE_CODES = ['OFFER_CLOSED', 'OFFER_EXPIRED', 'NOT_YOUR_TURN', 'LOT_CLOSED', 'NOT_ENOUGH_LEFT', 'FORBIDDEN'];

async function bidGuard(ctx: IvrCtx): Promise<I18nText[] | null> {
  const id = offerIdOf(ctx);
  if (!id) return [{ key: 'voice.offer.gone' }];
  const offer = await getOffer(id);
  if (offer.status !== 'open' || offer.turn !== 'farmer') return [{ key: 'voice.offer.gone' }];
  return null;
}

async function view(ctx: IvrCtx) {
  return describeOffer(await getOffer(offerIdOf(ctx)!));
}

/** Whether this call has told the farmer that the offer it is on is part of a combined order. */
const told = (ctx: IvrCtx) => ({ toldCombined: ctx.state.toldCombined === offerIdOf(ctx) });

function yesNoted(ctx: IvrCtx): IvrResult {
  const line = dialLine('voice.bid.combinedAgreed');
  return finish(ctx, line.key, line.params ?? {}, { result: 'agreed' });
}

/** Done with this offer: on the listing line go back to the list, on an offer call say goodbye. */
function finish(ctx: IvrCtx, key: string, params: Record<string, string | number>, outcome: Record<string, unknown>): IvrResult {
  delete ctx.state.counter;
  if (fromLine(ctx)) {
    flash(ctx, key, params);
    return { next: 'line_offers' };
  }
  return { end: [{ key, params }, { key: 'voice.common.bye' }], outcome };
}

function gone(ctx: IvrCtx): IvrResult {
  if (fromLine(ctx)) return finish(ctx, 'voice.line.offerGone', {}, { result: 'gone' });
  return { end: [{ key: 'voice.offer.gone' }], outcome: { result: 'gone' } };
}

const main: IvrNode = {
  key: 'bid_main',
  guard: async (ctx) => (fromLine(ctx) ? null : await bidGuard(ctx)),
  say: async (ctx) => {
    if (await bidGuard(ctx)) return [{ key: 'voice.offer.gone' }, { key: 'voice.bid.backToList' }];
    const v = await view(ctx);
    const params = {
      buyer: v.buyer.company ?? v.buyer.name,
      units: v.current.units,
      unit: unitSay(ctx, v.lot.unitCode),
      commodity: cropSay(ctx, v.lot.commodityCode),
      price: formatGhs(v.current.pricePerUnit),
      total: formatGhs(v.current.total),
    };
    if (v.combined) {
      ctx.state.toldCombined = v.id;
      return [
        ...takeFlash(ctx),
        { key: 'voice.bid.combinedIntro', params },
        ...(v.group ? [{ key: 'voice.bid.combinedGroup', params: { group: v.group.name } }] : []),
        { key: 'voice.bid.combinedRule' },
        { key: 'voice.bid.combinedMenu' },
      ];
    }
    return [...takeFlash(ctx), { key: 'voice.bid.intro', params }, { key: 'voice.bid.menu2' }];
  },
  onDigits: async (digits, ctx) => {
    if (await bidGuard(ctx)) return fromLine(ctx) ? { next: 'line_offers' } : gone(ctx);
    const farmer = await farmerOf(ctx);
    const offerId = offerIdOf(ctx)!;
    if (!farmer) return { end: [{ key: 'voice.common.goodbye' }], outcome: { result: 'no_context' } };
    try {
      if (digits === '1') {
        const { offer, contract } = await acceptOfferThread(offerId, 'farmer', farmer.id, 'ivr', told(ctx));
        if (!contract) return yesNoted(ctx);
        return finish(ctx, 'voice.bid.accepted', { total: formatGhs((await describeOffer(offer)).current.total) }, { result: 'accepted' });
      }
      if (digits === '2') {
        await rejectOffer(offerId, 'farmer', farmer.id, 'ivr');
        return finish(ctx, 'voice.bid.rejected', {}, { result: 'rejected' });
      }
    } catch (err) {
      if (err instanceof DomainError && GONE_CODES.includes(err.code)) return gone(ctx);
      throw err;
    }
    if (digits === '3') {
      ctx.state.counter = {};
      forgetTries(ctx, 'counterPrice');
      return { next: 'bid_counter_price' };
    }
    if (digits === '0' && fromLine(ctx)) return { next: 'line_offers' };
    return digits === '4' ? { next: 'bid_main' } : again('bid_main'); // 4 hears it again; any other key is a slip
  },
};

const counterPrice: IvrNode = {
  key: 'bid_counter_price',
  input: typeOrSay('counterPrice'),
  guard: bidGuard,
  say: async (ctx) => [
    ...takeFlash(ctx),
    { key: keysOnly(ctx, 'counterPrice') ? 'voice.bid.typePrice' : 'voice.bid.askPrice', params: { unit: unitSay(ctx, (await view(ctx)).lot.unitCode) } },
    HINT_NUMBER,
  ],
  onDigits: (digits, ctx) => {
    // No counter at all: 0 goes back to the offer, where she can still accept or reject it.
    if (/^0+$/.test(digits)) return { next: 'bid_main' };
    const price = typedPrice(digits);
    if (!price) {
      flash(ctx, 'voice.common.sorry');
      return again('bid_counter_price');
    }
    counterOf(ctx).pricePerUnit = price;
    return { next: 'bid_counter_units' };
  },
  onSpeech: async (heard, ctx) => {
    const got = heard ? parseCounterAnswer(heard.english, (await view(ctx)).lot.commodityCode) : {};
    if (!got.pricePerUnit) {
      tried(ctx, 'counterPrice');
      flash(ctx, 'voice.common.sorry');
      return { next: 'bid_counter_price' };
    }
    Object.assign(counterOf(ctx), got);
    // "the 10 bags at 2,100" already says how many: straight to the readback.
    return { next: got.units ? 'bid_counter_confirm' : 'bid_counter_units' };
  },
};

const counterUnits: IvrNode = {
  key: 'bid_counter_units',
  input: 'number',
  guard: bidGuard,
  say: async (ctx) => {
    const v = await view(ctx);
    return [...takeFlash(ctx), { key: 'voice.bid.askUnits', params: { units: v.current.units, unit: unitSay(ctx, v.lot.unitCode) } }, HINT_NUMBER];
  },
  onDigits: (digits, ctx) => {
    if (digits === '0') return { next: 'bid_counter_confirm' }; // keep the quantity
    const n = typedCount(digits);
    if (n === null) {
      flash(ctx, 'voice.common.sorry');
      return again('bid_counter_units');
    }
    counterOf(ctx).units = n;
    return { next: 'bid_counter_confirm' };
  },
};

const counterConfirm: IvrNode = {
  key: 'bid_counter_confirm',
  guard: bidGuard,
  // 2 changes the counter; 0 leaves it, back to the offer itself (accept, reject, or counter afresh).
  back: 'bid_main',
  say: async (ctx) => {
    const v = await view(ctx);
    const c = counterOf(ctx);
    const units = c.units ?? v.current.units;
    if (v.combined) ctx.state.toldCombined = v.id;
    return [
      ...takeFlash(ctx),
      ...(v.combined ? [{ key: 'voice.bid.combinedRule' }] : []),
      {
        key: 'voice.bid.confirmCounter',
        params: {
          units,
          unit: unitSay(ctx, v.lot.unitCode),
          price: formatGhs(c.pricePerUnit!),
          total: formatGhs(Math.round(units * c.pricePerUnit!)),
        },
      },
      HINT_KEY,
    ];
  },
  onDigits: async (digits, ctx) => {
    if (digits === '2') {
      ctx.state.counter = {};
      return { next: 'bid_counter_price' };
    }
    if (digits !== '1') return again('bid_counter_confirm');
    const farmer = (await farmerOf(ctx))!;
    const offerId = offerIdOf(ctx)!;
    const c = counterOf(ctx);
    try {
      const sent = await counterOffer(offerId, 'farmer', farmer.id, { units: c.units, pricePerUnit: c.pricePerUnit! }, 'ivr', told(ctx));
      const v = await describeOffer(sent);
      if (v.combined) return yesNoted(ctx);
      return finish(ctx, 'voice.bid.counterSent', { buyer: v.buyer.company ?? v.buyer.name }, { result: 'countered' });
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      if (err.code === 'NOT_ENOUGH_LEFT') {
        const lot = await getLot((await view(ctx)).lot.id);
        flash(ctx, 'voice.bid.onlyLeft', { n: await unitsAvailable(lot), unit: unitSay(ctx, (await view(ctx)).lot.unitCode) });
        delete counterOf(ctx).units;
        return { next: 'bid_counter_units' };
      }
      if (err.code === 'MORE_THAN_NEEDED') {
        flash(ctx, 'voice.bid.requestLimit', { units: (await view(ctx)).current.units });
        delete counterOf(ctx).units;
        return { next: 'bid_counter_units' };
      }
      if (GONE_CODES.includes(err.code)) return gone(ctx);
      throw err;
    }
  },
};

export const bidNodes: IvrNode[] = [main, counterPrice, counterUnits, counterConfirm];
export const bidFlow: IvrFlow = { entry: 'bid_main', nodes: bidNodes };
