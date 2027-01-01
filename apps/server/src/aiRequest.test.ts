import { registerFarmer, setLlmProvider, type LlmProvider, type LlmRequest } from '@ftm/core';
import { testBuyerToken, testToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/** The request box's route: rules answer with the model off; the model is asked only for what is left, and only when the web asks. */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});
afterEach(() => setLlmProvider(undefined));

const post = (token: string | undefined, body: unknown) =>
  app.inject({
    method: 'POST',
    url: '/api/ai/read-request',
    payload: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

/** A stand-in model: no network. */
function scripted(answer: unknown): LlmProvider & { asked: number } {
  const model: LlmProvider & { asked: number } = {
    name: 'mock',
    asked: 0,
    async extract<T>(req: LlmRequest<T>): Promise<T> {
      model.asked += 1;
      return req.schema.parse(answer);
    },
  };
  return model;
}
const silent = { commodity: null, quantity: null, quantityIsKg: null, unit: null, priceCedisPerKg: null, grade: null, region: null, neededWithinDays: null };

describe('POST /api/ai/read-request', () => {
  it('answers from the rules with the model off (no 503), part by part', async () => {
    const res = await post(await testBuyerToken(), { text: 'I need tomatoes, 30 crates, Accra, tomorrow' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ai).toBe('off');
    expect(body.fields).toMatchObject({ commodityCode: 'TOMATO', unitCode: 'CRATE', unitQty: 30, regionCode: 'GREATER_ACCRA', town: 'Accra' });
    expect(body.fields.deliverBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.sources).toEqual({ crop: 'rules', quantity: 'rules', place: 'rules', date: 'rules' });
    expect(body.missing).toEqual(['price']);
  });

  it('asks the model only when the web asks for it and a part is missing', async () => {
    const model = scripted({ ...silent, neededWithinDays: 4 });
    setLlmProvider(model);
    const token = await testBuyerToken();
    const quick = (await post(token, { text: '50 bags of rice to Kumasi, in about 4', ai: false })).json();
    expect(model.asked).toBe(0);
    expect(quick).toMatchObject({ ai: 'skipped', aiCouldHelp: true });
    const full = (await post(token, { text: '50 bags of rice to Kumasi, in about 4' })).json();
    expect(model.asked).toBe(1);
    expect(full.ai).toBe('used');
    expect(full.sources).toMatchObject({ crop: 'rules', quantity: 'rules', place: 'rules', date: 'ai' });
  });

  it('is for buyers, and refuses an empty or oversized text', async () => {
    const farmer = await registerFarmer({ phone: '+233207611001', name: 'Box Farmer', regionCode: 'ASHANTI' });
    expect((await post(await testToken('farmer', farmer.id, farmer.phone), { text: 'maize' })).statusCode).toBe(401); // the role guard's answer for a wrong role
    expect((await post(undefined, { text: 'maize' })).statusCode).toBe(401);
    const token = await testBuyerToken();
    expect((await post(token, { text: '   ' })).statusCode).toBe(400);
    expect((await post(token, { text: 'x'.repeat(601) })).statusCode).toBe(400);
  });
});
