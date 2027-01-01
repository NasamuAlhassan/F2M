import {
  acceptOfferThread,
  config,
  createDemand,
  db,
  getOffer,
  markInboxRead,
  offerOnRequest,
  rejectOffer,
  MockPaymentProvider,
  personName,
  pollPaymentsOnce,
  queueSms,
  registerDriver,
  registerFarmer,
  registerLot,
  schema,
  setPaymentProvider,
  suggestTransport,
} from '@ftm/core';
import { acceptFor, openOfferFor, testBuyer, testBuyerToken, testToken } from '@ftm/core/testing';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * Gaps the web kept running into: names that are not names, a button that came
 * back after every refresh, no inbox for people F2M reaches by SMS, a request
 * that could not be taken back, and a late payment the books never saw.
 */
const DAY = 24 * 60 * 60 * 1000;
let app: FastifyInstance;

beforeAll(async () => {
  setPaymentProvider(new MockPaymentProvider(0));
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  setPaymentProvider(null);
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

/** A farmer's yam and a buyer request that fits it: the engine's bid is waiting on her. */
async function openRequest(phone: string) {
  await isolateYamLane();
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone, name: 'Abena Owusu', regionCode: 'NORTHERN' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
  const demand = await createDemand({
        buyerId: buyer.id,
        commodityCode: 'YAM',
        quantityKg: 500,
        minBand: 'B',
        basePricePerKg: 400,
        windowStart: Date.now(),
        windowEnd: Date.now() + 7 * DAY,
        regionCode: 'GREATER_ACCRA',
      });
  return { buyer, farmer, lot, demand, offer: (await openOfferFor(farmer.id))! };
}

const ussd = (sessionId: string, phoneNumber: string, text: string) =>
  app.inject({ method: 'POST', url: '/ussd', payload: new URLSearchParams({ sessionId, phoneNumber, text }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
const as = (token: string) => ({ authorization: `Bearer ${token}` });

describe('a name is a name', () => {
  it('takes names in any script, tidied; refuses digits, a lone letter and symbols', () => {
    expect(personName('  Ama   Mensah ')).toBe('Ama Mensah');
    expect(personName("Kofi O'Brien-Asante Jr.")).toBe("Kofi O'Brien-Asante Jr.");
    expect(personName('Abɛna Ɔsei')).toBe('Abɛna Ɔsei');
    expect(personName('1')).toBeNull(); // a menu choice typed one step late
    expect(personName('0244123456')).toBeNull();
    expect(personName('Ama2')).toBeNull();
    expect(personName('A')).toBeNull();
    expect(personName('--')).toBeNull();
    expect(personName('x'.repeat(61))).toBeNull();
  });

  it('USSD registration asks again instead of saving a number as a name', async () => {
    const phone = '+233207791501';
    const session = 'name-check-1';
    expect((await ussd(session, phone, '')).body).toMatch(/^CON /);
    const asked = await ussd(session, phone, '1'); // register as a farmer
    expect(asked.body).toContain('Enter your full name');

    const refused = await ussd(session, phone, '1*1');
    expect(refused.body).toMatch(/^CON /);
    expect(refused.body).toContain('letters only');
    expect(refused.body).toContain('Enter your full name'); // the same step again

    const accepted = await ussd(session, phone, '1*1*Yaa Asantewaa');
    expect(accepted.body).not.toContain('letters only');
    expect(accepted.body).not.toContain('Enter your full name'); // on to the region
  });

  it('the driver registration step holds the same line', async () => {
    const phone = '+233207791502';
    const session = 'name-check-2';
    await ussd(session, phone, '');
    await ussd(session, phone, '2'); // register as a driver
    expect((await ussd(session, phone, '2*0244000111')).body).toContain('letters only');
  });
});

describe('the farmer already asked for transport', () => {
  it('shows on her order row, and only on the order she asked about', async () => {
    const { farmer } = await openRequest('+233207791503');
    const contract = await acceptFor(farmer.id);
    await pollPaymentsOnce(); // FUNDS_HELD: transport can be arranged
    const token = await testToken('farmer', farmer.id, farmer.phone);
    const row = async () => {
      const res = await app.inject({ method: 'GET', url: '/api/farmer/dashboard', headers: as(token) });
      expect(res.statusCode).toBe(200);
      return (res.json().contracts as Array<{ id: string; transportSuggested: boolean }>).find((c) => c.id === contract.id)!;
    };

    expect((await row()).transportSuggested).toBe(false);
    await suggestTransport(contract.id, farmer.id);
    expect((await row()).transportSuggested).toBe(true);

    // Asked two days ago and the buyer never acted: she may ask again.
    (await db.update(schema.lotEvents).set({ createdAt: Date.now() - 2 * DAY }).where(and(eq(schema.lotEvents.lotId, contract.lotId), eq(schema.lotEvents.type, 'TRANSPORT_SUGGESTED'))));
    expect((await row()).transportSuggested).toBe(false);
  });
});

describe('what F2M told a farmer or a driver', () => {
  it('is theirs alone to read on the web, and can be marked read', async () => {
    const farmer = await registerFarmer({ phone: '+233207791504', name: 'Efua Boateng', regionCode: 'ASHANTI' });
    const other = await registerFarmer({ phone: '+233207791505', name: 'Akua Darko', regionCode: 'ASHANTI' });
    await queueSms({ phone: farmer.phone, locale: 'en', templateKey: 'sms.paid', params: { amount: 'GHS 12.00' } });
    await queueSms({ phone: other.phone, locale: 'en', templateKey: 'sms.paid', params: { amount: 'GHS 99.00' } });
    const token = await testToken('farmer', farmer.id, farmer.phone);

    type Inbox = { unread: number; messages: Array<{ message: string; templateKey: string; unread: boolean; contractId: string | null; lotId: string | null }> };
    const first = (await app.inject({ method: 'GET', url: '/api/messages', headers: as(token) })).json() as Inbox;
    // Everything F2M texted her (the welcome at sign-up included), newest first, all unread.
    expect(first.unread).toBe(first.messages.length);
    expect(first.messages[0]).toMatchObject({ templateKey: 'sms.paid', unread: true, contractId: null, lotId: null });
    expect(first.messages[0]!.message).toContain('GHS 12.00');
    expect(first.messages.some((m) => m.message.includes('GHS 99.00'))).toBe(false); // never the other farmer's
    expect(Object.keys(first.messages[0]!).sort()).toEqual(['contractId', 'createdAt', 'id', 'lotId', 'message', 'templateKey', 'unread']);

    // Read up to the newest message she was shown: one that arrives while she reads stays unread.
    const shownUpTo = Math.max(...(first.messages as unknown as Array<{ createdAt: number }>).map((m) => m.createdAt));
    await new Promise((r) => setTimeout(r, 5));
    await queueSms({ phone: farmer.phone, locale: 'en', templateKey: 'sms.paid', params: { amount: 'GHS 13.00' } });
    const partial = (await app.inject({ method: 'POST', url: '/api/messages/read', headers: as(token), payload: { upTo: shownUpTo } })).json();
    expect(partial).toEqual({ ok: true, readUpTo: shownUpTo });
    const between = (await app.inject({ method: 'GET', url: '/api/messages', headers: as(token) })).json() as Inbox;
    expect(between.unread).toBe(1);
    expect(between.messages[0]!.message).toContain('GHS 13.00');
    // A mark from the future is held to now, and the mark never moves back.
    const all = (await app.inject({ method: 'POST', url: '/api/messages/read', headers: as(token) })).json() as { ok: boolean; readUpTo: number };
    expect(all.ok).toBe(true);
    expect(all.readUpTo).toBeLessThanOrEqual(Date.now());
    expect((await app.inject({ method: 'POST', url: '/api/messages/read', headers: as(token), payload: { upTo: 1 } })).json().readUpTo).toBe(all.readUpTo);
    const after = (await app.inject({ method: 'GET', url: '/api/messages', headers: as(token) })).json() as Inbox;
    expect(after.unread).toBe(0);
    expect(after.messages.every((m) => !m.unread)).toBe(true);

    // The other farmer's mark is her own.
    const otherToken = await testToken('farmer', other.id, other.phone);
    const theirs = (await app.inject({ method: 'GET', url: '/api/messages', headers: as(otherToken) })).json() as Inbox;
    expect(theirs.unread).toBe(theirs.messages.length);
    expect(theirs.messages[0]!.message).toContain('GHS 99.00');
  });

  it('works for a driver, is empty for a buyer, and closed without a login', async () => {
    const driver = await registerDriver({ phone: '+233207791506', name: 'Yaw Mensah', regionCode: 'ASHANTI', vehicleClassCode: 'van' });
    await queueSms({ phone: driver.phone, locale: 'en', templateKey: 'sms.jobCancelled', params: { code: 'DLV-TEST' } });
    const driverInbox = (await app.inject({ method: 'GET', url: '/api/messages', headers: as(await testToken('driver', driver.id, driver.phone)) })).json();
    expect(driverInbox.unread).toBeGreaterThanOrEqual(1);
    expect(driverInbox.messages[0].message).toContain('DLV-TEST');

    expect((await app.inject({ method: 'GET', url: '/api/messages', headers: as(await testBuyerToken()) })).json()).toEqual({ unread: 0, messages: [] });
    expect((await app.inject({ method: 'GET', url: '/api/messages' })).statusCode).toBe(401);
  });
});

describe('a buyer takes a request back', () => {
  it('closes it and every negotiation on it, and tells the farmer', async () => {
    const { farmer, demand, offer } = await openRequest('+233207791507');
    const token = await testBuyerToken();

    const res = await app.inject({ method: 'POST', url: `/api/demands/${demand.id}/withdraw`, headers: as(token) });

    expect(res.statusCode).toBe(200);
    expect(res.json().demand).toMatchObject({ id: demand.id, status: 'cancelled' });
    expect(res.json().demand.priceTerms).toBeTruthy();
    const ended = await getOffer(offer.id);
    expect(ended.status).toBe('withdrawn');
    expect(ended.turn).toBeNull();
    const told = (await db.select().from(schema.notifications).where(eq(schema.notifications.phone, farmer.phone))).map((n) => n.templateKey);
    expect(told).toContain('sms.offerEnded');
    // Her listing is still hers to sell.
    expect((await db.select().from(schema.lots).where(eq(schema.lots.id, offer.lotId)))[0]!.status).toBe('registered');

    // Once closed it stays closed.
    const again = await app.inject({ method: 'POST', url: `/api/demands/${demand.id}/withdraw`, headers: as(token) });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('REQUEST_CLOSED');
  });

  it('a farmer accepting at the same moment and a buyer withdrawing cannot both win', async () => {
    const { farmer, demand, offer } = await openRequest('+233207791511');
    const token = await testBuyerToken();

    const [accepted, withdrawn] = await Promise.allSettled([
      acceptOfferThread(offer.id, 'farmer', farmer.id),
      app.inject({ method: 'POST', url: `/api/demands/${demand.id}/withdraw`, headers: as(token) }),
    ]);

    const after = await getOffer(offer.id);
    const request = (await db.select().from(schema.demands).where(eq(schema.demands.id, demand.id)))[0]!;
    const orders = await db.select().from(schema.contracts).where(eq(schema.contracts.demandId, demand.id));
    const withdrawOk = withdrawn.status === 'fulfilled' && withdrawn.value.statusCode === 200;
    if (accepted.status === 'fulfilled') {
      // The farmer won: an order exists, the offer says accepted, and the withdraw was refused.
      expect(after.status).toBe('accepted');
      expect(orders).toHaveLength(1);
      expect(withdrawOk).toBe(false);
      expect(request.status).not.toBe('cancelled');
    } else {
      // The buyer won: no order, nobody charged, and the offer ended as withdrawn.
      expect(withdrawOk).toBe(true);
      expect(after.status).toBe('withdrawn');
      expect(orders).toHaveLength(0);
      expect(request.status).toBe('cancelled');
      expect(await db.select().from(schema.payments).where(inArray(schema.payments.contractId, ['none', ...orders.map((o) => o.id)]))).toHaveLength(0);
    }
  });

  it('an offer on a request the buyer has closed can no longer be accepted', async () => {
    const { farmer, demand, offer } = await openRequest('+233207791512');
    // The request was cancelled, and the server stopped before ending its offers.
    (await db.update(schema.demands).set({ status: 'cancelled' }).where(eq(schema.demands.id, demand.id)));

    await expect(acceptOfferThread(offer.id, 'farmer', farmer.id)).rejects.toMatchObject({ code: 'REQUEST_CLOSED' });

    expect((await getOffer(offer.id)).status).toBe('open'); // undone with the refusal, not half-accepted
    expect(await db.select().from(schema.contracts).where(eq(schema.contracts.demandId, demand.id))).toHaveLength(0);
    expect((await db.select().from(schema.demands).where(eq(schema.demands.id, demand.id)))[0]!.status).toBe('cancelled');
  });

  it('not while an order from it is in progress, and never someone else\'s', async () => {
    const { farmer, demand } = await openRequest('+233207791508');
    await acceptFor(farmer.id); // an order now exists and is being paid for
    const busy = await app.inject({ method: 'POST', url: `/api/demands/${demand.id}/withdraw`, headers: as(await testBuyerToken()) });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.code).toBe('REQUEST_IN_USE');

    const farmerToken = await testToken('farmer', farmer.id, farmer.phone);
    expect((await app.inject({ method: 'POST', url: `/api/demands/${demand.id}/withdraw`, headers: as(farmerToken) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/demands/no-such-request/withdraw', headers: as(await testBuyerToken()) })).statusCode).toBe(404);
  });
});

describe('a hold that lands after its order closed', () => {
  it('is in the books, owed back to the buyer in full, and the buyer is told', async () => {
    const { buyer, farmer } = await openRequest('+233207791509');
    const contract = await acceptFor(farmer.id);
    await pollPaymentsOnce(); // the first hold lands: FUNDS_HELD
    // A second charge for the same order (a retry the first one overtook) is still on its way.
    const late = (await db
      .insert(schema.payments)
      .values({ contractId: contract.id, direction: 'collection', provider: 'mock', providerRef: crypto.randomUUID(), amount: contract.holdAmount, currency: 'GHS', counterpartyMsisdn: buyer.momoMsisdn, status: 'pending' })
      .returning())[0]!;

    await pollPaymentsOnce();

    expect((await db.select().from(schema.payments).where(eq(schema.payments.id, late.id)))[0]!.status).toBe('successful');
    const lines = await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.contractId, contract.id));
    const sum = (account: string, side: 'debit' | 'credit') => lines.filter((l) => l.account === account).reduce((n, l) => n + l[side], 0);
    // Two holds came in; one is owed back; the escrow still holds exactly one order's worth.
    expect(sum('external:momo', 'debit')).toBe(contract.holdAmount * 2);
    expect(sum(`buyer:${buyer.id}:refunds`, 'credit')).toBe(contract.holdAmount);
    expect(sum(`escrow:contract:${contract.id}`, 'credit') - sum(`escrow:contract:${contract.id}`, 'debit')).toBe(contract.holdAmount);
    expect(lines.reduce((n, l) => n + l.debit - l.credit, 0)).toBe(0);
    // The order itself is untouched.
    expect((await db.select().from(schema.contracts).where(eq(schema.contracts.id, contract.id)))[0]!.state).toBe('FUNDS_HELD');
    const notices = (await db.select().from(schema.buyerNotifications).where(eq(schema.buyerNotifications.contractId, contract.id))).filter((n) => n.templateKey === 'notif.lateHoldRefunded');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.message).toContain('F2M owes it back to you in full');
    // The deal page says a late payment is owed back, never that money "was returned"; the public page says nothing.
    const deal = (await app.inject({ method: 'GET', url: `/api/deals/${contract.id}`, headers: as(await testBuyerToken()) })).json();
    const kinds = (deal.timeline as Array<{ kind: string; data: { amount?: number } }>).map((i) => i.kind);
    expect(kinds).toContain('late_payment_owed');
    expect(kinds).not.toContain('refunded');
    expect((deal.timeline as Array<{ kind: string; data: { amount?: number } }>).find((i) => i.kind === 'late_payment_owed')!.data.amount).toBe(contract.holdAmount);
    const farmerView = (await app.inject({ method: 'GET', url: `/api/deals/${contract.id}`, headers: as(await testToken('farmer', farmer.id, farmer.phone)) })).json();
    expect((farmerView.timeline as Array<{ kind: string }>).some((i) => i.kind === 'late_payment_owed')).toBe(false); // the buyer's payments are not hers to see
    const trace = (await app.inject({ method: 'GET', url: `/api/public/trace/${contract.lotId}` })).json();
    expect((trace.events as Array<{ type: string }>).some((e) => e.type === 'REFUNDED')).toBe(false);
  });

  it('a hold that lands between funding attempts funds the order, whichever attempt it came from', async () => {
    const { farmer } = await openRequest('+233207791510');
    const contract = await acceptFor(farmer.id);
    // An earlier hold failed and the order is waiting for its retry; this hold then succeeds.
    (await db.update(schema.contracts).set({ state: 'FUNDING_FAILED', fundingAttempts: 1 }).where(eq(schema.contracts.id, contract.id)));

    await pollPaymentsOnce();

    const hold = (await db.select().from(schema.payments).where(eq(schema.payments.contractId, contract.id)))[0]!;
    expect(hold.status).toBe('successful'); // not left pending for ever
    expect((await db.select().from(schema.contracts).where(eq(schema.contracts.id, contract.id)))[0]!.state).toBe('FUNDS_HELD');
    const lines = (await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.contractId, contract.id))).filter((l) => l.memoKey === 'ledger.hold');
    expect(lines).toHaveLength(2); // funded once: a debit and a credit
  });
});

describe('what the lists now carry', () => {
  it('a farmer order row has its prices per grade, what it has paid, and its unit', async () => {
    const { farmer } = await openRequest('+233207791513');
    const contract = await acceptFor(farmer.id);
    await pollPaymentsOnce();
    (await db.insert(schema.payments).values({ contractId: contract.id, direction: 'disbursement', kind: 'advance', provider: 'mock', providerRef: crypto.randomUUID(), amount: 60000, currency: 'GHS', counterpartyMsisdn: farmer.momoMsisdn, status: 'successful' }));
    (await db.insert(schema.payments).values({ contractId: contract.id, direction: 'disbursement', kind: 'balance', provider: 'mock', providerRef: crypto.randomUUID(), amount: 140000, currency: 'GHS', counterpartyMsisdn: farmer.momoMsisdn, status: 'pending' }));

    const res = await app.inject({ method: 'GET', url: '/api/farmer/dashboard', headers: as(await testToken('farmer', farmer.id, farmer.phone)) });
    const row = (res.json().contracts as Array<Record<string, unknown>>).find((c) => c.id === contract.id)!;
    expect(row.priceTerms).toMatchObject({ A: 400, B: 400, C: 400, REJECT: 0 });
    expect(row.paidSoFar).toBe(60000);
    expect(row.payingNow).toBe(140000);
    expect(row.unitCode).toBe('HUNDRED');
    expect(row.kgPerUnit).toBe(250);
  });

  it('a market card counts whole units only, and one lot can be read by id', async () => {
    const { lot } = await openRequest('+233207791514');
    // 2 hundreds listed; 100 kg sold elsewhere leaves 400 kg: one whole hundred (250 kg), not two.
    (await db.update(schema.lots).set({ remainingKg: 400 }).where(eq(schema.lots.id, lot.id)));
    const token = await testBuyerToken();

    const list = (await app.inject({ method: 'GET', url: '/api/market/lots', headers: as(token) })).json();
    const card = (list.lots as Array<{ id: string; unitsRemaining: number }>).find((l) => l.id === lot.id)!;
    expect(card.unitsRemaining).toBe(1);

    const one = await app.inject({ method: 'GET', url: `/api/market/lots/${lot.id}`, headers: as(token) });
    expect(one.statusCode).toBe(200);
    expect(one.json().lot).toEqual(card);

    (await db.update(schema.lots).set({ status: 'withdrawn' }).where(eq(schema.lots.id, lot.id)));
    expect((await app.inject({ method: 'GET', url: `/api/market/lots/${lot.id}`, headers: as(token) })).statusCode).toBe(404);
  });

  it('a buyer order row says whose move it is', async () => {
    const { farmer } = await openRequest('+233207791515');
    const contract = await acceptFor(farmer.id);
    await pollPaymentsOnce(); // FUNDS_HELD, no transport yet: the buyer arranges pickup
    const rows = (await app.inject({ method: 'GET', url: '/api/contracts', headers: as(await testBuyerToken()) })).json().contracts as Array<Record<string, unknown>>;
    expect(rows.find((c) => c.id === contract.id)).toMatchObject({ nextActor: 'buyer', nextAction: 'arrange_pickup', nextDueAt: null });
  });

  it('the public config says how long a buyer has to confirm a delivery', async () => {
    const res = (await app.inject({ method: 'GET', url: '/api/public/config' })).json();
    expect(res).toEqual({ simulator: true, demo: false, receiptWindowHours: 24, platformFeePercent: 0, payments: 'mock', grader: 'standin' });
  });

  it('the public config says whether photos are graded by AI or the stand-in, and never which model or key', async () => {
    const provider = config.GRADING_PROVIDER;
    try {
      config.GRADING_PROVIDER = 'hf';
      const res = await app.inject({ method: 'GET', url: '/api/public/config' });
      expect(res.json().grader).toBe('ai');
      expect(res.body).not.toContain(config.GRADING_MODEL);
      expect(res.body).not.toContain(config.GRADING_BASE_URL);
      config.GRADING_PROVIDER = 'mock';
      expect((await app.inject({ method: 'GET', url: '/api/public/config' })).json().grader).toBe('standin');
    } finally {
      config.GRADING_PROVIDER = provider;
    }
  });
});

describe('a withdrawn request stays withdrawn', () => {
  it('kilos given back by an offer ending afterwards do not reopen it, and nothing new can attach to it', async () => {
    const { farmer, lot, demand, offer } = await openRequest('+233207791516');
    // Withdrawn, with one of its offers still open (the server stopped before ending it).
    (await db.update(schema.demands).set({ status: 'cancelled' }).where(eq(schema.demands.id, demand.id)));

    await rejectOffer(offer.id, 'farmer', farmer.id); // gives its held kilos back
    const after = (await db.select().from(schema.demands).where(eq(schema.demands.id, demand.id)))[0]!;
    expect(after.status).toBe('cancelled');
    expect(after.remainingKg).toBe(demand.remainingKg); // untouched

    await expect(offerOnRequest({ farmerId: farmer.id, demandId: demand.id, lotId: lot.id, units: 1, pricePerUnit: 100000 })).rejects.toMatchObject({ code: 'REQUEST_CLOSED' });
    expect(await db.select().from(schema.offers).where(and(eq(schema.offers.demandId, demand.id), eq(schema.offers.status, 'open')))).toHaveLength(0);
  });

  it('a request cannot be promised for more than the buyer asked', async () => {
    const { farmer, lot, demand, offer } = await openRequest('+233207791517');
    // The engine's bid holds all 500 kg. The farmer ends it (the kilos go back), then offers twice at once.
    await rejectOffer(offer.id, 'farmer', farmer.id);
    const freed = (await db.select().from(schema.demands).where(eq(schema.demands.id, demand.id)))[0]!;
    expect(freed.remainingKg).toBe(500);
    expect(freed.status).toBe('open');
    const other = await registerFarmer({ phone: '+233207791518', name: 'Adwoa Sarpong', regionCode: 'NORTHERN' });
    (await db.update(schema.demands).set({ status: 'cancelled' }).where(eq(schema.demands.id, demand.id))); // keep the engine from bidding on the new lot
    const otherLot = await registerLot({ farmerId: other.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    (await db.update(schema.demands).set({ status: 'open' }).where(eq(schema.demands.id, demand.id)));

    const both = await Promise.allSettled([
      offerOnRequest({ farmerId: farmer.id, demandId: demand.id, lotId: lot.id, units: 2, pricePerUnit: 100000 }),
      offerOnRequest({ farmerId: other.id, demandId: demand.id, lotId: otherLot.id, units: 2, pricePerUnit: 100000 }),
    ]);

    // Each wants all 500 kg: one gets it, the other is told the buyer needs no more.
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = both.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(['MORE_THAN_NEEDED', 'REQUEST_CLOSED']).toContain((refused.reason as { code: string }).code);
    const held = (await db.select().from(schema.offers).where(and(eq(schema.offers.demandId, demand.id), eq(schema.offers.status, 'open')))).reduce((kg, o) => kg + o.heldDemandKg, 0);
    expect(held).toBe(500);
    expect((await db.select().from(schema.demands).where(eq(schema.demands.id, demand.id)))[0]!.remainingKg).toBe(0);
  });
});

describe('small things that must hold', () => {
  it('two read marks arriving together leave the later one standing', async () => {
    const owner = 'farmer:mark-test';
    const [a, b] = await Promise.all([markInboxRead(owner, 2000), markInboxRead(owner, 1000)]);
    expect(Math.max(a, b)).toBe(2000);
    expect(await markInboxRead(owner, 500)).toBe(2000); // never backwards
    expect(await markInboxRead(owner, 3000)).toBe(3000);
  });

  it('after "no driver" the farmer may ask for transport again', async () => {
    const { buyer, farmer, lot } = await openRequest('+233207791519');
    const contract = await acceptFor(farmer.id);
    await pollPaymentsOnce();
    await suggestTransport(contract.id, farmer.id);
    const token = await testToken('farmer', farmer.id, farmer.phone);
    const flag = async () =>
      ((await app.inject({ method: 'GET', url: '/api/farmer/dashboard', headers: as(token) })).json().contracts as Array<{ id: string; transportSuggested: boolean }>).find((c) => c.id === contract.id)!.transportSuggested;
    expect(await flag()).toBe(true);

    // The buyer asked for a driver, and none took the job.
    (await db.insert(schema.deliveryJobs).values({
      jobCode: `DLV-${contract.id.slice(0, 6)}`, contractId: contract.id, lotId: lot.id, buyerId: buyer.id, farmerId: farmer.id,
      vehicleClassCode: 'van', distanceKm: 12, quoteAmount: 5000, pickupLat: 9.4, pickupLng: -0.85, dropoffLat: 5.6, dropoffLng: -0.2, state: 'NO_DRIVER',
      createdAt: Date.now() + 1000,
    }));
    expect(await flag()).toBe(false); // the button comes back

    await suggestTransport(contract.id, farmer.id); // and pressing it is accepted, not refused as "a job already exists"
    const asks = (await db.select().from(schema.lotEvents).where(and(eq(schema.lotEvents.lotId, lot.id), eq(schema.lotEvents.type, 'TRANSPORT_SUGGESTED'))));
    expect(asks).toHaveLength(2);
  });
});
