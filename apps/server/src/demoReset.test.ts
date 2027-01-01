import {
  acceptOfferThread,
  config,
  db,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  recordPrice,
  registerDriver,
  registerFarmer,
  registerLot,
  schema,
  setPaymentProvider,
  setSetting,
  getSetting,
} from '@ftm/core';
import { openOfferFor, testBuyer, testBuyerToken } from '@ftm/core/testing';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { KEPT_TABLES, PARTLY_KEPT_TABLES, resetDemoScene, WIPED_TABLES } from './demo/reset';

/**
 * Resetting the demo scene (docs/DEMO.md): every person, listing, order, payment and message goes;
 * crops, regions, the rate card and the published prices stay. Only ever run here, on this file's
 * own throwaway in-memory database.
 */

const KEY = 'presenter-key-for-tests';
let app: FastifyInstance;

/** A raw query's rows: PGlite answers `{ rows }`, postgres-js a plain array. */
const rowsOf = <T,>(result: unknown): T[] => (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
const count = async (table: string): Promise<number> =>
  Number(rowsOf<{ n: number }>(await db.execute(sql.raw(`select count(*)::int as n from f2m.${table}`)))[0]!.n);

beforeAll(async () => {
  // The throwaway database, and nothing else, or this file stops here.
  expect(config.DATABASE_PATH).toBe(':memory:');
  expect(config.DATABASE_URL).toBeUndefined();
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(async () => {
  setPaymentProvider(null);
  await app.close();
});
afterEach(() => {
  config.demoMode = false;
  config.DEMO_PRESENTER_KEY = undefined;
});

/** A small world: a farmer, a buyer, a driver, a listing, an order with money held, texts, prices. */
async function someActivity() {
  const buyer = await testBuyer();
  await testBuyerToken(); // the buyer's login link (accounts)
  const farmer = await registerFarmer({ phone: '+233207498201', name: 'Reset Farmer', regionCode: 'NORTHERN' });
  await registerDriver({ phone: '+233207498202', name: 'Reset Driver', regionCode: 'NORTHERN', vehicleClassCode: 'van', pin: '1234' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'MAIZE', unitCode: 'BAG_100KG', unitQty: 3, declaredBand: 'B', askingPricePerUnit: 55_000 });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 3, pricePerUnit: 50_000 });
  const offer = (await openOfferFor(farmer.id, lot.id))!;
  await acceptOfferThread(offer.id, 'farmer', farmer.id);
  await pollPaymentsOnce();
  const maize = (await db.select().from(schema.commodities).where(eq(schema.commodities.code, 'MAIZE')))[0]!;
  await recordPrice({ commodityId: maize.id, pricePerKg: 510, source: 'deal', refId: 'reset-deal-1', observedAt: Date.now() });
  await recordPrice({ commodityId: maize.id, pricePerKg: 480, source: 'market', dataset: 'wfp', refId: 'reset-wfp-1', observedAt: Date.now() });
  await setSetting('hearing:reset-call-1', '{}');
  await setSetting('demo.test.keep', 'yes');
}

describe('the list of tables', () => {
  it('names every table in the database as wiped, kept or partly kept', async () => {
    const rows = rowsOf<{ table_name: string }>(await db.execute(sql`select table_name from information_schema.tables where table_schema = 'f2m' and table_type = 'BASE TABLE'`));
    const all = rows.map((r) => r.table_name).sort();
    const named = [...WIPED_TABLES, ...KEPT_TABLES, ...PARTLY_KEPT_TABLES].sort();
    expect(all).toEqual(named);
    // No table in two lists.
    expect(new Set(named).size).toBe(named.length);
  });
});

describe('resetting the scene', () => {
  it('refuses outside demo mode, and with anything real connected', async () => {
    let seeded = 0;
    await expect(resetDemoScene(async () => void seeded++)).rejects.toMatchObject({ code: 'DEMO_MODE_OFF' });
    config.demoMode = true;
    config.PAYMENT_PROVIDER = 'manual';
    try {
      await expect(resetDemoScene(async () => void seeded++)).rejects.toMatchObject({ code: 'DEMO_MODE_OFF' });
    } finally {
      config.PAYMENT_PROVIDER = 'mock';
    }
    expect(seeded).toBe(0);
  });

  it('removes every person, listing, order, payment and message, keeps the reference data, then seeds once', async () => {
    await someActivity();
    const kept: Record<string, number> = {};
    for (const table of KEPT_TABLES) kept[table] = await count(table);
    expect(kept.commodities).toBeGreaterThan(0);
    expect(kept.regions).toBeGreaterThan(0);
    expect(await count('farmers')).toBeGreaterThan(0);
    expect(await count('contracts')).toBeGreaterThan(0);
    expect(await count('ledger_entries')).toBeGreaterThan(0);
    expect(await count('notifications')).toBeGreaterThan(0);

    config.demoMode = true;
    config.DEMO_PRESENTER_KEY = KEY;
    let seeded = 0;
    let farmersWhenSeeded = -1;
    const result = await resetDemoScene(async () => {
      seeded++;
      farmersWhenSeeded = await count('farmers');
    });
    expect(seeded).toBe(1);
    expect(farmersWhenSeeded).toBe(0); // the seed runs on an empty scene
    expect(result.removed.farmers).toBeGreaterThan(0);

    // Exactly these tables are emptied; every kept table has every row it had.
    for (const table of WIPED_TABLES) expect(await count(table), table).toBe(0);
    for (const table of KEPT_TABLES) expect(await count(table), table).toBe(kept[table]);
    expect(Object.keys(result.removed).every((t) => (WIPED_TABLES as readonly string[]).includes(t) || (PARTLY_KEPT_TABLES as readonly string[]).includes(t))).toBe(true);

    // Prices: F2M's own activity goes, published and reference prices stay.
    const sources = (await db.select({ source: schema.priceObservations.source, refId: schema.priceObservations.refId }).from(schema.priceObservations));
    expect(sources.some((p) => p.source === 'deal' || p.source === 'ask' || p.source === 'offer' || p.source === 'request')).toBe(false);
    expect(sources.some((p) => p.refId === 'reset-wfp-1')).toBe(true);
    expect(sources.some((p) => p.source === 'reference')).toBe(true);

    // A call's leftover memory goes; the server's own facts stay.
    expect(await getSetting('hearing:reset-call-1')).toBeNull();
    expect(await getSetting('demo.test.keep')).toBe('yes');
  });

  it('works from the panel with the presenter key, fills the scene with the demo world, and the shared test buyer can come back', async () => {
    config.demoMode = true;
    config.DEMO_PRESENTER_KEY = KEY;
    await someActivity();
    expect((await app.inject({ method: 'POST', url: '/api/demo/reset' })).statusCode).toBe(401);
    const res = await app.inject({ method: 'POST', url: '/api/demo/reset', headers: { 'x-presenter-key': KEY } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
    // What was there before is gone; what is there now is the made-up world, all on its fake numbers.
    const farmers = await db.select({ phone: schema.farmers.phone }).from(schema.farmers);
    expect(farmers.length).toBeGreaterThan(0);
    expect(farmers.every((f) => f.phone.startsWith('+23360555'))).toBe(true);
    expect(await count('lots')).toBeGreaterThan(0);
    expect(await count('buyers')).toBeGreaterThan(0);
    expect((await testBuyer()).phone).toBe('+233555000123');
  }, 120_000);
});
