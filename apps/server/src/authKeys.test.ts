import { config, setTokenVerifier } from '@ftm/core';
import { testTokenVerifier } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * The real Supabase verifier against a local stand-in for the project's key URL: no
 * outside network. A key set that cannot be fetched is the server's trouble (503), not a
 * sign that the person is signed out (401), which would make the web drop the session.
 */
let app: FastifyInstance;
let keyServer: Server;
let answer: { status: number; body: string } = { status: 200, body: '{"keys":[]}' };
const supabaseUrl = config.supabaseUrl;

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = () =>
  `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b64({ sub: 'someone', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600 })}.${Buffer.from('sig').toString('base64url')}`;

beforeAll(async () => {
  keyServer = createServer((_req, res) => {
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body);
  });
  await new Promise<void>((resolve) => keyServer.listen(0, '127.0.0.1', resolve));
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  Object.assign(config, { supabaseUrl });
  setTokenVerifier(testTokenVerifier);
  await app.close();
  await new Promise((resolve) => keyServer.close(resolve));
});

/** A fresh Supabase verifier (its own key cache) pointed at the stand-in. */
function useStandIn(status: number, body: string) {
  answer = { status, body };
  Object.assign(config, { supabaseUrl: `http://127.0.0.1:${(keyServer.address() as AddressInfo).port}` });
  setTokenVerifier(null);
}

const me = () => app.inject({ method: 'GET', url: '/api/notifications', headers: { authorization: `Bearer ${token()}` } });

describe('checking a login against Supabase keys', () => {
  it('answers 503 when the key set cannot be fetched', async () => {
    useStandIn(500, 'down');
    const res = await me();
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('AUTH_UNAVAILABLE');

    useStandIn(200, 'not json');
    expect((await me()).statusCode).toBe(503);
  });

  it('still answers 401 for a token no key of the project signed', async () => {
    useStandIn(200, '{"keys":[]}');
    expect((await me()).statusCode).toBe(401);
  });
});
