import type { FLAG_CATEGORIES, FLAG_SEVERITIES, FLAG_SUBJECT_KINDS } from '../../db/schema';
import type { I18nText } from '../../i18n';
import { formatGhs } from '../types';
import { MODIFIED_Z_CUTOFF, median, modifiedZ, quantile, round2, wilsonLower } from './stats';

/**
 * The risk rules (docs/plans/intelligence.md, section 7; docs/research/intelligence-risk.md, section 6).
 *
 * Each rule is a PURE function over a facts object: it returns a candidate flag, or null. It reads no database and
 * writes nothing; `facts.ts` gathers the facts, `engine.ts` stores the candidates. A candidate is a question for a
 * person: it carries the rule's own evidence floor (`minimumEvidence`) next to what was found, and the harmless
 * explanations it looked for, each marked present, absent or unknown. Where a harmless explanation is clearly present
 * the rule says nothing at all.
 *
 * Every number below is a JUDGMENT: a proposal from the research note with no data behind it, to be tuned in shadow
 * mode on the practice server before anyone relies on it.
 */

// ── Numbers that are judgment (all to be tuned in shadow mode) ──────────────

/** Informal units (a heap, a basket, an olonka) differ from town to town: every tolerance widens by this factor. Judgment, to be tuned in shadow mode. */
export const INFORMAL_WIDEN = 1.5;

/** R1. Judgment, to be tuned in shadow mode: at least this many other live price reports, from at least this many people, none older than this many days. */
export const R1_MIN_OBS = 8;
export const R1_MIN_REPORTERS = 3;
export const R1_MAX_POOL_AGE_DAYS = 45;
/** R1. Judgment, to be tuned in shadow mode: at least this many times above, or below, the usual price (before widening for informal units)... */
export const R1_MIN_RATIO = 2.5;
/** ...and the log-price MAD is never taken as smaller than this, so a pool of near-identical prices cannot make a small gap an outlier. */
export const R1_MAD_FLOOR = 0.05;

/** R2. Judgment, to be tuned in shadow mode: more than this many times the farmer's biggest earlier lot of the crop, from at least this many earlier lots... */
export const R2_MIN_PRIOR_LOTS = 3;
export const R2_FACTOR = 5;
/** ...and above the platform's 95th percentile for the crop, which needs at least this many lots on the platform. */
export const R2_MIN_PLATFORM_LOTS = 20;
export const R2_PLATFORM_QUANTILE = 0.95;

/** R3. Judgment, to be tuned in shadow mode: two lots of one crop by one farmer, within this fraction of each other in size and this many hours apart. */
export const R3_QTY_TOLERANCE = 0.1;
export const R3_WINDOW_HOURS = 24;
/** R3. Judgment, to be tuned in shadow mode: a second lot made within this many minutes of the first, with no offers on either, reads as a retry on a poor line. */
export const R3_RETRY_MINUTES = 10;

/** R4. Judgment, to be tuned in shadow mode: orders may add up to this much over the lot (unit rounding) before it is raised. */
export const R4_ROUNDING = 0.01;

/** R5. Judgment, to be tuned in shadow mode: window in days; committed orders needed; failures needed; failures in the last RECENT days; Wilson floor; margin over the platform's own rate. */
export const R5_WINDOW_DAYS = 90;
export const R5_MIN_ORDERS = 5;
export const R5_MIN_FAILURES = 3;
export const R5_RECENT_DAYS = 30;
export const R5_RECENT_FAILURES = 2;
export const R5_MIN_WILSON = 0.25;
export const R5_PLATFORM_MARGIN = 0.15;
/** With fewer platform orders than this in the window there is no baseline worth comparing to: the simple floor stands and confidence is 'low'. */
export const R5_PLATFORM_MIN_ORDERS = 30;

/** R6. Judgment, to be tuned in shadow mode: same shape as R5, on a buyer's accepted orders that were never paid for. */
export const R6_WINDOW_DAYS = 90;
export const R6_MIN_ORDERS = 4;
export const R6_MIN_FAILURES = 3;
export const R6_MIN_WILSON = 0.25;
export const R6_MIN_FUNDING_ATTEMPTS = 2;
/** R6. Judgment, to be tuned in shadow mode: this many farmers waiting on unpaid accepted orders at once raises the flag to urgent. */
export const R6_URGENT_WAITING_FARMERS = 3;

/** R7. Judgment, to be tuned in shadow mode: a buyer younger than this, unverified and with no funded order, bidding this many times the usual price on lots of this many different farmers. */
export const R7_MAX_ACCOUNT_AGE_DAYS = 14;
export const R7_MIN_RATIO = 1.8;
export const R7_MIN_FARMERS = 3;

/** R9. Judgment, to be tuned in shadow mode: of the latest graded orders (at least MIN, looking at most WINDOW back), this many came out at least this many bands below the declared one. */
export const R9_WINDOW_ORDERS = 5;
export const R9_MIN_ORDERS = 4;
export const R9_MIN_DOWNGRADES = 3;
export const R9_MIN_BANDS_BELOW = 2;
/** R9. Judgment, to be tuned in shadow mode: a grade below this confidence says little, and a mock grader's grades say nothing about a farmer. */
export const R9_MIN_CONFIDENCE = 0.6;

/** R10 (shared payout number). Judgment, to be tuned in shadow mode: at least this many farmer accounts on one mobile-money number. */
export const R10_MIN_ACCOUNTS = 3;

/** R11. Judgment, to be tuned in shadow mode: a deal this many times from the usual price, between a pair with this many deals in this many days, in a pool of at least this many reports. */
export const R11_DEAL_RATIO = 2;
export const R11_PAIR_MIN_DEALS = 3;
export const R11_PAIR_DAYS = 60;
export const R11_MIN_POOL = 8;
/** R11. Judgment, to be tuned in shadow mode: one person behind more than this share of a crop's recent price weight, with at least this many reports from them in this many days. */
export const R11_CONCENTRATION_SHARE = 0.4;
export const R11_CONCENTRATION_MIN_OBS = 5;
export const R11_CONCENTRATION_DAYS = 14;

/** R12. Judgment, to be tuned in shadow mode: this many different people reporting the same account, inside this many days. */
export const R12_MIN_REPORTERS = 2;
export const R12_WINDOW_DAYS = 30;

/** R14. Judgment, to be tuned in shadow mode: an account younger than this many days that lists at least this many lots inside 24 hours. */
export const R14_MAX_ACCOUNT_AGE_DAYS = 7;
export const R14_MIN_LOTS = 6;

/** R15. Judgment, to be tuned in shadow mode: this many calls that did not connect, over at least this many different days, while an order is live. */
export const R15_MIN_FAILED_CALLS = 3;
export const R15_MIN_DAYS = 2;
export const R15_LOOKBACK_DAYS = 14;

/**
 * Platform-wide failure spikes (system flags). Judgment, to be tuned in shadow mode. When more than `share` of the
 * last `hours` of events in a family failed, at least `minTotal` of them, one 'system' flag is raised and the
 * per-person rules that read that family say nothing: the cause is the platform, not the people.
 */
export const SPIKES = {
  funding: { minTotal: 10, share: 0.3, hours: 6 }, // buyer payment holds that failed
  grading: { minTotal: 10, share: 0.4, hours: 7 * 24 }, // graded orders that came out below what was declared
  delivery: { minTotal: 10, share: 0.5, hours: 14 * 24 }, // funded orders whose pickup never happened
  voice: { minTotal: 10, share: 0.5, hours: 24 }, // outbound calls that did not connect
} as const;
export type SpikeFamily = keyof typeof SPIKES;

/** How long an unconfirmed flag stays before it is closed by the clock (Act 843 s.26: data must be up to date). Not a judgment about people: a legal reading, to be confirmed by a lawyer. */
export const FLAG_EXPIRY_DAYS = 30;
/** Judgment: a flag a reviewer dismissed is not raised again for this long unless the evidence doubles. */
export const DISMISSED_COOLDOWN_DAYS = 60;
/** Judgment: a flag the clock closed is not raised again for this long unless the evidence doubles (it would be the same unread flag again). */
export const EXPIRED_COOLDOWN_DAYS = 30;
/** Judgment: how long closed flags are kept before they are deleted. Confirmed flags stay long enough for the person to ask what was held about them (Act 843 s.24(4)); a dismissed or expired one has no such use. To be set by the owner and a lawyer. */
export const EXPIRED_RETENTION_DAYS = 60;
export const DISMISSED_RETENTION_DAYS = 90;
export const CONFIRMED_RETENTION_DAYS = 730;

// ── Types ────────────────────────────────────────────────────────────────────

export type FlagCategory = (typeof FLAG_CATEGORIES)[number];
export type FlagSeverity = (typeof FLAG_SEVERITIES)[number];
export type FlagSubjectKind = (typeof FLAG_SUBJECT_KINDS)[number];

export const RULE_IDS = [
  'R1_price_far',
  'R2_quantity_unusual',
  'R3_duplicate_listing',
  'R4_double_committed',
  'R5_farmer_failures',
  'R6_buyer_failures',
  'R7_new_buyer_high_bids',
  'R9_grade_below_declared',
  'R10_shared_number',
  'R11_price_signal',
  'R12_two_reports',
  'R14_new_account_burst',
  'R15_unreachable',
  'S1_failure_spike',
] as const;
export type RuleId = (typeof RULE_IDS)[number];

/** Rules left out on purpose: R8 (claim patterns) and R16 (group representative anomalies) are not built; R13 (payout number changed) has no change log to read. */
export const RULES_NOT_BUILT = ['R8', 'R13', 'R16'] as const;

/** Which failure family, when it spikes, silences a per-person rule. */
export const RULE_FAMILY: Partial<Record<RuleId, SpikeFamily>> = {
  R5_farmer_failures: 'delivery',
  R6_buyer_failures: 'funding',
  R9_grade_below_declared: 'grading',
  R15_unreachable: 'voice',
};

export type ExplanationState = 'present' | 'absent' | 'unknown';
export interface Explanation {
  key: string;
  state: ExplanationState;
}

export interface FlagCandidate {
  rule: RuleId;
  category: FlagCategory;
  severity: FlagSeverity;
  subjectKind: FlagSubjectKind;
  subjectId: string;
  /** A catalogue key with counts as parameters. Never a baked string, never a name or a number a person could be reached by. */
  sentence: I18nText;
  /** Ids and counts only. */
  evidence: Record<string, unknown>;
  /** What the rule needs before it speaks. */
  minimumEvidence: Record<string, unknown>;
  /** What was found against that. `count` is the size of the evidence, for the "doubles" test on a dismissed flag. */
  found: Record<string, unknown> & { count: number };
  harmless: Explanation[];
  /** Pesewas. */
  moneyAtStake: number | null;
  suggestedActions: string[];
  /** One flag per rule, subject and episode. The engine adds an episode suffix when an earlier flag was closed. */
  dedupeKey: string;
}

// ── Small helpers ────────────────────────────────────────────────────────────

const widen = (x: number, informal: boolean): number => (informal ? x * INFORMAL_WIDEN : x);
const explain = (key: string, state: ExplanationState): Explanation => ({ key, state });
const present = (list: Explanation[], key: string): boolean => list.some((e) => e.key === key && e.state === 'present');

/** A short, stable, non-cryptographic hash (FNV-1a, 32 bit) of ids, so a key can name a group without listing it. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** Band rank for grades: A, B, C, then REJECT. Anything else is not a grade. */
const BAND_RANK: Record<string, number> = { A: 3, B: 2, C: 1, REJECT: 0 };
export const bandRank = (band: string | null | undefined): number | null => (band && band in BAND_RANK ? BAND_RANK[band]! : null);

// ── R1 price far from market ─────────────────────────────────────────────────

export interface PriceFarFacts {
  lotId: string;
  commodityCode: string;
  /** Pesewas per kg, from the per-unit price over kgPerUnit. */
  askPerKg: number;
  informalUnit: boolean;
  /** Pesewas per kg of other people's recent live reports for this crop and place (not this lot's own, not sample data). */
  pool: number[];
  /** How many different people the pool came from, and how old its newest report is. */
  poolReporters: number;
  poolNewestDays: number;
  poolScope: 'region' | 'national';
  /** True when the price would sit inside the usual range under another unit of the same crop (per bag typed as per crate). */
  unitSlip: boolean;
}

/**
 * Is this asking price an outlier against what others report? Median and MAD of log price per kg; needs a strong
 * pool (not sample data, not thin), a modified z above 3.5 AND a ratio of at least 2.5 either way (3.75 on an informal
 * unit). A likely unit slip is not flagged. A low ask goes to the "needs help" list: the farmer may be underselling.
 */
export function r1PriceFar(f: PriceFarFacts): FlagCandidate | null {
  const needed = { reports: R1_MIN_OBS, people: R1_MIN_REPORTERS, newestDays: R1_MAX_POOL_AGE_DAYS, modifiedZ: MODIFIED_Z_CUTOFF, ratio: widen(R1_MIN_RATIO, f.informalUnit) };
  if (f.pool.length < R1_MIN_OBS || f.poolReporters < R1_MIN_REPORTERS || f.poolNewestDays > R1_MAX_POOL_AGE_DAYS) return null;
  if (!(f.askPerKg > 0)) return null;
  const logs = f.pool.map((p) => Math.log(p));
  const z = modifiedZ(Math.log(f.askPerKg), logs, R1_MAD_FLOOR);
  const usual = Math.exp(median(logs));
  const ratio = f.askPerKg / usual;
  const limit = widen(R1_MIN_RATIO, f.informalUnit);
  const high = ratio >= limit;
  const low = ratio <= 1 / limit;
  if (!(Math.abs(z) > MODIFIED_Z_CUTOFF) || !(high || low)) return null;
  const harmless = [
    explain('unit_slip', f.unitSlip ? 'present' : 'absent'),
    explain('market_moved', 'unknown'),
    explain('quality_premium', 'unknown'),
    explain('confirmed_at_prompt', 'unknown'),
    explain('thin_region', f.poolScope === 'national' ? 'present' : 'absent'),
  ];
  if (present(harmless, 'unit_slip')) return null;
  const times = round2(high ? ratio : 1 / ratio);
  return {
    rule: 'R1_price_far',
    category: low ? 'help' : 'trust',
    severity: 'info',
    subjectKind: 'lot',
    subjectId: f.lotId,
    sentence: {
      key: low ? 'risk.sentence.R1_low' : 'risk.sentence.R1_high',
      params: { times, low: formatGhs(Math.round(quantile(f.pool, 0.25))), high: formatGhs(Math.round(quantile(f.pool, 0.75))) },
    },
    evidence: { lotId: f.lotId, reports: f.pool.length, people: f.poolReporters, scope: f.poolScope },
    minimumEvidence: needed,
    found: { count: 1, reports: f.pool.length, people: f.poolReporters, newestDays: round2(f.poolNewestDays), modifiedZ: round2(z), ratio: times, direction: low ? 'below' : 'above' },
    harmless,
    moneyAtStake: null,
    suggestedActions: low ? ['risk.action.call_person', 'risk.action.nothing_needed'] : ['risk.action.nothing_needed', 'risk.action.call_person'],
    dedupeKey: `R1:lot:${f.lotId}`,
  };
}

// ── R2 quantity unusual for this farmer ──────────────────────────────────────

export interface QuantityFacts {
  lotId: string;
  quantityKg: number;
  informalUnit: boolean;
  /** The farmer's earlier lots of this crop: how many, and the biggest in kg. */
  priorLots: number;
  priorMaxKg: number;
  /** All lots of this crop on the platform: how many, and their 95th percentile in kg. */
  platformLots: number;
  platformP95Kg: number;
  hasOffers: boolean;
  hasFundedOrder: boolean;
  /** An active member of a farmer group, or one who put a group together: such a farmer lists for neighbours. */
  groupMember: boolean;
  /** Ready more than two weeks after it was listed: a forward listing is bigger than a lot in the shed. */
  forwardListing: boolean;
}

/** Much more than this farmer's own history (needs three earlier lots of the crop) and than most lots of the crop on F2M. */
export function r2QuantityUnusual(f: QuantityFacts): FlagCandidate | null {
  const factor = widen(R2_FACTOR, f.informalUnit);
  const needed = { priorLots: R2_MIN_PRIOR_LOTS, platformLots: R2_MIN_PLATFORM_LOTS, timesBiggestBefore: factor, aboveQuantile: R2_PLATFORM_QUANTILE };
  if (f.priorLots < R2_MIN_PRIOR_LOTS || f.platformLots < R2_MIN_PLATFORM_LOTS) return null;
  if (!(f.priorMaxKg > 0) || !(f.quantityKg > factor * f.priorMaxKg) || !(f.quantityKg > f.platformP95Kg)) return null;
  const harmless = [
    explain('group_listing', f.groupMember ? 'present' : 'absent'),
    explain('forward_listing', f.forwardListing ? 'present' : 'absent'),
    explain('good_season', 'unknown'),
    explain('unit_size', f.informalUnit ? 'unknown' : 'absent'),
  ];
  if (present(harmless, 'group_listing')) return null;
  const times = round2(f.quantityKg / f.priorMaxKg);
  return {
    rule: 'R2_quantity_unusual',
    category: 'trust',
    severity: f.hasOffers || f.hasFundedOrder ? 'review' : 'info',
    subjectKind: 'lot',
    subjectId: f.lotId,
    sentence: { key: 'risk.sentence.R2', params: { times, priorMaxKg: Math.round(f.priorMaxKg) } },
    evidence: { lotId: f.lotId, priorLots: f.priorLots, platformLots: f.platformLots },
    minimumEvidence: needed,
    found: { count: 1, quantityKg: Math.round(f.quantityKg), priorMaxKg: Math.round(f.priorMaxKg), timesBiggestBefore: times, platformP95Kg: Math.round(f.platformP95Kg), priorLots: f.priorLots, platformLots: f.platformLots },
    harmless,
    moneyAtStake: null,
    suggestedActions: ['risk.action.call_person', 'risk.action.check_group'],
    dedupeKey: `R2:lot:${f.lotId}`,
  };
}

// ── R3 possible duplicate listing ────────────────────────────────────────────

export interface LotLite {
  id: string;
  quantityKg: number;
  createdAt: number;
  community: string | null;
  clientKey: string | null;
  /** Open negotiations on the lot, and whether an order on it has been paid for. */
  openOffers: number;
  hasOrder: boolean;
  funded: boolean;
}

export interface DuplicateFacts {
  /** The earlier lot, then the later one: same farmer, same crop, same region, both still on the market (the gatherer's job). */
  first: LotLite;
  second: LotLite;
}

/** Two open lots of one crop by one farmer, almost the same size, made within a day of each other. May be one lot listed twice. */
export function r3DuplicateListing(f: DuplicateFacts): FlagCandidate | null {
  const { first, second } = f;
  const needed = { lots: 2, withinFraction: R3_QTY_TOLERANCE, withinHours: R3_WINDOW_HOURS };
  const bigger = Math.max(first.quantityKg, second.quantityKg);
  if (!(bigger > 0)) return null;
  const sizeGap = Math.abs(first.quantityKg - second.quantityKg) / bigger;
  const gapMs = Math.abs(second.createdAt - first.createdAt);
  if (sizeGap > R3_QTY_TOLERANCE || gapMs > R3_WINDOW_HOURS * HOUR) return null;

  const sameRequest = first.clientKey !== null && first.clientKey === second.clientKey;
  const differentPlaces = first.community !== null && second.community !== null && first.community.trim().toLowerCase() !== second.community.trim().toLowerCase();
  const anyOffers = first.openOffers + second.openOffers > 0 || first.hasOrder || second.hasOrder;
  const quickRetry = gapMs <= R3_RETRY_MINUTES * 60_000 && !anyOffers;
  const harmless = [
    explain('same_request', sameRequest ? 'present' : 'absent'),
    explain('different_place', differentPlaces ? 'present' : 'absent'),
    explain('quick_retry', quickRetry ? 'present' : 'absent'),
    explain('two_batches', 'unknown'),
  ];
  if (present(harmless, 'same_request') || present(harmless, 'different_place') || present(harmless, 'quick_retry')) return null;

  const bothCommitted = first.hasOrder && second.hasOrder;
  const severity: FlagSeverity = first.funded && second.funded ? 'urgent' : bothCommitted || (first.openOffers > 0 && second.openOffers > 0) ? 'review' : 'info';
  return {
    rule: 'R3_duplicate_listing',
    category: 'help', // the likeliest cause is a retry on a poor line; the action is to ask, and to help
    severity,
    subjectKind: 'lot',
    subjectId: second.id,
    sentence: { key: 'risk.sentence.R3', params: { hours: round2(gapMs / HOUR), sizeGapPercent: Math.round(sizeGap * 100) } },
    evidence: { lotIds: [first.id, second.id], openOffers: [first.openOffers, second.openOffers] },
    minimumEvidence: needed,
    found: { count: 2, lots: 2, hoursApart: round2(gapMs / HOUR), sizeGapPercent: Math.round(sizeGap * 100) },
    harmless,
    moneyAtStake: null,
    suggestedActions: ['risk.action.call_person', 'risk.action.ask_withdraw_one'],
    dedupeKey: `R3:${first.id}:${second.id}`,
  };
}

// ── R4 same produce committed twice ──────────────────────────────────────────

export interface DoubleCommitFacts {
  lotId: string;
  listedKg: number;
  /** Orders that took stock from the lot and are still standing or finished (not refused, lapsed or cancelled). */
  orders: Array<{ id: string; quantityKg: number; funded: boolean; holdAmount: number }>;
}

/**
 * Orders on one lot add up to more than the lot holds. A hard signal and probably a fault in the system rather than
 * a person, so it is a 'system' flag about the lot, urgent because money may be held, and names no one.
 */
export function r4DoubleCommitted(f: DoubleCommitFacts): FlagCandidate | null {
  const needed = { orders: 2, overListedByMoreThan: R4_ROUNDING };
  if (f.orders.length < 2) return null;
  const orderedKg = f.orders.reduce((sum, o) => sum + o.quantityKg, 0);
  if (!(orderedKg > f.listedKg * (1 + R4_ROUNDING) + 1e-6)) return null;
  const funded = f.orders.filter((o) => o.funded);
  return {
    rule: 'R4_double_committed',
    category: 'system',
    severity: 'urgent',
    subjectKind: 'lot',
    subjectId: f.lotId,
    sentence: { key: 'risk.sentence.R4', params: { orderedKg: Math.round(orderedKg), listedKg: Math.round(f.listedKg), orders: f.orders.length } },
    evidence: { lotId: f.lotId, contractIds: f.orders.map((o) => o.id) },
    minimumEvidence: needed,
    found: { count: f.orders.length, orders: f.orders.length, orderedKg: Math.round(orderedKg), listedKg: Math.round(f.listedKg) },
    harmless: [explain('unit_rounding', 'absent'), explain('combined_order_unwinding', 'unknown')],
    moneyAtStake: funded.reduce((sum, o) => sum + o.holdAmount, 0) || null,
    suggestedActions: ['risk.action.check_orders', 'risk.action.tell_engineering'],
    dedupeKey: `R4:lot:${f.lotId}`,
  };
}

// ── R5 repeated farmer-side failure after a buyer committed ──────────────────

export interface FarmerFailureFacts {
  farmerId: string;
  /** Orders the buyer paid for (a hold was placed) inside the window. */
  paidOrders: number;
  /** Orders in the window that ended because the pickup never happened, with what is known about each. */
  missed: Array<{
    contractId: string;
    endedAt: number;
    endedBy: 'farmer' | 'buyer' | 'driver' | 'system' | 'staff' | null;
    /** A driver was assigned to the delivery: the carrier may be the reason. */
    carrierInvolved: boolean;
    /** The farmer reported a problem with delivery or cancellation on this order before it ended. */
    caseFiledByFarmer: boolean;
  }>;
  /** The platform's own numbers for the same window: orders paid for, and orders that ended on a missed pickup. */
  platformPaid: number;
  platformMissed: number;
  /** The seller's phone did not connect on several days (the R15 condition): an explanation, not a verdict. */
  unreachable: boolean;
  /** Another account uses the same payout number. */
  sharedNumber: boolean;
  /** Money held for this farmer's live paid orders, pesewas. */
  liveHeld: number;
  now: number;
}

/** Repeated hand-over failures after the buyer paid. Needs the order's end to be recorded (contracts.endedBy). */
export function r5FarmerFailures(f: FarmerFailureFacts): FlagCandidate | null {
  const needed = { orders: R5_MIN_ORDERS, failures: R5_MIN_FAILURES, wilsonLower: R5_MIN_WILSON, failuresInLastDays: `${R5_RECENT_FAILURES} in ${R5_RECENT_DAYS}`, aboveOthersByPoints: R5_PLATFORM_MARGIN * 100 };
  // An order that another party ended, or that a driver or a filed problem may explain, is not counted against the farmer.
  const counted = f.missed.filter((m) => (m.endedBy === 'system' || m.endedBy === 'farmer') && !m.carrierInvolved && !m.caseFiledByFarmer);
  const carrier = f.missed.filter((m) => m.carrierInvolved).length;
  const n = f.paidOrders;
  const k = counted.length;
  if (n < R5_MIN_ORDERS || k < R5_MIN_FAILURES) return null;
  const lower = wilsonLower(k, n);
  if (lower < R5_MIN_WILSON) return null;
  const recent = counted.filter((m) => f.now - m.endedAt <= R5_RECENT_DAYS * DAY).length;
  if (recent < R5_RECENT_FAILURES) return null;
  // Against the platform's own rate, once the platform has enough orders for that to mean anything.
  const baseline = f.platformPaid >= R5_PLATFORM_MIN_ORDERS;
  const platformRate = f.platformPaid > 0 ? f.platformMissed / f.platformPaid : 0;
  if (baseline && k / n < platformRate + R5_PLATFORM_MARGIN) return null;
  const harmless = [
    explain('carrier_fault', carrier > 0 ? 'present' : 'absent'), // those orders were left out of the count
    explain('unreachable', f.unreachable ? 'present' : 'absent'),
    explain('shared_number', f.sharedNumber ? 'present' : 'absent'),
    explain('poor_road_or_harvest', 'unknown'),
  ];
  return {
    rule: 'R5_farmer_failures',
    category: 'trust',
    severity: 'review',
    subjectKind: 'farmer',
    subjectId: f.farmerId,
    sentence: { key: 'risk.sentence.R5', params: { orders: n, failures: k, recent, days: R5_RECENT_DAYS } },
    evidence: { farmerId: f.farmerId, contractIds: counted.map((m) => m.contractId), carrierOrders: carrier },
    minimumEvidence: needed,
    found: { count: k, orders: n, failures: k, wilsonLower: round2(lower), failuresInLastDays: recent, platformRate: baseline ? round2(platformRate) : null, confidence: baseline ? 'medium' : 'low' },
    harmless,
    moneyAtStake: f.liveHeld || null,
    suggestedActions: ['risk.action.call_person', 'risk.action.offer_help', 'risk.action.check_related'],
    dedupeKey: `R5:farmer:${f.farmerId}`,
  };
}

// ── R6 repeated buyer-side failure ───────────────────────────────────────────

export interface BuyerFailureFacts {
  buyerId: string;
  /** Orders the farmer accepted inside the window. */
  acceptedOrders: number;
  /** Of those, orders cancelled because the payment never came in (two tries or more). */
  unpaid: Array<{ contractId: string; endedAt: number; attempts: number }>;
  /** Farmers waiting right now on this buyer's accepted but unpaid orders, and the money those orders are for. */
  waitingFarmers: number;
  waitingAmount: number;
  /** Share of the platform's payment holds that failed in the last hours (an outage looks like this). */
  platformFailureShare: number;
}

/** Orders accepted by the farmer and then never paid for, again and again. */
export function r6BuyerFailures(f: BuyerFailureFacts): FlagCandidate | null {
  const needed = { orders: R6_MIN_ORDERS, failures: R6_MIN_FAILURES, wilsonLower: R6_MIN_WILSON, paymentTries: R6_MIN_FUNDING_ATTEMPTS };
  const failed = f.unpaid.filter((u) => u.attempts >= R6_MIN_FUNDING_ATTEMPTS);
  const n = f.acceptedOrders;
  const k = failed.length;
  if (n < R6_MIN_ORDERS || k < R6_MIN_FAILURES) return null;
  const lower = wilsonLower(k, n);
  if (lower < R6_MIN_WILSON) return null;
  const outage = f.platformFailureShare > SPIKES.funding.share;
  if (outage) return null;
  const harmless = [explain('payment_outage', 'absent'), explain('insufficient_balance', 'unknown'), explain('approval_step', 'unknown')];
  return {
    rule: 'R6_buyer_failures',
    category: 'trust',
    severity: f.waitingFarmers >= R6_URGENT_WAITING_FARMERS ? 'urgent' : 'review',
    subjectKind: 'buyer',
    subjectId: f.buyerId,
    sentence: { key: 'risk.sentence.R6', params: { orders: n, unpaid: k } },
    evidence: { buyerId: f.buyerId, contractIds: failed.map((u) => u.contractId), waitingFarmers: f.waitingFarmers },
    minimumEvidence: needed,
    found: { count: k, orders: n, unpaid: k, wilsonLower: round2(lower), waitingFarmers: f.waitingFarmers },
    harmless,
    moneyAtStake: f.waitingAmount || null,
    suggestedActions: ['risk.action.call_person', 'risk.action.check_payment_name', 'risk.action.tell_waiting_farmers'],
    dedupeKey: `R6:buyer:${f.buyerId}`,
  };
}

// ── R7 new buyer bidding far above market ────────────────────────────────────

export interface NewBuyerFacts {
  buyerId: string;
  accountAgeDays: number;
  /** Latest standing from the verification record; a buyer with no row is 'unverified'. */
  level: 'unverified' | 'partly' | 'verified';
  fundedOrders: number;
  /** The buyer's bids against crops with a solid price pool: price over the usual price, and whose lot. */
  bids: Array<{ lotId: string; farmerId: string; ratio: number; informalUnit: boolean; unitSlip: boolean }>;
}

/** A new, unchecked buyer offering far more than the going price to several farmers before any order has been paid. */
export function r7NewBuyerHighBids(f: NewBuyerFacts): FlagCandidate | null {
  const needed = { accountAgeDaysUnder: R7_MAX_ACCOUNT_AGE_DAYS, level: 'unverified', farmers: R7_MIN_FARMERS, timesUsual: R7_MIN_RATIO, fundedOrders: 0 };
  if (f.accountAgeDays >= R7_MAX_ACCOUNT_AGE_DAYS || f.level !== 'unverified' || f.fundedOrders > 0) return null;
  const high = f.bids.filter((b) => !b.unitSlip && b.ratio >= widen(R7_MIN_RATIO, b.informalUnit));
  const farmersReached = new Set(high.map((b) => b.farmerId));
  const lotsReached = new Set(high.map((b) => b.lotId));
  if (farmersReached.size < R7_MIN_FARMERS || lotsReached.size < R7_MIN_FARMERS) return null;
  const times = round2(median(high.map((b) => b.ratio)));
  return {
    rule: 'R7_new_buyer_high_bids',
    category: 'trust',
    severity: 'review',
    subjectKind: 'buyer',
    subjectId: f.buyerId,
    sentence: { key: 'risk.sentence.R7', params: { times, farmers: farmersReached.size } },
    evidence: { buyerId: f.buyerId, lotIds: [...lotsReached] },
    minimumEvidence: needed,
    found: { count: farmersReached.size, farmers: farmersReached.size, lots: lotsReached.size, medianTimesUsual: times, accountAgeDays: round2(f.accountAgeDays) },
    harmless: [explain('unit_slip', 'absent'), explain('festival_or_scarcity', 'unknown'), explain('deliberately_generous', 'unknown')],
    moneyAtStake: null,
    suggestedActions: ['risk.action.check_payment_name', 'risk.action.call_person'],
    dedupeKey: `R7:buyer:${f.buyerId}`,
  };
}

// ── R9 grade far below declared, repeatedly ──────────────────────────────────

export interface GradedOrder {
  contractId: string;
  gradedAt: number;
  declaredBand: string;
  finalGrade: string | null;
  qualityDeclared: boolean;
  provider: 'hf' | 'mock' | 'inspector';
  confidence: number | null;
  disputed: boolean;
}

export interface GradeFacts {
  farmerId: string;
  /** The farmer's graded orders, any order; the rule keeps the newest R9_WINDOW_ORDERS that can be trusted. */
  orders: GradedOrder[];
}

/** Several orders in a row graded two bands or more below what the farmer said. Goes to an inspection, never to a standing. */
export function r9GradeBelowDeclared(f: GradeFacts): FlagCandidate | null {
  const needed = { orders: R9_MIN_ORDERS, downgrades: R9_MIN_DOWNGRADES, bandsBelow: R9_MIN_BANDS_BELOW, minConfidence: R9_MIN_CONFIDENCE };
  // A band the farmer was never asked for says nothing; neither does a mock grade, or one the grader itself doubted.
  const usable = f.orders
    .filter((o) => o.qualityDeclared && o.provider !== 'mock' && (o.confidence === null || o.confidence >= R9_MIN_CONFIDENCE) && bandRank(o.declaredBand) !== null && bandRank(o.finalGrade) !== null)
    .sort((a, b) => b.gradedAt - a.gradedAt)
    .slice(0, R9_WINDOW_ORDERS);
  const n = usable.length;
  const down = usable.filter((o) => bandRank(o.declaredBand)! - bandRank(o.finalGrade)! >= R9_MIN_BANDS_BELOW);
  if (n < R9_MIN_ORDERS || down.length < R9_MIN_DOWNGRADES) return null;
  const inspector = usable.some((o) => o.provider === 'inspector' && down.includes(o));
  const harmless = [
    explain('grader_unsure', 'absent'),
    explain('photo_quality', 'unknown'),
    explain('perishable_in_transit', 'unknown'),
    explain('grader_downgrading_everyone', 'absent'),
    explain('inspector_agreed', inspector ? 'present' : 'absent'),
  ];
  return {
    rule: 'R9_grade_below_declared',
    category: 'help', // it goes to an inspection: poor light and weak uploads lower grades for the farmers least able to appeal
    severity: down.some((o) => o.disputed) ? 'review' : 'info',
    subjectKind: 'farmer',
    subjectId: f.farmerId,
    sentence: { key: 'risk.sentence.R9', params: { orders: n, below: down.length } },
    evidence: { farmerId: f.farmerId, contractIds: down.map((o) => o.contractId) },
    minimumEvidence: needed,
    found: { count: down.length, orders: n, downgrades: down.length },
    harmless,
    moneyAtStake: null,
    suggestedActions: ['risk.action.offer_inspection', 'risk.action.check_photos'],
    dedupeKey: `R9:farmer:${f.farmerId}`,
  };
}

// ── R10 shared or self-dealing number ────────────────────────────────────────

export interface SharedNumberFacts {
  /** Farmer accounts that all use one payout number (the number itself is not carried: only who). */
  farmerIds: string[];
  /** All of them belong to one group, or all are in one district: a cooperative paying through one agent. */
  sameGroup: boolean;
  sameDistrict: boolean;
}

/** Many farmer accounts on one mobile-money number, outside any one group or district. Information only. */
export function r10SharedNumber(f: SharedNumberFacts): FlagCandidate | null {
  const needed = { accounts: R10_MIN_ACCOUNTS };
  if (f.farmerIds.length < R10_MIN_ACCOUNTS) return null;
  const harmless = [explain('same_group', f.sameGroup ? 'present' : 'absent'), explain('same_district', f.sameDistrict ? 'present' : 'absent'), explain('village_agent_or_family', 'unknown')];
  if (present(harmless, 'same_group') || present(harmless, 'same_district')) return null;
  const ids = [...f.farmerIds].sort();
  return {
    rule: 'R10_shared_number',
    category: 'trust',
    severity: 'info',
    subjectKind: 'farmer',
    subjectId: ids[0]!,
    sentence: { key: 'risk.sentence.R10_shared', params: { accounts: ids.length } },
    evidence: { farmerIds: ids },
    minimumEvidence: needed,
    found: { count: ids.length, accounts: ids.length },
    harmless,
    moneyAtStake: null,
    suggestedActions: ['risk.action.ask_relationship'],
    dedupeKey: `R10A:${shortHash(ids.join('|'))}`,
  };
}

export interface SelfDealFacts {
  contractId: string;
  farmerId: string;
  buyerId: string;
  /** Which of the two sides' numbers match: the login phone, the payout number, or both. Never the numbers themselves. */
  match: Array<'phone' | 'payout'>;
  /** Money is held or in flight on the order. */
  moneyInFlight: boolean;
  amount: number;
}

/** The seller and the buyer of one order share a phone or payout number. A hard signal when money moved. */
export function r10SelfDealing(f: SelfDealFacts): FlagCandidate | null {
  if (f.match.length === 0) return null;
  return {
    rule: 'R10_shared_number',
    category: 'trust',
    severity: f.moneyInFlight ? 'urgent' : 'review',
    subjectKind: 'contract',
    subjectId: f.contractId,
    sentence: { key: 'risk.sentence.R10_pair', params: { sharedBoth: f.match.length === 2 ? 1 : 0 } },
    evidence: { contractId: f.contractId, farmerId: f.farmerId, buyerId: f.buyerId, shared: f.match },
    minimumEvidence: { orders: 1, sharedNumbers: 1 },
    found: { count: 1, orders: 1, shared: f.match.length },
    harmless: [explain('family_or_agent', 'unknown'), explain('one_person_two_roles', 'unknown')],
    moneyAtStake: f.moneyInFlight ? f.amount || null : null,
    suggestedActions: ['risk.action.ask_relationship', 'risk.action.check_related'],
    dedupeKey: `R10B:contract:${f.contractId}`,
  };
}

// ── R11 manipulated price signal ─────────────────────────────────────────────

export interface PairDealFacts {
  contractId: string;
  buyerId: string;
  farmerId: string;
  dealPerKg: number;
  /** The usual price from the crop's other live reports, and how many there are. */
  usualPerKg: number;
  poolCount: number;
  /** Deals between this same buyer and farmer inside R11_PAIR_DAYS, this one included. */
  pairDeals: number;
  /** The two accounts share a phone: such a deal already counts for nothing on the board (priceBoard.isWashTrade), so it is left to R10. */
  washTrade: boolean;
}

/** A deal far from the usual price, between a pair who have dealt three or more times lately. */
export function r11PairDeal(f: PairDealFacts): FlagCandidate | null {
  const needed = { deals: R11_PAIR_MIN_DEALS, withinDays: R11_PAIR_DAYS, timesUsual: R11_DEAL_RATIO, poolReports: R11_MIN_POOL };
  if (f.washTrade) return null;
  if (f.pairDeals < R11_PAIR_MIN_DEALS || f.poolCount < R11_MIN_POOL || !(f.usualPerKg > 0) || !(f.dealPerKg > 0)) return null;
  const ratio = f.dealPerKg / f.usualPerKg;
  if (!(ratio >= R11_DEAL_RATIO || ratio <= 1 / R11_DEAL_RATIO)) return null;
  const times = round2(ratio >= 1 ? ratio : 1 / ratio);
  return {
    rule: 'R11_price_signal',
    category: 'trust',
    severity: 'review',
    subjectKind: 'contract',
    subjectId: f.contractId,
    sentence: { key: 'risk.sentence.R11_pair', params: { times, deals: f.pairDeals, days: R11_PAIR_DAYS } },
    evidence: { contractId: f.contractId, buyerId: f.buyerId, farmerId: f.farmerId },
    minimumEvidence: needed,
    found: { count: f.pairDeals, deals: f.pairDeals, timesUsual: times, direction: ratio >= 1 ? 'above' : 'below', poolReports: f.poolCount },
    harmless: [explain('regular_contract_price', 'unknown'), explain('real_price_jump', 'unknown'), explain('wash_trade_excluded', 'absent')],
    moneyAtStake: null,
    suggestedActions: ['risk.action.check_related', 'risk.action.call_person'],
    dedupeKey: `R11P:contract:${f.contractId}`,
  };
}

export interface ConcentrationFacts {
  actorKind: 'farmer' | 'buyer';
  actorId: string;
  commodityCode: string;
  /** This person's reports for the crop in the last R11_CONCENTRATION_DAYS, and their share of the pool's weight. */
  actorReports: number;
  share: number;
  poolReports: number;
}

/** One person behind most of a crop's recent price weight. */
export function r11Concentration(f: ConcentrationFacts): FlagCandidate | null {
  const needed = { reports: R11_CONCENTRATION_MIN_OBS, withinDays: R11_CONCENTRATION_DAYS, shareOver: R11_CONCENTRATION_SHARE, poolReports: R11_MIN_POOL };
  if (f.actorReports < R11_CONCENTRATION_MIN_OBS || f.poolReports < R11_MIN_POOL || !(f.share > R11_CONCENTRATION_SHARE)) return null;
  return {
    rule: 'R11_price_signal',
    category: 'trust',
    severity: 'review',
    subjectKind: f.actorKind,
    subjectId: f.actorId,
    sentence: { key: 'risk.sentence.R11_share', params: { sharePercent: Math.round(f.share * 100), reports: f.actorReports, days: R11_CONCENTRATION_DAYS } },
    evidence: { [f.actorKind === 'farmer' ? 'farmerId' : 'buyerId']: f.actorId, commodityCode: f.commodityCode },
    minimumEvidence: needed,
    found: { count: f.actorReports, reports: f.actorReports, sharePercent: Math.round(f.share * 100), poolReports: f.poolReports },
    harmless: [explain('single_large_seller', 'unknown'), explain('regular_pair', 'unknown')],
    moneyAtStake: null,
    suggestedActions: ['risk.action.check_related'],
    dedupeKey: `R11S:${f.actorKind}:${f.actorId}:${f.commodityCode}`,
  };
}

// ── R12 two independent reports ──────────────────────────────────────────────

export interface TwoReportsFacts {
  subjectKind: 'farmer' | 'buyer';
  subjectId: string;
  /** Cases raised against the subject (by way of the order they name) inside R12_WINDOW_DAYS. `phoneGroup` is opaque: two reporters with the same one share a phone. */
  reports: Array<{ caseId: string; reporterKey: string; phoneGroup: string; groupId: string | null; orderFunded: boolean }>;
}

/** Two different people have reported the same account. Hard evidence only when the two are really two people. */
export function r12TwoReports(f: TwoReportsFacts): FlagCandidate | null {
  const needed = { reporters: R12_MIN_REPORTERS, withinDays: R12_WINDOW_DAYS };
  const byReporter = new Map(f.reports.map((r) => [r.reporterKey, r]));
  const distinct = [...byReporter.values()];
  const phones = new Set(distinct.map((r) => r.phoneGroup));
  const groups = distinct.map((r) => r.groupId);
  const sameGroup = distinct.length > 1 && groups.every((g) => g !== null && g === groups[0]);
  const sameHousehold = phones.size < distinct.length;
  const harmless = [
    explain('same_household', sameHousehold ? 'present' : 'absent'),
    explain('same_group', sameGroup ? 'present' : 'absent'),
    explain('quality_complaint', 'unknown'),
    explain('mistaken_report', 'unknown'),
  ];
  if (distinct.length < R12_MIN_REPORTERS) return null;
  if (present(harmless, 'same_household') || present(harmless, 'same_group')) return null;
  const funded = distinct.some((r) => r.orderFunded);
  return {
    rule: 'R12_two_reports',
    category: 'trust',
    severity: funded ? 'urgent' : 'review',
    subjectKind: f.subjectKind,
    subjectId: f.subjectId,
    sentence: { key: 'risk.sentence.R12', params: { reporters: distinct.length, days: R12_WINDOW_DAYS } },
    evidence: { [f.subjectKind === 'farmer' ? 'farmerId' : 'buyerId']: f.subjectId, caseIds: distinct.map((r) => r.caseId) },
    minimumEvidence: needed,
    found: { count: distinct.length, reporters: distinct.length },
    harmless,
    moneyAtStake: null,
    suggestedActions: ['risk.action.read_cases', 'risk.action.call_person', 'risk.action.check_related'],
    dedupeKey: `R12:${f.subjectKind}:${f.subjectId}`,
  };
}

// ── R14 new-account burst ────────────────────────────────────────────────────

export interface BurstFacts {
  farmerId: string;
  accountAgeDays: number;
  /** The most lots listed inside any 24 hours, and how many crops they were of. */
  lotsIn24h: number;
  crops: number;
  inGroup: boolean;
}

/** A new account that lists many lots at once. Information only: signup is open, so this cannot tell people from bots. */
export function r14NewAccountBurst(f: BurstFacts): FlagCandidate | null {
  const needed = { accountAgeDaysUnder: R14_MAX_ACCOUNT_AGE_DAYS, lotsInOneDay: R14_MIN_LOTS };
  if (f.accountAgeDays >= R14_MAX_ACCOUNT_AGE_DAYS || f.lotsIn24h < R14_MIN_LOTS) return null;
  const harmless = [explain('group_or_agent_listing', f.inGroup ? 'present' : 'absent'), explain('first_day_enthusiasm', 'unknown')];
  if (present(harmless, 'group_or_agent_listing')) return null;
  return {
    rule: 'R14_new_account_burst',
    category: 'trust',
    severity: 'info',
    subjectKind: 'farmer',
    subjectId: f.farmerId,
    sentence: { key: 'risk.sentence.R14', params: { lots: f.lotsIn24h, crops: f.crops } },
    evidence: { farmerId: f.farmerId },
    minimumEvidence: needed,
    found: { count: f.lotsIn24h, lots: f.lotsIn24h, crops: f.crops, accountAgeDays: round2(f.accountAgeDays) },
    harmless,
    moneyAtStake: null,
    suggestedActions: ['risk.action.check_related'],
    dedupeKey: `R14:farmer:${f.farmerId}`,
  };
}

// ── R15 seller unreachable (help, never trust) ───────────────────────────────

export interface UnreachableFacts {
  farmerId: string;
  /** Orders that are live (accepted, paid or in delivery). */
  liveOrders: number;
  failedCalls: number;
  distinctDays: number;
  heldAmount: number;
}

/** Calls to the seller keep not connecting while an order is live. A request for help, never a mark against the seller. */
export function r15Unreachable(f: UnreachableFacts): FlagCandidate | null {
  const needed = { liveOrders: 1, failedCalls: R15_MIN_FAILED_CALLS, differentDays: R15_MIN_DAYS };
  if (f.liveOrders < 1 || f.failedCalls < R15_MIN_FAILED_CALLS || f.distinctDays < R15_MIN_DAYS) return null;
  return {
    rule: 'R15_unreachable',
    category: 'help', // never 'trust': a missed call is poor signal as often as anything else
    severity: 'review',
    subjectKind: 'farmer',
    subjectId: f.farmerId,
    sentence: { key: 'risk.sentence.R15', params: { calls: f.failedCalls, days: f.distinctDays } },
    evidence: { farmerId: f.farmerId, liveOrders: f.liveOrders },
    minimumEvidence: needed,
    found: { count: f.failedCalls, calls: f.failedCalls, days: f.distinctDays, liveOrders: f.liveOrders },
    harmless: [explain('poor_signal', 'unknown'), explain('network_outage', 'absent'), explain('phone_shared_or_off', 'unknown')],
    moneyAtStake: f.heldAmount || null,
    suggestedActions: ['risk.action.try_other_time', 'risk.action.contact_group_rep', 'risk.action.tell_buyer_delay'],
    dedupeKey: `R15:farmer:${f.farmerId}`,
  };
}

// ── S1 platform-wide failure spike ───────────────────────────────────────────

export interface SpikeFacts {
  family: SpikeFamily;
  failed: number;
  total: number;
  /** A date key, so one spike raises one flag a day. */
  day: string;
}

/** Whether a family of events is failing across the platform. Pure: counts in, answer out. */
export function spiking(family: SpikeFamily, failed: number, total: number): boolean {
  const s = SPIKES[family];
  return total >= s.minTotal && failed / total > s.share;
}

/** One system flag for a spike. While it stands, the per-person rules of that family stay silent. */
export function s1FailureSpike(f: SpikeFacts): FlagCandidate | null {
  const s = SPIKES[f.family];
  if (!spiking(f.family, f.failed, f.total)) return null;
  return {
    rule: 'S1_failure_spike',
    category: 'system',
    severity: 'review',
    subjectKind: 'group', // everyone at once: the platform is the subject, not a person
    subjectId: `platform:${f.family}`,
    sentence: { key: `risk.sentence.S1_${f.family}`, params: { failed: f.failed, total: f.total, sharePercent: Math.round((f.failed / f.total) * 100), hours: s.hours } },
    evidence: { family: f.family },
    minimumEvidence: { events: s.minTotal, shareOver: s.share, withinHours: s.hours },
    found: { count: f.failed, failed: f.failed, total: f.total, sharePercent: Math.round((f.failed / f.total) * 100) },
    harmless: [explain('provider_outage', 'unknown'), explain('grader_change', f.family === 'grading' ? 'unknown' : 'absent')],
    moneyAtStake: null,
    suggestedActions: ['risk.action.tell_engineering', 'risk.action.hold_person_flags'],
    dedupeKey: `S1:${f.family}:${f.day}`,
  };
}
