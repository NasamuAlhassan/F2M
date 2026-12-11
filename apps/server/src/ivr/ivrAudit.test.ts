import {
  createDemand,
  db,
  listVoiceCallsForPhone,
  MockPaymentProvider,
  placePendingVoiceCalls,
  registerFarmer,
  registerLot,
  schema,
  setPaymentProvider,
  t,
} from '@ftm/core';
import { openOfferFor, testBuyer } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../buildServer';
import { handleUssdRequest } from '../ussd/index';

/** Bugs found auditing the voice calls: each test is a farmer's call that went wrong. */

const DAY = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let seq = 0;
const nextPhone = () => `+2332074970${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  setPaymentProvider(new MockPaymentProvider(0));
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  setPaymentProvider(null);
  await app.close();
});

const said = (xml: string) => [...xml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((m) => m[1]).join(' ').replaceAll('&amp;', '&');

class Call {
  xml = '';
  private readonly sessionId = `a-${Math.random().toString(36).slice(2)}`;
  constructor(private readonly phone: string) {}

  private async post(url: string, fields: Record<string, string>) {
    const u = new URL(url, 'http://localhost:3000');
    const res = await app.inject({
      method: 'POST',
      url: u.pathname + u.search,
      payload: new URLSearchParams({ sessionId: this.sessionId, callerNumber: this.phone, isActive: '1', ...fields }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(res.statusCode).toBe(200);
    this.xml = res.body;
    return this;
  }

  answer(callId: string) {
    return this.post(`/voice/answer?callId=${callId}`, {});
  }

  private callback(kind: 'GetDigits' | 'Record'): string {
    const tag = new RegExp(`<${kind}[^>]*callbackUrl="([^"]+)"`).exec(this.xml) ?? /callbackUrl="([^"]+)"/.exec(this.xml);
    if (!tag) throw new Error(`no ${kind} in: ${this.xml}`);
    return tag[1]!.replaceAll('&amp;', '&');
  }

  press(digits: string) {
    return this.post(this.callback('GetDigits'), { dtmfDigits: digits });
  }

  say(transcript: string) {
    return this.post(this.callback('Record'), { transcript });
  }

  get text() {
    return said(this.xml);
  }

  get ended() {
    return !this.xml.includes('<GetDigits') && !this.xml.includes('<Record') && !this.xml.includes('<Redirect');
  }

  keyFor(label: string): string {
    const m = new RegExp(`Press (\\d) for ${label}\\.`).exec(this.text);
    if (!m) throw new Error(`no option ${label} in: ${this.text}`);
    return m[1]!;
  }
}

/** A farmer's yam and a buyer request that fits: the engine makes a bid waiting on her, and F2M rings her about it. */
async function bidCall(): Promise<Call> {
  const yam = (await db.select().from(schema.commodities)).find((c) => c.code === 'YAM')!;
  await db.update(schema.demands).set({ status: 'cancelled' }).where(and(eq(schema.demands.commodityId, yam.id), inArray(schema.demands.status, ['open', 'partially_matched'])));
  await db.update(schema.lots).set({ status: 'withdrawn' }).where(and(eq(schema.lots.commodityId, yam.id), eq(schema.lots.status, 'registered')));
  const phone = nextPhone();
  const farmer = await registerFarmer({ phone, name: 'Voice Audit', regionCode: 'NORTHERN' });
  await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
  await createDemand({
    buyerId: (await testBuyer()).id,
    commodityCode: 'YAM',
    quantityKg: 500,
    minBand: 'B',
    basePricePerKg: 400,
    windowStart: Date.now(),
    windowEnd: Date.now() + 7 * DAY,
    regionCode: 'GREATER_ACCRA',
  });
  expect(await openOfferFor(farmer.id)).toBeDefined();
  await placePendingVoiceCalls();
  const call = (await listVoiceCallsForPhone(phone)).find((c) => c.flow === 'bid')!;
  return new Call(phone).answer(call.id);
}

describe('a call that cannot go round for ever', () => {
  it('ends politely after three wrong keys in a row, where it used to repeat the menu without end', async () => {
    const call = await bidCall();
    await call.press('7');
    await call.press('8');
    expect(call.ended).toBe(false); // two slips are forgiven: the menu is said again
    expect(call.text).toContain('Press 1 to accept');
    await call.press('7');
    expect(call.ended).toBe(true);
    expect(call.text).toContain(t('en', 'voice.common.tooManyTries'));
  });

  it('starts the count again after a right answer', async () => {
    const call = await bidCall();
    await call.press('7');
    await call.press('7');
    await call.press('4'); // "hear the offer again" is an answer, not a slip
    await call.press('7');
    await call.press('7');
    expect(call.ended).toBe(false);
  });
});

describe('a way back', () => {
  it('takes a farmer who began a counter offer back to the offer itself on 0', async () => {
    const call = await bidCall();
    await call.press('3'); // counter
    await call.press('1100'); // GHS 1,100 each
    await call.press('0'); // keep the quantity
    expect(call.text).toContain('You will offer');
    await call.press('0'); // "or 0 to go back"
    expect(call.text).toContain('Press 1 to accept'); // the offer, where she can still accept or reject
  });

  it('never promises "0 to go back" on a listing question that has nowhere to go back to', async () => {
    const f = await registerFarmer({ phone: nextPhone(), name: 'Listing Audit', regionCode: 'NORTHERN', district: 'Tolon' });
    const sessionId = `u-${Math.random().toString(36).slice(2)}`;
    await handleUssdRequest({ sessionId, phoneNumber: f.phone, text: '' });
    await handleUssdRequest({ sessionId, phoneNumber: f.phone, text: '1' });
    await handleUssdRequest({ sessionId, phoneNumber: f.phone, text: '1*8' }); // Sell > 8: call me
    const queued = (await listVoiceCallsForPhone(f.phone, 5)).find((c) => c.flow === 'listing')!;
    const call = await new Call(f.phone).answer(queued.id);
    await call.say('I have 20 bags of maize, 300 cedis a bag.');
    if (call.text.includes('How do you measure')) await call.press(call.keyFor('100kg bag'));

    const back = 'or 0 to go back';
    expect(call.text).toContain('When was it harvested');
    expect(call.text).not.toContain(back);
    await call.press('2');
    expect(call.text).toContain('When is it ready');
    expect(call.text).not.toContain(back);
    await call.press('1');
    await call.press('1');
    await call.press('1'); // the two quality questions
    expect(call.text).toContain('Your produce is in');
    expect(call.text).not.toContain(back);
    await call.press('1');
    expect(call.text).toContain('Press 1 to publish it');
    expect(call.text).not.toContain(back);
  });
});
