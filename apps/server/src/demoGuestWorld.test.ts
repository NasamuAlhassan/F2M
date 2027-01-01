import { acceptOfferThread, allJournalsBalanced, config, db, getContract, MockPaymentProvider, placeBid, pollPaymentsOnce, schema, setPaymentProvider } from '@ftm/core';
import { openOfferFor, testLoginToken } from '@ftm/core/testing';
import { eq, inArray, like } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { GUEST_SESSION_MS, sweepGuests } from './demo/guest';
import { demoKickIdle } from './demo/kick';
import { isDemoPhone, seedDemoWorld, type DemoWorldSummary } from './demo/world';

/**
 * Guests trade with the demo world (demo/guest.ts, demo/world.ts): a guest buyer buys from a made-up
 * farmer and hires a guest driver; a made-up buyer buys from a guest farmer. Then the sweep takes
 * the guests, and the world is as a judge would find it again: its people, its listings' kilos,
 * its requests, a balanced ledger. This file's own throwaway database.
 */

let app: FastifyInstance;
let world: DemoWorldSummary;
const original = { demoMode: config.demoMode };

interface Session {
  token: string;
}

const call = async <T,>(method: 'GET' | 'POST', url: string, token: string, payload?: unknown, status = method === 'GET' ? 200 : [200, 201]): Promise<T> => {
  const res = await app.inject({ method, url, payload: payload as object | undefined, headers: { authorization: `Bearer ${token}` } });
  expect(Array.isArray(status) ? status : [status], `${method} ${url}: ${res.body.slice(0, 300)}`).toContain(res.statusCode);
  return res.json() as T;
};

async function guest(role: 'buyer' | 'farmer' | 'driver'): Promise<Session & { id: string; phone: string }> {
  const res = await app.inject({ method: 'POST', url: '/api/demo/guest', payload: { role }, headers: { 'x-forwarded-for': `192.0.2.${role.length}` } });
  expect(res.statusCode, res.body).toBe(201);
  const { token } = res.json() as Session;
  const { account } = await call<{ account: { id: string; phone: string } }>('GET', '/api/account/me', token);
  return { token, id: account.id, phone: account.phone };
}

const lotRow = async (id: string) => (await db.select().from(schema.lots).where(eq(schema.lots.id, id)))[0]!;

/** The state of the world a judge meets, to compare before the guests and after the sweep. */
async function snapshot() {
  const count = async (table: typeof schema.farmers | typeof schema.buyers | typeof schema.drivers) => (await db.select({ id: table.id }).from(table)).length;
  return {
    farmers: await count(schema.farmers),
    buyers: await count(schema.buyers),
    drivers: await count(schema.drivers),
    openLots: (await db.select({ id: schema.lots.id, kg: schema.lots.remainingKg, status: schema.lots.status }).from(schema.lots)).sort((a, b) => a.id.localeCompare(b.id)),
    requests: (await db.select({ id: schema.demands.id, kg: schema.demands.remainingKg, status: schema.demands.status }).from(schema.demands)).sort((a, b) => a.id.localeCompare(b.id)),
    // Which orders exist (their states move on by themselves as payments settle, guests or not).
    contracts: (await db.select({ id: schema.contracts.id }).from(schema.contracts)).map((c) => c.id).sort(),
  };
}

let before: Awaited<ReturnType<typeof snapshot>>;

beforeAll(async () => {
  expect(config.DATABASE_PATH).toBe(':memory:');
  world = await seedDemoWorld({ size: 'small' });
  app = await buildServer({ logger: false });
  setPaymentProvider(new MockPaymentProvider(0));
  before = await snapshot();
}, 240_000);
afterAll(async () => {
  setPaymentProvider(null);
  await app?.close();
});
afterEach(async () => {
  await demoKickIdle();
  config.demoMode = original.demoMode;
});

const guests: Array<Session & { id: string; phone: string }> = [];
const contractsMade: string[] = [];

describe('guests in the demo world', () => {
  it('a guest buyer buys from a made-up farmer and hires a guest driver, who picks up', async () => {
    config.demoMode = true;
    const buyer = await guest('buyer');
    const driver = await guest('driver');
    guests.push(buyer, driver);

    const { lots } = await call<{ lots: Array<{ id: string; commodityCode: string; kgPerUnit: number; remainingKg: number; askingPricePerUnit: number | null }> }>('GET', '/api/market/lots?crop=MAIZE', buyer.token);
    const farmerOf = new Map((await db.select().from(schema.lots)).map((l) => [l.id, l.farmerId]));
    const demoFarmers = new Set(world.people.filter((p) => p.role === 'farmer').map((p) => p.id));
    const lot = lots.find((l) => l.commodityCode === 'MAIZE' && demoFarmers.has(farmerOf.get(l.id)!) && l.remainingKg >= 5 * l.kgPerUnit);
    expect(lot, 'a made-up farmer’s maize on the market').toBeDefined();
    const kgBefore = (await lotRow(lot!.id)).remainingKg;

    const { offer } = await call<{ offer: { id: string } }>('POST', `/api/lots/${lot!.id}/bids`, buyer.token, { units: 5, pricePerUnit: lot!.askingPricePerUnit ?? 20_000 });
    const farmerId = farmerOf.get(lot!.id)!;
    const { contract } = await acceptOfferThread(offer.id, 'farmer', farmerId);
    contractsMade.push(contract!.id);
    await pollPaymentsOnce();
    expect((await getContract(contract!.id)).state).toBe('FUNDS_HELD');
    expect((await lotRow(lot!.id)).remainingKg).toBeCloseTo(kgBefore - 5 * lot!.kgPerUnit);
    await call('GET', `/api/deals/${contract!.id}`, buyer.token);

    // The buyer hires the guest driver, who takes the job and loads it.
    const { job } = await call<{ job: { id: string } }>('POST', `/api/contracts/${contract!.id}/transport`, buyer.token, { preferredDriverId: driver.id });
    const board = await call<{ offers: Array<{ jobId: string }> }>('GET', '/api/driver/jobs', driver.token);
    expect(board.offers.map((o) => o.jobId)).toContain(job.id);
    await call('POST', `/api/jobs/${job.id}/accept`, driver.token);
    await pollPaymentsOnce();
    await call('POST', `/api/jobs/${job.id}/at-pickup`, driver.token);
    await call('POST', `/api/jobs/${job.id}/pickup`, driver.token);
    await pollPaymentsOnce();
    await call('GET', `/api/deals/${contract!.id}`, driver.token);
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('a made-up buyer buys from a guest farmer, who accepts on the web', async () => {
    config.demoMode = true;
    const farmer = await guest('farmer');
    guests.push(farmer);
    const { lots } = await call<{ lots: Array<{ id: string }> }>('GET', '/api/farmer/dashboard', farmer.token);
    expect(lots).toHaveLength(1);
    const lotId = lots[0]!.id;

    // The feed mill (a demo buyer with a standing maize request) bids on it: the engine already
    // has, from the mill's request, when the listing fits it; otherwise the mill bids by hand.
    const mill = world.people.find((p) => p.role === 'buyer' && p.name === 'Yaw Opoku Agyei')!;
    const waiting = await openOfferFor(farmer.id, lotId);
    const offerId = waiting?.id ?? (await placeBid({ buyerId: mill.id, lotId, units: 10, pricePerUnit: 21_000 })).id;
    const { offers } = await call<{ offers: Array<{ id: string }> }>('GET', '/api/farmer/offers', farmer.token);
    expect(offers.map((o) => o.id)).toContain(offerId);
    const accepted = await call<{ contract: { id: string } | null }>('POST', `/api/farmer/offers/${offerId}/accept`, farmer.token);
    expect(accepted.contract?.id).toBeTruthy();
    contractsMade.push(accepted.contract!.id);
    await pollPaymentsOnce();
    expect((await getContract(accepted.contract!.id)).state).toBe('FUNDS_HELD');
    // The made-up buyer sees the same order.
    await call('GET', `/api/deals/${accepted.contract!.id}`, testLoginToken(mill.authUserId, mill.phone));
  });

  it('the sweep takes the guests two hours on, and gives the world back as it was', async () => {
    config.demoMode = true;
    expect(guests).toHaveLength(3);
    expect(await sweepGuests(Date.now())).toBe(0); // too young yet

    expect(await sweepGuests(Date.now() + GUEST_SESSION_MS + 60_000)).toBe(3);

    // No guest, and nothing of theirs, is left.
    expect(await db.select().from(schema.accounts).where(like(schema.accounts.authUserId, 'demo-guest-%'))).toHaveLength(0);
    for (const table of [schema.farmers, schema.buyers, schema.drivers]) {
      const phones = (await db.select({ phone: table.phone }).from(table)).map((r) => r.phone);
      expect(phones.filter((p) => p && /^\+23360555[4-9]/.test(p))).toEqual([]);
      expect(phones.every((p) => !p || isDemoPhone(p) || !p.startsWith('+23360555'))).toBe(true);
    }
    expect(await db.select().from(schema.contracts).where(inArray(schema.contracts.id, contractsMade))).toHaveLength(0);
    expect(await db.select().from(schema.offers).where(inArray(schema.offers.buyerId, guests.map((g) => g.id)))).toHaveLength(0);
    expect(await db.select().from(schema.deliveryJobs).where(inArray(schema.deliveryJobs.driverId, guests.map((g) => g.id)))).toHaveLength(0);
    for (const g of guests) expect((await app.inject({ method: 'GET', url: '/api/account/me', headers: { authorization: `Bearer ${g.token}` } })).statusCode).toBe(401);

    // The world is whole: its people, every listing's kilos and status, every request, its orders; the ledger balances.
    expect(await snapshot()).toEqual(before);
    expect(await allJournalsBalanced()).toBe(true);
    const ama = world.people.find((p) => p.role === 'farmer' && p.name === 'Ama Serwaa Boakye')!;
    await call('GET', '/api/farmer/dashboard', testLoginToken(ama.authUserId, ama.phone));
  });
});
