import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client';
import { config } from '../../config';
import { buyers, contracts, farmers, flagEvents, lots, matches, payments, priceObservations, riskFlags, supportCases, voiceCalls } from '../../db/schema';
import { getCommodityByCode } from '../registries';
import { giveUpFunding } from '../combined';
import { registerLot } from '../lots';
import { declineOffer, expireOffers } from '../matching';
import { refundHold } from '../paymentFlow';
import { transitionContract } from '../../state/contractMachine';
import { purgeOldFlags, riskFlagsMode, runRiskFlags, runRiskFlagsIfDue } from './engine';
import { gatherRiskFacts } from './facts';
import { CONFIRMED_RETENTION_DAYS, DISMISSED_COOLDOWN_DAYS, DISMISSED_RETENTION_DAYS, EXPIRED_COOLDOWN_DAYS, EXPIRED_RETENTION_DAYS, FLAG_EXPIRY_DAYS } from './rules';
import { flagsForPerson, getFlag, listFlags, moveFlag } from './service';
import { DAY, HOUR, makeBuyer, makeContract, makeFarmer, makeLot, wipeRiskData } from './testKit';

const REVIEWER = 'admin:test-reviewer';
const note = 'looked at it';

beforeEach(async () => {
  vi.stubEnv('RISK_FLAGS', 'shadow');
  await wipeRiskData();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A seller whose phone has not connected on three calls over two days, with an order waiting on her. R15. */
async function unreachableFarmer(calls = 3) {
  const farmer = await makeFarmer();
  const buyer = await makeBuyer();
  const lot = await makeLot(farmer);
  const order = await makeContract(farmer, buyer, lot, { state: 'ACCEPTED', fundedAt: null });
  await addFailedCalls(farmer.phone, calls);
  return { farmer, buyer, lot, order };
}

async function addFailedCalls(phone: string, n: number) {
  for (let i = 0; i < n; i++) {
    await db.insert(voiceCalls).values({ phone, flow: 'offer', direction: 'outbound', status: 'failed', createdAt: Date.now() - HOUR - i * 13 * HOUR });
  }
}

/** Lots of one farmer, days apart, so the duplicate-listing check has nothing to say about them. */
const spreadLot = (farmer: Awaited<ReturnType<typeof makeFarmer>>, i: number) => makeLot(farmer, { createdAt: Date.now() - (i + 1) * 3 * DAY });

const allFlags = () => db.select().from(riskFlags);

describe('mode', () => {
  it('is off in tests unless set, shadow elsewhere, and RISK_FLAGS wins', () => {
    expect(riskFlagsMode({ NODE_ENV: 'test' })).toBe('off');
    expect(riskFlagsMode({ NODE_ENV: 'production' })).toBe('shadow');
    expect(riskFlagsMode({})).toBe('shadow');
    expect(riskFlagsMode({ NODE_ENV: 'test', RISK_FLAGS: 'on' })).toBe('on');
    expect(riskFlagsMode({ NODE_ENV: 'production', RISK_FLAGS: 'off' })).toBe('off');
    expect(riskFlagsMode({ RISK_FLAGS: 'nonsense' })).toBe('shadow');
  });

  it('off computes and stores nothing, even when staff ask', async () => {
    await unreachableFarmer();
    vi.stubEnv('RISK_FLAGS', 'off');
    const result = await runRiskFlags();
    expect(result).toMatchObject({ ran: false, reason: 'off' });
    expect(await allFlags()).toHaveLength(0);
    expect((await runRiskFlagsIfDue()).reason).toBe('off');
  });
});

describe('end to end through the gatherers', () => {
  it('R15: unreachable goes to help, never trust, and is shown only in shadow view', async () => {
    const { farmer } = await unreachableFarmer();
    const result = await runRiskFlags();
    expect(result).toMatchObject({ ran: true, raised: 1 });
    const rows = await allFlags();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rule: 'R15_unreachable', category: 'help', subjectKind: 'farmer', subjectId: farmer.id, status: 'open', shadow: true });
    expect(rows[0]!.dedupeKey).toBe(`R15:farmer:${farmer.id}`);
  });

  it('R15 needs a live order and enough calls on enough days', async () => {
    const farmer = await makeFarmer();
    await addFailedCalls(farmer.phone, 5); // no order waiting
    const other = await makeFarmer();
    const buyer = await makeBuyer();
    await makeContract(other, buyer, await makeLot(other), { state: 'ACCEPTED', fundedAt: null });
    await addFailedCalls(other.phone, 2); // an order, but only two calls
    await runRiskFlags();
    expect(await allFlags()).toHaveLength(0);
  });

  it('R3: two like lots hours apart are one flag about the later lot, and a retry with the same key is no flag at all', async () => {
    const farmer = await makeFarmer();
    const now = Date.now();
    const first = await makeLot(farmer, { createdAt: now - 5 * HOUR });
    const second = await makeLot(farmer, { createdAt: now - 2 * HOUR });
    await runRiskFlags();
    const rows = await allFlags();
    expect(rows.map((r) => r.rule)).toEqual(['R3_duplicate_listing']);
    expect(rows[0]).toMatchObject({ category: 'help', subjectKind: 'lot', subjectId: second.id, dedupeKey: `R3:${first.id}:${second.id}` });

    await wipeRiskData();
    const again = await makeFarmer();
    const input = { farmerId: again.id, commodityCode: 'MAIZE', unitCode: 'BAG_100KG', unitQty: 10, declaredBand: 'B' as const, clientKey: 'ussd:session-1' };
    const one = await registerLot(input);
    const two = await registerLot(input);
    expect(two.id).toBe(one.id);
    expect(await db.select().from(lots).where(eq(lots.farmerId, again.id))).toHaveLength(1);
    await runRiskFlags();
    expect(await allFlags()).toHaveLength(0);
  });

  it('R4: orders adding up to more than the lot are one urgent system flag naming the lot, not a person', async () => {
    const farmer = await makeFarmer();
    const lot = await makeLot(farmer); // 10 bags of 100 kg
    const buyer = await makeBuyer();
    const other = await makeBuyer();
    await makeContract(farmer, buyer, lot, { quantityKg: 800 });
    await makeContract(farmer, other, lot, { quantityKg: 800 });
    await runRiskFlags();
    const rows = (await allFlags()).filter((r) => r.rule === 'R4_double_committed');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: 'system', severity: 'urgent', subjectKind: 'lot', subjectId: lot.id, moneyAtStake: 200_000 });
  });

  it('R5: four missed pickups of five paid orders, with the end recorded, raise a farmer flag; two with a filed problem do not', async () => {
    const farmer = await makeFarmer();
    const buyer = await makeBuyer();
    const missed = [];
    for (let i = 0; i < 4; i++) {
      const lot = await spreadLot(farmer, i);
      missed.push(await makeContract(farmer, buyer, lot, { state: 'CANCELLED_REFUNDED', endedBy: 'system', endReasonKey: 'pickup_window_missed', fundedAt: Date.now() - 10 * DAY, closedAt: Date.now() - 2 * DAY }));
    }
    await makeContract(farmer, buyer, await spreadLot(farmer, 4), { state: 'SETTLED', fundedAt: Date.now() - 20 * DAY, closedAt: Date.now() - 10 * DAY });
    await runRiskFlags();
    const flags = (await allFlags()).filter((r) => r.rule === 'R5_farmer_failures');
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ category: 'trust', subjectKind: 'farmer', subjectId: farmer.id });
    expect(JSON.parse(flags[0]!.found)).toMatchObject({ failures: 4, orders: 5 });

    // The farmer had reported a problem on two of them before they ended: those are not counted against her.
    for (const c of missed.slice(0, 2)) {
      await db.insert(supportCases).values({ reference: `F2M-C-T${Math.random().toString(36).slice(2, 6)}`, reporterKind: 'farmer', reporterId: farmer.id, category: 'cancellation', contractId: c.id, channel: 'web', createdAt: Date.now() - 5 * DAY });
    }
    const result = await runRiskFlags();
    expect(result.expiredCleared).toBe(1);
    expect((await allFlags()).find((r) => r.rule === 'R5_farmer_failures')!.status).toBe('expired');
  });

  it('R10: an order between two accounts on one phone is a flag about the order, urgent while money is held', async () => {
    const farmer = await makeFarmer();
    const buyer = await makeBuyer({ phone: farmer.phone });
    const lot = await makeLot(farmer);
    const order = await makeContract(farmer, buyer, lot, { state: 'FUNDS_HELD' });
    await runRiskFlags();
    const rows = (await allFlags()).filter((r) => r.rule === 'R10_shared_number');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subjectKind: 'contract', subjectId: order.id, severity: 'urgent', category: 'trust' });
  });

  it('R1 never takes practice prices for the usual price, except on the practice server and in demo mode', async () => {
    const farmer = await makeFarmer();
    const lot = await makeLot(farmer, { perUnit: 900_000 });
    const maize = getCommodityByCode('MAIZE').id;
    // Ten made-up market reports from five made-up reporters: a strong pool, if practice counted.
    await db.insert(priceObservations).values(
      Array.from({ length: 10 }, (_, i) => ({
        commodityId: maize,
        regionCode: 'ASHANTI',
        pricePerKg: 400 + i,
        source: 'market' as const,
        dataset: 'sim',
        refId: `practice-r1-${i}`,
        reporterKey: `demo-market:${i % 5}`,
        status: 'accepted' as const,
        observedAt: Date.now() - (i + 1) * HOUR,
      })),
    );
    vi.stubEnv('F2M_SIM', '');
    expect((await gatherRiskFacts()).priceFar.find((f) => f.lotId === lot.id)).toBeUndefined();
    const demoMode = config.demoMode;
    config.demoMode = true;
    try {
      expect((await gatherRiskFacts()).priceFar.find((f) => f.lotId === lot.id)?.pool).toHaveLength(10);
    } finally {
      config.demoMode = demoMode;
    }
  });
});

describe('dedupe, cooldown and re-raise', () => {
  it('a second run refreshes the open flag instead of raising another', async () => {
    await unreachableFarmer();
    await runRiskFlags();
    const second = await runRiskFlags();
    expect(second).toMatchObject({ raised: 0, refreshed: 1 });
    expect(await allFlags()).toHaveLength(1);
    expect(await db.select().from(flagEvents)).toHaveLength(1); // one 'opened', nothing more
  });

  it('a dismissed flag stays quiet for the cooldown, and comes back as the next episode when the evidence doubles', async () => {
    const { farmer } = await unreachableFarmer(3);
    await runRiskFlags();
    const flag = (await allFlags())[0]!;
    await moveFlag(flag.id, 'dismissed', { note, reviewer: REVIEWER });

    const quiet = await runRiskFlags();
    expect(quiet).toMatchObject({ raised: 0, cooledDown: 1 });
    expect(await allFlags()).toHaveLength(1);

    await addFailedCalls(farmer.phone, 3); // 6 calls: twice what was seen
    const back = await runRiskFlags();
    expect(back.raised).toBe(1);
    const rows = (await allFlags()).sort((a, b) => a.createdAt - b.createdAt);
    expect(rows).toHaveLength(2);
    expect(rows[1]!.dedupeKey).toBe(`${rows[0]!.dedupeKey}#2`);
    expect(rows[1]!.status).toBe('open');
  });

  it('after the cooldown a still-present condition is raised again, as a new episode', async () => {
    await unreachableFarmer();
    await runRiskFlags();
    await moveFlag((await allFlags())[0]!.id, 'dismissed', { note, reviewer: REVIEWER });
    const facts = await gatherRiskFacts();
    const later = Date.now() + (DISMISSED_COOLDOWN_DAYS + 1) * DAY;
    const result = await runRiskFlags({ now: later, facts });
    expect(result.raised).toBe(1);
    expect(await allFlags()).toHaveLength(2);
  });

  it('after an older episode is purged, the next episode still gets a fresh key and is raised', async () => {
    const { farmer } = await unreachableFarmer(3);
    await runRiskFlags();
    const first = (await allFlags())[0]!;
    await moveFlag(first.id, 'dismissed', { note, reviewer: REVIEWER });
    await addFailedCalls(farmer.phone, 3); // doubled: episode #2
    await runRiskFlags();
    const second = (await allFlags()).find((r) => r.id !== first.id)!;
    expect(second.dedupeKey).toBe(`${first.dedupeKey}#2`);
    await moveFlag(second.id, 'dismissed', { note, reviewer: REVIEWER });
    // The first episode outlives its keeping period and is deleted; the second is still kept.
    await db.update(riskFlags).set({ closedAt: Date.now() - (DISMISSED_RETENTION_DAYS + 1) * DAY }).where(eq(riskFlags.id, first.id));
    expect(await purgeOldFlags()).toBe(1);

    const facts = await gatherRiskFacts();
    const result = await runRiskFlags({ now: Date.now() + (DISMISSED_COOLDOWN_DAYS + 1) * DAY, facts });
    expect(result.raised).toBe(1);
    const keys = (await allFlags()).map((r) => r.dedupeKey).sort();
    expect(keys).toEqual([`${first.dedupeKey}#2`, `${first.dedupeKey}#3`]);
  });

  it('a confirmed flag is left alone: nothing new is said about it', async () => {
    await unreachableFarmer();
    await runRiskFlags();
    await moveFlag((await allFlags())[0]!.id, 'confirmed', { note, reviewer: REVIEWER });
    const result = await runRiskFlags();
    expect(result).toMatchObject({ raised: 0, refreshed: 0 });
    expect(await allFlags()).toHaveLength(1);
  });
});

describe('closing, the only thing done without a person', () => {
  it('a flag still open after 30 days is closed, with the reason in its history, and does not come straight back', async () => {
    await unreachableFarmer();
    await runRiskFlags();
    const facts = await gatherRiskFacts();
    const later = Date.now() + (FLAG_EXPIRY_DAYS + 1) * DAY;
    const result = await runRiskFlags({ now: later, facts });
    expect(result.expiredStale).toBe(1);
    const row = (await allFlags())[0]!;
    expect(row).toMatchObject({ status: 'expired', closedAt: later });
    const events = await db.select().from(flagEvents).where(eq(flagEvents.flagId, row.id));
    expect(events.map((e) => e.kind).sort()).toEqual(['expired', 'opened']);
    expect(events.find((e) => e.kind === 'expired')).toMatchObject({ reviewer: 'system', note: 'risk.event.expired_stale' });

    const again = await runRiskFlags({ now: later + HOUR, facts });
    expect(again).toMatchObject({ raised: 0, cooledDown: 1 });
    expect(EXPIRED_COOLDOWN_DAYS).toBeGreaterThan(0);
  });

  it('a flag in review is closed by the clock too, but a dismissed or confirmed one is never changed by it', async () => {
    await unreachableFarmer();
    await runRiskFlags();
    const flag = (await allFlags())[0]!;
    await moveFlag(flag.id, 'in_review', { note, reviewer: REVIEWER });
    const facts = await gatherRiskFacts();
    await runRiskFlags({ now: Date.now() + 31 * DAY, facts });
    expect((await allFlags())[0]!.status).toBe('expired');

    await wipeRiskData();
    await unreachableFarmer();
    await runRiskFlags();
    await moveFlag((await allFlags())[0]!.id, 'confirmed', { note, reviewer: REVIEWER });
    const facts2 = await gatherRiskFacts();
    await runRiskFlags({ now: Date.now() + 400 * DAY, facts: facts2 });
    expect((await allFlags())[0]!.status).toBe('confirmed');
  });

  it('a flag whose condition has gone is closed as cleared; one a reviewer has opened is left in review', async () => {
    const { farmer } = await unreachableFarmer();
    const second = await unreachableFarmer();
    await runRiskFlags();
    const mine = (await allFlags()).find((r) => r.subjectId === farmer.id)!;
    await moveFlag(mine.id, 'in_review', { note, reviewer: REVIEWER });
    await db.delete(voiceCalls);
    const result = await runRiskFlags();
    expect(result.expiredCleared).toBe(1);
    const rows = await allFlags();
    expect(rows.find((r) => r.subjectId === second.farmer.id)).toMatchObject({ status: 'expired' });
    expect(rows.find((r) => r.id === mine.id)!.status).toBe('in_review');
    const cleared = await db.select().from(flagEvents).where(eq(flagEvents.flagId, rows.find((r) => r.subjectId === second.farmer.id)!.id));
    expect(cleared.find((e) => e.kind === 'expired')!.note).toBe('risk.event.expired_cleared');
  });

  it('keeps each kind for its own period and then deletes it with its history', async () => {
    const now = Date.now();
    const make = async (status: 'expired' | 'dismissed' | 'confirmed', closedDaysAgo: number) => {
      const row = (
        await db
          .insert(riskFlags)
          .values({ rule: 'R15_unreachable', category: 'help', severity: 'review', subjectKind: 'farmer', subjectId: 'f', sentence: '{"key":"risk.sentence.R15","params":{}}', status, shadow: false, dedupeKey: `t:${Math.random()}`, createdAt: now - 800 * DAY, closedAt: now - closedDaysAgo * DAY })
          .returning()
      )[0]!;
      await db.insert(flagEvents).values({ flagId: row.id, kind: 'opened', toStatus: 'open' });
      return row.id;
    };
    const goneExpired = await make('expired', EXPIRED_RETENTION_DAYS + 1);
    const keptExpired = await make('expired', EXPIRED_RETENTION_DAYS - 1);
    const goneDismissed = await make('dismissed', DISMISSED_RETENTION_DAYS + 1);
    const keptDismissed = await make('dismissed', DISMISSED_RETENTION_DAYS - 1);
    const goneConfirmed = await make('confirmed', CONFIRMED_RETENTION_DAYS + 1);
    const keptConfirmed = await make('confirmed', CONFIRMED_RETENTION_DAYS - 1);
    expect(CONFIRMED_RETENTION_DAYS).toBeGreaterThan(DISMISSED_RETENTION_DAYS);
    expect(await purgeOldFlags(now)).toBe(3);
    const left = new Set((await allFlags()).map((r) => r.id));
    expect([goneExpired, goneDismissed, goneConfirmed].some((id) => left.has(id))).toBe(false);
    expect([keptExpired, keptDismissed, keptConfirmed].every((id) => left.has(id))).toBe(true);
    expect(await db.select().from(flagEvents)).toHaveLength(3);
  });
});

describe('a platform-wide failure is one system flag, and the people inside it are left alone', () => {
  async function buyerWhoNeverPays() {
    const farmer = await makeFarmer();
    const buyer = await makeBuyer();
    const orders = [];
    for (let i = 0; i < 3; i++) {
      orders.push(await makeContract(farmer, buyer, await spreadLot(farmer, i), { state: 'CANCELLED', endedBy: 'system', endReasonKey: 'funding_failed', fundingAttempts: 2, fundedAt: null, acceptedAt: Date.now() - 6 * DAY, closedAt: Date.now() - 2 * DAY }));
    }
    orders.push(await makeContract(farmer, buyer, await spreadLot(farmer, 3), { state: 'ACCEPTED', fundedAt: null, acceptedAt: Date.now() - DAY }));
    return { farmer, buyer, orders };
  }

  async function holds(orderId: string, failed: number, ok: number) {
    for (let i = 0; i < failed + ok; i++) {
      await db.insert(payments).values({ contractId: orderId, direction: 'collection', provider: 'mock', providerRef: `ref-${Math.random()}`, amount: 1000, currency: 'GHS', counterpartyMsisdn: '233550000000', status: i < failed ? 'failed' : 'successful', createdAt: Date.now() - HOUR });
    }
  }

  it('without an outage the buyer is flagged (R6)', async () => {
    const { buyer } = await buyerWhoNeverPays();
    await runRiskFlags();
    const rows = await allFlags();
    expect(rows.map((r) => r.rule)).toEqual(['R6_buyer_failures']);
    expect(rows[0]).toMatchObject({ subjectKind: 'buyer', subjectId: buyer.id, category: 'trust' });
  });

  it('with most payments failing across the platform there is one S1 flag and no R6', async () => {
    const { orders } = await buyerWhoNeverPays();
    await holds(orders[0]!.id, 8, 2);
    const result = await runRiskFlags();
    const rows = await allFlags();
    expect(rows.map((r) => r.rule)).toEqual(['S1_failure_spike']);
    expect(rows[0]).toMatchObject({ category: 'system', subjectKind: 'group' });
    expect(rows[0]!.subjectId).toBe('platform:funding');
    expect(result.systemFlags).toBe(1); // R6 is also silent by its own check on the platform share
  });
});

describe('who can see a flag', () => {
  it('shadow flags are in no list unless asked for, and come into view when the mode is on', async () => {
    const { farmer } = await unreachableFarmer();
    await runRiskFlags();
    expect((await listFlags()).flags).toHaveLength(0);
    expect((await listFlags({ shadow: true })).flags).toHaveLength(1);
    const id = (await allFlags())[0]!.id;
    await expect(getFlag(id)).rejects.toMatchObject({ status: 404 });
    expect((await getFlag(id, { shadow: true })).id).toBe(id);
    expect(await flagsForPerson('farmer', farmer.id)).toHaveLength(0);
    expect(await flagsForPerson('farmer', farmer.id, { shadow: true })).toHaveLength(1);

    vi.stubEnv('RISK_FLAGS', 'on');
    const result = await runRiskFlags();
    expect(result.refreshed).toBe(1);
    expect((await allFlags())[0]!.shadow).toBe(false);
    expect((await listFlags()).flags).toHaveLength(1);
    expect((await listFlags({ shadow: true })).flags).toHaveLength(0);
    expect((await listFlags()).mode).toBe('on');
  });

  it('pages newest first with a cursor', async () => {
    for (let i = 0; i < 3; i++) await unreachableFarmer();
    await runRiskFlags();
    const first = await listFlags({ shadow: true, limit: 2 });
    expect(first.flags).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const rest = await listFlags({ shadow: true, limit: 2, cursor: first.nextCursor! });
    expect(rest.flags).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    const ids = [...first.flags, ...rest.flags].map((f) => f.id);
    expect(new Set(ids).size).toBe(3);
    await expect(listFlags({ shadow: true, cursor: 'not-a-cursor' })).rejects.toMatchObject({ status: 400 });
  });

  it('a flag is moved only forward, with a reason, and a closed one stays closed', async () => {
    await unreachableFarmer();
    await runRiskFlags();
    const id = (await allFlags())[0]!.id;
    await expect(moveFlag(id, 'dismissed', { note: ' ', reviewer: REVIEWER })).rejects.toMatchObject({ status: 400 });
    expect((await moveFlag(id, 'in_review', { note, reviewer: REVIEWER })).status).toBe('in_review');
    expect((await moveFlag(id, 'confirmed', { note, reviewer: REVIEWER })).status).toBe('confirmed');
    await expect(moveFlag(id, 'dismissed', { note, reviewer: REVIEWER })).rejects.toMatchObject({ status: 409 });
    const history = (await getFlag(id, { shadow: true })).events;
    expect(history.map((e) => e.kind)).toEqual(['opened', 'status', 'status']);
    expect(history[2]).toMatchObject({ toStatus: 'confirmed', note, reviewer: REVIEWER });
  });
});

describe('a flag is a question: nothing about the person or their records changes', () => {
  it('leaves farmers, buyers, lots and orders exactly as they were, through a run, a review and the clock', async () => {
    const { farmer, order } = await unreachableFarmer();
    const buyer = await makeBuyer({ phone: farmer.phone });
    await makeContract(farmer, buyer, await makeLot(farmer), { state: 'FUNDS_HELD' });
    const snapshot = async () => JSON.stringify([await db.select().from(farmers), await db.select().from(buyers), await db.select().from(lots), await db.select().from(contracts), await db.select().from(matches)]);
    const before = await snapshot();
    await runRiskFlags();
    expect((await allFlags()).length).toBeGreaterThanOrEqual(2);
    for (const row of await allFlags()) await moveFlag(row.id, 'confirmed', { note, reviewer: REVIEWER });
    await runRiskFlags({ now: Date.now() + 45 * DAY });
    expect(await snapshot()).toBe(before);
    expect((await db.select().from(contracts).where(eq(contracts.id, order.id)))[0]!.state).toBe('ACCEPTED');
  });

  it('writes only to the flag tables: every insert, update and delete under domain/risk names one of them', () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));
    const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'testKit.ts');
    expect(sources).toEqual(expect.arrayContaining(['engine.ts', 'facts.ts', 'service.ts', 'rules.ts']));
    const writes: string[] = [];
    for (const file of sources) {
      const text = readFileSync(`${dir}${file}`, 'utf8');
      for (const m of text.matchAll(/\.(insert|update|delete)\(\s*([A-Za-z_]+)/g)) writes.push(`${file}:${m[2]}`);
    }
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) expect(w).toMatch(/:(riskFlags|flagEvents)$/);
  });

  it('keeps no phone number, name or payout number in a flag, its history or what staff are shown', async () => {
    const { farmer } = await unreachableFarmer();
    const buyer = await makeBuyer({ phone: farmer.phone });
    await makeContract(farmer, buyer, await makeLot(farmer), { state: 'FUNDS_HELD' });
    const lotFarmer = await makeFarmer();
    await makeLot(lotFarmer, { createdAt: Date.now() - 4 * HOUR });
    await makeLot(lotFarmer, { createdAt: Date.now() - HOUR });
    await runRiskFlags();
    for (const row of await allFlags()) await moveFlag(row.id, 'in_review', { note, reviewer: REVIEWER });
    const views = await listFlags({ shadow: true });
    const detail = await Promise.all((await allFlags()).map((r) => getFlag(r.id, { shadow: true })));
    const everything = JSON.stringify([await allFlags(), await db.select().from(flagEvents), views, detail, await flagsForPerson('farmer', farmer.id, { shadow: true })]);
    for (const person of [farmer, buyer, lotFarmer]) {
      const digits = person.phone!.replace(/\D/g, '');
      expect(everything).not.toContain(digits);
      expect(everything).not.toContain(digits.slice(3)); // the local form of the number
      expect(everything).not.toContain(person.name);
    }
    expect(everything).not.toContain(farmer.momoMsisdn);
  });
});

describe('the sweep entry', () => {
  it('runs at most once an hour', async () => {
    const first = await runRiskFlagsIfDue();
    expect(first.ran).toBe(true);
    const second = await runRiskFlagsIfDue();
    expect(second).toMatchObject({ ran: false, reason: 'not_due' });
  });

  it('never throws into the sweep, whatever fails inside', async () => {
    vi.spyOn(db, 'select').mockImplementation((() => {
      throw new Error('the database went away');
    }) as never);
    const result = await runRiskFlagsIfDue(Date.now() + 5 * HOUR);
    expect(result.ran).toBe(false);
    expect(['error', 'not_due']).toContain(result.reason);
  });

  it('a gatherer that fails costs only its own rules, and closes nothing as cleared', async () => {
    await unreachableFarmer();
    await runRiskFlags();
    const facts = await gatherRiskFacts();
    facts.unreachable = [];
    facts.failed = ['unreachable'];
    const result = await runRiskFlags({ facts });
    expect(result.failed).toEqual(['unreachable']);
    expect(result.expiredCleared).toBe(0);
    expect((await allFlags())[0]!.status).toBe('open');
  });
});

describe('contracts.ended_by is set truthfully where an order ends', () => {
  const endOf = async (id: string) => {
    const row = (await db.select().from(contracts).where(eq(contracts.id, id)))[0]!;
    return { state: row.state, endedBy: row.endedBy, reason: row.endReasonKey, closed: row.closedAt !== null };
  };

  it('the farmer declining an offer', async () => {
    const farmer = await makeFarmer();
    const order = await makeContract(farmer, await makeBuyer(), await makeLot(farmer), { state: 'OFFERED', fundedAt: null, acceptedAt: null });
    await declineOffer(order.id, farmer.id);
    expect(await endOf(order.id)).toEqual({ state: 'DECLINED', endedBy: 'farmer', reason: 'offer_declined', closed: true });
  });

  it('an offer that ran out of time, ended by the system', async () => {
    const farmer = await makeFarmer();
    const order = await makeContract(farmer, await makeBuyer(), await makeLot(farmer), { state: 'OFFERED', fundedAt: null, acceptedAt: null });
    await db.update(matches).set({ status: 'offered', expiresAt: Date.now() - 1000 }).where(eq(matches.id, order.matchId));
    expect(await expireOffers()).toBe(1);
    expect(await endOf(order.id)).toEqual({ state: 'EXPIRED', endedBy: 'system', reason: 'offer_expired', closed: true });
  });

  it('a payment that never came in', async () => {
    const farmer = await makeFarmer();
    const order = await makeContract(farmer, await makeBuyer(), await makeLot(farmer), { state: 'ACCEPTED', fundedAt: null });
    await giveUpFunding(order.id, order.demandId);
    expect(await endOf(order.id)).toEqual({ state: 'CANCELLED', endedBy: 'system', reason: 'funding_failed', closed: true });
  });

  it('a pickup window that passed, and a grade that was rejected: both ended by the system, each with its own reason', async () => {
    const farmer = await makeFarmer();
    const buyer = await makeBuyer();
    const missed = await makeContract(farmer, buyer, await makeLot(farmer), { state: 'FUNDS_HELD' });
    await refundHold(missed.id, { reason: 'pickup_window_missed' });
    expect(await endOf(missed.id)).toEqual({ state: 'CANCELLED_REFUNDED', endedBy: 'system', reason: 'pickup_window_missed', closed: true });
    const rejected = await makeContract(farmer, buyer, await makeLot(farmer), { state: 'GRADED', finalGrade: 'REJECT', gradedAt: Date.now() });
    await refundHold(rejected.id, { reason: 'grade_reject' });
    expect(await endOf(rejected.id)).toEqual({ state: 'CANCELLED_REFUNDED', endedBy: 'system', reason: 'grade_reject', closed: true });
  });

  it('a caller that knows better may say who ended it and why; and an order still going has neither', async () => {
    const farmer = await makeFarmer();
    const order = await makeContract(farmer, await makeBuyer(), await makeLot(farmer), { state: 'ACCEPTED', fundedAt: null });
    await transitionContract(order.id, 'FUNDS_HELD', { type: 'system' });
    expect(await endOf(order.id)).toMatchObject({ state: 'FUNDS_HELD', endedBy: null, reason: null, closed: false });
    await transitionContract(order.id, 'CANCELLED_REFUNDED', { type: 'system' }, { endedBy: 'staff', endReason: 'staff_cancelled' });
    expect(await endOf(order.id)).toEqual({ state: 'CANCELLED_REFUNDED', endedBy: 'staff', reason: 'staff_cancelled', closed: true });
  });
});
