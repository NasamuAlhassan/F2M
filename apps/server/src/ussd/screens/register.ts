import { PRIVACY_VERSION, recordConsent, DomainError, listRegions, personName, registerFarmer, t, type I18nText } from '@ftm/core';
import type { UssdCtx, UssdScreen } from '../machine';
import { invalid, listLines, pageKeys, paginate, parseSelection, shortName } from './common';

/**
 * Signing up cut off once the name is typed is offered back on the next dial: the name is the
 * slowest answer to type, and timeouts are where people give up signing up (docs/research/ussd-sessions.md).
 */
function resumeSignup(ctx: UssdCtx): I18nText | null {
  if (ctx.farmer || ctx.driver || typeof ctx.data.regName !== 'string') return null;
  return { key: 'ussd.resume.register', params: { name: shortName(ctx.data.regName) } };
}

export const welcome: UssdScreen = {
  key: 'welcome',
  render: () => [
    { key: 'ussd.welcome.title' },
    { key: 'ussd.welcome.register' },
    { key: 'ussd.welcome.registerDriver' },
    { key: 'ussd.welcome.prices' },
  ],
  handleInput: (input, ctx) => {
    if (input === '1') return { next: 'reg_name' };
    if (input === '2') return { next: 'driver_reg_name' };
    if (input === '3') {
      // Prices are open to everyone — no registration gate on information.
      ctx.data.pricesPage = 0;
      return { next: 'prices_commodity' };
    }
    return invalid();
  },
};

export const regName: UssdScreen = {
  key: 'reg_name',
  render: () => [{ key: 'ussd.reg.name' }],
  handleInput: (input, ctx) => {
    // A name, not a menu choice typed one step late or a phone number (core: personName).
    const name = personName(input);
    if (!name) return { error: { key: 'ussd.reg.nameInvalid' } };
    ctx.data.regName = name;
    ctx.data.regPage = 0;
    return { next: 'reg_region' };
  },
};

export const regRegion: UssdScreen = {
  key: 'reg_region',
  resume: resumeSignup,
  render: (ctx) => {
    const { pageItems, hasMore, page } = paginate(listRegions(), (ctx.data.regPage as number) ?? 0);
    return [
      { key: 'ussd.reg.region' },
      ...listLines(
        pageItems.map((r) => t(ctx.locale, r.nameKey)),
        { hasMore, back: page > 0 }, // 0 goes back a page: a region skipped past stays in reach
      ),
    ];
  },
  handleInput: (input, ctx) => {
    const regions = listRegions();
    const { pageItems, hasMore, start } = paginate(regions, (ctx.data.regPage as number) ?? 0);
    if (pageKeys(input, ctx, 'regPage', hasMore) === 'turned') return { next: 'reg_region' };
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.regRegion = regions[idx]!.code;
    return { next: 'reg_district' };
  },
};

export const regDistrict: UssdScreen = {
  key: 'reg_district',
  resume: resumeSignup,
  render: () => [{ key: 'ussd.reg.district' }],
  handleInput: (input, ctx) => {
    ctx.data.regDistrict = input === '0' ? null : input;
    return { next: 'reg_confirm' };
  },
};

export const regConfirm: UssdScreen = {
  key: 'reg_confirm',
  resume: resumeSignup,
  render: (ctx) => [
    {
      key: 'ussd.reg.confirm',
      params: {
        name: String(ctx.data.regName),
        region: t(ctx.locale, `region.${String(ctx.data.regRegion)}`),
      },
    },
    { key: 'ussd.reg.consent' }, // pressing 1 agrees to it, and that is recorded
    { key: 'ussd.common.confirm' },
    { key: 'ussd.common.cancel' },
  ],
  handleInput: async (input, ctx) => {
    if (input === '2') return { end: [{ key: 'ussd.common.cancelled' }] };
    if (input !== '1') return invalid();
    try {
      const farmer = await registerFarmer({
              phone: ctx.phone,
              name: String(ctx.data.regName),
              regionCode: String(ctx.data.regRegion),
              district: (ctx.data.regDistrict as string | null) ?? undefined,
              locale: typeof ctx.data.locale === 'string' ? ctx.data.locale : undefined, // the lang_welcome choice persists here
            });
      await recordConsent({ kind: 'farmer', id: farmer.id }, PRIVACY_VERSION, 'ussd');
      return { end: [{ key: 'ussd.reg.done', params: { name: farmer.name } }] };
    } catch (err) {
      if (err instanceof DomainError && err.code === 'FARMER_EXISTS') {
        return { end: [{ key: 'ussd.reg.exists' }] };
      }
      // One phone, one role (D-021): a buyer's or driver's number cannot become a farmer's too.
      if (err instanceof DomainError && err.code === 'ROLE_TAKEN') {
        return { end: [{ key: 'ussd.reg.roleTaken' }] };
      }
      throw err;
    }
  },
};
