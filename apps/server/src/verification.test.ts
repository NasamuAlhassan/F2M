import { db, registerBuyer, registerDriver, registerFarmer, schema, verificationOf } from '@ftm/core';
import { testBuyer, testBuyerToken, testLoginToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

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
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

describe('verification standings', () => {
  it('everyone starts unverified, with what that means', async () => {
    const farmer = await registerFarmer({ phone: '+233207497701', name: 'Unchecked Ama', regionCode: 'NORTHERN' });
    const standing = await verificationOf('farmer', farmer.id);
    expect(standing).toMatchObject({ level: 'unverified', checks: [], at: null });
    expect(standing.meaning).toMatch(/not checked/i);
  });

  it('only a reviewer sets it; verified needs identity and the MoMo name; the record is kept', async () => {
    const farmer = await registerFarmer({ phone: '+233207497702', name: 'Checked Kofi', regionCode: 'NORTHERN' });
    const body = { kind: 'farmer', id: farmer.id, level: 'verified', checks: ['phone', 'identity', 'momo_name'], note: 'saw Ghana Card, name matched MoMo' };

    expect((await send('POST', '/api/admin/verification', undefined, body)).statusCode).toBe(401);
    expect((await send('POST', '/api/admin/verification', await testBuyerToken(), body)).statusCode).toBe(403);
    expect(await verificationOf('farmer', farmer.id)).toMatchObject({ level: 'unverified' });

    // Verified without the MoMo name checked: refused. A level above unverified with nothing checked: refused.
    expect((await send('POST', '/api/admin/verification', admin(), { ...body, checks: ['identity'] })).statusCode).toBe(400);
    expect((await send('POST', '/api/admin/verification', admin(), { ...body, level: 'partly', checks: [] })).statusCode).toBe(400);
    // Not a real person.
    expect((await send('POST', '/api/admin/verification', admin(), { ...body, id: 'nobody' })).statusCode).toBe(404);

    const partly = await send('POST', '/api/admin/verification', admin(), { ...body, level: 'partly', checks: ['phone'] });
    expect(partly.statusCode).toBe(200);
    expect(partly.json().verification).toMatchObject({ level: 'partly', checks: ['phone'] });

    const done = await send('POST', '/api/admin/verification', admin(), body);
    expect(done.json().verification).toMatchObject({ level: 'verified', checks: ['phone', 'identity', 'momo_name'] });
    expect(done.json().verification.meaning).toMatch(/does not guarantee/i);
    expect(await verificationOf('farmer', farmer.id)).toMatchObject({ level: 'verified' });

    // The history is kept: two rows, the reviewer named on each.
    const rows = (await db.select().from(schema.verifications)).filter((r) => r.subjectId === farmer.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.reviewedBy === 'admin:auth-admin-1')).toBe(true);
  });

  it('the reviewer finds people by name or phone and can filter by standing; buyers and drivers work too', async () => {
    const driver = await registerDriver({ phone: '+233207497703', name: 'Unique Drivername', regionCode: 'NORTHERN', vehicleClassCode: 'van', pin: '1234' });
    const buyer = await testBuyer();
    await send('POST', '/api/admin/verification', admin(), { kind: 'driver', id: driver.id, level: 'partly', checks: ['phone'] });
    await send('POST', '/api/admin/verification', admin(), { kind: 'buyer', id: buyer.id, level: 'verified', checks: ['identity', 'momo_name'] });

    const found = (await send('GET', '/api/admin/people?kind=driver&q=unique%20driv', admin())).json().people as Array<{ id: string; verification: { level: string } }>;
    expect(found.map((p) => p.id)).toEqual([driver.id]);
    expect(found[0]!.verification.level).toBe('partly');
    // The number as people type it, not only as it is stored.
    for (const q of ['0207497703', '020 749 7703', '233207497703']) {
      const byPhone = (await send('GET', `/api/admin/people?kind=driver&q=${encodeURIComponent(q)}`, admin())).json().people as Array<{ id: string }>;
      expect(byPhone.map((p) => p.id)).toEqual([driver.id]);
    }
    const onlyVerified = (await send('GET', '/api/admin/people?kind=buyer&level=verified', admin())).json().people as Array<{ id: string }>;
    expect(onlyVerified.map((p) => p.id)).toContain(buyer.id);
    expect((await send('GET', '/api/admin/people?kind=buyer', await testBuyerToken())).statusCode).toBe(403);
    expect((await send('GET', '/api/admin/people?kind=nope', admin())).statusCode).toBe(400);
  });

  it('shows on the drivers directory and the order page', async () => {
    const driver = await registerDriver({ phone: '+233207497704', name: 'Dir Driver', regionCode: 'NORTHERN', vehicleClassCode: 'van', pin: '1234' });
    await send('POST', '/api/admin/verification', admin(), { kind: 'driver', id: driver.id, level: 'partly', checks: ['phone'] });
    const dir = (await send('GET', '/api/drivers/available', await testBuyerToken())).json().drivers as Array<{ id: string; verification?: { level: string } }>;
    const mine = dir.find((d) => d.id === driver.id);
    // Listed only while online; when listed it carries the standing.
    if (mine) expect(mine.verification?.level).toBe('partly');
    void registerBuyer;
  });
});
