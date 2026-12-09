import { describe, expect, it } from 'vitest';
import {
  DISMISSED_COOLDOWN_DAYS,
  FLAG_EXPIRY_DAYS,
  INFORMAL_WIDEN,
  R1_MIN_OBS,
  R1_MIN_RATIO,
  R1_MIN_REPORTERS,
  R2_FACTOR,
  R2_MIN_PLATFORM_LOTS,
  R2_MIN_PRIOR_LOTS,
  R3_RETRY_MINUTES,
  R3_WINDOW_HOURS,
  R5_MIN_FAILURES,
  R5_MIN_ORDERS,
  R6_MIN_FAILURES,
  R6_MIN_ORDERS,
  R7_MIN_FARMERS,
  R9_MIN_DOWNGRADES,
  R9_MIN_ORDERS,
  R10_MIN_ACCOUNTS,
  R11_MIN_POOL,
  R11_PAIR_MIN_DEALS,
  R12_MIN_REPORTERS,
  R14_MIN_LOTS,
  R15_MIN_DAYS,
  R15_MIN_FAILED_CALLS,
  RULES_NOT_BUILT,
  SPIKES,
  bandRank,
  r10SelfDealing,
  r10SharedNumber,
  r11Concentration,
  r11PairDeal,
  r12TwoReports,
  r14NewAccountBurst,
  r15Unreachable,
  r1PriceFar,
  r2QuantityUnusual,
  r3DuplicateListing,
  r4DoubleCommitted,
  r5FarmerFailures,
  r6BuyerFailures,
  r7NewBuyerHighBids,
  r9GradeBelowDeclared,
  s1FailureSpike,
  shortHash,
  spiking,
  type BuyerFailureFacts,
  type DuplicateFacts,
  type FarmerFailureFacts,
  type GradeFacts,
  type GradedOrder,
  type NewBuyerFacts,
  type PriceFarFacts,
  type QuantityFacts,
} from './rules';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 9);

// ── R1 ──────────────────────────────────────────────────────────────────────

/** Ten reports around 408 pesewas per kg (median 408). */
const pool = (n = 10) => Array.from({ length: n }, (_, i) => 400 + (i % 5) * 4);
const r1 = (over: Partial<PriceFarFacts> = {}): PriceFarFacts => ({
  lotId: 'lot-1',
  commodityCode: 'MAIZE',
  askPerKg: 1600,
  informalUnit: false,
  pool: pool(),
  poolReporters: 5,
  poolNewestDays: 2,
  poolScope: 'region',
  unitSlip: false,
  ...over,
});

describe('R1 price far from the usual', () => {
  it('raises a clear outlier, with its evidence floor beside what was found', () => {
    const c = r1PriceFar(r1())!;
    expect(c).toMatchObject({ rule: 'R1_price_far', severity: 'info', category: 'trust', subjectKind: 'lot', subjectId: 'lot-1', dedupeKey: 'R1:lot:lot-1' });
    expect(c.sentence.key).toBe('risk.sentence.R1_high');
    expect(c.minimumEvidence).toMatchObject({ reports: R1_MIN_OBS, people: R1_MIN_REPORTERS, modifiedZ: 3.5, ratio: R1_MIN_RATIO });
    expect(c.found).toMatchObject({ reports: 10, direction: 'above' });
    expect(c.found.ratio as number).toBeGreaterThan(R1_MIN_RATIO);
  });

  it('a low ask goes to the help list, not the trust list', () => {
    const c = r1PriceFar(r1({ askPerKg: 100 }))!;
    expect(c.category).toBe('help');
    expect(c.sentence.key).toBe('risk.sentence.R1_low');
  });

  it('is silent below the evidence floor: too few reports, too few people, or reports too old', () => {
    expect(r1PriceFar(r1({ pool: pool(R1_MIN_OBS - 1) }))).toBeNull();
    expect(r1PriceFar(r1({ pool: pool(R1_MIN_OBS) }))).not.toBeNull();
    expect(r1PriceFar(r1({ poolReporters: R1_MIN_REPORTERS - 1 }))).toBeNull();
    expect(r1PriceFar(r1({ poolReporters: R1_MIN_REPORTERS }))).not.toBeNull();
    expect(r1PriceFar(r1({ poolNewestDays: 46 }))).toBeNull();
  });

  it('is silent when the price is under the ratio (2.5 times), even if the z-score is large', () => {
    expect(r1PriceFar(r1({ askPerKg: Math.round(408 * 2.4) }))).toBeNull();
    expect(r1PriceFar(r1({ askPerKg: Math.round(408 * 2.6) }))).not.toBeNull();
  });

  it('widens the ratio for an informal unit', () => {
    const between = Math.round(408 * ((R1_MIN_RATIO + R1_MIN_RATIO * INFORMAL_WIDEN) / 2));
    expect(r1PriceFar(r1({ askPerKg: between }))).not.toBeNull();
    expect(r1PriceFar(r1({ askPerKg: between, informalUnit: true }))).toBeNull();
    expect(r1PriceFar(r1({ askPerKg: Math.round(408 * R1_MIN_RATIO * INFORMAL_WIDEN * 1.05), informalUnit: true }))).not.toBeNull();
  });

  it('says nothing when a unit slip clearly explains it, and lists the slip as absent otherwise', () => {
    expect(r1PriceFar(r1({ unitSlip: true }))).toBeNull();
    expect(r1PriceFar(r1())!.harmless.find((h) => h.key === 'unit_slip')?.state).toBe('absent');
  });

  it('records thin regional data as present, without hiding the flag', () => {
    expect(r1PriceFar(r1({ poolScope: 'national' }))!.harmless.find((h) => h.key === 'thin_region')?.state).toBe('present');
  });

  it('a price inside the usual range is not a question', () => {
    expect(r1PriceFar(r1({ askPerKg: 410 }))).toBeNull();
  });
});

// ── R2 ──────────────────────────────────────────────────────────────────────

const r2 = (over: Partial<QuantityFacts> = {}): QuantityFacts => ({
  lotId: 'lot-2',
  quantityKg: 6000,
  informalUnit: false,
  priorLots: 4,
  priorMaxKg: 1000,
  platformLots: 40,
  platformP95Kg: 2000,
  hasOffers: false,
  hasFundedOrder: false,
  groupMember: false,
  forwardListing: false,
  ...over,
});

describe('R2 quantity unusual for this seller', () => {
  it("raises a lot much bigger than the seller's own history and the platform's usual", () => {
    const c = r2QuantityUnusual(r2())!;
    expect(c).toMatchObject({ rule: 'R2_quantity_unusual', severity: 'info', subjectKind: 'lot', dedupeKey: 'R2:lot:lot-2' });
    expect(c.found.timesBiggestBefore).toBe(6);
  });

  it('is silent below each floor: three earlier lots, twenty platform lots', () => {
    expect(r2QuantityUnusual(r2({ priorLots: R2_MIN_PRIOR_LOTS - 1 }))).toBeNull();
    expect(r2QuantityUnusual(r2({ priorLots: R2_MIN_PRIOR_LOTS }))).not.toBeNull();
    expect(r2QuantityUnusual(r2({ platformLots: R2_MIN_PLATFORM_LOTS - 1 }))).toBeNull();
    expect(r2QuantityUnusual(r2({ platformLots: R2_MIN_PLATFORM_LOTS }))).not.toBeNull();
  });

  it("needs more than five times the seller's biggest, and more than the platform's 95th percentile", () => {
    expect(r2QuantityUnusual(r2({ quantityKg: 1000 * R2_FACTOR }))).toBeNull(); // exactly five times is not more than five times
    expect(r2QuantityUnusual(r2({ quantityKg: 1000 * R2_FACTOR + 1, platformP95Kg: 9999 }))).toBeNull(); // within what the platform sees
    expect(r2QuantityUnusual(r2({ quantityKg: 1000 * R2_FACTOR + 1 }))).not.toBeNull();
  });

  it('widens for an informal unit', () => {
    expect(r2QuantityUnusual(r2({ quantityKg: 7000, informalUnit: true }))).toBeNull(); // 7 < 7.5 times
    expect(r2QuantityUnusual(r2({ quantityKg: 7600, informalUnit: true }))).not.toBeNull();
  });

  it('is silent for a group member, and notes a forward listing without hiding the flag', () => {
    expect(r2QuantityUnusual(r2({ groupMember: true }))).toBeNull();
    expect(r2QuantityUnusual(r2({ forwardListing: true }))!.harmless.find((h) => h.key === 'forward_listing')?.state).toBe('present');
  });

  it('rises to review when offers exist or an order is paid for', () => {
    expect(r2QuantityUnusual(r2({ hasOffers: true }))!.severity).toBe('review');
    expect(r2QuantityUnusual(r2({ hasFundedOrder: true }))!.severity).toBe('review');
  });
});

// ── R3 ──────────────────────────────────────────────────────────────────────

const lite = (id: string, over: Partial<DuplicateFacts['first']> = {}) => ({
  id,
  quantityKg: 1000,
  createdAt: NOW,
  community: null,
  clientKey: null,
  openOffers: 0,
  hasOrder: false,
  funded: false,
  ...over,
});
const r3 = (a: Partial<DuplicateFacts['first']> = {}, b: Partial<DuplicateFacts['second']> = {}): DuplicateFacts => ({
  first: lite('a', a),
  second: lite('b', { createdAt: NOW + 5 * 60 * 60 * 1000, ...b }),
});

describe('R3 possible duplicate listing', () => {
  it('raises two similar lots a few hours apart, as a help question, keyed by the pair', () => {
    const c = r3DuplicateListing(r3())!;
    expect(c).toMatchObject({ rule: 'R3_duplicate_listing', category: 'help', severity: 'info', subjectId: 'b', dedupeKey: 'R3:a:b' });
    expect(c.found.hoursApart).toBe(5);
  });

  it('is silent when the sizes differ by more than 10%, or they are more than a day apart', () => {
    expect(r3DuplicateListing(r3({}, { quantityKg: 900 }))).not.toBeNull(); // exactly 10%
    expect(r3DuplicateListing(r3({}, { quantityKg: 895 }))).toBeNull();
    expect(r3DuplicateListing(r3({}, { createdAt: NOW + R3_WINDOW_HOURS * 3600_000 }))).not.toBeNull();
    expect(r3DuplicateListing(r3({}, { createdAt: NOW + R3_WINDOW_HOURS * 3600_000 + 1 }))).toBeNull();
  });

  it('honours the client key: two lots from one request are one lot', () => {
    expect(r3DuplicateListing(r3({ clientKey: 'ussd:s1' }, { clientKey: 'ussd:s1' }))).toBeNull();
    expect(r3DuplicateListing(r3({ clientKey: 'ussd:s1' }, { clientKey: 'ussd:s2' }))).not.toBeNull();
  });

  it('reads a second lot minutes after the first, with no offers, as a retry on a poor line', () => {
    const minutes = (m: number) => ({ createdAt: NOW + m * 60_000 });
    expect(r3DuplicateListing(r3({}, minutes(R3_RETRY_MINUTES)))).toBeNull();
    expect(r3DuplicateListing(r3({}, minutes(R3_RETRY_MINUTES + 1)))).not.toBeNull();
    expect(r3DuplicateListing(r3({ openOffers: 1 }, minutes(3)))).not.toBeNull(); // a buyer has already made an offer
  });

  it('is silent when the two are in clearly different places', () => {
    expect(r3DuplicateListing(r3({ community: 'Kasoa' }, { community: 'Techiman' }))).toBeNull();
    expect(r3DuplicateListing(r3({ community: 'Kasoa' }, { community: ' kasoa ' }))).not.toBeNull();
    expect(r3DuplicateListing(r3({ community: 'Kasoa' }, { community: null }))).not.toBeNull();
  });

  it('is review when both have offers and urgent when both are paid for', () => {
    expect(r3DuplicateListing(r3({ openOffers: 1 }, { openOffers: 2 }))!.severity).toBe('review');
    expect(r3DuplicateListing(r3({ hasOrder: true, funded: true }, { hasOrder: true, funded: true }))!.severity).toBe('urgent');
  });
});

// ── R4 ──────────────────────────────────────────────────────────────────────

describe('R4 same produce committed twice', () => {
  const order = (id: string, kg: number, funded = true) => ({ id, quantityKg: kg, funded, holdAmount: 50_000 });

  it('raises orders that add up to more than the lot holds: urgent, about the lot, not a person', () => {
    const c = r4DoubleCommitted({ lotId: 'L', listedKg: 1000, orders: [order('c1', 700), order('c2', 600)] })!;
    expect(c).toMatchObject({ rule: 'R4_double_committed', severity: 'urgent', category: 'system', subjectKind: 'lot', subjectId: 'L', moneyAtStake: 100_000 });
    expect(c.found).toMatchObject({ orderedKg: 1300, listedKg: 1000 });
  });

  it('tolerates the rounding of a unit conversion (1%) and needs two orders', () => {
    expect(r4DoubleCommitted({ lotId: 'L', listedKg: 1000, orders: [order('c1', 500), order('c2', 510)] })).toBeNull();
    expect(r4DoubleCommitted({ lotId: 'L', listedKg: 1000, orders: [order('c1', 500), order('c2', 511)] })).not.toBeNull();
    expect(r4DoubleCommitted({ lotId: 'L', listedKg: 1000, orders: [order('c1', 2000)] })).toBeNull();
  });

  it('has no money at stake when nothing is paid for', () => {
    expect(r4DoubleCommitted({ lotId: 'L', listedKg: 100, orders: [order('c1', 90, false), order('c2', 90, false)] })!.moneyAtStake).toBeNull();
  });
});

// ── R5 ──────────────────────────────────────────────────────────────────────

const missed = (i: number, over: Partial<FarmerFailureFacts['missed'][number]> = {}) => ({
  contractId: `m${i}`,
  endedAt: NOW - (i + 1) * 2 * DAY,
  endedBy: 'system' as FarmerFailureFacts['missed'][number]['endedBy'],
  carrierInvolved: false,
  caseFiledByFarmer: false,
  ...over,
});
const r5 = (over: Partial<FarmerFailureFacts> = {}): FarmerFailureFacts => ({
  farmerId: 'f1',
  paidOrders: 6,
  missed: [missed(0), missed(1), missed(2), missed(3)],
  platformPaid: 10,
  platformMissed: 1,
  unreachable: false,
  sharedNumber: false,
  liveHeld: 80_000,
  now: NOW,
  ...over,
});

describe('R5 repeated seller-side failure after the buyer paid', () => {
  it('raises 4 failures of 6 paid orders (Wilson lower bound 0.30), review, about the seller', () => {
    const c = r5FarmerFailures(r5())!;
    expect(c).toMatchObject({ rule: 'R5_farmer_failures', category: 'trust', severity: 'review', subjectKind: 'farmer', subjectId: 'f1', moneyAtStake: 80_000, dedupeKey: 'R5:farmer:f1' });
    expect(c.found).toMatchObject({ orders: 6, failures: 4, wilsonLower: 0.3, confidence: 'low' });
    expect(c.minimumEvidence).toMatchObject({ orders: R5_MIN_ORDERS, failures: R5_MIN_FAILURES, wilsonLower: 0.25 });
  });

  it('is silent below five paid orders, below three failures, and below the Wilson floor', () => {
    expect(r5FarmerFailures(r5({ paidOrders: R5_MIN_ORDERS - 1 }))).toBeNull();
    expect(r5FarmerFailures(r5({ missed: [missed(0), missed(1)] }))).toBeNull(); // two failures
    expect(r5FarmerFailures(r5({ missed: [missed(0), missed(1), missed(2)], paidOrders: 20 }))).toBeNull(); // 3 of 20: nowhere near
  });

  it('3 of 5 has a Wilson lower bound of 0.23, under the 0.25 floor, so it is silent', () => {
    expect(r5FarmerFailures(r5({ paidOrders: 5, missed: [missed(0), missed(1), missed(2)] }))).toBeNull();
    expect(r5FarmerFailures(r5({ paidOrders: 5, missed: [missed(0), missed(1), missed(2), missed(3)] }))).not.toBeNull(); // 4 of 5 is 0.38
  });

  it('needs two of the failures inside the last 30 days', () => {
    const old = (i: number) => missed(i, { endedAt: NOW - 60 * DAY - i * DAY });
    expect(r5FarmerFailures(r5({ missed: [missed(0), old(1), old(2), old(3)] }))).toBeNull();
    expect(r5FarmerFailures(r5({ missed: [missed(0), missed(1), old(2), old(3)] }))).not.toBeNull();
  });

  it('does not count an order a driver was on, one the seller reported a problem on, or one another party ended', () => {
    expect(r5FarmerFailures(r5({ missed: [missed(0), missed(1), missed(2), missed(3, { carrierInvolved: true })] }))).toBeNull();
    expect(r5FarmerFailures(r5({ missed: [missed(0), missed(1), missed(2), missed(3, { caseFiledByFarmer: true })] }))).toBeNull();
    expect(r5FarmerFailures(r5({ missed: [missed(0), missed(1), missed(2), missed(3, { endedBy: 'buyer' })] }))).toBeNull();
    expect(r5FarmerFailures(r5({ missed: [missed(0), missed(1), missed(2), missed(3, { endedBy: null })] }))).toBeNull(); // not recorded: not counted
    const withCarrier = r5FarmerFailures(r5({ missed: [missed(0), missed(1), missed(2), missed(3), missed(4, { carrierInvolved: true })] }))!;
    expect(withCarrier.harmless.find((h) => h.key === 'carrier_fault')?.state).toBe('present');
    expect(withCarrier.found.failures).toBe(4);
  });

  it("with enough platform orders it must also beat the platform's own rate by 15 points", () => {
    expect(r5FarmerFailures(r5({ platformPaid: 40, platformMissed: 22 }))).toBeNull(); // platform 55%, this seller 67%
    const c = r5FarmerFailures(r5({ platformPaid: 40, platformMissed: 8 }))!; // platform 20%
    expect(c.found).toMatchObject({ platformRate: 0.2, confidence: 'medium' });
  });

  it('notes an unreachable phone and a shared payout number as explanations without hiding the flag', () => {
    const c = r5FarmerFailures(r5({ unreachable: true, sharedNumber: true }))!;
    expect(c.harmless.find((h) => h.key === 'unreachable')?.state).toBe('present');
    expect(c.harmless.find((h) => h.key === 'shared_number')?.state).toBe('present');
  });
});

// ── R6 ──────────────────────────────────────────────────────────────────────

const unpaid = (i: number, attempts = 2) => ({ contractId: `u${i}`, endedAt: NOW - i * DAY, attempts });
const r6 = (over: Partial<BuyerFailureFacts> = {}): BuyerFailureFacts => ({
  buyerId: 'b1',
  acceptedOrders: 4,
  unpaid: [unpaid(1), unpaid(2), unpaid(3)],
  waitingFarmers: 0,
  waitingAmount: 0,
  platformFailureShare: 0.05,
  ...over,
});

describe('R6 repeated buyer-side failure', () => {
  it('raises 3 unpaid of 4 accepted orders (Wilson lower bound 0.30), review', () => {
    const c = r6BuyerFailures(r6())!;
    expect(c).toMatchObject({ rule: 'R6_buyer_failures', severity: 'review', subjectKind: 'buyer', subjectId: 'b1', dedupeKey: 'R6:buyer:b1' });
    expect(c.found.wilsonLower).toBe(0.3);
  });

  it('is silent below four accepted orders, below three failures, and below the Wilson floor; counts only orders tried twice or more', () => {
    expect(r6BuyerFailures(r6({ acceptedOrders: R6_MIN_ORDERS - 1 }))).toBeNull();
    expect(r6BuyerFailures(r6({ unpaid: [unpaid(1), unpaid(2)] }))).toBeNull();
    expect(r6BuyerFailures(r6({ unpaid: [unpaid(1), unpaid(2), unpaid(3, 1)] }))).toBeNull();
    expect(r6BuyerFailures(r6({ acceptedOrders: 5 }))).toBeNull(); // 3 of 5 is 0.23
    expect(R6_MIN_FAILURES).toBe(3);
  });

  it("is silent while the platform's payments are failing (an outage looks like this)", () => {
    expect(r6BuyerFailures(r6({ platformFailureShare: SPIKES.funding.share }))).not.toBeNull();
    expect(r6BuyerFailures(r6({ platformFailureShare: SPIKES.funding.share + 0.01 }))).toBeNull();
  });

  it('is urgent when three farmers are waiting on unpaid accepted orders', () => {
    expect(r6BuyerFailures(r6({ waitingFarmers: 2 }))!.severity).toBe('review');
    expect(r6BuyerFailures(r6({ waitingFarmers: 3, waitingAmount: 90_000 }))).toMatchObject({ severity: 'urgent', moneyAtStake: 90_000 });
  });
});

// ── R7 ──────────────────────────────────────────────────────────────────────

const bid = (i: number, ratio = 2.2, over: Partial<NewBuyerFacts['bids'][number]> = {}) => ({ lotId: `l${i}`, farmerId: `f${i}`, ratio, informalUnit: false, unitSlip: false, ...over });
const r7 = (over: Partial<NewBuyerFacts> = {}): NewBuyerFacts => ({
  buyerId: 'b7',
  accountAgeDays: 3,
  level: 'unverified',
  fundedOrders: 0,
  bids: [bid(1), bid(2), bid(3)],
  ...over,
});

describe('R7 new buyer bidding far above the usual price', () => {
  it('raises a new, unchecked buyer bidding 1.8 times the usual on lots of three farmers', () => {
    expect(r7NewBuyerHighBids(r7())).toMatchObject({ rule: 'R7_new_buyer_high_bids', severity: 'review', subjectKind: 'buyer', subjectId: 'b7', dedupeKey: 'R7:buyer:b7' });
  });

  it('is silent below three farmers, below 1.8 times, or for a buyer who is old, checked or has paid', () => {
    expect(R7_MIN_FARMERS).toBe(3);
    expect(r7NewBuyerHighBids(r7({ bids: [bid(1), bid(2)] }))).toBeNull();
    expect(r7NewBuyerHighBids(r7({ bids: [bid(1), bid(2), bid(3, 1.7)] }))).toBeNull();
    expect(r7NewBuyerHighBids(r7({ bids: [bid(1), bid(2), bid(3, 1.8)] }))).not.toBeNull();
    expect(r7NewBuyerHighBids(r7({ accountAgeDays: 14 }))).toBeNull();
    expect(r7NewBuyerHighBids(r7({ accountAgeDays: 13.9 }))).not.toBeNull();
    expect(r7NewBuyerHighBids(r7({ level: 'partly' }))).toBeNull();
    expect(r7NewBuyerHighBids(r7({ fundedOrders: 1 }))).toBeNull();
  });

  it('bids on lots of only two farmers do not count; a unit slip does not count; an informal unit widens', () => {
    expect(r7NewBuyerHighBids(r7({ bids: [bid(1), bid(2), bid(3, 2.2, { farmerId: 'f1' })] }))).toBeNull();
    expect(r7NewBuyerHighBids(r7({ bids: [bid(1), bid(2), bid(3, 2.2, { unitSlip: true })] }))).toBeNull();
    expect(r7NewBuyerHighBids(r7({ bids: [bid(1), bid(2), bid(3, 2.4, { informalUnit: true })] }))).toBeNull(); // 2.4 < 2.7
    expect(r7NewBuyerHighBids(r7({ bids: [bid(1), bid(2), bid(3, 2.8, { informalUnit: true })] }))).not.toBeNull();
  });
});

// ── R9 ──────────────────────────────────────────────────────────────────────

const graded = (i: number, over: Partial<GradedOrder> = {}): GradedOrder => ({
  contractId: `g${i}`,
  gradedAt: NOW - i * DAY,
  declaredBand: 'A',
  finalGrade: 'C',
  qualityDeclared: true,
  provider: 'hf',
  confidence: 0.9,
  disputed: false,
  ...over,
});
const r9 = (orders: GradedOrder[]): GradeFacts => ({ farmerId: 'f9', orders });

describe('R9 grade far below declared, repeatedly', () => {
  it('raises 3 of the last 4 graded orders two bands or more below declared; help, goes to an inspection', () => {
    const c = r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3), graded(4, { finalGrade: 'A' })]))!;
    expect(c).toMatchObject({ rule: 'R9_grade_below_declared', category: 'help', severity: 'info', subjectKind: 'farmer', subjectId: 'f9', dedupeKey: 'R9:farmer:f9' });
    expect(c.suggestedActions).toContain('risk.action.offer_inspection');
  });

  it('is silent below four graded orders and below three downgrades of two bands', () => {
    expect(R9_MIN_ORDERS).toBe(4);
    expect(R9_MIN_DOWNGRADES).toBe(3);
    expect(r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3)]))).toBeNull();
    // A to B is one band, not two
    expect(r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3, { finalGrade: 'B' }), graded(4, { finalGrade: 'B' })]))).toBeNull();
    expect(r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3, { finalGrade: 'B' }), graded(4)]))).not.toBeNull(); // 3 of 4
  });

  it('counts A to REJECT and B to REJECT, and never a mock grade, a doubtful one, or one on a band never declared', () => {
    expect(r9GradeBelowDeclared(r9([graded(1, { finalGrade: 'REJECT' }), graded(2, { declaredBand: 'B', finalGrade: 'REJECT' }), graded(3), graded(4)]))).not.toBeNull();
    expect(r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3), graded(4, { provider: 'mock' })]))).toBeNull(); // three usable orders only
    expect(r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3), graded(4, { confidence: 0.59 })]))).toBeNull();
    expect(r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3), graded(4, { qualityDeclared: false })]))).toBeNull();
    expect(r9GradeBelowDeclared(r9([graded(1), graded(2), graded(3), graded(4, { confidence: 0.6 })]))).not.toBeNull();
  });

  it('looks at the newest five only, and is review when one is in dispute', () => {
    const fine = (i: number) => graded(i, { finalGrade: 'A' });
    // newest five: three fine, two downgraded; the older downgrades are out of the window
    expect(r9GradeBelowDeclared(r9([fine(1), fine(2), fine(3), graded(4), graded(5), graded(20), graded(21), graded(22)]))).toBeNull();
    expect(r9GradeBelowDeclared(r9([graded(1, { disputed: true }), graded(2), graded(3), graded(4)]))!.severity).toBe('review');
  });

  it('ranks the bands', () => {
    expect([bandRank('A'), bandRank('B'), bandRank('C'), bandRank('REJECT'), bandRank('Z'), bandRank(null)]).toEqual([3, 2, 1, 0, null, null]);
  });
});

// ── R10 ─────────────────────────────────────────────────────────────────────

describe('R10 shared or self-dealing number', () => {
  it('raises three seller accounts on one payout number, information only, keyed without the number', () => {
    const c = r10SharedNumber({ farmerIds: ['f3', 'f1', 'f2'], sameGroup: false, sameDistrict: false })!;
    expect(c).toMatchObject({ rule: 'R10_shared_number', severity: 'info', subjectKind: 'farmer', subjectId: 'f1' });
    expect(c.dedupeKey).toBe(`R10A:${shortHash('f1|f2|f3')}`);
    expect(c.evidence).toEqual({ farmerIds: ['f1', 'f2', 'f3'] });
  });

  it('is silent for two accounts, and for a group or a district that explains it', () => {
    expect(R10_MIN_ACCOUNTS).toBe(3);
    expect(r10SharedNumber({ farmerIds: ['a', 'b'], sameGroup: false, sameDistrict: false })).toBeNull();
    expect(r10SharedNumber({ farmerIds: ['a', 'b', 'c'], sameGroup: true, sameDistrict: false })).toBeNull();
    expect(r10SharedNumber({ farmerIds: ['a', 'b', 'c'], sameGroup: false, sameDistrict: true })).toBeNull();
  });

  it('a seller and buyer on one order who share a number: review, urgent when money is in flight, silent when nothing matches', () => {
    const base = { contractId: 'c1', farmerId: 'f', buyerId: 'b', amount: 70_000 };
    expect(r10SelfDealing({ ...base, match: [], moneyInFlight: true })).toBeNull();
    expect(r10SelfDealing({ ...base, match: ['payout'], moneyInFlight: false })).toMatchObject({ severity: 'review', subjectKind: 'contract', moneyAtStake: null, dedupeKey: 'R10B:contract:c1' });
    expect(r10SelfDealing({ ...base, match: ['phone', 'payout'], moneyInFlight: true })).toMatchObject({ severity: 'urgent', moneyAtStake: 70_000 });
  });

  it('hashes ids the same way every time', () => {
    expect(shortHash('a|b')).toBe(shortHash('a|b'));
    expect(shortHash('a|b')).not.toBe(shortHash('a|c'));
    expect(shortHash('x')).toMatch(/^[0-9a-f]{8}$/);
  });
});

// ── R11 ─────────────────────────────────────────────────────────────────────

describe('R11 manipulated price signal', () => {
  const pair = (over: Partial<Parameters<typeof r11PairDeal>[0]> = {}) => ({
    contractId: 'c',
    buyerId: 'b',
    farmerId: 'f',
    dealPerKg: 1000,
    usualPerKg: 400,
    poolCount: 12,
    pairDeals: 3,
    washTrade: false,
    ...over,
  });

  it('raises a deal 2 times or more from the usual price, between a pair with three deals lately', () => {
    expect(r11PairDeal(pair())).toMatchObject({ rule: 'R11_price_signal', severity: 'review', subjectKind: 'contract', dedupeKey: 'R11P:contract:c' });
    expect(r11PairDeal(pair({ dealPerKg: 150 }))).not.toBeNull(); // far below counts too
  });

  it('is silent below three deals, a pool of eight, or a 2 times gap, and for a wash trade the board already ignores', () => {
    expect(R11_PAIR_MIN_DEALS).toBe(3);
    expect(R11_MIN_POOL).toBe(8);
    expect(r11PairDeal(pair({ pairDeals: 2 }))).toBeNull();
    expect(r11PairDeal(pair({ poolCount: 7 }))).toBeNull();
    expect(r11PairDeal(pair({ dealPerKg: 799 }))).toBeNull();
    expect(r11PairDeal(pair({ dealPerKg: 800 }))).not.toBeNull();
    expect(r11PairDeal(pair({ washTrade: true }))).toBeNull();
  });

  it("raises one person behind more than 40% of a crop's recent weight, from five reports in a pool of eight", () => {
    const conc = (over: Partial<Parameters<typeof r11Concentration>[0]> = {}) => ({ actorKind: 'farmer' as const, actorId: 'f', commodityCode: 'MAIZE', actorReports: 6, share: 0.5, poolReports: 12, ...over });
    expect(r11Concentration(conc())).toMatchObject({ rule: 'R11_price_signal', subjectKind: 'farmer', subjectId: 'f', dedupeKey: 'R11S:farmer:f:MAIZE' });
    expect(r11Concentration(conc({ actorReports: 4 }))).toBeNull();
    expect(r11Concentration(conc({ share: 0.4 }))).toBeNull();
    expect(r11Concentration(conc({ poolReports: 7 }))).toBeNull();
    expect(r11Concentration(conc({ actorKind: 'buyer' }))!.evidence).toMatchObject({ buyerId: 'f' });
  });
});

// ── R12 ─────────────────────────────────────────────────────────────────────

describe('R12 two independent reports', () => {
  const rep = (i: number, over: Partial<Parameters<typeof r12TwoReports>[0]['reports'][number]> = {}) => ({ caseId: `k${i}`, reporterKey: `farmer:r${i}`, phoneGroup: `p${i}`, groupId: null as string | null, orderFunded: false, ...over });
  const facts = (reports: Array<ReturnType<typeof rep>>) => ({ subjectKind: 'buyer' as const, subjectId: 'b', reports });

  it('raises two different reporters with different phones, review', () => {
    expect(r12TwoReports(facts([rep(1), rep(2)]))).toMatchObject({ rule: 'R12_two_reports', severity: 'review', category: 'trust', subjectKind: 'buyer', subjectId: 'b', dedupeKey: 'R12:buyer:b' });
  });

  it('is silent for one reporter, even with two cases', () => {
    expect(R12_MIN_REPORTERS).toBe(2);
    expect(r12TwoReports(facts([rep(1)]))).toBeNull();
    expect(r12TwoReports(facts([rep(1), rep(1, { caseId: 'k9' })]))).toBeNull();
  });

  it('is silent when the two share a phone, or belong to one group', () => {
    expect(r12TwoReports(facts([rep(1, { phoneGroup: 'same' }), rep(2, { phoneGroup: 'same' })]))).toBeNull();
    expect(r12TwoReports(facts([rep(1, { groupId: 'g' }), rep(2, { groupId: 'g' })]))).toBeNull();
    expect(r12TwoReports(facts([rep(1, { groupId: 'g' }), rep(2, { groupId: null })]))).not.toBeNull();
  });

  it('is urgent when an order the reports name is paid for', () => {
    expect(r12TwoReports(facts([rep(1, { orderFunded: true }), rep(2)]))!.severity).toBe('urgent');
  });
});

// ── R14 ─────────────────────────────────────────────────────────────────────

describe('R14 new-account burst', () => {
  const burst = (over: Partial<Parameters<typeof r14NewAccountBurst>[0]> = {}) => ({ farmerId: 'f', accountAgeDays: 2, lotsIn24h: 7, crops: 3, inGroup: false, ...over });

  it('raises six lots in a day from an account under a week old, as information only', () => {
    expect(r14NewAccountBurst(burst())).toMatchObject({ rule: 'R14_new_account_burst', severity: 'info', dedupeKey: 'R14:farmer:f' });
    expect(R14_MIN_LOTS).toBe(6);
  });

  it('is silent at five lots, for an old account, and for a member of a group', () => {
    expect(r14NewAccountBurst(burst({ lotsIn24h: 5 }))).toBeNull();
    expect(r14NewAccountBurst(burst({ lotsIn24h: 6 }))).not.toBeNull();
    expect(r14NewAccountBurst(burst({ accountAgeDays: 7 }))).toBeNull();
    expect(r14NewAccountBurst(burst({ inGroup: true }))).toBeNull();
  });
});

// ── R15 ─────────────────────────────────────────────────────────────────────

describe('R15 seller unreachable', () => {
  const un = (over: Partial<Parameters<typeof r15Unreachable>[0]> = {}) => ({ farmerId: 'f', liveOrders: 1, failedCalls: 3, distinctDays: 2, heldAmount: 50_000, ...over });

  it('is a request for help, never the trust list', () => {
    const c = r15Unreachable(un())!;
    expect(c).toMatchObject({ rule: 'R15_unreachable', category: 'help', severity: 'review', moneyAtStake: 50_000 });
    expect(c.suggestedActions).toContain('risk.action.try_other_time');
  });

  it('is silent with no live order, under three calls, or on one day only', () => {
    expect([R15_MIN_FAILED_CALLS, R15_MIN_DAYS]).toEqual([3, 2]);
    expect(r15Unreachable(un({ liveOrders: 0 }))).toBeNull();
    expect(r15Unreachable(un({ failedCalls: 2 }))).toBeNull();
    expect(r15Unreachable(un({ distinctDays: 1 }))).toBeNull();
  });
});

// ── S1 and the constants ────────────────────────────────────────────────────

describe('platform-wide failure spikes', () => {
  it('a family spikes only with enough events and a failure share over its line', () => {
    expect(spiking('funding', 4, 10)).toBe(true); // 40% of 10
    expect(spiking('funding', 3, 10)).toBe(false); // exactly 30% is not over it
    expect(spiking('funding', 9, 9)).toBe(false); // too few events
    expect(spiking('grading', 5, 10)).toBe(true);
    expect(spiking('grading', 4, 10)).toBe(false);
    expect(spiking('delivery', 6, 10)).toBe(true);
    expect(spiking('voice', 6, 10)).toBe(true);
    expect(spiking('voice', 5, 10)).toBe(false);
  });

  it('one system flag per family and day, about the platform and no person', () => {
    const c = s1FailureSpike({ family: 'funding', failed: 6, total: 10, day: '2026-12-09' })!;
    expect(c).toMatchObject({ rule: 'S1_failure_spike', category: 'system', subjectKind: 'group', subjectId: 'platform:funding', dedupeKey: 'S1:funding:2026-12-09' });
    expect(c.sentence.key).toBe('risk.sentence.S1_funding');
    expect(s1FailureSpike({ family: 'funding', failed: 1, total: 10, day: '2026-12-09' })).toBeNull();
  });
});

describe('the rule set', () => {
  it('leaves R8, R13 and R16 out', () => {
    expect([...RULES_NOT_BUILT]).toEqual(['R8', 'R13', 'R16']);
  });

  it('states its expiry, cooldown and widening as named numbers', () => {
    expect(FLAG_EXPIRY_DAYS).toBe(30);
    expect(DISMISSED_COOLDOWN_DAYS).toBe(60);
    expect(INFORMAL_WIDEN).toBe(1.5);
  });
});
