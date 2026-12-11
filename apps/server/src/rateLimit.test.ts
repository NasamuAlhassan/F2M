import { registerBuyer } from '@ftm/core';
import { testToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { SECURITY_HEADERS, WindowLimiter, WRITES_PER_MINUTE } from './rateLimit';

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});

const buyerToken = async (phone: string) => {
  const buyer = await registerBuyer({ phone, name: `Limit Buyer ${phone.slice(-4)}`, regionCode: 'ASHANTI' });
  return testToken('buyer', buyer.id, buyer.phone!);
};

describe('WindowLimiter', () => {
  it('allows the limit, refuses the next, and opens again when the window ends', () => {
    const l = new WindowLimiter(3, 60_000);
    const t0 = 1_000_000;
    expect([l.hit('a', t0), l.hit('a', t0 + 1), l.hit('a', t0 + 2)]).toEqual([null, null, null]);
    expect(l.hit('a', t0 + 30_000)).toBe(30);
    expect(l.hit('b', t0 + 30_000)).toBeNull();
    expect(l.hit('a', t0 + 60_000)).toBeNull();
  });

  it('never says to wait less than a second', () => {
    const l = new WindowLimiter(1, 60_000);
    l.hit('a', 0);
    expect(l.hit('a', 59_999)).toBe(1);
  });

  it('stays bounded under a flood of keys', () => {
    const l = new WindowLimiter(1, 60_000, 100);
    for (let i = 0; i < 1000; i += 1) l.hit(`k${i}`, 0);
    expect((l as unknown as { hits: Map<string, unknown> }).hits.size).toBeLessThanOrEqual(100);
  });
});

describe('security headers', () => {
  it('are on API answers, static files and 404s alike', async () => {
    for (const url of ['/health', '/api/registries', '/no-such-page-here', '/api/no-such-route']) {
      const res = await app.inject({ method: 'GET', url });
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        expect(res.headers[name.toLowerCase()], `${name} on ${url}`).toBe(value);
      }
    }
  });

  it('are on refusals too', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/cases', headers: { 'content-type': 'application/json' }, payload: '{}' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('changes per signed-in person', () => {
  it(`allows ${WRITES_PER_MINUTE} a minute, then answers 429 with Retry-After, for that login only`, async () => {
    const mine = await buyerToken('+233207461201');
    const other = await buyerToken('+233207461202');
    // A change the route then refuses still counts: the limit is on attempts, not successes.
    const change = (token: string) =>
      app.inject({ method: 'POST', url: '/api/cases', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, payload: '{}' });

    for (let i = 0; i < WRITES_PER_MINUTE; i += 1) {
      expect((await change(mine)).statusCode).not.toBe(429);
    }
    const refused = await change(mine);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().error.code).toBe('RATE_LIMITED');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Someone else is not held up, and reading is never limited.
    expect((await change(other)).statusCode).not.toBe(429);
    const read = await app.inject({ method: 'GET', url: '/api/cases', headers: { authorization: `Bearer ${mine}` } });
    expect(read.statusCode).not.toBe(429);
  });

  it('never counts the phone menu', async () => {
    for (let i = 0; i < WRITES_PER_MINUTE + 5; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/ussd',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: `sessionId=limit-${i}&phoneNumber=%2B233207461203&serviceCode=*920%23&text=`,
      });
      expect(res.statusCode).not.toBe(429);
    }
  });
});
