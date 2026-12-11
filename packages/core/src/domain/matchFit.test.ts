import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDemand } from './demands';
import { registerFarmer } from './farmers';
import { registerLot } from './lots';
import { db } from '../db/client';
import { demands, lots as lotsTable } from '../db/schema';
import { eq } from 'drizzle-orm';
import {
  MAX_PRICE_GAP_PCT,
  PRICE_GAP_PENALTY_CAP,
  PRICE_WITHIN_BONUS,
  assessMatch,
  compareRanked,
  listCandidatesForDemand,
  listMatchesWithFit,
  rankScore,
  type AssessInput,
} from './matchFit';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { acceptFor, testBuyer } from '../testing/fixtures';
import type { ClockConfig } from './types';

beforeAll(() => setPaymentProvider(new MockPaymentProvider(0)));
afterAll(() => setPaymentProvider(null));

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const storableClock: ClockConfig = { offerTtlMinutes: 1440, distanceDecayKm: 300, allowsForward: true, maxWindowDays: 60 };

/** A listing that fits the request in every way and says everything about itself. */
const lot: AssessInput['lot'] = {
  commodityId: 'c1',
  status: 'registered',
  remainingKg: 500,
  declaredBand: 'B',
  qualityDeclared: true,
  readyDate: now,
  askingPricePerKg: 360,
  askingPricePerUnit: null,
  gpsLat: 7.9,
  gpsLng: -1.0,
  community: 'Tolon',
  expiresAt: null,
};
const demand: AssessInput['demand'] = { commodityId: 'c1', minBand: 'B', windowStart: now, windowEnd: now + 7 * DAY, remainingKg: 500 };
const terms = { A: 410, B: 360, C: 280, REJECT: 0 };
const noPrices = { A: 0, B: 0, C: 0, REJECT: 0 }; // a price of zero is no price stated
const unit = { isInformal: false, kgPerUnit: 50, name: 'Bag' };
const assess = (over: { lot?: Partial<AssessInput['lot']>; unit?: AssessInput['unit']; distanceKm?: number } = {}) =>
  assessMatch({ lot: { ...lot, ...over.lot }, demand, terms, unit: over.unit ?? unit, distanceKm: over.distanceKm ?? 40, clock: storableClock, now });

describe('assessMatch: price', () => {
  it('is exact, and within range, when the ask is at or under the buyer maximum', () => {
    const a = assess({ lot: { askingPricePerKg: 340 } });
    expect(a.fit).toBe('exact');
    expect(a.gaps).toEqual([]);
    expect(a.priceWithin).toBe(true);
    expect(a.explain).toBe('Asks GHS 3.40 per kg; the request allows up to GHS 3.60. Quantity matches.');
    expect(assess().fit).toBe('exact'); // asking exactly the maximum is within it
  });

  it('is a partial match with the percent apart when the ask is just above the maximum', () => {
    const a = assess({ lot: { askingPricePerKg: 400 } });
    expect(a.fit).toBe('partial');
    expect(a.excluded).toBeNull();
    expect(a.gaps).toHaveLength(1);
    expect(a.gaps[0]).toMatchObject({ kind: 'price', numbers: { askingPerKg: 400, maxPerKg: 360, pct: 11.1 } });
    expect(a.gaps[0]!.sentence).toBe('Asks 11% more than the request allows: GHS 4.00 per kg against up to GHS 3.60.');
    expect(a.explain).toBe('Asks GHS 4.00 per kg; the request allows up to GHS 3.60, 11% apart. Quantity matches.');
  });

  it('leaves out an ask far above the maximum, but not one exactly at the limit', () => {
    const far = assess({ lot: { askingPricePerKg: 500 } }); // 38.9% above
    expect(far.excluded).toBe('priceFar');
    expect(far.fit).toBe('partial');
    const atLimit = assess({ lot: { askingPricePerKg: 486 } }); // exactly 35% above 360
    expect(atLimit.priceGapPct).toBe(MAX_PRICE_GAP_PCT);
    expect(atLimit.excluded).toBeNull();
  });

  it('reads the per-unit ask when there is no per-kg figure', () => {
    const a = assess({ lot: { askingPricePerKg: null, askingPricePerUnit: 20_000 } }); // GHS 200 a 50kg bag
    expect(a.askingPerKg).toBe(400);
    expect(a.gaps[0]!.kind).toBe('price');
  });

  it('prices a lot never asked about quality at the lowest grade the buyer takes', () => {
    const a = assess({ lot: { declaredBand: 'A', qualityDeclared: false, askingPricePerKg: 380 } });
    expect(a.maxPerKg).toBe(360); // not the grade-A price
    expect(a.gaps[0]!.kind).toBe('price');
  });

  it('prices a declared grade at its own rate', () => {
    const a = assess({ lot: { declaredBand: 'A', askingPricePerKg: 400 } });
    expect(a.maxPerKg).toBe(410);
    expect(a.fit).toBe('exact');
  });
});

describe('assessMatch: what is missing is not a gap', () => {
  it('no asking price: missing, not a gap', () => {
    const a = assess({ lot: { askingPricePerKg: null } });
    expect(a.fit).toBe('exact');
    expect(a.gaps).toEqual([]);
    expect(a.missing.map((m) => m.kind)).toEqual(['askingPrice']);
    expect(a.missing[0]).toMatchObject({ key: 'match.missing.askingPrice', sentence: 'Ask the farmer for the asking price.' });
    expect(a.explain).toBe('No asking price yet; the request allows up to GHS 3.60. Quantity matches.');
  });

  it('no maximum for the grade: missing, not a gap', () => {
    const a = assessMatch({ lot: { ...lot }, demand, terms: noPrices, unit, now });
    expect(a.fit).toBe('exact');
    expect(a.missing.map((m) => m.kind)).toEqual(['maxPrice']);
    expect(a.explain).toBe('Asks GHS 3.60 per kg; the request states no price for this grade. Quantity matches.');
  });

  it('neither price known says so', () => {
    const a = assessMatch({ lot: { ...lot, askingPricePerKg: null }, demand, terms: noPrices, unit, now });
    expect(a.missing.map((m) => m.kind)).toEqual(['askingPrice', 'maxPrice']);
    expect(a.explain).toContain('No asking price and no request price are stated yet.');
  });

  it('quality never declared: missing, not a gap, and the grade floor does not exclude', () => {
    const a = assess({ lot: { declaredBand: 'C', qualityDeclared: false, askingPricePerKg: 300 } });
    expect(a.gaps.map((g) => g.kind)).toEqual([]);
    expect(a.missing.map((m) => m.kind)).toEqual(['quality']);
    expect(a.excluded).toBeNull();
  });

  it('no GPS and no community: location missing; either one is enough', () => {
    expect(assess({ lot: { gpsLat: null, gpsLng: null, community: null } }).missing.map((m) => m.kind)).toEqual(['location']);
    expect(assess({ lot: { gpsLat: null, gpsLng: null, community: 'Tolon' } }).missing).toEqual([]);
    expect(assess({ lot: { gpsLat: 7.9, gpsLng: -1, community: null } }).missing).toEqual([]);
  });

  it('a ready date that is not a date is missing', () => {
    expect(assess({ lot: { readyDate: Number.NaN } }).missing.map((m) => m.kind)).toEqual(['readyDate']);
  });
});

describe('assessMatch: other gaps', () => {
  it('partial quantity says how many kilograms are short; a bigger lot is fine', () => {
    const a = assess({ lot: { remainingKg: 300 } });
    expect(a.fit).toBe('partial');
    expect(a.gaps[0]).toMatchObject({ kind: 'quantity', numbers: { supplyKg: 300, wantedKg: 500, shortKg: 200 }, sentence: 'Covers 300 of 500 kg, 200 kg short.' });
    expect(a.explain).toBe('Asks GHS 3.60 per kg; the request allows up to GHS 3.60. Covers 300 of 500 kg, 200 kg short.');
    expect(assess({ lot: { remainingKg: 900 } }).fit).toBe('exact');
  });

  it('a grade below the lowest the buyer takes is a gap and a hard filter', () => {
    const a = assess({ lot: { declaredBand: 'C', askingPricePerKg: 250 } });
    expect(a.gaps.map((g) => g.kind)).toContain('grade');
    expect(a.excluded).toBe('grade');
  });

  it('ready after the needed-by date is a gap with the days late (and outside the window)', () => {
    const a = assess({ lot: { readyDate: now + 10 * DAY } }); // window closes at day 7
    expect(a.gaps.find((g) => g.kind === 'readyDate')).toMatchObject({ numbers: { days: 3 } });
    expect(a.excluded).toBe('window');
    expect(assess({ lot: { readyDate: now + 5 * DAY } }).gaps).toEqual([]);
  });

  it('a distance beyond the crop reach is a gap but the lot stays a candidate', () => {
    const a = assess({ distanceKm: 420 });
    expect(a.gaps).toHaveLength(1);
    expect(a.gaps[0]).toMatchObject({ kind: 'distance', numbers: { distanceKm: 420, reachKm: 300 } });
    expect(a.excluded).toBeNull();
    expect(a.fit).toBe('partial');
  });

  it('an informal unit with no usable weight is a gap and quantity is not judged', () => {
    const a = assess({ unit: { isInformal: true, kgPerUnit: 0, name: 'Basket' }, lot: { remainingKg: 0.0001 } });
    expect(a.gaps.map((g) => g.kind)).toEqual(['unit']);
    expect(a.gaps[0]!.sentence).toBe('Sold by the Basket, and the weight of one Basket is not known.');
    expect(a.missing.map((m) => m.kind)).toContain('unitWeight');
  });

  it('an informal unit with a typical weight asks for the weight but is not a gap', () => {
    const a = assess({ unit: { isInformal: true, kgPerUnit: 25, name: 'Basket' } });
    expect(a.gaps).toEqual([]);
    expect(a.fit).toBe('exact');
    expect(a.missing).toEqual([{ kind: 'unitWeight', key: 'match.missing.unitWeight', sentence: 'Ask the farmer what one Basket weighs; the listing uses a typical weight.' }]);
  });
});

describe('assessMatch: hard filters stay', () => {
  it('excludes a wrong crop, a lapsed listing, an unsellable status and no stock', () => {
    expect(assess({ lot: { commodityId: 'other' } }).excluded).toBe('crop');
    expect(assess({ lot: { expiresAt: now - 1 } }).excluded).toBe('expired');
    for (const status of ['contracted', 'graded', 'settled', 'expired', 'withdrawn', 'sold'] as const) {
      expect(assess({ lot: { status } }).excluded).toBe('status');
    }
    expect(assess({ lot: { remainingKg: 0 } }).excluded).toBe('noStock');
  });
});

describe('ranking', () => {
  it('gives a modest bonus within the maximum and a capped penalty above it; unknown prices change nothing', () => {
    expect(rankScore(0.6, { priceGapPct: null, priceWithin: true })).toBeCloseTo(0.6 + PRICE_WITHIN_BONUS, 9);
    expect(rankScore(0.6, { priceGapPct: null, priceWithin: false })).toBe(0.6);
    expect(rankScore(0.6, { priceGapPct: 10, priceWithin: false })).toBeCloseTo(0.56, 9);
    expect(rankScore(0.6, { priceGapPct: 35, priceWithin: false })).toBeCloseTo(0.6 - PRICE_GAP_PENALTY_CAP, 9);
    expect(rankScore(0.6, { priceGapPct: 90, priceWithin: false })).toBeCloseTo(0.6 - PRICE_GAP_PENALTY_CAP, 9);
  });

  it('puts an exact match above a partial one at equal score, and the score above fit otherwise', () => {
    const rows = [
      { id: 'partial', rank: 0.7, fit: 'partial' as const },
      { id: 'exact', rank: 0.7, fit: 'exact' as const },
      { id: 'higher-partial', rank: 0.75, fit: 'partial' as const },
    ];
    expect([...rows].sort(compareRanked).map((r) => r.id)).toEqual(['higher-partial', 'exact', 'partial']);
  });
});

describe('candidates and matches from the database (read-only)', () => {
  it('lists candidates with fit, gaps, missing and the explain line, leaving out a far-off price', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0261770001', name: 'Fit Farmer', regionCode: 'NORTHERN' });
    // A crop of its own keeps this file's lots away from other suites: sorghum, 100kg bags.
    const common = { farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', declaredBand: 'B' as const };
    const near = await registerLot({ ...common, unitQty: 5, askingPricePerUnit: 36_000 }); // 360/kg, 500kg
    const above = await registerLot({ ...common, unitQty: 5, askingPricePerUnit: 40_000 }); // 400/kg
    const far = await registerLot({ ...common, unitQty: 5, askingPricePerUnit: 60_000 }); // 600/kg
    const none = await registerLot({ ...common, unitQty: 2 }); // no asking price, 200kg
    const lapsed = await registerLot({ ...common, unitQty: 1, askingPricePerUnit: 36_000 });
    await db.update(lotsTable).set({ expiresAt: now - 60_000 }).where(eq(lotsTable.id, lapsed.id)); // past its 30 days, not yet swept
    const demand = await createDemand({
      buyerId: buyer.id,
      commodityCode: 'SORGHUM',
      quantityKg: 2000, // more than the four listings, so the engine's own pass cannot hold it all
      minBand: 'B',
      basePricePerKg: 360,
      windowStart: now,
      windowEnd: now + 14 * DAY,
      regionCode: 'NORTHERN',
    });
    // The request's own engine pass may have bid on these; what is read here must not add any.
    const before = (await db.select().from(demands).where(eq(demands.id, demand.id)))[0]!.remainingKg;
    const list = await listCandidatesForDemand(demand.id);
    const ids = list.map((c) => c.lotId);
    expect(ids).toContain(near.id);
    expect(ids).toContain(above.id);
    expect(ids).toContain(none.id);
    expect(ids).not.toContain(far.id);
    expect(ids).not.toContain(lapsed.id);
    const byId = (id: string) => list.find((c) => c.lotId === id)!;
    expect(byId(above.id).fit).toBe('partial');
    expect(byId(above.id).gaps[0]!.kind).toBe('price');
    expect(byId(above.id).explain).toContain('11% apart');
    expect(byId(none.id).missing.map((m) => m.kind)).toContain('askingPrice');
    expect(byId(none.id).gaps.map((g) => g.kind)).toEqual(['quantity']);
    // Within the maximum ranks above the same lot priced above it, and above the one with no price.
    expect(ids.indexOf(near.id)).toBeLessThan(ids.indexOf(above.id));
    expect((await db.select().from(demands).where(eq(demands.id, demand.id)))[0]!.remainingKg).toBe(before);
    await db.update(demands).set({ status: 'cancelled' }).where(eq(demands.id, demand.id));
    await db.update(lotsTable).set({ status: 'withdrawn' }).where(eq(lotsTable.farmerId, farmer.id));
  });

  it('labels the matches a request already has, ranked, dropping none', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0261770002', name: 'Fit Farmer Two', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'MILLET', unitCode: 'BAG_100KG', unitQty: 3, declaredBand: 'B', askingPricePerUnit: 50_000 });
    const demand = await createDemand({
      buyerId: buyer.id,
      commodityCode: 'MILLET',
      quantityKg: 600,
      minBand: 'B',
      basePricePerKg: 450,
      windowStart: now,
      windowEnd: now + 14 * DAY,
      regionCode: 'NORTHERN',
    });
    // A match row is written when the farmer says yes; nothing here says it for her.
    expect(await listMatchesWithFit(demand.id)).toEqual([]);
    await acceptFor(farmer.id, lot.id);
    const list = await listMatchesWithFit(demand.id);
    const mine = list.find((m) => m.lotId === lot.id);
    expect(mine).toBeDefined();
    expect(mine!.fit).toBe('partial'); // 300 of the 600 kg wanted, and the ask is above the maximum
    expect(mine!.gaps.map((g) => g.kind).sort()).toEqual(['price', 'quantity']);
    expect(mine!.explain).toContain('Asks GHS 5.00 per kg; the request allows up to GHS 4.50');
    expect(mine!.rankScore).toBeLessThan(mine!.score);
    await db.update(demands).set({ status: 'cancelled' }).where(eq(demands.id, demand.id));
    await db.update(lotsTable).set({ status: 'withdrawn' }).where(eq(lotsTable.farmerId, farmer.id));
  });
});
