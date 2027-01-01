import {
  addPhoto,
  confirmPickup,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  registerFarmer,
  registerLot,
  setGradingProvider,
  setPaymentProvider,
  type GradingResult,
} from '@ftm/core';
import { acceptFor, testBuyer, testBuyerToken } from '@ftm/core/testing';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';

/** Which grader answered, as the API tells the screens. Sorghum and +2332074970xx are this file's own. */

let app: FastifyInstance;
let seq = 0;
const phone = () => `+2332074970${String(++seq).padStart(2, '0')}`;

beforeAll(async () => {
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
});
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});

const send = (method: 'GET' | 'POST', url: string, token?: string) =>
  app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {} });

/** A paid sorghum order, collected, with one pickup photo of its own colour. */
async function collectedOrder(color: { r: number; g: number; b: number }) {
  const buyer = await testBuyer();
  const farmer = await registerFarmer({ phone: phone(), name: 'Graded Farmer', regionCode: 'NORTHERN' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'A', community: 'Savelugu' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 5, pricePerUnit: 60_000 });
  const order = await acceptFor(farmer.id, lot.id);
  await pollPaymentsOnce();
  await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
  const buffer = await sharp({ create: { width: 800, height: 600, channels: 3, background: color } }).jpeg().toBuffer();
  const photo = await addPhoto({ contractId: order.id, buffer, actor: { type: 'buyer', id: buyer.id } });
  return { order, lot, photo, buyerToken: await testBuyerToken() };
}

const verdict = (provider: 'hf' | 'mock', model?: string): GradingResult => ({
  gradeBand: 'B',
  confidence: 0.7,
  reasons: [{ criterion: 'moisture', observation: 'dry', bandForCriterion: 'B' }],
  provider,
  ...(model ? { model } : {}),
});

describe('the grader behind every grade', () => {
  it('a stand-in grade is sent as a stand-in, on the order and on the public record: never as AI', async () => {
    const o = await collectedOrder({ r: 150, g: 120, b: 40 });
    setGradingProvider({ name: 'mock', grade: async () => verdict('mock') });

    const graded = await send('POST', `/api/contracts/${o.order.id}/grade`, o.buyerToken);
    expect(graded.statusCode).toBe(200);
    expect(graded.json().grading.grader).toEqual({ kind: 'standin', model: null, readAt: null, reused: false, photoIds: [] });

    const detail = (await send('GET', `/api/contracts/${o.order.id}`, o.buyerToken)).json();
    expect(detail.gradings[0].grader).toMatchObject({ kind: 'standin', model: null });

    const trace = (await send('GET', `/api/public/trace/${o.lot.id}`)).json();
    expect(trace.certification.grader).toEqual({ kind: 'standin', model: null, readAt: null });
    // The full record says who graded too, so it can say stand-in rather than "quality checked".
    expect(trace.events.find((e: { type: string }) => e.type === 'GRADED').payload).toMatchObject({ provider: 'mock' });
  });

  it('a real grade carries the model that read the photos, when it read them, and which photos', async () => {
    const o = await collectedOrder({ r: 60, g: 140, b: 200 });
    setGradingProvider({ name: 'hf', grade: async () => verdict('hf', 'qwen/qwen3.8-27b') });

    await send('POST', `/api/contracts/${o.order.id}/grade`, o.buyerToken);
    const grading = (await send('GET', `/api/contracts/${o.order.id}`, o.buyerToken)).json().gradings[0];
    expect(grading.grader).toMatchObject({ kind: 'ai', model: 'qwen/qwen3.8-27b', reused: false, photoIds: [o.photo.id] });
    expect(grading.grader.readAt).toEqual(expect.any(Number));
    // Internals stay on the server.
    expect(grading.rawResponse).toBeUndefined();
    expect(grading.photosHash).toBeUndefined();

    const cert = (await send('GET', `/api/public/trace/${o.lot.id}`)).json().certification;
    expect(cert.grader).toEqual({ kind: 'ai', model: 'qwen/qwen3.8-27b', readAt: grading.grader.readAt });
    expect(JSON.stringify(cert)).not.toContain(o.photo.id); // the public record names no photo
  });
});
