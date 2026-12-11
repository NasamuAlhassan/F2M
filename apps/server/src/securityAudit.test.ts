import {
  acceptOfferThread,
  addReporter,
  config,
  db,
  listPaymentsForContract,
  mediaUrlAbsolute,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  recordIntention,
  registerBuyer,
  registerFarmer,
  registerLot,
  schema,
  setAsrProvider,
  setPaymentProvider,
} from '@ftm/core';
import { testBuyer, testBuyerToken, testLoginToken, testToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './buildServer';

/** Security, access and privacy checks found in the server audit. Sorghum and +2332074976xx are this file's own. */

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074976${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(async () => {
  setPaymentProvider(null);
  await app.close();
});
beforeEach(async () => {
  const sorghum = (await db.select().from(schema.commodities)).find((c) => c.code === 'SORGHUM')!;
  await db.update(schema.demands).set({ status: 'cancelled' }).where(and(eq(schema.demands.commodityId, sorghum.id), inArray(schema.demands.status, ['open', 'partially_matched'])));
});

const admin = () => testLoginToken('auth-admin-1', '+233200000901');
const send = (method: 'GET' | 'POST', url: string, token?: string, body?: unknown) =>
  app.inject({
    method,
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

type Ev = { type: string; actorId: string | null; payload: Record<string, unknown> | null };

describe('a lot sold in parts to two buyers', () => {
  it("shows each buyer the listing's own steps and their own order, never the other buyer's", async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Split Farmer', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'B' });
    const a = await testBuyer();
    const b = await registerBuyer({ phone: phone(), name: 'Other Buyer', regionCode: 'GREATER_ACCRA' });
    const bidA = await placeBid({ buyerId: a.id, lotId: lot.id, units: 2, pricePerUnit: 60_000 });
    const bidB = await placeBid({ buyerId: b.id, lotId: lot.id, units: 3, pricePerUnit: 61_000 });
    const mine = (await acceptOfferThread(bidA.id, 'farmer', farmer.id)).contract!;
    const theirs = (await acceptOfferThread(bidB.id, 'farmer', farmer.id)).contract!;
    await pollPaymentsOnce();

    const idsOf = async (contractId: string, offerId: string, buyerId: string) =>
      new Set([contractId, offerId, buyerId, ...(await listPaymentsForContract(contractId)).map((p) => p.id)]);
    const theirIds = await idsOf(theirs.id, bidB.id, b.id);
    const myIds = await idsOf(mine.id, bidA.id, a.id);
    const touching = (events: Ev[], ids: Set<string>) =>
      events.filter((e) => (e.actorId && ids.has(e.actorId)) || Object.values(e.payload ?? {}).some((v) => typeof v === 'string' && ids.has(v)));

    const tokenA = await testBuyerToken();
    const detail = await send('GET', `/api/contracts/${mine.id}`, tokenA);
    expect(detail.statusCode).toBe(200);
    const trace = detail.json().trace as Ev[];
    expect(touching(trace, theirIds)).toEqual([]); // nothing of B's order: its money held, its offer, its acceptance
    expect(trace.some((e) => e.type === 'LOT_REGISTERED')).toBe(true); // the listing's own story stays
    expect(trace.some((e) => e.type === 'FUNDS_HELD' && e.payload?.contractId === mine.id)).toBe(true); // and A's own order

    const lotTrace = await send('GET', `/api/lots/${lot.id}/trace`, tokenA);
    expect(lotTrace.statusCode).toBe(200);
    const events = lotTrace.json().events as Ev[];
    expect(touching(events, theirIds)).toEqual([]);
    expect(events.some((e) => e.type === 'FUNDS_HELD' && e.payload?.contractId === mine.id)).toBe(true);

    // B sees its own order and not A's.
    const tokenB = await testToken('buyer', b.id, b.phone!);
    const theirView = (await send('GET', `/api/lots/${lot.id}/trace`, tokenB)).json().events as Ev[];
    expect(touching(theirView, myIds)).toEqual([]);
    expect(theirView.some((e) => e.type === 'FUNDS_HELD' && e.payload?.contractId === theirs.id)).toBe(true);

    // A buyer with no order on the lot gets nothing.
    const c = await registerBuyer({ phone: phone(), name: 'Stranger', regionCode: 'GREATER_ACCRA' });
    expect((await send('GET', `/api/lots/${lot.id}/trace`, await testToken('buyer', c.id, c.phone!))).statusCode).toBe(403);
  });
});

describe('the alert preview', () => {
  it("keeps a web seller's phone hidden from a bidder, as the market card does", async () => {
    const buyer = await registerBuyer({ phone: phone(), name: 'Bidder', regionCode: 'GREATER_ACCRA' });
    const token = await testToken('buyer', buyer.id, buyer.phone!);
    const preview = async (channel: 'web' | 'ussd') => {
      const farmer = await registerFarmer({ phone: phone(), name: 'Seller', regionCode: 'NORTHERN' });
      const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 3, declaredBand: 'B', channel });
      const bid = await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 1, pricePerUnit: 60_000 });
      const res = await send('GET', `/api/engine/alert-preview?offerId=${bid.id}&locale=en`, token);
      expect(res.statusCode).toBe(200);
      return { farmer, shown: res.json().farmerPhone as string | null };
    };
    const web = await preview('web');
    expect(web.shown).toBeNull(); // a bid is not a deal: the web seller's number waits for payment
    const ussd = await preview('ussd');
    expect(ussd.shown).toBe(ussd.farmer.phone); // a basic-phone seller is called directly, as on the market card
  });
});

describe('the request log', () => {
  it("never holds the carrier's secret or a phone number from the address", async () => {
    const lines: string[] = [];
    const logged = await buildServer({ logger: true, logStream: { write: (line: string) => void lines.push(line) } });
    try {
      await logged.inject({
        method: 'POST',
        url: '/ussd?token=carrier-secret-4417',
        payload: new URLSearchParams({ sessionId: 'log-1', phoneNumber: '+233207497699', text: '' }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      await logged.inject({ method: 'GET', url: '/api/dev/sms?phone=%2B233207497698' });
    } finally {
      await logged.close();
    }
    const all = lines.join('\n');
    expect(all).toContain('/ussd'); // requests are still logged
    expect(all).not.toContain('carrier-secret-4417');
    expect(all).not.toContain('207497698');
  });
});

describe("the simulator's money shortcuts", () => {
  afterEach(() => {
    config.PAYMENT_PROVIDER = 'mock';
  });

  it('are closed once payments are real, even with the simulator on', async () => {
    config.PAYMENT_PROVIDER = 'manual';
    expect((await send('GET', '/api/dev/claims')).statusCode).toBe(404); // the claims waiting on F2M's decision
    expect((await send('POST', '/api/dev/sweep', undefined, { now: Date.now() + 365 * 86_400_000 })).statusCode).toBe(404); // the clock
    expect((await send('GET', '/api/dev/sms?phone=0207497600')).statusCode).toBe(200); // the practice phone's inbox stays
    config.PAYMENT_PROVIDER = 'mock';
    expect((await send('GET', '/api/dev/claims')).statusCode).toBe(200);
  });
});

describe('a recording address on the voice line', () => {
  afterEach(() => setAsrProvider(null));

  const post = async (url: string, form: Record<string, string>) => {
    const res = await app.inject({ method: 'POST', url, payload: new URLSearchParams(form).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(res.statusCode).toBe(200);
    return res.body;
  };
  const next = (xml: string) => {
    const url = new URL(/callbackUrl="([^"]+)"/.exec(xml)![1]!.replaceAll('&amp;', '&'));
    return url.pathname + url.search;
  };

  it("is fetched only when it is one of F2M's own practice recordings while the simulator is on", async () => {
    const heard: Array<string | null | undefined> = [];
    setAsrProvider({ name: 'space', transcribe: async (o) => (heard.push(o.audioRef), 'ten bags of maize') });
    const farmer = await registerFarmer({ phone: phone(), name: 'Caller', regionCode: 'NORTHERN' });
    const recordStep = async () => post(next(await post('/voice/answer', { callerNumber: farmer.phone })), { callerNumber: farmer.phone, dtmfDigits: '1' });

    let xml = await recordStep();
    expect(xml).toContain('<Record');
    await post(next(xml), { callerNumber: farmer.phone, recordingUrl: 'http://169.254.169.254/latest/meta-data/' });
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toEqual([]); // an address inside the host's network is never fetched

    const own = mediaUrlAbsolute(`recordings/${crypto.randomUUID()}.wav`);
    xml = await recordStep();
    await post(next(xml), { callerNumber: farmer.phone, recordingUrl: own });
    await vi.waitFor(() => expect(heard).toEqual([own]));
  });
});

describe('sign-up details', () => {
  it('refuses a name or company too long for a text message', async () => {
    const token = testLoginToken('auth-long-name', phone());
    const long = 'A'.repeat(5000);
    expect((await send('POST', '/api/account/register', token, { role: 'buyer', name: long, regionCode: 'GREATER_ACCRA' })).statusCode).toBe(400);
    expect((await send('POST', '/api/account/register', token, { role: 'buyer', name: 'Abena', company: long, regionCode: 'GREATER_ACCRA' })).statusCode).toBe(400);
    expect((await send('POST', '/api/account/register', token, { role: 'buyer', name: 'Abena Owusu', company: 'Owusu Foods Ltd', regionCode: 'GREATER_ACCRA' })).statusCode).toBe(201);
  });
});

describe('deleting a farmer who also reports prices', () => {
  it('gives her planting plans in the export, and removes her name, number and login from the reporters list', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Ama Reporter', regionCode: 'NORTHERN' });
    const token = await testToken('farmer', farmer.id, farmer.phone);
    const reporter = await addReporter({ phone: farmer.phone, name: 'Ama Reporter', regionCode: 'NORTHERN', kind: 'queen', authUserId: `auth-farmer-${farmer.id}`, note: 'Tamale market', reviewer: 'auth-admin-1' });
    await recordIntention({ farmerId: farmer.id, commodityCode: 'SORGHUM', monthsAhead: 1, unitCode: 'BAG_100KG', quantity: 4 });

    const out = (await send('GET', '/api/privacy/export', token)).json();
    expect(out.intentions).toEqual([expect.objectContaining({ expectedKg: 400, status: 'planned' })]);

    await send('POST', '/api/privacy/delete-request', token, { confirm: 'DELETE' });
    const request = ((await send('GET', '/api/admin/deletions', admin())).json().requests as Array<{ id: string; phone: string }>).find((r) => r.phone === farmer.phone)!;
    expect((await send('POST', `/api/admin/deletions/${request.id}/complete`, admin())).statusCode).toBe(200);

    const row = (await db.select().from(schema.priceReporters).where(eq(schema.priceReporters.id, reporter.id)))[0]!;
    expect(row).toMatchObject({ name: 'Deleted account', phone: `deleted:${reporter.id}`, authUserId: null, status: 'paused' });
  });
});
