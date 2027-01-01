import { queueBuyerNotification } from '@ftm/core';
import { testBuyer, testBuyerToken } from '@ftm/core/testing';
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

describe("a buyer's alerts", () => {
  it('carry which message each one is, so the web can mark money owed back', async () => {
    const buyer = await testBuyer();
    await queueBuyerNotification({ buyerId: buyer.id, templateKey: 'notif.lateHoldRefunded', params: { amount: 'GHS 10.00' } });

    const res = await app.inject({ method: 'GET', url: '/api/notifications', headers: { authorization: `Bearer ${await testBuyerToken()}` } });
    expect(res.statusCode).toBe(200);
    const alert = (res.json().notifications as Array<{ templateKey?: string }>).find((n) => n.templateKey === 'notif.lateHoldRefunded');
    expect(alert).toBeDefined();
  });
});
