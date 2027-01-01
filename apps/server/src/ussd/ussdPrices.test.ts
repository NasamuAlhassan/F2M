import fs from 'node:fs';
import { config, getCommodityByCode, practicePricesCount, recordPrice, registerFarmer } from '@ftm/core';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { handleUssdRequest } from './index';
import { endUssdSession } from './machine';

const PHONE = '+233209990042';
const DAY = 24 * 60 * 60 * 1000;
const originalDemoMode = config.demoMode;
const ENGLISH = JSON.parse(fs.readFileSync(new URL('../../../../packages/core/src/i18n/catalogs/en.json', import.meta.url), 'utf8')) as Record<string, string>;

async function dial(phone: string, inputs: string[]): Promise<string[]> {
  const sessionId = `test-${Math.random().toString(36).slice(2)}`;
  const responses: string[] = [await handleUssdRequest({ sessionId, phoneNumber: phone, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    responses.push(await handleUssdRequest({ sessionId, phoneNumber: phone, text: history.join('*') }));
    if (responses[responses.length - 1]!.startsWith('END')) break;
  }
  // Left mid-flow: hung up, as the practice phone's End key does, so the next dial starts afresh.
  if (!responses[responses.length - 1]!.startsWith('END')) await endUssdSession(sessionId);
  return responses;
}

beforeAll(async () => {
  await registerFarmer({ phone: PHONE, name: 'Price Farmer', regionCode: 'ASHANTI' });
  // A run of recent maize deals around GHS 4/kg — GHS 400 for a 100 kg bag.
  const maize = getCommodityByCode('MAIZE').id;
  for (let i = 0; i < 6; i += 1) {
    await recordPrice({ commodityId: maize, pricePerKg: 400 + i, source: 'deal', regionCode: 'ASHANTI', refId: `ussd-maize-${i}`, observedAt: Date.now() - (i + 1) * DAY });
  }
});

describe('USSD market prices with live data (D-053)', () => {
  it('leads with the live price for the crop', async () => {
    const responses = await dial('+233559990077', ['3', '1']); // an unregistered phone browses maize
    const prices = responses[responses.length - 1]!;
    expect(prices).toContain('Latest Maize prices:');
    expect(prices).toMatch(/F2M estimate \d{4}-\d\d-\d\d: GHS 4\.\d\d\/kg, \d+ reports\./);
  });
});

describe('USSD sell flow with price advice (D-053)', () => {
  // sell > maize > 100kg bag > 5 > grade B > ready now
  const toPrice = ['1', '1', '1', '5', '2', '1'];

  it('shows what the crop has been fetching before the farmer names a price', async () => {
    const responses = await dial(PHONE, toPrice);
    const priceScreen = responses[responses.length - 1]!;
    expect(priceScreen).toContain('Recent prices: GHS 3');
    expect(priceScreen).toMatch(/to GHS 4/);
  });

  it('warns before confirming when the price is far off the market', async () => {
    const responses = await dial(PHONE, [...toPrice, '900']); // GHS 900 a bag vs ~GHS 400
    const confirm = responses[responses.length - 1]!;
    expect(confirm).toContain('Far above recent prices');
    expect(confirm).toContain('1. Confirm'); // a warning, not a block: it is still her choice
  });

  it('stays quiet for a sensible price', async () => {
    const responses = await dial(PHONE, [...toPrice, '410']);
    const confirm = responses[responses.length - 1]!;
    expect(confirm).not.toContain('above recent prices');
    expect(confirm).not.toContain('below recent prices');
  });

  it('still lets her list at the odd price', async () => {
    const responses = await dial(PHONE, [...toPrice, '900', '1']);
    expect(responses[responses.length - 1]).toMatch(/^END/);
  });
});

describe('USSD prices where practice prices count (demo mode)', () => {
  // In demo mode the estimates may rest on the made-up world's practice prices (practicePricesCount,
  // domain/practice.ts), so every price line says "Practice", as the web's price pages do.
  const SCREEN = 182;
  const shown = (screen: string) => [...screen.replace(/^(CON|END) /, '')].length;

  afterEach(() => {
    config.demoMode = originalDemoMode;
  });

  it('labels the estimate "Practice" and still fits the screen', async () => {
    config.demoMode = true;
    expect(practicePricesCount()).toBe(true);
    const responses = await dial('+233559990078', ['3', '1']);
    const prices = responses[responses.length - 1]!;
    expect(prices).toMatch(/Practice estimate \d{4}-\d\d-\d\d: GHS 4\.\d\d\/kg, \d+ reports\./);
    expect(prices).not.toContain('F2M estimate');
    expect(shown(prices)).toBeLessThanOrEqual(SCREEN);
  });

  it('labels the recent prices on the sell screen "Practice" too', async () => {
    config.demoMode = true;
    const responses = await dial(PHONE, ['1', '1', '1', '5', '2', '1']);
    const priceScreen = responses[responses.length - 1]!;
    expect(priceScreen).toContain('Practice prices: GHS 3');
    expect(priceScreen).not.toContain('Recent prices');
    expect(shown(priceScreen)).toBeLessThanOrEqual(SCREEN);
  });

  it('says nothing of practice where practice prices do not count', async () => {
    config.demoMode = false;
    expect(practicePricesCount()).toBe(false);
    const prices = (await dial('+233559990079', ['3', '1'])).at(-1)!;
    expect(prices).toContain('F2M estimate');
    expect(prices).not.toMatch(/practice/i);
    const sell = (await dial(PHONE, ['1', '1', '1', '5', '2', '1'])).at(-1)!;
    expect(sell).toContain('Recent prices: GHS 3');
    expect(sell).not.toMatch(/practice/i);
  });

  it('keeps the practice line to the rule every USSD price follows: an estimate, dated, with its count', () => {
    const line = ENGLISH['ussd.prices.estimatePractice']!;
    expect(line).toMatch(/^Practice/);
    expect(line).toMatch(/estimate/i);
    expect(line).toContain('{date}');
    expect(line).toContain('{count}');
    expect(ENGLISH['ussd.sell.rangePractice']).toMatch(/^Practice/);
  });
});
