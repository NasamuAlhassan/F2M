import {
  acceptOfferThread,
  confirmPickup,
  counterOffer,
  createDemand,
  createGroup,
  db,
  farmerStats,
  getContract,
  getDemand,
  getLot,
  getOffer,
  MockPaymentProvider,
  pollPaymentsOnce,
  registerBuyer,
  registerFarmer,
  registerLot,
  runGrading,
  schema,
  setPaymentProvider,
  agreeGrading,
  confirmReceipt,
  addPhoto,
  acceptJob,
  closeGroup,
  exportData,
  getJob,
  inviteMember,
  leaveGroup,
  placeBid,
  putForward,
  recoverCombinedOrders,
  recoverStuckFunding,
  refundHold,
  refundMissedPickups,
  registerDriver,
  releaseNoShows,
  removeMember,
  requestTransport,
  type Farmer,
  type PaymentParams,
} from '@ftm/core';
import { testBuyer, testBuyerToken, testToken } from '@ftm/core/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/*
 * Farmer groups and one combined order from several farmers (docs/specs/groups.md),
 * over the wire: REST for the buyer and the representative, USSD for the farmers.
 */

const DAY = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let buyerToken: string;

/** The mock rail, with the buyer's approval refused for the orders named. */
class RefusingProvider extends MockPaymentProvider {
  readonly refused = new Set<string>();
  /** Orders whose hold is never answered, as on the rail a person settles by hand. */
  readonly stuck = new Set<string>();
  /** Run once, while the first hold is being asked for. */
  meanwhile: (() => Promise<unknown>) | null = null;
  private readonly orders = new Map<string, string>();
  constructor() {
    super(0);
  }
  override async requestHold(p: PaymentParams) {
    this.orders.set(p.referenceId, p.externalId);
    const other = this.meanwhile;
    this.meanwhile = null;
    await other?.();
    return super.requestHold(p);
  }
  override async getHoldStatus(referenceId: string) {
    if (this.refused.has(this.orders.get(referenceId) ?? '')) return { status: 'failed' as const };
    if (this.stuck.has(this.orders.get(referenceId) ?? '')) return { status: 'pending' as const };
    return super.getHoldStatus(referenceId);
  }
}
let rail: RefusingProvider;

let seq = 0;
const nextPhone = () => `+233207497${String(++seq).padStart(3, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  buyerToken = await testBuyerToken();
});
afterAll(async () => {
  setPaymentProvider(null);
  await app.close();
});

// A clean groundnut market per test: leftovers would be matched by the engine.
beforeEach(async () => {
  rail = new RefusingProvider();
  setPaymentProvider(rail);
  const groundnut = (await db.select().from(schema.commodities)).find((c) => c.code === 'GROUNDNUT')!;
  await db
    .update(schema.demands)
    .set({ status: 'cancelled' })
    .where(and(eq(schema.demands.commodityId, groundnut.id), inArray(schema.demands.status, ['open', 'partially_matched', 'fulfilled'])));
  await db
    .update(schema.lots)
    .set({ status: 'withdrawn' })
    .where(and(eq(schema.lots.commodityId, groundnut.id), inArray(schema.lots.status, ['registered', 'matched'])));
});

async function farmer(name: string): Promise<{ farmer: Farmer; token: string }> {
  const row = await registerFarmer({ phone: nextPhone(), name, regionCode: 'NORTHERN' });
  return { farmer: row, token: await testToken('farmer', row.id, row.phone) };
}

const lotOf = (farmerId: string, bags: number) =>
  registerLot({ farmerId, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: bags, declaredBand: 'B', channel: 'ussd' });

async function combinedRequest(quantityKg: number, combinedMinKg: number) {
  return createDemand({
    buyerId: (await testBuyer()).id,
    commodityCode: 'GROUNDNUT',
    quantityKg,
    combinedMinKg,
    minBand: 'B',
    basePricePerKg: 1000,
    windowStart: Date.now(),
    windowEnd: Date.now() + 7 * DAY,
    regionCode: 'GREATER_ACCRA',
  });
}

async function call(method: 'GET' | 'POST', url: string, token: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
    headers: { authorization: `Bearer ${token}`, ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
  });
}

async function dial(phone: string, inputs: string[]): Promise<string[]> {
  const sessionId = `groups-${Math.random().toString(36).slice(2)}`;
  const send = async (text: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/ussd',
      payload: new URLSearchParams({ sessionId, phoneNumber: phone, serviceCode: '*384*7247#', text }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    return res.body;
  };
  const responses = [await send('')];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    responses.push(await send(history.join('*')));
    if (responses.at(-1)!.startsWith('END')) break;
  }
  return responses;
}

const offerFor = async (demandId: string, lotId: string) =>
  (await db.select().from(schema.offers).where(and(eq(schema.offers.demandId, demandId), eq(schema.offers.lotId, lotId))))[0]!;
const contractsOn = (demandId: string) => db.select().from(schema.contracts).where(eq(schema.contracts.demandId, demandId));
const paymentsOn = async (contractId: string) => db.select().from(schema.payments).where(eq(schema.payments.contractId, contractId));
const textsTo = async (phone: string, key: string) =>
  db.select().from(schema.notifications).where(and(eq(schema.notifications.phone, phone), eq(schema.notifications.templateKey, key)));

async function proposalOf(demandId: string) {
  const res = await call('GET', `/api/demands/${demandId}/combined`, buyerToken);
  expect(res.statusCode).toBe(200);
  return res.json().proposal as {
    agreedKg: number;
    total: number;
    complete: boolean;
    parts: Array<{ offerId: string; status: string; total: number; contractId: string | null; group: { name: string } | null }>;
  };
}
const confirm = (demandId: string, parts: Array<{ offerId: string; total: number }>, total = parts.reduce((s, p) => s + p.total, 0)) =>
  call('POST', `/api/demands/${demandId}/combined/confirm`, buyerToken, { offerIds: parts.map((p) => p.offerId), total });

describe('joining a group', () => {
  it('takes only the farmer’s own yes, and shows the representative no name before it', async () => {
    const rep = await farmer('Ama Representative');
    const member = await farmer('Kojo Member');
    const created = await call('POST', '/api/farmer/groups', rep.token, { name: 'Garu Growers', kind: 'cooperative' });
    expect(created.statusCode).toBe(201);
    const groupId = created.json().group.id as string;

    const invited = await call('POST', `/api/farmer/groups/${groupId}/invites`, rep.token, { phone: member.farmer.phone });
    expect(invited.statusCode).toBe(201);
    const row = invited.json().members.find((m: { phone: string }) => m.phone === member.farmer.phone);
    expect(row).toMatchObject({ status: 'invited', name: null, farmerId: null });
    expect(await textsTo(member.farmer.phone, 'sms.groupInvite')).toHaveLength(1);

    // Only the representative invites.
    const other = await farmer('Someone Else');
    expect((await call('POST', `/api/farmer/groups/${groupId}/invites`, member.token, { phone: other.farmer.phone })).statusCode).toBe(403);

    // Yes, by dialling: home 9, the group, 1.
    const screens = await dial(member.farmer.phone, ['9', '1', '1']);
    expect(screens[0]).toContain('9. My groups (1)');
    expect(screens[2]).toContain('Ama Representative');
    expect(screens[2]).toContain('Your produce stays yours');
    expect(screens[3]).toContain('You joined Garu Growers');

    const view = (await call('GET', `/api/farmer/groups/${groupId}`, rep.token)).json();
    expect(view.members.find((m: { phone: string }) => m.phone === member.farmer.phone)).toMatchObject({ status: 'active', name: 'Kojo Member' });
    // A member does not get the member list.
    expect((await call('GET', `/api/farmer/groups/${groupId}`, member.token)).json().members).toEqual([]);

    // Leaving, by dialling.
    const leaving = await dial(member.farmer.phone, ['9', '1', '1', '1']);
    expect(leaving.at(-1)).toContain('You left Garu Growers');
    expect((await call('GET', `/api/farmer/groups/${groupId}`, member.token)).statusCode).toBe(404);
  });

  it('keeps a no, and does not let the representative ask again straight away', async () => {
    const rep = await farmer('Rep');
    const person = await farmer('Not Interested');
    const group = await createGroup(rep.farmer.id, { name: 'Keen Group', kind: 'agent' });
    await call('POST', `/api/farmer/groups/${group.id}/invites`, rep.token, { phone: person.farmer.phone });
    expect((await dial(person.farmer.phone, ['9', '1', '2'])).at(-1)).toContain('You did not join Keen Group');
    const again = await call('POST', `/api/farmer/groups/${group.id}/invites`, rep.token, { phone: person.farmer.phone });
    expect(again.json().error.code).toBe('DECLINED_RECENTLY');
    expect((await dial(person.farmer.phone, []))[0]).not.toContain('My groups');
  });
});

describe('one combined order', () => {
  it('charges nothing until the buyer confirms, then pays each farmer their own price', async () => {
    const rep = await farmer('Ama Representative');
    const a = await farmer('Farmer A');
    const b = await farmer('Farmer B');
    const lotA = await lotOf(a.farmer.id, 6);
    const lotB = await lotOf(b.farmer.id, 4);
    const group = await createGroup(rep.farmer.id, { name: 'Tamale Co-op', kind: 'cooperative' });
    await call('POST', `/api/farmer/groups/${group.id}/invites`, rep.token, { phone: a.farmer.phone });
    await dial(a.farmer.phone, ['9', '1', '1']);

    // All or nothing: 500 kg, that is 6 bags and 4 bags.
    const demand = await combinedRequest(500, 500);
    const askA = await offerFor(demand.id, lotA.id);
    const askB = await offerFor(demand.id, lotB.id);
    expect(await textsTo(a.farmer.phone, 'sms.combinedAsk')).toHaveLength(1);
    expect(await db.select().from(schema.voiceCalls).where(eq(schema.voiceCalls.offerId, askA.id))).toHaveLength(0);

    // Matching asked first, which fills the request; the group can still put its name to its member's part.
    const open = (await call('GET', `/api/farmer/groups/${group.id}/requests`, rep.token)).json().requests;
    expect(open[0].listings).toEqual([expect.objectContaining({ lotId: lotA.id, alreadyAsked: true, maxUnits: 6 })]);
    const forward = await call('POST', `/api/farmer/groups/${group.id}/requests/${demand.id}/parts`, rep.token, { lotId: lotA.id, units: 6 });
    expect(forward.statusCode).toBe(201);
    // Not a member's listing: not the representative's to put forward.
    const stranger = await call('POST', `/api/farmer/groups/${group.id}/requests/${demand.id}/parts`, rep.token, { lotId: lotB.id, units: 4 });
    expect(stranger.json().error.code).toBe('NOT_A_MEMBER');

    // A call that has not said it is a combined order does not get a yes taken.
    await expect(acceptOfferThread(askA.id, 'farmer', a.farmer.id, 'ivr')).rejects.toMatchObject({ code: 'NOT_YOUR_TURN' });
    await expect(counterOffer(askA.id, 'farmer', a.farmer.id, { pricePerUnit: 60000 }, 'ivr')).rejects.toMatchObject({ code: 'NOT_YOUR_TURN' });
    expect((await getOffer(askA.id)).turn).toBe('farmer');

    // Farmer A says yes on USSD: the screen says what the yes is to.
    const yes = await dial(a.farmer.phone, ['2', '1', '1']);
    expect(yes[2]).toContain('Combined order');
    expect(yes[2]).toContain('Asked through Tamale Co-op');
    expect(yes[3]).toContain('Nothing is sold until the buyer confirms');
    expect(await contractsOn(demand.id)).toHaveLength(0);
    expect((await getLot(lotA.id)).remainingKg).toBe(300);

    let proposal = await proposalOf(demand.id);
    expect(proposal).toMatchObject({ agreedKg: 300, complete: false });
    expect((await call('POST', `/api/offers/${askA.id}/accept`, buyerToken, {})).json().error.code).toBe('COMBINED_ORDER');
    const early = await confirm(demand.id, proposal.parts.filter((p) => p.status === 'agreed'));
    expect(early.json().error.code).toBe('NOT_COMPLETE');
    expect(await contractsOn(demand.id)).toHaveLength(0);

    // Farmer B names a higher price: that is a yes at that price.
    const counter = await dial(b.farmer.phone, ['2', '1', '2', '550', '0', '1']);
    expect(counter.at(-1)).toContain('Nothing is sold until the buyer confirms');

    const ready = await db.select().from(schema.buyerNotifications).where(eq(schema.buyerNotifications.templateKey, 'notif.combinedReady'));
    expect(ready.filter((n) => n.demandId === demand.id)).toHaveLength(1);
    proposal = await proposalOf(demand.id);
    expect(proposal).toMatchObject({ agreedKg: 500, complete: true, total: 6 * 50000 + 4 * 55000 });
    expect(proposal.parts.find((p) => p.offerId === askA.id)!.group).toMatchObject({ name: 'Tamale Co-op' });

    expect((await confirm(demand.id, proposal.parts, proposal.total - 1)).json().error.code).toBe('STATE_CHANGED');
    const done = await confirm(demand.id, proposal.parts);
    expect(done.statusCode).toBe(200);
    const orders = await contractsOn(demand.id);
    expect(orders.map((c) => c.holdAmount).sort()).toEqual([220000, 300000]);
    for (const c of orders) expect((await paymentsOn(c.id)).map((p) => p.amount)).toEqual([c.holdAmount]);
    expect(await getDemand(demand.id)).toMatchObject({ status: 'fulfilled', remainingKg: 0 });
    expect((await confirm(demand.id, proposal.parts)).json().error.code).toBe('ALREADY_CONFIRMED');

    // Each part then runs as any order does: paid, collected, graded, received, paid out.
    await pollPaymentsOnce();
    const orderA = orders.find((c) => c.farmerId === a.farmer.id)!;
    const orderB = orders.find((c) => c.farmerId === b.farmer.id)!;
    const photo = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 170, g: 120, b: 70 } } }).jpeg().toBuffer();
    const buyer = await testBuyer();
    for (const [order, who] of [[orderA, a], [orderB, b]] as const) {
      await confirmPickup(order.id, { type: 'farmer', id: who.farmer.id });
      await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
      await runGrading(order.id);
      if ((await getContract(order.id)).state === 'GRADED') await agreeGrading(order.id, who.farmer.id);
      await pollPaymentsOnce();
      await confirmReceipt(order.id, { type: 'buyer', id: buyer.id });
      await pollPaymentsOnce();
      expect((await getContract(order.id)).state).toBe('SETTLED');
      const paid = (await paymentsOn(order.id)).filter((p) => p.direction === 'disbursement' && p.status === 'successful');
      expect(paid.reduce((s, p) => s + p.amount, 0)).toBe(order.holdAmount);
      expect(new Set(paid.map((p) => p.counterpartyMsisdn))).toEqual(new Set([who.farmer.momoMsisdn]));
    }

    // The representative sees their member's contribution and what reached them, and nobody else's.
    const view = (await call('GET', `/api/farmer/groups/${group.id}`, rep.token)).json();
    expect(view.parts).toEqual([expect.objectContaining({ farmerName: 'Farmer A', status: 'ordered', total: 300000, paidOut: 300000 })]);
  });

  it('accepts the minimum the buyer set, and closes the part that never answered', async () => {
    const a = await farmer('Min A');
    const b = await farmer('Min B');
    const lotA = await lotOf(a.farmer.id, 6);
    const lotB = await lotOf(b.farmer.id, 4);
    const demand = await combinedRequest(500, 250);
    await dial(a.farmer.phone, ['2', '1', '1']);
    const proposal = await proposalOf(demand.id);
    expect(proposal.complete).toBe(true);
    expect((await confirm(demand.id, proposal.parts.filter((p) => p.status === 'agreed'))).statusCode).toBe(200);
    expect(await contractsOn(demand.id)).toHaveLength(1);
    expect((await offerFor(demand.id, lotA.id)).status).toBe('accepted');
    expect((await offerFor(demand.id, lotB.id)).status).toBe('withdrawn');
  });

  it('makes no order at all when one part has since sold elsewhere', async () => {
    const a = await farmer('Atomic A');
    const b = await farmer('Atomic B');
    await lotOf(a.farmer.id, 6);
    const lotB = await lotOf(b.farmer.id, 4);
    const demand = await combinedRequest(500, 500);
    await dial(a.farmer.phone, ['2', '1', '1']);
    await dial(b.farmer.phone, ['2', '1', '1']);
    const proposal = await proposalOf(demand.id);
    await db.update(schema.lots).set({ remainingKg: 100 }).where(eq(schema.lots.id, lotB.id));
    expect((await confirm(demand.id, proposal.parts)).json().error.code).toBe('NOT_ENOUGH_LEFT');
    expect(await contractsOn(demand.id)).toHaveLength(0);
    expect((await proposalOf(demand.id)).parts.map((p) => p.status)).toEqual(['agreed', 'agreed']);
  });

  it('refunds the others when one payment fails and the rest is below the minimum', async () => {
    const a = await farmer('Pay A');
    const b = await farmer('Pay B');
    await lotOf(a.farmer.id, 6);
    const lotB = await lotOf(b.farmer.id, 4);
    const demand = await combinedRequest(500, 500);
    await dial(a.farmer.phone, ['2', '1', '1']);
    await dial(b.farmer.phone, ['2', '1', '1']);
    expect((await confirm(demand.id, (await proposalOf(demand.id)).parts)).statusCode).toBe(200);
    const orders = await contractsOn(demand.id);
    const paid = orders.find((c) => c.farmerId === a.farmer.id)!;
    const refused = orders.find((c) => c.farmerId === b.farmer.id)!;
    rail.refused.add(refused.id);

    // The first poll pays A and fails B's first try; goods do not move while B's payment is open.
    await pollPaymentsOnce();
    expect((await getContract(paid.id)).state).toBe('FUNDS_HELD');
    await expect(confirmPickup(paid.id, { type: 'farmer', id: a.farmer.id })).rejects.toMatchObject({ code: 'COMBINED_NOT_PAID' });

    await pollPaymentsOnce(); // the retry fails too
    expect((await getContract(refused.id)).state).toBe('CANCELLED');
    expect((await getContract(paid.id)).state).toBe('CANCELLED_REFUNDED');
    expect((await getDemand(demand.id)).status).toBe('cancelled');
    const refunds = (await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.contractId, paid.id)))
      .filter((e) => e.account.endsWith(':refunds'))
      .reduce((s, e) => s + e.credit, 0);
    expect(refunds).toBe(paid.holdAmount + paid.platformFee);
    expect((await getLot(lotB.id)).remainingKg).toBe(200);
    expect(await farmerStats(a.farmer.id)).toEqual({ settled: 0, defaulted: 0 });
    expect(await textsTo(a.farmer.phone, 'sms.combinedCancelled')).toHaveLength(1);
  });

  it('lets a farmer say no, or take a yes back', async () => {
    const a = await farmer('No A');
    const b = await farmer('Back B');
    const lotA = await lotOf(a.farmer.id, 6);
    const lotB = await lotOf(b.farmer.id, 4);
    const demand = await combinedRequest(500, 500);
    await dial(a.farmer.phone, ['2', '1', '3']);
    expect((await offerFor(demand.id, lotA.id)).status).toBe('rejected');
    await dial(b.farmer.phone, ['2', '1', '1']);
    const waiting = await dial(b.farmer.phone, ['2', '1', '1']);
    expect(waiting[2]).toContain('You said yes');
    expect((await offerFor(demand.id, lotB.id)).status).toBe('withdrawn');
    expect(await getDemand(demand.id)).toMatchObject({ status: 'open', remainingKg: 500 });
  });
});

const HOUR = 60 * 60 * 1000;

/** One farmer per entry, that many bags each, all saying yes, and the buyer confirming. */
async function confirmed(bags: number[], minKg: number) {
  const people: Array<Awaited<ReturnType<typeof farmer>> & { lot: Awaited<ReturnType<typeof lotOf>> }> = [];
  for (const [i, n] of bags.entries()) {
    const who = await farmer(`Part ${i} ${seq}`);
    people.push({ ...who, lot: await lotOf(who.farmer.id, n) });
  }
  const demand = await combinedRequest(bags.reduce((s, n) => s + n * 50, 0), minKg);
  for (const p of people) await dial(p.farmer.phone, ['2', '1', '1']);
  const confirmNow = async () => {
    const res = await confirm(demand.id, (await proposalOf(demand.id)).parts);
    expect(res.statusCode).toBe(200);
    const orders = await contractsOn(demand.id);
    return people.map((p) => orders.find((c) => c.farmerId === p.farmer.id)!);
  };
  return { demand, people, confirmNow };
}

const stateOf = async (contractId: string) => (await getContract(contractId)).state;

/** Runs `run` with a trigger in place: how a second server's write, or a failing one, is staged. */
async function withTrigger(when: string, body: string, run: () => Promise<void>) {
  await db.execute(sql.raw(`create function f2m.test_hook() returns trigger language plpgsql as $$ begin ${body}; return new; end $$`));
  await db.execute(sql.raw(`create trigger test_hook ${when} for each row execute function f2m.test_hook()`));
  try {
    await run();
  } finally {
    await db.execute(sql.raw('drop function f2m.test_hook() cascade'));
  }
}
const failRefundOf = (contractId: string) =>
  `if new.id = '${contractId}' and new.state = 'CANCELLED_REFUNDED' then raise exception 'ledger unavailable'; end if`;

describe('after a combined order is confirmed', () => {
  it('leaves the others alone when a paid part is refunded later', async () => {
    const { demand, people, confirmNow } = await confirmed([4, 4, 2], 300);
    const [a, b, c] = await confirmNow();
    rail.refused.add(c!.id);
    await pollPaymentsOnce();
    await pollPaymentsOnce();
    expect(await stateOf(c!.id)).toBe('CANCELLED'); // 400 kg still meets the 300 kg minimum

    await refundHold(a!.id, { reason: 'pickup_window_missed' });
    await recoverCombinedOrders();
    expect(await stateOf(b!.id)).toBe('FUNDS_HELD');
    expect((await getDemand(demand.id)).status).toBe('fulfilled');
    expect(await textsTo(people[1]!.farmer.phone, 'sms.combinedCancelled')).toHaveLength(0);
  });

  it('texts only the farmers it cancels', async () => {
    const { people, confirmNow } = await confirmed([4, 4, 2], 450);
    const [a, b, c] = await confirmNow();
    rail.refused.add(c!.id);
    await pollPaymentsOnce();
    await refundHold(a!.id, { reason: 'grade_rejected' });
    await pollPaymentsOnce();
    expect(await stateOf(b!.id)).toBe('CANCELLED_REFUNDED');
    const told = [];
    for (const p of people) told.push((await textsTo(p.farmer.phone, 'sms.combinedCancelled')).length);
    expect(told).toEqual([0, 1, 1]);
  });

  it('cancels the unpaid part and the others together, or not at all', async () => {
    const { people, confirmNow } = await confirmed([6, 4], 500);
    const [a, b] = await confirmNow();
    rail.refused.add(b!.id);
    await pollPaymentsOnce();
    await withTrigger('before update on f2m.contracts', failRefundOf(a!.id), async () => {
      await expect(pollPaymentsOnce()).rejects.toThrow();
    });
    expect(await stateOf(b!.id)).toBe('FUNDING_FAILED');
    await expect(confirmPickup(a!.id, { type: 'farmer', id: people[0]!.farmer.id })).rejects.toMatchObject({ code: 'COMBINED_NOT_PAID' });

    await recoverStuckFunding(Date.now() + 3 * 60_000);
    expect(await stateOf(b!.id)).toBe('CANCELLED');
    expect(await stateOf(a!.id)).toBe('CANCELLED_REFUNDED');
  });

  it('goes on to the next order when unwinding one of them fails', async () => {
    const one = await confirmed([6, 4], 500);
    const first = await one.confirmNow();
    await pollPaymentsOnce();
    const two = await confirmed([6, 4], 500);
    const second = await two.confirmNow();
    await pollPaymentsOnce();
    // As a server that stopped would leave them: one part never paid, the unwinding not done.
    for (const part of [first[1]!, second[1]!]) await db.update(schema.contracts).set({ state: 'CANCELLED' }).where(eq(schema.contracts.id, part.id));
    await withTrigger('before update on f2m.contracts', failRefundOf(first[0]!.id), async () => {
      await expect(recoverCombinedOrders()).rejects.toThrow();
    });
    expect(await stateOf(second[0]!.id)).toBe('CANCELLED_REFUNDED');
    await recoverCombinedOrders();
    expect(await stateOf(first[0]!.id)).toBe('CANCELLED_REFUNDED');
  });

  it('blames neither the paid farmer nor the driver while a part is still unpaid', async () => {
    const { demand, people, confirmNow } = await confirmed([6, 4], 500);
    const [a, b] = await confirmNow();
    rail.stuck.add(b!.id);
    await pollPaymentsOnce();
    await db.update(schema.drivers).set({ active: false });
    const driver = await registerDriver({ phone: nextPhone(), name: 'Waiting Driver', regionCode: 'NORTHERN', vehicleClassCode: 'van', pin: '1234' });
    const job = await requestTransport(a!.id, a!.buyerId, undefined, driver.id);
    await acceptJob(job.id, driver.id);
    await pollPaymentsOnce();
    expect((await getJob(job.id)).state).toBe('FUNDS_HELD');

    await releaseNoShows(Date.now() + 19 * HOUR);
    await releaseNoShows(Date.now() + 25 * HOUR);
    expect(await getJob(job.id)).toMatchObject({ state: 'FUNDS_HELD', driverId: driver.id });
    expect(await textsTo(driver.phone, 'sms.driverDue')).toHaveLength(0);
    await refundMissedPickups(Date.now() + 9 * DAY);
    expect(await stateOf(a!.id)).toBe('FUNDS_HELD');

    // Two days without the money: the unpaid part is given up, and the order with it.
    await recoverStuckFunding(Date.now() + 47 * HOUR);
    expect(await stateOf(b!.id)).toBe('ACCEPTED');
    await recoverStuckFunding(Date.now() + 49 * HOUR);
    expect(await stateOf(b!.id)).toBe('CANCELLED');
    expect(await stateOf(a!.id)).toBe('CANCELLED_REFUNDED');
    expect((await getDemand(demand.id)).status).toBe('cancelled');
    expect(await farmerStats(people[0]!.farmer.id)).toEqual({ settled: 0, defaulted: 0 });
  });

  it('gives a held-up farmer a full day to be collected once the block lifts', async () => {
    const { demand, confirmNow } = await confirmed([6, 4], 250);
    const [a, b] = await confirmNow();
    rail.stuck.add(b!.id);
    await pollPaymentsOnce();
    await db.update(schema.demands).set({ windowEnd: Date.now() - 2 * DAY }).where(eq(schema.demands.id, demand.id));
    await recoverStuckFunding(Date.now() + 7 * HOUR);
    expect(await stateOf(b!.id)).toBe('CANCELLED');
    await refundMissedPickups(Date.now() + 23 * HOUR);
    expect(await stateOf(a!.id)).toBe('FUNDS_HELD');
    await refundMissedPickups(Date.now() + 25 * HOUR);
    expect(await stateOf(a!.id)).toBe('CANCELLED_REFUNDED');
  });

  it('asks for each payment once, even if the sweep runs while they are being asked for', async () => {
    const { confirmNow } = await confirmed([6, 4], 500);
    rail.meanwhile = () => recoverStuckFunding(Date.now() + 3 * 60_000);
    const orders = await confirmNow();
    for (const order of orders) expect(await paymentsOn(order.id)).toHaveLength(1);
  });

  it('makes no order when a part’s price changes while confirming', async () => {
    const { demand } = await confirmed([6, 4], 500);
    const proposal = await proposalOf(demand.id);
    await withTrigger(
      'after insert on f2m.contracts',
      `update f2m.offers set price_per_unit = price_per_unit + 100 where demand_id = new.demand_id and status = 'open'`,
      async () => {
        expect((await confirm(demand.id, proposal.parts)).json().error.code).toBe('STATE_CHANGED');
      },
    );
    expect(await contractsOn(demand.id)).toHaveLength(0);
  });
});

describe('two sales of one listing', () => {
  it('does not sell what another sale took a moment ago', async () => {
    const a = await farmer('Oversold');
    const lot = await lotOf(a.farmer.id, 6);
    const bid = await placeBid({ buyerId: (await testBuyer()).id, lotId: lot.id, units: 4, pricePerUnit: 50000 });
    await withTrigger('after insert on f2m.contracts', `update f2m.lots set remaining_kg = remaining_kg - 200 where id = new.lot_id`, async () => {
      await expect(acceptOfferThread(bid.id, 'farmer', a.farmer.id)).rejects.toMatchObject({ code: 'NOT_ENOUGH_LEFT' });
    });
    expect((await getLot(lot.id)).remainingKg).toBe(300);
    expect(await db.select().from(schema.contracts).where(eq(schema.contracts.lotId, lot.id))).toHaveLength(0);
  });
});

describe('what a representative cannot do', () => {
  async function memberAndGroup() {
    const rep = await farmer('Limits Rep');
    const person = await farmer('Limits Person');
    const group = await createGroup(rep.farmer.id, { name: 'Limit Group', kind: 'agent' });
    return { rep, person, group };
  }

  it('text one number again and again, or any number without end', async () => {
    const { rep, person, group } = await memberAndGroup();
    const row = await inviteMember(group.id, rep.farmer.id, person.farmer.phone);
    await removeMember(group.id, rep.farmer.id, row.id);
    await expect(inviteMember(group.id, rep.farmer.id, person.farmer.phone)).rejects.toMatchObject({ code: 'ASKED_RECENTLY' });
    // A new group with a new name is the same person asking.
    await closeGroup(group.id, rep.farmer.id);
    const renamed = await createGroup(rep.farmer.id, { name: 'Another Name', kind: 'agent' });
    await expect(inviteMember(renamed.id, rep.farmer.id, person.farmer.phone)).rejects.toMatchObject({ code: 'ASKED_RECENTLY' });
    expect(await textsTo(person.farmer.phone, 'sms.groupInvite')).toHaveLength(1);

    for (let i = 0; i < 29; i += 1) await inviteMember(renamed.id, rep.farmer.id, (await farmer(`Crowd ${i}`)).farmer.phone);
    const one = await farmer('One Too Many');
    await expect(inviteMember(renamed.id, rep.farmer.id, one.farmer.phone)).rejects.toMatchObject({ code: 'TOO_MANY_INVITES' });
  });

  it('put forward a listing that has lapsed or left the market', async () => {
    const { rep, person, group } = await memberAndGroup();
    await inviteMember(group.id, rep.farmer.id, person.farmer.phone);
    await dial(person.farmer.phone, ['9', '1', '1']);
    const lot = await lotOf(person.farmer.id, 6);
    const demand = await combinedRequest(500, 500);
    const ask = () => putForward(group.id, rep.farmer.id, demand.id, { lotId: lot.id, units: 6 });
    await db.update(schema.lots).set({ expiresAt: Date.now() - 1000 }).where(eq(schema.lots.id, lot.id));
    await expect(ask()).rejects.toMatchObject({ code: 'LOT_CLOSED' });
    await db.update(schema.lots).set({ expiresAt: null, status: 'withdrawn' }).where(eq(schema.lots.id, lot.id));
    await expect(ask()).rejects.toMatchObject({ code: 'LOT_CLOSED' });
  });

  it('keep the group’s name on the ask of a member who is leaving', async () => {
    // The member leaves at each point of the putting-forward in turn.
    for (let after = 1; after <= 8; after += 1) {
      const { rep, person, group } = await memberAndGroup();
      await inviteMember(group.id, rep.farmer.id, person.farmer.phone);
      await dial(person.farmer.phone, ['9', '1', '1']);
      const lot = await lotOf(person.farmer.id, 1);
      const demand = await combinedRequest(50, 50);
      await Promise.all([
        putForward(group.id, rep.farmer.id, demand.id, { lotId: lot.id, units: 1 }).catch(() => {}),
        (async () => {
          for (let i = 0; i < after; i += 1) await db.execute(sql`select 1`);
          await leaveGroup(group.id, person.farmer.id);
        })(),
      ]);
      expect((await offerFor(demand.id, lot.id)).organisationId).toBeNull();
    }
  });

  it('and the data copy shows every invitation and every group run', async () => {
    const { rep, person, group } = await memberAndGroup();
    await inviteMember(group.id, rep.farmer.id, person.farmer.phone);
    await dial(person.farmer.phone, ['9', '1', '2']);
    await closeGroup(group.id, rep.farmer.id);
    const theirs = await exportData({ kind: 'farmer', id: person.farmer.id });
    expect(theirs.groups).toEqual([expect.objectContaining({ name: 'Limit Group', role: 'member', status: 'declined' })]);
    const reps = await exportData({ kind: 'farmer', id: rep.farmer.id });
    expect(reps.groups).toEqual([expect.objectContaining({ name: 'Limit Group', role: 'representative', status: 'closed' })]);
  });
});
