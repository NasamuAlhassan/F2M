import { clearPriceCaches, db, logForecast, getCommodityByCode, registerFarmer, schema } from '@ftm/core';
import { testBuyerToken, testLoginToken, testToken } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { sweepOnce } from './jobs/sweep';
import { handleUssdRequest } from './ussd/index';

/** The outlook routes (docs/plans/intelligence.md, section 5): public, aggregate only, gated, and staff can switch a crop off. */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});

const admin = () => testLoginToken('auth-admin-1', '+233200000901');
const send = (method: 'GET' | 'POST', url: string, token?: string, body?: unknown) =>
  app.inject({
    method,
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

const DAY = 24 * 60 * 60 * 1000;

describe('GET /api/outlook/price', () => {
  it('is public, and with no records says "not enough data" with no forward range and the standing line', async () => {
    const res = await send('GET', '/api/outlook/price?commodity=maize');
    expect(res.statusCode).toBe(200);
    const { outlook, disclaimer } = res.json();
    expect(outlook).toMatchObject({ kind: 'price', status: 'not_enough_data', commodityCode: 'MAIZE', disclaimerKey: 'outlook.disclaimer', nature: 'estimated' });
    expect(outlook.nextMonth).toBeUndefined();
    expect(outlook.twoMonths).toBeUndefined();
    expect(outlook.point).toBeUndefined();
    expect(outlook.reasonKeys).toEqual(['outlook.reason.few_years']);
    expect(outlook.forecastLogId).toEqual(expect.any(String));
    expect(disclaimer).toMatch(/not a promise/);
    expect(disclaimer).toMatch(/estimate, not an official price/);
  });

  it('answers 404 for a crop or place that does not exist and 400 for a missing crop', async () => {
    expect((await send('GET', '/api/outlook/price?commodity=NOPE')).statusCode).toBe(404);
    expect((await send('GET', '/api/outlook/price?commodity=MAIZE&regionCode=ATLANTIS')).statusCode).toBe(404);
    expect((await send('GET', '/api/outlook/price')).statusCode).toBe(400);
  });
});

describe('GET /api/outlook/skill', () => {
  it('says "not enough history" for a crop with nothing to test', async () => {
    const res = await send('GET', '/api/outlook/skill?commodity=TOMATO');
    expect(res.statusCode).toBe(200);
    expect(res.json().crops).toEqual([expect.objectContaining({ commodityCode: 'TOMATO', status: 'not_enough_history', months: 0, sentenceKey: 'outlook.skill.none' })]);
  });

  it('lists every crop with no argument, and shows a tested one in numbers', async () => {
    const riceId = getCommodityByCode('RICE').id;
    const rows = [];
    for (let year = 2014; year <= 2022; year += 1) {
      for (let m = 0; m < 12; m += 1) {
        for (const [market, regionCode] of [['Tamale', 'NORTHERN'], ['Bolga', 'UPPER_EAST']] as const) {
          rows.push({ commodityId: riceId, pricePerKg: Math.round(500 * (1 + 0.2 * Math.cos(((m - 6) / 12) * 2 * Math.PI)) * (1 + 0.004 * ((year - 2014) * 12 + m))), source: 'market' as const, dataset: 'wfp', market, regionCode, refId: `route-rice:${market}:${year}:${m}`, observedAt: Date.UTC(year, m, 15) });
        }
      }
    }
    await db.insert(schema.priceObservations).values(rows);
    clearPriceCaches();
    const res = await send('GET', '/api/outlook/skill');
    const crops = res.json().crops as Array<{ commodityCode: string; status: string; horizons: Array<{ origins: number; errMethod: number; errNaive: number; beatsBaseline: boolean; shown: boolean; coverage: { level: number; rate: number | null } }> }>;
    expect(crops.length).toBeGreaterThanOrEqual(10);
    const rice = crops.find((c) => c.commodityCode === 'RICE')!;
    expect(rice.status).toBe('ok');
    expect(rice.horizons[0]).toMatchObject({ beatsBaseline: true, coverage: { level: 0.8 } });
    expect(rice.horizons[0]!.origins).toBeGreaterThanOrEqual(24);
    expect(rice.horizons[0]!.errMethod).toBeLessThan(rice.horizons[0]!.errNaive);
    expect(crops.find((c) => c.commodityCode === 'MAIZE')!.status).toBe('not_enough_history');
  });
});

describe('GET /api/prices/crop/:code', () => {
  it('keeps the four old outlook fields the web reads, and never a forward arrow that has not passed its test', async () => {
    // The WFP-style rice record above is years old: the usual season is stated, the forward range is withheld ("stale").
    const res = await send('GET', '/api/prices/crop/RICE');
    const { outlook } = res.json();
    expect(outlook.status).toBe('stale');
    expect(outlook.text).toMatch(/Rice prices are usually lowest in .* and highest in July/);
    expect(outlook).toMatchObject({ years: 9, peakMonth: 7 });
    expect(outlook.lowMonth).toEqual(expect.any(Number));
    expect(outlook.nextMonth).toBeUndefined();
    expect(outlook.twoMonths).toBeUndefined();
    expect(outlook.disclaimer).toMatch(/not a promise/);
    // And for a crop with no records the same fields are there, null, so the page reads nothing from them.
    const none = (await send('GET', '/api/prices/crop/TOMATO')).json().outlook;
    expect(none).toMatchObject({ text: null, years: null, peakMonth: null, lowMonth: null, status: 'not_enough_data' });
  });
});

describe('GET /api/outlook/supply and /demand', () => {
  it('answer with their own gates and no names', async () => {
    const supply = (await send('GET', '/api/outlook/supply?commodity=YAM')).json();
    expect(supply.reported).toMatchObject({ kind: 'supply', status: 'not_enough_data', nature: 'reported', method: 'reported_ready_dates' });
    expect(supply.farmersSay).toMatchObject({ kind: 'supply', status: 'not_enough_data', method: 'farmer_intentions' });
    expect(supply.disclaimer).toMatch(/not a promise/);
    const demand = (await send('GET', '/api/outlook/demand?commodity=YAM&regionCode=ASHANTI')).json();
    expect(demand.requests).toMatchObject({ kind: 'demand', status: 'not_enough_data', method: 'open_requests' });
    expect(demand.cadence).toMatchObject({ status: 'not_enough_data', method: 'buyer_cadence', forecastLogId: null });
    expect((await send('GET', '/api/outlook/supply?commodity=YAM&regionCode=ATLANTIS')).statusCode).toBe(404);
  });
});

describe('admin outlook switches', () => {
  it('needs staff', async () => {
    expect((await send('GET', '/api/admin/outlook-switches')).statusCode).toBe(401);
    const stranger = testLoginToken('auth-stranger-os', '+233200000779');
    expect((await send('GET', '/api/admin/outlook-switches', stranger)).statusCode).toBe(403);
    expect((await send('POST', '/api/admin/outlook-switches', stranger, { commodityCode: 'MAIZE', kind: 'price', suppressed: true, note: 'trying' })).statusCode).toBe(403);
  });

  it('needs a reason, then hides the outlook for that crop and kind until it is switched back', async () => {
    const body = { commodityCode: 'maize', kind: 'price', suppressed: true };
    expect((await send('POST', '/api/admin/outlook-switches', admin(), body)).statusCode).toBe(400);
    expect((await send('POST', '/api/admin/outlook-switches', admin(), { ...body, note: ' ' })).statusCode).toBe(400);
    expect((await send('POST', '/api/admin/outlook-switches', admin(), { ...body, kind: 'weather', note: 'no such kind' })).statusCode).toBe(400);
    expect((await send('POST', '/api/admin/outlook-switches', admin(), { ...body, commodityCode: 'NOPE', note: 'unknown crop' })).statusCode).toBe(404);

    const set = await send('POST', '/api/admin/outlook-switches', admin(), { ...body, note: 'The source looks wrong this week' });
    expect(set.statusCode).toBe(200);
    expect(set.json().switch).toMatchObject({ commodityCode: 'MAIZE', kind: 'price', suppressed: true, note: 'The source looks wrong this week', reviewer: 'admin:auth-admin-1' });

    const hidden = (await send('GET', '/api/outlook/price?commodity=MAIZE')).json().outlook;
    expect(hidden).toMatchObject({ status: 'not_applicable', reasonKeys: ['outlook.reason.suppressed'] });
    // The crop page reads the same gated outlook.
    expect((await send('GET', '/api/prices/crop/MAIZE')).json().outlook).toMatchObject({ status: 'not_applicable', text: null });
    // Only the price outlook for maize is off.
    expect((await send('GET', '/api/outlook/supply?commodity=MAIZE')).json().reported.status).toBe('not_enough_data');

    const listed = (await send('GET', '/api/admin/outlook-switches', admin())).json().switches;
    expect(listed).toEqual([expect.objectContaining({ commodityCode: 'MAIZE', kind: 'price', suppressed: true })]);

    await send('POST', '/api/admin/outlook-switches', admin(), { ...body, suppressed: false, note: 'Source checked, back on' });
    expect((await send('GET', '/api/outlook/price?commodity=MAIZE')).json().outlook.status).toBe('not_enough_data');
  });
});

describe('GET /api/buyer/outlook/cadence', () => {
  it('is for a signed-in buyer only, and gives them theirs alone', async () => {
    expect((await send('GET', '/api/buyer/outlook/cadence')).statusCode).toBe(401);
    const farmer = await registerFarmer({ phone: '+233209990111', name: 'Cadence Farmer', regionCode: 'ASHANTI' });
    const farmerToken = await testToken('farmer', farmer.id, farmer.phone);
    expect([401, 403]).toContain((await send('GET', '/api/buyer/outlook/cadence', farmerToken)).statusCode); // a farmer is not a buyer
    const res = await send('GET', '/api/buyer/outlook/cadence', await testBuyerToken());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ cadences: [], notEnough: [], disclaimerKey: 'outlook.disclaimer' });
  });
});

describe('the sweep scores outlooks that have come due, once a day', () => {
  it('marks a due outlook with what happened and leaves a later one alone', async () => {
    const soy = getCommodityByCode('SOYBEAN').id;
    const now = Date.now();
    const due = await logForecast({ kind: 'supply', commodityId: soy, method: 'reported-ready-dates-v1', status: 'ok', issuedAt: now - 20 * DAY, targetAt: now - DAY, point: 0, payload: { horizon: { from: now - 20 * DAY, to: now - DAY } } });
    const later = await logForecast({ kind: 'supply', commodityId: soy, method: 'reported-ready-dates-v1', status: 'ok', issuedAt: now, targetAt: now + 20 * DAY, point: 0, payload: { horizon: { from: now, to: now + 20 * DAY } } });
    await sweepOnce(now);
    const scored = (await db.select().from(schema.forecastLog).where(eq(schema.forecastLog.id, due.id)))[0]!;
    expect(scored.resolvedAt).not.toBeNull();
    expect(scored.actual).toBe(0);
    expect((await db.select().from(schema.forecastLog).where(eq(schema.forecastLog.id, later.id)))[0]!.resolvedAt).toBeNull();
  });
});

// ── The phone ───────────────────────────────────────────────────────────────

async function dial(phone: string, inputs: string[]): Promise<string[]> {
  const sessionId = `test-${Math.random().toString(36).slice(2)}`;
  const responses: string[] = [await handleUssdRequest({ sessionId, phoneNumber: phone, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    responses.push(await handleUssdRequest({ sessionId, phoneNumber: phone, text: history.join('*') }));
    if (responses[responses.length - 1]!.startsWith('END')) break;
  }
  return responses;
}

describe('USSD: "what I will have"', () => {
  const PHONE = '+233209990222';
  beforeAll(async () => {
    await registerFarmer({ phone: PHONE, name: 'Intent Farmer', regionCode: 'ASHANTI' });
  });

  it('is a line on the farmer’s home screen until she has answered, then goes away for a month', async () => {
    const [home] = await dial(PHONE, []);
    expect(home).toContain('11. What I will have');
    const done = await dial(PHONE, ['11', '1', '1', '10']); // maize, next month, 10 bags
    expect(done[1]).toContain('Which crop will you have?');
    expect(done[2]).toContain('Will you have Maize to sell?');
    expect(done[2]).toContain('1. Next month');
    expect(done[2]).toContain('2. In two months');
    expect(done[2]).toContain('3. Not planting');
    expect(done[3]).toMatch(/About how many .*\?/);
    expect(done[4]!.startsWith('END')).toBe(true);
    expect(done[4]).toMatch(/Noted: about 10 .* of Maize for [A-Z][a-z]+\./);
    const rows = await db.select().from(schema.supplyIntentions);
    const mine = rows.filter((r) => r.status === 'planned' && r.expectedKg === 1000);
    expect(mine).toHaveLength(1);
    const [again] = await dial(PHONE, []);
    expect(again).not.toContain('What I will have');
  });

  it('records "not planting" and refuses a number that is not one', async () => {
    const none = await dial(PHONE, ['11', '2', '3']); // groundnut? the second crop; "not planting"
    expect(none[3]!.startsWith('END')).toBe(true);
    expect(none[3]).toContain('not planting');
    const typo = await dial(PHONE, ['11', '1', '2', 'lots']);
    expect(typo[4]).toContain('Invalid choice');
    expect(typo[4]).toMatch(/About how many/);
  });
});
