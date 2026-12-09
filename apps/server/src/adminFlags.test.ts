import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, registerFarmer, schema } from '@ftm/core';
import { testBuyerToken, testLoginToken } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './buildServer';
import { sweepOnce } from './jobs/sweep';

/**
 * Risk flags for F2M's reviewers (docs/plans/intelligence.md, section 7). The routes are staff-only, a flag is a
 * question, and nothing here changes the person or the records a flag names. Farmers on +2332074975xx are this file's own.
 */

const ADMIN = '+233200000901';
let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074975${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  vi.stubEnv('RISK_FLAGS', 'shadow');
  await db.delete(schema.flagEvents);
  await db.delete(schema.riskFlags);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const adminToken = () => testLoginToken('auth-admin-1', ADMIN);
const send = (method: string, url: string, token?: string, body?: unknown) =>
  app.inject({
    method: method as 'GET',
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

async function makeFlag(over: Partial<typeof schema.riskFlags.$inferInsert> = {}) {
  const row = (
    await db
      .insert(schema.riskFlags)
      .values({
        rule: 'R15_unreachable',
        category: 'help',
        severity: 'review',
        subjectKind: 'farmer',
        subjectId: 'someone',
        sentence: JSON.stringify({ key: 'risk.sentence.R15', params: { calls: 3, days: 2 } }),
        evidence: '{"liveOrders":1}',
        minimumEvidence: '{"failedCalls":3}',
        found: '{"count":3}',
        harmlessExplanations: JSON.stringify([{ key: 'poor_signal', state: 'unknown' }]),
        suggestedActions: JSON.stringify(['risk.action.try_other_time']),
        status: 'open',
        shadow: false,
        dedupeKey: `t:${Math.random()}`,
        ...over,
      })
      .returning()
  )[0]!;
  await db.insert(schema.flagEvents).values({ flagId: row.id, at: row.createdAt, kind: 'opened', toStatus: 'open', reviewer: 'system' });
  return row;
}

describe('who may see flags', () => {
  it('only a listed reviewer: no token, a bad token, a buyer and a stranger are all turned away on every route', async () => {
    const flag = await makeFlag();
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/api/admin/flags'],
      ['GET', `/api/admin/flags/${flag.id}`],
      ['GET', '/api/admin/people/farmer/someone/flags'],
      ['POST', `/api/admin/flags/${flag.id}`, { to: 'dismissed', note: 'fine' }],
      ['POST', '/api/admin/flags/run', {}],
    ];
    for (const [method, url, body] of routes) {
      expect((await send(method, url, undefined, body)).statusCode, `${method} ${url} no token`).toBe(401);
      expect((await send(method, url, 'not-a-token', body)).statusCode, `${method} ${url} bad token`).toBe(401);
      expect((await send(method, url, await testBuyerToken(), body)).statusCode, `${method} ${url} buyer`).toBe(403);
      expect((await send(method, url, testLoginToken('auth-stranger', ADMIN), body)).statusCode, `${method} ${url} stranger`).toBe(403);
    }
    expect((await db.select().from(schema.riskFlags).where(eq(schema.riskFlags.id, flag.id)))[0]!.status).toBe('open');
  });

  it('has no way to change, replace or delete a flag, or to reach one from a farmer or buyer login', async () => {
    const flag = await makeFlag();
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      expect((await send(method, `/api/admin/flags/${flag.id}`, adminToken(), { to: 'dismissed', note: 'nope' })).statusCode, method).toBe(404);
    }
    expect((await db.select().from(schema.riskFlags)).length).toBe(1);
    // The farmer-facing and buyer-facing API has no flags at all.
    for (const url of ['/api/flags', '/api/me/flags', '/api/farmer/flags', '/api/buyer/flags']) {
      expect((await send('GET', url, await testBuyerToken())).statusCode, url).toBe(404);
    }
  });

  it('is written with exactly the routes it says: GET and POST on flags, and GET on a person\'s flags', () => {
    const text = readFileSync(fileURLToPath(new URL('./routes/api/adminFlags.ts', import.meta.url)), 'utf8');
    const routes = [...text.matchAll(/app\.(\w+)\(\s*'([^']+)'/g)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`).sort();
    expect(routes).toEqual(['GET /admin/flags', 'GET /admin/flags/:id', 'GET /admin/people/:kind/:id/flags', 'POST /admin/flags/:id', 'POST /admin/flags/run'].sort());
    expect(text.match(/preHandler: \[app\.authAdmin\]/g)).toHaveLength(5);
  });
});

describe('listing', () => {
  it('lists open flags newest first with plain sentences, filters, and pages with a cursor', async () => {
    const now = Date.now();
    await makeFlag({ subjectId: 'a', createdAt: now - 3000 });
    await makeFlag({ subjectId: 'b', createdAt: now - 2000, severity: 'urgent', category: 'system', rule: 'R4_double_committed', subjectKind: 'lot', sentence: JSON.stringify({ key: 'risk.sentence.R4', params: { orderedKg: 1600, listedKg: 1000, orders: 2 } }) });
    await makeFlag({ subjectId: 'c', createdAt: now - 1000, status: 'dismissed', closedAt: now });
    const all = (await send('GET', '/api/admin/flags', adminToken())).json();
    expect(all.mode).toBe('shadow');
    expect(all.flags.map((f: { subject: { id: string } }) => f.subject.id)).toEqual(['c', 'b', 'a']);
    const four = all.flags.find((f: { subject: { id: string } }) => f.subject.id === 'b');
    expect(four).toMatchObject({ rule: 'R4_double_committed', severity: 'urgent', category: 'system', status: 'open', shadow: false });
    expect(four.sentence).toContain('1600 kg');
    expect(four.suggestedActions[0].label).toBeTruthy();
    expect(four.harmlessExplanations[0]).toMatchObject({ key: 'poor_signal', state: 'unknown' });

    expect((await send('GET', '/api/admin/flags?status=open', adminToken())).json().flags).toHaveLength(2);
    expect((await send('GET', '/api/admin/flags?severity=urgent', adminToken())).json().flags).toHaveLength(1);
    expect((await send('GET', '/api/admin/flags?category=help&status=open', adminToken())).json().flags).toHaveLength(1);
    expect((await send('GET', '/api/admin/flags?rule=R4_double_committed', adminToken())).json().flags).toHaveLength(1);
    expect((await send('GET', '/api/admin/flags?subjectKind=lot', adminToken())).json().flags).toHaveLength(1);
    expect((await send('GET', '/api/admin/flags?subjectId=a', adminToken())).json().flags).toHaveLength(1);
    expect((await send('GET', '/api/admin/flags?severity=bogus', adminToken())).statusCode).toBe(400);

    const page1 = (await send('GET', '/api/admin/flags?limit=2', adminToken())).json();
    expect(page1.flags).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = (await send('GET', `/api/admin/flags?limit=2&cursor=${page1.nextCursor}`, adminToken())).json();
    expect(page2.flags.map((f: { subject: { id: string } }) => f.subject.id)).toEqual(['a']);
    expect(page2.nextCursor).toBeNull();
    expect((await send('GET', '/api/admin/flags?cursor=garbage', adminToken())).statusCode).toBe(400);
  });

  it('keeps shadow flags out of every answer unless ?shadow=1 asks for them', async () => {
    const shadowed = await makeFlag({ subjectId: 'shadowed', shadow: true });
    await makeFlag({ subjectId: 'shown', shadow: false });
    expect((await send('GET', '/api/admin/flags', adminToken())).json().flags.map((f: { subject: { id: string } }) => f.subject.id)).toEqual(['shown']);
    expect((await send('GET', '/api/admin/flags?shadow=1', adminToken())).json().flags.map((f: { subject: { id: string } }) => f.subject.id)).toEqual(['shadowed']);
    expect((await send('GET', '/api/admin/flags?shadow=0', adminToken())).json().flags).toHaveLength(1);
    expect((await send('GET', `/api/admin/flags/${shadowed.id}`, adminToken())).statusCode).toBe(404);
    expect((await send('GET', `/api/admin/flags/${shadowed.id}?shadow=1`, adminToken())).statusCode).toBe(200);
  });
});

describe('one flag and its history', () => {
  it('shows the evidence, what was needed, what would explain it harmlessly, and the events oldest first', async () => {
    const flag = await makeFlag();
    const res = await send('GET', `/api/admin/flags/${flag.id}`, adminToken());
    expect(res.statusCode).toBe(200);
    const body = res.json().flag;
    expect(body).toMatchObject({ id: flag.id, evidence: { liveOrders: 1 }, minimumEvidence: { failedCalls: 3 }, found: { count: 3 }, status: 'open' });
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({ kind: 'opened', reviewer: 'system' });
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    expect((await send('GET', '/api/admin/flags/no-such-flag', adminToken())).statusCode).toBe(404);
  });

  it('lists every flag about a person, closed ones too, with those on their lots and orders; farmers and buyers only', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Flag Farmer', regionCode: 'NORTHERN' });
    await makeFlag({ subjectKind: 'farmer', subjectId: farmer.id });
    await makeFlag({ subjectKind: 'farmer', subjectId: farmer.id, status: 'dismissed', closedAt: Date.now() });
    await makeFlag({ subjectKind: 'farmer', subjectId: 'someone-else' });
    const res = await send('GET', `/api/admin/people/farmer/${farmer.id}/flags`, adminToken());
    expect(res.statusCode).toBe(200);
    expect(res.json().flags).toHaveLength(2);
    expect((await send('GET', `/api/admin/people/driver/${farmer.id}/flags`, adminToken())).statusCode).toBe(400);
    await makeFlag({ subjectKind: 'farmer', subjectId: farmer.id, shadow: true });
    expect((await send('GET', `/api/admin/people/farmer/${farmer.id}/flags`, adminToken())).json().flags).toHaveLength(2);
    expect((await send('GET', `/api/admin/people/farmer/${farmer.id}/flags?shadow=1`, adminToken())).json().flags).toHaveLength(1);
  });
});

describe('moving a flag', () => {
  it('records who, what and why, and nothing about the person changes', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Untouched Farmer', regionCode: 'NORTHERN' });
    const flag = await makeFlag({ subjectKind: 'farmer', subjectId: farmer.id });
    const before = JSON.stringify([await db.select().from(schema.farmers), await db.select().from(schema.lots), await db.select().from(schema.contracts), await db.select().from(schema.buyers)]);

    const review = await send('POST', `/api/admin/flags/${flag.id}`, adminToken(), { to: 'in_review', note: 'calling her tomorrow' });
    expect(review.statusCode).toBe(200);
    expect(review.json().flag).toMatchObject({ status: 'in_review', closedAt: null });
    const done = await send('POST', `/api/admin/flags/${flag.id}`, adminToken(), { to: 'dismissed', note: 'her phone was charging' });
    expect(done.json().flag).toMatchObject({ status: 'dismissed' });
    expect(done.json().flag.closedAt).toBeGreaterThan(0);

    const events = (await send('GET', `/api/admin/flags/${flag.id}`, adminToken())).json().flag.events;
    expect(events.map((e: { kind: string; toStatus: string }) => `${e.kind}:${e.toStatus}`)).toEqual(['opened:open', 'status:in_review', 'status:dismissed']);
    expect(events[2]).toMatchObject({ note: 'her phone was charging', reviewer: 'admin:auth-admin-1' });

    expect(JSON.stringify([await db.select().from(schema.farmers), await db.select().from(schema.lots), await db.select().from(schema.contracts), await db.select().from(schema.buyers)])).toBe(before);
  });

  it('refuses a missing note, a status that is not a decision, an unknown flag, and a closed flag', async () => {
    const flag = await makeFlag();
    const post = (body: unknown, id = flag.id) => send('POST', `/api/admin/flags/${id}`, adminToken(), body);
    expect((await post({ to: 'dismissed' })).statusCode).toBe(400);
    expect((await post({ to: 'dismissed', note: ' ' })).statusCode).toBe(400);
    expect((await post({ to: 'open', note: 'back again' })).statusCode).toBe(400);
    expect((await post({ to: 'expired', note: 'close it' })).statusCode).toBe(400);
    expect((await post({ to: 'banned', note: 'no such thing' })).statusCode).toBe(400);
    expect((await post({ to: 'confirmed', note: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await post({ to: 'dismissed', note: 'fine' }, 'no-such-flag')).statusCode).toBe(404);
    expect((await db.select().from(schema.riskFlags).where(eq(schema.riskFlags.id, flag.id)))[0]!.status).toBe('open');

    expect((await post({ to: 'confirmed', note: 'it was real' })).statusCode).toBe(200);
    const again = await post({ to: 'dismissed', note: 'changed my mind' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('FLAG_NOT_MOVABLE');
    expect((await db.select().from(schema.flagEvents).where(eq(schema.flagEvents.flagId, flag.id))).length).toBe(2);
  });
});

describe('running the checks by hand', () => {
  it('says so when the switch is off, and otherwise runs and tells what it did', async () => {
    vi.stubEnv('RISK_FLAGS', 'off');
    const off = await send('POST', '/api/admin/flags/run', adminToken(), {});
    expect(off.statusCode).toBe(409);
    expect(off.json().error.code).toBe('FLAGS_OFF');

    vi.stubEnv('RISK_FLAGS', 'on');
    const on = await send('POST', '/api/admin/flags/run', adminToken(), { note: 'checking the rules' });
    expect(on.statusCode, on.body).toBe(200);
    expect(on.json().result).toMatchObject({ mode: 'on', ran: true, failed: [] });
    expect((await send('POST', '/api/admin/flags/run', adminToken(), {})).statusCode).toBe(200);
  });
});

describe('what a response may contain', () => {
  it('holds ids, counts and plain sentences, and no phone number or name', async () => {
    const farmer = await registerFarmer({ phone: phone(), name: 'Secret Name Farmer', regionCode: 'NORTHERN' });
    const flag = await makeFlag({ subjectKind: 'farmer', subjectId: farmer.id });
    const bodies = [
      (await send('GET', '/api/admin/flags', adminToken())).body,
      (await send('GET', `/api/admin/flags/${flag.id}`, adminToken())).body,
      (await send('GET', `/api/admin/people/farmer/${farmer.id}/flags`, adminToken())).body,
    ].join('\n');
    expect(bodies).toContain(farmer.id);
    expect(bodies).not.toContain(farmer.phone.replace('+', ''));
    expect(bodies).not.toContain('Secret Name');
  });
});

describe('in the sweep', () => {
  it('runs the risk checks in shadow mode without stopping the rest, and does nothing when switched off', async () => {
    vi.stubEnv('RISK_FLAGS', 'off');
    const quiet = await sweepOnce(Date.now() + 10 * 3_600_000, { alerts: false });
    expect(quiet).toBeTruthy();
    vi.stubEnv('RISK_FLAGS', 'shadow');
    const result = await sweepOnce(Date.now() + 11 * 3_600_000, { alerts: false });
    expect(result).toBeTruthy();
    // Whatever it stored is in shadow: nobody but a reviewer who asks sees it.
    expect((await db.select().from(schema.riskFlags)).every((f) => f.shadow)).toBe(true);
  });
});
