import {
  acquireLease,
  appendLotEvent,
  AtNotifyProvider,
  config,
  createDemand,
  db,
  DomainError,
  eachOnItsOwn,
  getTrace,
  payAdvance,
  paymentClaim,
  recoverStuckFunding,
  retryFarmerPayouts,
  queueSms,
  sendPendingNotifications,
  setNotifyProvider,
  unlessTaken,
  type NotifyProvider,
  listVoiceCallsForPhone,
  expireStaleVoiceCalls,
  finishVoiceCall,
  markCallInProgress,
  ManualPaymentProvider,
  MockPaymentProvider,
  placePendingVoiceCalls,
  queueVoiceCall,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  releaseLease,
  schema,
  setPaymentProvider,
  setVoiceProvider,
  withLease,
  type InitiateCallParams,
  type VoiceProvider,
} from '@ftm/core';
import { acceptFor, openOfferFor, testBuyer } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { sweepTick } from './jobs/sweep';

/**
 * What a real deployment does that the simulator never did: several servers at
 * once, and a carrier that speaks its own wire format rather than ours.
 */
const DAY = 24 * 60 * 60 * 1000;
let app: FastifyInstance;

beforeAll(async () => {
  setPaymentProvider(new MockPaymentProvider(0));
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  setPaymentProvider(null);
  setVoiceProvider(null);
  await app.close();
});

async function isolateYamLane(): Promise<void> {
  const yam = (await db.select().from(schema.commodities)).find((c) => c.code === 'YAM')!;
  (await db.update(schema.demands)
        .set({ status: 'cancelled' })
        .where(and(eq(schema.demands.commodityId, yam.id), inArray(schema.demands.status, ['open', 'partially_matched']))));
  (await db.update(schema.lots)
        .set({ status: 'withdrawn' })
        .where(and(eq(schema.lots.commodityId, yam.id), eq(schema.lots.status, 'registered'))));
}

/** A farmer with a bid waiting on her, and so a 'bid' call queued to her phone. */
async function openBid(phone: string) {
  await isolateYamLane();
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone, name: `Deploy ${phone.slice(-4)}`, regionCode: 'NORTHERN' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
  await createDemand({
        buyerId: buyer.id,
        commodityCode: 'YAM',
        quantityKg: 500,
        minBand: 'B',
        basePricePerKg: 400,
        windowStart: Date.now(),
        windowEnd: Date.now() + 7 * DAY,
        regionCode: 'GREATER_ACCRA',
      });
  return { farmer, lot, offer: (await openOfferFor(farmer.id))! };
}

/** A gateway that, like Africa's Talking, answers "queued" with its own session id. */
class GatewayVoice implements VoiceProvider {
  readonly name = 'at' as const;
  readonly placed: InitiateCallParams[] = [];
  async initiateCall(p: InitiateCallParams) {
    this.placed.push(p);
    return { status: 'queued' as const, providerRef: `ATVid_${p.callId}` };
  }
}

const post = (url: string, fields: Record<string, string>) =>
  app.inject({ method: 'POST', url, payload: new URLSearchParams(fields).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });

describe('one sweep at a time, however many servers', () => {
  it('a lease is held by one asker until it is released or runs out', async () => {
    const first = await acquireLease('lease.test', 60_000);
    expect(first).not.toBeNull();
    expect(await acquireLease('lease.test', 60_000)).toBeNull();

    await releaseLease('lease.test', first!);
    const second = await acquireLease('lease.test', 60_000);
    expect(second).not.toBeNull();

    // Someone else's old token cannot release the new holder's lease.
    await releaseLease('lease.test', first!);
    expect(await acquireLease('lease.test', 60_000)).toBeNull();

    // A holder that died: the lease runs out by itself.
    expect(await acquireLease('lease.test', 60_000, Date.now() + 61_000)).not.toBeNull();
  });

  it('withLease skips the work while another holds it, and frees it afterwards', async () => {
    let ran = 0;
    const inner = await withLease('lease.test2', 60_000, async () => {
      ran += 1;
      return withLease('lease.test2', 60_000, async () => {
        ran += 1;
      });
    });
    expect(inner).toEqual({ ran: true, value: { ran: false } });
    expect(ran).toBe(1);
    expect((await withLease('lease.test2', 60_000, async () => 'again')).ran).toBe(true);
  });

  it('the fast lane skips its turn while a sweep is going', async () => {
    const [slow, fast] = await Promise.all([sweepTick('slow'), sweepTick('fast')]);
    expect(slow.ran).toBe(true);
    expect(fast.ran).toBe(false);
    // And the next tick is free to run.
    expect((await sweepTick('fast')).ran).toBe(true);
  });

  it('the slow lane waits for a sweep that got there first, rather than losing its minute', async () => {
    // The two schedules share a beat: if the fast lane wins the minute mark once it wins it
    // every minute, and a slow lane that skipped would never expire an offer again.
    const held = (await acquireLease('lease.sweep', 60_000))!;
    const before = Date.now();
    const slow = sweepTick('slow');
    setTimeout(() => void releaseLease('lease.sweep', held), 300);

    const tick = await slow;
    expect(tick.ran).toBe(true);
    expect(tick.ran && tick.lane).toBe('slow');
    const mark = (await db.select().from(schema.settings).where(eq(schema.settings.key, 'sweep.slow.last')))[0];
    expect(Number(mark!.value)).toBeGreaterThanOrEqual(before); // what the diagnostics read
  });
});

describe('a message goes out once', () => {
  /** A carrier that takes a moment, long enough for a second pass to start. */
  class SlowCarrier implements NotifyProvider {
    readonly name = 'mock' as const;
    readonly sent: string[] = [];
    async send(_phone: string, message: string): Promise<void> {
      await new Promise((r) => setTimeout(r, 30));
      this.sent.push(message);
    }
  }
  afterEach(() => setNotifyProvider(null));

  it('two passes at once do not both send the same SMS', async () => {
    (await db.update(schema.notifications).set({ status: 'sent' }).where(eq(schema.notifications.status, 'pending')));
    const carrier = new SlowCarrier();
    setNotifyProvider(carrier);
    for (const n of [1, 2, 3]) await queueSms({ phone: '+233207790409', locale: 'en', templateKey: 'sms.paid', params: { amount: `GHS ${n}.00` } });

    const delivered = await Promise.all([sendPendingNotifications(), sendPendingNotifications()]);

    expect(delivered[0]! + delivered[1]!).toBe(3);
    expect(carrier.sent).toHaveLength(3);
    expect(new Set(carrier.sent).size).toBe(3);
  });

  it('a message claimed by a server that died goes back in the queue, but not while it may still be sending', async () => {
    (await db.update(schema.notifications).set({ status: 'sent' }).where(eq(schema.notifications.status, 'pending')));
    const carrier = new SlowCarrier();
    setNotifyProvider(carrier);
    const fresh = await queueSms({ phone: '+233207790410', locale: 'en', templateKey: 'sms.paid', params: { amount: 'GHS 5.00' } });
    const stuck = await queueSms({ phone: '+233207790410', locale: 'en', templateKey: 'sms.paid', params: { amount: 'GHS 6.00' } });
    (await db.update(schema.notifications).set({ status: 'sending', sentAt: Date.now() - 1000 }).where(eq(schema.notifications.id, fresh.id)));
    (await db.update(schema.notifications).set({ status: 'sending', sentAt: Date.now() - 11 * 60_000 }).where(eq(schema.notifications.id, stuck.id)));

    expect(await sendPendingNotifications()).toBe(1);

    expect(carrier.sent).toEqual([stuck.message]);
    const rows = await db.select().from(schema.notifications).where(inArray(schema.notifications.id, [fresh.id, stuck.id]));
    expect(rows.find((r) => r.id === fresh.id)!.status).toBe('sending');
    expect(rows.find((r) => r.id === stuck.id)!.status).toBe('sent');
  });
});

describe('one item that someone else already handled', () => {
  it('is skipped only when it really was taken; any other refusal is still a failure', async () => {
    expect(await unlessTaken(async () => 'done')).toBe('done');
    for (const code of ['STATE_CHANGED', 'CLAIM_ANSWERED', 'CLAIM_RESOLVED', 'PAYMENT_TAKEN']) {
      expect(
        await unlessTaken(async () => {
          throw new DomainError('someone got there first', code, 409);
        }),
      ).toBeUndefined();
    }
    // A 409 that is not a lost race: a fee collected for a job that was cancelled, say.
    await expect(
      unlessTaken(async () => {
        throw new DomainError('Cannot move job from CANCELLED to FUNDS_HELD', 'INVALID_TRANSITION', 409);
      }),
    ).rejects.toThrow('Cannot move job');
    await expect(
      unlessTaken(async () => {
        throw new Error('connection lost');
      }),
    ).rejects.toThrow('connection lost');
  });

  it('a loop works every item, skips the taken ones, and still reports a real failure at the end', async () => {
    const items = eachOnItsOwn();
    const worked: number[] = [];
    for (const n of [1, 2, 3, 4]) {
      await items.run(async () => {
        if (n === 2) throw new DomainError('taken', 'STATE_CHANGED', 409);
        if (n === 3) throw new Error('item 3 broke');
        worked.push(n);
      });
    }
    expect(worked).toEqual([1, 4]);
    expect(() => items.done()).toThrow('item 3 broke');

    const clean = eachOnItsOwn();
    await clean.run(async () => {
      throw new DomainError('taken', 'PAYMENT_TAKEN', 409);
    });
    expect(() => clean.done()).not.toThrow();
  });
});

describe('an item that moved while the sweep was working', () => {
  it('excuses a refusal, but never a breakage: the move may be the call\'s own first half', async () => {
    const moved = { stillDue: async () => false };

    // Refused because the buyer confirmed receipt a moment before the sweep reached it.
    const raced = eachOnItsOwn();
    await raced.run(async () => {
      throw new DomainError('This order is not waiting for your receipt', 'INVALID_STATE', 409);
    }, moved);
    expect(() => raced.done()).not.toThrow();

    // Received, then paying the driver broke: the order has moved, and the failure must still be seen.
    const broke = eachOnItsOwn();
    await broke.run(async () => {
      throw new Error('payment provider unreachable');
    }, moved);
    expect(() => broke.done()).toThrow('payment provider unreachable');

    // A refusal on an item that has NOT moved is a real inconsistency.
    const stuck = eachOnItsOwn();
    await stuck.run(async () => {
      throw new DomainError('Cannot move job from CANCELLED to FUNDS_HELD', 'INVALID_TRANSITION', 409);
    }, { stillDue: async () => true });
    expect(() => stuck.done()).toThrow('Cannot move job');
  });
});

describe('a payment and its ledger lines land together', () => {
  it('a payout whose ledger posting fails stays pending, and posts once when retried', async () => {
    const { farmer } = await openBid('+233207790411');
    const contract = await acceptFor(farmer.id);
    await pollPaymentsOnce(); // the hold lands: FUNDS_HELD
    const provider = new MockPaymentProvider(0);
    setPaymentProvider(provider);
    const payment = (await db
      .insert(schema.payments)
      .values({ contractId: contract.id, direction: 'disbursement', kind: 'advance', provider: 'mock', providerRef: crypto.randomUUID(), amount: 60000, currency: 'GHS', counterpartyMsisdn: farmer.momoMsisdn, status: 'pending' })
      .returning())[0]!;
    const paidLines = async () =>
      (await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.contractId, contract.id))).filter((l) => l.memoKey === 'ledger.advance');

    // Settled by another server first: this one's whole transaction is undone, lines and all.
    const taken = paymentClaim(payment.id, 'successful', null);
    await expect(
      db.transaction(async (tx) => {
        await paymentClaim(payment.id, 'successful', null)(tx);
        await taken(tx); // the second claim of the same payment
      }),
    ).rejects.toThrow('already been settled');
    expect((await db.select().from(schema.payments).where(eq(schema.payments.id, payment.id)))[0]!.status).toBe('pending');
    expect(await paidLines()).toHaveLength(0);

    // The ordinary path: two polls at once post the advance exactly once.
    await Promise.all([pollPaymentsOnce(), pollPaymentsOnce()]);
    expect((await db.select().from(schema.payments).where(eq(schema.payments.id, payment.id)))[0]!.status).toBe('successful');
    expect(await paidLines()).toHaveLength(2); // one journal: a debit and a credit
    setPaymentProvider(new MockPaymentProvider(0));
  });
});

describe('money and history under two servers', () => {
  it('a payment settled by two polls at once reaches the ledger once', async () => {
    const { farmer } = await openBid('+233207790401');
    const contract = await acceptFor(farmer.id);

    await Promise.all([pollPaymentsOnce(), pollPaymentsOnce()]);

    const held = (await db.select().from(schema.contracts).where(eq(schema.contracts.id, contract.id)))[0]!;
    expect(held.state).toBe('FUNDS_HELD');
    const holdLines = (await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.contractId, contract.id))).filter((l) => l.memoKey === 'ledger.hold');
    expect(holdLines).toHaveLength(2); // one journal: a debit and a credit
    const funded = (await db.select().from(schema.notifications).where(eq(schema.notifications.contractId, contract.id))).filter((n) => n.templateKey === 'sms.funded');
    expect(funded).toHaveLength(1);
  });

  it('events for one lot written at the same moment each get their own number', async () => {
    const { lot } = await openBid('+233207790402');
    const before = (await getTrace(lot.id)).length;

    await Promise.all(
      Array.from({ length: 6 }, (_, i) => appendLotEvent(db, { lotId: lot.id, type: 'LOT_UPDATED', actorType: 'system', payload: { i } })),
    );

    const seqs = (await getTrace(lot.id)).map((e) => e.seq);
    expect(seqs).toHaveLength(before + 6);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
  });
});

describe("a real gateway's voice callbacks", () => {
  it('finds the call F2M placed by the gateway session id, though the callback carries no call id', async () => {
    const gateway = new GatewayVoice();
    setVoiceProvider(gateway);
    const phone = '+233207790403';
    const { farmer } = await openBid(phone);
    await placePendingVoiceCalls();
    const call = (await listVoiceCallsForPhone(farmer.phone))[0]!;
    expect(call.status).toBe('placing');
    expect(call.providerRef).toBe(`ATVid_${call.id}`);

    // The first POST goes to the number's one dashboard URL: no ?callId=, the gateway's own fields.
    const res = await post('/voice/answer', { sessionId: `ATVid_${call.id}`, isActive: '1', direction: 'Outbound', callerNumber: '+233302000000', destinationNumber: phone });
    expect(res.headers['content-type']).toContain('application/xml');
    expect(res.body).toContain('<GetDigits');
    expect(res.body).toContain('Press 1 to accept'); // the bid she was called about, not the listing line's menu
    expect(res.body).toContain(`callId=${call.id}`); // every later answer carries our id

    const calls = await listVoiceCallsForPhone(farmer.phone);
    expect(calls).toHaveLength(1); // no stray "she called the line" row
    expect(calls[0]!.status).toBe('in_progress');
  });

  it('finds it by the number being rung when the answer beats the gateway session id', async () => {
    setVoiceProvider(new GatewayVoice());
    const phone = '+233207790404';
    const { farmer } = await openBid(phone);
    await placePendingVoiceCalls();
    const call = (await listVoiceCallsForPhone(farmer.phone))[0]!;
    (await db.update(schema.voiceCalls).set({ providerRef: null }).where(eq(schema.voiceCalls.id, call.id)));

    const res = await post('/voice/answer', { sessionId: 'ATVid_unknown', isActive: '1', direction: 'Outbound', callerNumber: '+233302000000', destinationNumber: phone });
    expect(res.body).toContain('Press 1 to accept');
    expect((await listVoiceCallsForPhone(farmer.phone))[0]!.status).toBe('in_progress');
  });

  it('a farmer ringing the listing line is still an inbound call, even with a call to her waiting', async () => {
    setVoiceProvider(new GatewayVoice());
    const phone = '+233207790405';
    const { farmer } = await openBid(phone);
    await placePendingVoiceCalls();

    const res = await post('/voice/answer', { sessionId: 'ATVid_inbound_1', isActive: '1', direction: 'Inbound', callerNumber: phone, destinationNumber: '+233302000000' });
    expect(res.body).not.toContain('Press 1 to accept');
    const calls = await listVoiceCallsForPhone(farmer.phone);
    expect(calls.map((c) => c.flow).sort()).toEqual(['bid', 'line']);
    expect(calls.find((c) => c.flow === 'bid')!.status).toBe('placing');
  });

  it('closes the call on the gateway\'s "call ended" notice instead of prompting again', async () => {
    setVoiceProvider(new GatewayVoice());
    const phone = '+233207790406';
    const { farmer } = await openBid(phone);
    await placePendingVoiceCalls();
    const call = (await listVoiceCallsForPhone(farmer.phone))[0]!;
    const sessionId = `ATVid_${call.id}`;
    await post('/voice/answer', { sessionId, isActive: '1', direction: 'Outbound', destinationNumber: phone });

    const ended = await post('/voice/answer', { sessionId, isActive: '0', direction: 'Outbound', destinationNumber: phone, durationInSeconds: '14' });
    expect(ended.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    const calls = await listVoiceCallsForPhone(farmer.phone);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.status).toBe('completed');
    expect(JSON.parse(calls[0]!.outcome!)).toMatchObject({ result: 'hung_up' });
  });

  it('an unanswered call reported on the events URL goes back for its second try', async () => {
    setVoiceProvider(new GatewayVoice());
    const phone = '+233207790407';
    const { farmer } = await openBid(phone);
    await placePendingVoiceCalls();
    const call = (await listVoiceCallsForPhone(farmer.phone))[0]!;

    await post('/voice/events', { sessionId: `ATVid_${call.id}`, isActive: '0', callSessionState: 'Completed' });
    expect((await listVoiceCallsForPhone(farmer.phone))[0]!.status).toBe('pending');

    await placePendingVoiceCalls(); // the second and last attempt
    await post('/voice/events', { sessionId: `ATVid_${call.id}`, isActive: '0' });
    const done = (await listVoiceCallsForPhone(farmer.phone))[0]!;
    expect(done.status).toBe('no_answer');
    expect(done.attempts).toBe(2);
  });
});

describe('a call is placed once', () => {
  it('two taps on "call the farmer" landing together queue one call, not two', async () => {
    const phone = '+233207790408';
    const input = { phone, locale: 'en', flow: 'bridge' as const };
    const [a, b] = await Promise.all([queueVoiceCall(input), queueVoiceCall(input)]);
    expect(a.id).toBe(b.id);
    expect(await listVoiceCallsForPhone(phone)).toHaveLength(1);
  });

  it('a call answered just as the sweep gives up on its ring is not rung a second time', async () => {
    const gateway = new GatewayVoice();
    setVoiceProvider(gateway);
    const phone = '+233207790409';
    const call = await queueVoiceCall({ phone, locale: 'en', flow: 'bridge' });
    await placePendingVoiceCalls();
    // It rang long enough for the sweep to count it unanswered...
    const longAgo = Date.now() - config.VOICE_ANSWER_TIMEOUT_MS - 60_000;
    (await db.update(schema.voiceCalls).set({ lastAttemptAt: longAgo, updatedAt: longAgo }).where(eq(schema.voiceCalls.id, call.id)));
    // ...and the farmer picks up while that sweep is working.
    await Promise.all([expireStaleVoiceCalls(), markCallInProgress(call.id, 'ATVid_late_answer')]);

    expect((await listVoiceCallsForPhone(phone))[0]!.status).toBe('in_progress');
    const before = gateway.placed.length;
    await placePendingVoiceCalls();
    expect(gateway.placed.length).toBe(before); // she is on the line: nobody dials her again
  });

  it('a last try answered as the sweep gives up stays a live call, and a finished call is not finished again', async () => {
    setVoiceProvider(new GatewayVoice());
    const phone = '+233207790410';
    const call = await queueVoiceCall({ phone, locale: 'en', flow: 'bridge' });
    await placePendingVoiceCalls();
    const longAgo = Date.now() - config.VOICE_ANSWER_TIMEOUT_MS - 60_000;
    (await db.update(schema.voiceCalls).set({ attempts: 2, lastAttemptAt: longAgo, updatedAt: longAgo }).where(eq(schema.voiceCalls.id, call.id)));
    await Promise.all([expireStaleVoiceCalls(), markCallInProgress(call.id, 'ATVid_last_try')]);
    expect((await listVoiceCallsForPhone(phone))[0]!.status).toBe('in_progress'); // not "no answer" while she is talking

    // The call ends with what she chose; a late second notice does not overwrite it.
    await finishVoiceCall(call.id, 'completed', { digits: '1' });
    await finishVoiceCall(call.id, 'no_answer');
    const done = (await listVoiceCallsForPhone(phone))[0]!;
    expect(done.status).toBe('completed');
    expect(JSON.parse(done.outcome!)).toEqual({ digits: '1' });
  });
});

describe("Africa's Talking SMS", () => {
  const original = { sender: config.AT_SENDER_ID, username: config.AT_USERNAME, key: config.AT_API_KEY };
  afterEach(() => {
    config.AT_SENDER_ID = original.sender;
    config.AT_USERNAME = original.username;
    config.AT_API_KEY = original.key;
  });

  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const recipient = (fields: Record<string, unknown>) => ({ SMSMessageData: { Message: 'Sent to 1/1', Recipients: [{ number: '+233207790408', ...fields }] } });

  it('sends the approved sender ID, to the live host, and takes "sent" as delivered', async () => {
    config.AT_USERNAME = 'f2mlive';
    config.AT_API_KEY = 'atsk_test';
    config.AT_SENDER_ID = 'F2M';
    const seen: Array<{ url: string; body: URLSearchParams }> = [];
    const provider = new AtNotifyProvider({
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), body: new URLSearchParams(String(init?.body)) });
        return answer(201, recipient({ statusCode: 101, status: 'Sent' }));
      }) as typeof fetch,
    });

    await provider.send('+233207790408', 'Your yam has an offer.');

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('https://api.africastalking.com/version1/messaging');
    expect(seen[0]!.body.get('from')).toBe('F2M');
    expect(seen[0]!.body.get('to')).toBe('+233207790408');
  });

  it('a refusal is a failure even inside a 201: a bad sender ID, or nobody reached', async () => {
    config.AT_API_KEY = 'atsk_test';
    const refusing = (body: unknown) => new AtNotifyProvider({ fetchImpl: (async () => answer(201, body)) as typeof fetch });

    await expect(refusing(recipient({ statusCode: 402, status: 'InvalidSenderId' })).send('+233207790408', 'x')).rejects.toThrow(/InvalidSenderId/);
    await expect(refusing({ SMSMessageData: { Message: 'InvalidSenderId', Recipients: [] } }).send('+233207790408', 'x')).rejects.toThrow(/reached nobody: InvalidSenderId/);
  });

  it('asks a busy gateway once more, and no more than once', async () => {
    config.AT_API_KEY = 'atsk_test';
    let calls = 0;
    const flaky = new AtNotifyProvider({
      retryDelayMs: 1,
      fetchImpl: (async () => (++calls === 1 ? answer(503, {}) : answer(201, recipient({ statusCode: 101, status: 'Success' })))) as typeof fetch,
    });
    await flaky.send('+233207790408', 'x');
    expect(calls).toBe(2);

    calls = 0;
    const down = new AtNotifyProvider({ retryDelayMs: 1, fetchImpl: (async () => (calls++, answer(503, {}))) as typeof fetch });
    await expect(down.send('+233207790408', 'x')).rejects.toThrow(/503/);
    expect(calls).toBe(2);
  });
});

describe('answers the browser already has', () => {
  it('an unchanged list goes out as a bare 304', async () => {
    const first = await app.inject({ method: 'GET', url: '/api/registries' });
    expect(first.statusCode).toBe(200);
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^W\/"/);
    expect(first.headers['cache-control']).toBe('private, no-cache');

    const again = await app.inject({ method: 'GET', url: '/api/registries', headers: { 'if-none-match': etag } });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe('');

    const other = await app.inject({ method: 'GET', url: '/api/registries', headers: { 'if-none-match': 'W/"something-else"' } });
    expect(other.statusCode).toBe(200);
    expect(other.json().commodities.length).toBeGreaterThan(0);
  });

  it('leaves a route\'s own caching rule alone, and never marks the health check', async () => {
    const i18n = await app.inject({ method: 'GET', url: '/api/i18n/web/en' });
    expect(i18n.headers['cache-control']).toBe('public, max-age=300');
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.headers.etag).toBeUndefined();
  });
});

describe('the farmer is never paid more than the order is worth', () => {
  /** An order with its hold landed, moved straight to the given state for a payout test. */
  async function fundedOrder(phone: string, state: 'GRADED' | 'RECEIVED') {
    const { farmer } = await openBid(phone);
    const contract = await acceptFor(farmer.id);
    await pollPaymentsOnce(); // FUNDS_HELD
    (await db.update(schema.contracts)
      .set({ state, finalGrade: 'A', finalAmount: contract.agreedTotal, gradedAt: Date.now(), ...(state === 'RECEIVED' ? { receivedAt: Date.now() } : {}) })
      .where(eq(schema.contracts.id, contract.id)));
    return { farmer, contract };
  }
  const payouts = async (contractId: string) =>
    (await db.select().from(schema.payments).where(eq(schema.payments.contractId, contractId))).filter((p) => p.direction === 'disbursement');
  const payout = (contractId: string, msisdn: string, kind: 'advance' | 'balance', status: 'failed' | 'successful', amount: number) =>
    db.insert(schema.payments).values({ contractId, direction: 'disbursement', kind, provider: 'mock', providerRef: crypto.randomUUID(), amount, currency: 'GHS', counterpartyMsisdn: msisdn, status });

  it('an advance that kept failing is not sent again once the balance carried the whole total', async () => {
    const { farmer, contract } = await fundedOrder('+233207790412', 'RECEIVED');
    const total = contract.agreedTotal!;
    await payout(contract.id, farmer.momoMsisdn, 'advance', 'failed', Math.round(total * 0.3));
    await payout(contract.id, farmer.momoMsisdn, 'balance', 'successful', total); // receipt paid everything

    await retryFarmerPayouts();

    const rows = await payouts(contract.id);
    expect(rows).toHaveLength(2); // nothing new: no second helping of the advance
    expect(rows.filter((p) => p.status !== 'failed').reduce((sum, p) => sum + p.amount, 0)).toBe(total);
  });

  it('a deduction agreed for the buyer is never paid out to the farmer', async () => {
    const { farmer, contract } = await fundedOrder('+233207790417', 'RECEIVED');
    const total = contract.agreedTotal!;
    await payout(contract.id, farmer.momoMsisdn, 'advance', 'successful', Math.round(total * 0.3));
    // The claim settled with a deduction; a balance payout for the rest then failed.
    (await db.update(schema.contracts).set({ deductionAmount: 20000 }).where(eq(schema.contracts.id, contract.id)));
    await payout(contract.id, farmer.momoMsisdn, 'balance', 'failed', total - Math.round(total * 0.3) - 20000);

    await retryFarmerPayouts();

    const live = (await payouts(contract.id)).filter((p) => p.status !== 'failed');
    expect(live.reduce((sum, p) => sum + p.amount, 0)).toBe(total - 20000);
  });

  it('two servers sending the advance at the same moment send one', async () => {
    const { contract } = await fundedOrder('+233207790413', 'GRADED');

    const sent = await Promise.all([payAdvance(contract.id), payAdvance(contract.id)]);

    expect(sent.filter(Boolean)).toHaveLength(1);
    const advances = (await payouts(contract.id)).filter((p) => p.kind === 'advance');
    expect(advances).toHaveLength(1);
    expect(advances[0]!.amount).toBe(Math.round(contract.agreedTotal! * 0.3));
  });

  it('after a switch to manual payments, an order the mock rail funded gets no real payout', async () => {
    const { contract } = await fundedOrder('+233207790499', 'GRADED'); // held by the mock rail
    setPaymentProvider(new ManualPaymentProvider());
    try {
      expect(await payAdvance(contract.id)).toBeNull();
    } finally {
      setPaymentProvider(null);
    }
    expect(await payouts(contract.id)).toHaveLength(0);
  });
});

describe('funding left with nothing in flight', () => {
  it('is picked up again by the sweep, but not while its failure may still be being handled', async () => {
    const { farmer } = await openBid('+233207790414');
    const contract = await acceptFor(farmer.id);
    const holds = async () =>
      (await db.select().from(schema.payments).where(eq(schema.payments.contractId, contract.id))).filter((p) => p.direction === 'collection');
    const first = (await holds())[0]!;

    // The hold failed, and the server that saw it stopped before trying again.
    (await db.update(schema.payments).set({ status: 'failed', updatedAt: Date.now() }).where(eq(schema.payments.id, first.id)));
    expect(await recoverStuckFunding()).toBe(0); // only just failed: left alone
    expect(await holds()).toHaveLength(1);

    (await db.update(schema.payments).set({ updatedAt: Date.now() - 3 * 60_000 }).where(eq(schema.payments.id, first.id)));
    expect(await recoverStuckFunding()).toBe(1);

    const after = await holds();
    expect(after).toHaveLength(2);
    expect(after.filter((p) => p.status === 'pending')).toHaveLength(1); // the one retry is on its way
    const order = (await db.select().from(schema.contracts).where(eq(schema.contracts.id, contract.id)))[0]!;
    expect(order.state).toBe('ACCEPTED');
    expect(order.fundingAttempts).toBe(1);

    // With a hold on its way again there is nothing to recover.
    expect(await recoverStuckFunding()).toBe(0);
  });

  it('a failure already counted is counted once: the retry the buyer is owed is started, not spent', async () => {
    const { farmer } = await openBid('+233207790415');
    const contract = await acceptFor(farmer.id);
    const holds = async () =>
      (await db.select().from(schema.payments).where(eq(schema.payments.contractId, contract.id))).filter((p) => p.direction === 'collection');
    // The first hold failed and the attempt was recorded; the server stopped before starting the retry.
    (await db.update(schema.payments).set({ status: 'failed', updatedAt: Date.now() - 3 * 60_000 }).where(eq(schema.payments.id, (await holds())[0]!.id)));
    (await db.update(schema.contracts).set({ fundingAttempts: 1, state: 'FUNDING_FAILED' }).where(eq(schema.contracts.id, contract.id)));

    expect(await recoverStuckFunding()).toBe(1);

    const order = (await db.select().from(schema.contracts).where(eq(schema.contracts.id, contract.id)))[0]!;
    expect(order.state).toBe('ACCEPTED'); // not cancelled
    expect(order.fundingAttempts).toBe(1); // not counted again
    expect((await holds()).filter((p) => p.status === 'pending')).toHaveLength(1); // the retry is on its way
  });

  it('with both attempts truly used and the cancel never done, the order is cancelled', async () => {
    const { farmer } = await openBid('+233207790416');
    const contract = await acceptFor(farmer.id);
    const first = (await db.select().from(schema.payments).where(eq(schema.payments.contractId, contract.id)))[0]!;
    const old = Date.now() - 3 * 60_000;
    (await db.update(schema.payments).set({ status: 'failed', updatedAt: old }).where(eq(schema.payments.id, first.id)));
    (await db.insert(schema.payments).values({ contractId: contract.id, direction: 'collection', provider: 'mock', providerRef: crypto.randomUUID(), amount: first.amount, currency: 'GHS', counterpartyMsisdn: first.counterpartyMsisdn, status: 'failed', updatedAt: old }));
    (await db.update(schema.contracts).set({ fundingAttempts: 2, state: 'FUNDING_FAILED' }).where(eq(schema.contracts.id, contract.id)));

    expect(await recoverStuckFunding()).toBe(1);

    expect((await db.select().from(schema.contracts).where(eq(schema.contracts.id, contract.id)))[0]!.state).toBe('CANCELLED');
  });
});
