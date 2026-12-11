import { db, getFarmerByPhone, listLotsByFarmer, registerFarmer, schema, setDraftLocalesLive, tDraft } from '@ftm/core';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { handleUssdRequest } from './index';
import { endUssdSession } from './machine';

/**
 * A network ends a USSD session after two or three minutes whatever the farmer is doing, and a
 * weak signal drops it sooner (docs/research/ussd-sessions.md). A listing is eight answers; a
 * farmer who types slowly can run out of time on the last one. What she typed is offered back on
 * her next dial, for a few minutes, instead of being lost.
 */

let seq = 0;
const nextPhone = () => `+2332099830${String(++seq).padStart(2, '0')}`;

/**
 * One dial, answered the way the gateway sends it. Unless it ends (END) or `hangUp` is set, the
 * last screen is left waiting, as when the network's timer or a dropped signal ends a session.
 */
async function dial(phone: string, inputs: string[], opts: { hangUp?: boolean } = {}): Promise<string[]> {
  const sessionId = `resume-${Math.random().toString(36).slice(2)}`;
  const responses = [await handleUssdRequest({ sessionId, phoneNumber: phone, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    responses.push(await handleUssdRequest({ sessionId, phoneNumber: phone, text: history.join('*') }));
    if (responses.at(-1)!.startsWith('END')) break;
  }
  if (opts.hangUp) await endUssdSession(sessionId);
  return responses;
}

const farmer = async () => {
  const phone = nextPhone();
  await registerFarmer({ phone, name: 'Ama Serwaa', regionCode: 'NORTHERN', district: 'Tolon' });
  return phone;
};

/** Make the phone's waiting sessions look `minutes` older, as if she dialled again that much later. */
async function age(phone: string, minutes: number) {
  const rows = await db.select().from(schema.ussdSessions).where(eq(schema.ussdSessions.phone, phone));
  for (const row of rows) {
    await db.update(schema.ussdSessions).set({ updatedAt: row.updatedAt - minutes * 60_000 }).where(eq(schema.ussdSessions.sessionId, row.sessionId));
  }
}

afterAll(() => setDraftLocalesLive(null));

describe('a listing cut off part-way', () => {
  it('is offered back on the next dial, and finishes from the screen it stopped on', async () => {
    const phone = await farmer();
    // home > Sell > Maize > Olonka > 200 > Grade B: cut off on "When is it ready?"
    const cut = await dial(phone, ['1', '1', '3', '200', '2']);
    expect(cut.at(-1)).toContain('When is it ready?');

    const [offer, ready, price, confirm, done] = await dial(phone, ['1', '1', '0', '1']);
    expect(offer).toBe('CON Continue your listing of 200 Olonka of Maize?\n1. Yes\n2. Start again');
    expect(ready).toContain('When is it ready?');
    expect(price).toContain('Your price per Olonka in GHS');
    expect(confirm).toContain('200 Olonka of Maize, Grade B');
    expect(done).toMatch(/^END Lot FTM-\S+ listed: 200 Olonka of Maize/);

    const lots = await listLotsByFarmer((await getFarmerByPhone(phone))!.id);
    expect(lots).toHaveLength(1);
    expect(lots[0]!.quantityKg).toBe(500); // 200 x 2.5kg
    expect(lots[0]!.declaredBand).toBe('B');
  });

  it('names only the crop when it was cut off before the quantity', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3']); // on "How many Olonka?"
    const [offer, qty] = await dial(phone, ['1']);
    expect(offer).toBe('CON Continue your Maize listing?\n1. Yes\n2. Start again');
    expect(qty).toContain('How many Olonka?');
  });

  it('starts again from the home menu on 2, and is not offered a second time', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3', '200', '2', '1']);
    const [, home] = await dial(phone, ['2']);
    expect(home).toMatch(/^CON Hello Ama\n1\. Sell\n/);
    const [again] = await dial(phone, []);
    expect(again).toMatch(/^CON Hello Ama\n/);
  });

  it('is offered again when the offer itself was cut off', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3', '200']);
    const [first] = await dial(phone, []); // the offer, left unanswered
    const [second, band] = await dial(phone, ['1']);
    expect(second).toBe(first);
    expect(band).toContain('Quality of your produce:');
  });

  it('asks again on any other key', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3', '200']);
    const [, wrong] = await dial(phone, ['5']);
    expect(wrong).toBe('CON Invalid choice, try again.\nContinue your listing of 200 Olonka of Maize?\n1. Yes\n2. Start again');
  });

  it('keeps nothing when only the crop list was opened', async () => {
    const phone = await farmer();
    await dial(phone, ['1']);
    const [home] = await dial(phone, []);
    expect(home).toMatch(/^CON Hello Ama\n/);
  });

  it('is not offered after the window has passed', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3', '200', '2']);
    await age(phone, 11);
    const [home] = await dial(phone, []);
    expect(home).toMatch(/^CON Hello Ama\n/);
  });

  it('is still offered a few minutes later', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3', '200', '2']);
    await age(phone, 8);
    const [offer] = await dial(phone, []);
    expect(offer).toContain('Continue your listing of 200 Olonka of Maize?');
  });

  it('is not offered after she hung up herself (the practice phone)', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3', '200', '2'], { hangUp: true });
    const [home] = await dial(phone, []);
    expect(home).toMatch(/^CON Hello Ama\n/);
  });

  it('leaves one waiting session per phone, not one per dial', async () => {
    const phone = await farmer();
    await dial(phone, ['1', '1', '3', '200']);
    await dial(phone, []);
    await dial(phone, ['2', '3']);
    const rows = await db.select().from(schema.ussdSessions).where(eq(schema.ussdSessions.phone, phone));
    expect(rows).toHaveLength(1);
  });
});

describe('registration cut off part-way', () => {
  it('is offered back once the name is typed, and finishes on the screen it stopped on', async () => {
    const phone = nextPhone();
    // Register > name > next page of regions: cut off choosing the region.
    await dial(phone, ['1', 'Ama Serwaa', '9']);
    const [offer, regions, district, confirm, done] = await dial(phone, ['1', '2', 'Tolon', '1']);
    expect(offer).toBe('CON Continue signing up as Ama Serwaa?\n1. Yes\n2. Start again');
    expect(regions).toContain('Northern'); // the page she had turned to
    expect(district).toContain('district');
    expect(confirm).toContain('Register as Ama Serwaa, Northern?');
    expect(done).toMatch(/^END Welcome to Farm to Market, Ama Serwaa/);
    expect((await getFarmerByPhone(phone))!.regionCode).toBe('NORTHERN');
  });

  it('starts again from the welcome screen on 2', async () => {
    const phone = nextPhone();
    await dial(phone, ['1', 'Ama Serwaa']);
    const [, welcome] = await dial(phone, ['2']);
    expect(welcome).toMatch(/^CON Welcome to Farm to Market\n1\. Register as a farmer/);
  });

  it('keeps the language she chose, on the offer and after it', async () => {
    setDraftLocalesLive(true);
    const phone = nextPhone();
    await dial(phone, ['2', '1', 'Yaw Mensah']); // Twi, Register, name: cut off on the region list
    const [offer, regions] = await dial(phone, ['1']);
    expect(offer).toBe(`CON ${tDraft('tw', 'ussd.resume.register', { name: 'Yaw Mensah' })}\n${tDraft('tw', 'ussd.resume.yes')}\n${tDraft('tw', 'ussd.resume.again')}`);
    expect(regions).toContain(tDraft('tw', 'ussd.reg.region'));
    // Starting again keeps the language too: straight to the welcome, not the language list.
    const [, welcome] = await dial(phone, ['2']);
    expect(welcome).toBe(`CON ${tDraft('tw', 'ussd.welcome.title')}\n${tDraft('tw', 'ussd.welcome.register')}\n${tDraft('tw', 'ussd.welcome.registerDriver')}\n${tDraft('tw', 'ussd.welcome.prices')}`);
    setDraftLocalesLive(null);
  });

  it('is not offered once the number has registered some other way', async () => {
    const phone = nextPhone();
    await dial(phone, ['1', 'Ama Serwaa', '9']);
    await registerFarmer({ phone, name: 'Ama Serwaa', regionCode: 'NORTHERN' });
    const [home] = await dial(phone, []);
    expect(home).toMatch(/^CON Hello Ama\n/);
  });
});
