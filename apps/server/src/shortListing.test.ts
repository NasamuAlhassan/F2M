import {
  compareVoiceNote,
  config,
  db,
  getCommodityByCode,
  getUnitById,
  listCommodities,
  listLotsByFarmer,
  listVoiceNotesToReview,
  placePendingVoiceCalls,
  priceGuidance,
  queueVoiceCall,
  registerFarmer,
  schema,
  type Farmer,
} from '@ftm/core';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * The short listing (docs/PHASE2.md): crop, how many, price, confirm, all by
 * key press. Speech is only the optional note at the end, kept and checked,
 * never trusted over what was typed.
 */
let app: FastifyInstance;
const modeBefore = config.VOICE_LISTING_MODE;

beforeAll(async () => {
  config.VOICE_LISTING_MODE = 'keypad';
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  config.VOICE_LISTING_MODE = modeBefore;
  await app.close();
});

const said = (xml: string) => [...xml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((m) => m[1]).join(' ').replaceAll('&amp;', '&');

class Call {
  xml = '';
  private readonly sessionId = `short-${Math.random().toString(36).slice(2)}`;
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
  get heard() {
    return said(this.xml);
  }
  private callback(kind: 'GetDigits' | 'Record'): string {
    const tag = new RegExp(`<${kind}[^>]*callbackUrl="([^"]+)"`).exec(this.xml);
    if (!tag) throw new Error(`no ${kind} in: ${this.xml}`);
    return tag[1]!.replaceAll('&amp;', '&');
  }
  answer(callId: string) {
    return this.post(`/voice/answer?callId=${callId}`, {});
  }
  press(digits: string) {
    return this.post(this.callback('GetDigits'), { dtmfDigits: digits });
  }
  say(transcript: string) {
    return this.post(this.callback('Record'), { transcript });
  }
  /** The farmer hangs up: the gateway says the call is over. */
  hangUp() {
    return this.post(this.callback('Record'), { isActive: '0' });
  }
  /** Find a crop in a first-time caller's keypad list (three to a page, 8 for more) and choose it. */
  async pickCrop(code: string) {
    const index = listCommodities().findIndex((c) => c.code === code);
    for (let page = 0; page < Math.floor(index / 3); page += 1) await this.press('8');
    return this.press(String((index % 3) + 1));
  }
  /** The farmer says something and hangs up without pressing hash: the recording comes with the end of the call. */
  sayAndHangUp(transcript: string) {
    return this.post(this.callback('Record'), { transcript, isActive: '0' });
  }
}

/** F2M rings the farmer back to take a listing (USSD "speak your listing"); the farmer answers. */
async function listingCall(farmer: Farmer): Promise<Call> {
  const queued = await queueVoiceCall({ phone: farmer.phone, locale: farmer.locale, flow: 'listing' });
  await placePendingVoiceCalls();
  const call = new Call(farmer.phone);
  await call.answer(queued.id);
  return call;
}

/** A price in whole cedis a seller would plausibly type for one of the crop's usual units. */
async function sensibleCedis(commodityCode: string, unitCode: string): Promise<number> {
  const g = await priceGuidance({ commodityCode, unitCode, side: 'sell', price: null });
  return g.suggested?.perUnit ? Math.max(1, Math.round(g.suggested.perUnit.mid / 100)) : 300;
}

describe('the short listing', () => {
  it('takes a first listing in four answers, all typed, and puts it on the market ungraded', async () => {
    const farmer = await registerFarmer({ phone: '+233207792601', name: 'Akosua Frimpong', regionCode: 'ASHANTI' });
    const call = await listingCall(farmer);

    // 1. crop: no "tell us what you are selling", no beep: a list to choose from.
    expect(call.xml).not.toContain('<Record');
    expect(call.heard).toContain('You answer by pressing the number keys on your phone.'); // said once, to a first-time caller
    expect(call.heard).toContain('Choose your crop');
    expect(call.heard).not.toMatch(/Press 4 for /); // three crops at a time, then "press 8 for more"
    await call.pickCrop('MAIZE');

    // 2. how many: typed, ended with hash. The unit is named in the question.
    expect(call.xml).toContain('finishOnKey="#"');
    expect(call.xml).not.toContain('<Record');
    expect(call.heard).toMatch(/How many .+ of Maize are you selling\? Type the number/);
    expect(call.heard).toContain('For twenty, press 2, then 0, then hash.'); // an example, for someone who has never typed a number into a call
    await call.press('20');

    // 3. price per unit, in Ghana cedis.
    expect(call.heard).toContain('How many Ghana cedis do you want for one');
    const unitCode = (await db.select().from(schema.voiceCalls).where(eq(schema.voiceCalls.phone, farmer.phone)))
      .map((c) => (JSON.parse(c.state ?? '{}') as { draft?: { unitCode?: string } }).draft?.unitCode)
      .find(Boolean)!;
    const cedis = await sensibleCedis('MAIZE', unitCode);
    await call.press(String(cedis));

    // 4. the read-back, and 1 to publish.
    expect(call.heard).toContain('You are selling 20');
    expect(call.heard).toContain('of Maize');
    expect(call.heard).toContain(`Your price is ${cedis} Ghana cedis for one`); // said as money, never "GHS 350.00"
    expect(call.heard).not.toContain('GHS');
    expect(call.heard).toContain('To put it on the market, press 1.');
    await call.press('1');

    expect(call.heard).toContain('is now on the market');
    expect(call.heard).toContain('in your own words'); // the optional voice note
    // The receipt must not state a grade she was never asked for.
    const receipt = (await db.select().from(schema.notifications).where(eq(schema.notifications.phone, farmer.phone))).find((n) => n.templateKey.startsWith('sms.listingCreated'))!;
    expect(receipt.templateKey).toBe('sms.listingCreatedUngraded');
    expect(receipt.message).toContain('will be graded at pickup');
    expect(receipt.message).not.toMatch(/grade [ABC]/);
    const lot = (await listLotsByFarmer(farmer.id))[0]!;
    expect(lot).toMatchObject({ unitQty: 20, askingPricePerUnit: cedis * 100, channel: 'ivr', status: 'registered', qualityDeclared: false });
    expect(lot.commodityId).toBe(getCommodityByCode('MAIZE').id);
    expect(getUnitById(lot.unitId).code).toBe(unitCode);
  });

  it('offers a returning farmer their usual crop first, and remembers their unit', async () => {
    const farmer = await registerFarmer({ phone: '+233207792602', name: 'Kwabena Osei', regionCode: 'ASHANTI' });
    const first = await listingCall(farmer);
    await first.pickCrop('RICE');
    await first.press('5');
    await first.press('0'); // let buyers make offers
    expect(first.heard).toContain('buyers will make you offers');
    await first.press('1');
    await first.hangUp(); // no voice note: the listing is live already
    const firstLot = (await listLotsByFarmer(farmer.id))[0]!;
    expect(firstLot.askingPricePerUnit).toBeNull();

    const again = await listingCall(farmer);
    expect(again.heard).toContain('Are you selling Rice again? For yes, press 1.');
    expect(again.heard).not.toContain('You answer by pressing the number keys'); // not a first-timer any more
    await again.press('1');
    expect(again.heard).toMatch(/How many .+ of Rice are you selling/); // straight to the number
    await again.press('8');
    await again.press('0');
    await again.press('1');
    const lots = await listLotsByFarmer(farmer.id);
    expect(lots).toHaveLength(2);
    expect(lots[0]!.unitId).toBe(firstLot.unitId);
    expect(lots[0]!.unitQty).toBe(8);
  });

  it('asks again when a price is far from the usual one, and takes the farmer\'s word either way', async () => {
    const farmer = await registerFarmer({ phone: '+233207792603', name: 'Esi Appiah', regionCode: 'ASHANTI' });
    const call = await listingCall(farmer);
    await call.pickCrop('MAIZE');
    await call.press('10');
    const draft = () =>
      db.select().from(schema.voiceCalls).where(eq(schema.voiceCalls.phone, farmer.phone)).then((rows) => (JSON.parse(rows[0]!.state ?? '{}') as { draft: { unitCode: string } }).draft);
    const cedis = await sensibleCedis('MAIZE', (await draft()).unitCode);

    // Old cedis, or three zeros too many: a thousand times the usual price.
    await call.press(String(cedis * 1000));
    expect(call.heard).toContain('The usual price is about');
    expect(call.heard).toContain('To keep your price, press 1.');
    expect(call.heard).toContain(`You typed ${cedis * 1000} Ghana cedis for one`);
    await call.press('2'); // a slip: type it again
    expect(call.heard).toContain('How many Ghana cedis do you want for one');
    await call.press(String(cedis));
    expect(call.heard).toContain('You are selling 10');

    // And if they mean it, their price stands.
    await call.press('2'); // change something
    expect(call.heard).toContain('For the price, press 3.');
    await call.press('3');
    await call.press(String(cedis * 1000));
    await call.press('1'); // keep my price
    expect(call.heard).toContain(`Your price is ${cedis * 1000} Ghana cedis for one`);
    await call.press('1');
    expect((await listLotsByFarmer(farmer.id))[0]!.askingPricePerUnit).toBe(cedis * 1000 * 100);
  });

  it('keeps the farmer\'s own words with the listing and checks them, without ever changing what was typed', async () => {
    const farmer = await registerFarmer({ phone: '+233207792604', name: 'Yaa Boakye', regionCode: 'ASHANTI' });
    const call = await listingCall(farmer);
    await call.pickCrop('MAIZE');
    await call.press('20');
    await call.press('0');
    await call.press('1');
    const lot = (await listLotsByFarmer(farmer.id))[0]!;

    // The recording disagrees on the number (said or mis-heard: we cannot know which).
    await call.say('I am selling 30 bags of maize');
    expect(call.heard).toContain('Thank you. Goodbye.');

    const note = (await db.select().from(schema.voiceListings).where(eq(schema.voiceListings.lotId, lot.id)))[0]!;
    expect(note.transcript).toBe('I am selling 30 bags of maize');
    expect(note.error).toBe('voice_note_differs:unitQty');
    expect((JSON.parse(note.parsed!) as { voiceNote: { verdict: string } }).voiceNote.verdict).toBe('differs');
    expect((await listVoiceNotesToReview()).map((n) => n.lotId)).toContain(lot.id);
    // The typed listing stands.
    expect((await listLotsByFarmer(farmer.id))[0]!.unitQty).toBe(20);
  });

  it('a note that agrees is marked so; a field the note does not mention is not a difference', () => {
    const typed = { commodityCode: 'MAIZE', unitQty: 20, pricePerUnit: 35000 };
    expect(compareVoiceNote(typed, { commodityCode: 'MAIZE', unitQty: 20, pricePerUnit: 35000 })).toMatchObject({ verdict: 'agrees', differs: [] });
    expect(compareVoiceNote(typed, { commodityCode: 'MAIZE' })).toMatchObject({ verdict: 'agrees', heard: ['commodityCode'] });
    expect(compareVoiceNote(typed, {})).toMatchObject({ verdict: 'unclear' });
    expect(compareVoiceNote(typed, { commodityCode: 'RICE', unitQty: 20 })).toMatchObject({ verdict: 'differs', differs: ['commodityCode'] });
    expect(compareVoiceNote(typed, { pricePerUnit: 3500000 })).toMatchObject({ verdict: 'differs', differs: ['pricePerUnit'] });
  });

  it('a voice note still counts when the farmer speaks and hangs up without pressing hash', async () => {
    const farmer = await registerFarmer({ phone: '+233207792606', name: 'Adjoa Nyarko', regionCode: 'ASHANTI' });
    const call = await listingCall(farmer);
    await call.pickCrop('MAIZE');
    await call.press('12');
    await call.press('0');
    await call.press('1');
    const lot = (await listLotsByFarmer(farmer.id))[0]!;

    await call.sayAndHangUp('twelve bags of maize');

    const note = (await db.select().from(schema.voiceListings).where(eq(schema.voiceListings.lotId, lot.id)))[0]!;
    expect(note.transcript).toBe('twelve bags of maize');
    expect((JSON.parse(note.parsed!) as { voiceNote: { verdict: string } }).voiceNote.verdict).toBe('agrees');
    expect(note.error).toBeNull();
    // And the call is closed, not left open until it times out.
    const calls = await db.select().from(schema.voiceCalls).where(eq(schema.voiceCalls.phone, farmer.phone));
    expect(calls.every((c) => c.status === 'completed')).toBe(true);
  });

  it('reads a returning farmer their own crops first', async () => {
    const farmer = await registerFarmer({ phone: '+233207792607', name: 'Kofi Antwi', regionCode: 'ASHANTI' });
    const usual = listCommodities().at(-1)!; // the last crop in the standard order: page five for a stranger
    const first = await listingCall(farmer);
    await first.pickCrop(usual.code);
    await first.press('3');
    await first.press('0');
    await first.press('1');
    await first.hangUp();

    const again = await listingCall(farmer);
    await again.press('2'); // "another crop": the list
    expect(again.heard).toMatch(new RegExp(`Choose your crop\\. .*1[^0-9]*${usual.code[0]}`, 'i')); // theirs is option 1 now
    await again.press('1');
    expect(again.heard).toMatch(/How many .+ are you selling/);
    const draft = (await db.select().from(schema.voiceCalls).where(eq(schema.voiceCalls.phone, farmer.phone)))
      .map((c) => (JSON.parse(c.state ?? '{}') as { draft?: { commodityCode?: string } }).draft?.commodityCode)
      .filter(Boolean);
    expect(draft.at(-1)).toBe(usual.code);
  });

  it('the spoken listing is still there when the setting asks for it', async () => {
    config.VOICE_LISTING_MODE = 'speech';
    try {
      const farmer = await registerFarmer({ phone: '+233207792605', name: 'Ama Serwaa', regionCode: 'ASHANTI' });
      const call = await listingCall(farmer);
      expect(call.heard).toContain('tell us what you are selling');
      expect(call.xml).toContain('<Record');
    } finally {
      config.VOICE_LISTING_MODE = 'keypad';
    }
  });
});

describe('no phone message shows a bare placeholder', () => {
  it('every placeholder a translation uses is one the English uses, or one the code is known to supply', async () => {
    const { readFileSync } = await import('node:fs');
    const load = (code: string) => JSON.parse(readFileSync(new URL(`../../../packages/core/src/i18n/catalogs/${code}.json`, import.meta.url), 'utf8')) as Record<string, string>;
    const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    // Older wordings some translations still carry; the code passes these too (grade.ts, lots.ts, gradingFlow.ts).
    const alsoSupplied: Record<string, string[]> = { 'voice.grade.intro': ['amount'], 'ussd.grade.line': ['amount'], 'sms.graded': ['amount'] };
    const en = load('en');
    const stray: string[] = [];
    for (const code of ['tw', 'ee', 'dag', 'ha', 'kus']) {
      for (const [key, text] of Object.entries(load(code))) {
        if (key.startsWith('web.') || key.startsWith('_') || en[key] === undefined) continue;
        const known = new Set([...names(en[key]!), ...(alsoSupplied[key] ?? [])]);
        for (const name of names(text)) if (!known.has(name)) stray.push(`${code} ${key} {${name}}`);
      }
    }
    expect(stray).toEqual([]);
  });
});
