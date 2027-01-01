import { createDemand, registerFarmer, registerLot } from '@ftm/core';
import { acceptFor, openOfferFor, testBuyer, testBuyerToken, testToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/** The "F2M matching rules" card: the five factors and the price gap, on the buyer's feed and on either side of an offer. */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});

const DAY = 24 * 60 * 60 * 1000;
const get = (url: string, token: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

async function engineOffer(phone: string, crop: 'MILLET' | 'SORGHUM') {
  const farmer = await registerFarmer({ phone, name: 'Card Farmer', regionCode: 'BONO_EAST' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: crop, unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'B', askingPricePerUnit: 90_000 });
  await createDemand({
    buyerId: (await testBuyer()).id,
    commodityCode: crop,
    quantityKg: 500,
    minBand: 'B',
    basePricePerKg: 800,
    windowStart: Date.now(),
    windowEnd: Date.now() + 10 * DAY,
    regionCode: 'ASHANTI',
  });
  return { farmer, lot, offer: (await openOfferFor(farmer.id, lot.id))! };
}

const FACTORS = ['distance', 'quantity', 'grade', 'timing', 'record'];

describe('why this match', () => {
  it('shows the farmer and the buyer the same five factors for an offer, and no one else', async () => {
    const { farmer, offer } = await engineOffer('+233207630001', 'MILLET');
    const mine = await get(`/api/farmer/offers/${offer.id}/why`, await testToken('farmer', farmer.id, farmer.phone));
    expect(mine.statusCode).toBe(200);
    const why = mine.json().why;
    expect(Object.keys(why.factors).sort()).toEqual([...FACTORS].sort());
    expect(why.price).toMatchObject({ askingPerKg: 900, maxPerKg: 800, within: false });
    expect(why.price.gapPct).toBeCloseTo(12.5, 1);

    const buyerSide = await get(`/api/offers/${offer.id}/why`, await testBuyerToken());
    expect(buyerSide.json().why).toEqual(why);

    const other = await registerFarmer({ phone: '+233207630002', name: 'Other Farmer', regionCode: 'VOLTA' });
    expect((await get(`/api/farmer/offers/${offer.id}/why`, await testToken('farmer', other.id, other.phone))).statusCode).toBe(403);
  });

  it('puts the card on the buyer’s feed once the offer is a sale', async () => {
    const { farmer, lot } = await engineOffer('+233207630003', 'SORGHUM'); // another crop: the first test's request is still open
    const contract = await acceptFor(farmer.id, lot.id);
    const feed = (await get('/api/engine/feed', await testBuyerToken())).json();
    const match = feed.matches.find((m: { contractId: string }) => m.contractId === contract.id);
    expect(Object.keys(match.why.factors).sort()).toEqual([...FACTORS].sort());
    for (const k of FACTORS) {
      expect(match.why.factors[k]).toBeGreaterThanOrEqual(0);
      expect(match.why.factors[k]).toBeLessThanOrEqual(1);
    }
    expect(match.why.distanceKm).toBe(match.distanceKm);
    expect(match.why.price.gapPct).toBeCloseTo(12.5, 1);
  });
});
