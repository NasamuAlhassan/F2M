import { getContract, getCommodityById, listDealsFor, openCase, requestCallback, requestDeletion, t, type CaseCategory } from '@ftm/core';
import type { UssdCtx, UssdScreen } from '../machine';
import { invalid } from './common';

/**
 * Help, and reporting a problem from a basic phone (concept doc: "start a complaint by the
 * channel they already use"): pick what is wrong, pick the order if there is one, and get a
 * reference by screen and SMS. No typing beyond digits.
 */
const reporter = (ctx: UssdCtx) => (ctx.farmer ? { kind: 'farmer' as const, id: ctx.farmer.id } : ctx.driver ? { kind: 'driver' as const, id: ctx.driver.id } : null);
const home = (ctx: UssdCtx) => (ctx.driver ? 'driver_home' : 'home');

/** The keys on the "what is wrong" menu, in the order they are printed. */
const CATEGORIES: CaseCategory[] = ['payment', 'quality', 'delivery', 'fraud', 'other'];
const ORDERS_SHOWN = 3;

async function file(ctx: UssdCtx, contractId: string | null) {
  const who = reporter(ctx)!;
  const filed = await openCase({ reporter: who, channel: 'ussd', category: ctx.data.caseCategory as CaseCategory, contractId });
  return { end: [{ key: filed.duplicate ? 'ussd.report.already' : 'ussd.report.done', params: { ref: filed.case.reference } }] };
}

/** "Ask a person to call me": filed for the reviewers, with a reference and no promise of when. */
async function callMe(ctx: UssdCtx) {
  const filed = await requestCallback(reporter(ctx)!);
  return { end: [{ key: 'ussd.callback.done', params: { ref: filed.case.reference } }] };
}

export const helpScreen: UssdScreen = {
  key: 'help',
  // A short menu: the "how it works" text alone nearly fills a screen in some languages.
  render: (ctx) => [
    { key: 'ussd.help.report' },
    { key: 'ussd.help.about' },
    ...(reporter(ctx) ? [{ key: 'ussd.help.delete' }, { key: 'ussd.help.callback' }] : []),
    { key: 'ussd.common.back' },
  ],
  handleInput: (input, ctx) => {
    if (input === '1') return { next: 'report_what' };
    if (input === '2') return { end: [{ key: 'ussd.help' }] };
    if (input === '3' && reporter(ctx)) return { next: 'delete_confirm' };
    if (input === '4' && reporter(ctx)) return callMe(ctx);
    if (input === '0') return { next: home(ctx) };
    return invalid();
  },
};

export const reportWhat: UssdScreen = {
  key: 'report_what',
  render: (ctx) => [
    { key: 'ussd.report.what' },
    { key: 'ussd.report.payment' },
    { key: 'ussd.report.quality' },
    { key: 'ussd.report.delivery' },
    { key: 'ussd.report.fraud' },
    { key: 'ussd.report.other' },
    // A driver's menu comes straight here, not through Help.
    ...(ctx.driver ? [{ key: 'ussd.report.callback' }] : []),
    { key: 'ussd.common.back' },
  ],
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: home(ctx) };
    if (input === '6' && ctx.driver) return callMe(ctx);
    const category = CATEGORIES[Number(input) - 1];
    const who = reporter(ctx);
    if (!category || !who) return invalid();
    ctx.data.caseCategory = category;
    const orders = (await listDealsFor({ kind: who.kind, sub: who.id })).slice(0, ORDERS_SHOWN);
    if (orders.length === 0) return file(ctx, null);
    // Kept with the session, so the number pressed means the order that was on the screen.
    ctx.data.caseOrders = orders;
    return { next: 'report_which' };
  },
};

export const reportWhich: UssdScreen = {
  key: 'report_which',
  render: async (ctx) => {
    const orders = (ctx.data.caseOrders as string[]) ?? [];
    const lines = await Promise.all(
      orders.map(async (id, i) => {
        const c = await getContract(id);
        return { key: 'ussd.listItem', params: { n: i + 1, label: `${t(ctx.locale, getCommodityById(c.commodityId).nameKey)} ${Math.round(c.quantityKg)}kg` } };
      }),
    );
    return [{ key: 'ussd.report.which' }, ...lines, { key: 'ussd.report.noOrder', params: { n: orders.length + 1 } }, { key: 'ussd.common.back' }];
  },
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'report_what' };
    const orders = (ctx.data.caseOrders as string[]) ?? [];
    const n = Number(input);
    if (!Number.isInteger(n) || n < 1 || n > orders.length + 1) return invalid();
    return file(ctx, orders[n - 1] ?? null);
  },
};

/** Asking from a basic phone for the account to be removed; a reviewer completes it. */
export const deleteConfirm: UssdScreen = {
  key: 'delete_confirm',
  render: () => [{ key: 'ussd.delete.confirm' }, { key: 'ussd.common.confirm' }, { key: 'ussd.common.cancel' }],
  handleInput: async (input, ctx) => {
    if (input === '2') return { end: [{ key: 'ussd.common.cancelled' }] };
    const who = reporter(ctx);
    if (input !== '1' || !who) return invalid();
    await requestDeletion(who, 'ussd');
    return { end: [{ key: 'ussd.delete.done' }] };
  },
};
