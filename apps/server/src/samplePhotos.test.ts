import fs from 'node:fs';
import path from 'node:path';
import {
  confirmPickup,
  getMediaStore,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  readPhoto,
  registerFarmer,
  registerLot,
  REPO_ROOT,
  SAMPLE_PHOTO_DIR,
  SAMPLE_PHOTOS,
  setGradingProvider,
  setPaymentProvider,
  type GradingResult,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/**
 * "Use a sample photo" (demo mode): the web sends one of the Wikimedia Commons files exactly as it
 * serves it, through the same upload as a camera photo, and whichever grader is configured reads
 * it live. The stored copy keeps the sample's name, so every screen can credit it.
 */

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074982${String(++seq).padStart(2, '0')}`;
const sample = (slug: string) => fs.readFileSync(path.join(REPO_ROOT, SAMPLE_PHOTO_DIR, `${slug}.jpg`));

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});

/** A paid tomato order, collected, with no photo yet. */
async function collectedTomatoes() {
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: phone(), name: 'Tomato Farmer', regionCode: 'UPPER_EAST', locale: 'kus' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'TOMATO', unitCode: 'CRATE', unitQty: 6, declaredBand: 'A', community: 'Bolgatanga' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 6, pricePerUnit: 30_000 });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
  return { order, lot, token: await testBuyerToken() };
}

async function upload(contractId: string, token: string, bytes: Buffer) {
  const boundary = 'X-FTM-SAMPLE-BOUNDARY';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="photo"; filename="sample.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: 'POST',
    url: `/api/contracts/${contractId}/photos`,
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${token}` },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().photo as { id: string; url: string };
}

const verdict = (provider: 'hf' | 'mock', model?: string): GradingResult => ({
  gradeBand: 'A',
  confidence: 0.8,
  reasons: [{ criterion: 'colour', observation: 'even red colour', bandForCriterion: 'A' }],
  provider,
  ...(model ? { model } : {}),
});

describe('the stand-in and the sample photos', () => {
  // First in this file: no real reading of any sample is stored yet, so none is reused here.
  it('the stand-in never rejects a sample photo: every one leaves the sale standing, the money still held', async () => {
    setGradingProvider(null); // the configured stand-in itself (GRADING_PROVIDER=mock), as on the hosted fallback
    for (const p of SAMPLE_PHOTOS) {
      const o = await collectedTomatoes();
      await upload(o.order.id, o.token, sample(p.slug));
      const graded = await app.inject({ method: 'POST', url: `/api/contracts/${o.order.id}/grade`, headers: { authorization: `Bearer ${o.token}` } });
      expect(graded.statusCode, `${p.slug}: ${graded.body}`).toBe(200);
      expect(graded.json().grading.gradeBand, p.slug).not.toBe('REJECT');
      expect(graded.json().grading.grader.kind, p.slug).toBe('standin');
      const detail = (await app.inject({ method: 'GET', url: `/api/contracts/${o.order.id}`, headers: { authorization: `Bearer ${o.token}` } })).json();
      expect(detail.contract.state, p.slug).toBe('GRADED');
    }
  });
});

describe('grading a sample photo live', () => {
  it('goes up like a camera photo, keeps the sample’s name, and the configured model reads exactly it', async () => {
    const o = await collectedTomatoes();
    const photo = await upload(o.order.id, o.token, sample('fresh-tomatoes-for-sale'));
    expect(photo.url).toBe('/photos/commons/fresh-tomatoes-for-sale.jpg');
    expect(await getMediaStore().exists('photos/commons/fresh-tomatoes-for-sale.jpg')).toBe(true);

    const seen: string[] = [];
    setGradingProvider({
      name: 'hf',
      grade: async (req) => {
        seen.push(...req.images.map((i) => i.base64));
        return verdict('hf', 'qwen/qwen3.8-27b');
      },
    });
    const graded = await app.inject({ method: 'POST', url: `/api/contracts/${o.order.id}/grade`, headers: { authorization: `Bearer ${o.token}` } });
    expect(graded.statusCode, graded.body).toBe(200);
    // The model was shown the sample itself (as stored), nothing else.
    expect(seen).toEqual([(await readPhoto(sample('fresh-tomatoes-for-sale'))).toString('base64')]);

    const detail = (await app.inject({ method: 'GET', url: `/api/contracts/${o.order.id}`, headers: { authorization: `Bearer ${o.token}` } })).json();
    expect(detail.photos.map((p: { url: string }) => p.url)).toEqual(['/photos/commons/fresh-tomatoes-for-sale.jpg']);
    expect(detail.gradings[0].grader).toMatchObject({ kind: 'ai', model: 'qwen/qwen3.8-27b', photoIds: [photo.id] });
  });

  it('with the stand-in configured, the grade says stand-in: a sample photo earns no AI grade', async () => {
    const o = await collectedTomatoes();
    await upload(o.order.id, o.token, sample('red-onion-sprouting'));
    setGradingProvider({ name: 'mock', grade: async () => verdict('mock') });
    const graded = await app.inject({ method: 'POST', url: `/api/contracts/${o.order.id}/grade`, headers: { authorization: `Bearer ${o.token}` } });
    expect(graded.statusCode, graded.body).toBe(200);
    expect(graded.json().grading.grader).toEqual({ kind: 'standin', model: null, readAt: null, reused: false, photoIds: [] });
  });
});
