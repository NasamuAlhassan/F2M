import {
  db,
  decideReport,
  getCommodityByCode,
  placeBid,
  recordPrice,
  registerAccount,
  registerFarmer,
  registerLot,
  schema,
  setDraftLocalesLive,
  submitReport,
  t,
  type PriceReporter,
} from '@ftm/core';
import { acceptFor, testBuyer, testLoginToken } from '@ftm/core/testing';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { handleUssdRequest } from './ussd/index';

/** The daily price board, price reporters and their admin. Crops and +2332075xxxxxx numbers here are this file's own. */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});

const DAY = 24 * 60 * 60 * 1000;
let seq = 0;
const phone = () => `+23320750${String(++seq).padStart(4, '0')}`;
const admin = () => testLoginToken('auth-admin-1', '+233200000901');
const send = (method: 'GET' | 'POST', url: string, token?: string, body?: unknown) =>
  app.inject({
    method,
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

/** Appoint a reporter through the admin route; returns their id and a login token. */
async function appoint(regionCode = 'NORTHERN', kind = 'agent', number = phone()) {
  const userId = `auth-reporter-${number}`;
  const res = await send('POST', '/api/admin/reporters', admin(), { phone: number, name: 'Reporter Ama', regionCode, kind, userId, note: 'Hub market agent, Tamale' });
  expect(res.statusCode).toBe(201);
  return { id: res.json().reporter.id as string, phone: number, token: testLoginToken(userId, number) };
}

const report = (token: string, over: Record<string, unknown> = {}) =>
  send('POST', '/api/prices/report', token, { commodityCode: 'SORGHUM', regionCode: 'NORTHERN', market: 'Tamale Aboabo', unitCode: 'BAG_100KG', price: 50_000, ...over });

const boardRow = async (code: string, query = 'regionCode=NORTHERN') => {
  const res = await send('GET', `/api/prices/board?${query}`);
  expect(res.statusCode).toBe(200);
  return { body: res.json(), row: res.json().crops.find((c: { commodityCode: string }) => c.commodityCode === code) };
};

describe('GET /api/prices/board', () => {
  it('is public and answers with every crop, a practice flag and the documented shape', async () => {
    const { body, row } = await boardRow('MAIZE', '');
    expect(body.simulated).toBe(false);
    expect(typeof body.generatedAt).toBe('number');
    expect(body.crops.length).toBeGreaterThanOrEqual(13);
    expect(row).toMatchObject({ commodityCode: 'MAIZE', commodityName: 'Maize', perishable: false, status: 'none', headline: null, change: null, lastConfirmed: null, nearest: null });
    expect(row.lines).toEqual({ observed: null, official: null, estimate: null });
    expect(row.unit).toMatchObject({ code: expect.any(String), kgPerUnit: expect.any(Number) });
    expect(Array.isArray(row.series)).toBe(true);
    expect(row.sentence).toMatch(/no recent reports/);
    expect(row.sparklineSentence).toMatch(/Not enough confirmed days/);
  });

  it('refuses an unknown region', async () => {
    expect((await send('GET', '/api/prices/board?regionCode=ATLANTIS')).statusCode).toBe(404);
  });

  it('keeps GET /api/prices/daily working', async () => {
    const res = await send('GET', '/api/prices/daily');
    expect(res.statusCode).toBe(200);
    expect(res.json().crops.length).toBeGreaterThanOrEqual(13);
  });

  it('reads the crop clock: tomato is perishable, maize is not', async () => {
    const { body } = await boardRow('TOMATO', '');
    expect(body.crops.find((c: { commodityCode: string }) => c.commodityCode === 'TOMATO').perishable).toBe(true);
  });
});

describe('GET /api/prices/reporter/me', () => {
  it('tells a reporter who they are, and says no to anyone else', async () => {
    const p = await appoint();
    const yes = await send('GET', '/api/prices/reporter/me', p.token);
    expect(yes.statusCode).toBe(200);
    expect(yes.json()).toEqual({ kind: 'agent', status: 'active' });
    // A login that was never appointed is not a reporter; no login at all is not signed in.
    expect((await send('GET', '/api/prices/reporter/me', testLoginToken('auth-nobody-1', phone()))).statusCode).toBe(403);
    expect((await send('GET', '/api/prices/reporter/me')).statusCode).toBe(401);
  });
});

describe('reports', () => {
  it('turns three appointed reporters into a confirmed figure, and a held report stays out until a person decides', async () => {
    const people = [await appoint(), await appoint(), await appoint()];
    // Three reports around GHS 5/kg (GHS 500 for a 100 kg bag).
    for (const [i, p] of people.entries()) {
      const res = await report(p.token, { price: 50_000 + i * 500, market: `Tamale Market ${i}` });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ status: 'accepted', reasonKey: 'price.report.reason.accepted' });
    }
    const { row } = await boardRow('SORGHUM');
    expect(row.status).toBe('confirmed');
    expect(row.headline).toMatchObject({ nReporters: 3, nReports: 3, kinds: ['report'] });
    expect(row.headline.pricePerKg).toBe(505);
    expect(row.lines.observed).toMatchObject({ kind: 'report', n: 3, unit: 'kg', ageDays: 0 });
    expect(row.sentence).toContain('3 reports from 3 people');

    // A fourth person quotes 1.7 times the usual: held, and the board does not move.
    const fourth = await appoint();
    const held = await report(fourth.token, { price: 85_000, market: 'Savelugu' });
    expect(held.json()).toMatchObject({ status: 'held', reasonKey: 'price.report.reason.held' });
    expect((await boardRow('SORGHUM')).row.headline.nReporters).toBe(3);

    // Staff see it, decide it with a note, and from then on it counts.
    const queue = (await send('GET', '/api/admin/price-reports?status=held', admin())).json().reports;
    const mine = queue.find((r: { market: string }) => r.market === 'Savelugu');
    expect(mine).toMatchObject({ status: 'held', commodityCode: 'SORGHUM', pricePerKg: 850, reporter: { name: 'Reporter Ama' } });
    expect(mine.ratio).toBeGreaterThan(1.6);
    expect((await send('POST', `/api/admin/price-reports/${mine.id}`, admin(), { to: 'accepted', note: '' })).statusCode).toBe(400);
    expect((await send('POST', `/api/admin/price-reports/${mine.id}`, admin(), { to: 'accepted', note: 'Called the market: a truck shortage' })).statusCode).toBe(200);
    expect((await send('POST', `/api/admin/price-reports/${mine.id}`, admin(), { to: 'rejected', note: 'again' })).statusCode).toBe(409); // already decided
    expect((await boardRow('SORGHUM')).row.headline.nReporters).toBe(4);
    const events = (await db.select().from(schema.priceReporterEvents).where(eq(schema.priceReporterEvents.observationId, mine.id)));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'report_accepted', actor: 'admin:auth-admin-1', note: 'Called the market: a truck shortage' });
  });

  it('rejects a report beyond three times the usual price, and keeps the row as a record', async () => {
    const p = await appoint();
    const res = await report(p.token, { price: 400_000, market: 'Wa' }); // GHS 40/kg against about GHS 5
    expect(res.json()).toMatchObject({ status: 'rejected', reasonKey: 'price.report.reason.rejected' });
    const rejected = (await send('GET', '/api/admin/price-reports?status=rejected', admin())).json().reports;
    expect(rejected.some((r: { market: string }) => r.market === 'Wa')).toBe(true);
    // A rejected row cannot be revived.
    const id = rejected.find((r: { market: string }) => r.market === 'Wa').id;
    expect((await send('POST', `/api/admin/price-reports/${id}`, admin(), { to: 'accepted', note: 'trying' })).statusCode).toBe(409);
  });

  it('is closed to anyone who is not an appointed reporter', async () => {
    expect((await report('')).statusCode).toBe(401);
    expect((await report(testLoginToken('auth-stranger-r', '+233200000777'))).statusCode).toBe(403);
    const r = await appoint();
    const paused = await send('POST', `/api/admin/reporters/${r.id}`, admin(), { status: 'paused', note: 'Quoting from memory' });
    expect(paused.statusCode).toBe(200);
    expect((await report(r.token)).statusCode).toBe(403);
    expect((await send('POST', `/api/admin/reporters/${r.id}`, admin(), { status: 'active', note: 'Retrained' })).statusCode).toBe(200);
    expect((await report(r.token, { market: 'Bolga' })).statusCode).toBe(201);
  });

  it('checks what was reported', async () => {
    const r = await appoint();
    expect((await report(r.token, { unitCode: 'TUBER' })).statusCode).toBe(400); // not a sorghum unit
    expect((await report(r.token, { price: 0 })).statusCode).toBe(400);
    expect((await report(r.token, { price: 1 })).statusCode).toBe(400); // under GHS 0.10/kg
    expect((await report(r.token, { price: 99_999_999 })).statusCode).toBe(400);
    expect((await report(r.token, { observedAt: Date.now() + 2 * DAY })).statusCode).toBe(400); // the future
    expect((await report(r.token, { observedAt: Date.now() - 4 * DAY })).statusCode).toBe(400); // too old
    expect((await report(r.token, { commodityCode: 'NOPE' })).statusCode).toBe(404);
    expect((await report(r.token, { regionCode: 'ATLANTIS' })).statusCode).toBe(404);
    expect((await report(r.token, { market: 'x' })).statusCode).toBe(400);
    // A report from two days ago is fine.
    expect((await report(r.token, { observedAt: Date.now() - 2 * DAY, market: 'Navrongo' })).statusCode).toBe(201);
  });

  it('takes one report per crop per market per day, and forty a day in all', async () => {
    const r = await appoint();
    expect((await report(r.token, { market: 'Walewale' })).statusCode).toBe(201);
    const again = await report(r.token, { market: 'WALEWALE', price: 51_000 });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('REPORT_DUPLICATE');
    // The same crop in another market, or another crop in this one, is a different report.
    expect((await report(r.token, { market: 'Yendi' })).statusCode).toBe(201);
    expect((await report(r.token, { market: 'Walewale', commodityCode: 'MILLET', price: 50_000 })).statusCode).toBe(201);

    const row = (await db.select().from(schema.priceReporters).where(eq(schema.priceReporters.id, r.id)))[0] as PriceReporter;
    for (let i = 0; i < 37; i += 1) await submitReport(row, { commodityCode: 'SORGHUM', regionCode: 'NORTHERN', market: `Capmarket ${i}`, unitCode: 'BAG_100KG', price: 50_000 });
    const over = await report(r.token, { market: 'One Too Many' });
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBe('REPORT_LIMIT');
  });

  it('shows a held report beside the usual price it was held against: its own region\'s when that region has enough', async () => {
    const groundnut = getCommodityByCode('GROUNDNUT');
    const at = Date.now() - DAY;
    for (let i = 0; i < 3; i += 1) {
      await recordPrice({ commodityId: groundnut.id, regionCode: 'NORTHERN', market: `Tamale gn ${i}`, pricePerKg: 500, source: 'market', refId: `gn-north-${i}`, reporterKey: `manual:gn-north-${i}`, observedAt: at });
      await recordPrice({ commodityId: groundnut.id, regionCode: 'VOLTA', market: `Ho gn ${i}`, pricePerKg: 1000, source: 'market', refId: `gn-volta-${i}`, reporterKey: `manual:gn-volta-${i}`, observedAt: at });
    }
    const p = await appoint();
    // GHS 8.50/kg: 1.7 times Northern's usual GHS 5, though under the usual for all of Ghana.
    const held = await report(p.token, { commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', price: 850 * 50, market: 'Tamale Central' });
    expect(held.json().status).toBe('held');
    const queue = (await send('GET', '/api/admin/price-reports?status=held', admin())).json().reports;
    const mine = queue.find((r: { reporter: { id: string } | null }) => r.reporter?.id === p.id);
    expect(mine).toMatchObject({ commodityCode: 'GROUNDNUT', regionCode: 'NORTHERN', usualPerKg: 500 });
    expect(mine.ratio).toBeGreaterThan(1.6);
  });

  it('answers a report in the language the screen asked for', async () => {
    setDraftLocalesLive(true);
    try {
      const p = await appoint();
      const res = await report(p.token, { market: 'Tolon', locale: 'tw' });
      expect(res.statusCode).toBe(201);
      const { reasonKey, message } = res.json();
      expect(reasonKey).toMatch(/^price\.report\.reason\./);
      expect(message).toBe(t('tw', reasonKey));
      expect(message).not.toBe(t('en', reasonKey));
    } finally {
      setDraftLocalesLive(null);
    }
  });

  it('links a new reporter to the web login that already holds their phone', async () => {
    const number = phone();
    await registerAccount({ authUserId: 'auth-acct-reporter-1', phone: number, role: 'buyer', name: 'Abena Buyer', regionCode: 'NORTHERN' });
    // Staff type the number as people say it, with the leading 0, and give no login id.
    const res = await send('POST', '/api/admin/reporters', admin(), { phone: `0${number.slice(4)}`, name: 'Abena', regionCode: 'NORTHERN', kind: 'aggregator', note: 'Buys in Tamale every week' });
    expect(res.statusCode).toBe(201);
    expect(res.json().reporter).toMatchObject({ phone: number, authUserId: 'auth-acct-reporter-1' });
    expect((await report(testLoginToken('auth-acct-reporter-1', number), { market: 'Kumbungu' })).statusCode).toBe(201);
    // A number with no web login yet is still appointed, for the phone menu.
    const bare = await send('POST', '/api/admin/reporters', admin(), { phone: phone(), name: 'Kofi', regionCode: 'NORTHERN', kind: 'driver', note: 'Loads at Tamale' });
    expect(bare.statusCode).toBe(201);
    expect(bare.json().reporter.authUserId).toBeNull();
  });

  it('refuses to add the same phone twice, and says why is needed', async () => {
    const r = await appoint();
    const clash = await send('POST', '/api/admin/reporters', admin(), { phone: r.phone, name: 'Second', regionCode: 'NORTHERN', kind: 'driver', note: 'dup' });
    expect(clash.statusCode).toBe(409);
    const noNote = await send('POST', '/api/admin/reporters', admin(), { phone: phone(), name: 'No Note', regionCode: 'NORTHERN', kind: 'queen' });
    expect(noNote.statusCode).toBe(400);
    expect((await send('GET', '/api/admin/reporters', undefined)).statusCode).toBe(401);
    expect((await send('GET', '/api/admin/reporters', testLoginToken('auth-stranger-r', '+233200000777'))).statusCode).toBe(403);
  });

  it('records every staff step in an append-only trail', async () => {
    const r = await appoint();
    await send('POST', `/api/admin/reporters/${r.id}`, admin(), { reliability: 0.9, note: 'Matches the market queen' });
    await send('POST', `/api/admin/reporters/${r.id}`, admin(), { status: 'paused', note: 'On leave' });
    const events = (await send('GET', `/api/admin/reporters/${r.id}/events`, admin())).json().events;
    expect(events.map((e: { action: string }) => e.action).sort()).toEqual(['added', 'paused', 'reliability']);
    expect(events.every((e: { actor: string; note: string }) => e.actor === 'admin:auth-admin-1' && e.note.length > 2)).toBe(true);
    const list = (await send('GET', '/api/admin/reporters', admin())).json().reporters;
    expect(list.find((x: { id: string }) => x.id === r.id)).toMatchObject({ reliability: 0.9, status: 'paused', weight: 0 });
    // Changing both at once is refused: one change, one reason.
    expect((await send('POST', `/api/admin/reporters/${r.id}`, admin(), { status: 'active', reliability: 0.2, note: 'both' })).statusCode).toBe(400);
  });

  it('weights a new reporter lower than an old one on the board', async () => {
    // Two old reporters say 100 and one brand-new says 130: the new voice (weight 0.25 x 0.75) barely moves the figure.
    const crop = getCommodityByCode('ONION').id;
    const now = Date.now();
    const rampStart = now - 40 * DAY;
    const mk = async (n: number, started: number) => (await db.insert(schema.priceReporters).values({ phone: phone(), name: `R${n}`, regionCode: 'ASHANTI', kind: 'agent', rampStart: started, reliability: 1, addedBy: 'test' }).returning())[0]!;
    const [a, b, c] = [await mk(1, rampStart), await mk(2, rampStart), await mk(3, now)];
    for (const [r, price] of [[a, 100], [b, 100], [c, 130]] as const) {
      await recordPrice({ commodityId: crop, regionCode: 'ASHANTI', pricePerKg: price, source: 'market', dataset: 'reporter', refId: `w-${r.id}`, reporterKey: `reporter:${r.id}`, observedAt: now });
    }
    const { row } = await boardRow('ONION', 'regionCode=ASHANTI');
    expect(row.status).toBe('confirmed');
    expect(row.headline.pricePerKg).toBeLessThanOrEqual(110);
  });
});

describe('who a price is attributed to', () => {
  it('keys a listing by its farmer, an offer by its buyer, and a deal by its contract', async () => {
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone: phone(), name: 'Keyed Farmer', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'COWPEA', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'A', askingPricePerUnit: 110_000 });
    const ask = (await db.select().from(schema.priceObservations).where(and(eq(schema.priceObservations.source, 'ask'), eq(schema.priceObservations.refId, lot.id))))[0]!;
    expect(ask.reporterKey).toBe(`farmer:${farmer.id}`);
    expect(ask.unitCode).toBe('BAG_100KG');

    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 5, pricePerUnit: 100_000 });
    const contract = await acceptFor(farmer.id, lot.id);
    const rows = await db.select().from(schema.priceObservations).where(eq(schema.priceObservations.commodityId, getCommodityByCode('COWPEA').id));
    const deal = rows.find((r) => r.source === 'deal')!;
    expect(deal.reporterKey).toBe(`deal:${contract.id}`);
    expect(rows.every((r) => r.status === 'accepted')).toBe(true);
  });

  it('counts deals between one person\'s own two accounts as nothing', async () => {
    // A farmer and a buyer on the same phone number: three deals between them make no figure.
    // Registration refuses a second role on one phone (D-021), so the pair is written as older data would hold it.
    const same = phone();
    const buyer = (await db.insert(schema.buyers).values({ phone: same, name: 'Self Trader', momoMsisdn: same.slice(1) }).returning())[0]!;
    const farmer = (await db.insert(schema.farmers).values({ phone: same, name: 'Self Trader', regionCode: 'UPPER_EAST', momoMsisdn: same.slice(1) }).returning())[0]!;
    for (let i = 0; i < 3; i += 1) {
      const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SOYBEAN', unitCode: 'BAG_100KG', unitQty: 2, declaredBand: 'A', askingPricePerUnit: 90_000 });
      await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 80_000 });
      await acceptFor(farmer.id, lot.id);
    }
    const { row } = await boardRow('SOYBEAN', 'regionCode=UPPER_EAST');
    expect(['none', 'thin']).toContain(row.status);
    expect(row.headline?.nReporters ?? 0).toBeLessThan(3);
    expect(row.headline?.kinds ?? []).not.toContain('deal');
  });
});

describe('USSD report menu', () => {
  async function dial(number: string, inputs: string[]): Promise<string[]> {
    const sessionId = `rep-${Math.random().toString(36).slice(2)}`;
    const out = [await handleUssdRequest({ sessionId, phoneNumber: number, text: '' })];
    const history: string[] = [];
    for (const input of inputs) {
      history.push(input);
      out.push(await handleUssdRequest({ sessionId, phoneNumber: number, text: history.join('*') }));
      if (out.at(-1)!.startsWith('END')) break;
    }
    return out;
  }

  it('opens straight to the report menu for a reporter\'s number, and sends the report', async () => {
    const r = await appoint('WESTERN_NORTH');
    const first = await dial(r.phone, []);
    expect(first[0]).toContain('Report a price. Which crop?');
    // 1 maize > 1 first unit > market list: no market in this region yet, so only "Another market" > type it > price > send.
    const out = await dial(r.phone, ['1', '1', '1', 'Sefwi Wiawso', '450', '1']);
    expect(out[1]).toContain('Quoted per which unit?');
    expect(out[2]).toContain('1. Another market');
    expect(out[3]).toContain('Type the market name');
    expect(out[4]).toMatch(/Price per .* in GHS/);
    expect(out[5]).toMatch(/Maize, Sefwi Wiawso: GHS 450\.00 per .*\. Send this report\?/);
    expect(out[6]).toMatch(/^END Price report recorded/);
    const stored = (await db.select().from(schema.priceObservations).where(eq(schema.priceObservations.reporterKey, `reporter:${r.id}`)))[0]!;
    expect(stored).toMatchObject({ market: 'Sefwi Wiawso', regionCode: 'WESTERN_NORTH', status: 'accepted', source: 'market', dataset: 'reporter' });
    // Every line of every screen stays short enough for a handset.
    for (const screen of [...first, ...out]) expect(screen.length).toBeLessThanOrEqual(182);
  });

  it('says a far-off report is waiting for a check, and the menu offers the same markets next time', async () => {
    const r = await appoint('WESTERN_NORTH');
    const maize = getCommodityByCode('MAIZE').id;
    const now = Date.now();
    for (let i = 0; i < 4; i += 1) {
      await recordPrice({ commodityId: maize, regionCode: 'WESTERN_NORTH', market: 'Sefwi Wiawso', pricePerKg: 400, source: 'deal', refId: `ussd-base-${r.id}-${i}`, reporterKey: `deal:ussd-${r.id}-${i}`, observedAt: now - i * 1000 });
    }
    const out = await dial(r.phone, ['1', '1', '1', '1000', '1']); // GHS 1,000 per 100 kg bag is GHS 10/kg: 2.5 times the usual
    expect(out[2]).toContain('1. Sefwi Wiawso');
    expect(out[4]).toMatch(/Sefwi Wiawso: GHS 1000\.00/);
    expect(out[5]).toMatch(/^END Report recorded\. It waits for a check/);
  });

  it('is not offered to anyone else', async () => {
    const stranger = await dial('+233209990101', []);
    expect(stranger[0]).not.toContain('Report a price');
    const farmer = await registerFarmer({ phone: phone(), name: 'Plain Farmer', regionCode: 'NORTHERN' });
    const home = await dial(farmer.phone, []);
    expect(home[0]).not.toContain('Report a price');
    expect((await dial(farmer.phone, ['10']))[1]).toContain('Invalid choice');
  });

  it('gives a farmer who is also a reporter one more line on home', async () => {
    const number = phone();
    const farmer = await registerFarmer({ phone: number, name: 'Farmer Reporter', regionCode: 'NORTHERN' });
    await appoint('NORTHERN', 'aggregator', number);
    const home = await dial(farmer.phone, []);
    expect(home[0]).toContain('10. Report a price');
    expect((await dial(farmer.phone, ['10']))[1]).toContain('Which crop?');
  });
});

describe('a decision on a held report', () => {
  it('can only be made on a held report by a person with a note', async () => {
    await expect(decideReport('nope', 'accepted', { reviewer: 'admin:x', note: 'ok then' })).rejects.toThrow();
  });
});
