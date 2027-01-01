import {
  advanceFor,
  agreeGrading,
  answerClaim,
  canAskForInspection,
  canDispute,
  confirmPickup,
  farmerPaid,
  listClaimsForContract,
  requestInspection,
  orderTotal,
  disputeGrading,
  DomainError,
  driverTracking,
  getJobForContract,
  suggestTransport,
  formatGhs,
  getCommodityById,
  getContract,
  getLot,
  ghanaClock,
  listContractsForLot,
  rejectWaitsUntil,
  finishedGradings,
  graderOf,
  listLotsByFarmer,
  t,
  withdrawLot,
  config,
  db,
  markLotSold,
  schema,
  updateLot,
  type Contract,
  type I18nText,
} from '@ftm/core';
import type { UssdScreen } from '../machine';
import { eq } from 'drizzle-orm';
import { clip, DAY_MS, invalid, linesThatFit, listLines, pageKeys, paginate, parseCount, parseGhsAmount, parseSelection } from './common';

/** Lots on one screen, newest first; 9 shows older ones, so a lot with an order waiting is never out of reach. */
const PER_PAGE = 4;

/** Order states whose screen offers "3. Ask for an inspector". The grade screen already carries two choices and a reason, so it is left out there. */
const ASK_INSPECTOR_STATES = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'DISPUTED', 'CLAIMED'];

/** Order states in which a driver may still be on the road: before the grade. After it, the screens are about money. */
const ON_THE_ROAD_STATES = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'DISPUTED'];

/** How much of the grader's note the grade screen shows: the rest of the screen is the money and the two choices. */
const REASON_CHARS = 48;

export const lotsList: UssdScreen = {
  key: 'lots_list',
  render: async (ctx) => {
    if (!ctx.farmer) return [{ key: 'ussd.lots.none' }, { key: 'ussd.common.back' }];
    const all = await listLotsByFarmer(ctx.farmer.id);
    ctx.data.lotIds = all.map((l) => l.id);
    if (all.length === 0) return [{ key: 'ussd.lots.none' }, { key: 'ussd.common.back' }];
    const { pageItems, hasMore, page } = paginate(all, (ctx.data.lotsPage as number) ?? 0, PER_PAGE);
    ctx.data.lotsPage = page;
    return [
      { key: 'ussd.lots.title' },
      ...listLines(
        pageItems.map((l) => {
          const commodity = getCommodityById(l.commodityId);
          return t(ctx.locale, 'ussd.lots.item', {
            code: l.lotCode,
            kg: l.quantityKg,
            commodity: t(ctx.locale, commodity.nameKey),
            status: t(ctx.locale, `ussd.lotstatus.${l.status}`),
          });
        }),
        { hasMore },
      ),
    ];
  },
  handleInput: (input, ctx) => {
    const lotIds = (ctx.data.lotIds as string[]) ?? [];
    const { pageItems, hasMore, start } = paginate(lotIds, (ctx.data.lotsPage as number) ?? 0, PER_PAGE);
    const turn = pageKeys(input, ctx, 'lotsPage', hasMore);
    if (turn === 'leave') return { next: 'home' };
    if (turn) return { next: 'lots_list' };
    const idx = parseSelection(input, pageItems.length, start);
    if (idx === null) return invalid();
    ctx.data.lotId = lotIds[idx];
    return { next: 'lot_detail' };
  },
};

/** The lot's order the farmer can act on or follow: pickup, grade, delivery, a claim, receipt (Phase 3). */
async function activeContract(lotId: string): Promise<Contract | undefined> {
  return (await listContractsForLot(lotId)).find((c) => ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'DISPUTED', 'GRADED', 'DELIVERED', 'CLAIMED', 'RECEIVED'].includes(c.state));
}

export const lotDetail: UssdScreen = {
  key: 'lot_detail',
  render: async (ctx) => {
    const lot = await getLot(String(ctx.data.lotId));
    const commodity = getCommodityById(lot.commodityId);
    const contract = await activeContract(lot.id);
    ctx.data.lotContractId = contract?.id ?? null;
    // With an order, the lines below say where it stands; the band she declared and the lot's status would only crowd them.
    const lines: I18nText[] = [
      contract
        ? { key: 'ussd.lot.order', params: { code: lot.lotCode, kg: lot.quantityKg, commodity: t(ctx.locale, commodity.nameKey) } }
        : {
            key: 'ussd.lot.detail',
            params: {
              code: lot.lotCode,
              kg: lot.quantityKg,
              commodity: t(ctx.locale, commodity.nameKey),
              band: t(ctx.locale, `band.${lot.declaredBand}`),
              status: t(ctx.locale, `ussd.lotstatus.${lot.status}`),
            },
          },
    ];
    // A line that informs but is not a choice (the grader's reason, the asking price) goes in only if the screen still fits.
    let extra: { at: number; line: I18nText } | null = null;
    if (contract?.state === 'FUNDS_HELD') {
      lines.push({ key: 'ussd.lot.pickup' });
      // Phase 2 (vision §10.2): the farmer can ask for transport by phone too —
      // the farmer-suggested delivery the buyer approves and funds (D-037).
      if (!await getJobForContract(contract.id)) lines.push({ key: 'ussd.lot.askTransport' });
    } else if (contract?.state === 'PICKUP_CONFIRMED') {
      lines.push({ key: 'ussd.lot.waitingGrade' });
    } else if (contract?.state === 'DISPUTED') {
      // Every dispute books an independent inspector, whose grade is final (the owner's rule, 2027-01-01).
      lines.push({ key: 'ussd.lot.disputedInspector' });
    } else if (contract?.state === 'GRADED' && contract.finalGrade && (await rejectWaitsUntil(contract)) !== null) {
      // A model's REJECT waits for her (the owner's rule, 2027-01-01): nothing paid yet, and until when she can ask for an inspector.
      lines.push({ key: 'ussd.grade.rejectPending', params: { time: ghanaClock((await rejectWaitsUntil(contract))!) } });
      const reasons = JSON.parse((await finishedGradings(contract.id))[0]?.reasons ?? '[]') as Array<{ observation: string }>;
      if (reasons[0]) extra = { at: lines.length, line: { key: 'ussd.grade.reason', params: { observation: clip(reasons[0].observation, REASON_CHARS) } } };
      lines.push({ key: 'ussd.grade.acceptReject' }, { key: 'ussd.grade.askInspector' });
    } else if (contract?.state === 'GRADED' && contract.finalGrade) {
      // The grade is a number she can argue with: band, payout, and the reason.
      // Phase 3: part of the money now, the rest when the buyer receives it.
      lines.push({
        key: 'ussd.grade.line',
        params: {
          band: t(ctx.locale, `band.${contract.finalGrade}`),
          advance: formatGhs(advanceFor(contract)),
          rest: formatGhs(orderTotal(contract) - advanceFor(contract)),
          // The whole sum, for the translations still worded around one figure: the English
          // line moved to "advance now, the rest on receipt", and a translation that was not
          // redone would otherwise show the farmer the bare text "{amount}" where her money is.
          amount: formatGhs(orderTotal(contract)),
        },
      });
      const grading = (await finishedGradings(contract.id))[0];
      const reasons = grading?.reasons ? (JSON.parse(grading.reasons) as Array<{ observation: string }>) : [];
      // A stand-in's "reason" is rubric text, not something seen in the photo: the screen says it is a
      // stand-in grade instead, as her text and her grade call do.
      if (grading && graderOf(grading)?.kind === 'standin') extra = { at: lines.length, line: { key: 'ussd.grade.standin' } };
      else if (reasons[0]) extra = { at: lines.length, line: { key: 'ussd.grade.reason', params: { observation: clip(reasons[0].observation, REASON_CHARS) } } };
      lines.push({ key: 'ussd.grade.agree' });
      if (await canDispute(contract)) lines.push({ key: 'ussd.grade.dispute' });
    } else if (contract?.state === 'DELIVERED') {
      lines.push({ key: 'ussd.lot.delivered' });
    } else if (contract?.state === 'RECEIVED') {
      const { landed } = await farmerPaid(contract.id);
      lines.push({ key: 'ussd.lot.received', params: { amount: formatGhs(Math.max(0, orderTotal(contract) - (contract.deductionAmount ?? 0) - landed)) } });
    } else if (contract?.state === 'CLAIMED') {
      const claim = (await listClaimsForContract(contract.id)).at(-1);
      if (claim?.status === 'awaiting_farmer') {
        lines.push(
          { key: 'ussd.lot.claim', params: { reason: t(ctx.locale, `claim.reason.${claim.reason}`), amount: formatGhs(claim.proposedDeduction) } },
          { key: 'ussd.claim.accept' },
          { key: 'ussd.claim.refuse' },
        );
      } else {
        // The sweep answers for a farmer who stayed silent; say so, as her text message does.
        lines.push({ key: claim?.farmerAnswer === 'no_answer' ? 'ussd.lot.claimNoAnswer' : 'ussd.lot.claimReview' });
      }
    } else if (lot.askingPricePerUnit) {
      extra = { at: lines.length, line: { key: 'ussd.lot.askingUnit', params: { price: formatGhs(lot.askingPricePerUnit) } } };
    } else if (lot.askingPricePerKg) {
      extra = { at: lines.length, line: { key: 'ussd.lot.asking', params: { price: formatGhs(lot.askingPricePerKg) } } };
    }
    // Where the driver is, when they are sharing it and the place they are heading for is pinned.
    // Only while the produce is on its way: from the grade on, the screen is a full page of money.
    const job = contract && ON_THE_ROAD_STATES.includes(contract.state) ? await getJobForContract(contract.id) : undefined;
    const truck = job ? await driverTracking(job) : null;
    if (truck && truck.distanceKm !== null) {
      const mins = Math.max(1, Math.round((Date.now() - truck.at) / 60_000));
      lines.push({ key: truck.towards === 'pickup' ? 'ussd.lot.driverToYou' : 'ussd.lot.driverToBuyer', params: { km: Math.max(1, Math.round(truck.distanceKm)), mins } });
    }
    // A disputed grade has its inspector asked for already: the choice comes back only if that request was cancelled.
    if (contract && ASK_INSPECTOR_STATES.includes(contract.state) && (contract.state !== 'DISPUTED' || (await canAskForInspection(contract, 'farmer')))) {
      lines.push({ key: 'ussd.lot.askInspector' });
    }
    // A listing on the market can be changed, marked sold, or taken off (Phase 1).
    if (!contract && (lot.status === 'registered' || lot.status === 'matched')) {
      lines.push({ key: 'ussd.lot.withdraw' }, { key: 'ussd.lot.editPrice' }, { key: 'ussd.lot.editQty' }, { key: 'ussd.lot.sold' }, { key: 'ussd.lot.editReady' });
    }
    lines.push({ key: 'ussd.common.back' });
    if (extra && linesThatFit(ctx.locale, lines, [extra.line]).length > 0) lines.splice(extra.at, 0, extra.line);
    return lines;
  },
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'lots_list' };
    if (!ctx.farmer) return invalid();
    const contractId = ctx.data.lotContractId as string | null;
    if (!contractId) {
      const lot = await getLot(String(ctx.data.lotId));
      if (lot.status !== 'registered' && lot.status !== 'matched') return invalid();
      if (input === '1') return { next: 'lot_withdraw_confirm' };
      if (input === '2') return { next: 'lot_edit_price' };
      if (input === '3') return { next: 'lot_edit_qty' };
      if (input === '4') return { next: 'lot_sold_confirm' };
      if (input === '5') return { next: 'lot_edit_ready' };
      return invalid();
    }
    const contract = await getContract(contractId);

    if (ASK_INSPECTOR_STATES.includes(contract.state) && input === '3') {
      try {
        const asked = await requestInspection({ contractId, by: { kind: 'farmer', id: ctx.farmer.id }, channel: 'ussd' });
        return { end: [{ key: asked.already ? 'ussd.lot.inspectorExists' : 'ussd.lot.inspectorAsked' }] };
      } catch (err) {
        if (err instanceof DomainError && err.code === 'ALREADY_INSPECTED') return { end: [{ key: 'ussd.lot.inspectorExists' }] };
        throw err;
      }
    }
    if (contract.state === 'FUNDS_HELD' && input === '1') {
      await confirmPickup(contractId, { type: 'farmer', id: ctx.farmer.id });
      return { end: [{ key: 'ussd.pickup.done' }] };
    }
    if (contract.state === 'FUNDS_HELD' && input === '2' && !await getJobForContract(contractId)) {
      try {
        await suggestTransport(contractId, ctx.farmer.id);
      } catch (err) {
        if (err instanceof DomainError && err.code === 'JOB_EXISTS') return { end: [{ key: 'ussd.lot.transportExists' }] };
        throw err;
      }
      return { end: [{ key: 'ussd.lot.transportAsked' }] };
    }
    if (contract.state === 'CLAIMED') {
      const claim = (await listClaimsForContract(contractId)).at(-1);
      if (claim?.status === 'awaiting_farmer' && (input === '1' || input === '2')) {
        const held = orderTotal(contract) - (await farmerPaid(contractId)).landed - (await farmerPaid(contractId)).pending;
        await answerClaim(claim.id, ctx.farmer.id, input === '1');
        return input === '1'
          ? { end: [{ key: 'ussd.claim.acceptedDone', params: { amount: formatGhs(Math.max(0, held - claim.proposedDeduction)) } }] }
          : { end: [{ key: 'ussd.claim.refusedDone', params: { amount: formatGhs(Math.max(0, held - claim.proposedDeduction)) } }] };
      }
    }
    if (contract.state === 'GRADED' && (await rejectWaitsUntil(contract)) !== null) {
      if (input === '1') {
        await agreeGrading(contractId, ctx.farmer.id);
        return { end: [{ key: 'ussd.grade.rejectAccepted' }] };
      }
      if (input === '2') {
        await disputeGrading(contractId, ctx.farmer.id, undefined, 'ussd');
        return { end: [{ key: 'ussd.grade.inspectorAsked' }] };
      }
      return invalid();
    }
    if (contract.state === 'GRADED') {
      if (input === '1') {
        await agreeGrading(contractId, ctx.farmer.id);
        return { end: [{ key: 'ussd.grade.agreeDone', params: { amount: formatGhs(advanceFor(contract)) } }] };
      }
      // Her dispute books an independent inspector, whose grade is final (the owner's rule, 2027-01-01).
      if (input === '2' && (await canDispute(contract))) {
        await disputeGrading(contractId, ctx.farmer.id, undefined, 'ussd');
        return { end: [{ key: 'ussd.grade.inspectorAsked' }] };
      }
    }
    return invalid();
  },
};

export const lotWithdrawConfirm: UssdScreen = {
  key: 'lot_withdraw_confirm',
  render: async (ctx) => {
    const lot = await getLot(String(ctx.data.lotId));
    return [
      {
        key: 'ussd.lot.withdrawConfirm',
        params: { code: lot.lotCode, kg: lot.remainingKg, commodity: t(ctx.locale, getCommodityById(lot.commodityId).nameKey) },
      },
      { key: 'ussd.common.confirm' },
      { key: 'ussd.common.cancel' },
    ];
  },
  handleInput: async (input, ctx) => {
    if (input === '2') return { next: 'lot_detail' };
    if (input !== '1' || !ctx.farmer) return invalid();
    const lot = await withdrawLot(String(ctx.data.lotId), ctx.farmer.id);
    return { end: [{ key: 'ussd.lot.withdrawDone', params: { code: lot.lotCode } }] };
  },
};

async function unitName(ctx: Parameters<UssdScreen['render']>[0], lotId: string): Promise<string> {
  const lot = await getLot(lotId);
  const unit = (await db.select().from(schema.units).where(eq(schema.units.id, lot.unitId)))[0];
  return unit ? t(ctx.locale, unit.nameKey) : '';
}

const updatedEnd = (code: string) => ({ end: [{ key: 'ussd.lot.updated', params: { code, days: config.LISTING_TTL_DAYS } }] });

export const lotEditPrice: UssdScreen = {
  key: 'lot_edit_price',
  render: async (ctx) => [{ key: 'ussd.lot.pricePrompt', params: { unit: await unitName(ctx, String(ctx.data.lotId)) } }],
  handleInput: async (input, ctx) => {
    if (!ctx.farmer) return invalid();
    const typed = parseGhsAmount(input);
    if (typed === null) return { error: { key: 'ussd.offer.priceInvalid' } };
    const lot = await updateLot(String(ctx.data.lotId), ctx.farmer.id, { askingPricePerUnit: typed === 0 ? null : typed }); // 0: let buyers make offers
    return updatedEnd(lot.lotCode);
  },
};

export const lotEditQty: UssdScreen = {
  key: 'lot_edit_qty',
  render: async (ctx) => [{ key: 'ussd.lot.qtyPrompt', params: { unit: await unitName(ctx, String(ctx.data.lotId)) } }],
  handleInput: async (input, ctx) => {
    if (!ctx.farmer) return invalid();
    const n = parseCount(input, { whole: false });
    if (n === null || n <= 0 || n > 100000) return { error: { key: 'ussd.sell.qtyInvalid' } };
    const lot = await updateLot(String(ctx.data.lotId), ctx.farmer.id, { units: n });
    return updatedEnd(lot.lotCode);
  },
};

export const lotSoldConfirm: UssdScreen = {
  key: 'lot_sold_confirm',
  render: async (ctx) => [
    { key: 'ussd.lot.soldConfirm', params: { code: (await getLot(String(ctx.data.lotId))).lotCode } },
    { key: 'ussd.common.confirm' },
    { key: 'ussd.common.cancel' },
  ],
  handleInput: async (input, ctx) => {
    if (input === '2') return { next: 'lot_detail' };
    if (input !== '1' || !ctx.farmer) return invalid();
    const lot = await markLotSold(String(ctx.data.lotId), ctx.farmer.id);
    return { end: [{ key: 'ussd.lot.soldDone', params: { code: lot.lotCode } }] };
  },
};

// Phase 2 (vision §5.5): "update the availability date" — the same choices as the sell flow.
const READY_CHOICES = [
  { key: 'ussd.sell.readyNow', days: 0 },
  { key: 'ussd.sell.readyTomorrow', days: 1 },
  { key: 'ussd.sell.readyWeek', days: 7 },
  { key: 'ussd.sell.readyTwoWeeks', days: 14 },
] as const;

async function readyChoices(lotId: string) {
  const forward = getCommodityById((await getLot(lotId)).commodityId).clock.allowsForward;
  return forward ? READY_CHOICES : READY_CHOICES.slice(0, 2); // a perishable is ready today or tomorrow
}

export const lotEditReady: UssdScreen = {
  key: 'lot_edit_ready',
  render: async (ctx) => [
    { key: 'ussd.sell.ready' },
    ...listLines((await readyChoices(String(ctx.data.lotId))).map((c) => t(ctx.locale, c.key)), { hasMore: false }),
  ],
  handleInput: async (input, ctx) => {
    if (input === '0') return { next: 'lot_detail' };
    if (!ctx.farmer) return invalid();
    const choices = await readyChoices(String(ctx.data.lotId));
    const idx = parseSelection(input, choices.length, 0);
    if (idx === null) return invalid();
    const lot = await updateLot(String(ctx.data.lotId), ctx.farmer.id, { readyDate: Date.now() + choices[idx]!.days * DAY_MS });
    return updatedEnd(lot.lotCode);
  },
};
