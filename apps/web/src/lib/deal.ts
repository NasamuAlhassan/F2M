import type { DealRatings, Inspection, PayInstruction, Rating, Verification } from '../api';
import { usePublicConfig, type PublicConfig } from '../components/publicConfig';
import type { Translate } from './i18n';

/**
 * One sale, seen by everyone in it (buyer, farmer, driver): the shape the deal
 * page draws: GET /api/deals/:id (dealNextStep() and the timeline live in
 * packages/core/src/domain/deals.ts).
 * All money is in pesewas.
 */
export type DealRole = 'buyer' | 'farmer' | 'driver';
export type DealActor = DealRole | 'f2m' | 'system';
export type DealChannel = 'web' | 'ussd' | 'voice' | 'sms' | null;

export type DealEventKind =
  | 'offer_made'
  | 'countered'
  | 'offer_reject'
  | 'offer_withdraw'
  | 'offer_expire'
  | 'accepted'
  | 'funds_held'
  | 'funding_failed'
  | 'transport_suggested'
  | 'transport_requested'
  | 'driver_assigned'
  | 'transport_funded'
  | 'transport_cancelled'
  | 'driver_released'
  | 'at_pickup'
  | 'loaded'
  | 'collected'
  | 'photo_added'
  | 'graded'
  | 'grade_disputed'
  | 'regraded'
  | 'advance_paid'
  | 'departed'
  | 'arrived'
  | 'delivered'
  | 'received'
  | 'auto_received'
  | 'claim_opened'
  | 'inspection_requested'
  | 'inspected'
  | 'claim_answered'
  | 'claim_resolved'
  | 'balance_paid'
  | 'driver_paid'
  | 'settled'
  | 'cancelled'
  | 'refunded'
  /** A payment that reached F2M after the order closed: owed back to the buyer (never "returned"). Buyer only. */
  | 'late_payment_owed'
  | 'notice_sent';

export interface DealEvent {
  id: string;
  at: number;
  kind: DealEventKind;
  actor: DealActor;
  channel: DealChannel;
  /** Money keys are stripped for the driver by the server. */
  data: {
    amount?: number;
    kg?: number;
    grade?: string;
    /** graded: the stand-in gave this grade (its band comes from the photo bytes, not from looking). */
    standin?: boolean;
    pricePerKg?: number;
    pricePerUnit?: number;
    units?: number;
    reason?: ClaimReason;
    note?: string;
    deduction?: number;
    finalDeduction?: number;
    answer?: 'accepted' | 'refused' | string;
    /** notice_sent: who was told, in which language, and how it went. */
    to?: DealRole;
    locale?: string;
    template?: string;
    status?: string;
    /** late_payment_owed: the late payment was for the transport fee. */
    transportFee?: boolean;
  };
}

export type ClaimReason = 'short_weight' | 'quality' | 'damaged' | 'late' | 'not_delivered' | 'other';

export interface DealClaim {
  id: string;
  reason: ClaimReason;
  note: string | null;
  proposedDeduction: number;
  status: 'awaiting_farmer' | 'accepted' | 'awaiting_review' | 'resolved';
  farmerAnswer: 'accepted' | 'refused' | null;
  answerDueAt: number | null;
  finalDeduction: number | null;
  createdAt: number;
}

export type NextAction =
  | 'answer_offer'
  | 'secure_payment'
  | 'arrange_pickup'
  | 'finding_driver'
  | 'retry_transport'
  | 'securing_transport'
  | 'go_to_pickup'
  | 'grade'
  | 'regrade'
  | 'review_grade'
  | 'deliver'
  | 'confirm_receipt'
  | 'answer_claim'
  | 'review_claim'
  | 'await_inspection'
  | 'paying_balance';

export interface DealView {
  viewer: DealRole;
  /** Independent inspections, newest first; [] for a driver. Older servers leave both out. */
  inspections?: Inspection[];
  canRequestInspection?: boolean;
  /** The driver's shared position, for the buyer and the farmer; null when not sharing. */
  tracking?: { at: number; towards: 'pickup' | 'dropoff'; distanceKm: number | null; lat?: number; lng?: number } | null;
  /** When the driver switched sharing off during this trip; for the buyer and the farmer. */
  sharingStoppedAt?: number | null;
  /** Whether this person has saved their end of the trip, which distances need; null for the driver. */
  spot?: { pinned: boolean; lat?: number | null; lng?: number | null } | null;
  deal: {
    id: string;
    state: string;
    lotId: string;
    lotCode: string;
    crop: { code: string; name: string };
    quantityKg: number;
    unit: { code: string; name: string; qty: number } | null;
    /** Null for the driver. */
    pricePerKg: number | null;
    total: number | null;
    declaredGrade: string | null;
    finalGrade: string | null;
    createdAt: number;
  };
  people: {
    farmer: { name: string; district: string | null; region: string | null; locale?: string | null; phone?: string | null; verification?: Verification | null; rating?: Rating | null };
    buyer: { name: string; company: string | null; phone?: string | null; verification?: Verification | null; rating?: Rating | null };
    driver: { name: string; vehicle: string | null; phone?: string | null; verification?: Verification | null; rating?: Rating | null } | null;
  };
  /** What this person may rate now and what they already gave (web only for now). */
  ratings?: DealRatings;
  /** Absent for the driver, who sees only their own fee. */
  money: {
    total: number;
    advance: number;
    paidToFarmer: number;
    onTheWay: number;
    stillHeld: number;
    deduction: number;
    receiptDueAt: number | null;
    deliveredAt: number | null;
    receivedAt: number | null;
    /** Buyer's view only: F2M's service fee (0 unless the pilot charges one) and what the buyer pays in all. */
    platformFee?: number | null;
    buyerPays?: number | null;
    /** Manual rail: money owed back to this buyer that F2M has not sent yet. */
    refundOwed?: number;
  /** The buyer paid F2M by hand, so money goes back by hand too. Newer servers only. */
  manualRail?: boolean;
  } | null;
  /** How the buyer pays on the manual rail while a hold is waiting; empty otherwise. */
  payInstructions?: PayInstruction[];
  transport: { jobId: string; jobCode: string; state: string; fee?: number | null } | null;
  claims: DealClaim[];
  photos?: Array<{ id: string; url: string }>;
  next: { actor: DealActor; action: NextAction; dueAt: number | null; ref?: string } | null;
  timeline: DealEvent[];
}

/** The usual path of a sale, used to show the steps still ahead. */
export const DEAL_PATH: DealEventKind[] = [
  'accepted',
  'funds_held',
  'driver_assigned',
  'at_pickup',
  'loaded',
  'graded',
  'advance_paid',
  'departed',
  'arrived',
  'received',
  'balance_paid',
];

/**
 * The job states in which a job is the driver's own work in hand. Mirrors the
 * busy subset of LIVE_JOB_STATES in packages/core/src/domain/logistics.ts
 * (everything live except REQUESTED and NO_DRIVER, which are not yet theirs).
 */
export const DRIVER_LIVE_STATES: readonly string[] = ['ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD', 'PICKED_UP', 'ARRIVED', 'DELIVERED'];

/** The driver's own taps, in order. */
export type DriverStep = 'at_pickup' | 'loaded' | 'departed' | 'arrived';

/** The button for each driver step, the same words on the board and the deal page. */
export function driverStepLabel(t: Translate, step: DriverStep): string {
  switch (step) {
    case 'at_pickup':
      return t('web.deal.drvPickupBtn', "I'm at the farm");
    case 'loaded':
      return t('web.deal.drvLoadBtn', 'Goods loaded');
    case 'departed':
      return t('web.deal.drvDepartBtn', "I'm on the road");
    case 'arrived':
      return t('web.deal.drvArriveBtn', "I've arrived");
  }
}

/** Each driver step as its endpoint: POST /api/jobs/:id/{path}. */
export const DRIVER_PATH: Record<DriverStep, string> = { at_pickup: 'at-pickup', loaded: 'pickup', departed: 'departed', arrived: 'arrived' };

/**
 * The driver's next tap, from the job's own state and the driver's own events
 * in the timeline, never from the deal's next actor: grading runs beside the
 * trip, so a loaded driver may set off while the buyer still grades.
 * A cached `loaded` event counts as PICKED_UP, so an optimistic timeline moves
 * the button on before the job's new state arrives.
 */
export function driverNext(jobState: string | null | undefined, timelineKinds: Iterable<string>): DriverStep | null {
  const done = new Set(timelineKinds);
  if (jobState === 'FUNDS_HELD' && !done.has('loaded')) return done.has('at_pickup') ? 'loaded' : 'at_pickup';
  if (jobState === 'PICKED_UP' || (jobState === 'FUNDS_HELD' && done.has('loaded'))) {
    if (done.has('arrived')) return null;
    return done.has('departed') ? 'arrived' : 'departed';
  }
  return null;
}

/**
 * Where the driver's fee is, from the job's state and the timeline:
 * - securing: the buyer's money for it is still being taken (do not load yet);
 * - held: F2M holds it until the buyer confirms;
 * - sending: released, on its way to the driver's mobile money;
 * - paid: landed;
 * - cancelled: the job ended, nothing is owed.
 */
export type DriverFee = 'securing' | 'held' | 'sending' | 'paid' | 'cancelled';

export function driverFeeState(jobState: string | null | undefined, timelineKinds: Iterable<string> = []): DriverFee {
  // The job's own state wins: an earlier, cancelled job on the same sale
  // leaves its events in the timeline.
  switch (jobState) {
    case 'PAID':
      return 'paid';
    case 'CANCELLED':
    case 'CANCELLED_REFUNDED':
      return 'cancelled';
    case 'DELIVERED':
      return 'sending';
    case 'FUNDS_HELD':
    case 'PICKED_UP':
    case 'ARRIVED':
      return 'held';
    case 'REQUESTED':
    case 'NO_DRIVER':
    case 'ASSIGNED':
    case 'FUNDING_FAILED':
      return 'securing';
  }
  const done = new Set(timelineKinds);
  if (done.has('driver_paid')) return 'paid';
  if (done.has('transport_cancelled')) return 'cancelled';
  if (done.has('transport_funded')) return 'held';
  return 'securing';
}

/** A DriverFee as the MoneyState it is drawn with. */
export const FEE_MONEY_STATE: Record<DriverFee, 'moving' | 'held' | 'paid' | 'cancelled'> = {
  securing: 'moving',
  held: 'held',
  sending: 'moving',
  paid: 'paid',
  cancelled: 'cancelled',
};

/**
 * Hours after delivery before a silent buyer's receipt confirms itself and the
 * driver is paid, as this deployment is set (GET /api/public/config
 * `receiptWindowHours`). Null while loading, or when the server does not say:
 * callers then use words without a number rather than guess. Prefer the deal's
 * own next.dueAt where one is shown.
 */
export function useReceiptWindowHours(): number | null {
  const config = usePublicConfig() as (PublicConfig & { receiptWindowHours?: unknown }) | undefined;
  const hours = config?.receiptWindowHours;
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? hours : null;
}

/**
 * The status hues (DESIGN.md D-060): each contract or job state as one of
 * orange (waiting, money held), blue (assigned, money on its way), indigo
 * (picked up, on the road), green (paid, delivered, settled), red (a problem)
 * or gray (ended). The same map StateBadge draws its chips from.
 */
export type DealTone = 'orange' | 'blue' | 'indigo' | 'green' | 'red' | 'gray';

const STATE_TONE: Record<string, DealTone> = {
  OFFERED: 'orange',
  ACCEPTED: 'blue',
  FUNDS_HELD: 'orange',
  PICKUP_CONFIRMED: 'indigo',
  GRADED: 'indigo',
  CLAIMED: 'red',
  RECEIVED: 'green',
  DISPUTED: 'red',
  SETTLED: 'green',
  DECLINED: 'gray',
  EXPIRED: 'gray',
  CANCELLED: 'red',
  CANCELLED_REFUNDED: 'gray',
  FUNDING_FAILED: 'red',
  REQUESTED: 'orange',
  NO_DRIVER: 'orange',
  ASSIGNED: 'blue',
  PICKED_UP: 'indigo',
  ARRIVED: 'indigo',
  DELIVERED: 'green',
  PAID: 'green',
};

export function dealTone(state: string): DealTone {
  return STATE_TONE[state] ?? 'gray';
}

/**
 * A 44px status tile in a tone: the hue on its own wash (4.94 to 5.49 as
 * text, so a glyph passes 3:1 easily); gray is --label-secondary-strong on
 * --fill.
 */
export const TONE_TILE: Record<DealTone, string> = {
  orange: 'bg-[var(--orange-wash)] text-[var(--orange)]',
  blue: 'bg-[var(--blue-wash)] text-[var(--blue)]',
  indigo: 'bg-[var(--indigo-wash)] text-[var(--indigo)]',
  green: 'bg-[var(--green-wash)] text-[var(--green)]',
  red: 'bg-[var(--red-wash)] text-[var(--red)]',
  gray: 'bg-[var(--fill)] text-[var(--label-secondary-strong)]',
};

/** Calling the other party: the 50px tinted circle beside a main action (deal page and dispatch board). */
export const CALL_CIRCLE_CLS =
  'inline-flex h-[50px] w-[50px] shrink-0 items-center justify-center rounded-full bg-[var(--tint-wash)] text-[var(--tint-strong)] transition-[background-color,scale] hover:bg-[var(--tint-wash-pressed)] active:bg-[var(--tint-wash-pressed)] motion-safe:active:scale-[0.95]';

/**
 * What F2M still owes this buyer on the sale. The server's figure wins. Without it, a late
 * payment counts as owed unless this sale is paid by hand, where 0 means it has been sent.
 */
export function owedToBuyer(view: Pick<DealView, 'viewer' | 'money' | 'timeline'>): { owed: boolean; amount: number; lateOnly: boolean } {
  if (view.viewer !== 'buyer') return { owed: false, amount: 0, lateOnly: false };
  const late = owedBackTotal(view.timeline);
  const unsent = view.money?.refundOwed ?? 0;
  if (unsent > 0) return { owed: true, amount: unsent, lateOnly: late.count > 0 && late.amount === unsent };
  if (view.money?.manualRail) return { owed: false, amount: 0, lateOnly: false };
  return { owed: late.count > 0, amount: late.amount, lateOnly: true };
}

/** Late payments F2M owes back to the buyer (late_payment_owed events), in pesewas. */
export function owedBackTotal(timeline: ReadonlyArray<DealEvent>): { count: number; amount: number } {
  const owed = timeline.filter((e) => e.kind === 'late_payment_owed');
  return { count: owed.length, amount: owed.reduce((sum, e) => sum + (e.data.amount ?? 0), 0) };
}

/** The hue alone (a timeline ring, the live dot). */
export const TONE_TEXT: Record<DealTone, string> = {
  orange: 'text-[var(--orange)]',
  blue: 'text-[var(--blue)]',
  indigo: 'text-[var(--indigo)]',
  green: 'text-[var(--green)]',
  red: 'text-[var(--red)]',
  gray: 'text-[var(--label-secondary-strong)]',
};

/** A vehicle class code in words, from /api/registries when it has the code: "light_truck" becomes "Light truck". */
export function vehicleName(code: string | null | undefined, classes?: ReadonlyArray<{ code: string; name: string }>): string | null {
  if (!code) return null;
  const known = classes?.find((v) => v.code === code)?.name;
  if (known) return known;
  const words = code.replace(/_/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The languages F2M speaks, by the locale codes the server sends. */
export const LANGUAGE_NAME: Record<string, string> = {
  en: 'English',
  tw: 'Twi',
  ee: 'Eʋegbe',
  dag: 'Dagbanli',
  ha: 'Hausa',
  kus: 'Kusaal',
};

/**
 * The kinds of the events that belong to the job in hand. A sale whose first
 * job was cancelled keeps that driver's steps in its timeline; a reassigned
 * driver starts again from "I'm at the farm", so only what came after the
 * latest driver_assigned (or a driver leaving) counts. With neither, every
 * event counts.
 */
export function currentJobKinds(timeline: ReadonlyArray<{ kind: string; at: number }>): string[] {
  const sorted = [...timeline].sort((a, b) => a.at - b.at);
  let from = 0;
  sorted.forEach((e, i) => {
    if (e.kind === 'driver_assigned' || e.kind === 'driver_released') from = i;
  });
  return sorted.slice(from).map((e) => e.kind);
}

/**
 * A job back in the search with its fee still held: its driver gave it back or
 * never came. The buyer has nothing more to pay. Read from the job's state and
 * its own steps since it was requested.
 */
export function feeHeldForNextDriver(jobState: string | null | undefined, timeline: ReadonlyArray<{ kind: string; at: number }>): boolean {
  if (jobState !== 'REQUESTED' && jobState !== 'NO_DRIVER') return false;
  const kinds = [...timeline].sort((a, b) => a.at - b.at).map((e) => e.kind);
  return kinds.slice(kinds.lastIndexOf('transport_requested') + 1).includes('transport_funded');
}

/** Kept here for the deal pages' imports; it lives in api.ts. */
export { cropWord } from '../api';

/** "Ama Atinga" → "Ama"; a company stays whole, and so does a demo guest's made-up name (names.ts). */
export { firstName } from './names';
