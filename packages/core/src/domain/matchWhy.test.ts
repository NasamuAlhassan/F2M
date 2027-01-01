import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { contracts, matches } from '../db/schema';
import { acceptFor, openOfferFor, testBuyer } from '../testing/fixtures';
import { createDemand } from './demands';
import { registerFarmer } from './farmers';
import { registerLot } from './lots';
import { matchWhy, whyForOffer } from './matchWhy';
import { getOffer, placeBid } from './offers';
import { scoreBreakdownSchema } from './types';

const DAY = 24 * 60 * 60 * 1000;

describe('matchWhy (pure)', () => {
  it('names the five factors, their weights, and the price comparison', () => {
    const why = matchWhy(
      {
        quantityFit: 0.5,
        distance: 0.8123,
        qualityBand: 1,
        windowFit: 1.2, // out of range: held to 0..1
        farmerHistory: 0.5,
        distanceKm: 62.4,
        weights: { quantityFit: 0.25, distance: 0.15, qualityBand: 0.15, windowFit: 0.15, farmerHistory: 0.3 },
      },
      { askingPerKg: 800, maxPerKg: 700, priceGapPct: 14.3, priceWithin: false },
    );
    expect(why).toEqual({
      factors: { distance: 0.812, quantity: 0.5, grade: 1, timing: 1, record: 0.5 },
      weights: { distance: 0.15, quantity: 0.25, grade: 0.15, timing: 0.15, record: 0.3 },
      distanceKm: 62.4,
      price: { askingPerKg: 800, maxPerKg: 700, gapPct: 14.3, within: false },
    });
    expect(matchWhy({ quantityFit: 1, distance: 1, qualityBand: 1, windowFit: 1, farmerHistory: 0.5, distanceKm: 0, weights: {} }).price).toEqual({
      askingPerKg: null,
      maxPerKg: null,
      gapPct: null,
      within: false,
    });
  });
});

describe('whyForOffer', () => {
  it('explains an engine offer from the request: this offer’s share, the grade, timing, record, distance and the price gap', async () => {
    const now = Date.now();
    const farmer = await registerFarmer({ phone: '+233207620001', name: 'Why Farmer', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 10, declaredBand: 'B', askingPricePerUnit: 80_000 });
    await createDemand({
      buyerId: (await testBuyer()).id,
      commodityCode: 'SORGHUM',
      quantityKg: 2000,
      minBand: 'B',
      basePricePerKg: 700,
      windowStart: now,
      windowEnd: now + 14 * DAY,
      regionCode: 'NORTHERN',
    });
    const offer = (await openOfferFor(farmer.id, lot.id))!;
    expect(offer.demandId).toBeTruthy();
    const why = (await whyForOffer(offer.id))!;
    expect(why.factors.quantity).toBe(0.5); // 1,000 of the 2,000 kg asked for
    expect(why.factors.grade).toBe(1);
    expect(why.factors.timing).toBe(1);
    expect(why.factors.record).toBe(0.5); // no sales yet: the even starting point
    expect(why.factors.distance).toBeGreaterThan(0);
    expect(why.factors.distance).toBeLessThanOrEqual(1);
    const total = Object.values(why.weights).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 6);
    expect(why.price).toEqual({ askingPerKg: 800, maxPerKg: 700, gapPct: 14.3, within: false });
  });

  it('uses the breakdown the engine stored once the offer became a sale', async () => {
    const now = Date.now();
    const farmer = await registerFarmer({ phone: '+233207620002', name: 'Sold Farmer', regionCode: 'ASHANTI' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'COWPEA', unitCode: 'BAG_100KG', unitQty: 4, declaredBand: 'A', askingPricePerUnit: 90_000 });
    await createDemand({
      buyerId: (await testBuyer()).id,
      commodityCode: 'COWPEA',
      quantityKg: 800,
      minBand: 'B',
      basePricePerKg: 1000,
      windowStart: now,
      windowEnd: now + 14 * DAY,
      regionCode: 'ASHANTI',
    });
    const offerId = (await openOfferFor(farmer.id, lot.id))!.id;
    const contract = await acceptFor(farmer.id, lot.id);
    expect((await getOffer(offerId)).contractId).toBe(contract.id);
    const stored = (await db.select().from(matches).where(eq(matches.id, (await db.select().from(contracts).where(eq(contracts.id, contract.id)))[0]!.matchId)))[0]!;
    const why = (await whyForOffer(offerId))!;
    expect(why.factors).toEqual(matchWhy(scoreBreakdownSchema.parse(JSON.parse(stored.scoreBreakdown))).factors);
    expect(why.price.within).toBe(true); // GHS 9 asked, grade A pays more than GHS 10 base
  });

  it('is null for a direct bid, which no request matched', async () => {
    const farmer = await registerFarmer({ phone: '+233207620003', name: 'Bid Farmer', regionCode: 'VOLTA' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'PLANTAIN', unitCode: 'BUNCH', unitQty: 10, declaredBand: 'B', askingPricePerUnit: 6000 });
    const bid = await placeBid({ buyerId: (await testBuyer()).id, lotId: lot.id, units: 2, pricePerUnit: 6000 });
    expect(await whyForOffer(bid.id)).toBeNull();
  });
});
