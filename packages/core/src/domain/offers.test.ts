import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../config';
import { db } from '../db/client';
import { buyerNotifications, demands, lots, notifications, offers, payments, voiceCalls } from '../db/schema';
import { setGradingProvider } from '../providers/grading/index';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { testBuyer } from '../testing/fixtures';
import { registerBuyer } from './buyers';
import { getContract } from './contracts';
import { createDemand, demandPriceTerms, getDemand } from './demands';
import { DomainError } from './errors';
import { registerFarmer } from './farmers';
import { confirmPickup, runGrading } from './gradingFlow';
import { getLot, markLotSold, registerLot, sweepListings, updateLot, withdrawLot } from './lots';
import { runMatching } from './matching';
import {
  acceptProposal,
  counterOffer,
  describeOffer,
  getOffer,
  OFFER_REMINDER_AFTER_MS,
  offerOnRequest,
  placeBid,
  rejectOffer,
  sweepOffers,
  unitsAvailable,
  withdrawOffer,
} from './offers';
import { acceptOfferThread, pollPaymentsOnce } from './paymentFlow';
import { addPhoto } from './photos';
import { getCommodityByCode } from './registries';

/*
 * Phase 1 negotiation rules (docs/PHASE1.md) at the domain level. Everything
 * trades ONION in 50kg bags (offer clock 720 min) so no other suite's open
 * requests or listings can match into these threads.
 */

const DAY = 24 * 60 * 60 * 1000;
const ONION_TTL_MS = 720 * 60 * 1000;
const BAG_KG = 50;

let farmerSeq = 0;
let buyerSeq = 0;
const nextFarmerPhone = () => `+2332074950${String(++farmerSeq).padStart(2, '0')}`;
const nextBuyerPhone = () => `+2332074951${String(++buyerSeq).padStart(2, '0')}`;

/** Scripted grading verdicts for the agreed-deal grading test. */
const verdicts: string[] = [];

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => {
      const band = verdicts.shift();
      if (!band) throw new Error('no scripted verdict');
      return { gradeBand: band, confidence: 0.9, reasons: [{ criterion: 'rot', observation: `scripted ${band}`, bandForCriterion: band }], provider: 'mock' };
    },
  });
});
afterAll(() => {
  setPaymentProvider(null);
  setGradingProvider(null);
});

// Each test builds its own onion market from scratch; leftovers from an earlier
// test would otherwise be matched by the engine into the next one.
beforeEach(async () => {
  const onion = getCommodityByCode('ONION');
  (await db.update(demands)
        .set({ status: 'cancelled' })
        .where(and(eq(demands.commodityId, onion.id), inArray(demands.status, ['open', 'partially_matched']))));
  (await db.update(lots)
        .set({ status: 'withdrawn' })
        .where(and(eq(lots.commodityId, onion.id), inArray(lots.status, ['registered', 'matched']))));
});

function newFarmer(name = 'Onion Farmer') {
  return registerFarmer({ phone: nextFarmerPhone(), name, regionCode: 'NORTHERN' });
}

function newBuyer(company: string) {
  return registerBuyer({ phone: nextBuyerPhone(), name: `${company} buyer`, company, regionCode: 'ASHANTI' });
}

function onionLot(farmerId: string, bags = 10, declaredBand: 'A' | 'B' | 'C' = 'B') {
  return registerLot({ farmerId, commodityCode: 'ONION', unitCode: 'BAG_50KG', unitQty: bags, declaredBand, channel: 'web' });
}

/**
 * A public onion request. `engine: false` puts the delivery window three days
 * out, which no ready-now perishable listing is clock-compatible with — so the
 * engine leaves it alone and a farmer can answer it by hand.
 */
async function onionRequest(quantityKg: number, opts: { engine?: boolean; basePricePerKg?: number } = {}) {
  const now = Date.now();
  const start = opts.engine === false ? now + 3 * DAY : now;
  return createDemand({
    buyerId: (await testBuyer()).id,
    commodityCode: 'ONION',
    quantityKg,
    minBand: 'B',
    basePricePerKg: opts.basePricePerKg ?? 700,
    windowStart: start,
    windowEnd: start + 2 * DAY,
    regionCode: 'NORTHERN',
  });
}

async function smsTo(phone: string, templateKey: string) {
  return (await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.phone, phone), eq(notifications.templateKey, templateKey))));
}

async function buyerAlerts(buyerId: string, templateKey: string, lotId: string) {
  return (await db
      .select()
      .from(buyerNotifications)
      .where(and(eq(buyerNotifications.buyerId, buyerId), eq(buyerNotifications.templateKey, templateKey), eq(buyerNotifications.lotId, lotId))));
}

/** The DomainError code a call fails with (undefined if it succeeds). */
async function failureCode(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof DomainError) return err.code;
    throw err;
  }
  return undefined;
}

async function failure(fn: () => unknown): Promise<DomainError> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof DomainError) return err;
    throw err;
  }
  throw new Error('expected a DomainError');
}

describe('a buyer bids on a listing', () => {
  it('passes the turn to the farmer, texts them and queues a call', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);

    const offer = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 4, pricePerUnit: 38000 });
    expect(offer).toMatchObject({ status: 'open', turn: 'farmer', proposedBy: 'buyer', units: 4, pricePerUnit: 38000, demandId: null });
    expect(offer.expiresAt).toBe(offer.proposedAt + ONION_TTL_MS);

    const sms = await smsTo(farmer.phone, 'sms.bidReceived');
    expect(sms).toHaveLength(1);
    expect(sms[0]!.lotId).toBe(lot.id);
    expect(sms[0]!.message).toContain('GHS 380.00');

    const calls = (await db.select().from(voiceCalls).where(eq(voiceCalls.offerId, offer.id)));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ flow: 'bid', phone: farmer.phone });

    // Nothing is reserved by a bid: the listing still has all its bags.
    expect((await getLot(lot.id)).remainingKg).toBe(10 * BAG_KG);
  });

  it('refuses part units, zero, more than is left, and a price of zero or less', async () => {
    const buyer = await testBuyer();
    const lot = await onionLot((await newFarmer()).id, 4);
    const bid = (units: number, pricePerUnit: number) => () => placeBid({ buyerId: buyer.id, lotId: lot.id, units, pricePerUnit });

    expect(await failureCode(bid(1.5, 38000))).toBe('INVALID_UNITS');
    expect(await failureCode(bid(0, 38000))).toBe('INVALID_UNITS');
    expect(await failureCode(bid(-2, 38000))).toBe('INVALID_UNITS');
    expect(await failureCode(bid(2, 0))).toBe('INVALID_PRICE');
    expect(await failureCode(bid(2, -100))).toBe('INVALID_PRICE');

    const tooMany = await failure(bid(5, 38000));
    expect(tooMany.code).toBe('NOT_ENOUGH_LEFT');
    expect(tooMany.message).toMatch(/Only 4 50kg bags left/);

    expect(await failureCode(bid(4, 38000))).toBeUndefined(); // exactly what is left is fine
  });

  it('refuses a second open bid by the same buyer on the same listing', async () => {
    const buyer = await testBuyer();
    const lot = await onionLot((await newFarmer()).id, 10);
    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });
    expect(await failureCode(() => placeBid({ buyerId: buyer.id, lotId: lot.id, units: 3, pricePerUnit: 39000 }))).toBe('OFFER_EXISTS');
  });
});

describe('countering back and forth', () => {
  it('flips the turn each time, restarts the clock and records every move', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });

    // Only the side whose turn it is may answer.
    expect(await failureCode(() => counterOffer(bid.id, 'buyer', buyer.id, { pricePerUnit: 39000 }))).toBe('NOT_YOUR_TURN');
    expect(await failureCode(() => acceptProposal(bid.id, 'buyer', buyer.id))).toBe('NOT_YOUR_TURN');
    expect(await failureCode(() => rejectOffer(bid.id, 'buyer', buyer.id))).toBe('NOT_YOUR_TURN');
    // A stranger cannot move it at all.
    const stranger = await newFarmer('Stranger');
    expect(await failureCode(() => counterOffer(bid.id, 'farmer', stranger.id, { pricePerUnit: 40000 }))).toBe('FORBIDDEN');
    // And the side whose turn it is rejects rather than withdraws.
    expect(await failureCode(() => withdrawOffer(bid.id, 'farmer', farmer.id))).toBe('USE_REJECT');
    expect(await failureCode(() => counterOffer(bid.id, 'farmer', farmer.id, { pricePerUnit: 0 }))).toBe('INVALID_PRICE');

    // Pretend the bid has been sitting a while, so a restarted clock is visible.
    (await db.update(offers).set({ expiresAt: Date.now() + 60_000 }).where(eq(offers.id, bid.id)));
    const t0 = Date.now();
    const farmerCounter = await counterOffer(bid.id, 'farmer', farmer.id, { units: 3, pricePerUnit: 42000 });
    expect(farmerCounter).toMatchObject({ turn: 'buyer', proposedBy: 'farmer', units: 3, pricePerUnit: 42000 });
    expect(farmerCounter.expiresAt!).toBeGreaterThanOrEqual(t0 + ONION_TTL_MS);
    expect(await buyerAlerts(buyer.id, 'notif.farmerCountered', lot.id)).toHaveLength(1);

    expect(await failureCode(() => counterOffer(bid.id, 'farmer', farmer.id, { pricePerUnit: 43000 }))).toBe('NOT_YOUR_TURN');
    expect(await failureCode(() => acceptProposal(bid.id, 'farmer', farmer.id))).toBe('NOT_YOUR_TURN');

    const t1 = Date.now();
    const buyerCounter = await counterOffer(bid.id, 'buyer', buyer.id, { pricePerUnit: 40000 });
    expect(buyerCounter).toMatchObject({ turn: 'farmer', proposedBy: 'buyer', units: 3, pricePerUnit: 40000 });
    expect(buyerCounter.expiresAt!).toBeGreaterThanOrEqual(t1 + ONION_TTL_MS);
    expect(await smsTo(farmer.phone, 'sms.counterReceived')).toHaveLength(1);

    // Waiting on the farmer now: only the buyer (the waiting side) may withdraw.
    expect(await failureCode(() => withdrawOffer(bid.id, 'farmer', farmer.id))).toBe('USE_REJECT');
    const withdrawn = await withdrawOffer(bid.id, 'buyer', buyer.id);
    expect(withdrawn).toMatchObject({ status: 'withdrawn', turn: null });
    expect(await failureCode(() => acceptProposal(bid.id, 'farmer', farmer.id))).toBe('OFFER_CLOSED');

    const history = (await describeOffer(await getOffer(bid.id))).history.map((h) => ({
      by: h.by,
      action: h.action,
      units: h.units,
      pricePerUnit: h.pricePerUnit,
      previousPricePerUnit: h.previousPricePerUnit,
    }));
    expect(history).toEqual([
      { by: 'buyer', action: 'bid', units: 2, pricePerUnit: 38000, previousPricePerUnit: null },
      { by: 'farmer', action: 'counter', units: 3, pricePerUnit: 42000, previousPricePerUnit: 38000 },
      { by: 'buyer', action: 'counter', units: 3, pricePerUnit: 40000, previousPricePerUnit: 42000 },
      { by: 'buyer', action: 'withdraw', units: null, pricePerUnit: null, previousPricePerUnit: null },
    ]);
  });

  it('lets the side whose turn it is reject, which ends the thread and tells the buyer', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 30000 });
    const rejected = await rejectOffer(bid.id, 'farmer', farmer.id);
    expect(rejected).toMatchObject({ status: 'rejected', turn: null });
    expect(await buyerAlerts(buyer.id, 'notif.offerRejected', lot.id)).toHaveLength(1);
    // A closed thread no longer blocks a fresh bid.
    expect(await failureCode(() => placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 33000 }))).toBeUndefined();
  });
});

describe('accepting creates the order', () => {
  it('makes an ACCEPTED contract for exactly units × price, starts the hold and takes the bags off the listing', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    // An odd price: the exact total (3 × 33333 = 99999) differs from any per-kg rounding.
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 3, pricePerUnit: 33333 });

    const { offer, contract: made } = await acceptOfferThread(bid.id, 'farmer', farmer.id);
    const contract = made!;
    expect(contract.state).toBe('ACCEPTED');
    expect(contract.agreedTotal).toBe(99999);
    expect(contract.holdAmount).toBe(99999);
    expect(contract.quantityKg).toBe(3 * BAG_KG);
    expect(contract).toMatchObject({ lotId: lot.id, buyerId: buyer.id, farmerId: farmer.id });

    const hold = (await db.select().from(payments).where(and(eq(payments.contractId, contract.id), eq(payments.direction, 'collection'))));
    expect(hold).toHaveLength(1);
    expect(hold[0]!.amount).toBe(99999);

    expect(offer).toMatchObject({ status: 'accepted', turn: null, contractId: contract.id });
    expect((await describeOffer(offer)).history.at(-1)).toMatchObject({ by: 'farmer', action: 'accept' });

    const after = await getLot(lot.id);
    expect(after.remainingKg).toBe(7 * BAG_KG);
    expect(after.status).toBe('registered'); // bags left: still on the market
    expect(unitsAvailable(after)).toBe(7);

    expect((await smsTo(farmer.phone, 'sms.offerAgreed')).some((s) => s.lotId === lot.id)).toBe(true);
    expect(await buyerAlerts(buyer.id, 'notif.dealAgreed', lot.id)).toHaveLength(1);

    await pollPaymentsOnce();
    expect((await getContract(contract.id)).state).toBe('FUNDS_HELD');
  });

  it('takes a listing off the market when the last bag is sold', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 2);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 40000 });
    await acceptOfferThread(bid.id, 'farmer', farmer.id);
    expect(await getLot(lot.id)).toMatchObject({ remainingKg: 0, status: 'contracted' });
  });

  it('lets the buyer accept a farmer counter', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });
    await counterOffer(bid.id, 'farmer', farmer.id, { pricePerUnit: 41000 });
    const { contract: made } = await acceptOfferThread(bid.id, 'buyer', buyer.id);
    const contract = made!;
    expect(contract.agreedTotal).toBe(2 * 41000);
  });
});

describe('many buyers on one listing', () => {
  it('lets several buyers bid; the first acceptance wins and a later one that no longer fits is refused plainly', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 4);
    const first = await testBuyer();
    const second = await newBuyer('Kumasi Onion Traders');

    const bidA = await placeBid({ buyerId: first.id, lotId: lot.id, units: 3, pricePerUnit: 38000 });
    const bidB = await placeBid({ buyerId: second.id, lotId: lot.id, units: 3, pricePerUnit: 39000 });
    expect(bidA.status).toBe('open');
    expect(bidB.status).toBe('open');

    await acceptOfferThread(bidA.id, 'farmer', farmer.id);
    expect((await getLot(lot.id)).remainingKg).toBe(1 * BAG_KG);

    const refused = await failure(() => acceptProposal(bidB.id, 'farmer', farmer.id));
    expect(refused.code).toBe('NOT_ENOUGH_LEFT');
    expect(refused.message).toMatch(/Only 1 50kg bag left/);
    // Nothing moved: the losing thread is still open for a smaller counter.
    expect(await getOffer(bidB.id)).toMatchObject({ status: 'open', turn: 'farmer' });
    expect((await getLot(lot.id)).remainingKg).toBe(1 * BAG_KG);

    const smaller = await counterOffer(bidB.id, 'farmer', farmer.id, { units: 1, pricePerUnit: 39000 });
    expect(smaller.turn).toBe('buyer');
  });
});

describe('a farmer offers on a buyer request', () => {
  it('passes the turn to the buyer and holds that many kg of the request', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(300, { engine: false });
    expect((await getDemand(request.id)).remainingKg).toBe(300); // the engine left it alone

    const offer = await offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 4, pricePerUnit: 36000 });
    expect(offer).toMatchObject({ turn: 'buyer', proposedBy: 'farmer', demandId: request.id, buyerId: buyer.id, heldDemandKg: 200 });
    expect(await getDemand(request.id)).toMatchObject({ remainingKg: 100, status: 'partially_matched' });
    expect(await buyerAlerts(buyer.id, 'notif.farmerOffered', lot.id)).toHaveLength(1);

    expect(await failureCode(() => offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 1, pricePerUnit: 36000 }))).toBe(
      'OFFER_EXISTS',
    );
    // A request-held thread may shrink in the haggle but never grow past what it holds.
    expect(await failureCode(() => counterOffer(offer.id, 'buyer', buyer.id, { units: 5, pricePerUnit: 35000 }))).toBe('MORE_THAN_NEEDED');
  });

  it('refuses more than the request still needs, and a different crop', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(120, { engine: false });

    const tooMuch = await failure(() => offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 3, pricePerUnit: 36000 }));
    expect(tooMuch.code).toBe('MORE_THAN_NEEDED');
    expect(tooMuch.message).toMatch(/120kg/);

    const pepper = await registerLot({ farmerId: farmer.id, commodityCode: 'PEPPER', unitCode: 'SACK', unitQty: 2, declaredBand: 'B', channel: 'web' });
    try {
      expect(await failureCode(() => offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: pepper.id, units: 1, pricePerUnit: 36000 }))).toBe(
        'WRONG_CROP',
      );
    } finally {
      await withdrawLot(pepper.id, farmer.id); // keep the pepper market clean for other suites
    }

    const other = await newFarmer('Not The Owner');
    expect(await failureCode(() => offerOnRequest({ farmerId: other.id, demandId: request.id, lotId: lot.id, units: 1, pricePerUnit: 36000 }))).toBe(
      'FORBIDDEN',
    );
    expect((await getDemand(request.id)).remainingKg).toBe(120);
  });

  it('gives the held kg back when the buyer rejects or the farmer withdraws', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(300, { engine: false });

    const first = await offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 4, pricePerUnit: 36000 });
    expect((await getDemand(request.id)).remainingKg).toBe(100);
    await rejectOffer(first.id, 'buyer', buyer.id);
    expect(await getDemand(request.id)).toMatchObject({ remainingKg: 300, status: 'open' });
    expect(await smsTo(farmer.phone, 'sms.offerEnded')).toHaveLength(1);

    const second = await offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 6, pricePerUnit: 36000 });
    expect((await getDemand(request.id)).remainingKg).toBe(0);
    expect((await getDemand(request.id)).status).toBe('fulfilled');
    await withdrawOffer(second.id, 'farmer', farmer.id);
    expect(await getDemand(request.id)).toMatchObject({ remainingKg: 300, status: 'open' });
    expect(await buyerAlerts(buyer.id, 'notif.offerWithdrawn', lot.id)).toHaveLength(1);
  });

  it('consumes the held kg when the buyer accepts, linking the order to the request', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(300, { engine: false });

    const offer = await offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 4, pricePerUnit: 36000 });
    const { contract } = await acceptOfferThread(offer.id, 'buyer', buyer.id);
    expect(contract).toMatchObject({ state: 'ACCEPTED', demandId: request.id, quantityKg: 200, agreedTotal: 4 * 36000 });
    expect(await getDemand(request.id)).toMatchObject({ remainingKg: 100, status: 'partially_matched' });
    expect((await getOffer(offer.id)).heldDemandKg).toBe(0);
    expect((await getLot(lot.id)).remainingKg).toBe(300);
  });

  it('gives back the part of the hold a shrinking counter no longer needs', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(300, { engine: false });

    const offer = await offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 4, pricePerUnit: 36000 });
    await counterOffer(offer.id, 'buyer', buyer.id, { units: 2, pricePerUnit: 35000 });
    await acceptOfferThread(offer.id, 'farmer', farmer.id);
    expect((await getDemand(request.id)).remainingKg).toBe(200); // 300 − the 100kg actually ordered
  });
});

describe('the matching engine', () => {
  it('turns a fitting request into a bid in whole units at the request price for the declared grade', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10, 'A');
    const request = await onionRequest(230); // 4.6 bags' worth — the engine offers 4

    const terms = demandPriceTerms(request);
    const engineOffers = (await db.select().from(offers).where(eq(offers.demandId, request.id)));
    expect(engineOffers).toHaveLength(1);
    const offer = engineOffers[0]!;
    expect(offer).toMatchObject({
      lotId: lot.id,
      buyerId: buyer.id,
      turn: 'farmer',
      proposedBy: 'buyer',
      units: 4,
      pricePerUnit: terms.A! * BAG_KG,
      heldDemandKg: 4 * BAG_KG,
    });
    expect(Number.isInteger(offer.units)).toBe(true);
    expect(await getDemand(request.id)).toMatchObject({ remainingKg: 30, status: 'partially_matched' });
    expect((await describeOffer(offer)).history[0]).toMatchObject({ by: 'system', action: 'bid', channel: 'system' });
    expect(await smsTo(farmer.phone, 'sms.bidReceived')).toHaveLength(1);
  });

  it('gives a listing one shot per request: after a reject the same lot is not offered again', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(200);
    const offer = (await db.select().from(offers).where(and(eq(offers.demandId, request.id), eq(offers.lotId, lot.id))))[0]!;
    expect(offer.units).toBe(4);

    await rejectOffer(offer.id, 'farmer', farmer.id);
    expect(await getDemand(request.id)).toMatchObject({ remainingKg: 200, status: 'open' });

    await runMatching({ demandId: request.id });
    await runMatching();
    const threads = (await db.select().from(offers).where(and(eq(offers.demandId, request.id), eq(offers.lotId, lot.id))));
    expect(threads).toHaveLength(1);
    expect(threads[0]!.status).toBe('rejected');

    // The freed kilograms flow to a different listing instead.
    const otherLot = await onionLot((await newFarmer('Next Farmer')).id, 10);
    const next = (await db.select().from(offers).where(and(eq(offers.demandId, request.id), eq(offers.lotId, otherLot.id))));
    expect(next).toHaveLength(1);
    expect(next[0]!.units).toBe(4);
  });

  it('refuses a request whose prices are not sane, so it cannot stop matching for every listing of the crop', async () => {
    const request = (prices: { basePricePerKg?: number; priceTerms?: Record<string, number> }, minBand: 'A' | 'C' = 'C') => async () =>
      createDemand({
        buyerId: (await testBuyer()).id,
        commodityCode: 'ONION',
        quantityKg: 100,
        minBand,
        ...prices,
        windowStart: Date.now(),
        windowEnd: Date.now() + DAY,
        regionCode: 'NORTHERN',
      });
    // Band A is base / 0.7 here: above the largest safe whole number once expanded.
    expect(await failureCode(request({ basePricePerKg: 9e15 }))).toBe('INVALID_PRICE_TERMS');
    // Above GHS 1,000 a kg, the same ceiling the price recorder uses.
    expect(await failureCode(request({ basePricePerKg: 100_001 }, 'A'))).toBe('INVALID_PRICE_TERMS');
    // Said in cedis, and why a price under the limit can still be refused.
    expect((await failure(request({ basePricePerKg: 75_000 }))).message).toMatch(/GHS 1000\.00 a kg.*better grades/);
    const own = await failure(request({ priceTerms: { A: 200_000, B: 900, C: 700, REJECT: 0 } }));
    expect(own.code).toBe('INVALID_PRICE_TERMS');
    expect(own.message).not.toMatch(/priced up/); // the buyer set each grade's price: nothing was scaled

    const lot = await onionLot((await newFarmer()).id, 10);
    expect(lot.status).toBe('registered');
    expect(await db.select().from(demands).where(and(eq(demands.commodityId, lot.commodityId), eq(demands.status, 'open')))).toHaveLength(0);
  });

  it('a bid on a request cannot be accepted once the delivery window has closed', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(200);
    const offer = (await db.select().from(offers).where(and(eq(offers.demandId, request.id), eq(offers.lotId, lot.id))))[0]!;
    // The window ends while the bid's own clock still runs.
    await db.update(demands).set({ windowEnd: Date.now() - 60_000 }).where(eq(demands.id, request.id));

    expect(await failureCode(() => acceptProposal(offer.id, 'farmer', farmer.id))).toBe('REQUEST_CLOSED');
    // Nor kept alive by countering: every counter would restart the bid's clock.
    expect(await failureCode(() => counterOffer(offer.id, 'farmer', farmer.id, { pricePerUnit: offer.pricePerUnit + 1000 }))).toBe('REQUEST_CLOSED');
    expect((await getOffer(offer.id)).status).toBe('open');
  });

  it("a bid on a request runs no longer than the request's window", async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const windowEnd = Date.now() + 60 * 60 * 1000; // an hour left; an onion bid's own clock is 12 hours
    const request = await createDemand({
      buyerId: (await testBuyer()).id,
      commodityCode: 'ONION',
      quantityKg: 200,
      minBand: 'B',
      basePricePerKg: 700,
      windowStart: Date.now(),
      windowEnd,
      regionCode: 'NORTHERN',
    });
    const offer = (await db.select().from(offers).where(and(eq(offers.demandId, request.id), eq(offers.lotId, lot.id))))[0]!;
    expect(offer.expiresAt).toBeLessThanOrEqual(windowEnd);

    const countered = await counterOffer(offer.id, 'farmer', farmer.id, { pricePerUnit: offer.pricePerUnit + 1000 });
    expect(countered.expiresAt).toBeLessThanOrEqual(windowEnd);
  });

  it('one unreadable stored request does not stop new listings from being matched to the others', async () => {
    const broken = await onionRequest(100);
    const good = await onionRequest(200);
    // A row written before requests were checked, or by hand.
    await db.update(demands).set({ priceTerms: JSON.stringify({ A: 1e17, B: 1e17, C: 1e17, REJECT: 0 }) }).where(eq(demands.id, broken.id));

    const lot = await onionLot((await newFarmer()).id, 10);
    expect(lot.status).toBe('registered');
    expect(await db.select().from(offers).where(and(eq(offers.demandId, good.id), eq(offers.lotId, lot.id)))).toHaveLength(1);

    // The sweep's full pass still matches the rest, then reports the failure.
    await expect(runMatching()).rejects.toThrow(/1 request could not be matched/);
  });
});

describe('expiry and reminders (sweepOffers)', () => {
  it('expires a proposal past its clock and returns the request kg it held', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(300, { engine: false });
    const offer = await offerOnRequest({ farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 4, pricePerUnit: 36000 });
    expect((await getDemand(request.id)).remainingKg).toBe(100);

    // Move this one proposal's clock into the past rather than the sweep's clock
    // into the future, so no other suite's open offers are swept along.
    (await db.update(offers).set({ expiresAt: Date.now() - 1000 }).where(eq(offers.id, offer.id)));
    const result = await sweepOffers(Date.now());
    expect(result.expired).toBeGreaterThanOrEqual(1);

    expect(await getOffer(offer.id)).toMatchObject({ status: 'expired', turn: null });
    expect((await describeOffer(await getOffer(offer.id))).history.at(-1)).toMatchObject({ by: 'system', action: 'expire' });
    expect(await getDemand(request.id)).toMatchObject({ remainingKg: 300, status: 'open' });
    // The farmer's proposal was waiting on the buyer, so both are told the buyer let it lapse.
    expect(await buyerAlerts(buyer.id, 'notif.proposalLapsed', lot.id)).toHaveLength(1);
    expect(await smsTo(farmer.phone, 'sms.proposalLapsed')).toHaveLength(1);
  });

  it('tells the farmer when a bid they did not answer lapses', async () => {
    const buyer = await newBuyer('Lapse Traders');
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const offer = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 40000 });
    (await db.update(offers).set({ expiresAt: Date.now() - 1000 }).where(eq(offers.id, offer.id)));
    await sweepOffers(Date.now());

    expect((await getOffer(offer.id)).status).toBe('expired');
    expect(await buyerAlerts(buyer.id, 'notif.offerLapsed', lot.id)).toHaveLength(1);
    expect(await smsTo(farmer.phone, 'sms.offerLapsed')).toHaveLength(1);
  });

  it('ends the other bids on a listing the moment it sells out', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 4);
    const winner = await newBuyer('Sellout Winner');
    const loser = await newBuyer('Sellout Late');
    const won = await placeBid({ buyerId: winner.id, lotId: lot.id, units: 4, pricePerUnit: 40000 });
    const late = await placeBid({ buyerId: loser.id, lotId: lot.id, units: 2, pricePerUnit: 41000 });

    await acceptProposal(won.id, 'farmer', farmer.id);

    expect((await getOffer(late.id)).status).toBe('withdrawn');
    expect(await buyerAlerts(loser.id, 'notif.listingClosed', lot.id)).toHaveLength(1);
  });

  it('refuses a move on a lapsed proposal and closes it', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });
    (await db.update(offers).set({ expiresAt: Date.now() - 1000 }).where(eq(offers.id, bid.id)));
    expect(await failureCode(() => acceptProposal(bid.id, 'farmer', farmer.id))).toBe('OFFER_EXPIRED');
    expect((await getOffer(bid.id)).status).toBe('expired');
    expect((await getLot(lot.id)).remainingKg).toBe(10 * BAG_KG);
  });

  it('reminds a farmer once when a buyer has waited longer than the reminder delay', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });

    await sweepOffers(Date.now());
    expect(await smsTo(farmer.phone, 'sms.offerReminder')).toHaveLength(0); // fresh: no nudge yet

    (await db.update(offers)
            .set({ proposedAt: Date.now() - OFFER_REMINDER_AFTER_MS - 60_000 })
            .where(eq(offers.id, bid.id)));
    await sweepOffers(Date.now());
    await sweepOffers(Date.now());
    const reminders = await smsTo(farmer.phone, 'sms.offerReminder');
    expect(reminders).toHaveLength(1);
    expect(reminders[0]!.lotId).toBe(lot.id);
    expect((await getOffer(bid.id)).status).toBe('open'); // a reminder, not an expiry
  });
});

describe('grading an agreed deal', () => {
  it('pays the agreed total whatever the grade', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10, 'A');
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 3, pricePerUnit: 33333 });
    const { contract: made } = await acceptOfferThread(bid.id, 'farmer', farmer.id);
    const contract = made!;
    await pollPaymentsOnce();
    expect((await getContract(contract.id)).state).toBe('FUNDS_HELD');

    await confirmPickup(contract.id, { type: 'farmer', id: farmer.id });
    const photo = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 170, g: 120, b: 70 } } })
      .jpeg()
      .toBuffer();
    await addPhoto({ contractId: contract.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });

    verdicts.push('C'); // worse than the A the farmer declared
    await runGrading(contract.id);
    const graded = await getContract(contract.id);
    expect(graded.state).toBe('GRADED');
    expect(graded.finalGrade).toBe('C');
    expect(graded.finalAmount).toBe(99999);
  });
});

describe('managing a listing', () => {
  it('stores the new listing fields and sets an expiry', async () => {
    const farmer = await newFarmer();
    const harvestedAt = Date.now() - 2 * DAY;
    const before = Date.now();
    const lot = await registerLot({
          farmerId: farmer.id,
          commodityCode: 'ONION',
          unitCode: 'BAG_50KG',
          unitQty: 6,
          declaredBand: 'B',
          askingPricePerUnit: 40000,
          harvestedAt,
          community: '  Tolon ',
          landmark: 'behind the Methodist school',
          channel: 'web',
        });
    expect(lot).toMatchObject({ askingPricePerUnit: 40000, askingPricePerKg: 800, harvestedAt, community: 'Tolon', landmark: 'behind the Methodist school' });
    expect(lot.expiresAt!).toBeGreaterThanOrEqual(before + config.LISTING_TTL_DAYS * DAY);

    expect(
      await failureCode(() =>
        registerLot({ farmerId: farmer.id, commodityCode: 'ONION', unitCode: 'BAG_50KG', unitQty: 1, declaredBand: 'B', harvestedAt: Date.now() + 3 * DAY }),
      ),
    ).toBe('INVALID_HARVEST_DATE');
  });

  it('updateLot stores the price both ways, renews the listing, and will not drop below what is sold', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    expect(lot.askingPricePerUnit).toBeNull();

    const priced = await updateLot(lot.id, farmer.id, { askingPricePerUnit: 45000 });
    expect(priced).toMatchObject({ askingPricePerUnit: 45000, askingPricePerKg: 900 });

    // About to lapse and already warned: any change renews it for a full term.
    (await db.update(lots).set({ expiresAt: Date.now() + DAY, expiryWarnedAt: Date.now() }).where(eq(lots.id, lot.id)));
    const before = Date.now();
    const renewed = await updateLot(lot.id, farmer.id, { community: 'Savelugu' });
    expect(renewed.community).toBe('Savelugu');
    expect(renewed.expiresAt!).toBeGreaterThanOrEqual(before + config.LISTING_TTL_DAYS * DAY);
    expect(renewed.expiryWarnedAt).toBeNull();

    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 6, pricePerUnit: 44000 });
    await acceptOfferThread(bid.id, 'farmer', farmer.id);
    expect((await getLot(lot.id)).remainingKg).toBe(4 * BAG_KG);

    const below = await failure(() => updateLot(lot.id, farmer.id, { units: 5 }));
    expect(below.code).toBe('BELOW_SOLD');
    expect(below.message).toMatch(/^6 are already sold/);

    const resized = await updateLot(lot.id, farmer.id, { units: 8 });
    expect(resized).toMatchObject({ unitQty: 8, quantityKg: 8 * BAG_KG, remainingKg: 2 * BAG_KG });
    expect(await failureCode(() => updateLot(lot.id, farmer.id, { units: 0 }))).toBe('INVALID_UNITS');
    expect(await failureCode(async () => updateLot(lot.id, (await newFarmer('Intruder')).id, { askingPricePerUnit: 1 }))).toBe('FORBIDDEN');
  });

  it('markLotSold closes open threads, tells their buyers and takes the listing off the market', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const first = await testBuyer();
    const second = await newBuyer('Tamale Fresh');
    const a = await placeBid({ buyerId: first.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });
    const b = await placeBid({ buyerId: second.id, lotId: lot.id, units: 3, pricePerUnit: 39000 });

    const sold = await markLotSold(lot.id, farmer.id);
    expect(sold).toMatchObject({ status: 'sold', remainingKg: 0 });
    expect((await getOffer(a.id)).status).toBe('withdrawn');
    expect((await getOffer(b.id)).status).toBe('withdrawn');
    expect(await buyerAlerts(first.id, 'notif.listingClosed', lot.id)).toHaveLength(1);
    expect(await buyerAlerts(second.id, 'notif.listingClosed', lot.id)).toHaveLength(1);
    expect(await failureCode(() => placeBid({ buyerId: first.id, lotId: lot.id, units: 1, pricePerUnit: 38000 }))).toBe('LOT_CLOSED');
    expect(await failureCode(() => markLotSold(lot.id, farmer.id))).toBe('LOT_CLOSED');
  });

  it('withdrawLot closes open threads and tells their buyers too', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });

    expect(await withdrawLot(lot.id, farmer.id)).toMatchObject({ status: 'withdrawn', remainingKg: 0 });
    expect((await getOffer(bid.id)).status).toBe('withdrawn');
    expect(await buyerAlerts(buyer.id, 'notif.listingClosed', lot.id)).toHaveLength(1);
    expect(await failureCode(() => placeBid({ buyerId: buyer.id, lotId: lot.id, units: 1, pricePerUnit: 38000 }))).toBe('LOT_CLOSED');
  });

  it('sweepListings warns once two days before the end, then expires the listing and its open threads', async () => {
    const buyer = await testBuyer();
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 38000 });

    // Three days out: not yet.
    (await db.update(lots).set({ expiresAt: Date.now() + 3 * DAY }).where(eq(lots.id, lot.id)));
    await sweepListings(Date.now());
    expect(await smsTo(farmer.phone, 'sms.listingExpiring')).toHaveLength(0);

    // Inside the two-day window: one warning, however often the sweep runs.
    (await db.update(lots).set({ expiresAt: Date.now() + DAY }).where(eq(lots.id, lot.id)));
    await sweepListings(Date.now());
    await sweepListings(Date.now());
    const warnings = await smsTo(farmer.phone, 'sms.listingExpiring');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.message).toContain(lot.lotCode);
    expect((await getLot(lot.id)).status).toBe('registered');

    // Past the end: expired, farmer told, the open bid closed with it.
    (await db.update(lots).set({ expiresAt: Date.now() - 1000 }).where(eq(lots.id, lot.id)));
    await sweepListings(Date.now());
    expect((await getLot(lot.id)).status).toBe('expired');
    expect(await smsTo(farmer.phone, 'sms.listingExpired')).toHaveLength(1);
    expect((await getOffer(bid.id)).status).toBe('expired');
    expect(await buyerAlerts(buyer.id, 'notif.listingClosed', lot.id)).toHaveLength(1);
    expect(await failureCode(() => placeBid({ buyerId: buyer.id, lotId: lot.id, units: 1, pricePerUnit: 38000 }))).toBe('LOT_CLOSED');
  });
});

describe('a double tap', () => {
  it('two bids sent at once by one buyer make one offer, not two', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const buyer = await newBuyer('Double Tap Traders');
    const results = await Promise.allSettled([
      placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 36000 }),
      placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 36000 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'OFFER_EXISTS' });
    const open = await db.select().from(offers).where(and(eq(offers.lotId, lot.id), eq(offers.buyerId, buyer.id), eq(offers.status, 'open')));
    expect(open).toHaveLength(1);
  });

  it('a farmer’s offer on a request sent twice at once holds the kilos once', async () => {
    const farmer = await newFarmer();
    const lot = await onionLot(farmer.id, 10);
    const request = await onionRequest(300, { engine: false });
    const input = { farmerId: farmer.id, demandId: request.id, lotId: lot.id, units: 2, pricePerUnit: 36000 };
    const results = await Promise.allSettled([offerOnRequest(input), offerOnRequest(input)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'OFFER_EXISTS' });
    const open = await db.select().from(offers).where(and(eq(offers.lotId, lot.id), eq(offers.demandId, request.id), eq(offers.status, 'open')));
    expect(open).toHaveLength(1);
    expect((await getDemand(request.id)).remainingKg).toBe(200); // 300 − one offer's 100kg
  });
});
