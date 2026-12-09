import {
  acceptOfferThread,
  addPhoto,
  agreeGrading,
  caseQueue,
  config,
  confirmPickup,
  confirmReceipt,
  createDemand,
  db,
  getContract,
  getFarmerByPhone,
  getLot,
  getOffer,
  listLotsByFarmer,
  listNotificationsForPhone,
  listRegions,
  listVoiceCallsForPhone,
  liveLocales,
  MockPaymentProvider,
  placeBid,
  placePendingVoiceCalls,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  runGrading,
  schema,
  setDraftLocalesLive,
  setGradingProvider,
  setPaymentProvider,
} from '@ftm/core';
import { openOfferFor, testBuyer, testBuyerToken } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * The voice promises of docs/VISION.md §4.1, §4.2 and §16, driven the way the gateway drives a call.
 * Speech recognition is a mock (the words are typed), and so are the carrier, payments and grading.
 */

let app: FastifyInstance;
let seq = 0;
// Not ...0000 or ...0001: the mock payment rail fails or sticks those (providers/payment/mockProvider.ts).
const nextPhone = () => `+2332076201${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({ gradeBand: 'A', confidence: 0.9, reasons: [{ criterion: 'moisture', observation: 'dry grain', bandForCriterion: 'A' }], provider: 'mock' }),
  });
});
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});

const said = (xml: string) => [...xml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((m) => m[1]).join(' ').replaceAll('&amp;', '&');

class Call {
  xml = '';
  private readonly sessionId = `brief-${Math.random().toString(36).slice(2)}`;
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
  /** Dial the line; `fields` carries anything the first request should bring with it. */
  dial(fields: Record<string, string> = {}) {
    return this.post('/voice/answer', fields);
  }
  answer(callId: string) {
    return this.post(`/voice/answer?callId=${callId}`, {});
  }
  private callback(kind: 'GetDigits' | 'Record'): string {
    const tag = new RegExp(`<${kind}[^>]*callbackUrl="([^"]+)"`).exec(this.xml);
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
  get listens() {
    return this.xml.includes('<Record');
  }
  keyFor(label: string): string {
    const m = new RegExp(`Press (\\d) for ${label}\\.`).exec(this.text);
    if (!m) throw new Error(`no option ${label} in: ${this.text}`);
    return m[1]!;
  }
}

/** A registered farmer, on the line, asked to say what they are selling. */
async function selling(extra: { district?: string } = {}) {
  const farmer = await registerFarmer({ phone: nextPhone(), name: 'Brief Farmer', regionCode: 'UPPER_EAST', ...extra });
  const call = await new Call(farmer.phone).dial();
  await call.press('1');
  return { farmer, call };
}

/** Unit, harvest, ready date and the two quality questions that follow a maize sentence. */
async function answerTheRest(call: Call) {
  expect(call.text).toContain('How do you measure your Maize?');
  await call.press(call.keyFor('50kg bag'));
  await call.press('4'); // harvested more than a week ago
  await call.press('1'); // ready now
  await call.press('1');
  await call.press('1');
}

describe('the demonstration in the brief (§16), speech mode', () => {
  it('Garu farmer: call, language, sentence, location, readback, listing, buyer, offer, delivery, payment', async () => {
    expect(config.VOICE_LISTING_MODE).toBe('speech');
    const phone = nextPhone();
    setDraftLocalesLive(true); // so the call offers a choice of language
    try {
      const call = await new Call(phone).dial();
      await call.press(String(liveLocales().findIndex((l) => l.code === 'en') + 1));
      await call.press('1'); // agrees to join
      const region = listRegions().findIndex((r) => r.code === 'UPPER_EAST');
      for (let page = 0; page < Math.floor(region / 8); page += 1) await call.press('9');
      await call.press(String((region % 8) + 1));
      await call.say('Ayamga Atiah');
      await call.press('1');
      await call.press('1'); // sell produce

      await call.say('I have 50 bags of maize available. I want 250 cedis for each bag.');
      await answerTheRest(call);

      // The one thing missing: where it is. The farmer says it, with no key to press first.
      expect(call.text).toContain('say the name of your community');
      expect(call.listens).toBe(true);
      await call.say('Garu');
      expect(call.text).toContain('You are listing 50 50kg bag of Maize.');
      expect(call.text).toContain('Each 50kg bag costs GHS 250.00.');
      expect(call.text).toContain('Your location is Garu, Upper East.');
      const farmer = (await getFarmerByPhone(phone))!;
      expect(await listLotsByFarmer(farmer.id)).toHaveLength(0); // nothing before yes
      await call.press('1');
      expect(call.text).toContain('is now on the market');
      // The brief says "provisional listing". There is no such state yet: it is live at once.
      const [lot] = await listLotsByFarmer(farmer.id);
      expect(lot).toMatchObject({ channel: 'ivr', unitQty: 50, askingPricePerUnit: 25000, community: 'Garu' });

      // A buyer wants 80 bags: more than this farmer has, so another farmer's maize is bid on too.
      const neighbour = await registerFarmer({ phone: nextPhone(), name: 'Neighbour', regionCode: 'UPPER_EAST' });
      const other = await registerLot({ farmerId: neighbour.id, commodityCode: 'MAIZE', unitCode: 'BAG_50KG', unitQty: 30, declaredBand: 'A' });
      const posted = await app.inject({
        method: 'POST',
        url: '/api/demands',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${await testBuyerToken()}` },
        payload: JSON.stringify({
          commodityCode: 'MAIZE',
          quantityKg: 4000,
          minBand: 'B',
          basePricePerKg: 600,
          windowStart: Date.now(),
          windowEnd: Date.now() + 5 * 24 * 60 * 60 * 1000,
          regionCode: 'UPPER_EAST',
        }),
      });
      expect(posted.statusCode).toBe(201);
      const bid = (await openOfferFor(farmer.id, lot!.id))!;
      expect(bid).toBeDefined();
      expect(await openOfferFor(neighbour.id, other.id)).toBeDefined();

      // F2M rings the farmer, who negotiates.
      await placePendingVoiceCalls();
      const ring = (await listVoiceCallsForPhone(phone)).find((c) => c.flow === 'bid' && c.offerId === bid.id)!;
      const offerCall = await new Call(phone).answer(ring.id);
      expect(offerCall.text).toContain('Press 3 to make a counter offer');
      await offerCall.press('3');
      await offerCall.say('I want 320 cedis per bag for the 50 bags');
      expect(offerCall.text).toContain('You will offer 50 50kg bag at GHS 320.00 each');
      await offerCall.press('1');

      const buyer = await testBuyer();
      await acceptOfferThread(bid.id, 'buyer', buyer.id, 'web');
      const contractId = (await getOffer(bid.id)).contractId!;
      expect((await getContract(contractId)).agreedTotal).toBe(50 * 32000);
      await pollPaymentsOnce();
      expect((await getContract(contractId)).state).toBe('FUNDS_HELD');

      // Collection, quality, delivery and payment (no hired driver).
      await confirmPickup(contractId, { type: 'farmer', id: farmer.id });
      const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 170, g: 140, b: 60 } } }).jpeg().toBuffer();
      await addPhoto({ contractId, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
      await runGrading(contractId);
      await pollPaymentsOnce();
      await agreeGrading(contractId, farmer.id);
      await confirmReceipt(contractId, { type: 'buyer', id: buyer.id });
      await pollPaymentsOnce();
      await pollPaymentsOnce();
      expect((await getContract(contractId)).state).toBe('SETTLED');
    } finally {
      setDraftLocalesLive(null);
    }
  }, 60_000);
});

describe('a place in the first sentence (§4.1)', () => {
  it('is kept in the farmer’s words, read back, and not asked again', async () => {
    const { farmer, call } = await selling();
    await call.say('I have 50 bags of maize in Garu, 250 cedis each');
    await answerTheRest(call);
    expect(call.text).toContain('Your location is Garu, Upper East.');
    expect(call.text).toContain('Press 1 to publish it');
    expect(await listLotsByFarmer(farmer.id)).toHaveLength(0);
    await call.press('1');
    expect((await listLotsByFarmer(farmer.id))[0]).toMatchObject({ community: 'Garu' });
  });

  it('can still be changed, and is not said twice when it is the registered district', async () => {
    const { call } = await selling({ district: 'Garu' });
    await call.say('I have 50 bags of maize in Garu, 250 cedis each');
    await answerTheRest(call);
    expect(call.text).toContain('Your location is Garu, Upper East.');
    await call.press('2');
    await call.press('6');
    expect(call.text).toContain('Your produce is in Garu, Upper East');
  });
});

describe('answers that keep being misheard (§4.1)', () => {
  it('quantity and price move to the keypad after two tries', async () => {
    const { call } = await selling({ district: 'Garu' });
    await call.say('I want to sell maize');
    await call.press(call.keyFor('50kg bag'));
    await call.say('plenty');
    expect(call.listens).toBe(true);
    await call.say('very plenty');
    expect(call.listens).toBe(false);
    expect(call.text).toContain('Type the number, then press hash.');
    await call.press('12');
    await call.say('a good price');
    expect(call.listens).toBe(true);
    await call.say('you know the price');
    expect(call.listens).toBe(false);
    expect(call.text).toContain('Type the amount, then press hash.');
    await call.press('250');
    expect(call.text).toContain('When was it harvested?');
  });

  it('a place that is not caught ends at a key question instead of looping', async () => {
    const { call } = await selling();
    await call.say('I have 50 bags of maize, 250 cedis each');
    await answerTheRest(call);
    await call.say('...');
    await call.say('...');
    expect(call.listens).toBe(false);
    expect(call.text).toContain('Your produce is in Upper East. Press 1 if that is right.');
    await call.press('1');
    expect(call.text).toContain('Press 1 to publish it');
  });

  it('so do a new price on a listing and a counter price on an offer', async () => {
    const farmer = await registerFarmer({ phone: nextPhone(), name: 'Haggler', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'RICE', unitCode: 'BAG_50KG', unitQty: 10, declaredBand: 'B' });
    const call = await new Call(farmer.phone).dial();
    await call.press('2');
    await call.press('2');
    await call.say('hmm');
    await call.say('hmm');
    expect(call.listens).toBe(false);
    await call.press('350');
    expect((await getLot(lot.id)).askingPricePerUnit).toBe(35000);

    await placeBid({ buyerId: (await testBuyer()).id, lotId: lot.id, units: 5, pricePerUnit: 30000 });
    const offers = await new Call(farmer.phone).dial();
    await offers.press('3');
    await offers.press('1');
    await offers.press('3');
    await offers.say('hmm');
    await offers.say('hmm');
    expect(offers.listens).toBe(false);
    expect(offers.text).toContain('Type the amount and press hash.');
    await offers.press('360');
    expect(offers.text).toContain('How many');
  });
});

describe('words with no call around them', () => {
  for (const mode of ['speech', 'keypad'] as const) {
    it(`are not a listing: the caller gets the menu (${mode} mode)`, async () => {
      const before = config.VOICE_LISTING_MODE;
      config.VOICE_LISTING_MODE = mode;
      try {
        const farmer = await registerFarmer({ phone: nextPhone(), name: 'One Breath', regionCode: 'NORTHERN' });
        const call = await new Call(farmer.phone).dial({ transcript: 'I have ten bags of maize, good quality' });
        expect(call.text).toContain('Press 1 to sell produce.');
        expect(await listLotsByFarmer(farmer.id)).toHaveLength(0);
        expect(await db.select().from(schema.voiceListings).where(eq(schema.voiceListings.phone, farmer.phone))).toHaveLength(0);
      } finally {
        config.VOICE_LISTING_MODE = before;
      }
    });
  }

  it('from a caller who has hung up are answered by a text saying nothing was listed', async () => {
    const farmer = await registerFarmer({ phone: nextPhone(), name: 'Hung Up', regionCode: 'NORTHERN' });
    const call = await new Call(farmer.phone).dial({ transcript: 'ten bags of maize', isActive: '0' });
    expect(call.xml).not.toContain('<Say');
    expect(await listLotsByFarmer(farmer.id)).toHaveLength(0);
    expect((await listNotificationsForPhone(farmer.phone, 5)).some((n) => n.templateKey === 'sms.listingFailed')).toBe(true);
  });
});

describe('asking for a person on a call (§4.2)', () => {
  it('press 4 files a request staff can see, says no time, and does not file it twice', async () => {
    const farmer = await registerFarmer({ phone: nextPhone(), name: 'Wants A Person', regionCode: 'NORTHERN' });
    const call = await new Call(farmer.phone).dial();
    expect(call.text).toContain('Press 4 to ask for a person to call you.');
    await call.press('4');
    const ref = /F2M-C-[0-9A-Z]{5}/.exec(call.text)![0];
    expect(call.text).not.toMatch(/today|tomorrow|soon|hour|minute|shortly/i);
    expect(call.text).toContain('Press 1 to sell produce.');
    await call.press('4');
    expect(call.text).toContain(ref);

    const mine = (await caseQueue()).filter((c) => c.reporterId === farmer.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ reference: ref, category: 'other', callbackRequested: true, reporter: { phone: farmer.phone } });
    expect(await db.select().from(schema.supportCaseEvents).where(eq(schema.supportCaseEvents.caseId, mine[0]!.id))).toHaveLength(1);
  });
});

describe('a part of a combined order, answered on a call (docs/specs/groups.md)', () => {
  /** Two farmers asked for parts of one all-or-nothing order of 500 kg: 6 bags and 4 bags. */
  async function asked() {
    const farmers = await Promise.all(['Part A', 'Part B'].map((name) => registerFarmer({ phone: nextPhone(), name, regionCode: 'NORTHERN' })));
    const parts = [];
    for (const [i, farmer] of farmers.entries()) {
      const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: i === 0 ? 6 : 4, declaredBand: 'B' });
      parts.push({ farmer, lot });
    }
    const demand = await createDemand({
      buyerId: (await testBuyer()).id,
      commodityCode: 'GROUNDNUT',
      quantityKg: 500,
      combinedMinKg: 500,
      minBand: 'B',
      basePricePerKg: 1000,
      windowStart: Date.now(),
      windowEnd: Date.now() + 5 * 24 * 60 * 60 * 1000,
      regionCode: 'NORTHERN',
    });
    return { demand, parts };
  }
  const offerOf = async (farmerId: string, lotId: string) =>
    (await db.select().from(schema.offers).where(eq(schema.offers.lotId, lotId))).find((o) => o.farmerId === farmerId)!;
  const hearOffers = async (phone: string) => {
    const call = await new Call(phone).dial();
    await call.press('3');
    await call.press('1');
    return call;
  };

  it('says what it is, takes a yes or a price, and sells nothing', async () => {
    const { demand, parts } = await asked();
    const [a, b] = parts;

    const call = await hearOffers(a!.farmer.phone);
    expect(call.text).toContain('as one part of a combined order with other farmers');
    expect(call.text).toContain('Your yes holds your part in the order. Nothing is sold or paid until the buyer confirms the whole order.');
    expect(call.text).toContain('Press 1 to say yes.');
    await call.press('1');
    expect(call.text).toContain('Your yes is noted. Nothing is sold until the buyer confirms the whole order.');
    expect(call.text).not.toContain('The deal is agreed');
    expect(await offerOf(a!.farmer.id, a!.lot.id)).toMatchObject({ status: 'open', turn: 'buyer' });

    const other = await hearOffers(b!.farmer.phone);
    await other.press('3');
    await other.press('550');
    await other.press('0'); // keep the number of bags
    expect(other.text).toContain('Nothing is sold or paid until the buyer confirms the whole order.');
    expect(other.text).toContain('You will offer 4 50kg bag at GHS 550.00 each');
    await other.press('1');
    expect(other.text).toContain('Your yes is noted.');
    expect(await offerOf(b!.farmer.id, b!.lot.id)).toMatchObject({ status: 'open', turn: 'buyer', pricePerUnit: 55000 });

    expect(await db.select().from(schema.contracts).where(eq(schema.contracts.demandId, demand.id))).toHaveLength(0);
    for (const p of parts) {
      const texts = (await listNotificationsForPhone(p.farmer.phone, 10)).map((n) => n.templateKey);
      expect(texts).toContain('sms.combinedAgreed');
      expect(texts).not.toContain('sms.combinedUseUssd');
    }
  });
});
