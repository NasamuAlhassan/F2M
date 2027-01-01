import {
  addPhoto,
  confirmPickup,
  createDemand,
  db,
  getCommodityByCode,
  MockPaymentProvider,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
} from '@ftm/core';
import { acceptFor, testBuyer } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleUssdRequest } from './index';
import { endUssdSession } from './machine';

/**
 * The farmer's grade screen on USSD (commit 0c9913a did the same for her text and her grade call):
 * a vision model's or an inspector's grade shows its reason; the stand-in's "reason" is rubric text,
 * not something seen in the photo, so its screen says it is a stand-in grade and quotes none.
 */

const DAY = 24 * 60 * 60 * 1000;

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(() => {
  setPaymentProvider(null);
  setGradingProvider(null);
});

async function dial(phone: string, inputs: string[]): Promise<string[]> {
  const sessionId = `grade-${Math.random().toString(36).slice(2)}`;
  const responses: string[] = [await handleUssdRequest({ sessionId, phoneNumber: phone, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    responses.push(await handleUssdRequest({ sessionId, phoneNumber: phone, text: history.join('*') }));
    if (responses[responses.length - 1]!.startsWith('END')) break;
  }
  if (!responses[responses.length - 1]!.startsWith('END')) await endUssdSession(sessionId);
  return responses;
}

/** A yam order picked up, photographed and graded C by `grader`; the farmer's screen for it. */
async function gradeScreen(phone: string, grader: 'hf' | 'mock'): Promise<string> {
  const yam = getCommodityByCode('YAM');
  await db.update(schema.demands).set({ status: 'cancelled' }).where(and(eq(schema.demands.commodityId, yam.id), inArray(schema.demands.status, ['open', 'partially_matched'])));
  await db.update(schema.lots).set({ status: 'withdrawn' }).where(and(eq(schema.lots.commodityId, yam.id), eq(schema.lots.status, 'registered')));
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone, name: 'Grade Screen', regionCode: 'AHAFO' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
  await createDemand({
    buyerId: buyer.id,
    commodityCode: 'YAM',
    quantityKg: 500,
    minBand: 'C',
    basePricePerKg: 400,
    windowStart: Date.now(),
    windowEnd: Date.now() + 7 * DAY,
    regionCode: 'AHAFO',
  });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
  // Different photos for each: a model's reading of the same photos would be reused for the next grade.
  const photo = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 200, g: grader === 'hf' ? 170 : 160, b: 80 } } })
    .jpeg()
    .toBuffer();
  await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
  setGradingProvider({
    name: grader,
    grade: async () => ({
      gradeBand: 'C',
      confidence: 0.8,
      reasons: [{ criterion: 'moisture', observation: 'some kernels still damp', bandForCriterion: 'C' }],
      provider: grader,
      ...(grader === 'hf' ? { model: 'test/vision-model' } : {}),
    }),
  });
  await runGrading(order.id);
  const screens = await dial(phone, ['3', '1']); // My lots, the first
  return screens[screens.length - 1]!;
}

describe('the grade screen', () => {
  it('shows what a vision model saw', async () => {
    const screen = await gradeScreen('+233209996601', 'hf');
    expect(screen).toContain('Grade C.');
    expect(screen).toContain('Reason: some kernels still damp');
    expect(screen).toContain('1. Agree');
  });

  it('calls a stand-in grade one and quotes no reason', async () => {
    const screen = await gradeScreen('+233209996602', 'mock');
    expect(screen).toContain('Grade C.');
    expect(screen).toContain('Stand-in grade, not read from the photo.');
    expect(screen).not.toContain('some kernels still damp');
    expect(screen).not.toContain('Reason');
    expect(screen).toContain('1. Agree');
    expect(screen).toContain('2. Dispute');
    expect([...screen.replace(/^CON /, '')].length).toBeLessThanOrEqual(182);
  });
});
