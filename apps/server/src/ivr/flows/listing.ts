import {
  config,
  DomainError,
  findCommodity,
  getCommodityByCode,
  getRegion,
  listCommodities,
  listUnits,
  parseCountAnswer,
  fillGaps,
  findPlace,
  parseListingDraft,
  parsePriceAnswer,
  queueSms,
  registerLot,
  saveVoiceListing,
  t,
  type GradeBand,
  type I18nText,
  type ListingDraft,
} from '@ftm/core';
import type { Heard, IvrCtx, IvrFlow, IvrNode, IvrResult } from '../machine';
import { shortListingEntry, shortListingNodes } from './listingShort';
import {
  again,
  cropSay,
  DAY_MS,
  farmerOf,
  flash,
  HINT_AGAIN,
  HINT_KEY,
  HINT_NUMBER,
  keysOnly,
  priceSay,
  slipped,
  SPEECH_TRIES,
  takeFlash,
  tried,
  tries,
  typedCount,
  typedPrice,
  typeOrSay,
  unitSay,
} from './common';

/**
 * Listing by voice (Phase 2, vision §5.2, docs/PHASE2.md). The farmer first
 * says it all in one go; the call keeps what it understood and asks only for
 * what is missing or unclear, one question at a time (keypad or speech), reads
 * the whole listing back, and publishes only when the farmer presses 1.
 */

interface Draft extends ListingDraft {
  /** -1 = not harvested yet. */
  harvestedDaysAgo?: number;
  placeOk?: boolean;
  community?: string | null;
  /** Fields the language-model assist supplied (D-056) — kept with the saved listing, and always read back before publishing. */
  aiFilled?: string[];
}

export type ListingState = { draft?: Draft; tries?: Record<string, number>; cropPage?: number; qIdx?: number; qYes?: number };
type State = ListingState;

const st = (ctx: IvrCtx) => ctx.state as State & Record<string, unknown>;
export const draftOf = (ctx: IvrCtx): Draft => (st(ctx).draft ??= {});

const CROP_PAGE = 4;

/** Keep only what fits this crop's rules — a perishable can't be listed for next week. */
function merge(ctx: IvrCtx, parsed: ListingDraft): void {
  const d = draftOf(ctx);
  if (parsed.commodityCode && parsed.commodityCode !== d.commodityCode) {
    d.commodityCode = parsed.commodityCode;
    delete d.unitCode;
  }
  for (const k of ['unitCode', 'unitQty', 'pricePerUnit', 'harvestedDaysAgo', 'readyInDays', 'declaredBand'] as const) {
    if (parsed[k] !== undefined) (d as Record<string, unknown>)[k] = parsed[k];
  }
  if (d.commodityCode && d.readyInDays !== undefined) {
    const { clock } = getCommodityByCode(d.commodityCode);
    if (!clock.allowsForward && d.readyInDays > 1) delete d.readyInDays;
    else if (d.readyInDays !== undefined && d.readyInDays > 180) delete d.readyInDays;
  }
}

/** A place said along with the produce is kept in the farmer's words and not asked for; the readback states it. */
function keepPlace(ctx: IvrCtx, heard: Heard): void {
  const place = findPlace(heard.english, heard.transcript);
  if (!place) return;
  draftOf(ctx).community = place;
  draftOf(ctx).placeOk = true;
}

/** The next thing to ask, in the vision's order; the readback once nothing is missing. */
function nextStep(ctx: IvrCtx): IvrResult {
  const d = draftOf(ctx);
  if (!d.commodityCode) return { next: tries(ctx, 'crop') >= SPEECH_TRIES ? 'list_crop_keys' : 'list_crop_say' };
  if (!d.unitCode) {
    const units = listUnits(getCommodityByCode(d.commodityCode).id);
    if (units.length === 1) d.unitCode = units[0]!.code;
    else return { next: 'list_unit' };
  }
  if (d.unitQty === undefined) return { next: 'list_qty' };
  if (d.pricePerUnit === undefined) return { next: 'list_price' };
  if (d.harvestedDaysAgo === undefined) return { next: 'list_harvest' };
  if (d.readyInDays === undefined) return { next: 'list_ready' };
  if (d.declaredBand === undefined) {
    st(ctx).qIdx = 0;
    st(ctx).qYes = 0;
    return { next: 'list_quality' };
  }
  if (d.placeOk === undefined) return { next: 'list_place' };
  return { next: 'list_review' };
}

/** A speech answer that was not understood: say sorry, and after two tries move to the keypad. */
function notUnderstood(ctx: IvrCtx, field: string, keypadNode?: string): IvrResult {
  tried(ctx, field);
  flash(ctx, 'voice.common.sorry');
  if (keypadNode && tries(ctx, field) >= SPEECH_TRIES) return { next: keypadNode };
  return nextStep(ctx);
}

async function notRegistered(ctx: IvrCtx): Promise<I18nText[] | null> {
  return await farmerOf(ctx) ? null : [{ key: 'voice.list.notRegistered', params: { code: config.USSD_SHORTCODE } }];
}

// ── 1. tell us ───────────────────────────────────────────────────────────
const intro: IvrNode = {
  key: 'list_intro',
  input: 'speech',
  guard: notRegistered,
  // Keypad mode (the default, docs/PHASE2.md): a listing call starts with the short listing's
  // first question, not with "tell us what you are selling".
  redirect: (ctx) => (config.VOICE_LISTING_MODE === 'keypad' ? shortListingEntry(ctx) : null),
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.listing.intro' }, { key: 'voice.listing.tellUs' }],
  onSpeech: (heard, ctx) => {
    if (heard) {
      const rules = parseListingDraft(heard.english);
      // The assist may only fill what the rules did not hear. Everything it adds is still
      // read back in the review step, and published only on the farmer's 1 (D-052, D-056).
      const { draft, aiFilled } = heard.assist ? fillGaps(rules, heard.assist.draft) : { draft: rules, aiFilled: [] as string[] };
      merge(ctx, draft);
      keepPlace(ctx, heard);
      if (aiFilled.length > 0) draftOf(ctx).aiFilled = [...new Set([...(draftOf(ctx).aiFilled ?? []), ...aiFilled])];
    }
    return nextStep(ctx);
  },
};

// ── 2. crop ──────────────────────────────────────────────────────────────
const cropSayNode: IvrNode = {
  key: 'list_crop_say',
  input: 'speech',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.listing.askCrop' }],
  onSpeech: (heard, ctx) => {
    const found = heard ? findCommodity(heard.english) : { ambiguous: false };
    if (!found.code) return notUnderstood(ctx, 'crop', 'list_crop_keys');
    merge(ctx, { ...(heard ? parseListingDraft(heard.english, { commodityCode: found.code }) : {}), commodityCode: found.code });
    if (heard) keepPlace(ctx, heard);
    return nextStep(ctx);
  },
};

const cropKeys: IvrNode = {
  key: 'list_crop_keys',
  say: (ctx) => {
    const all = listCommodities();
    const page = st(ctx).cropPage ?? 0;
    const items = all.slice(page * CROP_PAGE, page * CROP_PAGE + CROP_PAGE);
    return [
      ...takeFlash(ctx),
      { key: 'voice.listing.pickCrop' },
      ...items.map((c, i) => ({ key: 'voice.common.option', params: { n: i + 1, label: t(ctx.locale, c.nameKey) } })),
      ...((page + 1) * CROP_PAGE < all.length ? [{ key: 'voice.listing.moreCrops' }] : []),
      HINT_KEY,
    ];
  },
  onDigits: (digits, ctx) => {
    const all = listCommodities();
    const page = st(ctx).cropPage ?? 0;
    if (digits === '8' && (page + 1) * CROP_PAGE < all.length) {
      st(ctx).cropPage = page + 1;
      return { next: 'list_crop_keys' };
    }
    if (digits === '0') {
      if (page > 0) st(ctx).cropPage = page - 1;
      return { next: page > 0 ? 'list_crop_keys' : 'list_intro' };
    }
    const pick = all[page * CROP_PAGE + Number(digits) - 1];
    if (!/^[1-4]$/.test(digits) || !pick) return again('list_crop_keys');
    st(ctx).cropPage = 0;
    merge(ctx, { commodityCode: pick.code });
    return nextStep(ctx);
  },
};

// ── 3. unit and quantity ─────────────────────────────────────────────────
const unitNode: IvrNode = {
  key: 'list_unit',
  back: 'list_crop_keys',
  say: (ctx) => {
    const units = listUnits(getCommodityByCode(draftOf(ctx).commodityCode!).id);
    return [
      ...takeFlash(ctx),
      { key: 'voice.listing.askUnit', params: { commodity: cropSay(ctx, draftOf(ctx).commodityCode!) } },
      ...units.map((u, i) => ({ key: 'voice.common.option', params: { n: i + 1, label: t(ctx.locale, u.nameKey) } })),
      HINT_KEY,
    ];
  },
  onDigits: (digits, ctx) => {
    const units = listUnits(getCommodityByCode(draftOf(ctx).commodityCode!).id);
    const pick = /^[1-8]$/.test(digits) ? units[Number(digits) - 1] : undefined;
    if (!pick) return again('list_unit');
    draftOf(ctx).unitCode = pick.code;
    return nextStep(ctx);
  },
};

const qtyNode: IvrNode = {
  key: 'list_qty',
  input: typeOrSay('qty'),
  say: (ctx) => {
    const d = draftOf(ctx);
    const unit = unitSay(ctx, d.unitCode!);
    const ask: I18nText = keysOnly(ctx, 'qty')
      ? { key: 'voice.short.askQty', params: { unit, commodity: cropSay(ctx, d.commodityCode!) } }
      : { key: 'voice.listing.askQty', params: { unit } };
    return [...takeFlash(ctx), ask, HINT_NUMBER];
  },
  onDigits: (digits, ctx) => {
    const n = typedCount(digits);
    if (n === null) return slipped(notUnderstood(ctx, 'qty'));
    draftOf(ctx).unitQty = n;
    return nextStep(ctx);
  },
  onSpeech: (heard, ctx) => {
    const d = draftOf(ctx);
    const got = heard ? parseCountAnswer(heard.english, d.commodityCode!) : {};
    if (got.unitQty === undefined) return notUnderstood(ctx, 'qty');
    d.unitQty = got.unitQty;
    return nextStep(ctx);
  },
};

// ── 4. price ─────────────────────────────────────────────────────────────
const priceNode: IvrNode = {
  key: 'list_price',
  input: typeOrSay('price'),
  say: (ctx) => [
    ...takeFlash(ctx),
    { key: keysOnly(ctx, 'price') ? 'voice.short.askPrice' : 'voice.listing.askPrice', params: { unit: unitSay(ctx, draftOf(ctx).unitCode!) } },
    HINT_NUMBER,
  ],
  onDigits: (digits, ctx) => {
    const price = typedPrice(digits);
    if (price === undefined) return slipped(notUnderstood(ctx, 'price'));
    draftOf(ctx).pricePerUnit = price;
    return nextStep(ctx);
  },
  onSpeech: (heard, ctx) => {
    const price = heard ? parsePriceAnswer(heard.english) : undefined;
    if (price === undefined) return notUnderstood(ctx, 'price');
    draftOf(ctx).pricePerUnit = price;
    return nextStep(ctx);
  },
};

// ── 5. harvest and ready dates ───────────────────────────────────────────
const HARVEST_DAYS: Record<string, number> = { '1': 0, '2': 1, '3': 3, '4': 10, '5': -1 };
const harvestNode: IvrNode = {
  key: 'list_harvest',
  // The questions here are asked only for what was not understood, so there is no one step before: 9 hears it again, and no 0.
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.listing.askHarvest' }, HINT_AGAIN],
  onDigits: (digits, ctx) => {
    if (HARVEST_DAYS[digits] === undefined) return again('list_harvest');
    draftOf(ctx).harvestedDaysAgo = HARVEST_DAYS[digits];
    return nextStep(ctx);
  },
};

const READY_DAYS: Record<string, number> = { '1': 0, '2': 1, '3': 7, '4': 14 };
const readyNode: IvrNode = {
  key: 'list_ready',
  say: (ctx) => {
    const { clock } = getCommodityByCode(draftOf(ctx).commodityCode!);
    return [...takeFlash(ctx), { key: clock.allowsForward ? 'voice.listing.askReady' : 'voice.listing.askReadyPerishable' }, HINT_AGAIN];
  },
  onDigits: (digits, ctx) => {
    const { clock } = getCommodityByCode(draftOf(ctx).commodityCode!);
    const days = READY_DAYS[digits];
    if (days === undefined || (!clock.allowsForward && days > 1)) return again('list_ready');
    draftOf(ctx).readyInDays = days;
    return nextStep(ctx);
  },
};

// ── 6. quality: two questions written for the crop ───────────────────────
const qualityNode: IvrNode = {
  key: 'list_quality',
  say: (ctx) => [
    ...takeFlash(ctx),
    ...((st(ctx).qIdx ?? 0) === 0 ? [{ key: 'voice.listing.qualityIntro' }] : []),
    { key: `voice.quality.${draftOf(ctx).commodityCode}.${(st(ctx).qIdx ?? 0) + 1}` },
    { key: 'voice.common.yesNo' },
  ],
  onDigits: (digits, ctx) => {
    if (digits !== '1' && digits !== '2') return again('list_quality');
    const s = st(ctx);
    s.qYes = (s.qYes ?? 0) + (digits === '1' ? 1 : 0);
    s.qIdx = (s.qIdx ?? 0) + 1;
    if (s.qIdx < 2) return { next: 'list_quality' };
    // Both yes → A, one → B, none → C. A self-assessment, like the USSD
    // grade question; the AI grade at pickup decides the payout either way.
    const bands: GradeBand[] = ['C', 'B', 'A'];
    draftOf(ctx).declaredBand = bands[s.qYes ?? 0]!;
    return nextStep(ctx);
  },
};

// ── 7. place ─────────────────────────────────────────────────────────────
async function placeName(ctx: IvrCtx, community?: string | null): Promise<string> {
  const farmer = (await farmerOf(ctx))!;
  const parts = [community, farmer.district, t(ctx.locale, getRegion(farmer.regionCode).nameKey)].filter((p): p is string => Boolean(p));
  // A community that is also the registered district is said once.
  return parts.filter((p, i) => parts.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i).join(', ');
}

const placeNode: IvrNode = {
  key: 'list_place',
  // With only a region on file there is no place to confirm: ask where it is.
  redirect: async (ctx) => (!(await farmerOf(ctx))!.district && !draftOf(ctx).community && tries(ctx, 'community') < SPEECH_TRIES ? 'list_community' : null),
  say: async (ctx) => [...takeFlash(ctx), { key: 'voice.listing.askPlace', params: { place: await placeName(ctx) } }, HINT_AGAIN],
  onDigits: (digits, ctx) => {
    if (digits === '1') {
      draftOf(ctx).placeOk = true;
      return nextStep(ctx);
    }
    if (digits === '2') return { next: 'list_community' };
    return again('list_place');
  },
};

const communityNode: IvrNode = {
  key: 'list_community',
  input: 'speech',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.listing.askCommunity' }],
  onSpeech: (heard, ctx) => {
    // A place name is a proper noun: keep it as heard in the farmer's own
    // language, not as the translation, and read it back for a yes.
    const name = heard?.transcript.replace(/[.,!?]+$/, '').trim();
    if (!name) return notUnderstood(ctx, 'community', 'list_place');
    draftOf(ctx).community = name.slice(0, 80);
    draftOf(ctx).placeOk = true;
    return nextStep(ctx);
  },
};

// ── 8. read back, change, publish ────────────────────────────────────────
export async function reviewLines(ctx: IvrCtx): Promise<I18nText[]> {
  const d = draftOf(ctx);
  const unit = unitSay(ctx, d.unitCode!);
  const lines: I18nText[] = [
    { key: 'voice.listing.reviewItem', params: { units: d.unitQty!, unit, commodity: cropSay(ctx, d.commodityCode!) } },
    d.pricePerUnit ? { key: 'voice.listing.reviewPrice', params: { unit, price: priceSay(d.pricePerUnit) } } : { key: 'voice.listing.reviewNoPrice' },
  ];
  const h = d.harvestedDaysAgo!;
  lines.push(
    h < 0
      ? { key: 'voice.listing.reviewNotHarvested' }
      : h === 0
        ? { key: 'voice.listing.reviewHarvestToday' }
        : h === 1
          ? { key: 'voice.listing.reviewHarvestYesterday' }
          : { key: 'voice.listing.reviewHarvestDays', params: { n: h } },
  );
  const r = d.readyInDays!;
  lines.push(
    r === 0 ? { key: 'voice.listing.reviewReadyNow' } : r === 1 ? { key: 'voice.listing.reviewReadyTomorrow' } : { key: 'voice.listing.reviewReadyDays', params: { n: r } },
  );
  lines.push({ key: 'voice.listing.reviewQuality', params: { band: d.declaredBand! } });
  lines.push({ key: 'voice.listing.reviewPlace', params: { place: await placeName(ctx, d.community) } });
  return lines;
}

const reviewNode: IvrNode = {
  key: 'list_review',
  say: async (ctx) => [...takeFlash(ctx), ...await reviewLines(ctx), { key: 'voice.listing.reviewMenu' }, HINT_AGAIN],
  onDigits: (digits, ctx) => {
    if (digits === '1') return publishListing(ctx);
    if (digits === '2') return { next: 'list_change' };
    if (digits === '3') return { end: [{ key: 'voice.listing.cancelled' }], outcome: { result: 'cancelled' } };
    return again('list_review');
  },
};

const changeNode: IvrNode = {
  key: 'list_change',
  back: 'list_review',
  say: (ctx) => [...takeFlash(ctx), { key: 'voice.listing.changeMenu' }, HINT_KEY],
  onDigits: (digits, ctx) => {
    const d = draftOf(ctx);
    switch (digits) {
      case '1':
        delete d.commodityCode;
        delete d.unitCode;
        delete d.unitQty;
        st(ctx).tries = { ...st(ctx).tries, crop: 2 }; // straight to the keypad list: speech already missed once
        break;
      case '2':
        delete d.unitQty;
        break;
      case '3':
        delete d.pricePerUnit;
        break;
      case '4':
        delete d.harvestedDaysAgo;
        delete d.readyInDays;
        break;
      case '5':
        delete d.declaredBand;
        break;
      case '6':
        delete d.placeOk;
        delete d.community;
        break;
      default:
        return again('list_change');
    }
    return nextStep(ctx);
  },
};

/**
 * Put the draft on the market. `qualityDeclared: false` when quality was not asked;
 * `then` names the step to go to afterwards instead of ending the call (the short
 * listing's voice note).
 */
export async function publishListing(ctx: IvrCtx, opts: { qualityDeclared?: boolean; then?: (lotId: string) => string } = {}): Promise<IvrResult> {
  const farmer = (await farmerOf(ctx))!;
  const d = draftOf(ctx);
  const heard = (ctx.state._heard as Heard[] | undefined) ?? [];
  const now = Date.now();
  try {
    const lot = await registerLot({
          farmerId: farmer.id,
          commodityCode: d.commodityCode!,
          unitCode: d.unitCode!,
          unitQty: d.unitQty!,
          declaredBand: d.declaredBand!,
          readyDate: now + d.readyInDays! * DAY_MS,
          ...(d.pricePerUnit ? { askingPricePerUnit: d.pricePerUnit } : {}),
          ...(d.harvestedDaysAgo! >= 0 ? { harvestedAt: now - d.harvestedDaysAgo! * DAY_MS } : {}),
          ...(d.community ? { community: d.community } : {}),
          ...(opts.qualityDeclared === false ? { qualityDeclared: false } : {}),
          channel: 'ivr',
        });
    await saveVoiceListing({ phone: farmer.phone, farmerId: farmer.id, locale: ctx.locale, heard, parsed: d, lotId: lot.id });
    await queueSms({
            phone: farmer.phone,
            locale: farmer.locale,
            // A listing whose quality was not asked says it will be graded at pickup, never a band the farmer did not give.
            templateKey: opts.qualityDeclared === false ? 'sms.listingCreatedUngraded' : 'sms.listingCreated',
            params: {
              kg: lot.quantityKg,
              commodity: t(farmer.locale, `commodity.${d.commodityCode}`),
              band: d.declaredBand!,
              lotCode: lot.lotCode,
              code: config.USSD_SHORTCODE,
            },
            lotId: lot.id,
          });
    if (opts.then) {
      flash(ctx, 'voice.listing.publishedShort', { lotCode: lot.lotCode });
      return { next: opts.then(lot.id) };
    }
    if (ctx.call.flow === 'line') {
      flash(ctx, 'voice.listing.publishedShort', { lotCode: lot.lotCode });
      return { next: 'line_menu' };
    }
    return { end: [{ key: 'voice.listing.published', params: { lotCode: lot.lotCode } }], outcome: { result: 'listed', lotId: lot.id } };
  } catch (err) {
    if (!(err instanceof DomainError)) throw err;
    await saveVoiceListing({ phone: farmer.phone, farmerId: farmer.id, locale: ctx.locale, heard, parsed: d, error: err.message });
    await queueSms({ phone: farmer.phone, locale: farmer.locale, templateKey: 'sms.listingFailed', params: { code: config.USSD_SHORTCODE } });
    return { end: [{ key: 'voice.listing.couldNot', params: { code: config.USSD_SHORTCODE } }], outcome: { result: 'failed', error: err.code } };
  }
}

export const listingNodes: IvrNode[] = [
  intro,
  cropSayNode,
  cropKeys,
  unitNode,
  qtyNode,
  priceNode,
  harvestNode,
  readyNode,
  qualityNode,
  placeNode,
  communityNode,
  reviewNode,
  changeNode,
  ...shortListingNodes,
];

export const listingFlow: IvrFlow = { entry: 'list_intro', nodes: listingNodes };
