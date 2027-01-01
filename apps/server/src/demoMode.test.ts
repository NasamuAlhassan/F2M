import {
  acquireLease,
  addPhoto,
  agreeGrading,
  allJournalsBalanced,
  checkEnvironment,
  config,
  configWarnings,
  confirmPickup,
  contractEscrowBalance,
  db,
  demoModeSafe,
  disputeGrading,
  estimatePrice,
  fileClaim,
  getClaim,
  getContract,
  listNotificationsForPhone,
  listPaymentsForContract,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  recordPrice,
  registerBuyer,
  registerFarmer,
  registerLot,
  releaseLease,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
} from '@ftm/core';
import { acceptFor, openOfferFor, testBuyer, testToken } from '@ftm/core/testing';
import { and, eq, like } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { demoKickIdle, kickFastLane } from './demo/kick';

/**
 * Stage and booth mode (DEMO_MODE, docs/DEMO.md): refused with anything real, a presenter key on
 * everything that moves the clock, money and messages at once after a request, one order skipped
 * ahead on its own, and the model hosts' status lights. Millet and +2332074981xx are this file's own.
 */

const UNITS = 4;
const PRICE = 50_000; // GHS 500 a bag
const KEY = 'presenter-key-for-tests';

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074981${String(++seq).padStart(2, '0')}`;

const original = { demoMode: config.demoMode, key: config.DEMO_PRESENTER_KEY, payments: config.PAYMENT_PROVIDER, notify: config.NOTIFY_PROVIDER, simulator: config.simulatorEnabled };
function demoOn(key: string | null = KEY) {
  config.demoMode = true;
  config.DEMO_PRESENTER_KEY = key ?? undefined;
}

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({ gradeBand: 'B', confidence: 0.9, reasons: [{ criterion: 'moisture', observation: 'dry grain', bandForCriterion: 'B' }], provider: 'mock' }),
  });
});
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});
afterEach(async () => {
  await demoKickIdle();
  config.demoMode = original.demoMode;
  config.DEMO_PRESENTER_KEY = original.key;
  config.PAYMENT_PROVIDER = original.payments;
  config.NOTIFY_PROVIDER = original.notify;
  config.simulatorEnabled = original.simulator;
});

const send = (method: 'GET' | 'POST', url: string, opts: { key?: string; token?: string; body?: unknown } = {}) =>
  app.inject({
    method,
    url,
    payload: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    headers: {
      ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(opts.key ? { 'x-presenter-key': opts.key } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
  });

async function photo(): Promise<Buffer> {
  return sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 170, g: 120, b: 60 } } })
    .jpeg()
    .toBuffer();
}

/** A millet listing with the test buyer's bid waiting on the farmer. */
async function bidWaiting() {
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: phone(), name: 'Millet Farmer', regionCode: 'UPPER_EAST' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'MILLET', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
  return { buyer, farmer, lot };
}

async function fundedOrder() {
  const { buyer, farmer, lot } = await bidWaiting();
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  expect((await getContract(order.id)).state).toBe('FUNDS_HELD');
  return { buyer, farmer, lot, contractId: order.id };
}

/** Picked up and graded; the farmer has not agreed, so the grade-dispute window is open. */
async function gradedOrder() {
  const order = await fundedOrder();
  await confirmPickup(order.contractId, { type: 'farmer', id: order.farmer.id });
  await addPhoto({ contractId: order.contractId, buffer: await photo(), actor: { type: 'buyer', id: order.buyer.id } });
  await runGrading(order.contractId);
  await pollPaymentsOnce();
  expect((await getContract(order.contractId)).state).toBe('GRADED');
  return order;
}

async function deliveredOrder() {
  const order = await gradedOrder();
  await agreeGrading(order.contractId, order.farmer.id);
  await pollPaymentsOnce();
  expect((await getContract(order.contractId)).state).toBe('DELIVERED');
  return order;
}

describe('starting in demo mode', () => {
  const mock = { DEMO_MODE: 'true', PAYMENT_PROVIDER: 'mock', NOTIFY_PROVIDER: 'mock', VOICE_PROVIDER: 'mock', SIMULATOR_ENABLED: 'true' };

  it('starts when payments, texts and calls are all the mock and the simulator is on', () => {
    expect(checkEnvironment(mock)).toEqual([]);
  });

  it('refuses real money, real texts, real calls, or the simulator off', () => {
    expect(checkEnvironment({ ...mock, PAYMENT_PROVIDER: 'manual', MANUAL_PAY_TO_NUMBER: '0200000900' }).join('\n')).toMatch(/DEMO_MODE=true requires PAYMENT_PROVIDER=mock/);
    expect(checkEnvironment({ ...mock, NOTIFY_PROVIDER: 'at', AT_API_KEY: 'atsk_x' }).join('\n')).toMatch(/DEMO_MODE=true requires NOTIFY_PROVIDER=mock/);
    expect(checkEnvironment({ ...mock, VOICE_PROVIDER: 'at', AT_API_KEY: 'atsk_x', AT_VOICE_NUMBER: '+233300000000' }).join('\n')).toMatch(/DEMO_MODE=true requires VOICE_PROVIDER=mock/);
    expect(checkEnvironment({ ...mock, SIMULATOR_ENABLED: 'false', CARRIER_WEBHOOK_TOKEN: 'carrier-token-1' }).join('\n')).toMatch(/DEMO_MODE=true requires SIMULATOR_ENABLED=true/);
    // Off, the same real settings start as before.
    expect(checkEnvironment({ ...mock, DEMO_MODE: 'false', PAYMENT_PROVIDER: 'manual', MANUAL_PAY_TO_NUMBER: '0200000900' })).toEqual([]);
  });

  it('refuses a presenter key short enough to guess', () => {
    expect(checkEnvironment({ ...mock, DEMO_PRESENTER_KEY: 'short' }).length).toBeGreaterThan(0);
    expect(checkEnvironment({ ...mock, DEMO_PRESENTER_KEY: KEY })).toEqual([]);
  });

  it('warns when the presenter key is missing, and switches every shortcut off if a real provider is put in while running', () => {
    demoOn(null);
    expect(configWarnings().some((w) => w.includes('DEMO_PRESENTER_KEY'))).toBe(true);
    expect(demoModeSafe()).toBe(true);
    config.PAYMENT_PROVIDER = 'manual';
    expect(demoModeSafe()).toBe(false);
    expect(configWarnings().some((w) => w.includes('DEMO_MODE=true requires PAYMENT_PROVIDER=mock'))).toBe(true);
    config.PAYMENT_PROVIDER = 'mock';
    config.NOTIFY_PROVIDER = 'at';
    expect(demoModeSafe()).toBe(false);
  });

  it('tells the web whether it is a demo', async () => {
    expect((await send('GET', '/api/public/config')).json()).toMatchObject({ demo: false });
    demoOn();
    expect((await send('GET', '/api/public/config')).json()).toMatchObject({ demo: true });
  });
});

describe('the presenter key', () => {
  it('guards the clock and claim decisions in demo mode, and refuses everyone while no key is set', async () => {
    demoOn(null);
    const unset = await send('POST', '/api/dev/sweep', { body: {} });
    expect(unset.statusCode).toBe(403);
    expect(unset.json().error.code).toBe('PRESENTER_KEY_UNSET');
    expect((await send('POST', '/api/dev/claims/nope/resolve', { body: {} })).statusCode).toBe(403);

    demoOn(KEY);
    expect((await send('POST', '/api/dev/sweep', { body: {} })).statusCode).toBe(401);
    expect((await send('POST', '/api/dev/sweep', { body: {}, key: 'presenter-key-for-testz' })).statusCode).toBe(401);
    expect((await send('POST', '/api/dev/sweep', { body: {}, key: 'x' })).statusCode).toBe(401);
    expect((await send('POST', '/api/dev/claims/nope/resolve', { body: {} })).statusCode).toBe(401);
    expect((await send('POST', '/api/dev/sweep', { body: {}, key: KEY })).statusCode).toBe(200);
    for (const [method, url] of [['GET', '/api/demo/orders'], ['POST', '/api/demo/sweep'], ['POST', '/api/demo/warmup'], ['POST', '/api/demo/reset'], ['POST', '/api/demo/orders/nope/skip']] as const) {
      expect((await send(method, url)).statusCode, url).toBe(401);
    }
  });

  it("leaves the practice phone's routes open to every visitor", async () => {
    demoOn(KEY);
    expect((await send('GET', '/api/dev/sms?phone=0207498100')).statusCode).toBe(200);
    expect((await send('GET', '/api/dev/voice-calls?phone=0207498100')).statusCode).toBe(200);
    expect((await send('POST', '/api/dev/ussd-end', { body: { sessionId: 'demo-end-1' } })).statusCode).toBe(200);
  });

  it('keeps the simulator clock as it was outside demo mode', async () => {
    expect((await send('POST', '/api/dev/sweep', { body: {} })).statusCode).toBe(200);
    // A key set outside demo mode is still asked for.
    config.DEMO_PRESENTER_KEY = KEY;
    expect((await send('POST', '/api/dev/sweep', { body: {} })).statusCode).toBe(401);
    expect((await send('POST', '/api/dev/sweep', { body: {}, key: KEY })).statusCode).toBe(200);
  });
});

describe('money and messages at once', () => {
  it('holds the money and sends the texts right after the farmer accepts, with no sweep in between', async () => {
    demoOn();
    const { farmer, lot } = await bidWaiting();
    const offer = (await openOfferFor(farmer.id, lot.id))!;
    const token = await testToken('farmer', farmer.id, farmer.phone);
    const res = await send('POST', `/api/farmer/offers/${offer.id}/accept`, { token });
    expect(res.statusCode).toBe(200);
    const contractId = res.json().contract.id as string;
    await demoKickIdle();
    expect((await getContract(contractId)).state).toBe('FUNDS_HELD');
    expect((await listPaymentsForContract(contractId)).every((p) => p.status === 'successful')).toBe(true);
    const texts = await listNotificationsForPhone(farmer.phone);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every((n) => n.status === 'sent')).toBe(true);
    // The price it was agreed at is practice, never evidence of what millet fetches.
    const prices = await db.select().from(schema.priceObservations).where(eq(schema.priceObservations.refId, offer.id));
    expect(prices.map((p) => p.source)).toContain('deal');
    expect(prices.every((p) => p.dataset === 'sim')).toBe(true);
  });

  it('waits for the sweep outside demo mode', async () => {
    const { farmer, lot } = await bidWaiting();
    const offer = (await openOfferFor(farmer.id, lot.id))!;
    const token = await testToken('farmer', farmer.id, farmer.phone);
    const res = await send('POST', `/api/farmer/offers/${offer.id}/accept`, { token });
    expect(res.statusCode).toBe(200);
    await demoKickIdle();
    expect((await getContract(res.json().contract.id)).state).toBe('ACCEPTED');
    expect((await listNotificationsForPhone(farmer.phone)).some((n) => n.status === 'pending')).toBe(true);
    const prices = await db.select().from(schema.priceObservations).where(eq(schema.priceObservations.refId, offer.id));
    expect(prices.map((p) => p.source)).toContain('deal');
    expect(prices.every((p) => p.dataset === null)).toBe(true);
  });

  it('does not run while another sweep holds the lease', async () => {
    demoOn();
    const { farmer } = await bidWaiting(); // the bid's SMS to the farmer is queued
    const token = await acquireLease('lease.sweep', 60_000);
    expect(token).not.toBeNull();
    try {
      await kickFastLane({ waitMs: 0 });
      expect((await listNotificationsForPhone(farmer.phone)).some((n) => n.status === 'pending')).toBe(true);
    } finally {
      await releaseLease('lease.sweep', token!);
    }
    await kickFastLane({ waitMs: 0 });
    expect((await listNotificationsForPhone(farmer.phone)).every((n) => n.status === 'sent')).toBe(true);
  });

  it('never runs outside demo mode, even when asked directly', async () => {
    const { farmer } = await bidWaiting();
    await kickFastLane({ waitMs: 0 });
    expect((await listNotificationsForPhone(farmer.phone)).some((n) => n.status === 'pending')).toBe(true);
  });
});

describe('prices from trades made in demo mode', () => {
  const cowpea = async () => (await db.select().from(schema.commodities).where(eq(schema.commodities.code, 'COWPEA')))[0]!.id;

  it("are stored as practice, whatever the trade, and never move F2M's price estimate", async () => {
    const crop = await cowpea();
    const before = await estimatePrice(crop);
    demoOn();
    const sources = ['deal', 'ask', 'offer', 'request'] as const;
    for (let i = 0; i < 8; i += 1) {
      await recordPrice({ commodityId: crop, pricePerKg: 4_000 + i, source: sources[i % 4]!, refId: `demo-cowpea-${i}`, observedAt: Date.now() - i * 3_600_000 });
    }
    const rows = await db.select().from(schema.priceObservations).where(and(eq(schema.priceObservations.commodityId, crop), like(schema.priceObservations.refId, 'demo-cowpea-%')));
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r.dataset === 'sim')).toBe(true);
    const after = await estimatePrice(crop);
    expect(after?.pricePerKg).toBe(before?.pricePerKg);
    expect(after?.basis.deal).toBeUndefined();
    // A published market price recorded in demo mode is left as it is.
    const market = await recordPrice({ commodityId: crop, pricePerKg: 700, source: 'market', dataset: 'manual', refId: 'demo-cowpea-market', observedAt: Date.now() });
    expect(market.dataset).toBe('manual');
  });

  it('count as evidence, as before, outside demo mode', async () => {
    const crop = await cowpea();
    for (let i = 0; i < 6; i += 1) {
      await recordPrice({ commodityId: crop, pricePerKg: 900 + i, source: 'deal', refId: `live-cowpea-${i}`, observedAt: Date.now() - i * 3_600_000 });
    }
    const rows = await db.select().from(schema.priceObservations).where(like(schema.priceObservations.refId, 'live-cowpea-%'));
    expect(rows.every((r) => r.dataset === null)).toBe(true);
    expect((await estimatePrice(crop))?.basis.deal).toBe(6);
  });
});

describe('skipping one order ahead', () => {
  it("ends a delivered order's receipt window and lets the sweep confirm it, leaving other orders alone", async () => {
    demoOn();
    const skipped = await deliveredOrder();
    const other = await deliveredOrder();
    const res = await send('POST', `/api/demo/orders/${skipped.contractId}/skip`, { key: KEY });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ moved: ['receipt window'], tick: { ran: true } });
    const after = await getContract(skipped.contractId);
    expect(['RECEIVED', 'SETTLED']).toContain(after.state);
    expect((await getContract(other.contractId)).state).toBe('DELIVERED');
    expect(await allJournalsBalanced()).toBe(true);
  });

  it("ends a graded order's dispute window: the order is delivered and the receipt clock starts", async () => {
    demoOn();
    const order = await gradedOrder();
    const res = await send('POST', `/api/demo/orders/${order.contractId}/skip`, { key: KEY });
    expect(res.json()).toMatchObject({ moved: ['dispute window'] });
    const after = await getContract(order.contractId);
    expect(after.state).toBe('DELIVERED');
    expect(after.receiptDueAt).toBeGreaterThan(Date.now());
  });

  it("ends the farmer's window on an AI's REJECT: the sweep refunds the buyer, as it would later", async () => {
    demoOn();
    const order = await fundedOrder();
    await confirmPickup(order.contractId, { type: 'farmer', id: order.farmer.id });
    // Its own photo: a real reading of the shared one would be reused by the other tests' grades.
    const own = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 30, g: 200, b: 90 } } }).jpeg().toBuffer();
    await addPhoto({ contractId: order.contractId, buffer: own, actor: { type: 'buyer', id: order.buyer.id } });
    setGradingProvider({
      name: 'hf',
      grade: async () => ({ gradeBand: 'REJECT', confidence: 0.9, reasons: [{ criterion: 'mould', observation: 'mould in two bags', bandForCriterion: 'REJECT' }], provider: 'hf', model: 'test/vision-model' }),
    });
    try {
      await runGrading(order.contractId);
    } finally {
      setGradingProvider({
        name: 'mock',
        grade: async () => ({ gradeBand: 'B', confidence: 0.9, reasons: [{ criterion: 'moisture', observation: 'dry grain', bandForCriterion: 'B' }], provider: 'mock' }),
      });
    }
    expect((await getContract(order.contractId)).state).toBe('GRADED'); // the owner's rule: it waits for the farmer
    const listed = (await send('GET', '/api/demo/orders', { key: KEY })).json().orders as Array<{ id: string; clock: { kind: string } | null }>;
    expect(listed.find((o) => o.id === order.contractId)?.clock?.kind).toBe('dispute window');

    const res = await send('POST', `/api/demo/orders/${order.contractId}/skip`, { key: KEY });
    expect(res.json()).toMatchObject({ moved: ['dispute window'] });
    expect(await getContract(order.contractId)).toMatchObject({ state: 'CANCELLED_REFUNDED', endReasonKey: 'grade_reject' });
    expect(await allJournalsBalanced()).toBe(true);
  });

  it("ends a claim's answer time: the claim goes to a person for review, never decided by the skip", async () => {
    demoOn();
    const order = await deliveredOrder();
    const claim = await fileClaim({ contractId: order.contractId, buyerId: order.buyer.id, reason: 'quality', deduction: 20_000 });
    const res = await send('POST', `/api/demo/orders/${order.contractId}/skip`, { key: KEY });
    expect(res.json()).toMatchObject({ moved: ['claim answer time'] });
    const after = await getClaim(claim.id);
    expect(after.status).toBe('awaiting_review');
    expect(after.finalDeduction).toBeNull();
    expect((await getContract(order.contractId)).state).toBe('CLAIMED');
  });

  it('moves nothing on an order that waits for a person', async () => {
    demoOn();
    const order = await fundedOrder();
    const res = await send('POST', `/api/demo/orders/${order.contractId}/skip`, { key: KEY });
    expect(res.statusCode).toBe(200);
    expect(res.json().moved).toEqual([]);
    expect((await getContract(order.contractId)).state).toBe('FUNDS_HELD');
  });

  it('answers 404 for an order that does not exist', async () => {
    demoOn();
    expect((await send('POST', '/api/demo/orders/00000000-0000-0000-0000-000000000000/skip', { key: KEY })).statusCode).toBe(404);
  });

  it('lists the open orders with the clock each one waits on', async () => {
    demoOn();
    const order = await deliveredOrder();
    const res = await send('GET', '/api/demo/orders', { key: KEY });
    expect(res.statusCode).toBe(200);
    const row = (res.json().orders as Array<{ id: string; state: string; clock: { kind: string; at: number } | null; farmer: string; crop: string }>).find((o) => o.id === order.contractId);
    expect(row).toMatchObject({ state: 'DELIVERED', farmer: 'Millet Farmer', clock: { kind: 'receipt window' } });
    const settled = (await db.select().from(schema.contracts).where(eq(schema.contracts.state, 'SETTLED'))).map((c) => c.id);
    expect((res.json().orders as Array<{ id: string }>).some((o) => settled.includes(o.id))).toBe(false);
  });
});

// The owner's rule (2027-01-01, D-070): every dispute books an inspector whose grade is final. On
// stage no real inspector can be sent, so the presenter gives a made-up inspector's finding.
describe('the simulated inspector', () => {
  const inspect = (id: string, body: unknown, key: string | null = KEY) => send('POST', `/api/demo/orders/${id}/inspect`, { key: key ?? undefined, body });

  it('grades a disputed order with the band the presenter gives: a passing grade continues the sale, and skip ahead still moves it on', async () => {
    demoOn();
    const order = await gradedOrder();
    await disputeGrading(order.contractId, order.farmer.id, 'It is grade A');
    const listed = (await send('GET', '/api/demo/orders', { key: KEY })).json().orders as Array<{ id: string; state: string; inspection: boolean; clock: unknown }>;
    expect(listed.find((o) => o.id === order.contractId)).toMatchObject({ state: 'DISPUTED', inspection: true, clock: null });
    // Skip ahead cannot decide a grade: a person has to.
    expect((await send('POST', `/api/demo/orders/${order.contractId}/skip`, { key: KEY })).json().moved).toEqual([]);

    expect((await inspect(order.contractId, { gradeBand: 'A' }, null)).statusCode).toBe(401);
    expect((await inspect(order.contractId, { gradeBand: 'AA' })).statusCode).toBe(400);
    const res = await inspect(order.contractId, { gradeBand: 'A' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: order.contractId, state: 'GRADED', appliedAsGrade: true });
    expect(await getContract(order.contractId)).toMatchObject({ state: 'GRADED', finalGrade: 'A' });
    const graded = (await db.select().from(schema.gradings).where(eq(schema.gradings.contractId, order.contractId))).sort((a, b) => b.attempt - a.attempt)[0]!;
    expect(graded).toMatchObject({ provider: 'inspector', gradeBand: 'A' });
    const inspector = (await db.select().from(schema.inspectors).where(eq(schema.inspectors.authUserId, 'demo-inspector')))[0]!;
    expect(inspector.phone).toMatch(/^\+23360555\d{4}$/); // the made-up range no real number uses
    expect(await allJournalsBalanced()).toBe(true);

    // Nothing left for the inspector; the grade's own clock still skips ahead to delivery.
    expect((await inspect(order.contractId, { gradeBand: 'B' })).json().error.code).toBe('NO_INSPECTION');
    const skipped = await send('POST', `/api/demo/orders/${order.contractId}/skip`, { key: KEY });
    expect(skipped.json()).toMatchObject({ moved: ['dispute window'] });
    expect((await getContract(order.contractId)).state).toBe('DELIVERED');
  });

  it('a REJECT from the simulated inspector refunds the buyer what is still held', async () => {
    demoOn();
    const order = await gradedOrder();
    await disputeGrading(order.contractId, order.farmer.id);
    const res = await inspect(order.contractId, { gradeBand: 'REJECT' });
    expect(res.json()).toMatchObject({ state: 'CANCELLED_REFUNDED', appliedAsGrade: true });
    await pollPaymentsOnce();
    expect(await getContract(order.contractId)).toMatchObject({ state: 'CANCELLED_REFUNDED', endReasonKey: 'grade_reject' });
    expect(await contractEscrowBalance(order.contractId)).toBe(0);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('is simulated money only', async () => {
    const order = await gradedOrder();
    await disputeGrading(order.contractId, order.farmer.id);
    config.PAYMENT_PROVIDER = 'manual';
    expect((await inspect(order.contractId, { gradeBand: 'A' })).statusCode).toBe(404);
  });
});

describe('the stage’s own story', () => {
  it('lists only the orders between the stage’s farmer (the Demo phone’s number) and its buyer', async () => {
    demoOn();
    const stage = await fundedOrder();
    const otherFarmer = await fundedOrder(); // the same buyer, another farmer
    const anotherBuyer = await registerBuyer({ phone: phone(), name: 'Booth Buyer', regionCode: 'ASHANTI' });
    const lot = await registerLot({ farmerId: stage.farmer.id, commodityCode: 'MILLET', unitCode: 'BAG_100KG', unitQty: UNITS, declaredBand: 'B' });
    await placeBid({ buyerId: anotherBuyer.id, lotId: lot.id, units: UNITS, pricePerUnit: PRICE });
    const boothOrder = await acceptFor(stage.farmer.id, lot.id); // the same farmer, a booth visitor's order: the newest

    const ids = async (query: string) => {
      const res = await send('GET', `/api/demo/orders${query}`, { key: KEY });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json().orders as Array<{ id: string }>).map((o) => o.id);
    };
    // The panel still sees every order.
    expect(await ids('')).toEqual(expect.arrayContaining([stage.contractId, otherFarmer.contractId, boothOrder.id]));
    // The stage: its farmer (the number as the Demo phone has it, or as typed) and its buyer, both.
    const local = `0${stage.farmer.phone.slice(4)}`;
    for (const number of [stage.farmer.phone, local]) {
      expect(await ids(`?farmerPhone=${encodeURIComponent(number)}&buyerId=${stage.buyer.id}`)).toEqual([stage.contractId]);
    }
    // Only one of them known: that one.
    expect(await ids(`?buyerId=${stage.buyer.id}`)).toEqual(expect.arrayContaining([stage.contractId, otherFarmer.contractId]));
    expect(await ids(`?buyerId=${stage.buyer.id}`)).not.toContain(boothOrder.id);
    expect(await ids(`?farmerPhone=${encodeURIComponent(stage.farmer.phone)}`)).toEqual([boothOrder.id, stage.contractId]);
    // A number that is not one: refused, never read as "everyone".
    expect((await send('GET', '/api/demo/orders?farmerPhone=hello', { key: KEY })).statusCode).toBe(400);
  });
});

describe('the presenter panel', () => {
  it('runs one full sweep through the lease', async () => {
    demoOn();
    const res = await send('POST', '/api/demo/sweep', { key: KEY });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ran: true, lane: 'slow' });
  });

  it('refuses to reset the scene outside demo mode', async () => {
    const res = await send('POST', '/api/demo/reset');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('DEMO_MODE_OFF');
  });

  it("gives a light for each model host, off while it is the mock, with the time each took", async () => {
    demoOn();
    const res = await send('POST', '/api/demo/warmup', { key: KEY });
    expect(res.statusCode).toBe(200);
    const lights = res.json().lights as Array<{ name: string; light: string; ms: number }>;
    expect(lights.map((l) => l.name).sort()).toEqual(['ai assist', 'language space', 'photo grading']);
    for (const l of lights) {
      expect(l.light).toBe('off');
      expect(typeof l.ms).toBe('number');
    }
  });
});
