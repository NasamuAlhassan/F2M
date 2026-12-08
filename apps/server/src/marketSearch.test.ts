import { db, registerFarmer, registerLot, schema, setVerification } from '@ftm/core';
import { testBuyerToken } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

let app: FastifyInstance;
let token: string;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  token = await testBuyerToken();
});
afterAll(async () => {
  await app.close();
});

const get = (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
const codes = async (url: string) => ((await get(url)).json().lots as Array<{ lotCode: string }>).map((l) => l.lotCode);

describe('buyer search and listing detail', () => {
  let yamAshanti: Awaited<ReturnType<typeof registerLot>>;
  let yamNorth: Awaited<ReturnType<typeof registerLot>>;
  let maize: Awaited<ReturnType<typeof registerLot>>;

  beforeAll(async () => {
    const ama = await registerFarmer({ phone: '+233207800001', name: 'Ama Serwaa', regionCode: 'ASHANTI', district: 'Ejura' });
    const yaw = await registerFarmer({ phone: '+233207800002', name: 'Yaw Boakye', regionCode: 'NORTHERN' });
    yamAshanti = await registerLot({ farmerId: ama.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 1, declaredBand: 'A', askingPricePerKg: 500 });
    yamNorth = await registerLot({ farmerId: yaw.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 8, declaredBand: 'B', askingPricePerKg: 300 });
    maize = await registerLot({ farmerId: yaw.id, commodityCode: 'MAIZE', unitCode: 'BAG_50KG', unitQty: 10, declaredBand: 'C' });
    // Created in the same millisecond otherwise, and "newest" would be anyone's guess.
    for (const [i, lot] of [yamAshanti, yamNorth, maize].entries()) {
      await db.update(schema.lots).set({ createdAt: 1_000 + i }).where(eq(schema.lots.id, lot.id));
    }
    await setVerification({ kind: 'farmer', id: yaw.id, level: 'verified', checks: ['identity', 'momo_name'], reviewer: 'admin:test' });
  });

  it('never tells a buyer the farm landmark, which only the driver needs', async () => {
    await db.update(schema.lots).set({ landmark: 'Behind the Methodist school' }).where(eq(schema.lots.id, yamAshanti.id));
    expect((await get('/api/market/lots')).body).not.toContain('Methodist');
    expect((await get(`/api/market/lots/${yamAshanti.id}`)).body).not.toContain('Methodist');
  });

  it('lists the newest first with a total when nothing is asked', async () => {
    const body = (await get('/api/market/lots')).json();
    expect(body.total).toBe(3);
    expect(body.nextOffset).toBeNull();
    expect(body.lots.map((l: { lotCode: string }) => l.lotCode)).toEqual([maize.lotCode, yamNorth.lotCode, yamAshanti.lotCode]);
  });

  it('filters by crop, region, grade, quantity, price and verification', async () => {
    expect(await codes('/api/market/lots?crop=yam')).toEqual([yamNorth.lotCode, yamAshanti.lotCode]);
    expect(await codes('/api/market/lots?region=ASHANTI')).toEqual([yamAshanti.lotCode]);
    expect(await codes('/api/market/lots?grade=A,C')).toEqual([maize.lotCode, yamAshanti.lotCode]);
    expect(await codes(`/api/market/lots?crop=YAM&minKg=${yamNorth.remainingKg}`)).toEqual([yamNorth.lotCode]);
    expect(await codes('/api/market/lots?crop=YAM&maxPrice=300')).toEqual([yamNorth.lotCode]);
    expect(await codes('/api/market/lots?verified=1&crop=YAM')).toEqual([yamNorth.lotCode]);
    expect(await codes('/api/market/lots?when=later')).toEqual([]);
  });

  it('a grade filter never matches a lot whose farmer was not asked about quality', async () => {
    await db.update(schema.lots).set({ qualityDeclared: false }).where(eq(schema.lots.id, maize.id));
    expect(await codes('/api/market/lots?grade=C')).toEqual([]);
    await db.update(schema.lots).set({ qualityDeclared: true }).where(eq(schema.lots.id, maize.id));
  });

  it('searches every word across crop, seller, place and code', async () => {
    expect(await codes('/api/market/lots?q=yam%20ejura')).toEqual([yamAshanti.lotCode]);
    expect(await codes('/api/market/lots?q=boakye')).toEqual([maize.lotCode, yamNorth.lotCode]);
    expect(await codes(`/api/market/lots?q=${maize.lotCode.toLowerCase()}`)).toEqual([maize.lotCode]);
    expect(await codes('/api/market/lots?q=yam%20zzz')).toEqual([]);
  });

  it('sorts and pages, searching all lots before cutting the page', async () => {
    expect(await codes('/api/market/lots?crop=YAM&sort=cheapest')).toEqual([yamNorth.lotCode, yamAshanti.lotCode]);
    expect((await codes('/api/market/lots?sort=largest'))[0]).toBe(yamNorth.lotCode);
    // The oldest lot is not on the first page of one, but a search still finds it.
    const first = (await get('/api/market/lots?limit=1')).json();
    expect(first).toMatchObject({ total: 3, nextOffset: 1 });
    expect(await codes('/api/market/lots?limit=1&q=ejura')).toEqual([yamAshanti.lotCode]);
    expect(await codes('/api/market/lots?limit=2&offset=2')).toEqual([yamAshanti.lotCode]);
  });

  it('refuses a search it cannot read rather than ignoring it', async () => {
    expect((await get('/api/market/lots?sort=best')).statusCode).toBe(400);
    expect((await get('/api/market/lots?km=near')).statusCode).toBe(400);
  });

  it('a listing carries the seller’s record, the market, the haul and similar lots', async () => {
    const { lot, detail } = (await get(`/api/market/lots/${yamAshanti.id}`)).json();
    expect(lot.lotCode).toBe(yamAshanti.lotCode);
    expect(detail.seller).toMatchObject({ completedOrders: 0, otherOpenLots: 0 });
    expect(detail.price.commodityCode).toBe('YAM');
    expect(detail.similar.map((l: { lotCode: string }) => l.lotCode)).toEqual([yamNorth.lotCode]);
    expect(detail.transport.forKg).toBe(yamAshanti.remainingKg);
    expect(detail.transport.options.length).toBeGreaterThan(0);
    for (const o of detail.transport.options) {
      expect(o.capacityKg).toBeGreaterThanOrEqual(detail.transport.forKg);
      expect(o.fee).toBeGreaterThan(0);
    }
  });

  it('prices the haul for part of a lot, never for more than is there', async () => {
    const part = (await get(`/api/market/lots/${yamNorth.id}?kg=100`)).json().detail.transport;
    expect(part.forKg).toBe(100);
    const over = (await get(`/api/market/lots/${yamNorth.id}?kg=999999`)).json().detail.transport;
    expect(over.forKg).toBe(yamNorth.remainingKg);
    expect(over.options.length).toBeLessThanOrEqual(part.options.length);
  });
});
