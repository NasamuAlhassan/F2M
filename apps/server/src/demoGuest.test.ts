import { randomUUID } from 'node:crypto';
import { acceptOfferThread, config, db, getCommodityByCode, listNotificationsForPhone, quoteTransport, registerFarmer, registerLot, schema } from '@ftm/core';
import { testBuyerToken } from '@ftm/core/testing';
import { eq, like, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { FastifyRequest } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildServer } from './buildServer';
import { listOpenOrders } from './demo/fastForward';
import { GUEST_REMOVAL_TABLES, GUEST_SESSION_MS, guestListing, signGuestToken, sweepGuests } from './demo/guest';
import { demoKickIdle } from './demo/kick';
import { isDemoPhone } from './demo/world';
import { sweepOnce } from './jobs/sweep';
import { clientAddress, GUEST_WINDOW_MS, GUESTS_PER_ADDRESS, MAX_GUESTS } from './routes/api/guest';

/**
 * "Look around as a guest" (demo/guest.ts): a private made-up person and a short signed session,
 * in demo mode only. This file's own throwaway database; no demo world (demoGuestWorld.test.ts
 * trades with one).
 */

let app: FastifyInstance;
let address = 0;
const original = { demoMode: config.demoMode, payments: config.PAYMENT_PROVIDER, admins: config.adminUserIds };

beforeAll(async () => {
  expect(config.DATABASE_PATH).toBe(':memory:');
  app = await buildServer({ logger: false });
});
afterAll(async () => {
  await app.close();
});
afterEach(async () => {
  await demoKickIdle();
  config.demoMode = original.demoMode;
  config.PAYMENT_PROVIDER = original.payments;
  config.adminUserIds = original.admins;
});

const demoOn = () => {
  config.demoMode = true;
};

/** Each test comes from its own address, so the per-address limit only bites where it is tested. */
const nextAddress = () => `198.51.100.${++address}`;

/**
 * A visit as the hosted site sends it: on Vercel, whose edge writes the visitor's address in
 * X-Vercel-Forwarded-For. (Off Vercel no forwarded header counts: see the limits below.)
 */
const start = async (role: string, from = nextAddress()) => {
  vi.stubEnv('VERCEL', '1');
  try {
    return await app.inject({ method: 'POST', url: '/api/demo/guest', payload: { role }, headers: { 'x-vercel-forwarded-for': from } });
  } finally {
    vi.unstubAllEnvs();
  }
};

const call = (method: 'GET' | 'POST', url: string, token: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object | undefined, headers: { authorization: `Bearer ${token}` } });

interface Session {
  token: string;
  role: string;
  name: string;
  expiresAt: number;
}

async function guest(role: 'buyer' | 'farmer' | 'driver'): Promise<Session> {
  const res = await start(role);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Session;
}

async function me(token: string) {
  const res = await call('GET', '/api/account/me', token);
  return { status: res.statusCode, account: res.statusCode === 200 ? (res.json() as { account: { role: string; id: string; phone: string; name: string } | null }).account : null };
}

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { sub: string; phone: string; role: string; iat: number; exp: number };

describe('outside demo mode', () => {
  it('there is no guest route', async () => {
    config.demoMode = false;
    const res = await start('buyer');
    expect(res.statusCode).toBe(404);
    expect(await db.select().from(schema.accounts).where(like(schema.accounts.authUserId, 'demo-guest-%'))).toHaveLength(0);
  });

  it('a guest token is refused outright, however well signed, and works again only in demo mode', async () => {
    demoOn();
    const { token } = await guest('buyer');
    expect((await me(token)).status).toBe(200);

    config.demoMode = false;
    expect((await me(token)).status).toBe(401);
    expect((await call('GET', '/api/market/lots', token)).statusCode).toBe(401);

    // Demo mode with something real connected is not demo mode either.
    config.demoMode = true;
    config.PAYMENT_PROVIDER = 'manual';
    expect((await me(token)).status).toBe(401);
    expect((await start('farmer')).statusCode).toBe(404);

    config.PAYMENT_PROVIDER = original.payments;
    expect((await me(token)).status).toBe(200);
  });
});

describe('a guest', () => {
  it('is a made-up person on the demo number range, one of each kind', async () => {
    demoOn();
    const buyer = await guest('buyer');
    const farmer = await guest('farmer');
    const driver = await guest('driver');
    for (const [session, role] of [[buyer, 'buyer'], [farmer, 'farmer'], [driver, 'driver']] as const) {
      const { account } = await me(session.token);
      expect(account?.role).toBe(role);
      // +233 60 555 XXXX, in the guests' own block (4000 on), never the demo world's people (1001–3999).
      expect(isDemoPhone(account!.phone)).toBe(true);
      expect(account!.phone).toMatch(/^\+23360555[4-9]\d{3}$/);
      expect(account!.name).toMatch(/^Guest (buyer|farmer|driver) \d{4}$/);
    }
    const phones = await Promise.all([buyer, farmer, driver].map(async (s) => (await me(s.token)).account!.phone));
    expect(new Set(phones).size).toBe(3);

    // The farmer has one open listing; the driver a van.
    const dash = await call('GET', '/api/farmer/dashboard', farmer.token);
    expect(dash.statusCode, dash.body).toBe(200);
    const lots = (dash.json() as { lots: Array<{ status: string }> }).lots;
    expect(lots).toHaveLength(1);
    const profile = await call('GET', '/api/driver/profile', driver.token);
    expect(profile.statusCode, profile.body).toBe(200);
    expect(JSON.stringify(profile.json())).toContain('van');
  });

  it('a guest farmer lists their own crop and amount, not the same twenty bags of maize as every guest before', async () => {
    // From the guest's own id: the same guest always gets the same listing.
    expect(guestListing('demo-guest-a')).toEqual(guestListing('demo-guest-a'));
    const seen = Array.from({ length: 300 }, (_, i) => guestListing(`demo-guest-${i}`));
    // Crops a demo buyer has a standing request for, at the grade it asks (demo/world.ts openMarket),
    // so an offer still comes at once; amounts within the demo world's own sizes for that crop.
    const wants: Record<string, { band: string; unit: string; units: [number, number] }> = {
      MAIZE: { band: 'B', unit: 'BAG_50KG', units: [20, 70] },
      GROUNDNUT: { band: 'A', unit: 'BAG_50KG', units: [10, 36] },
      COWPEA: { band: 'B', unit: 'BAG_100KG', units: [4, 14] },
    };
    expect(new Set(seen.map((l) => l.crop))).toEqual(new Set(Object.keys(wants)));
    for (const l of seen) {
      const w = wants[l.crop]!;
      expect(l).toMatchObject({ band: w.band, unit: w.unit });
      expect(l.units).toBeGreaterThanOrEqual(w.units[0]);
      expect(l.units).toBeLessThanOrEqual(w.units[1]);
    }
    expect(new Set(seen.map((l) => `${l.crop} ${l.units}`)).size).toBeGreaterThan(30);

    // A guest farmer's listing is exactly theirs.
    demoOn();
    const session = await guest('farmer');
    const want = guestListing(claimsOf(session.token).sub);
    const { account } = await me(session.token);
    const [lot] = await db.select().from(schema.lots).where(eq(schema.lots.farmerId, account!.id));
    expect(lot!.commodityId).toBe(getCommodityByCode(want.crop).id);
    expect(lot).toMatchObject({ unitQty: want.units, declaredBand: want.band });
  });

  it('a guest buyer is in Kumasi, near the farms: a van from Kofi’s Techiman is a fair sum, not GHS 1,219', async () => {
    demoOn();
    const session = await guest('buyer');
    const { account } = await me(session.token);
    const [row] = await db.select().from(schema.buyers).where(eq(schema.buyers.id, account!.id));
    expect(row).toMatchObject({ regionCode: 'ASHANTI', gpsLat: 6.66, gpsLng: -1.6 });

    // The stage's sale: the guest buys twenty bags of maize from a farmer where Kofi farms (demo/people.ts).
    const farmer = await registerFarmer({ phone: '+233207498402', name: 'Techiman Farmer', regionCode: 'BONO_EAST', district: 'Techiman', gpsLat: 7.59, gpsLng: -1.939 });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'MAIZE', unitCode: 'BAG_50KG', unitQty: 20, declaredBand: 'B' });
    const bid = await call('POST', `/api/lots/${lot.id}/bids`, session.token, { units: 20, pricePerUnit: 20_600 });
    expect(bid.statusCode, bid.body).toBeLessThan(300);
    const { contract } = await acceptOfferThread((bid.json() as { offer: { id: string } }).offer.id, 'farmer', farmer.id);
    // The rate card is unchanged (van: GHS 40 and GHS 4 a km, straight line): only the distance is nearer.
    const van = await quoteTransport(contract!.id, 'van');
    expect(van.vehicleClass).toMatchObject({ baseFee: 4000, perKmRate: 400 });
    expect(van.distanceKm).toBeGreaterThan(90);
    expect(van.distanceKm).toBeLessThan(120);
    expect(van.quoteAmount).toBeLessThan(55_000); // about GHS 480 on a GHS 4,120 sale
  });

  it('has a session of at most two hours, and an expired or over-long token is refused', async () => {
    demoOn();
    const before = Date.now();
    const session = await guest('buyer');
    const claims = claimsOf(session.token);
    expect(session.expiresAt - before).toBeLessThanOrEqual(GUEST_SESSION_MS + 1000);
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(GUEST_SESSION_MS);

    // The same guest, signed with the server's own secret, but past its time: refused.
    const past = Date.now() - GUEST_SESSION_MS - 1000;
    const expired = await signGuestToken({ v: 1, sub: claims.sub, role: 'buyer', phone: claims.phone, iat: past, exp: past + GUEST_SESSION_MS });
    expect((await me(expired)).status).toBe(401);
    // Or longer than a guest lives: refused, even though it has not run out.
    const long = await signGuestToken({ v: 1, sub: claims.sub, role: 'buyer', phone: claims.phone, iat: Date.now(), exp: Date.now() + GUEST_SESSION_MS + 60_000 });
    expect((await me(long)).status).toBe(401);
    // Or a number outside the guests' block.
    const world = await signGuestToken({ v: 1, sub: claims.sub, role: 'buyer', phone: '+233605551001', iat: Date.now(), exp: Date.now() + 60_000 });
    expect((await me(world)).status).toBe(401);
  });

  it('can only be itself: a changed token is refused, and normal logins still work', async () => {
    demoOn();
    const a = await guest('buyer');
    const b = await guest('buyer');
    const [, , sig] = a.token.split('.');
    const bodyB = b.token.split('.')[1];
    // B's claims under A's signature, and A's with one letter changed.
    expect((await me(`f2mguest.${bodyB}.${sig}`)).status).toBe(401);
    const claims = claimsOf(a.token);
    const forged = Buffer.from(JSON.stringify({ ...claims, sub: `demo-guest-${randomUUID()}` })).toString('base64url');
    expect((await me(`f2mguest.${forged}.${sig}`)).status).toBe(401);
    expect((await me(`${a.token}x`)).status).toBe(401);
    expect((await me(a.token)).account?.name).toBe(a.name);

    // The ordinary login path is untouched while guests are about.
    const buyer = await testBuyerToken();
    expect((await me(buyer)).status).toBe(200);
  });

  it('never opens a staff desk or makes a second profile, even if its id were on the reviewer list', async () => {
    demoOn();
    const session = await guest('farmer');
    config.adminUserIds = [claimsOf(session.token).sub];
    expect((await call('GET', '/api/admin/summary', session.token)).statusCode).toBe(403);
    expect((await call('GET', '/api/inspector/me', session.token)).statusCode).toBe(403);
    const again = await call('POST', '/api/account/register', session.token, { role: 'buyer', name: 'Someone else', regionCode: 'ASHANTI' });
    expect(again.statusCode).toBe(403);
    // A farmer guest is not a buyer either.
    expect((await call('GET', '/api/market/lots', session.token)).statusCode).toBe(401);
  });

  it('a guest buyer goes by their own name, with no business name: on the farmer’s texts and the stage card', async () => {
    demoOn();
    const session = await guest('buyer');
    const { account } = await me(session.token);
    expect(account!.name).toMatch(/^Guest buyer \d{4}$/);
    expect((await db.select().from(schema.buyers).where(eq(schema.buyers.id, account!.id)))[0]!.company).toBeNull();

    // The guest bids on a farmer's maize: the farmer's text names the guest.
    const farmer = await registerFarmer({ phone: '+233207498401', name: 'Texted Farmer', regionCode: 'BONO_EAST' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'MAIZE', unitCode: 'BAG_50KG', unitQty: 20, declaredBand: 'B' });
    const bid = await call('POST', `/api/lots/${lot.id}/bids`, session.token, { units: 20, pricePerUnit: 20_000 });
    expect(bid.statusCode, bid.body).toBeLessThan(300);
    const texts = (await listNotificationsForPhone(farmer.phone)).map((n) => n.message);
    expect(texts.some((m) => m.includes(`${account!.name} offers`)), texts.join('\n')).toBe(true);
    expect(texts.join('\n')).not.toContain('Looking around');

    // Accepted, it is an order; the presenter's list (the stage card) names the guest as the buyer.
    const { offer } = bid.json() as { offer: { id: string } };
    const { contract } = await acceptOfferThread(offer.id, 'farmer', farmer.id);
    const listed = (await listOpenOrders(200)).find((o) => o.id === contract!.id);
    expect(listed).toMatchObject({ farmer: 'Texted Farmer', buyer: account!.name });
  });
});

describe('limits', () => {
  it(`makes at most ${GUESTS_PER_ADDRESS} guests per address in ten minutes`, async () => {
    demoOn();
    const from = nextAddress();
    for (let i = 0; i < GUESTS_PER_ADDRESS; i += 1) expect((await start('buyer', from)).statusCode).toBe(201);
    const refused = await start('buyer', from);
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(refused.json().error.code).toBe('RATE_LIMITED');
    // Someone else is not held up.
    expect((await start('buyer')).statusCode).toBe(201);
  });

  it('suits a booth: thirty visits per address in ten minutes, two hundred guests at most', () => {
    // A booth's visitors share the venue's Wi-Fi, and may share the hosted site's proxy too.
    expect(GUESTS_PER_ADDRESS).toBe(30);
    expect(GUEST_WINDOW_MS).toBe(10 * 60_000);
    expect(MAX_GUESTS).toBe(200);
  });

  it('off Vercel, counts the connection, never a forwarded header a visitor can write', async () => {
    demoOn();
    // Every injected request connects from the same place; each claims another address.
    for (let i = 0; i < GUESTS_PER_ADDRESS; i += 1) {
      const res = await app.inject({ method: 'POST', url: '/api/demo/guest', payload: { role: 'buyer' }, headers: { 'x-forwarded-for': `203.0.113.${i}`, 'x-vercel-forwarded-for': `203.0.114.${i}`, 'x-real-ip': `203.0.115.${i}` } });
      expect(res.statusCode, res.body).toBe(201);
    }
    const refused = await app.inject({ method: 'POST', url: '/api/demo/guest', payload: { role: 'buyer' }, headers: { 'x-forwarded-for': '203.0.113.250' } });
    expect(refused.statusCode).toBe(429);
  });

  it('on Vercel, keys on the address its edge writes; elsewhere on the connection', () => {
    const req = (headers: Record<string, string>, ip = '10.0.0.9') => ({ headers, ip }) as unknown as FastifyRequest;
    const hosted = { VERCEL: '1' } as NodeJS.ProcessEnv;
    // Vercel's own header first, its first entry when there are several.
    expect(clientAddress(req({ 'x-vercel-forwarded-for': '41.66.1.2, 76.76.21.9', 'x-forwarded-for': '9.9.9.9' }), hosted)).toBe('41.66.1.2');
    // The others it writes too, in its absence.
    expect(clientAddress(req({ 'x-real-ip': '41.66.1.3' }), hosted)).toBe('41.66.1.3');
    expect(clientAddress(req({ 'x-forwarded-for': '41.66.1.4, 10.1.1.1' }), hosted)).toBe('41.66.1.4');
    expect(clientAddress(req({}), hosted)).toBe('10.0.0.9');
    // Off Vercel any of them could be written by the visitor: only the connection counts.
    expect(clientAddress(req({ 'x-vercel-forwarded-for': '41.66.1.2', 'x-real-ip': '41.66.1.3', 'x-forwarded-for': '41.66.1.4' }), {} as NodeJS.ProcessEnv)).toBe('10.0.0.9');
  });

  it(`stops at ${MAX_GUESTS} guests alive, whatever the addresses`, async () => {
    demoOn();
    const have = Number((await db.select().from(schema.accounts).where(like(schema.accounts.authUserId, 'demo-guest-%'))).length);
    // Bare login rows to fill the places, on numbers (+233 60 559 XXXX) only they use.
    const filler = Array.from({ length: Math.max(0, MAX_GUESTS - have) }, (_, i) => ({
      authUserId: `demo-guest-${randomUUID()}`,
      phone: `+23360559${1000 + i}`,
      role: 'buyer' as const,
    }));
    await db.insert(schema.accounts).values(filler);
    try {
      const full = await start('driver');
      expect(full.statusCode).toBe(503);
      expect(full.json().error.code).toBe('DEMO_FULL');
    } finally {
      for (const row of filler) await db.delete(schema.accounts).where(eq(schema.accounts.authUserId, row.authUserId));
    }
    expect((await start('driver')).statusCode).toBe(201);
  });
});

describe('cleaning up', () => {
  it('knows every table that points at what it removes', async () => {
    const rowsOf = <T,>(result: unknown): T[] => (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
    const keys = rowsOf<{ child: string; parent: string }>(
      await db.execute(sql`
        select tc.table_name as child, ccu.table_name as parent
        from information_schema.table_constraints tc
        join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
        where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'f2m'`),
    );
    expect(keys.length).toBeGreaterThan(20);
    const handled = new Set<string>(GUEST_REMOVAL_TABLES);
    const tables = new Set(rowsOf<{ t: string }>(await db.execute(sql`select table_name as t from information_schema.tables where table_schema = 'f2m'`)).map((r) => r.t));
    for (const t of handled) expect(tables.has(t), `${t} is not a table`).toBe(true);
    const missed = keys.filter((k) => handled.has(k.parent) && !handled.has(k.child)).map((k) => `${k.child} -> ${k.parent}`);
    expect(missed).toEqual([]);
  });

  it('the sweep removes guests two hours old, and everything that was theirs', async () => {
    demoOn();
    const farmer = await guest('farmer');
    const buyer = await guest('buyer');
    const farmerAccount = (await me(farmer.token)).account!;
    const buyerAccount = (await me(buyer.token)).account!;

    // Not yet two hours old: kept.
    await sweepGuests(Date.now());
    expect((await me(farmer.token)).status).toBe(200);

    // Two hours on, the sweep takes them: people, listing, account link, consent.
    await sweepOnce(Date.now() + GUEST_SESSION_MS + 60_000);
    expect(await db.select().from(schema.farmers).where(eq(schema.farmers.id, farmerAccount.id))).toHaveLength(0);
    expect(await db.select().from(schema.buyers).where(eq(schema.buyers.id, buyerAccount.id))).toHaveLength(0);
    expect(await db.select().from(schema.lots).where(eq(schema.lots.farmerId, farmerAccount.id))).toHaveLength(0);
    expect(await db.select().from(schema.consents).where(eq(schema.consents.subjectId, farmerAccount.id))).toHaveLength(0);
    expect(await db.select().from(schema.accounts).where(eq(schema.accounts.phone, farmerAccount.phone))).toHaveLength(0);
    expect((await me(farmer.token)).status).toBe(401);

    // Only guests: the shared test buyer, a real-style login, is still here.
    expect((await me(await testBuyerToken())).status).toBe(200);
  });
});
