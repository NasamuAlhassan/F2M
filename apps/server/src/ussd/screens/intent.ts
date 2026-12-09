import { DomainError, getCommodityByCode, intentionMonth, listCommodities, listUnits, recordIntention, t } from '@ftm/core';
import type { UssdCtx, UssdScreen } from '../machine';
import { invalid, listLines, paginate, parseSelection } from './common';

/**
 * "What I will have": a farmer says whether she will have a crop to sell next month or in two months, and about
 * how much (docs/plans/intelligence.md, section 5). What she says is kept as "farmers say" and shown to others
 * only as a summary of many farmers, once enough have answered. Three short screens: crop, when, how many.
 */

/** The unit a crop is usually sold in: its biggest formal one, so the question reads "how many 100 kg bags". */
function usualUnit(commodityId: string) {
  const all = listUnits(commodityId);
  const formal = all.filter((u) => !u.isInformal);
  return [...(formal.length > 0 ? formal : all)].sort((a, b) => b.kgPerUnit - a.kgPerUnit)[0]!;
}

const cropOf = (ctx: UssdCtx) => getCommodityByCode(String(ctx.data.intentCommodity));

export const intentCommodity: UssdScreen = {
  key: 'intent_commodity',
  render: (ctx) => {
    const page = (ctx.data.intentPage as number) ?? 0;
    const { pageItems, hasMore } = paginate(listCommodities(), page);
    return [{ key: 'ussd.intent.commodity' }, ...listLines(pageItems.map((c) => t(ctx.locale, c.nameKey)), { hasMore })];
  },
  handleInput: (input, ctx) => {
    if (input === '0') return { next: 'home' };
    const page = (ctx.data.intentPage as number) ?? 0;
    const all = listCommodities();
    const { pageItems, hasMore, start } = paginate(all, page);
    if (input === '9' && hasMore) {
      ctx.data.intentPage = page + 1;
      return { next: 'intent_commodity' };
    }
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.intentCommodity = all[idx]!.code;
    return { next: 'intent_when' };
  },
};

export const intentWhen: UssdScreen = {
  key: 'intent_when',
  render: (ctx) => [
    { key: 'ussd.intent.ask', params: { crop: t(ctx.locale, cropOf(ctx).nameKey) } },
    { key: 'ussd.intent.next' },
    { key: 'ussd.intent.later' },
    { key: 'ussd.intent.none' },
    { key: 'ussd.common.back' },
  ],
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'intent_commodity' };
    if (input === '1' || input === '2') {
      ctx.data.intentAhead = Number(input);
      return { next: 'intent_qty' };
    }
    if (input === '3' && ctx.farmer) {
      const crop = cropOf(ctx);
      await recordIntention({ farmerId: ctx.farmer.id, commodityCode: crop.code, monthsAhead: 1 });
      return { end: [{ key: 'ussd.intent.doneNone', params: { crop: t(ctx.locale, crop.nameKey) } }] };
    }
    return invalid();
  },
};

export const intentQty: UssdScreen = {
  key: 'intent_qty',
  render: (ctx) => [{ key: 'ussd.intent.qty', params: { unit: t(ctx.locale, usualUnit(cropOf(ctx).id).nameKey) } }, { key: 'ussd.common.back' }],
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'intent_when' };
    if (!ctx.farmer) return invalid();
    // A whole or half number of units: "20", "2.5". Anything else is a typo, not an answer.
    if (!/^\d{1,6}([.,]\d)?$/.test(input)) return invalid();
    const quantity = Number(input.replace(',', '.'));
    if (!(quantity > 0)) return invalid();
    const crop = cropOf(ctx);
    const unit = usualUnit(crop.id);
    const ahead = ctx.data.intentAhead === 2 ? 2 : 1;
    try {
      await recordIntention({ farmerId: ctx.farmer.id, commodityCode: crop.code, monthsAhead: ahead, unitCode: unit.code, quantity });
    } catch (err) {
      if (err instanceof DomainError) return { error: { key: 'ussd.common.error', params: { message: err.message } } };
      throw err;
    }
    const month = Number(intentionMonth(Date.now(), ahead).slice(5, 7));
    return { end: [{ key: 'ussd.intent.done', params: { qty: quantity, unit: t(ctx.locale, unit.nameKey), crop: t(ctx.locale, crop.nameKey), month: t(ctx.locale, `outlook.month.${month}`) } }] };
  },
};
