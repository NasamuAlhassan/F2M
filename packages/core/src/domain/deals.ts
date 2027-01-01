import { and, eq, inArray, or } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import {
  buyers,
  contracts,
  deliveryJobs,
  drivers,
  farmers,
  lots,
  notifications,
  offerEvents,
  offers,
  orderClaims,
  payments,
  photos,
  units,
  voiceCalls,
  type Buyer,
  type Contract,
  type DeliveryJob,
  type Driver,
  type Farmer,
  type Grading,
  type Inspection,
  type Lot,
  type OrderClaim,
  type Unit,
} from '../db/schema';
import { t } from '../i18n';
import { finishedGradings, finishedGradingsFor } from './gradingFlow';
import { inspectionAhead, inspectionAheadFrom, openInspection, openInspectionsFor } from './inspectionHold';
import { inspectionsForContract, canAskForInspection } from './inspections';
import { getJobForContract, getJobsForContracts } from './logistics';
import { notFound } from './errors';
import { getCommodityById, getRegion } from './registries';
import { advanceFor, buyerPays, claimForParty, farmerPaid, farmerPaidFor, orderTotal, stillHeldFrom } from './settlement';
import { paidByHand, paidByHandFor, refundOwedOn, refundsOwedOn, manualPayInstructions } from './paymentFlow';
import { reputationMap, reputationOf, ratingsForDeal } from './ratings';
import { verificationMap, verificationOf } from './verification';
import { getTrace, type TraceEvent } from './trace';
import { mediaUrl } from '../storage/index';
import { driverTracking, ownSpot, TRACKED_STATES } from './tracking';

/**
 * One page per sale — "the deal" — for its buyer, farmer and driver alike
 * (the owner's request, with the UI session): where the sale stands, whose
 * move it is next, the money in one place, and every step on one timeline,
 * including what F2M sent the farmer by SMS and call. The same next step is
 * meant for the web, USSD and voice, so it is worked out here, once.
 */

export type DealRole = 'buyer' | 'farmer' | 'driver';
export type DealChannel = 'web' | 'ussd' | 'voice' | 'sms' | null;

export interface NextStep {
  /** Whose move it is. 'f2m' is F2M's reviewer; 'system' is F2M's machinery (payments, grading). */
  actor: DealRole | 'f2m' | 'system';
  action:
    | 'answer_offer'
    | 'secure_payment'
    | 'arrange_pickup'
    | 'finding_driver'
    | 'retry_transport'
    | 'securing_transport'
    | 'go_to_pickup'
    | 'grade'
    | 'review_grade'
    | 'deliver'
    | 'confirm_receipt'
    | 'answer_claim'
    | 'review_claim'
    | 'await_inspection'
    | 'paying_balance';
  dueAt: number | null;
  ref?: string;
}

export interface TimelineItem {
  id: string;
  at: number;
  kind: string;
  actor: DealRole | 'f2m' | 'system';
  channel: DealChannel;
  data: Record<string, unknown>;
}

/** Which party of this deal a login is, or null (the deal is then not theirs to see). */
export async function dealRoleOf(contract: Contract, login: { kind: string; sub: string }): Promise<DealRole | null> {
  return roleFrom(contract, login, login.kind === 'driver' ? await getJobForContract(contract.id) : undefined);
}

/** dealRoleOf, from the order's newest job (getJobForContract): a driver is a party only through it. */
function roleFrom(contract: Contract, login: { kind: string; sub: string }, job: DeliveryJob | undefined): DealRole | null {
  if (login.kind === 'buyer' && contract.buyerId === login.sub) return 'buyer';
  if (login.kind === 'farmer' && contract.farmerId === login.sub) return 'farmer';
  if (login.kind === 'driver' && job?.driverId === login.sub) return 'driver';
  return null;
}

const LIVE_JOB: DeliveryJob['state'][] = ['REQUESTED', 'NO_DRIVER', 'ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD', 'PICKED_UP', 'ARRIVED', 'DELIVERED', 'PAID'];

/** What the next step depends on besides the order itself. Each is read only for the states that need it. */
interface NextStepFacts {
  /** The order's newest job (getJobForContract). */
  job: DeliveryJob | undefined;
  /** PICKUP_CONFIRMED and DISPUTED: inspectionAhead. */
  ahead?: (Inspection & { until: number }) | undefined;
  /** DISPUTED: the open inspection (openInspection), due or overdue. */
  open?: Inspection | undefined;
  /** GRADED: the newest finished grading (finishedGradings). */
  lastGrading?: Grading | undefined;
  /** CLAIMED: the order's latest claim. */
  claim?: OrderClaim | undefined;
}

/** Whose move it is, and what — the same answer for every screen and channel. */
export async function dealNextStep(contract: Contract): Promise<NextStep | null> {
  const job = await getJobForContract(contract.id);
  return nextStepFrom(contract, {
    job,
    ahead: contract.state === 'PICKUP_CONFIRMED' || contract.state === 'DISPUTED' ? await inspectionAhead(contract) : undefined,
    open: contract.state === 'DISPUTED' ? await openInspection(contract.id) : undefined,
    lastGrading: contract.state === 'GRADED' ? (await finishedGradings(contract.id))[0] : undefined,
    claim: contract.state === 'CLAIMED' ? await latestClaim(contract.id) : undefined,
  });
}

/**
 * dealNextStep for many orders, by order id: a fixed number of queries however many there are.
 * `jobs`: each order's newest job (getJobsForContracts), when the caller has read them already.
 */
export async function dealNextSteps(list: Contract[], opts: { jobs?: Map<string, DeliveryJob>; now?: number } = {}): Promise<Map<string, NextStep | null>> {
  const now = opts.now ?? Date.now();
  const idsIn = (states: Contract['state'][]) => list.filter((c) => states.includes(c.state)).map((c) => c.id);
  const [jobs, open, graded, claimed] = await Promise.all([
    opts.jobs ?? getJobsForContracts(list.map((c) => c.id)),
    openInspectionsFor(idsIn(['PICKUP_CONFIRMED', 'DISPUTED'])),
    finishedGradingsFor(idsIn(['GRADED'])),
    latestClaimsFor(idsIn(['CLAIMED'])),
  ]);
  return new Map(list.map((c) => [
    c.id,
    nextStepFrom(c, { job: jobs.get(c.id), ahead: inspectionAheadFrom(c, open.get(c.id), now), open: open.get(c.id), lastGrading: graded.get(c.id)?.[0], claim: claimed.get(c.id) }),
  ]));
}

function nextStepFrom(contract: Contract, { job, ahead, open, lastGrading, claim }: NextStepFacts): NextStep | null {
  const liveJob = job && LIVE_JOB.includes(job.state) ? job : undefined;
  switch (contract.state) {
    case 'OFFERED':
      return { actor: 'farmer', action: 'answer_offer', dueAt: null }; // a pre-Phase-1 offer, still answerable
    case 'ACCEPTED':
    case 'FUNDING_FAILED':
      return { actor: 'buyer', action: 'secure_payment', dueAt: null };
    case 'FUNDS_HELD': {
      if (!liveJob) return { actor: 'buyer', action: 'arrange_pickup', dueAt: null };
      if (liveJob.state === 'REQUESTED') return { actor: 'system', action: 'finding_driver', dueAt: null, ref: liveJob.id };
      if (liveJob.state === 'NO_DRIVER') return { actor: 'buyer', action: 'retry_transport', dueAt: null, ref: liveJob.id };
      if (liveJob.state === 'ASSIGNED' || liveJob.state === 'FUNDING_FAILED') return { actor: 'system', action: 'securing_transport', dueAt: null, ref: liveJob.id };
      return { actor: 'driver', action: 'go_to_pickup', dueAt: null, ref: liveJob.id };
    }
    case 'PICKUP_CONFIRMED':
    case 'DISPUTED': {
      if (ahead) return { actor: 'f2m', action: 'await_inspection', dueAt: ahead.until, ref: ahead.id };
      // A disputed grade waits for its inspector, however late: no model grades it again (D-070).
      if (contract.state === 'DISPUTED') return { actor: 'f2m', action: 'await_inspection', dueAt: open?.dueAt ?? null, ref: open?.id };
      return { actor: 'buyer', action: 'grade', dueAt: null }; // pickup photos, then the AI grade
    }
    case 'GRADED': {
      // An inspector's grade is final, so there is nothing for the farmer to review.
      const final = lastGrading?.provider === 'inspector';
      const window = !final && contract.gradedAt ? contract.gradedAt + config.DISPUTE_WINDOW_MINUTES * 60_000 : null;
      if (window && Date.now() < window) return { actor: 'farmer', action: 'review_grade', dueAt: window };
      if (liveJob && (liveJob.state === 'PICKED_UP' || liveJob.state === 'FUNDS_HELD')) return { actor: 'driver', action: 'deliver', dueAt: null, ref: liveJob.id };
      return { actor: 'system', action: 'deliver', dueAt: null };
    }
    case 'DELIVERED':
      return { actor: 'buyer', action: 'confirm_receipt', dueAt: contract.receiptDueAt };
    case 'CLAIMED': {
      if (claim?.status === 'awaiting_farmer') return { actor: 'farmer', action: 'answer_claim', dueAt: claim.answerDueAt, ref: claim.id };
      return { actor: 'f2m', action: 'review_claim', dueAt: null, ref: claim?.id };
    }
    case 'RECEIVED':
      return { actor: 'system', action: 'paying_balance', dueAt: null };
    default:
      return null; // settled, cancelled, refunded, declined, expired: nothing left to do
  }
}

async function latestClaim(contractId: string): Promise<OrderClaim | undefined> {
  return (await db.select().from(orderClaims).where(eq(orderClaims.contractId, contractId))).at(-1);
}

/** latestClaim for many orders in one query, by order id. */
async function latestClaimsFor(contractIds: string[]): Promise<Map<string, OrderClaim>> {
  const out = new Map<string, OrderClaim>();
  if (contractIds.length === 0) return out;
  for (const claim of await db.select().from(orderClaims).where(inArray(orderClaims.contractId, [...new Set(contractIds)]))) out.set(claim.contractId, claim);
  return out;
}

const CHANNEL: Record<string, DealChannel> = { web: 'web', ussd: 'ussd', ivr: 'voice', system: null };

// Lot-trace events that belong to one deal, as timeline kinds.
const CONTRACT_KINDS: Record<string, string> = {
  CONTRACT_ACCEPTED: 'accepted',
  FUNDS_HELD: 'funds_held',
  FUNDING_FAILED: 'funding_failed',
  PICKUP_CONFIRMED: 'collected',
  PHOTO_ADDED: 'photo_added',
  GRADED: 'graded',
  DISPUTE_OPENED: 'grade_disputed',
  DISPUTE_RESOLVED: 'regraded',
  DELIVERED: 'delivered',
  RECEIPT_CONFIRMED: 'received',
  CLAIM_RAISED: 'claim_opened',
  INSPECTION_REQUESTED: 'inspection_requested',
  INSPECTED: 'inspected',
  REFUNDED: 'refunded',
  CANCELLED: 'cancelled',
  SETTLED: 'settled',
};
const JOB_KINDS: Record<string, string> = {
  TRANSPORT_SUGGESTED: 'transport_suggested',
  TRANSPORT_REQUESTED: 'transport_requested',
  DRIVER_ASSIGNED: 'driver_assigned',
  TRANSPORT_FUNDED: 'transport_funded',
  DRIVER_AT_PICKUP: 'at_pickup',
  IN_TRANSIT: 'loaded',
  DRIVER_DEPARTED: 'departed',
  DRIVER_ARRIVED: 'arrived',
  DRIVER_RELEASED: 'driver_released',
  TRANSPORT_CANCELLED: 'transport_cancelled',
};

// The listing's own steps: every buyer with an order on the lot may see them.
const LOT_LEVEL_EVENTS = new Set(['LOT_REGISTERED', 'LOT_UPDATED', 'LOT_WITHDRAWN', 'LOT_SOLD', 'LOT_EXPIRED']);
// Payload keys that name the order an event is about.
const ORDER_REFS = ['contractId', 'jobId', 'paymentId', 'claimId', 'photoId', 'offerId'] as const;

/**
 * A lot's history as the buyer of these orders may see it. A lot can be sold in parts, so its
 * history also holds other buyers' orders, their money and their claims: keep only the listing's
 * own steps and the events that name one of these orders, its transport, payments, claims, photos
 * or negotiation (as the deal timeline's `ofThisDeal` does). An event that names no order is left out.
 */
export async function orderTrace(lotId: string, contractIds: string[]): Promise<TraceEvent[]> {
  const ids = new Set<string>(contractIds);
  if (contractIds.length > 0) {
    const rows = [
      ...(await db.select({ id: deliveryJobs.id }).from(deliveryJobs).where(inArray(deliveryJobs.contractId, contractIds))),
      ...(await db.select({ id: payments.id }).from(payments).where(inArray(payments.contractId, contractIds))),
      ...(await db.select({ id: orderClaims.id }).from(orderClaims).where(inArray(orderClaims.contractId, contractIds))),
      ...(await db.select({ id: photos.id }).from(photos).where(inArray(photos.contractId, contractIds))),
      ...(await db.select({ id: offers.id }).from(offers).where(inArray(offers.contractId, contractIds))),
    ];
    for (const row of rows) ids.add(row.id);
  }
  return (await getTrace(lotId)).filter((ev) => {
    const p = ev.payload ?? {};
    if (LOT_LEVEL_EVENTS.has(ev.type) || (ev.type === 'PHOTO_ADDED' && p.stage === 'listing')) return true;
    return ORDER_REFS.some((k) => typeof p[k] === 'string' && ids.has(p[k] as string));
  });
}

/** What each role may see in a timeline item's data: the driver never sees prices or the haggle. */
const MONEY_KEYS =['amount', 'pricePerUnit', 'total', 'finalAmount', 'deduction', 'proposedDeduction', 'finalDeduction', 'refunded', 'paidToFarmer'];

async function timeline(contract: Contract, job: DeliveryJob | undefined, viewer: DealRole): Promise<TimelineItem[]> {
  const items: TimelineItem[] = [];
  const add = (item: TimelineItem) => items.push(item);

  // The negotiation that made the deal (buyer and farmer only: it is their business).
  const thread = (await db.select().from(offers).where(eq(offers.contractId, contract.id)))[0];
  if (thread && viewer !== 'driver') {
    for (const e of (await db.select().from(offerEvents).where(eq(offerEvents.offerId, thread.id)))) {
      if (e.action === 'accept' || e.action === 'agree') continue; // the order's own "accepted" step says it
      add({
        id: e.id,
        at: e.createdAt,
        kind: e.action === 'counter' ? 'countered' : e.action === 'bid' ? 'offer_made' : `offer_${e.action}`,
        actor: e.by,
        channel: CHANNEL[e.channel] ?? null,
        data: { units: e.units, pricePerUnit: e.pricePerUnit, ...(e.units && e.pricePerUnit ? { total: Math.round(e.units * e.pricePerUnit) } : {}) },
      });
    }
  }

  // The order's and the transport's steps, from the lot's history.
  for (const ev of await getTrace(contract.lotId)) {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    const ofThisDeal = p.contractId === contract.id || (job && p.jobId === job.id);
    if (!ofThisDeal) continue;
    // A payment that arrived with no order to pay for is owed back, not returned: nothing has
    // been sent to the buyer yet, and the order itself may be alive and well. Its own kind, so
    // no screen says "your money was returned". It is between the buyer and F2M: the farmer
    // and the driver do not see the buyer's payments.
    const lateHold = ev.type === 'REFUNDED' && p.reason === 'hold_after_close';
    if (lateHold && viewer !== 'buyer') continue;
    const kind = lateHold ? 'late_payment_owed' : (CONTRACT_KINDS[ev.type] ?? JOB_KINDS[ev.type]);
    if (!kind) continue;
    if (viewer === 'driver' && (kind === 'inspection_requested' || kind === 'inspected')) continue; // between buyer and farmer
    // A driver who never came did nothing: F2M took the job back.
    const actor: TimelineItem['actor'] = (p.driverActor || p.driverId) && p.reason !== 'no_show' ? 'driver' : (ev.actorType as TimelineItem['actor']);
    add({
      id: ev.id,
      at: ev.createdAt,
      kind: kind === 'received' && p.auto ? 'auto_received' : kind,
      actor,
      channel: null,
      data: {
        ...(p.grade || p.gradeBand ? { grade: p.grade ?? p.gradeBand } : {}),
        // The stand-in grader's band comes from the photo bytes, not from looking: say so, never "checked from photos".
        ...(kind === 'graded' && p.provider === 'mock' ? { standin: true } : {}),
        ...(p.reason ? { reason: p.reason } : {}),
        ...(p.deduction !== undefined ? { deduction: p.deduction } : {}),
        ...(p.finalAmount !== undefined ? { amount: p.finalAmount } : {}),
        // The buyer's figure includes F2M's fee; the farmer's is the price of the goods.
        ...(kind === 'funds_held' ? { amount: viewer === 'buyer' ? p.amount : contract.holdAmount } : {}),
        ...(p.refunded !== undefined ? { refunded: p.refunded } : {}),
        ...(lateHold && p.amount !== undefined ? { amount: p.amount, ...(p.jobId ? { transportFee: true } : {}) } : {}),
      },
    });
  }

  // Money that landed.
  for (const pay of (await db.select().from(payments).where(and(eq(payments.contractId, contract.id), eq(payments.status, 'successful'))))) {
    if (pay.direction !== 'disbursement') continue;
    const kind = pay.jobId ? 'driver_paid' : pay.kind === 'advance' ? 'advance_paid' : 'balance_paid';
    if (viewer === 'driver' && kind !== 'driver_paid') continue;
    add({ id: pay.id, at: pay.updatedAt, kind, actor: 'system', channel: null, data: { amount: pay.amount } });
  }

  // Claims: opened is in the trace; the answer and F2M's decision come from the claim itself.
  for (const claim of (await db.select().from(orderClaims).where(eq(orderClaims.contractId, contract.id)))) {
    if (claim.answeredAt) {
      add({ id: `${claim.id}:answer`, at: claim.answeredAt, kind: 'claim_answered', actor: claim.farmerAnswer === 'no_answer' ? 'system' : 'farmer', channel: null, data: { answer: claim.farmerAnswer } });
    }
    if (claim.status === 'resolved' && claim.reviewedAt) {
      add({ id: `${claim.id}:resolve`, at: claim.reviewedAt, kind: 'claim_resolved', actor: 'f2m', channel: null, data: { finalDeduction: claim.finalDeduction, note: claim.reviewNote } });
    }
  }

  // What F2M told the farmer, so the buyer knows they were reached, in their own language.
  if (viewer !== 'driver') {
    const farmer = (await db.select().from(farmers).where(eq(farmers.id, contract.farmerId)))[0];
    if (farmer) {
      for (const n of (await db.select().from(notifications).where(and(eq(notifications.contractId, contract.id), eq(notifications.phone, farmer.phone))))) {
        add({ id: n.id, at: n.createdAt, kind: 'notice_sent', actor: 'system', channel: 'sms', data: { to: 'farmer', template: n.templateKey, locale: farmer.locale, status: n.status } });
      }
      const callFilter = thread ? or(eq(voiceCalls.contractId, contract.id), eq(voiceCalls.offerId, thread.id)) : eq(voiceCalls.contractId, contract.id);
      for (const c of (await db.select().from(voiceCalls).where(and(eq(voiceCalls.phone, farmer.phone), callFilter!)))) {
        add({ id: c.id, at: c.createdAt, kind: 'notice_sent', actor: 'system', channel: 'voice', data: { to: 'farmer', flow: c.flow, locale: c.locale, status: c.status } });
      }
    }
  }

  return items
    // The driver sees no money except their own fee being paid.
    .map((i) => (viewer === 'driver' && i.kind !== 'driver_paid' ? { ...i, data: Object.fromEntries(Object.entries(i.data).filter(([k]) => !MONEY_KEYS.includes(k))) } : i))
    .sort((a, b) => a.at - b.at);
}

/** The two sides see each other's phone number only while a paid-for order is live. */
export function phonesVisible(state: string): boolean {
  return !['OFFERED', 'ACCEPTED', 'FUNDING_FAILED', 'SETTLED', 'CANCELLED', 'CANCELLED_REFUNDED', 'DECLINED', 'EXPIRED'].includes(state);
}

/**
 * The deal as one party sees it. The driver sees no prices, money or
 * negotiation; nobody sees anyone's MoMo number; phone numbers show only
 * while the deal is live (paid for and not yet closed), and the driver's only
 * while the job is.
 */
export async function getDealView(contractId: string, viewer: DealRole) {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) throw notFound('deal');
  const lot = (await db.select().from(lots).where(eq(lots.id, contract.lotId)))[0]!;
  const unit = (await db.select().from(units).where(eq(units.id, lot.unitId)))[0];
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, contract.farmerId)))[0];
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, contract.buyerId)))[0];
  const job = await getJobForContract(contract.id);
  const driver = job?.driverId ? (await db.select().from(drivers).where(eq(drivers.id, job.driverId)))[0] : undefined;
  const standing = await standingsOf({ farmer: farmer ? [farmer.id] : [], buyer: buyer ? [buyer.id] : [], driver: driver ? [driver.id] : [] });
  const isDriver = viewer === 'driver';
  const viewerId = viewer === 'buyer' ? contract.buyerId : viewer === 'farmer' ? contract.farmerId : (job?.driverId ?? '');

  return {
    viewer,
    deal: dealCard(contract, lot, unit, viewer),
    people: dealPeople(contract, viewer, { farmer, buyer, driver, job }, standing),
    money: isDriver
      ? null
      : dealMoney(contract, viewer, {
          paid: await farmerPaid(contract.id),
          manualRail: await paidByHand(contract.id),
          refundOwed: viewer === 'buyer' ? await refundOwedOn(contract) : 0,
        }),
    // The buyer's to-do on the pilot rail (PAYMENT_PROVIDER=manual): where to send the MoMo payment.
    payInstructions: viewer === 'buyer' ? await manualPayInstructions(contract.id) : [],
    transport: job
      ? { jobId: job.id, jobCode: job.jobCode, state: job.state, ...(isDriver || viewer === 'buyer' ? { fee: job.quoteAmount } : {}) }
      : null,
    // Where the driver is, if they are sharing it: for the two waiting on the truck, not for the driver.
    tracking: job && !isDriver ? await driverTracking(job) : null,
    sharingStoppedAt: job && !isDriver && TRACKED_STATES.includes(job.state) ? job.driverStoppedAt : null,
    // The viewer's own end of the trip, once pinned. Never the other side's: the farm's point is finer than its landmark.
    spot: isDriver ? null : await ownSpot(contract.id, viewer as 'buyer' | 'farmer'),
    claims: isDriver ? [] : (await db.select().from(orderClaims).where(eq(orderClaims.contractId, contract.id))).map(claimForParty),
    photos: (await db.select({ id: photos.id, path: photos.path }).from(photos).where(eq(photos.contractId, contract.id))).map((p) => ({ id: p.id, url: mediaUrl(p.path) })),
    // What this person has rated here, and who they can still rate (only once the produce is received).
    ratings: await ratingsForDeal(contract.id, { kind: viewer, id: viewerId }),
    // Independent inspections, newest first (buyer and farmer only).
    inspections: isDriver ? [] : await inspectionsForContract(contract.id),
    canRequestInspection: !isDriver && (await canAskForInspection(contract, viewer as 'buyer' | 'farmer')),
    next: await dealNextStep(contract),
    timeline: await timeline(contract, job, viewer),
  };
}

type Standing = Awaited<ReturnType<typeof verificationOf>>;
type Reputation = Awaited<ReturnType<typeof reputationOf>>;
type StandingOf = (kind: 'farmer' | 'buyer' | 'driver', id: string) => { verification: Standing; rating: Reputation };

/** Each person's verification and rating: two queries per kind of person, however many there are (none for an empty kind). */
async function standingsOf(ids: Record<'farmer' | 'buyer' | 'driver', string[]>): Promise<StandingOf> {
  const kinds = ['farmer', 'buyer', 'driver'] as const;
  const maps = await Promise.all(kinds.map(async (kind) => [kind, await verificationMap(kind, ids[kind]), await reputationMap(kind, ids[kind])] as const));
  const byKind = new Map(maps.map(([kind, verification, rating]) => [kind, { verification, rating }]));
  return (kind, id) => ({ verification: byKind.get(kind)!.verification.get(id)!, rating: byKind.get(kind)!.rating.get(id)! });
}

/** The deal's own line: what is sold, how much, and (not for the driver) for what. */
function dealCard(contract: Contract, lot: Lot, unit: Unit | undefined, viewer: DealRole) {
  const commodity = getCommodityById(contract.commodityId);
  const total = orderTotal(contract) || contract.holdAmount;
  const isDriver = viewer === 'driver';
  return {
    id: contract.id,
    state: contract.state,
    lotId: lot.id,
    lotCode: lot.lotCode,
    crop: { code: commodity.code, name: t('en', commodity.nameKey) },
    quantityKg: contract.quantityKg,
    unit: unit ? { code: unit.code, name: t('en', unit.nameKey), qty: Math.round((contract.quantityKg / unit.kgPerUnit) * 100) / 100 } : null,
    pricePerKg: isDriver ? null : Math.round(total / contract.quantityKg),
    total: isDriver ? null : total,
    declaredGrade: lot.declaredBand,
    finalGrade: contract.finalGrade,
    createdAt: contract.createdAt,
  };
}

/**
 * The three people on a deal. Phone numbers show only while the deal is live (paid for and not
 * yet closed), and the driver's only while the job is; nobody is shown their own.
 */
function dealPeople(
  contract: Contract,
  viewer: DealRole,
  { farmer, buyer, driver, job }: { farmer?: Farmer; buyer?: Buyer; driver?: Driver; job?: DeliveryJob },
  standing: StandingOf,
) {
  const phonesLive = phonesVisible(contract.state);
  const jobLive = Boolean(job && ['ASSIGNED', 'FUNDS_HELD', 'PICKED_UP', 'ARRIVED'].includes(job.state));
  const isDriver = viewer === 'driver';
  return {
    farmer: farmer
      ? {
          name: farmer.name,
          verification: standing('farmer', farmer.id).verification,
          rating: standing('farmer', farmer.id).rating,
          district: farmer.district,
          region: t('en', getRegion(farmer.regionCode).nameKey),
          locale: farmer.locale,
          phone: viewer !== 'farmer' && (phonesLive || (isDriver && jobLive)) ? farmer.phone : null,
        }
      : null,
    buyer: buyer
      ? { name: buyer.name, company: buyer.company, verification: standing('buyer', buyer.id).verification, rating: standing('buyer', buyer.id).rating, phone: viewer !== 'buyer' && (phonesLive || (isDriver && jobLive)) ? buyer.phone : null }
      : null,
    driver: driver
      ? { name: driver.name, verification: standing('driver', driver.id).verification, rating: standing('driver', driver.id).rating, vehicle: driver.vehicleClassCode, phone: viewer !== 'driver' && jobLive ? driver.phone : null }
      : null,
  };
}

/** The money on a deal, for its buyer or farmer (the driver sees none of it). */
function dealMoney(
  contract: Contract,
  viewer: DealRole,
  { paid, manualRail, refundOwed }: { paid: { landed: number; pending: number }; manualRail: boolean; refundOwed: number },
) {
  return {
    total: orderTotal(contract) || contract.holdAmount,
    platformFee: viewer === 'buyer' ? contract.platformFee : 0,
    buyerPays: viewer === 'buyer' ? buyerPays(contract) : null,
    // Pilot rail: whether money here moves by hand, and what is owed back to the buyer but not yet sent.
    manualRail,
    refundOwed,
    advance: advanceFor(contract),
    paidToFarmer: paid.landed,
    onTheWay: paid.pending,
    stillHeld: stillHeldFrom(contract, paid),
    deduction: contract.deductionAmount ?? 0,
    receiptDueAt: contract.receiptDueAt,
    deliveredAt: contract.deliveredAt,
    receivedAt: contract.receivedAt,
  };
}

/**
 * The "my sales" list: for each deal a login is a party to (listDealsFor), the same deal line,
 * viewer, next step, people and money as its deal page (getDealView), in a fixed number of
 * queries however many deals there are. The deal page's timeline, photos and claims are left out.
 */
export async function listDealSummaries(login: { kind: string; sub: string }) {
  const ids = await listDealsFor(login);
  if (ids.length === 0) return [];
  const unique = [...new Set(ids)];
  const contractRows = await db.select().from(contracts).where(inArray(contracts.id, unique));
  const contractById = new Map(contractRows.map((c) => [c.id, c]));
  const lotIds = [...new Set(contractRows.map((c) => c.lotId))];
  const jobs = await getJobsForContracts(unique);
  const [lotRows, farmerRows, buyerRows, nextSteps, paid, byHand] = await Promise.all([
    db.select().from(lots).where(inArray(lots.id, lotIds)),
    db.select().from(farmers).where(inArray(farmers.id, [...new Set(contractRows.map((c) => c.farmerId))])),
    db.select().from(buyers).where(inArray(buyers.id, [...new Set(contractRows.map((c) => c.buyerId))])),
    dealNextSteps(contractRows, { jobs }),
    farmerPaidFor(unique),
    paidByHandFor(unique),
  ]);
  const lotById = new Map(lotRows.map((l) => [l.id, l]));
  const unitIds = [...new Set(lotRows.map((l) => l.unitId))];
  const driverIds = [...new Set([...jobs.values()].flatMap((j) => (j.driverId ? [j.driverId] : [])))];
  const [unitRows, driverRows] = await Promise.all([
    unitIds.length ? db.select().from(units).where(inArray(units.id, unitIds)) : [],
    driverIds.length ? db.select().from(drivers).where(inArray(drivers.id, driverIds)) : [],
  ]);
  const unitById = new Map(unitRows.map((u) => [u.id, u]));
  const farmerById = new Map(farmerRows.map((f) => [f.id, f]));
  const buyerById = new Map(buyerRows.map((b) => [b.id, b]));
  const driverById = new Map(driverRows.map((d) => [d.id, d]));
  const standing = await standingsOf({ farmer: farmerRows.map((f) => f.id), buyer: buyerRows.map((b) => b.id), driver: driverRows.map((d) => d.id) });

  // Each deal's role, as dealRoleOf gives it. Only a buyer is shown what is owed back to them.
  const roles = ids.map((id) => {
    const contract = contractById.get(id);
    if (!contract) throw notFound('deal');
    return { contract, viewer: roleFrom(contract, login, jobs.get(id))! };
  });
  const refundOwed = await refundsOwedOn(roles.filter((r) => r.viewer === 'buyer').map((r) => r.contract), byHand);

  return roles.map(({ contract, viewer }) => {
    const lot = lotById.get(contract.lotId)!;
    const job = jobs.get(contract.id);
    return {
      ...dealCard(contract, lot, unitById.get(lot.unitId), viewer),
      viewer,
      next: nextSteps.get(contract.id) ?? null,
      people: dealPeople(
        contract,
        viewer,
        { farmer: farmerById.get(contract.farmerId), buyer: buyerById.get(contract.buyerId), driver: job?.driverId ? driverById.get(job.driverId) : undefined, job },
        standing,
      ),
      money:
        viewer === 'driver'
          ? null
          : dealMoney(contract, viewer, { paid: paid.get(contract.id)!, manualRail: byHand.has(contract.id), refundOwed: viewer === 'buyer' ? refundOwed.get(contract.id)! : 0 }),
    };
  });
}

/** Every deal a login is a party to, newest first — for the "my sales" lists. */
export async function listDealsFor(login: { kind: string; sub: string }): Promise<string[]> {
  if (login.kind === 'buyer') return (await db.select({ id: contracts.id }).from(contracts).where(eq(contracts.buyerId, login.sub))).map((r) => r.id).reverse();
  if (login.kind === 'farmer') return (await db.select({ id: contracts.id }).from(contracts).where(eq(contracts.farmerId, login.sub))).map((r) => r.id).reverse();
  if (login.kind === 'driver') {
    return (await db
          .select({ id: deliveryJobs.contractId })
          .from(deliveryJobs)
          .where(and(eq(deliveryJobs.driverId, login.sub), inArray(deliveryJobs.state, LIVE_JOB))))
      .map((r) => r.id)
      .reverse();
  }
  return [];
}
