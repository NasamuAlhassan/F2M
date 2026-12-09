import { createDemand, db, registerBuyer, registerFarmer, registerLot, schema } from '@ftm/core';
import { testBuyer, testBuyerToken, testLoginToken, testToken } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/** The advice routes (docs/plans/intelligence.md, section 6): who may read what, the standing lines, feedback without identity, staff switches. */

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

const RESEARCH = 'Based on published research. Not yet reviewed by a Ghanaian agronomist.';
const ESTIMATE = 'F2M estimate, not an official price.';

describe('GET /api/prices/crop/:code/advice', () => {
  it('is public, carries the standing lines, a source on every item, and no reviewer', async () => {
    const res = await send('GET', '/api/prices/crop/maize/advice?regionCode=ASHANTI');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.standing).toEqual({ research: RESEARCH, estimate: ESTIMATE });
    expect(body).toMatchObject({ commodityCode: 'MAIZE', regionCode: 'ASHANTI', locale: 'en', requestedLocale: 'en' });
    const ids = body.items.map((i: { id: string }) => i.id);
    expect(ids).toContain('maize.dry');
    expect(ids).not.toContain('price.range'); // no real prices: a sample is never a range
    for (const item of body.items) {
      expect(item.source.url).toBeTruthy();
      expect(item.source.readOn).toBeTruthy();
      expect(item).toMatchObject({ reviewedOn: null, reviewState: 'published-research', expiresOn: '2027-06-30' });
      expect(item.standing).toContain(RESEARCH);
      expect(item.text).toBeTruthy();
      expect(item.short).toBeTruthy();
    }
    expect(JSON.stringify(body)).not.toMatch(/"reviewer"/);
  });

  it('answers a drafted language in English, says so, and 404s an unknown crop or place', async () => {
    const res = await send('GET', '/api/prices/crop/maize/advice?locale=tw');
    expect(res.json()).toMatchObject({ requestedLocale: 'tw', locale: 'en' });
    expect((await send('GET', '/api/prices/crop/NOPE/advice')).statusCode).toBe(404);
    expect((await send('GET', '/api/prices/crop/maize/advice?regionCode=ATLANTIS')).statusCode).toBe(404);
  });

  it('never gives a perishable crop advice to keep it for later', async () => {
    for (const code of ['tomato', 'pepper', 'onion', 'plantain', 'cassava']) {
      const body = (await send('GET', `/api/prices/crop/${code}/advice`)).json();
      for (const item of body.items) expect(['season', 'storage']).not.toContain(item.topic);
    }
  });

  it('shows "few prices" and no range for a crop with only sample prices', async () => {
    const body = (await send('GET', '/api/prices/crop/sorghum/advice')).json();
    const ids = body.items.map((i: { id: string }) => i.id);
    expect(ids).toContain('price.thin');
    expect(ids).not.toContain('price.range');
    expect(body.items.find((i: { id: string }) => i.id === 'price.thin').text).not.toMatch(/GHS/);
  });
});

describe('GET /api/farmer/advice and /api/farmer/lots/:id/advice', () => {
  it('needs a farmer login, and reads a farmer\'s own lots', async () => {
    expect((await send('GET', '/api/farmer/advice')).statusCode).toBe(401);
    expect([401, 403]).toContain((await send('GET', '/api/farmer/advice', await testBuyerToken())).statusCode);

    const farmer = await registerFarmer({ phone: '+233207810001', name: 'Advice Owner', regionCode: 'BONO' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: 3, declaredBand: 'B', qualityDeclared: false });
    const token = await testToken('farmer', farmer.id, farmer.phone);

    const all = (await send('GET', '/api/farmer/advice', token)).json();
    expect(all.standing.research).toBe(RESEARCH);
    expect(all.items.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining(['quality.declare', 'groundnut.dry-sort']));

    const one = await send('GET', `/api/farmer/lots/${lot.id}/advice`, token);
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ lotId: lot.id, standing: { research: RESEARCH } });
    expect(one.json().items.find((i: { id: string }) => i.id === 'quality.declare').lotId).toBe(lot.id);
  });

  it("is not found for another farmer's lot, and for a lot that does not exist", async () => {
    const owner = await registerFarmer({ phone: '+233207810002', name: 'Lot Owner', regionCode: 'BONO' });
    const other = await registerFarmer({ phone: '+233207810003', name: 'Someone Else', regionCode: 'BONO' });
    const lot = await registerLot({ farmerId: owner.id, commodityCode: 'MAIZE', unitCode: 'BAG_100KG', unitQty: 2, declaredBand: 'B' });
    const otherToken = await testToken('farmer', other.id, other.phone);
    expect((await send('GET', `/api/farmer/lots/${lot.id}/advice`, otherToken)).statusCode).toBe(404);
    expect((await send('GET', '/api/farmer/lots/no-such-lot/advice', otherToken)).statusCode).toBe(404);
    expect((await send('GET', `/api/farmer/lots/${lot.id}/advice`)).statusCode).toBe(401);
    expect([401, 403]).toContain((await send('GET', `/api/farmer/lots/${lot.id}/advice`, await testBuyerToken())).statusCode);
    const mine = await send('GET', `/api/farmer/lots/${lot.id}/advice`, await testToken('farmer', owner.id, owner.phone));
    expect(mine.statusCode).toBe(200);
    expect(mine.json().items.map((i: { id: string }) => i.id)).toContain('maize.dry');
  });
});

describe('GET /api/buyer/advice and /api/demands/:id/advice', () => {
  it('reads a buyer\'s open requests, and answers 404 for someone else\'s', async () => {
    expect((await send('GET', '/api/buyer/advice')).statusCode).toBe(401);
    const buyer = await testBuyer();
    const demand = await createDemand({ buyerId: buyer.id, commodityCode: 'SORGHUM', quantityKg: 800, minBand: 'B', basePricePerKg: 400, windowStart: Date.now(), windowEnd: Date.now() + 7 * DAY, regionCode: 'UPPER_EAST' });
    const token = await testBuyerToken();

    const all = (await send('GET', '/api/buyer/advice', token)).json();
    expect(all.standing).toEqual({ research: RESEARCH, estimate: ESTIMATE });
    // Nobody has listed this crop in the sim, so the buyer hears 'none listed', not 'about 0 kg from 0 farmers'.
    expect(all.items.map((i: { id: string }) => i.id)).toContain('buyer.no-supply');

    const one = await send('GET', `/api/demands/${demand.id}/advice`, token);
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ demandId: demand.id });
    expect(one.json().items.map((i: { id: string }) => i.id)).toContain('buyer.no-supply');

    const stranger = await registerBuyer({ phone: '+233555810001', name: 'Other Buyer', company: 'Other Ltd', regionCode: 'ASHANTI' });
    const strangerToken = await testToken('buyer', stranger.id, stranger.phone!);
    expect((await send('GET', `/api/demands/${demand.id}/advice`, strangerToken)).statusCode).toBe(404);
    const farmerToken = await testToken('farmer', (await registerFarmer({ phone: '+233207810004', name: 'F', regionCode: 'BONO' })).id, '+233207810004');
    expect([401, 403]).toContain((await send('GET', `/api/demands/${demand.id}/advice`, farmerToken)).statusCode);
  });
});

describe('POST /api/advice/feedback', () => {
  it('needs a login, checks the rule and the note, and stores no phone, name or id', async () => {
    expect((await send('POST', '/api/advice/feedback', undefined, { ruleId: 'maize.dry', rating: 'helpful' })).statusCode).toBe(401);
    const farmer = await registerFarmer({ phone: '+233207810005', name: 'Feedback Farmer', regionCode: 'BONO' });
    const token = await testToken('farmer', farmer.id, farmer.phone);

    const ok = await send('POST', '/api/advice/feedback', token, { ruleId: 'maize.dry', rating: 'wrong', note: 'our maize is dried differently here' });
    expect(ok.statusCode, ok.body).toBe(201);
    const row = (await db.select().from(schema.adviceFeedback).where(eq(schema.adviceFeedback.id, ok.json().id)))[0]!;
    expect(row).toMatchObject({ ruleId: 'maize.dry', ruleVersion: 1, role: 'farmer', rating: 'wrong', note: 'our maize is dried differently here' });
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(farmer.id);
    expect(stored).not.toContain('Feedback Farmer');
    expect(stored).not.toContain('207810005');
    expect(Object.keys(row).sort()).toEqual(['createdAt', 'id', 'note', 'rating', 'role', 'ruleId', 'ruleVersion']);

    // A buyer's verdict is kept as "buyer", nothing more.
    const buyerRes = await send('POST', '/api/advice/feedback', await testBuyerToken(), { ruleId: 'buyer.thin-supply', rating: 'helpful' });
    expect(buyerRes.statusCode).toBe(201);
    const buyerRow = (await db.select().from(schema.adviceFeedback).where(eq(schema.adviceFeedback.id, buyerRes.json().id)))[0]!;
    expect(buyerRow.role).toBe('buyer');

    expect((await send('POST', '/api/advice/feedback', token, { ruleId: 'maize.dry', rating: 'great' })).statusCode).toBe(400);
    expect((await send('POST', '/api/advice/feedback', token, { ruleId: 'maize.dry', rating: 'helpful', note: 'x'.repeat(201) })).statusCode).toBe(400);
    expect((await send('POST', '/api/advice/feedback', token, { ruleId: 'no.such.rule', rating: 'helpful' })).statusCode).toBe(404);
  });
});

describe('staff: the rule list and the switch', () => {
  it('is for staff only', async () => {
    expect((await send('GET', '/api/admin/advice-rules')).statusCode).toBe(401);
    expect([401, 403]).toContain((await send('GET', '/api/admin/advice-rules', await testBuyerToken())).statusCode);
    expect([401, 403]).toContain((await send('POST', '/api/admin/advice-rules/maize.dry/suppress', await testBuyerToken(), { suppressed: true, note: 'no reason given' })).statusCode);
  });

  it('lists every rule with its state, version, source, expiry and ratings, and pulls one at once with a reason', async () => {
    const list = await send('GET', '/api/admin/advice-rules', admin());
    expect(list.statusCode).toBe(200);
    const body = list.json();
    expect(body.rules).toHaveLength(13);
    expect(body.standing.research).toBe(RESEARCH);
    expect(body.rules.find((r: { id: string }) => r.id === 'maize.dry')).toMatchObject({
      state: 'live',
      serving: true,
      version: 1,
      reviewer: null,
      reviewedOn: null,
      expiresOn: '2027-06-30',
      feedback: expect.objectContaining({ helpful: expect.any(Number), not_helpful: expect.any(Number), wrong: expect.any(Number) }),
      source: expect.objectContaining({ url: expect.stringContaining('agris.fao.org') }),
    });

    expect((await send('POST', '/api/admin/advice-rules/maize.dry/suppress', admin(), { suppressed: true })).statusCode).toBe(400); // a note is required
    expect((await send('POST', '/api/admin/advice-rules/maize.dry/suppress', admin(), { suppressed: true, note: 'ab' })).statusCode).toBe(400);
    expect((await send('POST', '/api/admin/advice-rules/no.such/suppress', admin(), { suppressed: true, note: 'not a rule' })).statusCode).toBe(404);

    const pulled = await send('POST', '/api/admin/advice-rules/maize.dry/suppress', admin(), { suppressed: true, note: 'a reader said the wording is unclear' });
    expect(pulled.statusCode).toBe(200);
    expect(pulled.json().rule).toMatchObject({ ruleId: 'maize.dry', suppressed: true, reviewer: 'admin:auth-admin-1' });

    const crop = (await send('GET', '/api/prices/crop/maize/advice')).json();
    expect(crop.items.map((i: { id: string }) => i.id)).not.toContain('maize.dry');
    const after = (await send('GET', '/api/admin/advice-rules', admin())).json();
    expect(after.rules.find((r: { id: string }) => r.id === 'maize.dry')).toMatchObject({ state: 'suppressed', serving: false, suppression: { note: 'a reader said the wording is unclear' } });

    await send('POST', '/api/admin/advice-rules/maize.dry/suppress', admin(), { suppressed: false, note: 'wording clarified' });
    expect((await send('GET', '/api/prices/crop/maize/advice')).json().items.map((i: { id: string }) => i.id)).toContain('maize.dry');
    expect(await db.select().from(schema.adviceSwitches)).toHaveLength(1);
  });
});
