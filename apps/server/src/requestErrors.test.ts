import { config, configWarnings, readPhoto, registerFarmer, registerLot } from '@ftm/core';
import { testBuyerToken, testToken } from '@ftm/core/testing';
import sharp from 'sharp';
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

describe("the framework's own refusals", () => {
  it('answer with their own 4xx, not "Internal server error"', async () => {
    // A JSON request with no body: Fastify refuses it before any route runs.
    const res = await app.inject({
      method: 'POST',
      url: '/api/cases',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await testBuyerToken()}` },
      payload: '',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).not.toBe('INTERNAL');
    expect(res.json().error.message).toMatch(/empty/i);
  });

  it('a malformed JSON body is a 400 too', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/cases',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await testBuyerToken()}` },
      payload: '{"not json',
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('photo uploads', () => {
  it('refuses a file that is not a picture with a 400 the farmer can read', async () => {
    const farmer = await registerFarmer({ phone: '+233207461101', name: 'Photo Farmer', regionCode: 'BONO_EAST' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 1, declaredBand: 'B', channel: 'web' });
    const boundary = 'xxBOUNDARYxx';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="photo"; filename="p.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`),
      Buffer.from('this is not a picture at all'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await app.inject({
      method: 'POST',
      url: `/api/farmer/lots/${lot.id}/photos`,
      payload: body,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${await testToken('farmer', farmer.id, farmer.phone)}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_PHOTO');
  });

  it('refuses a picture with more pixels than the limit before decoding it all', async () => {
    const png = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#3a7' } }).png().toBuffer();
    await expect(readPhoto(png, 10_000)).rejects.toMatchObject({ code: 'BAD_PHOTO', status: 400 });
    const ok = await readPhoto(png);
    expect(ok.subarray(0, 2).toString('hex')).toBe('ffd8'); // a JPEG
  });
});

describe('settings warnings', () => {
  it('warns when the practice simulator is on while payments are real', () => {
    const before = { sim: config.simulatorEnabled, pay: config.PAYMENT_PROVIDER };
    try {
      Object.assign(config, { simulatorEnabled: true, PAYMENT_PROVIDER: 'manual' });
      expect(configWarnings().some((w) => w.includes('SIMULATOR_ENABLED') && w.includes('PAYMENT_PROVIDER=manual'))).toBe(true);
      Object.assign(config, { PAYMENT_PROVIDER: 'mock' });
      expect(configWarnings().some((w) => w.includes('PAYMENT_PROVIDER=manual'))).toBe(false);
    } finally {
      Object.assign(config, { simulatorEnabled: before.sim, PAYMENT_PROVIDER: before.pay });
    }
  });

  it('warns when payments are real but only the stand-in grader is set, since it may not decide', () => {
    const before = { pay: config.PAYMENT_PROVIDER, grading: config.GRADING_PROVIDER };
    try {
      Object.assign(config, { PAYMENT_PROVIDER: 'manual', GRADING_PROVIDER: 'mock' });
      expect(configWarnings().some((w) => w.includes('GRADING_PROVIDER=mock'))).toBe(true);
      Object.assign(config, { GRADING_PROVIDER: 'hf' });
      expect(configWarnings().some((w) => w.includes('GRADING_PROVIDER'))).toBe(false);
      Object.assign(config, { PAYMENT_PROVIDER: 'mock', GRADING_PROVIDER: 'mock' });
      expect(configWarnings().some((w) => w.includes('GRADING_PROVIDER'))).toBe(false);
    } finally {
      Object.assign(config, { PAYMENT_PROVIDER: before.pay, GRADING_PROVIDER: before.grading });
    }
  });
});
