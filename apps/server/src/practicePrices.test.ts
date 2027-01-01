import {
  config,
  db,
  estimatePrice,
  estimatePrices,
  getCommodityByCode,
  latestByMarket,
  marketOverview,
  practicePricesCount,
  priceSeries,
  priceTrend,
  schema,
} from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './buildServer';

/**
 * Practice prices (the demo world's and the practice server's made-up market, and trades made in
 * demo mode, all stored under dataset 'sim') count only where every page says "simulation": the
 * practice server (`npm run sim`) and demo mode. There every price answer says `simulated: true`,
 * so screens label what they show "Practice". Anywhere else they never count, whatever their source.
 * Sorghum carries this file's practice market; millet carries a real market report.
 */

const DAY = 24 * 60 * 60 * 1000;
const PRACTICE_MARKETS = ['Practice Market A', 'Practice Market B'];

let app: FastifyInstance;
const original = { demoMode: config.demoMode };

const get = async <T = Record<string, unknown>>(url: string): Promise<T> => {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode, `${url}: ${res.body.slice(0, 300)}`).toBe(200);
  return res.json() as T;
};

type BoardBody = { simulated: boolean; crops: Array<{ commodityCode: string; lines: { observed: { kind: string } | null; estimate: { kind: string } | null } }> };
type OverviewBody = { simulated: boolean; crops: Array<{ commodityCode: string; spark: number[]; estimate: { basis: Record<string, number> } | null }> };

beforeAll(async () => {
  app = await buildServer({ logger: false });
  const sorghum = getCommodityByCode('SORGHUM').id;
  const millet = getCommodityByCode('MILLET').id;
  const now = Date.now();
  const rows: Array<typeof schema.priceObservations.$inferInsert> = [];
  // Two weeks of a made-up market at two places: dataset 'sim', source 'market', as the demo world writes them.
  for (let ago = 0; ago < 14; ago += 1) {
    PRACTICE_MARKETS.forEach((market, i) =>
      rows.push({
        commodityId: sorghum,
        regionCode: 'NORTHERN',
        market,
        pricePerKg: 900 + ago * 5 + i * 20,
        source: 'market',
        dataset: 'sim',
        refId: `practice-test:${market}:${ago}`,
        reporterKey: `demo-market:${i}`,
        observedAt: now - ago * DAY - 60 * 60 * 1000,
      }),
    );
  }
  // A trade made in practice: never what anyone paid, in any mode.
  rows.push({ commodityId: sorghum, regionCode: 'NORTHERN', pricePerKg: 9_000, source: 'deal', dataset: 'sim', refId: 'practice-test:deal', observedAt: now - DAY });
  // A real market report: it counts everywhere.
  for (let ago = 0; ago < 3; ago += 1) {
    rows.push({ commodityId: millet, regionCode: 'NORTHERN', market: 'Tamale', pricePerKg: 700 + ago, source: 'market', dataset: 'manual', refId: `real-test:${ago}`, observedAt: now - ago * DAY - 60 * 60 * 1000 });
  }
  await db.insert(schema.priceObservations).values(rows);
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  vi.stubEnv('F2M_SIM', '');
});
afterEach(() => {
  config.demoMode = original.demoMode;
  vi.unstubAllEnvs();
});

const sorghum = () => getCommodityByCode('SORGHUM').id;

describe('practice prices on a real server (no demo mode, not the practice server)', () => {
  it('never count in an estimate, a trend, a chart, the market table or the overview', async () => {
    expect(practicePricesCount()).toBe(false);
    const estimate = await estimatePrice(sorghum());
    // Only the seed's sample figure may speak, and it says it is one.
    expect(estimate === null || estimate.confidence === 'reference').toBe(true);
    expect(estimate?.basis.market).toBeUndefined();
    expect((await estimatePrices([sorghum()])).get(sorghum())?.basis.market).toBeUndefined();
    expect(await priceTrend(sorghum())).toBeNull();
    expect(await priceSeries(sorghum(), { days: 30 })).toEqual([]);
    expect((await latestByMarket(sorghum())).map((m) => m.market)).not.toEqual(expect.arrayContaining([PRACTICE_MARKETS[0]]));
    const row = (await marketOverview()).find((c) => c.commodityCode === 'SORGHUM')!;
    expect(row.spark).toEqual([]);
    expect(row.trend).toBeNull();
    expect(row.estimate?.basis.market).toBeUndefined();
  });

  it('while a real report still counts', async () => {
    expect((await estimatePrice(getCommodityByCode('MILLET').id))?.basis.market).toBe(3);
  });

  it('and no price answer calls itself simulated', async () => {
    const board = await get<BoardBody>('/api/prices/board');
    expect(board.simulated).toBe(false);
    const crop = board.crops.find((c) => c.commodityCode === 'SORGHUM')!;
    expect(crop.lines.observed).toBeNull();
    expect(crop.lines.estimate).toBeNull();
    const overview = await get<OverviewBody>('/api/prices/overview');
    expect(overview.simulated).toBe(false);
    expect(overview.crops.find((c) => c.commodityCode === 'SORGHUM')!.spark).toEqual([]);
    const detail = await get<{ simulated: boolean; recent: unknown[]; markets: Array<{ market: string }> }>('/api/prices/crop/SORGHUM');
    expect(detail.simulated).toBe(false);
    expect(detail.recent).toEqual([]);
    expect(detail.markets.map((m) => m.market)).not.toEqual(expect.arrayContaining([PRACTICE_MARKETS[0]]));
    expect((await get<{ simulated: boolean }>('/api/prices/check?commodity=SORGHUM')).simulated).toBe(false);
    expect((await get<{ simulated: boolean }>('/api/prices/crop/SORGHUM/advice')).simulated).toBe(false);
    expect((await get<{ simulated: boolean }>('/api/prices/daily')).simulated).toBe(false);
  });
});

describe('practice prices in demo mode', () => {
  beforeEach(() => {
    config.demoMode = true;
  });

  it('count in the estimate, the trend and the charts; a practice trade still does not', async () => {
    expect(practicePricesCount()).toBe(true);
    const estimate = (await estimatePrice(sorghum()))!;
    expect(estimate.basis.market).toBe(28);
    expect(estimate.basis.deal).toBeUndefined();
    expect(estimate.pricePerKg).toBeLessThan(1_100);
    expect(await priceTrend(sorghum(), { windowDays: 7 })).not.toBeNull();
    expect((await priceSeries(sorghum(), { days: 30 })).length).toBeGreaterThan(0);
    expect((await latestByMarket(sorghum())).map((m) => m.market)).toEqual(expect.arrayContaining(PRACTICE_MARKETS));
  });

  it('and every price answer says it is practice', async () => {
    const board = await get<BoardBody>('/api/prices/board');
    expect(board.simulated).toBe(true);
    const crop = board.crops.find((c) => c.commodityCode === 'SORGHUM')!;
    expect(crop.lines.estimate?.kind).toBe('practice');
    expect(crop.lines.observed?.kind).toBe('practice');
    const overview = await get<OverviewBody>('/api/prices/overview');
    expect(overview.simulated).toBe(true);
    expect(overview.crops.find((c) => c.commodityCode === 'SORGHUM')!.spark.length).toBeGreaterThan(0);
    expect((await get<{ simulated: boolean }>('/api/prices/crop/SORGHUM')).simulated).toBe(true);
    expect((await get<{ simulated: boolean }>('/api/prices/check?commodity=SORGHUM')).simulated).toBe(true);
    expect((await get<{ simulated: boolean }>('/api/prices/crop/SORGHUM/advice')).simulated).toBe(true);
    expect((await get<{ simulated: boolean }>('/api/prices/daily')).simulated).toBe(true);
  });

  it('count only while demo mode is safe: with a real provider switched on they stop', async () => {
    const payments = config.PAYMENT_PROVIDER;
    config.PAYMENT_PROVIDER = 'manual';
    try {
      expect(practicePricesCount()).toBe(false);
      expect((await estimatePrice(sorghum()))?.basis.market).toBeUndefined();
      expect((await get<BoardBody>('/api/prices/board')).simulated).toBe(false);
    } finally {
      config.PAYMENT_PROVIDER = payments;
    }
  });
});

describe('practice prices on the practice server (npm run sim)', () => {
  it('count, and the board says it is practice', async () => {
    vi.stubEnv('F2M_SIM', '1');
    expect(practicePricesCount()).toBe(true);
    expect((await estimatePrice(sorghum()))?.basis.market).toBe(28);
    expect((await get<BoardBody>('/api/prices/board')).simulated).toBe(true);
    expect((await get<OverviewBody>('/api/prices/overview')).simulated).toBe(true);
  });
});
