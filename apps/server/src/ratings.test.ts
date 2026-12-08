import {
  addPhoto,
  agreeGrading,
  confirmPickup,
  confirmReceipt,
  db,
  getContract,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  reputationOf,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken, testToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/** Ratings on finished orders. Sorghum and +2332074977xx are this file's own. */

const UNITS = 5;
const PRICE = 60_000;
let app: FastifyInstance;
let seq = 0;
const farmerPhone = () => `+2332074977${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({ gradeBand: 'B', confidence: 0.9, reasons: [{ criterion: 'moisture', observation: 'dry', bandForCriterion: 'B' }], provider: 'mock' }),
  });
});
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});
beforeEach(async () => {
  const sorghum = (await db.select().from(schema.commodities)).find((c) => c.code === 'SORGHUM')!;
  await db.update(schema.demands).set({ status: 'cancelled' }).where(and(eq(schema.demands.commodityId, sorghum.id), inArray(schema.demands.status, ['open', 'partially_matched'])));
});

const send = (method: 'GET' | 'POST', url: string, token: string, body?: unknown) =>
  app.inject({ method, url, payload: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });

async function receivedOrder(farmer?: { id: string; phone: string }) {
  const buyer = await testBuyer();
  const f = farmer ?? (await registerFarmer({ phone: farmerPhone(), name: 'Rated Farmer', regionCode: 'NORTHERN' }));
  const lot = await registerLot({ farmerId: f.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
  const order = await acceptFor(f.id, lot.id);
  await pollPaymentsOnce();
  return { buyer, farmer: f, order, async finish() {
    await confirmPickup(order.id, { type: 'farmer', id: f.id });
    const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 170, g: 90, b: 60 } } }).jpeg().toBuffer();
    await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
    await runGrading(order.id);
    await pollPaymentsOnce();
    await agreeGrading(order.id, f.id);
    await confirmReceipt(order.id, { type: 'buyer', id: buyer.id });
  } };
}

describe('ratings', () => {
  it('open only once the produce is received, between the people on the deal, once each', async () => {
    const o = await receivedOrder();
    const buyerToken = await testBuyerToken();
    const farmerToken = await testToken('farmer', o.farmer.id, o.farmer.phone);
    const url = `/api/deals/${o.order.id}/ratings`;

    // Not yet: nothing to rate while the order is open.
    expect((await send('POST', url, buyerToken, { about: 'farmer', stars: 5 })).statusCode).toBe(409);
    expect((await send('GET', `/api/deals/${o.order.id}`, buyerToken)).json().ratings).toEqual({ given: [], canRate: [] });

    await o.finish();
    expect((await getContract(o.order.id)).state).toMatch(/RECEIVED|SETTLED/);

    const open = (await send('GET', `/api/deals/${o.order.id}`, buyerToken)).json().ratings;
    expect(open.canRate).toEqual([{ about: 'farmer', name: 'Rated Farmer' }]); // no driver on this deal

    // Bad input, rating your own side, a stranger.
    expect((await send('POST', url, buyerToken, { about: 'farmer', stars: 6 })).statusCode).toBe(400);
    expect((await send('POST', url, buyerToken, { about: 'buyer', stars: 5 })).statusCode).toBe(400);
    expect((await send('POST', url, buyerToken, { about: 'driver', stars: 5 })).statusCode).toBe(400); // no driver
    const stranger = await registerFarmer({ phone: farmerPhone(), name: 'Stranger', regionCode: 'NORTHERN' });
    expect((await send('POST', url, await testToken('farmer', stranger.id, stranger.phone), { about: 'buyer', stars: 1 })).statusCode).toBe(404);

    const rated = await send('POST', url, buyerToken, { about: 'farmer', stars: 4, comment: '  Clean, dry grain  ' });
    expect(rated.statusCode).toBe(201);
    expect((await send('POST', url, buyerToken, { about: 'farmer', stars: 1 })).json().error.code).toBe('ALREADY_RATED');
    const after = (await send('GET', `/api/deals/${o.order.id}`, buyerToken)).json().ratings;
    expect(after.given).toMatchObject([{ about: 'farmer', stars: 4, comment: 'Clean, dry grain' }]);
    expect(after.canRate).toEqual([]);

    // The farmer rates the buyer the other way; one rating gives a count but no average yet.
    expect((await send('POST', url, farmerToken, { about: 'buyer', stars: 5 })).statusCode).toBe(201);
    expect(await reputationOf('farmer', o.farmer.id)).toEqual({ average: null, count: 1 });
  });

  it('shows an average only from three ratings, on the order page and the marketplace', async () => {
    const buyerToken = await testBuyerToken();
    const first = await receivedOrder();
    await first.finish();
    const farmer = first.farmer;
    await send('POST', `/api/deals/${first.order.id}/ratings`, buyerToken, { about: 'farmer', stars: 5 });
    for (const stars of [4, 3]) {
      const next = await receivedOrder(farmer);
      await next.finish();
      expect(await reputationOf('farmer', farmer.id)).toMatchObject({ average: null });
      await send('POST', `/api/deals/${next.order.id}/ratings`, buyerToken, { about: 'farmer', stars });
    }
    expect(await reputationOf('farmer', farmer.id)).toEqual({ average: 4, count: 3 });
    const view = (await send('GET', `/api/deals/${first.order.id}`, buyerToken)).json();
    expect(view.people.farmer.rating).toEqual({ average: 4, count: 3 });
  });

  it('GET /api/admin/me tells the web whether the login is a reviewer', async () => {
    const { testLoginToken } = await import('@ftm/core/testing');
    expect((await send('GET', '/api/admin/me', testLoginToken('auth-admin-1', '+233200000901'))).json()).toEqual({ reviewer: true, id: 'auth-admin-1', phone: '233200000901' });
    expect((await send('GET', '/api/admin/me', await testBuyerToken())).statusCode).toBe(403);
  });
});
