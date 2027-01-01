import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../config';
import { db } from '../db/client';
import { contracts, demands, inspections, lots, payments, type Grading } from '../db/schema';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { setGradingProvider, type GradingResult } from '../providers/grading/index';
import { acceptFor, inspectorGrades, testBuyer } from '../testing/fixtures';
import { getContract } from './contracts';
import { createDemand } from './demands';
import { registerFarmer } from './farmers';
import { agreeGrading, confirmPickup, disputeGrading, ghanaClock, graderOf, listGradingsForContract, photosHash, rejectWaitsUntil, runGrading } from './gradingFlow';
import { confirmReceipt, sweepSettlement } from './settlement';
import { listBuyerNotifications } from './buyerNotifications';
import { listNotificationsForPhone } from './notifications';
import { accountBalance, ACCOUNTS, allJournalsBalanced, contractEscrowBalance } from './ledger';
import { requestInspection } from './inspections';
import { getLot, registerLot } from './lots';
import { pollPaymentsOnce } from './paymentFlow';
import { addPhoto, listPhotosForContract } from './photos';
import { getCommodityByCode } from './registries';
import { getTrace } from './trace';

const DAY = 24 * 60 * 60 * 1000;

/**
 * A grading provider whose next verdicts are scripted: the stand-in's, or with `model` a real
 * model's. The stand-in never rejects (providers/grading/mockProvider.ts), so a REJECT is a model's.
 */
const verdicts: GradingResult[] = [];
function scriptVerdict(gradeBand: string, confidence = 0.9, model?: string) {
  verdicts.push({
    gradeBand,
    confidence,
    reasons: [{ criterion: 'rot', observation: `scripted ${gradeBand} verdict`, bandForCriterion: gradeBand }],
    ...(model ? { provider: 'hf' as const, model } : { provider: 'mock' as const }),
  });
}

/** The grader every test starts with: the next scripted verdict. */
const scripted = () =>
  setGradingProvider({
    name: 'mock',
    grade: async () => {
      const next = verdicts.shift();
      if (!next) throw new Error('no scripted verdict');
      return next;
    },
  });

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
  scripted();
});
afterAll(() => {
  setPaymentProvider(null);
  setGradingProvider(null);
});

async function fundedContract(phone: string) {
  const yam = getCommodityByCode('YAM');
  (await db.update(demands)
        .set({ status: 'cancelled' })
        .where(and(eq(demands.commodityId, yam.id), inArray(demands.status, ['open', 'partially_matched']))));
  (await db.update(lots)
        .set({ status: 'withdrawn' })
        .where(and(eq(lots.commodityId, yam.id), eq(lots.status, 'registered'))));

  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone, name: `Grade ${phone.slice(-4)}`, regionCode: 'GREATER_ACCRA' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
  await createDemand({
        buyerId: buyer.id,
        commodityCode: 'YAM',
        quantityKg: 500,
        minBand: 'B',
        basePricePerKg: 400, // B=400/kg → the B lot is bid 2 × 250kg at 100,000p: 200,000p agreed
        windowStart: Date.now(),
        windowEnd: Date.now() + 14 * DAY,
        regionCode: 'GREATER_ACCRA',
      });
  const order = await acceptFor(farmer.id, lot.id);
  expect(order.buyerId).toBe(buyer.id);
  await pollPaymentsOnce();
  expect((await getContract(order.id)).state).toBe('FUNDS_HELD');
  return { farmer, lot, buyer, contractId: order.id };
}

/** The agreed total of every fixture deal: 2 units × 100,000p. */
const AGREED_TOTAL = 500 * 400;

async function photoBuffer(color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({ create: { width: 1400, height: 900, channels: 3, background: color } })
    .jpeg()
    .toBuffer();
}

describe('grading flow (M5)', () => {
  it('grades from pickup photos; agreeing pays the advance and hands the order to the buyer', async () => {
    const { farmer, lot, contractId } = await fundedContract('0281000111');

    await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
    expect((await getContract(contractId)).state).toBe('PICKUP_CONFIRMED');

    // Grading refuses to run blind.
    await expect(runGrading(contractId)).rejects.toThrow(/photo/);

    const photo = await addPhoto({
      contractId,
      buffer: await photoBuffer({ r: 200, g: 160, b: 60 }),
      actor: { type: 'buyer', id: 'test' },
    });
    expect(photo.bytes).toBeGreaterThan(0);
    expect(await listPhotosForContract(contractId)).toHaveLength(1);

    scriptVerdict('B');
    const grading = await runGrading(contractId);
    expect(grading.status).toBe('completed');

    const contract = await getContract(contractId);
    expect(contract.state).toBe('GRADED');
    expect(contract.finalGrade).toBe('B');
    expect(contract.finalAmount).toBe(AGREED_TOTAL);

    const types = (await getTrace(lot.id)).map((e) => e.type);
    expect(types).toContain('PHOTO_ADDED');
    expect(types).toContain('GRADED');

    // Phase 3: agreeing pays the advance (30%) and, with no transport job,
    // starts the buyer's 24 h receipt clock now rather than after the window.
    await agreeGrading(contractId, farmer.id);
    await pollPaymentsOnce();
    expect(await getContract(contractId)).toMatchObject({ state: 'DELIVERED', advanceAmount: Math.round(AGREED_TOTAL * 0.3) });
    // The balance follows the buyer's receipt.
    await confirmReceipt(contractId, { type: 'buyer', id: (await getContract(contractId)).buyerId });
    await pollPaymentsOnce();
    expect((await getContract(contractId)).state).toBe('SETTLED');
    expect(await contractEscrowBalance(contractId)).toBe(0);
    expect(await allJournalsBalanced()).toBe(true);
  });

  // The owner's rule (2027-01-01, D-070): a dispute books an inspector, and the inspector's grade is
  // final. This test used to run a second AI grade after the dispute; now the inspector grades.
  it('a dispute books an inspector, and the inspector’s grade is final', async () => {
    const { farmer, contractId } = await fundedContract('0281000222');
    await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
    await addPhoto({ contractId, buffer: await photoBuffer({ r: 120, g: 40, b: 30 }), actor: { type: 'buyer', id: 'test' } });

    scriptVerdict('C', 0.55);
    await runGrading(contractId);
    expect((await getContract(contractId)).finalGrade).toBe('C');
    // An agreed deal pays its agreed total whatever the grade (Phase 1) — C pays the same as B.
    expect((await getContract(contractId)).finalAmount).toBe(AGREED_TOTAL);

    await disputeGrading(contractId, farmer.id, 'the tubers were fresh this morning');
    expect((await getContract(contractId)).state).toBe('DISPUTED');

    await inspectorGrades(contractId, 'B');
    const contract = await getContract(contractId);
    expect(contract.state).toBe('GRADED');
    expect(contract.finalGrade).toBe('B');
    expect(contract.finalAmount).toBe(AGREED_TOTAL);

    const history = await listGradingsForContract(contractId);
    expect(history).toHaveLength(2);
    expect(history.find((g) => g.attempt === 1)?.status).toBe('resolved');
    expect(history.find((g) => g.attempt === 2)?.provider).toBe('inspector');
    // Both attempts pinned the same rubric version.
    expect(new Set(history.map((g) => g.rubricId)).size).toBe(1);

    await expect((() => disputeGrading(contractId, farmer.id))()).rejects.toThrow(/final/);
  });

  // The owner's rule (2027-01-01): a model's REJECT no longer refunds at once. It waits through the
  // farmer's grade window with the money held, so a machine's reading alone never ends a sale.
  it('holds the buyer’s money through the farmer’s window on a real model’s REJECT, then the sweep refunds', async () => {
    const { farmer, lot, buyer, contractId } = await fundedContract('0281000333');
    await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
    await addPhoto({ contractId, buffer: await photoBuffer({ r: 30, g: 30, b: 30 }), actor: { type: 'buyer', id: 'test' } });

    const escrowBefore = await contractEscrowBalance(contractId);
    scriptVerdict('REJECT', 0.95, 'vision/model');
    const grading = await runGrading(contractId);
    expect(grading).toMatchObject({ provider: 'hf', model: 'vision/model', gradeBand: 'REJECT' });
    await pollPaymentsOnce();

    // Held: nothing refunded, nothing paid out, the lot not relisted yet.
    const held = await getContract(contractId);
    expect(held).toMatchObject({ state: 'GRADED', finalGrade: 'REJECT', finalAmount: 0, advanceAmount: null });
    expect(await contractEscrowBalance(contractId)).toBe(escrowBefore);
    expect(await allJournalsBalanced()).toBe(true);
    expect((await getLot(lot.id)).status).not.toBe('registered');
    const until = held.gradedAt! + config.DISPUTE_WINDOW_MINUTES * 60_000;
    expect(await rejectWaitsUntil(held)).toBe(until);

    // Both sides are told it waits, and until when.
    const sms = (await listNotificationsForPhone(farmer.phone))[0]!;
    expect(sms.templateKey).toBe('sms.rejectPending');
    expect(sms.message).toContain(`by ${ghanaClock(until)}`);
    expect(sms.message).toContain('ask for an inspector');
    const notice = (await listBuyerNotifications(buyer.id)).find((n) => n.contractId === contractId)!;
    expect(notice.templateKey).toBe('notif.rejectPending');
    expect(notice.message).toContain(ghanaClock(until));

    // The sweep leaves it alone while the window is open.
    await sweepSettlement();
    expect((await getContract(contractId)).state).toBe('GRADED');

    // The window closes with no dispute: the sweep refunds the buyer in full.
    await db.update(contracts).set({ gradedAt: Date.now() - config.DISPUTE_WINDOW_MINUTES * 60_000 - 60_000 }).where(eq(contracts.id, contractId));
    await sweepSettlement();
    const ended = await getContract(contractId);
    expect(ended).toMatchObject({ state: 'CANCELLED_REFUNDED', endReasonKey: 'grade_reject' });
    expect(await contractEscrowBalance(contractId)).toBe(0);
    expect(await allJournalsBalanced()).toBe(true);
    expect((await getLot(lot.id)).status).toBe('registered'); // produce back on the market
    expect((await listNotificationsForPhone(farmer.phone))[0]!.templateKey).toBe('sms.rejected');
    expect((await listBuyerNotifications(buyer.id)).find((n) => n.contractId === contractId)!.templateKey).toBe('notif.rejected');
  });

  it('refunds at once when the farmer accepts a model’s REJECT inside the window', async () => {
    const { farmer, contractId } = await fundedContract('0281000334');
    await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
    await addPhoto({ contractId, buffer: await photoBuffer({ r: 60, g: 130, b: 200 }), actor: { type: 'buyer', id: 'test' } });
    scriptVerdict('REJECT', 0.95, 'vision/model');
    await runGrading(contractId);

    await agreeGrading(contractId, farmer.id);
    expect(await getContract(contractId)).toMatchObject({ state: 'CANCELLED_REFUNDED', endReasonKey: 'grade_reject' });
    expect(await contractEscrowBalance(contractId)).toBe(0);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('a farmer who disputes a model’s REJECT has asked for an inspector, and the model waits for them', async () => {
    const { farmer, contractId } = await fundedContract('0281000335');
    await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
    await addPhoto({ contractId, buffer: await photoBuffer({ r: 180, g: 220, b: 20 }), actor: { type: 'buyer', id: 'test' } });
    const escrowBefore = await contractEscrowBalance(contractId);
    scriptVerdict('REJECT', 0.95, 'vision/model');
    await runGrading(contractId);

    await disputeGrading(contractId, farmer.id, 'the grain was dry');
    expect((await getContract(contractId)).state).toBe('DISPUTED');
    const asked = await db.select().from(inspections).where(eq(inspections.contractId, contractId));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ requestedByKind: 'farmer', status: 'requested' });
    expect(asked[0]!.appealDueAt).not.toBeNull();
    await expect(runGrading(contractId)).rejects.toMatchObject({ code: 'INSPECTION_PENDING' });
    expect(await contractEscrowBalance(contractId)).toBe(escrowBefore);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('with real money, the stand-in grader never decides a grade, not even as the fallback', async () => {
    const { farmer, contractId } = await fundedContract('0281000444');
    await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
    await addPhoto({ contractId, buffer: await photoBuffer({ r: 90, g: 90, b: 90 }), actor: { type: 'buyer', id: 'test' } });

    const paymentProvider = config.PAYMENT_PROVIDER;
    config.PAYMENT_PROVIDER = 'manual';
    try {
      // Its band is a hash of the stored photos, which the uploader can read and choose.
      setGradingProvider(null);
      await expect(runGrading(contractId)).rejects.toMatchObject({ code: 'GRADER_UNAVAILABLE', status: 409 });
      setGradingProvider({ name: 'hf', grade: async () => { throw new Error('model cold'); } });
      await expect(runGrading(contractId)).rejects.toMatchObject({ code: 'GRADER_UNAVAILABLE', status: 409 });
      expect((await getContract(contractId)).state).toBe('PICKUP_CONFIRMED');

      // A real grader's answer still decides.
      setGradingProvider({
        name: 'hf',
        grade: async () => ({ gradeBand: 'B', confidence: 0.8, reasons: [{ criterion: 'rot', observation: 'sound', bandForCriterion: 'B' }], provider: 'hf' }),
      });
      await runGrading(contractId);
      expect((await getContract(contractId)).state).toBe('GRADED');
    } finally {
      config.PAYMENT_PROVIDER = paymentProvider;
      setGradingProvider({
        name: 'mock',
        grade: async () => {
          const next = verdicts.shift();
          if (!next) throw new Error('no scripted verdict');
          return next;
        },
      });
    }
  });
});

// The owner's rule (2027-01-01, D-070): a contested grade is decided by a person. Every dispute,
// whatever the grade, books an independent inspector whose grade is final; no model grades it again.
describe('every dispute goes to an inspector', () => {
  /** Picked up, one photo of its own, graded B by a real model that counts how often it is asked. */
  async function gradedB(phone: string, shade: number) {
    const order = await fundedContract(phone);
    await confirmPickup(order.contractId, { type: 'farmer', id: order.farmer.id });
    await addPhoto({ contractId: order.contractId, buffer: await photoBuffer({ r: shade, g: 200, b: 140 }), actor: { type: 'buyer', id: 'test' } });
    const asked = { calls: 0 };
    setGradingProvider({
      name: 'hf',
      grade: async () => {
        asked.calls += 1;
        return { gradeBand: 'B', confidence: 0.8, reasons: [{ criterion: 'rot', observation: 'a few soft tubers', bandForCriterion: 'B' }], provider: 'hf', model: 'vision/model' };
      },
    });
    await runGrading(order.contractId);
    await pollPaymentsOnce(); // the advance lands
    return { ...order, asked };
  }
  const advancePayouts = async (contractId: string) =>
    (await db.select().from(payments).where(and(eq(payments.contractId, contractId), eq(payments.direction, 'disbursement')))).length;

  it('a dispute of a B books an inspector, and no model is asked to grade it again', async () => {
    const { farmer, contractId, asked } = await gradedB('0281001111', 11);
    try {
      expect(asked.calls).toBe(1);
      const escrowBefore = await contractEscrowBalance(contractId);

      await disputeGrading(contractId, farmer.id, 'it is grade A', 'ussd');
      expect((await getContract(contractId)).state).toBe('DISPUTED');
      const booked = await db.select().from(inspections).where(eq(inspections.contractId, contractId));
      expect(booked).toHaveLength(1);
      expect(booked[0]).toMatchObject({ requestedByKind: 'farmer', status: 'requested', channel: 'ussd', reason: 'it is grade A' });
      expect(booked[0]!.appealDueAt).not.toBeNull();

      // The farmer is told an inspector is coming; nothing says the AI looks again.
      const texts = await listNotificationsForPhone(farmer.phone);
      expect(texts.some((n) => n.templateKey === 'sms.inspectionRequested')).toBe(true);
      expect(texts.some((n) => /re-grade|graded again/i.test(n.message))).toBe(false);

      // No model grades it: not while the inspector is due, nor once their time has run out.
      await expect(runGrading(contractId)).rejects.toMatchObject({ code: 'INSPECTION_PENDING' });
      await db.update(inspections).set({ dueAt: Date.now() - 1000, appealDueAt: Date.now() - 1000 }).where(eq(inspections.contractId, contractId));
      await expect(runGrading(contractId)).rejects.toMatchObject({ code: 'DISPUTE_FOR_INSPECTOR', status: 409 });
      expect(asked.calls).toBe(1);
      expect((await getContract(contractId)).state).toBe('DISPUTED');
      expect(await contractEscrowBalance(contractId)).toBe(escrowBefore);
      expect(await allJournalsBalanced()).toBe(true);
    } finally {
      scripted();
    }
  });

  it.each([
    ['A', '0281001222', 22],
    ['B', '0281001333', 33],
  ] as const)('the inspector’s %s is final and the sale goes on with it: the advance is not sent twice', async (band, phone, shade) => {
    const { farmer, buyer, contractId, asked } = await gradedB(phone, shade);
    try {
      const advance = (await getContract(contractId)).advanceAmount;
      expect(advance).toBe(Math.round(AGREED_TOTAL * config.FARMER_ADVANCE_PERCENT / 100));
      expect(await advancePayouts(contractId)).toBe(1);

      await disputeGrading(contractId, farmer.id);
      await inspectorGrades(contractId, band, 'Sound tubers, clean and dry');
      await pollPaymentsOnce();

      expect(asked.calls).toBe(1);
      expect(await getContract(contractId)).toMatchObject({ state: 'GRADED', finalGrade: band, finalAmount: AGREED_TOTAL, advanceAmount: advance });
      const [latest, first] = await listGradingsForContract(contractId);
      expect(latest).toMatchObject({ provider: 'inspector', gradeBand: band, status: 'completed' });
      expect(first).toMatchObject({ provider: 'hf', status: 'resolved' });
      expect(await advancePayouts(contractId)).toBe(1);
      expect(await accountBalance(ACCOUNTS.farmerPayable(farmer.id))).toBe(advance);
      // Both sides hear the inspector's grade, and it cannot be disputed again.
      expect((await listNotificationsForPhone(farmer.phone)).some((n) => n.templateKey === 'sms.gradedByInspector')).toBe(true);
      expect((await listBuyerNotifications(buyer.id)).some((n) => n.contractId === contractId && n.templateKey === 'notif.inspectionDone')).toBe(true);
      await expect(disputeGrading(contractId, farmer.id)).rejects.toMatchObject({ code: 'INSPECTOR_FINAL' });
      expect(await contractEscrowBalance(contractId)).toBe(AGREED_TOTAL - advance!);
      expect(await allJournalsBalanced()).toBe(true);
    } finally {
      scripted();
    }
  });

  it('the inspector’s REJECT refunds the buyer what is still held; the farmer keeps the advance already sent', async () => {
    const { farmer, buyer, lot, contractId, asked } = await gradedB('0281001444', 44);
    try {
      const advance = (await getContract(contractId)).advanceAmount!;
      const refundsBefore = await accountBalance(ACCOUNTS.buyerRefunds(buyer.id));

      await disputeGrading(contractId, farmer.id, 'it is grade A');
      await inspectorGrades(contractId, 'REJECT', 'Rot through half the tubers');
      await pollPaymentsOnce();

      expect(asked.calls).toBe(1);
      expect(await getContract(contractId)).toMatchObject({ state: 'CANCELLED_REFUNDED', endReasonKey: 'grade_reject', finalGrade: 'REJECT' });
      expect((await accountBalance(ACCOUNTS.buyerRefunds(buyer.id))) - refundsBefore).toBe(AGREED_TOTAL - advance);
      expect(await accountBalance(ACCOUNTS.farmerPayable(farmer.id))).toBe(advance);
      expect(await contractEscrowBalance(contractId)).toBe(0);
      expect(await allJournalsBalanced()).toBe(true);
      expect((await getLot(lot.id)).status).toBe('registered'); // back on the market
      const notice = (await listBuyerNotifications(buyer.id)).find((n) => n.contractId === contractId && n.templateKey.startsWith('notif.rejected'))!;
      expect(notice.templateKey).toBe('notif.rejectedAdvanceKept');
    } finally {
      scripted();
    }
  });

  it('is refused before anything changes when an inspector already reported on the graded order', async () => {
    const { farmer, contractId } = await gradedB('0281001555', 55);
    try {
      // The buyer asked after the grade; the finding came in as evidence (docs/DECISIONS.md D-070).
      await requestInspection({ contractId, by: { kind: 'buyer', id: (await getContract(contractId)).buyerId }, channel: 'web' });
      await inspectorGrades(contractId, 'C');
      expect(await getContract(contractId)).toMatchObject({ state: 'GRADED', finalGrade: 'B' });

      await expect(disputeGrading(contractId, farmer.id)).rejects.toMatchObject({ code: 'ALREADY_INSPECTED', status: 409 });
      expect(await getContract(contractId)).toMatchObject({ state: 'GRADED', finalGrade: 'B' });
      expect((await listGradingsForContract(contractId))[0]!.status).toBe('completed');
    } finally {
      scripted();
    }
  });
});

describe('which photos are graded, and reusing a real grade', () => {
  const actor = { type: 'buyer' as const, id: 'test' };
  const real = (gradeBand: string, model = 'vision/model'): GradingResult => ({
    gradeBand,
    confidence: 0.8,
    reasons: [{ criterion: 'rot', observation: `read ${gradeBand} from the photo`, bandForCriterion: gradeBand }],
    provider: 'hf',
    model,
  });
  const backToScripted = () =>
    setGradingProvider({
      name: 'mock',
      grade: async () => {
        const next = verdicts.shift();
        if (!next) throw new Error('no scripted verdict');
        return next;
      },
    });

  it('sends at most three photos, the newest, and records which ones were graded', async () => {
    const { farmer, contractId } = await fundedContract('0281000555');
    await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
    const added = [];
    for (const color of [{ r: 10, g: 20, b: 30 }, { r: 40, g: 50, b: 60 }, { r: 70, g: 80, b: 90 }, { r: 100, g: 110, b: 120 }]) {
      added.push(await addPhoto({ contractId, buffer: await photoBuffer(color), actor }));
      await new Promise((r) => setTimeout(r, 5)); // each photo its own moment
    }
    const sent: string[][] = [];
    setGradingProvider({
      name: 'hf',
      grade: async (req) => {
        sent.push(req.images.map((i) => i.base64));
        return real('B');
      },
    });
    try {
      const grading = await runGrading(contractId);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toHaveLength(3); // Groq's vision model takes three; a fourth used to cost the real grade
      const newest = added.slice(1).map((p) => p.id);
      expect([...(JSON.parse(grading.photoIds ?? '[]') as string[])].sort()).toEqual([...newest].sort());
      expect(grading).toMatchObject({ provider: 'hf', model: 'vision/model', reusedFrom: null });
      expect(grading.readAt).toBeGreaterThan(0);
      expect(grading.photosHash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      backToScripted();
    }
  });

  it('reuses a real grade of the same photos instead of asking again, with its model and date, even with real money', async () => {
    const photo = await photoBuffer({ r: 13, g: 170, b: 77 });
    const first = await fundedContract('0281000666');
    await confirmPickup(first.contractId, { type: 'farmer', id: first.farmer.id });
    await addPhoto({ contractId: first.contractId, buffer: photo, actor });
    let calls = 0;
    setGradingProvider({ name: 'hf', grade: async () => ((calls += 1), real('A')) });
    const paymentProvider = config.PAYMENT_PROVIDER;
    try {
      const original = await runGrading(first.contractId);
      expect(calls).toBe(1);

      const second = await fundedContract('0281000777');
      await confirmPickup(second.contractId, { type: 'farmer', id: second.farmer.id });
      await addPhoto({ contractId: second.contractId, buffer: photo, actor });
      // The model host is down now, and money is real: the saved reading answers, not the stand-in.
      setGradingProvider({
        name: 'hf',
        grade: async () => {
          calls += 1;
          throw new Error('model down');
        },
      });
      config.PAYMENT_PROVIDER = 'manual';
      const reused = await runGrading(second.contractId);
      expect(calls).toBe(1); // not asked again
      expect(reused).toMatchObject({
        status: 'completed',
        provider: 'hf',
        model: 'vision/model',
        gradeBand: 'A',
        reusedFrom: original.id,
        readAt: original.readAt,
        photosHash: original.photosHash,
      });
      expect((await getContract(second.contractId)).finalGrade).toBe('A');
      config.PAYMENT_PROVIDER = paymentProvider;

      // A farmer who questions the grade gets an inspector (D-070): no model reads it again, and no
      // saved reading answers for it. This used to expect a fresh AI re-grade.
      await disputeGrading(second.contractId, second.farmer.id, 'look again');
      setGradingProvider({ name: 'hf', grade: async () => ((calls += 1), real('B')) });
      await expect(runGrading(second.contractId)).rejects.toMatchObject({ code: 'INSPECTION_PENDING' });
      expect(calls).toBe(1);
      expect((await getContract(second.contractId)).state).toBe('DISPUTED');
    } finally {
      config.PAYMENT_PROVIDER = paymentProvider;
      backToScripted();
    }
  });

  it('never reuses a stand-in grade as if a model had read the photos', async () => {
    const photo = await photoBuffer({ r: 201, g: 33, b: 150 });
    const first = await fundedContract('0281000888');
    await confirmPickup(first.contractId, { type: 'farmer', id: first.farmer.id });
    await addPhoto({ contractId: first.contractId, buffer: photo, actor });
    scriptVerdict('A'); // the stand-in's answer
    await runGrading(first.contractId);

    const second = await fundedContract('0281000999');
    await confirmPickup(second.contractId, { type: 'farmer', id: second.farmer.id });
    await addPhoto({ contractId: second.contractId, buffer: photo, actor });
    let calls = 0;
    setGradingProvider({ name: 'hf', grade: async () => ((calls += 1), real('C')) });
    try {
      const graded = await runGrading(second.contractId);
      expect(calls).toBe(1);
      expect(graded).toMatchObject({ gradeBand: 'C', provider: 'hf', reusedFrom: null });
    } finally {
      backToScripted();
    }
  });

  it('keys a saved reading by the rubric and the photo bytes, whatever their order', () => {
    const a = { mime: 'image/jpeg', base64: Buffer.from('photo a').toString('base64') };
    const b = { mime: 'image/jpeg', base64: Buffer.from('photo b').toString('base64') };
    expect(photosHash('rubric-1', [a, b])).toBe(photosHash('rubric-1', [b, a]));
    expect(photosHash('rubric-1', [a, b])).not.toBe(photosHash('rubric-2', [a, b]));
    expect(photosHash('rubric-1', [a])).not.toBe(photosHash('rubric-1', [a, b]));
  });
});

describe('graderOf: who gave a grade, as the screens say it', () => {
  const row = (over: Partial<Grading>): Grading => ({
    id: 'g1',
    contractId: 'c1',
    lotId: 'l1',
    rubricId: 'r1',
    attempt: 1,
    provider: 'hf',
    model: 'qwen/qwen3.8-27b',
    gradeBand: 'B',
    confidence: 0.8,
    reasons: '[]',
    rawResponse: null,
    status: 'completed',
    photoIds: '["p1","p2"]',
    photosHash: 'h',
    readAt: 111,
    reusedFrom: null,
    createdAt: 222,
    ...over,
  });

  it('names the model and when it read the photos; a reused reading keeps its first date', () => {
    expect(graderOf(row({}))).toEqual({ kind: 'ai', model: 'qwen/qwen3.8-27b', readAt: 111, reused: false, photoIds: ['p1', 'p2'] });
    expect(graderOf(row({ reusedFrom: 'g0', readAt: 50 }))).toMatchObject({ kind: 'ai', readAt: 50, reused: true });
    // A grade from before readAt existed was read when it was made.
    expect(graderOf(row({ readAt: null, photoIds: null }))).toMatchObject({ kind: 'ai', readAt: 222, photoIds: [] });
  });

  it('calls the stand-in a stand-in and an inspector an inspector, and a grade not given yet nothing', () => {
    expect(graderOf(row({ provider: 'mock', model: null, readAt: null }))).toEqual({ kind: 'standin', model: null, readAt: null, reused: false, photoIds: [] });
    expect(graderOf(row({ provider: 'inspector', model: null }))).toEqual({ kind: 'inspector', model: null, readAt: null, reused: false, photoIds: [] });
    expect(graderOf(row({ status: 'pending', provider: 'mock', gradeBand: null }))).toBeNull();
    expect(graderOf(row({ status: 'failed', gradeBand: null }))).toBeNull();
  });
});
