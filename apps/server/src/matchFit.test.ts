import { createDemand, db, MockPaymentProvider, registerBuyer, registerFarmer, registerLot, schema, setPaymentProvider } from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken, testToken } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/** Matches say exact or partial, what is off, and what nobody has said. Sorghum and +2332077xxxxxx here are this file's own. */

const DAY = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let token: string;

beforeAll(async () => {
  setPaymentProvider(new MockPaymentProvider(0));
  app = await buildServer({ logger: false });
  token = await testBuyerToken();
});
afterAll(async () => {
  setPaymentProvider(null);
  await app.close();
});

const get = (url: string, bearer = token) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${bearer}` } });

interface Fit {
  fit: 'exact' | 'partial' | null;
  gaps: Array<{ kind: string; sentence: string; numbers: Record<string, number> }>;
  missing: Array<{ kind: string; sentence: string }>;
  explain: string | null;
}

describe('match fit on the buyer routes', () => {
  it('adds fit, gaps, missing and explain to the engine feed, the request page and the deal page, and keeps the old fields', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0207700001', name: 'Fit Route Farmer', regionCode: 'NORTHERN' });
    // 300kg at GHS 4.00 a kilogram, against a request for 500kg that allows GHS 3.60.
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 3, declaredBand: 'B', askingPricePerUnit: 40_000 });
    const demand = await createDemand({
      buyerId: buyer.id,
      commodityCode: 'SORGHUM',
      quantityKg: 500,
      minBand: 'B',
      basePricePerKg: 360,
      windowStart: Date.now(),
      windowEnd: Date.now() + 14 * DAY,
      regionCode: 'NORTHERN',
    });
    const contract = await acceptFor(farmer.id, lot.id); // the farmer's yes; the engine only asked

    const feed = (await get('/api/engine/feed')).json() as { matches: Array<Fit & { contractId: string; scorePct: number | null; distanceKm: number | null; bestPricePerKg: number; farmerVerification: unknown }> };
    const row = feed.matches.find((m) => m.contractId === contract.id)!;
    // Old fields keep their names and meaning.
    expect(row.scorePct).toBeGreaterThan(0);
    expect(row.bestPricePerKg).toBe(360);
    expect(row.distanceKm).not.toBeUndefined();
    expect('farmerVerification' in row).toBe(true);
    expect(row).not.toHaveProperty('farmerId');
    // New fields.
    expect(row.fit).toBe('partial');
    expect(row.gaps.map((g) => g.kind).sort()).toEqual(['price', 'quantity']);
    expect(row.gaps.find((g) => g.kind === 'price')!.numbers).toMatchObject({ askingPerKg: 400, maxPerKg: 360 });
    expect(row.gaps.find((g) => g.kind === 'quantity')!.numbers).toMatchObject({ shortKg: 200 });
    expect(row.missing).toEqual([{ kind: 'location', sentence: 'No exact location or community yet; distance is worked out from the region.' }]);
    expect(row.explain).toBe('Asks GHS 4.00 per kg; the request allows up to GHS 3.60, 11% apart. Covers 300 of 500 kg, 200 kg short.');

    const page = (await get(`/api/demands/${demand.id}`)).json() as { matches: Array<Fit & { id: string; score: number; breakdown: { distanceKm: number } }> };
    const m = page.matches[0]!;
    expect(m.score).toBeGreaterThan(0);
    expect(m.breakdown.distanceKm).toBeGreaterThanOrEqual(0);
    expect(m.fit).toBe('partial');
    expect(m.explain).toContain('11% apart');

    const deal = (await get(`/api/contracts/${contract.id}`)).json() as { match: Fit & { score: number } };
    expect(deal.match.score).toBeGreaterThan(0);
    expect(deal.match.fit).toBe('partial');
    expect(deal.match.gaps).toHaveLength(2);

    await db.update(schema.demands).set({ status: 'cancelled' }).where(eq(schema.demands.id, demand.id));
  });

  it('lists candidates for an open request, only to its own buyer, and asks nobody', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0207700002', name: 'Fit Candidate Farmer', regionCode: 'UPPER_EAST' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 20, declaredBand: 'B', qualityDeclared: false, community: 'Bolga' });
    const demand = await createDemand({
      buyerId: buyer.id,
      commodityCode: 'SORGHUM',
      quantityKg: 2500, // the engine's bid holds the lot's 2000kg; 500kg is still wanted and the lot could cover it
      minBand: 'B',
      basePricePerKg: 360,
      windowStart: Date.now(),
      windowEnd: Date.now() + 14 * DAY,
      regionCode: 'UPPER_EAST',
    });
    const offersBefore = (await db.select().from(schema.offers).where(eq(schema.offers.demandId, demand.id))).length;

    const res = await get(`/api/demands/${demand.id}/candidates`);
    expect(res.statusCode).toBe(200);
    const mine = (res.json() as { candidates: Array<Fit & { lotId: string; alreadyAsked: boolean }> }).candidates.find((c) => c.lotId === lot.id)!;
    expect(mine.fit).toBe('exact');
    expect(mine.gaps).toEqual([]);
    expect(mine.missing.map((x) => x.kind).sort()).toEqual(['askingPrice', 'quality']);
    expect(mine.explain).toBe('No asking price yet; the request allows up to GHS 3.60. Quantity matches.');
    expect(mine.alreadyAsked).toBe(true); // the engine's own bid at the request's price, made when the lot was listed
    expect((await db.select().from(schema.offers).where(eq(schema.offers.demandId, demand.id))).length).toBe(offersBefore);

    const other = await registerBuyer({ phone: '+233207700099', name: 'Other Buyer', regionCode: 'GREATER_ACCRA' });
    const otherToken = await testToken('buyer', other.id, other.phone!);
    expect((await get(`/api/demands/${demand.id}/candidates`, otherToken)).statusCode).toBe(403);

    await db.update(schema.demands).set({ status: 'cancelled' }).where(eq(schema.demands.id, demand.id));
  });
});
