import { db, getCommodityByCode, schema } from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { simMode } from './simMode';

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});

const DAY = 24 * 60 * 60 * 1000;

describe('daily prices', () => {
  it('gives each day that has a price and the change since the one before', async () => {
    const sorghum = getCommodityByCode('SORGHUM');
    const today = Math.floor(Date.now() / DAY) * DAY;
    const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const at = (daysAgo: number, pricePerKg: number) => ({
      commodityId: sorghum.id,
      regionCode: 'NORTHERN',
      market: 'Tamale',
      pricePerKg,
      source: 'market' as const,
      dataset: 'test',
      refId: `daily:${daysAgo}`,
      // Midnight, as a dated feed row arrives: it belongs to the day it names.
      observedAt: today - daysAgo * DAY,
    });
    // A gap yesterday: the change is measured from the last day that has a price, and says which.
    await db.insert(schema.priceObservations).values([at(2, 500), at(0, 550)]);
    const body = (await app.inject({ method: 'GET', url: '/api/prices/daily' })).json();
    expect(body.simulated).toBe(false);
    const row = body.crops.find((c: { commodityCode: string }) => c.commodityCode === 'SORGHUM');
    expect(row.latest.pricePerKg).toBe(550);
    expect(row.previous.pricePerKg).toBe(500);
    expect(row.change).toBeCloseTo(0.1);
    expect([row.previous.day, row.latest.day]).toEqual([iso(today - 2 * DAY), iso(today)]);
    expect(row.series).toHaveLength(2);
  });

  it('is never a simulation on a real deployment', () => {
    expect(simMode({ F2M_SIM: '1' })).toBe(true);
    expect(simMode({ F2M_SIM: '1', NODE_ENV: 'production' })).toBe(false);
    expect(simMode({ F2M_SIM: '1', VERCEL: '1' })).toBe(false);
  });

  it('has no simulated people to hand out on a normal server', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/sim/users' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/public/config' })).json().sim).toBeUndefined();
  });
});
