import {
  addPhoto,
  agreeGrading,
  accountBalance,
  ACCOUNTS,
  allJournalsBalanced,
  config,
  confirmPickup,
  confirmReceipt,
  contractEscrowBalance,
  db,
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
  sweepSettlement,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * F2M's fee (PLATFORM_FEE_PERCENT): paid by the buyer on top of the goods, so the farmer keeps her
 * full price; held with the order, earned when it settles, handed back if it is cancelled.
 * Sorghum and +2332074976xx are this file's own.
 */

const UNITS = 5;
const PRICE = 60_000;
const TOTAL = UNITS * PRICE; // 300,000 pesewas = GHS 3,000
const cfg = config as { PLATFORM_FEE_PERCENT: number };

let app: FastifyInstance;
let seq = 0;
const farmerPhone = () => `+2332074976${String(++seq).padStart(2, '0')}`;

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
  cfg.PLATFORM_FEE_PERCENT = 3;
  const sorghum = (await db.select().from(schema.commodities)).find((c) => c.code === 'SORGHUM')!;
  await db.update(schema.demands).set({ status: 'cancelled' }).where(and(eq(schema.demands.commodityId, sorghum.id), inArray(schema.demands.status, ['open', 'partially_matched'])));
});
afterEach(() => {
  cfg.PLATFORM_FEE_PERCENT = 0;
});

async function order() {
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: farmerPhone(), name: 'Fee Farmer', regionCode: 'NORTHERN' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
  return { buyer, farmer, accepted: await acceptFor(farmer.id, lot.id) };
}

async function gradeAndAgree(contractId: string, buyerId: string, farmerId: string) {
  await confirmPickup(contractId, { type: 'farmer', id: farmerId });
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 170, g: 90, b: 60 } } }).jpeg().toBuffer();
  await addPhoto({ contractId, buffer: photo, actor: { type: 'buyer', id: buyerId } });
  await runGrading(contractId);
  await pollPaymentsOnce();
  await agreeGrading(contractId, farmerId);
}

describe('the platform fee', () => {
  it('is frozen on the order, charged to the buyer on top, and the farmer is paid the full price', async () => {
    const { buyer, farmer, accepted } = await order();
    const fee = Math.round(TOTAL * 0.03);
    expect(fee).toBe(9_000); // GHS 90 on GHS 3,000
    expect(await getContract(accepted.id)).toMatchObject({ holdAmount: TOTAL, agreedTotal: TOTAL, platformFee: fee });

    // The buyer is charged goods + fee; changing the setting afterwards does not reprice the order.
    cfg.PLATFORM_FEE_PERCENT = 10;
    const hold = (await db.select().from(schema.payments).where(eq(schema.payments.contractId, accepted.id)))[0]!;
    expect(hold.amount).toBe(TOTAL + fee);

    await pollPaymentsOnce();
    expect(await contractEscrowBalance(accepted.id)).toBe(TOTAL); // the goods only
    expect(await accountBalance(ACCOUNTS.platformFeeHeld(accepted.id))).toBe(fee);
    expect(await accountBalance(ACCOUNTS.platformRevenue)).toBe(0); // not earned yet

    const view = (await app.inject({ method: 'GET', url: `/api/contracts/${accepted.id}`, headers: { authorization: `Bearer ${await testBuyerToken()}` } })).json();
    expect(view.settlement).toMatchObject({ total: TOTAL, platformFee: fee, buyerPays: TOTAL + fee });
    expect(view.payments[0].amount).toBe(TOTAL + fee);

    await gradeAndAgree(accepted.id, buyer.id, farmer.id);
    await confirmReceipt(accepted.id, { type: 'buyer', id: buyer.id });
    await pollPaymentsOnce();
    await pollPaymentsOnce();
    await sweepSettlement();

    const done = await getContract(accepted.id);
    expect(done.state).toBe('SETTLED');
    // The farmer got every pesewa of the price; F2M earned the fee.
    expect(await accountBalance(ACCOUNTS.farmerPayable(farmer.id))).toBeGreaterThanOrEqual(TOTAL);
    expect(await contractEscrowBalance(accepted.id)).toBe(0);
    expect(await accountBalance(ACCOUNTS.platformFeeHeld(accepted.id))).toBe(0);
    expect(await accountBalance(ACCOUNTS.platformRevenue)).toBe(fee);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('is handed back with the rest when the order is cancelled and refunded', async () => {
    const { buyer, accepted } = await order();
    const fee = (await getContract(accepted.id)).platformFee;
    await pollPaymentsOnce();
    const revenueBefore = await accountBalance(ACCOUNTS.platformRevenue);
    const { refundHold } = await import('@ftm/core');
    await refundHold(accepted.id, { reason: 'test' });
    expect((await getContract(accepted.id)).state).toBe('CANCELLED_REFUNDED');
    expect(await accountBalance(ACCOUNTS.buyerRefunds(buyer.id))).toBeGreaterThanOrEqual(TOTAL + fee);
    expect(await accountBalance(ACCOUNTS.platformFeeHeld(accepted.id))).toBe(0);
    expect(await accountBalance(ACCOUNTS.platformRevenue)).toBe(revenueBefore);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('is nothing when the setting is 0: the order and its payment are exactly the goods', async () => {
    cfg.PLATFORM_FEE_PERCENT = 0;
    const { accepted } = await order();
    expect(await getContract(accepted.id)).toMatchObject({ platformFee: 0 });
    const hold = (await db.select().from(schema.payments).where(eq(schema.payments.contractId, accepted.id)))[0]!;
    expect(hold.amount).toBe(TOTAL);
  });
});
