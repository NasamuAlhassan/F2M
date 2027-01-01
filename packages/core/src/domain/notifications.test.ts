import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../config';
import { db } from '../db/client';
import { contracts, demands, lots } from '../db/schema';
import { setGradingProvider } from '../providers/grading/index';
import { MockNotifyProvider, setNotifyProvider } from '../providers/notify/index';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { acceptFor, openOfferFor, testBuyer } from '../testing/fixtures';
import { createDemand } from './demands';
import { registerFarmer } from './farmers';
import { agreeGrading, confirmPickup, runGrading } from './gradingFlow';
import { confirmReceipt, sweepSettlement } from './settlement';
import { getLot, registerLot } from './lots';
import { listNotificationsForPhone, queueSms, sendPendingNotifications } from './notifications';
import { pollPaymentsOnce } from './paymentFlow';
import { addPhoto } from './photos';
import { getCommodityByCode } from './registries';
import { listVoiceCallsForPhone } from './voiceCalls';

const DAY = 24 * 60 * 60 * 1000;
const notifyMock = new MockNotifyProvider();

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
  setNotifyProvider(notifyMock);
});
afterAll(() => {
  setPaymentProvider(null);
  setNotifyProvider(null);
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

describe('SMS outbox (M11)', () => {
  it('texts the farmer at every step: offer, funding, grade, payout', async () => {
    await isolateYamLane();
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0292000111', name: 'Sms Flow', regionCode: 'WESTERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 500,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'WESTERN',
          });

    // Registration and the USSD listing each queued a receipt (M30), then the
    // engine's bid → sms.bidReceived with real figures (per unit, Phase 1), newest first.
    let inbox = await listNotificationsForPhone(farmer.phone);
    expect(inbox).toHaveLength(3);
    expect(inbox.map((n) => n.templateKey)).toEqual(['sms.bidReceived', 'sms.lotListed', 'sms.registered']);
    expect(inbox[1]!.message).toContain('2 Hundred (100 tubers) of Yam');
    expect(inbox[2]!.message).toContain('Welcome Sms Flow!');
    expect(inbox[0]!.message).toContain('Accra Fresh Markets Ltd offers 2 Hundred (100 tubers) of your Yam at GHS 1000.00 each (GHS 2000.00)');
    expect(inbox[0]!.message).toContain('*384*7247#');
    expect(inbox[0]!.status).toBe('pending');
    // The bid also rings the farmer, so it can be answered by keypad.
    const call = (await listVoiceCallsForPhone(farmer.phone))[0]!;
    expect(call.flow).toBe('bid');
    expect(call.offerId).toBe((await openOfferFor(farmer.id, lot.id))!.id);

    // The sweep delivers via the provider and marks it sent.
    const delivered = await sendPendingNotifications();
    expect(delivered).toBeGreaterThanOrEqual(1);
    expect((await listNotificationsForPhone(farmer.phone))[0]!.status).toBe('sent');
    expect(notifyMock.sent.some((s) => s.phone === farmer.phone)).toBe(true);

    const order = await acceptFor(farmer.id, lot.id);
    await pollPaymentsOnce();
    inbox = await listNotificationsForPhone(farmer.phone);
    // Accepting texts the deal, then funding texts the hold — the exact agreed total.
    // (Both can land in the same millisecond, so look them up by key.)
    const agreed = inbox.find((n) => n.templateKey === 'sms.offerAgreed')!;
    expect(agreed.message).toContain('2 Hundred (100 tubers) of Yam at GHS 1000.00 each, GHS 2000.00 in all');
    const funded = inbox.find((n) => n.templateKey === 'sms.funded')!;
    expect(funded.message).toContain('GHS 2000.00 is secured for your Yam');
    expect(inbox.slice(0, 2).map((n) => n.templateKey).sort()).toEqual(['sms.funded', 'sms.offerAgreed']);

    await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
    const buffer = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 170, g: 130, b: 70 } } })
      .jpeg()
      .toBuffer();
    await addPhoto({ contractId: order.id, buffer, actor: { type: 'buyer', id: buyer.id } });
    // A vision model's grade: the text quotes what it saw. (A stand-in's never does: see below.)
    setGradingProvider({
      name: 'hf',
      grade: async () => ({
        gradeBand: 'B',
        confidence: 0.9,
        reasons: [{ criterion: 'rot', observation: 'clean intact tubers', bandForCriterion: 'B' }],
        provider: 'hf',
        model: 'test/vision-model',
      }),
    });
    await runGrading(order.id);
    inbox = await listNotificationsForPhone(farmer.phone);
    expect(inbox[0]!.templateKey).toBe('sms.graded');
    // Phase 3: what comes now and what comes on receipt, in one message.
    expect(inbox[0]!.message).toContain('graded Grade B. GHS 600.00 is on its way to your MoMo now, and GHS 1400.00 when the buyer receives it');
    expect(inbox[0]!.message).toContain('Reason: clean intact tubers');

    await agreeGrading(order.id, farmer.id);
    await pollPaymentsOnce();
    const paid = async () => (await listNotificationsForPhone(farmer.phone, 50)).filter((n) => n.templateKey === 'sms.paid').map((n) => n.message);
    expect((await paid()).some((m) => m.includes('GHS 600.00 has been sent to your MoMo'))).toBe(true);

    await confirmReceipt(order.id, { type: 'buyer', id: buyer.id });
    await pollPaymentsOnce();
    expect((await listNotificationsForPhone(farmer.phone, 50)).some((n) => n.templateKey === 'sms.received' && n.message.includes('GHS 1400.00'))).toBe(true);
    expect((await paid()).some((m) => m.includes('GHS 1400.00 has been sent to your MoMo'))).toBe(true);
  });

  it('texts the rejection honestly', async () => {
    await isolateYamLane();
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: '0292000222', name: 'Sms Reject', regionCode: 'AHAFO' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 500,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'AHAFO',
          });
    const order = await acceptFor(farmer.id, lot.id);
    await pollPaymentsOnce();
    await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
    const buffer = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 40, g: 40, b: 40 } } })
      .jpeg()
      .toBuffer();
    await addPhoto({ contractId: order.id, buffer, actor: { type: 'buyer', id: buyer.id } });
    setGradingProvider({
      name: 'hf',
      grade: async () => ({
        gradeBand: 'REJECT',
        confidence: 0.95,
        reasons: [{ criterion: 'rot', observation: 'wet rot present', bandForCriterion: 'REJECT' }],
        provider: 'hf',
        model: 'test/vision-model',
      }),
    });
    await runGrading(order.id);

    // The owner's rule (2027-01-01): the AI's REJECT waits through her window first. She hears
    // the reason, that nothing is paid yet, and until when she can ask for an inspector.
    const first = (await listNotificationsForPhone(farmer.phone))[0]!;
    expect(first.templateKey).toBe('sms.rejectPending');
    expect(first.message).toContain('Reject: wet rot present');
    expect(first.message).toContain('ask for an inspector');
    expect((await getLot(lot.id)).status).not.toBe('registered');
    // The grade call rings too, so she can answer by voice.
    expect((await listVoiceCallsForPhone(farmer.phone)).some((c) => c.flow === 'grade' && c.contractId === order.id)).toBe(true);

    // Her window closes with no dispute: the buyer is refunded and she is told plainly.
    (await db.update(contracts).set({ gradedAt: Date.now() - config.DISPUTE_WINDOW_MINUTES * 60_000 - 60_000 }).where(eq(contracts.id, order.id)));
    await sweepSettlement();
    const inbox = await listNotificationsForPhone(farmer.phone);
    expect(inbox[0]!.templateKey).toBe('sms.rejected');
    expect(inbox[0]!.message).toContain('rejected at grading: wet rot present');
    expect(inbox[0]!.message).toContain('listed again');
    expect((await getLot(lot.id)).status).toBe('registered');
  });

  /** A yam order picked up and photographed, graded by the stand-in with `band`: its reason is rubric text, not a look at the photo. */
  async function standinGraded(phone: string, band: 'B' | 'REJECT') {
    await isolateYamLane();
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone, name: 'Sms Standin', regionCode: 'AHAFO' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 500,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'AHAFO',
          });
    const order = await acceptFor(farmer.id, lot.id);
    await pollPaymentsOnce();
    await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
    const buffer = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 120, g: 90, b: 50 } } })
      .jpeg()
      .toBuffer();
    await addPhoto({ contractId: order.id, buffer, actor: { type: 'buyer', id: buyer.id } });
    setGradingProvider({
      name: 'mock',
      grade: async () => ({
        gradeBand: band,
        confidence: 0.6,
        reasons: [{ criterion: 'rot', observation: 'rubric says no rot visible', bandForCriterion: band }],
        provider: 'mock',
      }),
    });
    await runGrading(order.id);
    return { farmer, lot };
  }

  it('texts a stand-in grade as a stand-in grade: no reason, and an inspector can be asked for', async () => {
    const { farmer } = await standinGraded('0292000333', 'B');
    const text = (await listNotificationsForPhone(farmer.phone))[0]!;
    expect(text.templateKey).toBe('sms.gradedStandin');
    expect(text.message).toContain('stand-in grade');
    expect(text.message).toContain('GHS 600.00 is on its way to your MoMo now');
    expect(text.message).toContain('inspector');
    expect(text.message).not.toContain('rubric says no rot visible');
    expect(text.message).not.toContain('Reason');
  });

  it('texts a stand-in rejection as a stand-in grade, with no reason', async () => {
    const { farmer, lot } = await standinGraded('0292000444', 'REJECT');
    const text = (await listNotificationsForPhone(farmer.phone))[0]!;
    expect(text.templateKey).toBe('sms.rejectedStandin');
    expect(text.message).toContain('stand-in grade');
    expect(text.message).toContain('listed again');
    expect(text.message).not.toContain('rubric says no rot visible');
    expect((await getLot(lot.id)).status).toBe('registered');
  });

  it('records provider failures on the outbox row', async () => {
    setNotifyProvider({
      name: 'mock',
      send: async () => {
        throw new Error('network down');
      },
    });
    const n = await queueSms({ phone: '+233240000123', locale: 'en', templateKey: 'sms.paid', params: { amount: 'GHS 1.00' } });
    await sendPendingNotifications();
    const failed = (await listNotificationsForPhone('+233240000123')).find((x) => x.id === n.id)!;
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('network down');
    setNotifyProvider(notifyMock);
  });
});

describe('the dial code in texts', () => {
  // *384*7247# is a placeholder: no USSD code has been applied for (docs/OVERVIEW.md, section 11).
  const PLACEHOLDER = '*384*7247#';
  const original = { simulator: config.simulatorEnabled, code: config.USSD_SHORTCODE };
  const restore = () => {
    config.simulatorEnabled = original.simulator;
    config.USSD_SHORTCODE = original.code;
  };
  const graded = (code: string) => ({
    commodity: 'Yam',
    band: 'Grade B',
    advance: 'GHS 600.00',
    rest: 'GHS 1400.00',
    code,
  });

  it('is the placeholder by default', () => {
    expect(original.code).toBe(PLACEHOLDER);
  });

  it('leaves the placeholder out of every text sent with the simulator off, and keeps the rest of the message', async () => {
    config.simulatorEnabled = false;
    try {
      const welcome = await queueSms({ phone: '+233292000555', locale: 'en', templateKey: 'sms.registered', params: { name: 'Ama', code: PLACEHOLDER } });
      expect(welcome.message).toBe('Farm to Market: Welcome Ama! Your farmer account is ready.');
      const grade = await queueSms({ phone: '+233292000555', locale: 'en', templateKey: 'sms.gradedStandin', params: graded(PLACEHOLDER) });
      expect(grade.message).not.toContain(PLACEHOLDER);
      expect(grade.message).not.toMatch(/dial/i);
      expect(grade.message).toContain('GHS 600.00 is on its way to your MoMo now');
      expect(grade.message).toMatch(/You can ask for an inspector to check it\.$/);
      // A driver's job offer names it under another placeholder.
      const job = await queueSms({ phone: '+233292000556', locale: 'en', templateKey: 'sms.jobOffer', params: { code: 'J-1', kg: 500, km: 12, fee: 'GHS 80.00', ussd: PLACEHOLDER } });
      expect(job.message).toBe('Farm to Market: Delivery job J-1 - 500kg over 12km, pays GHS 80.00.');
    } finally {
      restore();
    }
  });

  it('keeps it on the simulator, where only the demo phone shows the text', async () => {
    config.simulatorEnabled = true;
    try {
      const welcome = await queueSms({ phone: '+233292000557', locale: 'en', templateKey: 'sms.registered', params: { name: 'Ama', code: PLACEHOLDER } });
      expect(welcome.message).toBe(`Farm to Market: Welcome Ama! Your farmer account is ready. Dial ${PLACEHOLDER} to sell your produce.`);
    } finally {
      restore();
    }
  });

  it('keeps a real code whatever the simulator', async () => {
    config.simulatorEnabled = false;
    config.USSD_SHORTCODE = '*920*55#';
    try {
      const grade = await queueSms({ phone: '+233292000558', locale: 'en', templateKey: 'sms.gradedStandin', params: graded('*920*55#') });
      expect(grade.message).toContain('Dial *920*55#, My lots.');
    } finally {
      restore();
    }
  });
});
