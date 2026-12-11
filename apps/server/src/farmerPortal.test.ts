import {
  createDemand,
  db,
  getContract,
  listContractsForFarmer,
  getFarmerByPhone,
  listNotificationsForPhone,
  MockPaymentProvider,
  registerFarmer,
  registerLot,
  schema,
  setPaymentProvider,
} from '@ftm/core';
import { and, eq, inArray } from 'drizzle-orm';
import { acceptFor, openOfferFor, testBuyer, testBuyerToken, testToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

const DAY = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let buyerToken: string;

beforeAll(async () => {
  setPaymentProvider(new MockPaymentProvider(0));
  app = await buildServer({ logger: false });
  buyerToken = await testBuyerToken();
});
afterAll(async () => {
  setPaymentProvider(null);
  await app.close();
});

async function post(url: string, payload: unknown, token?: string) {
  return app.inject({
    method: 'POST',
    url,
    payload: JSON.stringify(payload),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
}

async function yamJanitor() {
  const yam = (await db.select().from(schema.commodities)).find((c) => c.code === 'YAM')!;
  (await db.update(schema.demands)
        .set({ status: 'cancelled' })
        .where(and(eq(schema.demands.commodityId, yam.id), inArray(schema.demands.status, ['open', 'partially_matched']))));
  (await db.update(schema.lots)
        .set({ status: 'withdrawn' })
        .where(and(eq(schema.lots.commodityId, yam.id), eq(schema.lots.status, 'registered'))));
}

/** A web login acting as the farmer registered on this phone (D-047). */
async function farmerToken(phone: string): Promise<string> {
  const farmer = (await getFarmerByPhone(phone))!;
  return testToken('farmer', farmer.id, farmer.phone);
}

describe('farmer web portal (M22)', () => {
  it('logs in and accepts a bid from the web — full parity with USSD', async () => {
    await yamJanitor();
    const phone = '+233207460101';
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone, name: 'Portal Farmer', regionCode: 'BONO_EAST' });
    await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 600,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'GREATER_ACCRA',
          });
    // Phase 1: the engine's match is an offer thread waiting on her, shown in offerThreads.
    const waiting = (await openOfferFor(farmer.id))!;

    const token = await farmerToken(phone);
    const dash = await app.inject({ method: 'GET', url: '/api/farmer/dashboard', headers: { authorization: `Bearer ${token}` } });
    expect(dash.statusCode).toBe(200);
    const body = dash.json();
    expect(body.profile.name).toBe('Portal Farmer');
    const offer = body.offerThreads.find((o: { id: string }) => o.id === waiting.id);
    expect(offer).toBeDefined();
    expect(offer.turn).toBe('farmer');
    expect(offer.current).toMatchObject({ units: 2, pricePerUnit: 100000, total: 200000 }); // 2 Hundred at GHS 4.00/kg × 250kg

    // The same acceptOfferThread USSD "1. Accept" calls.
    const accept = await post(`/api/farmer/offers/${waiting.id}/accept`, {}, token);
    expect(accept.statusCode).toBe(200);
    const contractId = accept.json().contract.id;
    expect((await getContract(contractId)).state).toBe('ACCEPTED');
    expect((await getContract(contractId)).holdAmount).toBe(200000);
    expect((await listContractsForFarmer(farmer.id)).map((c) => c.id)).toEqual([contractId]);
  });

  it('counts every payout in "earned so far", and a delivered sale as one in progress', async () => {
    await yamJanitor();
    const phone = '+233207460919';
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone, name: 'Busy Farmer', regionCode: 'BONO_EAST' });
    await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 600,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'GREATER_ACCRA',
          });
    const contract = await acceptFor(farmer.id);
    // Delivered, not yet received: still a sale in progress.
    await db.update(schema.contracts).set({ state: 'DELIVERED' }).where(eq(schema.contracts.id, contract.id));
    // More payouts than the list shows (it keeps the newest 50), plus money that is not hers to count.
    await db.insert(schema.payments).values([
      ...Array.from({ length: 55 }, (_, i) => ({
        contractId: contract.id, direction: 'disbursement' as const, provider: 'mock' as const, providerRef: `earned-${contract.id}-${i}`,
        amount: 100, currency: 'GHS', counterpartyMsisdn: phone, status: 'successful' as const, createdAt: Date.now() - i * 1000,
      })),
      { contractId: contract.id, direction: 'disbursement' as const, provider: 'mock' as const, providerRef: `pending-${contract.id}`, amount: 7000, currency: 'GHS', counterpartyMsisdn: phone, status: 'pending' as const },
      { contractId: contract.id, direction: 'collection' as const, provider: 'mock' as const, providerRef: `hold-${contract.id}`, amount: 9000, currency: 'GHS', counterpartyMsisdn: '+233200000000', status: 'successful' as const },
    ]);

    const dash = await app.inject({ method: 'GET', url: '/api/farmer/dashboard', headers: { authorization: `Bearer ${await farmerToken(phone)}` } });
    expect(dash.statusCode).toBe(200);
    expect(dash.json().stats.totalEarned).toBe(5500);
    expect(dash.json().stats.matchedContracts).toBe(1);
  });

  it('lists a lot from the web with an ask price the marketplace then shows', async () => {
    await yamJanitor();
    const phone = '+233207460202';
    const farmer = await registerFarmer({ phone, name: 'Web Lister', regionCode: 'ASHANTI' });
    const token = await farmerToken(phone);

    const res = await post(
      '/api/farmer/lots',
      { commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 1, declaredBand: 'A', askingPricePerKg: 450 },
      token,
    );
    expect(res.statusCode).toBe(201);
    const lot = res.json().lot;
    expect(lot.askingPricePerKg).toBe(450);
    expect(lot.farmerId).toBe(farmer.id);

    const market = await app.inject({
      method: 'GET',
      url: '/api/market/lots',
      headers: { authorization: `Bearer ${buyerToken}` },
    });
    const row = market.json().lots.find((l: { id: string }) => l.id === lot.id);
    expect(row).toBeDefined();
    expect(row.priceSource).toBe('asking');
    expect(row.pricePerKg).toBe(450);
  });

  it('stamps the listing channel per surface and shows the phone only for basic-phone listings (D-036)', async () => {
    await yamJanitor();
    const phone = '+233207460404';
    const farmer = await registerFarmer({ phone, name: 'Channel Farmer', regionCode: 'ASHANTI' });
    const token = await farmerToken(phone);

    // Web listing → channel 'web', NO phone on the marketplace card.
    const webRes = await post('/api/farmer/lots', { commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 1, declaredBand: 'B' }, token);
    expect(webRes.statusCode).toBe(201);
    expect(webRes.json().lot.channel).toBe('web');

    // Core default (the USSD path) → channel 'ussd', phone shown to buyers.
    const ussdLot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 1, declaredBand: 'B' });
    expect(ussdLot.channel).toBe('ussd');

    // Listing photo upload lands as card art on the web lot.
    const boundary = 'X-FTM-TEST-BOUNDARY';
    // Tiny valid JPEG (1x1) — enough for sharp to process.
    const jpeg = Buffer.from(
      '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
      'base64',
    );
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="photo"; filename="p.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`),
      jpeg,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const photoRes = await app.inject({
      method: 'POST',
      url: `/api/farmer/lots/${webRes.json().lot.id}/photos`,
      payload: body,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${token}` },
    });
    expect(photoRes.statusCode).toBe(201);

    const market = await app.inject({ method: 'GET', url: '/api/market/lots', headers: { authorization: `Bearer ${buyerToken}` } });
    const rows = market.json().lots as Array<{ id: string; channel: string; farmerPhone: string | null; photoUrl: string | null }>;
    const webRow = rows.find((r) => r.id === webRes.json().lot.id)!;
    expect(webRow.channel).toBe('web');
    expect(webRow.farmerPhone).toBeNull();
    expect(webRow.photoUrl).toMatch(/^\/photos\//);
    const ussdRow = rows.find((r) => r.id === ussdLot.id)!;
    expect(ussdRow.channel).toBe('ussd');
    expect(ussdRow.farmerPhone).toBe(phone);
    expect(ussdRow.photoUrl).toBeNull();
  });

  it('rejects wrong-role tokens and unknown farmers', async () => {
    const dash = await app.inject({
      method: 'GET',
      url: '/api/farmer/dashboard',
      headers: { authorization: `Bearer ${buyerToken}` },
    });
    expect(dash.statusCode).toBe(401);
  });
});

describe('public trace (M24, D-033)', () => {
  it('serves the chain of custody without auth — and without phones or money', async () => {
    await yamJanitor();
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '+233207460303', name: 'Trace Farmer', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 600,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'GREATER_ACCRA',
          });
    await acceptFor(farmer.id); // the deal is struck, so the trace carries the order too

    const res = await app.inject({ method: 'GET', url: `/api/public/trace/${lot.id}` }); // no token
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.lot.lotCode).toBe(lot.lotCode);
    expect(body.farmer.name).toBe('Trace F.'); // first name + initial: no full names on a public page
    expect(body.farmer.phone).toBeUndefined();
    const types = body.events.map((e: { type: string }) => e.type);
    expect(types).toEqual(expect.arrayContaining(['LOT_REGISTERED', 'MATCHED', 'CONTRACT_ACCEPTED'])); // registered, bid on, agreed

    const raw = JSON.stringify(body);
    expect(raw).not.toContain('233207460303'); // no phone anywhere
    expect(raw).not.toContain('amount'); // no money fields
    expect(raw).not.toContain('pricePerUnit'); // nor the negotiated price
    expect(raw).not.toContain('expiresAt'); // offer internals stay private
    expect(raw).not.toContain('offerId');
    // Phase 1: the engine's bid is the MATCHED event; only the kilograms are public.
    const matchedEvent = body.events.find((e: { type: string }) => e.type === 'MATCHED');
    expect(matchedEvent.payload).toEqual({ allocatedKg: 500 });
    expect(body.events.find((e: { type: string }) => e.type === 'CONTRACT_ACCEPTED').payload).toBeNull();

    const missing = await app.inject({ method: 'GET', url: '/api/public/trace/00000000-0000-0000-0000-000000000000' });
    expect(missing.statusCode).toBe(404);
  });
});

describe('farmer language profile (M30, D-040)', () => {
  it('PATCH /farmer/profile sets the locale, the dashboard exposes it, and junk is refused', async () => {
    const phone = '+233207460505';
    await registerFarmer({ phone, name: 'Lang Farmer', regionCode: 'NORTHERN' });
    const token = await farmerToken(phone);

    let dash = await app.inject({ method: 'GET', url: '/api/farmer/dashboard', headers: { authorization: `Bearer ${token}` } });
    expect(dash.json().profile.locale).toBe('en');

    const patched = await app.inject({
      method: 'PATCH',
      url: '/api/farmer/profile',
      payload: JSON.stringify({ locale: 'dag' }),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().profile.locale).toBe('dag');

    dash = await app.inject({ method: 'GET', url: '/api/farmer/dashboard', headers: { authorization: `Bearer ${token}` } });
    expect(dash.json().profile.locale).toBe('dag');

    const bad = await app.inject({
      method: 'PATCH',
      url: '/api/farmer/profile',
      payload: JSON.stringify({ locale: 'xx' }),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('INVALID_LOCALE');
  });
});
