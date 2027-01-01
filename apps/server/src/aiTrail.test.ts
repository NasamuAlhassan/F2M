import {
  acceptJob,
  addPhoto,
  agreeGrading,
  config,
  confirmJobPickup,
  confirmPickup,
  createDemand,
  db,
  disputeGrading,
  getCommodityByCode,
  getContract,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  registerDriver,
  registerFarmer,
  registerLot,
  requestTransport,
  runGrading,
  saveVoiceListing,
  schema,
  setGradingProvider,
  setPaymentProvider,
  sweepSettlement,
} from '@ftm/core';
import { acceptFor, inspectorGrades, testBuyer, testBuyerToken, testLoginToken, testToken } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * "AI at work" on the deal page: what the machine did on one trade, read from stored records only.
 * Each step says whether a model, F2M's fixed rules or a person did it, and who decided. The farmer
 * (and staff) may read what the speech model heard; the buyer and the driver may not. The driver sees
 * no price. No risk flag is ever part of it.
 */

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074981${String(++seq).padStart(2, '0')}`;
const DAY = 24 * 60 * 60 * 1000;

const HEARD = 'M mali kɔŋkɔŋ bɔhi anahi';
const ENGLISH = 'I have four bags of cowpea, ninety-five cedis a bag';
const MODEL = 'test-org/vision-grader-7b';

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
  // Fresh market reports for cowpea: the listing's price check rests on them.
  const cowpea = getCommodityByCode('COWPEA');
  await db.insert(schema.priceObservations).values(
    [880, 900, 920, 900, 910].map((perKg, i) => ({
      commodityId: cowpea.id,
      regionCode: 'UPPER_EAST',
      pricePerKg: perKg,
      source: 'market' as const,
      reporterKey: `reporter:trail-${i}`,
      refId: `trail-market-${i}`,
      observedAt: Date.now() - (i + 1) * DAY,
    })),
  );
});
afterEach(() => setGradingProvider(null));
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});

const get = (url: string, token: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
const trailOf = async (id: string, token: string) => {
  const res = await get(`/api/deals/${id}/trail`, token);
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return res.json();
};

/** A cowpea sale, bid on directly by the buyer, picked up by a driver and graded from a photo. */
async function gradedDeal(opts: { voice?: 'speech' | 'keypad'; grader?: 'hf' | 'standin' | 'reject'; channel?: 'ussd' | 'ivr' | 'web'; transport?: boolean } = {}) {
  if (opts.grader === 'reject') {
    // Only a real model (or an inspector) rejects: the stand-in never does.
    setGradingProvider({
      name: 'hf',
      grade: async () => ({
        gradeBand: 'REJECT',
        confidence: 0.9,
        reasons: [{ criterion: 'mould', observation: 'Mould through the bags', bandForCriterion: 'REJECT' }],
        provider: 'hf',
        model: MODEL,
      }),
    });
  }
  if (opts.grader === 'hf') {
    setGradingProvider({
      name: 'hf',
      grade: async () => ({
        gradeBand: 'B',
        confidence: 0.82,
        reasons: [{ criterion: 'foreign_matter', observation: 'A few husks among the grain', bandForCriterion: 'B' }],
        provider: 'hf',
        model: MODEL,
      }),
    });
  }
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: phone(), name: 'Ama Trail', regionCode: 'UPPER_EAST', district: 'Bawku' });
  const channel = opts.voice ? 'ivr' : (opts.channel ?? 'ussd');
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'COWPEA', unitCode: 'BAG_100KG', unitQty: 4, declaredBand: 'A', askingPricePerUnit: 95_000, channel });
  if (opts.voice === 'speech') {
    await saveVoiceListing({
      phone: farmer.phone,
      farmerId: farmer.id,
      locale: 'dag',
      heard: [{ transcript: HEARD, english: ENGLISH, audioRef: 'https://gateway.example/recordings/1.wav' }],
      parsed: { commodityCode: 'COWPEA', unitCode: 'BAG_100KG', unitQty: 4, pricePerUnit: 95_000, readyInDays: 0, declaredBand: 'A', aiFilled: ['readyInDays'] },
      lotId: lot.id,
    });
  }
  if (opts.voice === 'keypad') {
    await saveVoiceListing({ phone: farmer.phone, farmerId: farmer.id, locale: 'dag', heard: [], parsed: { commodityCode: 'COWPEA', unitCode: 'BAG_100KG', unitQty: 4 }, lotId: lot.id });
  }
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 4, pricePerUnit: 95_000 });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  const driver = await registerDriver({ phone: phone(), name: 'Kofi Trail', regionCode: 'UPPER_EAST', vehicleClassCode: 'van', pin: '1234' });
  let jobId: string | null = null;
  if (opts.transport === false) {
    // The buyer collects: no driver, no job.
    await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
  } else {
    const job = await requestTransport(order.id, buyer.id, undefined, driver.id);
    await acceptJob(job.id, driver.id);
    await pollPaymentsOnce();
    await confirmJobPickup(job.id, driver.id);
    jobId = job.id;
  }
  // Each sale's own photo: a real reading of the same photo would be reused, and this suite checks each grader apart.
  const buffer = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 120 + seq * 7, g: 170, b: 140 } } }).jpeg().toBuffer();
  await addPhoto({ contractId: order.id, buffer, actor: { type: 'buyer', id: buyer.id } });
  await runGrading(order.id);
  return {
    contractId: order.id,
    jobId,
    farmer,
    buyerToken: await testBuyerToken(),
    farmerToken: await testToken('farmer', farmer.id, farmer.phone),
    driverToken: await testToken('driver', driver.id, driver.phone),
  };
}

describe('AI at work on the deal page', () => {
  it('shows the farmer the whole trail: heard in Dagbani, translated, fields filled, the price check, the match and the named model’s grade', async () => {
    const d = await gradedDeal({ voice: 'speech', grader: 'hf' });
    const trail = await trailOf(d.contractId, d.farmerToken);

    expect(trail.listing).toMatchObject({ channel: 'ivr', mark: 'ai', decidedBy: 'farmer' });
    expect(trail.listing.voice).toMatchObject({ locale: 'dag', recorded: true, translated: true, transcript: HEARD, translatedText: ENGLISH });
    expect(trail.listing.voice.filled).toEqual(expect.arrayContaining(['crop', 'unit', 'quantity', 'price', 'ready', 'grade']));
    // Only what the language model added is marked as its work.
    expect(trail.listing.voice.aiFilled).toEqual(['ready']);

    // F2M's price estimate at the time of listing: fixed arithmetic, and the farmer set the price.
    expect(trail.price).toMatchObject({ mark: 'rules', askingPerKg: 950, position: 'within', decidedBy: 'farmer', sample: false, practice: false });
    expect(trail.price.lowPerKg).toBeLessThan(950);
    expect(trail.price.highPerKg).toBeGreaterThan(950);

    // A direct bid: a person chose the listing, and the farmer agreed to it.
    expect(trail.match).toMatchObject({ mark: 'person', why: null, agreedBy: 'farmer' });

    expect(trail.grade).toMatchObject({ mark: 'ai', band: 'B', confidence: 0.82, decidedBy: 'farmer', decision: 'open' });
    expect(trail.grade.grader).toMatchObject({ kind: 'ai', model: MODEL });
    expect(trail.grade.reasons).toEqual([{ criterion: 'foreign_matter', observation: 'A few husks among the grain', band: 'B' }]);
    // The farmer may question it until the window closes.
    expect(trail.grade.openUntil).toBeGreaterThan(Date.now());
  });

  it('keeps what was heard from the buyer and the driver, and the price from the driver', async () => {
    const d = await gradedDeal({ voice: 'speech', grader: 'hf' });

    const buyer = await trailOf(d.contractId, d.buyerToken);
    expect(buyer.listing.voice).toMatchObject({ locale: 'dag', recorded: true, translated: true });
    expect(buyer.listing.voice).not.toHaveProperty('transcript');
    expect(buyer.listing.voice).not.toHaveProperty('translatedText');
    expect(JSON.stringify(buyer)).not.toContain('cowpea, ninety-five');
    expect(JSON.stringify(buyer)).not.toContain('kɔŋkɔŋ');
    expect(buyer.price).toMatchObject({ askingPerKg: 950 });
    expect(buyer.grade).toMatchObject({ mark: 'ai', grader: { model: MODEL } });

    const driver = await trailOf(d.contractId, d.driverToken);
    expect(driver.listing.voice).not.toHaveProperty('transcript');
    expect(JSON.stringify(driver)).not.toContain('kɔŋkɔŋ');
    expect(driver.price).toBeNull();
    // A driver is not told how the produce was graded (the deal timeline's rule).
    expect(driver.grade).toBeNull();
  });

  it('names a stand-in grade as one, with no “how sure” and no reasons', async () => {
    const d = await gradedDeal();
    const trail = await trailOf(d.contractId, d.buyerToken);
    expect(trail.listing).toMatchObject({ channel: 'ussd', mark: 'person', voice: null });
    expect(trail.grade).toMatchObject({ mark: 'rules', confidence: null, reasons: [], decidedBy: 'farmer' });
    expect(trail.grade.grader).toMatchObject({ kind: 'standin', model: null });
  });

  it('reads a keypad call as the farmer’s own work, with nothing heard', async () => {
    const d = await gradedDeal({ voice: 'keypad' });
    const trail = await trailOf(d.contractId, d.farmerToken);
    expect(trail.listing).toMatchObject({ channel: 'ivr', mark: 'person', voice: null });
  });

  it('explains a match the rules made from a buyer’s request with the five factors', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Req Farmer', regionCode: 'BONO_EAST' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'MILLET', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'B', askingPricePerUnit: 90_000 });
    await createDemand({
      buyerId: (await testBuyer()).id,
      commodityCode: 'MILLET',
      quantityKg: 500,
      minBand: 'B',
      basePricePerKg: 800,
      windowStart: Date.now(),
      windowEnd: Date.now() + 10 * DAY,
      regionCode: 'ASHANTI',
    });
    const contract = await acceptFor(farmer.id, lot.id);

    const trail = await trailOf(contract.id, await testBuyerToken());
    expect(trail.match).toMatchObject({ mark: 'rules', agreedBy: 'farmer' });
    expect(Object.keys(trail.match.why.factors).sort()).toEqual(['distance', 'grade', 'quantity', 'record', 'timing']);
    expect(trail.match.why.price).toMatchObject({ askingPerKg: 900, maxPerKg: 800 });
    // Not graded yet: no grade step.
    expect(trail.grade).toBeNull();
  });

  it('is for the deal’s own people only, and staff read it in full', async () => {
    const d = await gradedDeal({ voice: 'speech' });
    const stranger = await registerFarmer({ phone: phone(), name: 'Not Here', regionCode: 'VOLTA' });
    expect((await get(`/api/deals/${d.contractId}/trail`, await testToken('farmer', stranger.id, stranger.phone))).statusCode).toBe(404);

    const staff = await get(`/api/admin/deals/${d.contractId}/trail`, testLoginToken('auth-admin-1', '+233200000990'));
    expect(staff.statusCode).toBe(200);
    expect(staff.json().listing.voice).toMatchObject({ transcript: HEARD, translatedText: ENGLISH });
    expect((await get(`/api/admin/deals/${d.contractId}/trail`, d.buyerToken)).statusCode).toBe(403);
  });

  it('never carries a risk flag', async () => {
    const d = await gradedDeal({ voice: 'speech', grader: 'hf' });
    for (const token of [d.farmerToken, d.buyerToken, d.driverToken]) {
      expect(JSON.stringify(await trailOf(d.contractId, token))).not.toMatch(/risk|flag/i);
    }
  });
});

describe('who decided the grade, said honestly', () => {
  // The owner's rule (2027-01-01): a model's REJECT waits through the farmer's window, money held.
  it('a real model’s REJECT waits for the farmer: open until their window closes, then they let it stand', async () => {
    const d = await gradedDeal({ grader: 'reject', transport: false });
    const c = await getContract(d.contractId);
    const until = c.gradedAt! + config.DISPUTE_WINDOW_MINUTES * 60_000;
    const trail = await trailOf(d.contractId, d.buyerToken);
    expect(trail.grade).toMatchObject({ mark: 'ai', band: 'REJECT', decision: 'open', decidedBy: 'farmer', openUntil: until });
    expect((await trailOf(d.contractId, d.farmerToken)).grade.decision).toBe('open');

    // No dispute by the time it closes: the sweep refunds the buyer, and the farmer let it stand.
    await db.update(schema.contracts).set({ gradedAt: Date.now() - config.DISPUTE_WINDOW_MINUTES * 60_000 - 60_000 }).where(eq(schema.contracts.id, d.contractId));
    await sweepSettlement();
    expect((await getContract(d.contractId)).state).toBe('CANCELLED_REFUNDED');
    expect((await trailOf(d.contractId, d.buyerToken)).grade).toMatchObject({ band: 'REJECT', decision: 'accepted', decidedBy: 'farmer', openUntil: null });
  });

  it('a real model’s REJECT the farmer questions: asked for an inspector, whose grade then decides', async () => {
    const d = await gradedDeal({ grader: 'reject', transport: false });
    await disputeGrading(d.contractId, d.farmer.id);
    expect((await trailOf(d.contractId, d.buyerToken)).grade).toMatchObject({ band: 'REJECT', decision: 'questioned', decidedBy: 'farmer' });
  });

  // The owner's rule (2027-01-01, D-070): every dispute goes to an inspector, whose grade is final.
  it('an ordinary grade the farmer questions: asked for an inspector, and the inspector’s grade decides', async () => {
    const d = await gradedDeal({ grader: 'hf', transport: false });
    await disputeGrading(d.contractId, d.farmer.id, 'It is grade A');
    expect((await trailOf(d.contractId, d.farmerToken)).grade).toMatchObject({ mark: 'ai', band: 'B', decision: 'questioned', decidedBy: 'farmer' });

    await inspectorGrades(d.contractId, 'A');
    const trail = await trailOf(d.contractId, d.buyerToken);
    expect(trail.grade).toMatchObject({ mark: 'person', band: 'A', decision: 'final', decidedBy: 'inspector', grader: { kind: 'inspector' }, confidence: null });
  });

  it('the buyer’s receipt inside the farmer’s window closes it early: not the farmer letting it stand', async () => {
    const d = await gradedDeal();
    expect((await trailOf(d.contractId, d.buyerToken)).grade.decision).toBe('open');
    // "I have received the goods" straight after the grade, while the farmer could still question it.
    const received = await app.inject({ method: 'POST', url: `/api/jobs/${d.jobId}/deliver`, headers: { authorization: `Bearer ${d.buyerToken}` } });
    expect(received.statusCode, received.body).toBe(200);
    const trail = await trailOf(d.contractId, d.buyerToken);
    expect(trail.grade).toMatchObject({ decision: 'closedEarly', decidedBy: 'farmer', openUntil: null });
  });

  it('the farmer let the grade stand when they agreed, or when their window ran out', async () => {
    // Agreed on the phone: with no driver, that hands the goods to the buyer at once.
    const agreed = await gradedDeal({ transport: false });
    await agreeGrading(agreed.contractId, agreed.farmer.id);
    expect((await trailOf(agreed.contractId, agreed.buyerToken)).grade.decision).toBe('accepted');

    // Said nothing until the window closed.
    const quiet = await gradedDeal();
    await db
      .update(schema.contracts)
      .set({ gradedAt: Date.now() - config.DISPUTE_WINDOW_MINUTES * 60_000 - 60_000 })
      .where(eq(schema.contracts.id, quiet.contractId));
    expect((await trailOf(quiet.contractId, quiet.buyerToken)).grade.decision).toBe('accepted');
  });
});

describe('the price range in demo mode', () => {
  it('says Practice wherever made-up prices may count, as the price board does', async () => {
    const d = await gradedDeal();
    expect((await trailOf(d.contractId, d.farmerToken)).price.practice).toBe(false);
    const was = config.demoMode;
    config.demoMode = true;
    try {
      for (const token of [d.farmerToken, d.buyerToken]) {
        expect((await trailOf(d.contractId, token)).price).toMatchObject({ mark: 'rules', practice: true });
      }
    } finally {
      config.demoMode = was;
    }
  });
});
