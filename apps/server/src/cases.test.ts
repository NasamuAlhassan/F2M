import {
  caseForReview,
  caseQueue,
  openCase,
  db,
  listNotificationsForPhone,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  registerDriver,
  registerFarmer,
  registerLot,
  schema,
  setPaymentProvider,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken, testLoginToken, testToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { handleUssdRequest } from './ussd/index';

/** Complaints and support cases, web and USSD. Sorghum and +2332074978xx are this file's own. */

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074978${String(++seq).padStart(2, '0')}`;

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
const send = (method: 'GET' | 'POST', url: string, token: string, body?: unknown) =>
  app.inject({ method, url, payload: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });

async function farmerWithOrder() {
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: phone(), name: 'Case Farmer', regionCode: 'NORTHERN' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'B' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 5, pricePerUnit: 60_000 });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  return { buyer, farmer, order, token: await testToken('farmer', farmer.id, farmer.phone) };
}

const smsTo = async (p: string) => (await listNotificationsForPhone(p)).map((n) => n.message);

async function dial(p: string, inputs: string[]): Promise<string[]> {
  const sessionId = `case-${Math.random().toString(36).slice(2)}`;
  const out = [await handleUssdRequest({ sessionId, phoneNumber: p, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    out.push(await handleUssdRequest({ sessionId, phoneNumber: p, text: history.join('*') }));
    if (out.at(-1)!.startsWith('END')) break;
  }
  return out;
}

describe('reports over the web', () => {
  it('files with a reference, refuses a stranger\'s order, and does not open the same report twice', async () => {
    const { farmer, order, token } = await farmerWithOrder();

    const filed = await send('POST', '/api/cases', token, { category: 'payment', contractId: order.id, description: 'The advance has not come' });
    expect(filed.statusCode).toBe(201);
    const { id, reference } = filed.json().case as { id: string; reference: string };
    expect(reference).toMatch(/^F2M-C-[2-9A-HJ-NP-Z]{5}$/);
    expect((await smsTo(farmer.phone)).some((m) => m.includes(reference) && m.includes('never asks for your MoMo PIN'))).toBe(true);

    const again = await send('POST', '/api/cases', token, { category: 'payment', contractId: order.id, description: 'Still nothing' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true, case: { id } });

    // Someone else cannot report on this order, read this report, or add to it.
    const other = await registerFarmer({ phone: phone(), name: 'Other', regionCode: 'NORTHERN' });
    const otherToken = await testToken('farmer', other.id, other.phone);
    expect((await send('POST', '/api/cases', otherToken, { category: 'payment', contractId: order.id })).statusCode).toBe(404);
    expect((await send('GET', `/api/cases/${id}`, otherToken)).statusCode).toBe(404);
    expect((await send('POST', `/api/cases/${id}/notes`, otherToken, { text: 'me too' })).statusCode).toBe(404);
    expect((await send('GET', '/api/cases', otherToken)).json().cases).toEqual([]);
  });

  it('two taps at once make one report; a person cannot flood the desk', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Tapper', regionCode: 'NORTHERN' });
    const token = await testToken('farmer', farmer.id, farmer.phone);
    const both = await Promise.all([send('POST', '/api/cases', token, { category: 'fraud' }), send('POST', '/api/cases', token, { category: 'fraud' })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 201]);
    for (const category of ['payment', 'quality', 'delivery', 'other']) {
      expect((await send('POST', '/api/cases', token, { category })).statusCode).toBe(201);
    }
    const sixth = await send('POST', '/api/cases', token, { category: 'cancellation' });
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json().error.code).toBe('TOO_MANY_CASES');

    // Reopening an answered report counts against the same limit.
    const mine = await db.select().from(schema.supportCases).where(eq(schema.supportCases.reporterId, farmer.id));
    await send('POST', `/api/admin/cases/${mine[0]!.id}`, admin(), { status: 'resolved', answer: 'Done.' });
    for (const category of ['payment', 'quality', 'delivery', 'cancellation', 'other']) await send('POST', '/api/cases', token, { category });
    const reopen = await send('POST', `/api/cases/${mine[0]!.id}/notes`, token, { text: 'Not done' });
    expect(reopen.statusCode).toBe(429);
  });

  it('a reviewer works it: private notes stay private, resolving needs an answer, the reporter can appeal', async () => {
    const { farmer, order, token } = await farmerWithOrder();
    const id = (await send('POST', '/api/cases', token, { category: 'delivery', contractId: order.id })).json().case.id as string;

    expect((await send('GET', '/api/admin/cases', token)).statusCode).toBe(403);
    const queue = (await send('GET', '/api/admin/cases', admin())).json().cases as Array<{ id: string; overdue: boolean; reporter: { name: string }; order: { commodity: string } }>;
    expect(queue.find((c) => c.id === id)).toMatchObject({ overdue: false, reporter: { name: 'Case Farmer' }, order: { commodity: 'SORGHUM' } });

    expect((await send('POST', `/api/admin/cases/${id}`, admin(), { status: 'resolved' })).statusCode).toBe(400);
    expect((await send('POST', `/api/admin/cases/${id}`, admin(), {})).statusCode).toBe(400);

    await send('POST', `/api/admin/cases/${id}`, admin(), { status: 'escalated', note: 'driver has two other complaints' });
    const done = await send('POST', `/api/admin/cases/${id}`, admin(), { status: 'resolved', answer: 'The driver will collect tomorrow morning.' });
    expect(done.statusCode).toBe(200);
    expect(done.json().case).toMatchObject({ status: 'resolved', assignee: 'admin:auth-admin-1' });
    expect((await smsTo(farmer.phone)).some((m) => m.includes('The driver will collect tomorrow morning.'))).toBe(true);

    const seen = (await send('GET', `/api/cases/${id}`, token)).json();
    expect(JSON.stringify(seen)).not.toContain('two other complaints');
    expect(JSON.stringify(seen)).not.toContain('233200000901');
    expect(seen.events.some((e: { from: string; text: string | null }) => e.from === 'f2m' && e.text === 'The driver will collect tomorrow morning.')).toBe(true);

    // Not satisfied: adding to a resolved report reopens it.
    const reopened = (await send('POST', `/api/cases/${id}/notes`, token, { text: 'He did not come' })).json();
    expect(reopened.case.status).toBe('open');
    expect((await caseForReview(id)).events.length).toBeGreaterThanOrEqual(6);
  });

  it('a buyer is answered in the web app, and an old untouched report is marked overdue', async () => {
    const buyerToken = await testBuyerToken();
    const buyer = await testBuyer();
    const id = (await send('POST', '/api/cases', buyerToken, { category: 'quality', description: 'Mould on one bag' })).json().case.id as string;
    await db.update(schema.supportCases).set({ updatedAt: Date.now() - 3 * 24 * 60 * 60 * 1000 }).where(eq(schema.supportCases.id, id));
    await db.update(schema.supportCaseEvents).set({ createdAt: Date.now() - 3 * 24 * 60 * 60 * 1000 }).where(eq(schema.supportCaseEvents.caseId, id));
    const row = ((await send('GET', '/api/admin/cases', admin())).json().cases as Array<{ id: string; overdue: boolean }>).find((c) => c.id === id);
    expect(row?.overdue).toBe(true);
    await send('POST', `/api/admin/cases/${id}`, admin(), { answer: 'Please send a photo of the bag.' });
    const notes = (await db.select().from(schema.buyerNotifications).where(eq(schema.buyerNotifications.buyerId, buyer.id))).map((n) => n.message);
    expect(notes.some((m) => m.includes('Please send a photo of the bag.'))).toBe(true);
  });

  it('a report nobody at F2M has picked up stays overdue, however often the reporter chases it', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Waiting Farmer', regionCode: 'NORTHERN' });
    const token = await testToken('farmer', farmer.id, farmer.phone);
    const id = (await send('POST', '/api/cases', token, { category: 'payment', description: 'My money has not come' })).json().case.id as string;
    // Filed three days ago, and untouched by the desk since.
    const filedAt = Date.now() - 3 * 24 * 60 * 60 * 1000;
    await db.update(schema.supportCases).set({ createdAt: filedAt, updatedAt: filedAt }).where(eq(schema.supportCases.id, id));
    await db.update(schema.supportCaseEvents).set({ createdAt: filedAt }).where(eq(schema.supportCaseEvents.caseId, id));
    const overdue = async () => ((await send('GET', '/api/admin/cases', admin())).json().cases as Array<{ id: string; overdue: boolean }>).find((c) => c.id === id)?.overdue;
    expect(await overdue()).toBe(true);

    expect((await send('POST', `/api/cases/${id}/notes`, token, { text: 'Any news? Still waiting.' })).statusCode).toBe(200);
    expect(await overdue()).toBe(true); // chasing it must not hide it from the desk

    await send('POST', `/api/admin/cases/${id}`, admin(), { note: 'Looking at the payment now' });
    expect(await overdue()).toBe(false); // a reviewer picking it up is what stops the clock
  });
});

describe('reporting from a basic phone', () => {
  it('Help → Report → what → which order gives a reference, and redialling gives the same one', async () => {
    const { farmer, order } = await farmerWithOrder();

    const screens = await dial(farmer.phone, ['6', '1', '1', '1']);
    expect(screens[1]).toContain('1. Report a problem');
    expect((await dial(farmer.phone, ['6', '2'])).at(-1)).toMatch(/^END Farm to Market connects/);
    expect(screens[2]).toContain('4. Fraud or bad behaviour');
    expect(screens[3]).toContain('About which order?');
    expect(screens[3]).toContain('Sorghum 500kg');
    expect(screens[3]).toContain('2. Not about an order');
    const reference = /F2M-C-[0-9A-Z]{5}/.exec(screens[4]!)![0];
    expect(screens[4]).toMatch(/^END Report received/);

    const filed = (await db.select().from(schema.supportCases).where(eq(schema.supportCases.reference, reference)))[0]!;
    expect(filed).toMatchObject({ category: 'payment', channel: 'ussd', contractId: order.id, reporterId: farmer.id });
    expect((await smsTo(farmer.phone)).some((m) => m.includes(reference))).toBe(true);

    const again = await dial(farmer.phone, ['6', '1', '1', '1']);
    expect(again.at(-1)).toContain(`You already reported this. Reference ${reference}`);
  });

  it('a farmer with no orders is not asked which one; a driver has it on their own menu', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'No Orders', regionCode: 'NORTHERN' });
    expect((await dial(farmer.phone, ['6', '1', '4'])).at(-1)).toMatch(/^END Report received/);

    const driver = await registerDriver({ phone: phone(), name: 'Report Driver', regionCode: 'NORTHERN', vehicleClassCode: 'van', pin: '1234' });
    const screens = await dial(driver.phone, ['6', '5']);
    expect(screens[0]).toContain('6. Report a problem');
    expect(screens.at(-1)).toMatch(/^END Report received/);
  });
});

describe('asking for a person to call back, from a basic phone', () => {
  const asked = async (reporterId: string) => (await caseQueue()).filter((c) => c.reporterId === reporterId && c.callbackRequested);

  it('Help → 4 files it once, gives a reference and promises no time', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Call Me', regionCode: 'NORTHERN' });
    const screens = await dial(farmer.phone, ['6', '4']);
    expect(screens[1]).toContain('4. Ask a person to call me');
    expect(screens[1]!.length).toBeLessThanOrEqual(160);
    const end = screens.at(-1)!;
    expect(end).toMatch(/^END /);
    expect(end).not.toMatch(/today|tomorrow|soon|hour|minute|shortly/i);
    const ref = /F2M-C-[0-9A-Z]{5}/.exec(end)![0];
    expect((await dial(farmer.phone, ['6', '4'])).at(-1)).toContain(ref);
    expect(await asked(farmer.id)).toHaveLength(1);
  });

  it('is not refused to someone with the most reports open: it is added to one of them', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Many Reports', regionCode: 'NORTHERN' });
    for (const category of ['payment', 'quality', 'delivery', 'fraud', 'cancellation'] as const) {
      await openCase({ reporter: { kind: 'farmer', id: farmer.id }, category, channel: 'ussd' });
    }
    expect((await dial(farmer.phone, ['6', '4'])).at(-1)).toMatch(/^END .*F2M-C-/s);
    expect(await asked(farmer.id)).toHaveLength(1);
  });

  it('a driver asks from the report menu', async () => {
    const driver = await registerDriver({ phone: phone(), name: 'Call Driver', regionCode: 'NORTHERN', vehicleClassCode: 'van', pin: '1234' });
    const screens = await dial(driver.phone, ['6', '6']);
    expect(screens[1]).toContain('6. Ask a person to call me');
    expect(screens[1]!.length).toBeLessThanOrEqual(160);
    expect(screens.at(-1)).toMatch(/^END .*F2M-C-/s);
    expect(await asked(driver.id)).toHaveLength(1);
  });
});
