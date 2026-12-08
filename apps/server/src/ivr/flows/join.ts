import {
  config,
  db,
  DomainError,
  getBuyerByPhone,
  getDriverByPhone,
  listRegions,
  liveLocales,
  PRIVACY_VERSION,
  recordConsent,
  registerFarmer,
  setCallLocale,
  spokenName,
  t,
  type I18nText,
} from '@ftm/core';
import type { IvrCtx, IvrFlow, IvrNode, IvrResult } from '../machine';
import { farmerOf, flash, takeFlash } from './common';

/**
 * Joining by voice: a caller new to F2M registers as a farmer on the call itself, with no text menu
 * to read. Language (when more than English is live), agreement, region by key, name by voice and
 * read back, then straight on to the listing line's menu. The mobile-money number is the caller's.
 */

const REGIONS_PER_PAGE = 8;
const NAME_TRIES = 3;

/** A number with no profile of any kind. One phone holds one role, so a driver or buyer cannot join as a farmer. */
export async function canJoin(ctx: IvrCtx): Promise<boolean> {
  const phone = ctx.call.phone;
  return !(await farmerOf(ctx)) && !(await getDriverByPhone(phone)) && !(await getBuyerByPhone(phone));
}

const HINT_AGAIN: I18nText = { key: 'voice.common.hintAgain' };
const regionName = (ctx: IvrCtx, code: string) => t(ctx.locale, `region.${code}`);

const lang: IvrNode = {
  key: 'join_lang',
  redirect: () => (liveLocales().length > 1 ? null : 'join_consent'),
  say: (ctx) => [
    ...takeFlash(ctx),
    { key: 'voice.join.welcome' },
    ...liveLocales().map((l, i) => ({ key: 'voice.join.option', params: { label: l.endonym, n: i + 1 } })),
  ],
  onDigits: async (digits, ctx) => {
    const pick = liveLocales()[Number(digits) - 1];
    if (!pick) return { next: 'join_lang' };
    // The rest of the call, and the profile, are in the language chosen here.
    await setCallLocale(ctx.call.id, pick.code);
    ctx.call.locale = pick.code;
    ctx.locale = pick.code;
    return { next: 'join_consent' };
  },
};

const consent: IvrNode = {
  key: 'join_consent',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.join.consent' }, HINT_AGAIN],
  onDigits: (digits) => {
    if (digits === '1') return { next: 'join_region' };
    if (digits === '2') return { end: [{ key: 'voice.join.stopped' }], outcome: { result: 'declined' } };
    return { next: 'join_consent' };
  },
};

const region: IvrNode = {
  key: 'join_region',
  back: 'join_consent',
  ownsNine: true,
  say: (ctx) => {
    const page = (ctx.state.regionPage as number | undefined) ?? 0;
    return [
      ...takeFlash(ctx),
      { key: 'voice.join.region' },
      ...listRegions()
        .slice(page * REGIONS_PER_PAGE, (page + 1) * REGIONS_PER_PAGE)
        .map((r, i) => ({ key: 'voice.join.option', params: { label: regionName(ctx, r.code), n: i + 1 } })),
      { key: 'voice.join.moreRegions' },
    ];
  },
  onDigits: (digits, ctx) => {
    const all = listRegions();
    const page = (ctx.state.regionPage as number | undefined) ?? 0;
    if (digits === '9') {
      ctx.state.regionPage = (page + 1) % Math.ceil(all.length / REGIONS_PER_PAGE);
      return { next: 'join_region' };
    }
    const n = Number(digits);
    const chosen = n >= 1 && n <= REGIONS_PER_PAGE ? all[page * REGIONS_PER_PAGE + n - 1] : undefined;
    if (!chosen) return { next: 'join_region' };
    ctx.state.regionCode = chosen.code;
    // Coming back from the read-back to change only the region keeps the name already heard.
    return { next: ctx.state.name ? 'join_confirm' : 'join_name' };
  },
};

/** The name was not caught: ask again, and after a few tries point to the text menu rather than guess. */
function missedName(ctx: IvrCtx): IvrResult {
  const tries = ((ctx.state.nameTries as number | undefined) ?? 0) + 1;
  ctx.state.nameTries = tries;
  if (tries >= NAME_TRIES) return { end: [{ key: 'voice.join.noName', params: { code: config.USSD_SHORTCODE } }], outcome: { result: 'no_name' } };
  flash(ctx, 'voice.common.sorry');
  return { next: 'join_name' };
}

const name: IvrNode = {
  key: 'join_name',
  input: 'speech',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.join.name' }],
  onSpeech: (heard, ctx) => {
    // What was said, not its English translation: a translator turns names into words.
    const said = heard ? spokenName(heard.transcript) : null;
    if (!said) return missedName(ctx);
    ctx.state.name = said;
    return { next: 'join_confirm' };
  },
};

const confirm: IvrNode = {
  key: 'join_confirm',
  say: (ctx) => [
    ...takeFlash(ctx),
    { key: 'voice.join.confirm', params: { name: ctx.state.name as string, region: regionName(ctx, ctx.state.regionCode as string) } },
    HINT_AGAIN,
  ],
  onDigits: async (digits, ctx) => {
    if (digits === '2') {
      delete ctx.state.name;
      return { next: 'join_name' };
    }
    if (digits === '3') {
      ctx.state.regionPage = 0;
      return { next: 'join_region' };
    }
    if (digits !== '1') return { next: 'join_confirm' };
    // The number may have been registered by text or on the web since the call began.
    if (!(await canJoin(ctx))) return { next: 'line_menu' };
    try {
      // The profile and the agreement to keep it are saved together, or neither is.
      await db.transaction(async () => {
        const farmer = await registerFarmer({
          phone: ctx.call.phone,
          name: ctx.state.name as string,
          regionCode: ctx.state.regionCode as string,
          locale: ctx.locale,
        });
        await recordConsent({ kind: 'farmer', id: farmer.id }, PRIVACY_VERSION, 'ivr');
      });
    } catch (err) {
      // Registered meanwhile by text or on the web: carry on to the menu.
      if (!(err instanceof DomainError && err.code === 'FARMER_EXISTS')) throw err;
    }
    flash(ctx, 'voice.join.done');
    return { next: 'line_menu' };
  },
};

export const joinFlow: IvrFlow = { entry: 'join_lang', nodes: [lang, consent, region, name, confirm] };
