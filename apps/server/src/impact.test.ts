import { allJournalsBalanced, db, getCommodityById, pilotSummary, schema } from '@ftm/core';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { seedDemoWorld } from './demo/world';
import { clearImpactCache } from './routes/api/impact';

/**
 * The public impact page's numbers (/api/public/impact): one screen a judge reads in twenty
 * seconds, over the small demo world. Aggregates only, no login, cached for a minute, and labelled
 * simulated while every person behind them is made up.
 */

let app: FastifyInstance;
const DAY = 24 * 60 * 60 * 1000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

beforeAll(async () => {
  await seedDemoWorld({ size: 'small' });
  app = await buildServer({ logger: false });
}, 240_000);
afterAll(async () => {
  await app?.close();
});

const impact = async () => {
  const res = await app.inject({ method: 'GET', url: '/api/public/impact' });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return { body: res.json(), headers: res.headers };
};

describe('the impact numbers', () => {
  it('opens without a login, says it is simulated, and is kept for a minute', async () => {
    clearImpactCache();
    const first = await impact();
    expect(first.body.simulated).toBe(true);
    expect(first.headers['cache-control']).toBe('public, max-age=60');
    // Within the minute every visitor gets the same count.
    const again = await impact();
    expect(again.body.asOf).toBe(first.body.asOf);
  });

  it('counts the completed trades, the tonnes and the value from the pilot summary', async () => {
    clearImpactCache();
    const { body } = await impact();
    const pilot = await pilotSummary();
    const settled = await db.select().from(schema.contracts).where(eq(schema.contracts.state, 'SETTLED'));
    expect(body.trades.completed).toBe(pilot.orders.completed);
    expect(body.trades.completed).toBe(settled.length);
    expect(body.trades.completed).toBeGreaterThanOrEqual(5);
    expect(body.trades.value).toBe(pilot.orders.completedValue);
    expect(body.trades.tonnes).toBeCloseTo(settled.reduce((kg, c) => kg + c.quantityKg, 0) / 1000, 1);
    expect(body.trades.weekly).toHaveLength(8);
    expect(body.trades.weekly.reduce((a: number, b: number) => a + b, 0)).toBeLessThanOrEqual(body.trades.completed);
    expect(body.trades.weekly.reduce((a: number, b: number) => a + b, 0)).toBeGreaterThan(0);
  });

  it('gives the basic-phone share of listings and the languages farmers listed in', async () => {
    clearImpactCache();
    const { body } = await impact();
    const lots = await db.select({ channel: schema.lots.channel }).from(schema.lots);
    const basic = lots.filter((l) => l.channel === 'ussd' || l.channel === 'ivr').length;
    expect(body.listings.total).toBe(lots.length);
    expect(body.listings.ussd + body.listings.voice + body.listings.web).toBe(lots.length);
    expect(body.listings.basicPhoneShare).toBeCloseTo(basic / lots.length, 5);
    expect(body.listings.basicPhoneShare).toBeGreaterThan(0.5);
    // Each language once, with the number of farmers who listed in it.
    const listers = new Set((await db.select({ farmerId: schema.lots.farmerId }).from(schema.lots)).map((l) => l.farmerId));
    const expected = new Map<string, number>();
    for (const f of await db.select().from(schema.farmers)) if (listers.has(f.id)) expected.set(f.locale, (expected.get(f.locale) ?? 0) + 1);
    expect(body.languages.length).toBeGreaterThanOrEqual(1);
    expect(Object.fromEntries(body.languages.map((l: { code: string; farmers: number }) => [l.code, l.farmers]))).toEqual(Object.fromEntries(expected));
    for (const l of body.languages) expect(Object.keys(l).sort()).toEqual(['code', 'farmers']);
    const counts = body.languages.map((l: { farmers: number }) => l.farmers);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
  });

  it('times the farmer’s money from the deal: the advance first, then paid in full', async () => {
    clearImpactCache();
    const { body } = await impact();
    expect(body.payout.advance.trades).toBeGreaterThan(0);
    expect(body.payout.full.trades).toBe(body.trades.completed);
    expect(body.payout.advance.medianMs).toBeGreaterThan(0);
    expect(body.payout.full.medianMs).toBeGreaterThan(body.payout.advance.medianMs);
  });

  it('balances the books, and counts the drivers’ paid trips, kilometres and earnings', async () => {
    clearImpactCache();
    const { body } = await impact();
    expect(body.books.balanced).toBe(await allJournalsBalanced());
    expect(body.books.balanced).toBe(true);
    const paid = await db.select().from(schema.deliveryJobs).where(eq(schema.deliveryJobs.state, 'PAID'));
    expect(body.drivers.trips).toBe(paid.length);
    expect(body.drivers.trips).toBeGreaterThan(0);
    expect(body.drivers.km).toBe(Math.round(paid.reduce((km, j) => km + j.distanceKm, 0)));
    expect(body.drivers.earnings).toBeGreaterThan(0);
  });

  it('compares the agreed price with a published market price only where one exists, with its source and day', async () => {
    clearImpactCache();
    expect((await impact()).body.prices).toEqual([]); // the demo world holds no published prices

    const settled = await db.select().from(schema.contracts).where(eq(schema.contracts.state, 'SETTLED'));
    const crop = getCommodityById(settled[0]!.commodityId);
    await db.insert(schema.priceObservations).values(
      [600, 640, 620].map((perKg, i) => ({
        commodityId: crop.id,
        regionCode: 'NORTHERN',
        market: `Market ${i}`,
        pricePerKg: perKg,
        source: 'market' as const,
        dataset: 'wfp',
        refId: `impact-wfp-${i}`,
        observedAt: Date.now() - 3 * DAY,
      })),
    );
    clearImpactCache();
    const { body } = await impact();
    const row = body.prices.find((p: { commodityCode: string }) => p.commodityCode === crop.code);
    expect(row).toMatchObject({ publishedPerKg: 620, source: 'wfp', old: false });
    expect(row.credit).toContain('World Food Programme');
    expect(row.trades).toBe(settled.filter((c) => c.commodityId === crop.id).length);
    expect(row.gapPct).toBe(Math.round((row.agreedPerKg / 620 - 1) * 100));
    // Only crops with a published price appear.
    expect(body.prices).toHaveLength(1);
  });

  it('carries no name, phone number or id, and no income or loss claim', async () => {
    clearImpactCache();
    const { body } = await impact();
    const text = JSON.stringify(body);
    expect(text).not.toMatch(UUID);
    expect(text).not.toMatch(/\+?233\d{6,}/);
    const names = [
      ...(await db.select({ name: schema.farmers.name }).from(schema.farmers)),
      ...(await db.select({ name: schema.buyers.name }).from(schema.buyers)),
      ...(await db.select({ name: schema.drivers.name }).from(schema.drivers)),
    ]
      .map((p) => p.name)
      .filter((n): n is string => typeof n === 'string' && n.includes(' '));
    expect(names.length).toBeGreaterThan(5);
    for (const name of names) expect(text).not.toContain(name);
    expect(text).not.toMatch(/middleman|farm.?gate|loss/i);
  });
});
