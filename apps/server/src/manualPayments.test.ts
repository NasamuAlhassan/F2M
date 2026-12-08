import {
  addPhoto,
  agreeGrading,
  answerClaim,
  confirmPickup,
  db,
  deletionBlockers,
  fileClaim,
  getContract,
  ManualPaymentProvider,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken, testLoginToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * The pilot rail: PAYMENT_PROVIDER=manual. Nobody's money moves through the app; a reviewer
 * records each payment, and the order follows exactly as it does on a live rail.
 * Sorghum and +2332074975xx are this file's own.
 */

const UNITS = 5;
const PRICE = 60_000;
const TOTAL = UNITS * PRICE;

let app: FastifyInstance;
let seq = 0;
const farmerPhone = () => `+2332074975${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new ManualPaymentProvider());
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

const admin = () => testLoginToken('auth-admin-1', '+233200000901');
const send = (method: 'GET' | 'POST', url: string, token?: string, body?: unknown) =>
  app.inject({
    method,
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });
const tasks = async () => (await send('GET', '/api/admin/payments', admin())).json().tasks as Array<{ id: string; task: string; party: string; amount: number; reference: string; contractId: string }>;

describe('the manual payment rail', () => {
  it('holds an order until a reviewer records the buyer\'s payment, then pays the farmer by hand too', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: farmerPhone(), name: 'Pilot Farmer', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
    const order = await acceptFor(farmer.id, lot.id);
    await pollPaymentsOnce();
    // The sweep alone never settles it: a person has to.
    expect((await getContract(order.id)).state).toBe('ACCEPTED');

    // The buyer is told where to pay and what to write.
    const buyerToken = await testBuyerToken();
    const deal = (await send('GET', `/api/deals/${order.id}`, buyerToken)).json();
    expect(deal.payInstructions).toHaveLength(1);
    expect(deal.payInstructions[0]).toMatchObject({ amount: TOTAL, payTo: '0200000900', forTransport: false });
    expect(deal.payInstructions[0].reference).toMatch(/^F2M-[0-9A-F]{6}$/);

    // The reviewer's list names the money to look for.
    const collect = (await tasks()).find((t) => t.contractId === order.id)!;
    expect(collect).toMatchObject({ task: 'collect', party: 'buyer', amount: TOTAL, reference: deal.payInstructions[0].reference });

    // Only a reviewer settles it, with proof.
    expect((await send('POST', `/api/admin/payments/${collect.id}/settle`, buyerToken, { outcome: 'successful', reference: 'MP1234' })).statusCode).toBe(403);
    expect((await send('POST', `/api/admin/payments/${collect.id}/settle`, admin(), { outcome: 'successful' })).statusCode).toBe(400);
    expect((await getContract(order.id)).state).toBe('ACCEPTED');

    const held = await send('POST', `/api/admin/payments/${collect.id}/settle`, admin(), { outcome: 'successful', reference: 'MP240101.1234.A56789' });
    expect(held.statusCode).toBe(200);
    expect((await getContract(order.id)).state).toBe('FUNDS_HELD');
    const row = (await db.select().from(schema.payments).where(eq(schema.payments.id, collect.id)))[0]!;
    expect(row.status).toBe('successful');
    expect(JSON.parse(row.raw!)).toMatchObject({ manual: true, reference: 'MP240101.1234.A56789', by: 'admin:auth-admin-1' });
    // No instructions once paid; settling twice is refused.
    expect((await send('GET', `/api/deals/${order.id}`, buyerToken)).json().payInstructions).toEqual([]);
    expect((await send('GET', `/api/contracts/${order.id}`, buyerToken)).json().payInstructions).toEqual([]);
    expect((await send('POST', `/api/admin/payments/${collect.id}/settle`, admin(), { outcome: 'successful', reference: 'MP240101.1234.A56789' })).statusCode).toBe(409);

    // Pickup, grade, agree: the advance becomes a payout for a person to send.
    await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
    const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 170, g: 90, b: 60 } } }).jpeg().toBuffer();
    await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
    await runGrading(order.id);
    await agreeGrading(order.id, farmer.id);

    const advance = (await tasks()).find((t) => t.contractId === order.id && t.task === 'send')!;
    expect(advance).toMatchObject({ party: 'farmer', amount: Math.round(TOTAL * 0.3) });
    await send('POST', `/api/admin/payments/${advance.id}/settle`, admin(), { outcome: 'successful', reference: 'MP-SENT-1' });
    expect((await db.select().from(schema.payments).where(eq(schema.payments.id, advance.id)))[0]!.status).toBe('successful');

    // The buyer reports a short bag and the farmer agrees: F2M now owes the buyer money, by hand.
    const claim = await fileClaim({ contractId: order.id, buyerId: buyer.id, reason: 'short_weight', deduction: 40_000 });
    await answerClaim(claim.id, farmer.id, true);
    const refunds = async () => ((await send('GET', '/api/admin/refunds', admin())).json().refunds as Array<{ contractId: string; amount: number; name: string }>).filter((r) => r.contractId === order.id);
    // The refund is booked when the order settles: once the farmer's balance is recorded as sent.
    const balance = (await tasks()).find((t) => t.contractId === order.id && t.party === 'farmer')!;
    expect(balance.amount).toBe(TOTAL - 40_000 - Math.round(TOTAL * 0.3));
    await send('POST', `/api/admin/payments/${balance.id}/settle`, admin(), { outcome: 'successful', reference: 'MP-SENT-2' });
    expect((await getContract(order.id)).state).toBe('SETTLED');
    expect(await refunds()).toMatchObject([{ amount: 40_000, msisdn: expect.any(String) }]);

    const sent = (body: unknown, token = admin()) => send('POST', `/api/admin/refunds/${order.id}/sent`, token, body);
    expect((await sent({ amount: 40_000, reference: 'MP-REFUND-1' }, buyerToken)).statusCode).toBe(403);
    expect((await sent({ amount: 41_000, reference: 'MP-REFUND-1' })).json().error.code).toBe('REFUND_CHANGED');
    // The buyer is shown it is still on its way, and cannot be erased while it is.
    const owedOnDeal = async () => (await send('GET', `/api/deals/${order.id}`, buyerToken)).json().money.refundOwed;
    expect(await owedOnDeal()).toBe(40_000);
    expect((await send('GET', `/api/deals/${order.id}`, buyerToken)).json().money.manualRail).toBe(true);
    const listed = (await send('GET', '/api/contracts', buyerToken)).json().contracts.find((c: { id: string }) => c.id === order.id);
    expect(listed.refundOwed).toBe(40_000);
    expect(await deletionBlockers({ kind: 'buyer', id: buyer.id })).toContain('a refund is still to be sent to you');
    expect((await sent({ amount: 40_000, reference: 'MP-SENT-1' })).json().error.code).toBe('DUPLICATE_REFERENCE');
    expect((await sent({ amount: 15_000, reference: 'MP-REFUND-1' })).statusCode).toBe(200);
    expect(await refunds()).toMatchObject([{ amount: 25_000 }]);
    expect((await sent({ amount: 25_000, reference: 'MP-REFUND-1' })).json().error.code).toBe('DUPLICATE_REFERENCE');
    expect((await sent({ amount: 25_000, reference: 'MP-REFUND-1B' })).statusCode).toBe(200);
    expect(await refunds()).toEqual([]);
    expect(await owedOnDeal()).toBe(0);
    expect((await sent({ amount: 40_000, reference: 'MP-REFUND-2' })).statusCode).toBe(409);

    // What the buyer sees of the money and the claim names no reviewer and no farmer's MoMo number.
    const view = (await send('GET', `/api/contracts/${order.id}`, buyerToken)).json();
    for (const p of view.payments) {
      expect(p).not.toHaveProperty('raw');
      if (p.direction === 'disbursement') expect(p.counterpartyMsisdn).toBe('');
    }
    expect(view.claims[0]).toMatchObject({ reviewedBy: null, reviewNote: null });
    expect(JSON.stringify([view, (await send('GET', `/api/deals/${order.id}`, buyerToken)).json()])).not.toContain('auth-admin-1');
  });

  it('never fails by itself, is not answered by another rail, and takes each reference once', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: farmerPhone(), name: 'Slow Farmer', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
    const order = await acceptFor(farmer.id, lot.id);
    const collect = (await tasks()).find((t) => t.contractId === order.id)!;
    const status = async () => (await db.select().from(schema.payments).where(eq(schema.payments.id, collect.id)))[0]!.status;

    await pollPaymentsOnce(Date.now() + 30 * 24 * 60 * 60 * 1000);
    expect(await status()).toBe('pending');

    setPaymentProvider(new MockPaymentProvider(0));
    try {
      await pollPaymentsOnce();
      expect(await status()).toBe('pending');
    } finally {
      setPaymentProvider(new ManualPaymentProvider());
    }

    const settle = (body: object) => send('POST', `/api/admin/payments/${collect.id}/settle`, admin(), body);
    const first = { outcome: 'successful', reference: 'MP240101.1234.A56789' }; // used by the first order
    expect((await settle(first)).json().error.code).toBe('DUPLICATE_REFERENCE');
    expect((await settle({ ...first, allowRepeat: true })).statusCode).toBe(200);
    expect(await status()).toBe('successful');
  });

  it('a failed record sends the order down the usual funding-failure path', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: farmerPhone(), name: 'Pilot Farmer 2', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
    const order = await acceptFor(farmer.id, lot.id);
    const collect = (await tasks()).find((t) => t.contractId === order.id)!;
    const res = await send('POST', `/api/admin/payments/${collect.id}/settle`, admin(), { outcome: 'failed', note: 'buyer never paid' });
    expect(res.statusCode).toBe(200);
    expect((await getContract(order.id)).state).not.toBe('FUNDS_HELD');
    expect((await db.select().from(schema.payments).where(eq(schema.payments.id, collect.id)))[0]!.status).toBe('failed');
  });

  it('a mock payment cannot be settled by hand', async () => {
    setPaymentProvider(new MockPaymentProvider(60_000));
    try {
      const buyer = await testBuyer();
      const farmer = await registerFarmer({ phone: farmerPhone(), name: 'Pilot Farmer 3', regionCode: 'NORTHERN' });
      const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
      await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
      const order = await acceptFor(farmer.id, lot.id);
      const mock = (await db.select().from(schema.payments).where(eq(schema.payments.contractId, order.id)))[0]!;
      const res = await send('POST', `/api/admin/payments/${mock.id}/settle`, admin(), { outcome: 'successful', reference: 'MP9999' });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('NOT_MANUAL');
    } finally {
      setPaymentProvider(new ManualPaymentProvider());
    }
  });
});
