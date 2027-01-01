import { acceptOfferThread, allJournalsBalanced, config, db, getCommodityByCode, getCommodityById, getContract, getJob, getUnit, jobEscrowBalance, MockPaymentProvider, pollPaymentsOnce, requestTransport, schema, setPaymentProvider } from '@ftm/core';
import { openOfferFor, testLoginToken } from '@ftm/core/testing';
import { eq, inArray, like, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from './buildServer';
import { GUEST_SESSION_MS, guestListing, sweepGuests } from './demo/guest';
import { demoKickIdle } from './demo/kick';
import { isDemoPhone, seedDemoWorld, type DemoWorldSummary } from './demo/world';

/**
 * Guests trade with the demo world (demo/guest.ts, demo/world.ts): a guest buyer buys from a made-up
 * farmer and hires a guest driver; a made-up buyer buys from a guest farmer. Then the sweep takes
 * the guests, and the world is as a judge would find it again: its people, its listings' kilos,
 * its requests, a balanced ledger. A made-up order a guest driver took is handed back, not removed:
 * unassigned again, at the stage it was at when the guest took it. This file's own throwaway database.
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

/**
 * One order as the demo world has it: its state and times, its job's, and every row hanging off it
 * (payments, ledger lines, trace events, texts, buyer notices), to compare before a guest driver
 * took it and after the sweep handed it back.
 */
async function orderState(contractId: string, jobId: string) {
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();
  const c = await getContract(contractId);
  const j = await getJob(jobId);
  const events = (await db.select().from(schema.lotEvents).where(eq(schema.lotEvents.lotId, c.lotId))).filter((e) => {
    const p = (typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload) as { contractId?: string; jobId?: string } | null;
    return p?.contractId === contractId || p?.jobId === jobId;
  });
  return {
    contract: {
      state: c.state,
      pickupConfirmedAt: c.pickupConfirmedAt,
      gradedAt: c.gradedAt,
      finalGrade: c.finalGrade,
      advanceAmount: c.advanceAmount,
      deliveredAt: c.deliveredAt,
      closedAt: c.closedAt,
    },
    job: { state: j.state, driverId: j.driverId, assignedAt: j.assignedAt, fundedAt: j.fundedAt, pickedUpAt: j.pickedUpAt, closedAt: j.closedAt, fundingAttempts: j.fundingAttempts },
    escrow: await jobEscrowBalance(jobId),
    payments: ids(await db.select({ id: schema.payments.id }).from(schema.payments).where(or(eq(schema.payments.contractId, contractId), eq(schema.payments.jobId, jobId)))),
    ledger: ids(await db.select({ id: schema.ledgerEntries.id }).from(schema.ledgerEntries).where(or(eq(schema.ledgerEntries.contractId, contractId), eq(schema.ledgerEntries.jobId, jobId)))),
    events: ids(events),
    texts: ids(await db.select({ id: schema.notifications.id }).from(schema.notifications).where(eq(schema.notifications.contractId, contractId))),
    notices: ids(await db.select({ id: schema.buyerNotifications.id }).from(schema.buyerNotifications).where(eq(schema.buyerNotifications.contractId, contractId))),
  };
}

/** The made-up order a guest driver took, as it was just before. */
let takenOrder: { contractId: string; jobId: string; before: Awaited<ReturnType<typeof orderState>> } | null = null;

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

    // Whichever crop the guest was given (demo/guest.ts guestListing), a demo buyer has a standing
    // request that takes it, at its grade: every guest crop, so any guest farmer gets an offer.
    const rank = (band: string) => ['A', 'B', 'C'].indexOf(band);
    const open = await db.select().from(schema.demands).where(inArray(schema.demands.status, ['open', 'partially_matched']));
    const kinds = new Map(Array.from({ length: 300 }, (_, i) => guestListing(`demo-guest-${i}`)).map((l) => [l.crop, l]));
    for (const l of kinds.values()) {
      const kgPerUnit = getUnit(getCommodityByCode(l.crop).id, l.unit).kgPerUnit;
      expect(
        open.some((d) => d.commodityId === getCommodityByCode(l.crop).id && rank(l.band) <= rank(d.minBand) && d.remainingKg >= kgPerUnit),
        `a standing request for ${l.crop} grade ${l.band}`,
      ).toBe(true);
    }

    // The engine has bid on it at once, from that buyer's request.
    const lot = await lotRow(lotId);
    const waiting = await openOfferFor(farmer.id, lotId);
    expect(waiting, `an engine offer on the guest's ${getCommodityById(lot.commodityId).code}`).toBeDefined();
    const buyer = world.people.find((p) => p.role === 'buyer' && p.id === waiting!.buyerId);
    expect(buyer, 'a demo buyer made the offer').toBeDefined();
    const offerId = waiting!.id;
    const { offers } = await call<{ offers: Array<{ id: string }> }>('GET', '/api/farmer/offers', farmer.token);
    expect(offers.map((o) => o.id)).toContain(offerId);
    const accepted = await call<{ contract: { id: string } | null }>('POST', `/api/farmer/offers/${offerId}/accept`, farmer.token);
    expect(accepted.contract?.id).toBeTruthy();
    contractsMade.push(accepted.contract!.id);
    await pollPaymentsOnce();
    expect((await getContract(accepted.contract!.id)).state).toBe('FUNDS_HELD');
    // The made-up buyer sees the same order.
    await call('GET', `/api/deals/${accepted.contract!.id}`, testLoginToken(buyer!.authUserId, buyer!.phone));
  });

  it('a guest driver takes a made-up buyer’s order from a made-up farmer, and loads it', async () => {
    config.demoMode = true;
    const driver = await guest('driver');
    guests.push(driver);

    // A made-up order with its produce paid for and no driver yet; its made-up buyer hires the guest.
    const demoFarmers = new Set(world.people.filter((p) => p.role === 'farmer').map((p) => p.id));
    const demoBuyers = new Set(world.people.filter((p) => p.role === 'buyer').map((p) => p.id));
    const withJobs = new Set((await db.select({ id: schema.deliveryJobs.contractId }).from(schema.deliveryJobs)).map((r) => r.id));
    const waiting = (await db.select().from(schema.contracts).where(eq(schema.contracts.state, 'FUNDS_HELD'))).filter(
      (c) => demoFarmers.has(c.farmerId) && demoBuyers.has(c.buyerId) && !withJobs.has(c.id),
    );
    let job: Awaited<ReturnType<typeof requestTransport>> | undefined;
    for (const order of waiting) {
      job = await requestTransport(order.id, order.buyerId, undefined, driver.id).catch(() => undefined); // one the guest's van can carry
      if (job) break;
    }
    expect(job, 'a made-up order waiting for a driver the guest can take').toBeDefined();
    const before = await orderState(job!.contractId, job!.id);
    expect(before.job).toMatchObject({ state: 'REQUESTED', driverId: null });

    // The guest takes it, the fee is held, and the produce is loaded.
    await call('POST', `/api/jobs/${job!.id}/accept`, driver.token);
    await pollPaymentsOnce();
    expect((await getJob(job!.id)).state).toBe('FUNDS_HELD');
    await call('POST', `/api/jobs/${job!.id}/at-pickup`, driver.token);
    await call('POST', `/api/jobs/${job!.id}/pickup`, driver.token);
    await pollPaymentsOnce();
    expect((await getContract(job!.contractId)).state).toBe('PICKUP_CONFIRMED');
    expect(await orderState(job!.contractId, job!.id)).not.toEqual(before);
    takenOrder = { contractId: job!.contractId, jobId: job!.id, before };
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('the sweep takes the guests two hours on, and gives the world back as it was', async () => {
    config.demoMode = true;
    expect(guests).toHaveLength(4);
    expect(await sweepGuests(Date.now())).toBe(0); // too young yet

    expect(await sweepGuests(Date.now() + GUEST_SESSION_MS + 60_000)).toBe(4);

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

    // The made-up order the guest driver took is the world's again: unassigned, at the stage it was at
    // when the guest took it, with nothing the guest did left on it.
    expect(takenOrder).not.toBeNull();
    expect(await orderState(takenOrder!.contractId, takenOrder!.jobId)).toEqual(takenOrder!.before);

    // The world is whole: its people, every listing's kilos and status, every request, its orders; the ledger balances.
    expect(await snapshot()).toEqual(before);
    expect(await allJournalsBalanced()).toBe(true);
    const ama = world.people.find((p) => p.role === 'farmer' && p.name === 'Ama Serwaa Boakye')!;
    await call('GET', '/api/farmer/dashboard', testLoginToken(ama.authUserId, ama.phone));
  });
});
