import { db, recordPrice, registerFarmer, registerLot, schema, upsertMarketPrice } from '@ftm/core';
import { and, eq, inArray } from 'drizzle-orm';
import { testBuyerToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

let app: FastifyInstance;
let token: string;

interface MarketLotRow {
  id: string;
  lotCode: string;
  commodityCode: string;
  listingType: string;
  declaredBand: string;
  remainingKg: number;
  unitCode: string | null;
  kgPerUnit: number;
  unitsRemaining: number | null;
  pricePerKg: number | null;
  pricePerUnit: number | null;
  priceSource: string | null;
  fairPrice: boolean;
  farmerName: string | null;
  regionName: string;
  distanceKm: number;
}

beforeAll(async () => {
  app = await buildServer({ logger: false });
  token = await testBuyerToken();
});
afterAll(async () => {
  await app.close();
});

async function getLots(): Promise<MarketLotRow[]> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/market/lots',
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.statusCode).toBe(200);
  return (res.json() as { lots: MarketLotRow[] }).lots;
}

describe('marketplace lots (M21)', () => {
  it('lists open lots as browsable cards with units, market-reference pricing, and distance', async () => {
    // Yam lane janitor: park existing open yam lots so ours is deterministic.
    const yam = (await db.select().from(schema.commodities)).find((c) => c.code === 'YAM')!;
    (await db.update(schema.demands)
            .set({ status: 'cancelled' })
            .where(and(eq(schema.demands.commodityId, yam.id), inArray(schema.demands.status, ['open', 'partially_matched']))));
    (await db.update(schema.lots)
            .set({ status: 'withdrawn' })
            .where(and(eq(schema.lots.commodityId, yam.id), eq(schema.lots.status, 'registered'))));

    const farmer = await registerFarmer({ phone: '+233207450101', name: 'Market Farmer', regionCode: 'BONO_EAST' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });

    // The seed's sample figures price nothing and call nothing fair.
    const unpriced = (await getLots()).find((r) => r.id === lot.id)!;
    expect(unpriced.priceSource).toBeNull();
    expect(unpriced.pricePerKg).toBeNull();
    expect(unpriced.fairPrice).toBe(false);

    await upsertMarketPrice({ commodityCode: 'YAM', market: 'Techiman', regionCode: 'BONO_EAST', pricePerKg: 330 });
    const rows = await getLots();
    const row = rows.find((r) => r.id === lot.id);
    expect(row).toBeDefined();
    expect(row!.commodityCode).toBe('YAM');
    expect(row!.declaredBand).toBe('B');
    expect(row!.farmerName).toBe('Market Farmer');
    expect(row!.regionName.length).toBeGreaterThan(0);
    expect(row!.distanceKm).toBeGreaterThan(0); // Bono East → the demo buyer in Greater Accra
    expect(row!.unitCode).toBe('HUNDRED');
    expect(row!.kgPerUnit).toBeGreaterThan(0);
    expect(row!.unitsRemaining).toBe(Math.round(row!.remainingKg / row!.kgPerUnit));
    // No asking price over USSD → the card shows the cross-market reference.
    expect(row!.priceSource).toBe('market');
    expect(row!.pricePerKg).toBeGreaterThan(0);
    expect(row!.pricePerUnit).toBe(Math.round(row!.pricePerKg! * row!.kgPerUnit));
    expect(row!.fairPrice).toBe(true);
    expect(['SAME_DAY', 'FORWARD']).toContain(row!.listingType);

    // Withdrawn lots disappear from the marketplace.
    (await db.update(schema.lots).set({ status: 'withdrawn' }).where(eq(schema.lots.id, lot.id)));
    const after = await getLots();
    expect(after.find((r) => r.id === lot.id)).toBeUndefined();
  });

  it('never prices an unpriced lot from F2M\'s own estimate and calls it the market', async () => {
    // Other farmers' asking prices make an F2M estimate, not a market price (docs/plans/intelligence.md, section 1).
    const sorghum = (await db.select().from(schema.commodities)).find((c) => c.code === 'SORGHUM')!;
    for (let i = 0; i < 3; i += 1) {
      await recordPrice({ commodityId: sorghum.id, regionCode: 'NORTHERN', pricePerKg: 600 + i, source: 'ask', refId: `mkt-est-ask-${i}`, reporterKey: `farmer:mkt-est-${i}` });
    }
    const farmer = await registerFarmer({ phone: '+233207450102', name: 'Unpriced Farmer', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 2, declaredBand: 'B' });
    const row = (await getLots()).find((r) => r.id === lot.id)!;
    expect(row.priceSource).not.toBe('market');
    expect(row.pricePerKg).toBeNull();
    expect(row.pricePerUnit).toBeNull();
    expect(row.fairPrice).toBe(false);
    await db.update(schema.lots).set({ status: 'withdrawn' }).where(eq(schema.lots.id, lot.id));
  });

  it('requires a buyer token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/market/lots' });
    expect(res.statusCode).toBe(401);
  });
});
