import {
  acceptedVersion,
  db,
  getFarmerByPhone,
  MockPaymentProvider,
  openCase,
  placeBid,
  PRIVACY_VERSION,
  queueSms,
  registerBuyer,
  registerFarmer,
  registerLot,
  reviewCase,
  schema,
  setPaymentProvider,
} from '@ftm/core';
import { acceptFor, testBuyer, testLoginToken, testToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { handleUssdRequest } from './ussd/index';

/** Consent, data export and deletion. Sorghum and +2332074979xx are this file's own. */

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074979${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(60_000)); // holds stay pending, so an accepted order stays open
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
const send = (method: 'GET' | 'POST' | 'DELETE', url: string, token?: string, body?: unknown) =>
  app.inject({
    method,
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

async function dial(p: string, inputs: string[]): Promise<string[]> {
  const sessionId = `prv-${Math.random().toString(36).slice(2)}`;
  const out = [await handleUssdRequest({ sessionId, phoneNumber: p, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    out.push(await handleUssdRequest({ sessionId, phoneNumber: p, text: history.join('*') }));
    if (out.at(-1)!.startsWith('END')) break;
  }
  return out;
}

async function farmerLogin() {
  const farmer = await registerFarmer({ phone: phone(), name: 'Private Adwoa', regionCode: 'NORTHERN', district: 'Tolon' });
  return { farmer, token: await testToken('farmer', farmer.id, farmer.phone) };
}

describe('the notice and consent', () => {
  it('is readable by anyone, and agreeing is recorded once per version', async () => {
    const notice = (await send('GET', '/api/public/privacy')).json();
    expect(notice.version).toBe(PRIVACY_VERSION);
    expect(notice.notice.join(' ')).toMatch(/never asks for your mobile-money PIN/);

    const { farmer, token } = await farmerLogin();
    expect((await send('GET', '/api/privacy', token)).json()).toMatchObject({ acceptedVersion: null, deletion: null });
    expect((await send('POST', '/api/privacy/consent', token, { version: '2020-01' })).statusCode).toBe(409);
    await send('POST', '/api/privacy/consent', token, { version: PRIVACY_VERSION });
    await send('POST', '/api/privacy/consent', token, { version: PRIVACY_VERSION });
    expect((await db.select().from(schema.consents).where(eq(schema.consents.subjectId, farmer.id)))).toHaveLength(1);
  });

  it('registering on a basic phone shows the line and records it', async () => {
    const number = phone();
    const screens = await dial(number, ['1', 'Yaw Mensah', '1', '1', '1']);
    expect(screens.some((s) => s.includes('F2M keeps your name, number and sales.'))).toBe(true);
    const farmer = await getFarmerByPhone(number);
    expect(farmer).toBeDefined();
    expect(await acceptedVersion({ kind: 'farmer', id: farmer!.id })).toBe(PRIVACY_VERSION);
  });
});

describe('a copy of your data', () => {
  it('has what F2M holds about you, without secrets or other people', async () => {
    const { farmer, token } = await farmerLogin();
    await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 2, declaredBand: 'B' });
    const out = (await send('GET', '/api/privacy/export', token)).json();
    expect(out.profile).toMatchObject({ name: 'Private Adwoa', district: 'Tolon' });
    expect(out.profile).not.toHaveProperty('pinHash');
    expect(out.listings).toHaveLength(1);
    expect((await send('GET', '/api/privacy/export')).statusCode).toBe(401);
  });
});

describe('deleting an account', () => {
  it('waits for a reviewer and for nothing to be open, then removes who they were and keeps the sales', async () => {
    const buyer = await testBuyer();
    const { farmer, token } = await farmerLogin();
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'B', community: 'Nyankpala' });
    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 60_000 });
    const order = await acceptFor(farmer.id, lot.id);

    expect((await send('POST', '/api/privacy/delete-request', token, {})).statusCode).toBe(400);
    const asked = (await send('POST', '/api/privacy/delete-request', token, { confirm: 'DELETE' })).json();
    expect(asked.deletion.blockers.join(' ')).toMatch(/order\(s\) still open/);

    const queue = (await send('GET', '/api/admin/deletions', admin())).json().requests as Array<{ id: string; phone: string; blockers: string[] }>;
    const request = queue.find((r) => r.phone === farmer.phone)!;
    expect(request.blockers.length).toBeGreaterThan(0);
    expect((await send('GET', '/api/admin/deletions', token)).statusCode).toBe(403);
    const early = await send('POST', `/api/admin/deletions/${request.id}/complete`, admin());
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('DELETION_BLOCKED');

    // A review flag about this farmer, with its history, is raised before they leave.
    const flag = (
      await db
        .insert(schema.riskFlags)
        .values({ rule: 'R3', category: 'trust', severity: 'review', subjectKind: 'farmer', subjectId: farmer.id, sentence: '{}', dedupeKey: `privacy-test:${farmer.id}` })
        .returning()
    )[0]!;
    await db.insert(schema.flagEvents).values({ flagId: flag.id, kind: 'opened', reviewer: 'system' });

    // The order ends; nothing is open any more.
    await db.update(schema.payments).set({ status: 'failed' }).where(eq(schema.payments.contractId, order.id));
    await db.update(schema.contracts).set({ state: 'CANCELLED' }).where(eq(schema.contracts.id, order.id));
    expect((await send('POST', `/api/admin/deletions/${request.id}/complete`, admin())).statusCode).toBe(200);

    const row = (await db.select().from(schema.farmers).where(eq(schema.farmers.id, farmer.id)))[0]!;
    expect(row).toMatchObject({ name: 'Deleted account', phone: `deleted:${farmer.id}`, momoMsisdn: '', district: null });
    const left = (await db.select().from(schema.lots).where(eq(schema.lots.id, lot.id)))[0]!;
    expect(left.community).toBeNull();
    expect(['registered', 'matched']).not.toContain(left.status); // off the market
    expect((await db.select().from(schema.notifications).where(eq(schema.notifications.phone, farmer.phone)))).toEqual([]);
    expect((await db.select().from(schema.accounts).where(eq(schema.accounts.farmerId, farmer.id)))).toEqual([]);
    expect((await db.select().from(schema.contracts).where(eq(schema.contracts.id, order.id)))).toHaveLength(1); // the sale record stays
    expect(await db.select().from(schema.riskFlags).where(eq(schema.riskFlags.subjectId, farmer.id))).toEqual([]); // and flags about them go
    expect(await db.select().from(schema.flagEvents).where(eq(schema.flagEvents.flagId, flag.id))).toEqual([]);
    expect((await send('POST', `/api/admin/deletions/${request.id}/complete`, admin())).statusCode).toBe(409);

    // The number is free: the same person can come back as new.
    const back = await registerFarmer({ phone: farmer.phone, name: 'Adwoa Again', regionCode: 'NORTHERN' });
    expect(back.id).not.toBe(farmer.id);
  });

  it('takes a buyer\'s open bid off the table, and nothing is sent to them again', async () => {
    const buyer = await registerBuyer({ phone: phone(), name: 'Leaving Buyer', regionCode: 'NORTHERN' });
    const { farmer } = await farmerLogin();
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'B' });
    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 60_000 });
    const token = await testToken('buyer', buyer.id, buyer.phone!);
    await send('POST', '/api/privacy/delete-request', token, { confirm: 'DELETE' });
    const request = (await db.select().from(schema.deletionRequests).where(eq(schema.deletionRequests.subjectId, buyer.id)))[0]!;
    expect((await send('POST', `/api/admin/deletions/${request.id}/complete`, admin())).statusCode).toBe(200);

    const bids = await db.select().from(schema.offers).where(eq(schema.offers.buyerId, buyer.id));
    expect(bids.length).toBeGreaterThan(0);
    expect(bids.every((o) => o.status !== 'open')).toBe(true);
    const sms = await queueSms({ phone: `deleted:${buyer.id}`, locale: 'en', templateKey: 'sms.caseOpened', params: { ref: 'F2M-C-00000' } });
    expect(sms.status).toBe('failed');
  });

  it('can be taken back, and an open report holds it', async () => {
    const { farmer, token } = await farmerLogin();
    const filed = await openCase({ reporter: { kind: 'farmer', id: farmer.id }, category: 'other', channel: 'web' });
    const asked = (await send('POST', '/api/privacy/delete-request', token, { confirm: 'DELETE' })).json();
    expect(asked.deletion.blockers.join(' ')).toMatch(/report/);
    await reviewCase(filed.case.id, { reviewer: 'admin:test', status: 'resolved', answer: 'Sorted.' });
    expect((await send('GET', '/api/privacy', token)).json().deletion.blockers).toEqual([]);
    expect((await send('DELETE', '/api/privacy/delete-request', token)).json().deletion).toBeNull();
  });

  it('a removed farmer is no longer counted in the pilot summary, nor named on an old listing\'s QR page', async () => {
    const farmersNow = async () => (await send('GET', '/api/admin/summary', admin())).json().people.farmers as number;
    const before = await farmersNow();
    const { farmer, token } = await farmerLogin();
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 2, declaredBand: 'B' });
    expect(await farmersNow()).toBe(before + 1);
    expect((await send('GET', `/api/public/trace/${lot.id}`)).json().farmer.name).toBe('Private A.');

    await send('POST', '/api/privacy/delete-request', token, { confirm: 'DELETE' });
    const request = (await db.select().from(schema.deletionRequests).where(eq(schema.deletionRequests.subjectId, farmer.id)))[0]!;
    expect((await send('POST', `/api/admin/deletions/${request.id}/complete`, admin())).statusCode).toBe(200);

    expect(await farmersNow()).toBe(before);
    expect((await send('GET', `/api/public/trace/${lot.id}`)).json().farmer.name).toBeNull(); // not "Deleted a."
  });

  it('can be asked for from a basic phone', async () => {
    const { farmer } = await farmerLogin();
    const screens = await dial(farmer.phone, ['6', '3', '1']);
    expect(screens[1]).toContain('3. Delete my account');
    expect(screens.at(-1)).toMatch(/^END Request received/);
    const rows = await db.select().from(schema.deletionRequests).where(eq(schema.deletionRequests.subjectId, farmer.id));
    expect(rows).toMatchObject([{ status: 'pending', channel: 'ussd' }]);
  });
});
