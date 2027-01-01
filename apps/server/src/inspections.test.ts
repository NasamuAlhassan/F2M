import {
  addPhoto,
  allJournalsBalanced,
  confirmPickup,
  contractEscrowBalance,
  db,
  disputeGrading,
  getContract,
  listNotificationsForPhone,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
  transitionContract,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken, testLoginToken, testToken } from '@ftm/core/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { handleUssdRequest } from './ussd/index';

/** Independent inspection. Sorghum and +2332074980xx are this file's own. */

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074980${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({ gradeBand: 'C', confidence: 0.6, reasons: [{ criterion: 'moisture', observation: 'looks damp', bandForCriterion: 'C' }], provider: 'mock' }),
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
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

async function paidOrder() {
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: phone(), name: 'Inspected Farmer', regionCode: 'NORTHERN' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'A', community: 'Savelugu' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 5, pricePerUnit: 60_000 });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  return { buyer, farmer, lot, order, farmerToken: await testToken('farmer', farmer.id, farmer.phone), buyerToken: await testBuyerToken() };
}

async function pickUpWithPhoto(o: Awaited<ReturnType<typeof paidOrder>>) {
  await confirmPickup(o.order.id, { type: 'farmer', id: o.farmer.id });
  const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 170, g: 90, b: 60 } } }).jpeg().toBuffer();
  await addPhoto({ contractId: o.order.id, buffer: photo, actor: { type: 'buyer', id: o.buyer.id } });
}

async function appoint(userId: string, number = phone()) {
  const res = await send('POST', '/api/admin/inspectors', admin(), { userId, name: 'Inspector Issah', phone: number, regionCode: 'NORTHERN', credentials: 'MoFA grading course 2025' });
  expect(res.statusCode).toBe(200);
  return { id: res.json().inspector.id as string, token: testLoginToken(userId, number) };
}

const report = { gradeBand: 'A', observations: 'Dry, clean, no mould', measuredKg: 498.5, moisturePercent: 12.4, sampleNote: '3 of 5 bags' };

describe('asking for an inspector', () => {
  it('is for the two sides of a paid order, once, and only a reviewer sends someone', async () => {
    const o = await paidOrder();
    const other = await registerFarmer({ phone: phone(), name: 'Stranger', regionCode: 'NORTHERN' });
    expect((await send('POST', `/api/deals/${o.order.id}/inspection`, await testToken('farmer', other.id, other.phone), {})).statusCode).toBe(404);

    expect((await send('GET', `/api/deals/${o.order.id}`, o.farmerToken)).json().canRequestInspection).toBe(true);
    const asked = await send('POST', `/api/deals/${o.order.id}/inspection`, o.farmerToken, { reason: 'Please weigh the bags' });
    expect(asked.statusCode).toBe(201);
    const again = await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {});
    expect(again.json()).toMatchObject({ already: true, inspection: { id: asked.json().inspection.id } });

    const queue = (await send('GET', '/api/admin/inspections', admin())).json().inspections as Array<{ id: string; requestedBy: string }>;
    expect(queue.find((q) => q.id === asked.json().inspection.id)).toMatchObject({ requestedBy: 'farmer' });
    expect((await send('GET', '/api/admin/inspections', o.buyerToken)).statusCode).toBe(403);
    expect((await send('GET', '/api/inspector/jobs', o.buyerToken)).statusCode).toBe(403);

    // The farmer cannot be sent to inspect their own produce, under their number or their login.
    const self = await send('POST', '/api/admin/inspectors', admin(), { userId: 'auth-self-1', name: 'Myself', phone: o.farmer.phone, regionCode: 'NORTHERN', credentials: 'none' });
    const refused = await send('POST', `/api/admin/inspections/${asked.json().inspection.id}/assign`, admin(), { inspectorId: self.json().inspector.id });
    expect(refused.json().error.code).toBe('NOT_INDEPENDENT');
  });
});

describe('the finding', () => {
  it('becomes the grade when there is none, and it is final', async () => {
    const o = await paidOrder();
    const inspector = await appoint('auth-inspector-1');
    const stranger = await appoint('auth-inspector-2');
    const id = (await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {})).json().inspection.id as string;
    await send('POST', `/api/admin/inspections/${id}/assign`, admin(), { inspectorId: inspector.id });

    const jobs = (await send('GET', '/api/inspector/jobs', inspector.token)).json().jobs as Array<Record<string, any>>;
    expect(jobs[0]).toMatchObject({ id, place: { community: 'Savelugu' }, farmer: { phone: o.farmer.phone }, order: { quantityKg: 500, declaredBand: 'A' } });
    expect(JSON.stringify(jobs[0])).not.toMatch(/agreedTotal|holdAmount|pricePerUnit/);
    expect((await listNotificationsForPhone(o.farmer.phone)).some((n) => n.message.includes('Inspector Issah'))).toBe(true);

    expect((await send('POST', `/api/inspector/jobs/${id}/report`, inspector.token, report)).json().error.code).toBe('PICKUP_NOT_CONFIRMED');
    await pickUpWithPhoto(o);
    // F2M has sent someone, so the AI does not grade ahead of them.
    await expect(runGrading(o.order.id)).rejects.toMatchObject({ code: 'INSPECTION_PENDING' });
    expect((await send('GET', `/api/deals/${o.order.id}`, o.buyerToken)).json().next).toMatchObject({ action: 'await_inspection' });
    expect((await send('POST', `/api/inspector/jobs/${id}/report`, stranger.token, report)).statusCode).toBe(404);

    const sent = await send('POST', `/api/inspector/jobs/${id}/report`, inspector.token, report);
    expect(sent.json()).toEqual({ ok: true, appliedAsGrade: true });
    expect(await getContract(o.order.id)).toMatchObject({ state: 'GRADED', finalGrade: 'A' });
    await expect(disputeGrading(o.order.id, o.farmer.id)).rejects.toMatchObject({ code: 'INSPECTOR_FINAL' });
    expect((await send('POST', `/api/inspector/jobs/${id}/report`, inspector.token, report)).statusCode).toBe(409);

    const deal = (await send('GET', `/api/deals/${o.order.id}`, o.farmerToken)).json();
    expect(deal.inspections[0]).toMatchObject({ status: 'done', appliedAsGrade: true, finding: { gradeBand: 'A', measuredKg: 498.5, moisturePercent: 12.4 }, inspector: { phone: null } });
    expect(deal.canRequestInspection).toBe(false);
    expect(deal.timeline.find((i: { kind: string }) => i.kind === 'inspected').data).toMatchObject({ grade: 'A' });
    expect(deal.money.manualRail).toBe(false);
    expect(deal.timeline.find((i: { kind: string }) => i.kind === 'funds_held').data.amount).toBe(300_000);
    const publicTypes = async () => (await send('GET', `/api/public/trace/${o.lot.id}`)).json().events.map((e: { type: string }) => e.type);
    expect(await publicTypes()).toContain('INSPECTED');
    expect(await publicTypes()).not.toContain('INSPECTION_REQUESTED');
    const done = (await send('GET', '/api/inspector/jobs', inspector.token)).json().jobs[0];
    expect(done).toMatchObject({ place: null, farmer: { phone: null } });
  });

  // The owner's rule (2027-01-01, D-070): the farmer's dispute itself books the inspector. This test
  // used to dispute, then ask for an inspector as a separate step ("3. Ask an inspector").
  it('settles a disputed AI grade, and a REJECT refunds the buyer', async () => {
    const o = await paidOrder();
    await pickUpWithPhoto(o);
    await runGrading(o.order.id);

    const disputed = await dial(o.farmer.phone, ['3', '1', '2']);
    expect(disputed.at(-1)).toMatch(/^END Request received\. An independent inspector will grade your produce\. Their grade is final\./);
    expect((await getContract(o.order.id)).state).toBe('DISPUTED');
    const screens = await dial(o.farmer.phone, ['3', '1']);
    expect(screens.at(-1)!.length - 4).toBeLessThanOrEqual(182); // fits one USSD screen
    expect(screens.at(-1)).toContain('Grade disputed. An independent inspector will grade it.');
    expect(screens.at(-1)).not.toContain('Ask an inspector'); // asked already, by the dispute
    await expect(runGrading(o.order.id)).rejects.toMatchObject({ code: 'INSPECTION_PENDING' });

    const inspector = await appoint('auth-inspector-3');
    const row = (await db.select().from(schema.inspections).where(eq(schema.inspections.contractId, o.order.id)))[0]!;
    expect(row).toMatchObject({ requestedByKind: 'farmer', channel: 'ussd', status: 'requested' });
    await send('POST', `/api/admin/inspections/${row.id}/assign`, admin(), { inspectorId: inspector.id });
    await send('POST', `/api/inspector/jobs/${row.id}/report`, inspector.token, { gradeBand: 'REJECT', observations: 'Mould through three bags' });
    expect((await getContract(o.order.id)).state).toBe('CANCELLED_REFUNDED');
  });

  /** Picked up and graded REJECT by a real model: under the owner's rule (2027-01-01) it waits for the farmer. */
  async function aiRejected(o: Awaited<ReturnType<typeof paidOrder>>, shade: number) {
    // Its own photo: a real reading of the shared one would be reused by the other tests' grades.
    await confirmPickup(o.order.id, { type: 'farmer', id: o.farmer.id });
    const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 20, g: shade, b: 200 } } }).jpeg().toBuffer();
    await addPhoto({ contractId: o.order.id, buffer: photo, actor: { type: 'buyer', id: o.buyer.id } });
    setGradingProvider({
      name: 'hf',
      grade: async () => ({ gradeBand: 'REJECT', confidence: 0.9, reasons: [{ criterion: 'mould', observation: 'Mould on the grain', bandForCriterion: 'REJECT' }], provider: 'hf', model: 'test/vision-model' }),
    });
    try {
      await runGrading(o.order.id);
    } finally {
      setGradingProvider({
        name: 'mock',
        grade: async () => ({ gradeBand: 'C', confidence: 0.6, reasons: [{ criterion: 'moisture', observation: 'looks damp', bandForCriterion: 'C' }], provider: 'mock' }),
      });
    }
    await pollPaymentsOnce();
    expect(await getContract(o.order.id)).toMatchObject({ state: 'GRADED', finalGrade: 'REJECT', advanceAmount: null });
  }

  it("an AI's REJECT the farmer disputes goes to an inspector: their REJECT refunds the buyer", async () => {
    const o = await paidOrder();
    await aiRejected(o, 90);
    // On the web, asking for an inspector on a waiting reject is the farmer's dispute.
    const asked = await send('POST', `/api/deals/${o.order.id}/inspection`, o.farmerToken, {});
    expect(asked.statusCode).toBe(201);
    expect((await getContract(o.order.id)).state).toBe('DISPUTED');
    await expect(runGrading(o.order.id)).rejects.toMatchObject({ code: 'INSPECTION_PENDING' });

    const inspector = await appoint('auth-inspector-8');
    await send('POST', `/api/admin/inspections/${asked.json().inspection.id}/assign`, admin(), { inspectorId: inspector.id });
    const sent = await send('POST', `/api/inspector/jobs/${asked.json().inspection.id}/report`, inspector.token, { gradeBand: 'REJECT', observations: 'Mould through three bags' });
    expect(sent.json()).toEqual({ ok: true, appliedAsGrade: true });
    expect(await getContract(o.order.id)).toMatchObject({ state: 'CANCELLED_REFUNDED', endReasonKey: 'grade_reject' });
    expect(await contractEscrowBalance(o.order.id)).toBe(0);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it("an AI's REJECT the farmer disputes by phone, then an inspector grades B: the sale goes on with B", async () => {
    const o = await paidOrder();
    await aiRejected(o, 170);
    const screens = await dial(o.farmer.phone, ['3', '1']);
    expect(screens.at(-1)).toContain('Reject');
    expect(screens.at(-1)).toContain('2. Ask for an inspector');
    expect(screens.at(-1)!.length - 4).toBeLessThanOrEqual(182); // fits one USSD screen
    expect((await dial(o.farmer.phone, ['3', '1', '2'])).at(-1)).toMatch(/^END .*inspector/);
    expect((await getContract(o.order.id)).state).toBe('DISPUTED');

    const inspector = await appoint('auth-inspector-9');
    const row = (await db.select().from(schema.inspections).where(eq(schema.inspections.contractId, o.order.id)))[0]!;
    expect(row).toMatchObject({ requestedByKind: 'farmer', channel: 'ussd' });
    await send('POST', `/api/admin/inspections/${row.id}/assign`, admin(), { inspectorId: inspector.id });
    await send('POST', `/api/inspector/jobs/${row.id}/report`, inspector.token, { gradeBand: 'B', observations: 'Sound grain, a little dust' });
    await pollPaymentsOnce();
    const after = await getContract(o.order.id);
    expect(after).toMatchObject({ state: 'GRADED', finalGrade: 'B' });
    expect(after.advanceAmount).toBeGreaterThan(0);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('closes with the order: no report on a dead sale, no numbers left with the inspector', async () => {
    const o = await paidOrder();
    const inspector = await appoint('auth-inspector-6');
    const number = (await db.select().from(schema.inspectors).where(eq(schema.inspectors.id, inspector.id)))[0]!.phone;
    const id = (await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {})).json().inspection.id as string;
    await send('POST', `/api/admin/inspections/${id}/assign`, admin(), { inspectorId: inspector.id });
    await transitionContract(o.order.id, 'CANCELLED_REFUNDED', { type: 'system' });

    expect((await db.select().from(schema.inspections).where(eq(schema.inspections.id, id)))[0]!.status).toBe('cancelled');
    expect((await send('GET', '/api/inspector/jobs', inspector.token)).json().jobs).toEqual([]);
    expect((await send('POST', `/api/inspector/jobs/${id}/report`, inspector.token, report)).statusCode).toBe(409);
    expect((await listNotificationsForPhone(number)).some((n) => n.message.includes('Do not travel'))).toBe(true);
  });

  // The owner's rule (2027-01-01, D-070): the dispute itself is the farmer's appeal, and no model grades
  // a disputed order again. This test used to appeal as a second step, and to end with an AI re-grade.
  it('still counts as the farmer\'s appeal when the buyer had asked first, and only once', async () => {
    const o = await paidOrder();
    const id = (await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {})).json().inspection.id as string;
    await pickUpWithPhoto(o);
    await runGrading(o.order.id); // the buyer's request alone holds nothing back
    await disputeGrading(o.order.id, o.farmer.id);

    const rows = await db.select().from(schema.inspections).where(eq(schema.inspections.contractId, o.order.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.appealDueAt).not.toBeNull(); // the buyer's request became the farmer's appeal
    expect((await send('GET', `/api/deals/${o.order.id}`, o.farmerToken)).json().canRequestInspection).toBe(false);
    const again = await send('POST', `/api/deals/${o.order.id}/inspection`, o.farmerToken, {});
    expect(again.json()).toMatchObject({ already: true, inspection: { id } });
    await expect(runGrading(o.order.id)).rejects.toMatchObject({ code: 'INSPECTION_PENDING' });

    // Cancelled and asked again: a new request, not held up a second time, and still no model grades it.
    await send('POST', `/api/admin/inspections/${id}/cancel`, admin(), { reason: 'Nobody available' });
    expect((await send('GET', `/api/deals/${o.order.id}`, o.farmerToken)).json().next).toMatchObject({ actor: 'f2m', action: 'await_inspection' });
    const asked = await send('POST', `/api/deals/${o.order.id}/inspection`, o.farmerToken, {});
    expect(asked.statusCode).toBe(201);
    await expect(runGrading(o.order.id)).rejects.toMatchObject({ code: 'DISPUTE_FOR_INSPECTOR' });
    const inspector = await appoint('auth-inspector-10');
    await send('POST', `/api/admin/inspections/${asked.json().inspection.id}/assign`, admin(), { inspectorId: inspector.id });
    await send('POST', `/api/inspector/jobs/${asked.json().inspection.id}/report`, inspector.token, { gradeBand: 'B', observations: 'Clean, a little dust' });
    expect(await getContract(o.order.id)).toMatchObject({ state: 'GRADED', finalGrade: 'B' });
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('a farmer who asks for an inspector on the web inside their grade window disputes the grade, even after the buyer asked', async () => {
    const o = await paidOrder();
    await pickUpWithPhoto(o);
    await runGrading(o.order.id); // C, from the stand-in
    const buyerAsked = await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {});
    expect(buyerAsked.statusCode).toBe(201);
    expect((await getContract(o.order.id)).state).toBe('GRADED'); // the buyer's request alone changes nothing

    expect((await send('GET', `/api/deals/${o.order.id}`, o.farmerToken)).json().canRequestInspection).toBe(true);
    const asked = await send('POST', `/api/deals/${o.order.id}/inspection`, o.farmerToken, { reason: 'It is grade A' });
    expect(asked.statusCode).toBe(201);
    expect(asked.json().inspection.id).toBe(buyerAsked.json().inspection.id);
    expect(await getContract(o.order.id)).toMatchObject({ state: 'DISPUTED', disputeNote: 'It is grade A' });
    expect((await send('GET', `/api/deals/${o.order.id}`, o.buyerToken)).json().next).toMatchObject({ actor: 'f2m', action: 'await_inspection' });

    const inspector = await appoint('auth-inspector-11');
    await send('POST', `/api/admin/inspections/${asked.json().inspection.id}/assign`, admin(), { inspectorId: inspector.id });
    const sent = await send('POST', `/api/inspector/jobs/${asked.json().inspection.id}/report`, inspector.token, { gradeBand: 'A', observations: 'Dry, clean, even' });
    expect(sent.json()).toEqual({ ok: true, appliedAsGrade: true });
    expect(await getContract(o.order.id)).toMatchObject({ state: 'GRADED', finalGrade: 'A' });
    expect((await send('GET', `/api/deals/${o.order.id}`, o.farmerToken)).json().canRequestInspection).toBe(false);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('leaves nothing half done when the report cannot be applied', async () => {
    const o = await paidOrder();
    const inspector = await appoint('auth-inspector-7');
    const id = (await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {})).json().inspection.id as string;
    await send('POST', `/api/admin/inspections/${id}/assign`, admin(), { inspectorId: inspector.id });
    await pickUpWithPhoto(o);
    // The refund of a REJECT cannot be booked: the whole report must be undone.
    await db.execute(sql.raw(`create function f2m.test_refuse() returns trigger language plpgsql as $$ begin raise exception 'ledger down'; end $$`));
    await db.execute(sql.raw(`create trigger test_refuse before insert on f2m.ledger_entries for each row when (new.contract_id = '${o.order.id}') execute function f2m.test_refuse()`));
    try {
      const failed = await send('POST', `/api/inspector/jobs/${id}/report`, inspector.token, { gradeBand: 'REJECT', observations: 'Mould' });
      expect(failed.statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await db.execute(sql.raw('drop trigger test_refuse on f2m.ledger_entries'));
      await db.execute(sql.raw('drop function f2m.test_refuse()'));
    }
    expect((await db.select().from(schema.inspections).where(eq(schema.inspections.id, id)))[0]!.status).toBe('assigned');
    expect(await getContract(o.order.id)).toMatchObject({ state: 'PICKUP_CONFIRMED', finalGrade: null });
    expect(await db.select().from(schema.gradings).where(eq(schema.gradings.contractId, o.order.id))).toEqual([]);
    expect((await send('POST', `/api/inspector/jobs/${id}/report`, inspector.token, { gradeBand: 'REJECT', observations: 'Mould' })).statusCode).toBe(200);
    expect((await getContract(o.order.id)).state).toBe('CANCELLED_REFUNDED');
  });

  it('is only evidence once the order has a grade', async () => {
    const o = await paidOrder();
    await pickUpWithPhoto(o);
    await runGrading(o.order.id);
    const id = (await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {})).json().inspection.id as string;
    const inspector = await appoint('auth-inspector-4');
    await send('POST', `/api/admin/inspections/${id}/assign`, admin(), { inspectorId: inspector.id });
    const sent = await send('POST', `/api/inspector/jobs/${id}/report`, inspector.token, report);
    expect(sent.json().appliedAsGrade).toBe(false);
    const traced = (await send('GET', `/api/public/trace/${o.lot.id}`)).json().events.map((e: { type: string }) => e.type);
    expect(traced).not.toContain('INSPECTED');
    expect((await getContract(o.order.id)).finalGrade).toBe('C');
  });

  it('is waited for only so long, and a switched-off inspector is shut out', async () => {
    const o = await paidOrder();
    const inspector = await appoint('auth-inspector-5');
    const id = (await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {})).json().inspection.id as string;
    await pickUpWithPhoto(o);
    // A buyer's request nobody has been sent to yet never holds back the farmer's advance.
    await send('POST', `/api/admin/inspections/${id}/assign`, admin(), { inspectorId: inspector.id });
    await db.update(schema.inspections).set({ dueAt: Date.now() - 1000 }).where(eq(schema.inspections.id, id));
    await expect(runGrading(o.order.id)).resolves.toMatchObject({ gradeBand: 'C' });

    await send('POST', `/api/admin/inspectors/${inspector.id}`, admin(), { active: false });
    expect((await send('GET', '/api/inspector/me', inspector.token)).statusCode).toBe(403);
  });

  it('goes back to the desk when its inspector is switched off', async () => {
    const o = await paidOrder();
    const inspector = await appoint('auth-inspector-8');
    const id = (await send('POST', `/api/deals/${o.order.id}/inspection`, o.buyerToken, {})).json().inspection.id as string;
    await send('POST', `/api/admin/inspections/${id}/assign`, admin(), { inspectorId: inspector.id });
    await send('POST', `/api/admin/inspectors/${inspector.id}`, admin(), { active: false });
    expect((await db.select().from(schema.inspections).where(eq(schema.inspections.id, id)))[0]).toMatchObject({ status: 'requested', inspectorId: null });
    await pickUpWithPhoto(o);
    await expect(runGrading(o.order.id)).resolves.toMatchObject({ gradeBand: 'C' });
  });
});

async function dial(p: string, inputs: string[]): Promise<string[]> {
  const sessionId = `ins-${Math.random().toString(36).slice(2)}`;
  const out = [await handleUssdRequest({ sessionId, phoneNumber: p, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    out.push(await handleUssdRequest({ sessionId, phoneNumber: p, text: history.join('*') }));
    if (out.at(-1)!.startsWith('END')) break;
  }
  return out;
}
