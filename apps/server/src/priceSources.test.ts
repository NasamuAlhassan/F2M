import { db, getFetch, schema } from '@ftm/core';
import { testLoginToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from './buildServer';
import { sweepOnce } from './jobs/sweep';

/** The admin view of published price sources and the forced fetch. No network: global fetch is a stand-in. */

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

let requested: string[];
beforeEach(async () => {
  requested = [];
  vi.stubEnv('PRICE_FETCH', 'on');
  vi.stubEnv('F2M_SIM', '');
  vi.stubGlobal('fetch', async (input: string | URL) => {
    requested.push(String(input));
    return new Response('Forbidden', { status: 403 }); // the site refuses: the simplest honest answer, and it must not be retried
  });
  await db.delete(schema.sourceFetches);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('admin price sources', () => {
  it('needs staff', async () => {
    expect((await send('GET', '/api/admin/price-sources')).statusCode).toBe(401);
    const stranger = testLoginToken('auth-stranger-ps', '+233200000778');
    expect((await send('GET', '/api/admin/price-sources', stranger)).statusCode).toBe(403);
    expect((await send('POST', '/api/admin/price-sources/mofa-srid/fetch', stranger, { note: 'try it' })).statusCode).toBe(403);
    expect((await send('POST', '/api/admin/price-sources/mofa-srid/fetch', undefined, { note: 'try it' })).statusCode).toBe(401);
    expect(requested).toHaveLength(0);
  });

  it('lists the two fetched sources and the World Bank as a manual one', async () => {
    const res = await send('GET', '/api/admin/price-sources', admin());
    expect(res.statusCode).toBe(200);
    const { sources, fetchEnabled } = res.json();
    expect(fetchEnabled).toBe(true);
    expect(sources.map((s: { source: string; manual: boolean }) => [s.source, s.manual])).toEqual([
      ['mofa-srid', false],
      ['wfp-hdx', false],
      ['worldbank', true],
    ]);
    expect(sources[0]).toMatchObject({ lastRunAt: null, lastOkAt: null, lastRows: null, lastDataDate: null, lastError: null });
    expect(sources[2].note).toMatch(/login/);
  });

  it('a forced fetch needs a note, and says what happened', async () => {
    expect((await send('POST', '/api/admin/price-sources/mofa-srid/fetch', admin(), {})).statusCode).toBe(400);
    expect((await send('POST', '/api/admin/price-sources/mofa-srid/fetch', admin(), { note: ' ' })).statusCode).toBe(400);
    expect(requested).toHaveLength(0);

    const res = await send('POST', '/api/admin/price-sources/mofa-srid/fetch', admin(), { note: 'Checking after the new file' });
    expect(res.statusCode).toBe(200);
    expect(res.json().outcome).toMatchObject({ source: 'mofa-srid', status: 'error' });
    expect(requested).toEqual(['https://srid.mofa.gov.gh/node/18']); // one request, not retried
    expect(await getFetch('mofa-srid')).toMatchObject({ lastError: expect.stringMatching(/403/), lastOkAt: null });

    const listed = (await send('GET', '/api/admin/price-sources', admin())).json().sources[0];
    expect(listed.lastError).toMatch(/403/);
    expect(listed.lastRunAt).toEqual(expect.any(Number));

    // Forced means the 20-hour gap does not apply: a second press fetches again.
    await send('POST', '/api/admin/price-sources/mofa-srid/fetch', admin(), { note: 'Once more' });
    expect(requested).toHaveLength(2);
  });

  it('the World Bank cannot be fetched, and an unknown source is not found', async () => {
    expect((await send('POST', '/api/admin/price-sources/worldbank/fetch', admin(), { note: 'please' })).statusCode).toBe(400);
    expect((await send('POST', '/api/admin/price-sources/nope/fetch', admin(), { note: 'please' })).statusCode).toBe(404);
    expect(await getFetch('worldbank')).toBeUndefined();
    expect(requested).toHaveLength(0);
  });

  it('does nothing when fetching is off, and on the practice server', async () => {
    vi.stubEnv('PRICE_FETCH', 'off');
    const off = await send('POST', '/api/admin/price-sources/mofa-srid/fetch', admin(), { note: 'Trying while off' });
    expect(off.statusCode).toBe(409);
    expect(off.json().outcome).toMatchObject({ status: 'skipped', reason: 'off' });
    expect((await send('GET', '/api/admin/price-sources', admin())).json().fetchEnabled).toBe(false);

    vi.stubEnv('PRICE_FETCH', 'on');
    vi.stubEnv('F2M_SIM', '1');
    const sim = await send('POST', '/api/admin/price-sources/wfp-hdx/fetch', admin(), { note: 'Trying on practice' });
    expect(sim.statusCode).toBe(409);
    expect(sim.json().outcome).toMatchObject({ reason: 'practice' });
    expect(requested).toHaveLength(0);
    expect(await getFetch('wfp-hdx')).toBeUndefined();
  });
});

describe('the sweep', () => {
  it('starts no fetch when PRICE_FETCH is off or the server is the practice one', async () => {
    vi.stubEnv('PRICE_FETCH', 'off');
    await sweepOnce(Date.now(), { alerts: false });
    vi.stubEnv('PRICE_FETCH', 'on');
    vi.stubEnv('F2M_SIM', '1');
    await sweepOnce(Date.now(), { alerts: false });
    await new Promise((r) => setTimeout(r, 50));
    expect(requested).toHaveLength(0);
  });

  it('starts the fetch in the background when it is on, one source per sweep, and the sweep still ends cleanly', async () => {
    await expect(sweepOnce(Date.now(), { alerts: false })).resolves.toBeDefined();
    await vi.waitFor(async () => expect((await getFetch('mofa-srid'))?.lastError).toMatch(/403/));
    expect(requested).toEqual(['https://srid.mofa.gov.gh/node/18']);
    // One slow download per sweep (a server function has 60 seconds): the next sweep takes WFP.
    await sweepOnce(Date.now(), { alerts: false });
    await vi.waitFor(async () => expect((await getFetch('wfp-hdx'))?.lastError).toMatch(/403/));
    expect(requested).toEqual(['https://srid.mofa.gov.gh/node/18', 'https://data.humdata.org/api/3/action/package_show?id=wfp-food-prices-for-ghana']);
    // The sweep after that finds both inside their 20 hours and asks nobody.
    await sweepOnce(Date.now(), { alerts: false });
    await new Promise((r) => setTimeout(r, 50));
    expect(requested).toHaveLength(2);
  });
});
