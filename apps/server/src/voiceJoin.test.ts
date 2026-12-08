import { acceptedVersion, config, getFarmerByPhone, listRegions, liveLocales, PRIVACY_VERSION, registerDriver, setDraftLocalesLive, spokenName } from '@ftm/core';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/** A number new to F2M registers on the listing line itself: nothing to read, nothing to type but single keys. */
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});

const said = (xml: string) => [...xml.matchAll(/<Say[^>]*>([^<]*)<\/Say>/g)].map((m) => m[1]).join(' ').replaceAll('&amp;', '&');

class Call {
  xml = '';
  private readonly sessionId = `join-${Math.random().toString(36).slice(2)}`;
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
  dial() {
    return this.post('/voice/answer', {});
  }
  press(digits: string) {
    return this.post(this.callback('GetDigits'), { dtmfDigits: digits });
  }
  say(transcript: string) {
    return this.post(this.callback('Record'), { transcript });
  }
}

/** The keys that choose a region: 9 to turn the page, then its number on that page. */
async function chooseRegion(call: Call, code: string) {
  const index = listRegions().findIndex((r) => r.code === code);
  for (let page = 0; page < Math.floor(index / 8); page += 1) await call.press('9');
  return call.press(String((index % 8) + 1));
}

describe('joining by voice', () => {
  it('registers a new caller, records the agreement and carries on to the listing line', async () => {
    const call = await new Call('+233207810001').dial();
    expect(call.heard).toContain('new to Farm to Market');
    await call.press('1');
    expect(call.heard).toContain('Which region');
    await chooseRegion(call, 'NORTHERN');
    expect(call.heard).toContain('say your name');
    await call.say('my name is abena mensah.');
    expect(call.heard).toContain('We heard Abena Mensah');
    expect(await getFarmerByPhone('+233207810001')).toBeUndefined(); // nothing saved before "yes"
    await call.press('1');
    expect(call.heard).toContain('You have joined');
    expect(call.heard).toContain('Abena Mensah');

    const farmer = (await getFarmerByPhone('+233207810001'))!;
    expect(farmer).toMatchObject({ name: 'Abena Mensah', regionCode: 'NORTHERN', momoMsisdn: '233207810001' });
    expect(await acceptedVersion({ kind: 'farmer', id: farmer.id })).toBe(PRIVACY_VERSION);
  });

  it('saves nothing when the caller does not agree', async () => {
    const call = await new Call('+233207810002').dial();
    await call.press('2');
    expect(call.heard).toContain('Nothing was saved');
    expect(await getFarmerByPhone('+233207810002')).toBeUndefined();
  });

  it('lets the caller correct the name and the region before saving', async () => {
    const call = await new Call('+233207810003').dial();
    await call.press('1');
    await chooseRegion(call, 'ASHANTI');
    await call.say('Kofi');
    await call.press('2');
    await call.say('Kofi Owusu');
    await call.press('3');
    await chooseRegion(call, listRegions().at(-1)!.code); // on the second page
    expect(call.heard).toContain('We heard Kofi Owusu');
    await call.press('1');
    expect(await getFarmerByPhone('+233207810003')).toMatchObject({ name: 'Kofi Owusu', regionCode: listRegions().at(-1)!.code });
  });

  it('sends the caller to the text menu rather than guess a name', async () => {
    const call = await new Call('+233207810004').dial();
    await call.press('1');
    await chooseRegion(call, 'ASHANTI');
    await call.say('1234');
    expect(call.heard).toContain('say your name');
    await call.say('i want to sell my maize today please');
    await call.say('');
    expect(call.heard).toContain(config.USSD_SHORTCODE);
    expect(await getFarmerByPhone('+233207810004')).toBeUndefined();
  });

  it('does not register a number that is already a driver', async () => {
    await registerDriver({ phone: '+233207810005', name: 'Driver Dan', regionCode: 'ASHANTI', vehicleClassCode: 'van' });
    const call = await new Call('+233207810005').dial();
    expect(call.heard).toContain('driver or a buyer');
    expect(await getFarmerByPhone('+233207810005')).toBeUndefined();
  });

  it('asks the language first when more than English is live, and keeps the choice', async () => {
    setDraftLocalesLive(true);
    try {
      const choice = liveLocales().findIndex((l) => l.code === 'tw') + 1;
      const call = await new Call('+233207810006').dial();
      expect(call.heard).toContain('Twi');
      await call.press(String(choice));
      await call.press('1');
      await call.press('1');
      await call.say('Esi Quansah');
      await call.press('1');
      expect(await getFarmerByPhone('+233207810006')).toMatchObject({ name: 'Esi Quansah', locale: 'tw' });
    } finally {
      setDraftLocalesLive(null);
    }
  });

  it('reads a spoken name, and refuses what is not one', () => {
    expect(spokenName('Me din de akosua boateng')).toBe('Akosua Boateng');
    expect(spokenName('I am Yaw Adu-Gyamfi.')).toBe('Yaw Adu-Gyamfi');
    expect(spokenName('  ')).toBeNull();
    expect(spokenName('42')).toBeNull();
    expect(spokenName('please call me back later this evening')).toBeNull();
  });
});
