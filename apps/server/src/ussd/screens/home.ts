import { answeredRecently, listGroupsForFarmer, listOffersForFarmer, type I18nText } from '@ftm/core';
import type { UssdScreen } from '../machine';
import { invalid } from './common';

/** The "what I will have" line is offered again only after this many days without an answer, so the menu stays short for those who just gave one. */
const INTENT_ASK_EVERY_DAYS = 30;

export const home: UssdScreen = {
  key: 'home',
  render: async (ctx) => {
    // The badge counts negotiations waiting on HER answer (Phase 1).
    const openOffers = ctx.farmer ? (await listOffersForFarmer(ctx.farmer.id, 'open')).filter((o) => o.turn === 'farmer').length : 0;
    const lines: I18nText[] = [
      { key: 'ussd.home.title' },
      { key: 'ussd.home.hello', params: { name: ctx.farmer?.name ?? '' } },
      { key: 'ussd.home.sell' },
      { key: 'ussd.home.offers', params: { badge: openOffers > 0 ? ` (${openOffers})` : '' } },
      { key: 'ussd.home.lots' },
      { key: 'ussd.home.payments' },
      { key: 'ussd.home.prices' },
      { key: 'ussd.home.help' },
      { key: 'ussd.home.language' },
      { key: 'ussd.home.requests' },
    ];
    // Only for someone a group has to do with, so the menu stays short for everyone else.
    const groups = ctx.farmer ? await listGroupsForFarmer(ctx.farmer.id) : [];
    const invited = groups.filter((g) => g.status === 'invited').length;
    if (groups.length > 0) lines.push({ key: 'ussd.home.groups', params: { badge: invited > 0 ? ` (${invited})` : '' } });
    // And a line for someone a reviewer appointed to report market prices.
    if (ctx.reporter) lines.push({ key: 'ussd.home.report' });
    // And, for a farmer who has not answered lately, the one question the outlooks need (docs/plans/intelligence.md, section 5).
    if (ctx.farmer && !(await answeredRecently(ctx.farmer.id, INTENT_ASK_EVERY_DAYS))) lines.push({ key: 'ussd.home.intent' });
    return lines;
  },
  handleInput: async (input, ctx) => {
    switch (input) {
      case '1':
        ctx.data.sellPage = 0;
        return { next: 'sell_commodity' };
      case '2':
        return { next: 'offers_list' };
      case '3':
        return { next: 'lots_list' };
      case '4':
        return { next: 'payments' };
      case '5':
        ctx.data.pricesPage = 0;
        return { next: 'prices_commodity' };
      case '6':
        return { next: 'help' };
      case '7':
        return { next: 'lang_settings' };
      case '8':
        return { next: 'requests_list' };
      case '9':
        // Only where the menu offers it.
        return ctx.farmer && (await listGroupsForFarmer(ctx.farmer.id)).length > 0 ? { next: 'groups_list' } : invalid();
      case '10':
        if (!ctx.reporter) return invalid();
        ctx.data.reportPage = 0;
        return { next: 'report_commodity' };
      case '11':
        if (!ctx.farmer) return invalid();
        ctx.data.intentPage = 0;
        return { next: 'intent_commodity' };
      default:
        return invalid();
    }
  },
};
