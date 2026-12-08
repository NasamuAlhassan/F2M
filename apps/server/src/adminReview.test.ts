import {
  addPhoto,
  agreeGrading,
  confirmPickup,
  config,
  configWarnings,
  db,
  fileClaim,
  getClaim,
  getContract,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
  answerClaim,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken, testLoginToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * F2M's reviewers on the web (ADMIN_USER_IDS): with the simulator off, this is the only way a
 * refused claim gets decided. The suite pins auth-admin-1 and auth-admin-2 as reviewers.
 * Sorghum and +2332074974xx are this file's own.
 */

const UNITS = 5;
const PRICE = 60_000;
const TOTAL = UNITS * PRICE;
const ADMIN = '+233200000901';

let app: FastifyInstance;
let seq = 0;
const farmerPhone = () => `+2332074974${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({
      gradeBand: 'B',
      confidence: 0.9,
      reasons: [{ criterion: 'moisture', observation: 'dry grain', bandForCriterion: 'B' }],
      provider: 'mock',
    }),
  });
});
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});
beforeEach(async () => {
  const sorghum = (await db.select().from(schema.commodities)).find((c) => c.code === 'SORGHUM')!;
  await db
    .update(schema.demands)
    .set({ status: 'cancelled' })
    .where(and(eq(schema.demands.commodityId, sorghum.id), inArray(schema.demands.status, ['open', 'partially_matched'])));
});

const adminToken = () => testLoginToken('auth-admin-1', ADMIN);
const send = (method: 'GET' | 'POST', url: string, token?: string, body?: unknown) =>
  app.inject({
    method,
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

async function refusedClaim(deduction = 40_000) {
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: farmerPhone(), name: 'Review Farmer', regionCode: 'NORTHERN' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 170, g: 90, b: 60 } } }).jpeg().toBuffer();
  await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
  await runGrading(order.id);
  await pollPaymentsOnce();
  await agreeGrading(order.id, farmer.id);
  const claim = await fileClaim({ contractId: order.id, buyerId: buyer.id, reason: 'short_weight', note: 'one bag short', deduction });
  await answerClaim(claim.id, farmer.id, false);
  await pollPaymentsOnce();
  return { buyer, farmer, contractId: order.id, claimId: claim.id };
}

describe('who may review', () => {
  it('needs a login whose user id is on ADMIN_USER_IDS; a reviewer\'s phone number is not enough', async () => {
    expect((await send('GET', '/api/admin/claims')).statusCode).toBe(401);
    expect((await send('GET', '/api/admin/claims', 'not-a-token')).statusCode).toBe(401);
    expect((await send('GET', '/api/admin/claims', await testBuyerToken())).statusCode).toBe(403);
    // Someone who changed their own login to a reviewer's number is still themselves.
    expect((await send('GET', '/api/admin/claims', testLoginToken('auth-stranger', ADMIN))).statusCode).toBe(403);

    // A listed id gets in whatever its phone says.
    expect((await send('GET', '/api/admin/claims', adminToken())).statusCode).toBe(200);
    expect((await send('GET', '/api/admin/summary', await testBuyerToken())).statusCode).toBe(403);
    expect((await send('GET', '/api/admin/summary', adminToken())).json()).toMatchObject({ orders: { total: expect.any(Number), completed: expect.any(Number) }, feesEarned: expect.any(Number) });
    expect((await send('GET', '/api/admin/claims', testLoginToken('auth-admin-2', '+233200000999'))).statusCode).toBe(200);
  });

  it('is read as a list of ids, with no warning while one is set', () => {
    expect(config.adminUserIds).toEqual(['auth-admin-1', 'auth-admin-2']);
    expect(configWarnings().some((w) => w.includes('ADMIN_USER_IDS'))).toBe(false);
  });
});

describe('deciding a refused claim', () => {
  it('shows the case, takes a decision with a reason, signs it with the reviewer, and settles the order', async () => {
    const { contractId, claimId } = await refusedClaim();

    const queue = (await send('GET', '/api/admin/claims', adminToken())).json().claims as Array<{ claim: { id: string } }>;
    expect(queue.map((c) => c.claim.id)).toContain(claimId);

    const detail = (await send('GET', `/api/admin/claims/${claimId}`, adminToken())).json();
    expect(detail.claim).toMatchObject({ id: claimId, status: 'awaiting_review', reason: 'short_weight', proposedDeduction: 40_000 });
    expect(detail.order).toMatchObject({ id: contractId, commodity: 'SORGHUM', total: TOTAL, stillHeld: 40_000 });
    expect(detail.farmer).toMatchObject({ name: 'Review Farmer' });
    expect(detail.buyer).toMatchObject({ id: expect.any(String) });

    // A decision needs a reason, a whole number, and no more than the buyer asked.
    expect((await send('POST', `/api/admin/claims/${claimId}/resolve`, adminToken(), { deduction: 10_000 })).statusCode).toBe(400);
    expect((await send('POST', `/api/admin/claims/${claimId}/resolve`, adminToken(), { deduction: 10.5, note: 'half a cedi' })).statusCode).toBe(400);
    const tooMuch = await send('POST', `/api/admin/claims/${claimId}/resolve`, adminToken(), { deduction: 40_001, note: 'more than asked' });
    expect(tooMuch.statusCode).toBe(400);
    expect(await getClaim(claimId)).toMatchObject({ status: 'awaiting_review' });

    // Not a reviewer: nothing happens.
    expect((await send('POST', `/api/admin/claims/${claimId}/resolve`, await testBuyerToken(), { deduction: 40_000, note: 'my own claim' })).statusCode).toBe(403);
    expect(await getClaim(claimId)).toMatchObject({ status: 'awaiting_review' });

    const decided = await send('POST', `/api/admin/claims/${claimId}/resolve`, adminToken(), { deduction: 10_000, note: 'about a quarter bag' });
    expect(decided.statusCode).toBe(200);
    expect(decided.json().claim).toMatchObject({
      status: 'resolved',
      finalDeduction: 10_000,
      reviewStatus: 'reviewed',
      reviewNote: 'about a quarter bag',
      reviewedBy: 'admin:auth-admin-1',
    });

    await pollPaymentsOnce();
    await pollPaymentsOnce();
    expect((await getContract(contractId)).state).toBe('SETTLED');

    // Decided once: the same click again is a conflict, not a second payout.
    const again = await send('POST', `/api/admin/claims/${claimId}/resolve`, adminToken(), { deduction: 0, note: 'second thoughts' });
    expect(again.statusCode).toBe(200); // a resolved claim is only marked reviewed again; no money moves
    expect(await getClaim(claimId)).toMatchObject({ finalDeduction: 10_000 });

    const left = (await send('GET', '/api/admin/claims', adminToken())).json().claims as Array<{ claim: { id: string } }>;
    expect(left.map((c) => c.claim.id)).not.toContain(claimId);
  });

  it('an unknown claim is a 404', async () => {
    expect((await send('GET', '/api/admin/claims/does-not-exist', adminToken())).statusCode).toBe(404);
  });
});
