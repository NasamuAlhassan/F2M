import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { demands, lots } from '../db/schema';
import { setGradingProvider } from '../providers/grading/index';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { acceptFor, inspectorGrades, testBuyer } from '../testing/fixtures';
import { getContract } from './contracts';
import { createDemand, getDemand } from './demands';
import { registerFarmer } from './farmers';
import { agreeGrading, confirmPickup, disputeGrading, runGrading } from './gradingFlow';
import { confirmReceipt } from './settlement';
import { allJournalsBalanced, contractEscrowBalance } from './ledger';
import { getLot, registerLot } from './lots';
import { expireDemands } from './matching';
import { pollPaymentsOnce, refundMissedPickups } from './paymentFlow';
import { addPhoto } from './photos';
import { getCommodityByCode } from './registries';
import { getTrace } from './trace';

const DAY = 24 * 60 * 60 * 1000;

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(() => {
  setPaymentProvider(null);
  setGradingProvider(null);
});

async function isolateYamLane(): Promise<void> {
  const yam = getCommodityByCode('YAM');
  (await db.update(demands)
        .set({ status: 'cancelled' })
        .where(and(eq(demands.commodityId, yam.id), inArray(demands.status, ['open', 'partially_matched']))));
  (await db.update(lots)
        .set({ status: 'withdrawn' })
        .where(and(eq(lots.commodityId, yam.id), eq(lots.status, 'registered'))));
}

describe('lifecycle sweeps (M8)', () => {
  it('expires demands whose delivery window closed', async () => {
    const buyer = await testBuyer();
    const now = Date.now();
    const demand = await createDemand({
          buyerId: buyer.id,
          commodityCode: 'TOMATO',
          quantityKg: 999, // nothing this large exists — stays open
          minBand: 'B',
          basePricePerKg: 300,
          windowStart: now,
          windowEnd: now + DAY,
          regionCode: 'BONO',
        });
    expect((await getDemand(demand.id)).status).toBe('open');

    const expired = await expireDemands(now + 2 * DAY);
    expect(expired).toBeGreaterThanOrEqual(1);
    expect((await getDemand(demand.id)).status).toBe('expired');
  });

  it('refunds a funded contract whose pickup window passed with a day of grace', async () => {
    await isolateYamLane();
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0291000111', name: 'Missed Pickup', regionCode: 'OTI' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    const now = Date.now();
    const demand = await createDemand({
          buyerId: buyer.id,
          commodityCode: 'YAM',
          quantityKg: 500,
          minBand: 'B',
          basePricePerKg: 400,
          windowStart: now,
          windowEnd: now + 3 * DAY,
          regionCode: 'OTI',
        });
    const order = await acceptFor(farmer.id, lot.id);
    expect(order.demandId).toBe(demand.id);
    await pollPaymentsOnce();
    expect((await getContract(order.id)).state).toBe('FUNDS_HELD');

    // Inside window + grace: nothing happens.
    expect(await refundMissedPickups(now + 3 * DAY + 12 * 60 * 60 * 1000)).toBe(0);
    // Past window + grace: full refund, produce back on the market.
    expect(await refundMissedPickups(now + 4 * DAY + 60_000)).toBe(1);

    const contract = await getContract(order.id);
    expect(contract.state).toBe('CANCELLED_REFUNDED');
    expect(await contractEscrowBalance(contract.id)).toBe(0);
    expect(await allJournalsBalanced()).toBe(true);
    expect((await getLot(lot.id)).remainingKg).toBe(500);
    expect((await getLot(lot.id)).status).toBe('registered');
  });

  it('emits PAYMENT_RELEASED and DISPUTE_RESOLVED in the trace', async () => {
    await isolateYamLane();
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0291000222', name: 'Trace Events', regionCode: 'CENTRAL' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 500,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'CENTRAL',
          });
    const order = await acceptFor(farmer.id, lot.id);
    await pollPaymentsOnce();
    await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
    const buffer = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 180, g: 140, b: 80 } } })
      .jpeg()
      .toBuffer();
    await addPhoto({ contractId: order.id, buffer, actor: { type: 'buyer', id: buyer.id } });

    const verdicts = ['C'];
    setGradingProvider({
      name: 'mock',
      grade: async () => ({
        gradeBand: verdicts.shift()!,
        confidence: 0.8,
        reasons: [{ criterion: 'rot', observation: 'scripted', bandForCriterion: 'B' }],
        provider: 'mock',
      }),
    });

    await runGrading(order.id); // C
    await disputeGrading(order.id, farmer.id, 'fresh this morning');
    // The inspector's B is final (D-070); this test used to have the AI re-grade it B.
    await inspectorGrades(order.id, 'B');
    await agreeGrading(order.id, farmer.id);
    await pollPaymentsOnce();
    // Phase 3: the advance is paid; the buyer's receipt settles the rest.
    await confirmReceipt(order.id, { type: 'buyer', id: buyer.id });
    await pollPaymentsOnce();

    expect((await getContract(order.id)).state).toBe('SETTLED');
    const types = (await getTrace(lot.id)).map((e) => e.type);
    expect(types).toContain('DISPUTE_OPENED');
    expect(types).toContain('DISPUTE_RESOLVED');
    expect(types).toContain('PAYMENT_RELEASED');
    expect(types[types.length - 1]).toBe('SETTLED');
  });
});
