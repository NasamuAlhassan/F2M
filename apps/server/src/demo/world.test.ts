import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allJournalsBalanced, AVAILABLE_LOCALES, buildBoard, config, db, expireStaleVoiceCalls, getMediaStore, placePendingVoiceCalls, REPO_ROOT, SAMPLE_PHOTOS, schema } from '@ftm/core';
import { testLoginToken } from '@ftm/core/testing';
import { inArray, like } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../buildServer';
import { FARMERS } from './people';
import { DEMO_PHONE_PREFIX, demoWorldExists, isDemoPhone, seedDemoWorld, type DemoWorldSummary } from './world';

const realDateNow = Date.now;
let app: FastifyInstance;
let world: DemoWorldSummary;
let pricesBefore: Set<string>;
let farmersBefore: Set<string>;
let buyersBefore: Set<string>;
let wallMs = 0;

const person = (role: 'farmer' | 'buyer' | 'driver', name: string) => {
  const found = world.people.find((p) => p.role === role && p.name === name);
  if (!found) throw new Error(`no ${role} ${name} in the demo world`);
  return found;
};
const tokenFor = (p: { authUserId: string; phone: string }) => testLoginToken(p.authUserId, p.phone);
const get = async <T>(url: string, token?: string): Promise<T> => {
  const res = await app.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} });
  expect(res.statusCode, `${url}: ${res.body.slice(0, 300)}`).toBe(200);
  return res.json() as T;
};

beforeAll(async () => {
  pricesBefore = new Set((await db.select({ id: schema.priceObservations.id }).from(schema.priceObservations)).map((r) => r.id));
  farmersBefore = new Set((await db.select({ id: schema.farmers.id }).from(schema.farmers)).map((r) => r.id));
  buyersBefore = new Set((await db.select({ id: schema.buyers.id }).from(schema.buyers)).map((r) => r.id));
  expect(await demoWorldExists()).toBe(false);
  const started = realDateNow();
  world = await seedDemoWorld({ size: 'small' });
  wallMs = realDateNow() - started;
  app = await buildServer({ logger: false });
}, 240_000);

afterAll(async () => {
  await app?.close();
});

describe('the demo world (small)', () => {
  it('builds on a database holding only reference data, in reasonable time', () => {
    expect(wallMs).toBeLessThan(120_000);
    expect(world.farmers).toBeGreaterThanOrEqual(10);
    expect(world.regions).toBeGreaterThanOrEqual(8);
    expect(world.buyers).toBe(6);
    expect(world.drivers).toBeGreaterThanOrEqual(4);
    expect(world.groups).toBeGreaterThanOrEqual(1);
    expect(world.history.trades).toBeGreaterThanOrEqual(5);
  });

  it('gives the world clock back: the process keeps the real time', () => {
    expect(Date.now).toBe(realDateNow);
    expect(Math.abs(Date.now() - (performance.timeOrigin + performance.now()))).toBeLessThan(5_000);
  });

  it('has an order at every stage, and open listings and requests', () => {
    for (const [stage, count] of Object.entries(world.stages)) expect(count, stage).toBeGreaterThanOrEqual(1);
    expect(world.openListings).toBeGreaterThanOrEqual(8);
    expect(world.openRequests).toBeGreaterThanOrEqual(3);
  });

  it('keeps every ledger journal balanced', async () => {
    expect(await allJournalsBalanced()).toBe(true);
  });

  it('records every price it makes, its deals included, as practice data', async () => {
    const made = (await db.select().from(schema.priceObservations)).filter((r) => !pricesBefore.has(r.id));
    expect(made.length).toBe(world.practicePrices);
    expect(made.length).toBeGreaterThan(1000);
    // Its trades wrote asks, requests, bids and deals: each one practice, none real evidence.
    for (const source of ['market', 'ask', 'request', 'deal'] as const) expect(made.some((r) => r.source === source), source).toBe(true);
    expect(made.filter((r) => r.dataset !== 'sim')).toEqual([]);
  });

  it('uses only phone numbers from the made-up range', async () => {
    const farmers = (await db.select().from(schema.farmers)).filter((f) => !farmersBefore.has(f.id));
    const buyers = (await db.select().from(schema.buyers)).filter((b) => !buyersBefore.has(b.id));
    const drivers = await db.select().from(schema.drivers);
    const people = [...farmers, ...buyers, ...drivers];
    expect(people.length).toBe(world.farmers + world.buyers + world.drivers);
    for (const p of people) {
      expect(isDemoPhone(p.phone), String(p.phone)).toBe(true);
      expect(p.momoMsisdn).toBe(p.phone?.slice(1));
    }
    for (const a of await db.select().from(schema.accounts)) if (a.authUserId.startsWith('demo-')) expect(isDemoPhone(a.phone)).toBe(true);
    // Every text and call the world queued goes to one of its own made-up people.
    for (const n of await db.select().from(schema.notifications)) expect(isDemoPhone(n.phone), n.phone).toBe(true);
    for (const c of await db.select().from(schema.voiceCalls)) expect(isDemoPhone(c.phone), c.phone).toBe(true);
    // The range is clear of the numbers the test suites and the practice server use.
    expect(DEMO_PHONE_PREFIX).toBe('+23360555');
    expect(isDemoPhone('+233555000123')).toBe(false);
    expect(isDemoPhone('+233200000017')).toBe(false);
  });

  it('refuses to build a second world on top of the first', async () => {
    await expect(seedDemoWorld({ size: 'small' })).rejects.toMatchObject({ code: 'DEMO_WORLD_EXISTS' });
  });

  it('fills the Market a buyer browses', async () => {
    const buyer = person('buyer', 'Dennis Tetteh');
    const { lots } = await get<{ lots: Array<{ commodityCode: string; farmerName: string | null; remainingKg: number }> }>('/api/market/lots', tokenFor(buyer));
    expect(lots.length).toBeGreaterThanOrEqual(8);
    expect(new Set(lots.map((l) => l.commodityCode)).size).toBeGreaterThanOrEqual(7);
    expect(lots.every((l) => l.farmerName && l.remainingKg > 0)).toBe(true);
  });

  it('fills the price charts with practice prices, and never the real board', async () => {
    const practice = await buildBoard({ simulated: true });
    const withPractice = practice.crops.filter((c) => c.lines.observed?.kind === 'practice' && c.lines.observed.pricePerKg !== null);
    expect(withPractice.length).toBeGreaterThanOrEqual(10);

    const real = await buildBoard({ simulated: false });
    for (const crop of real.crops) {
      expect(crop.lines.observed, crop.commodityCode).toBeNull();
      expect(crop.headline?.pricePerKg ?? null, crop.commodityCode).toBeNull();
    }

    // The practice market fills the charts where the world lives, in demo mode, and the answer says it is practice.
    type Overview = { simulated: boolean; crops: Array<{ commodityCode: string; spark: number[] }> };
    const demoMode = config.demoMode;
    config.demoMode = true;
    try {
      const overview = await get<Overview>('/api/prices/overview');
      expect(overview.simulated).toBe(true);
      expect(overview.crops.filter((c) => c.spark.length >= 8).length).toBeGreaterThanOrEqual(10);
    } finally {
      config.demoMode = demoMode;
    }
    // On a real server they are evidence of nothing: not one chart point comes from them.
    const realOverview = await get<Overview>('/api/prices/overview');
    expect(realOverview.simulated).toBe(false);
    expect(realOverview.crops.every((c) => c.spark.length === 0)).toBe(true);
  });

  it('fills the order pages of buyers, farmers and drivers', async () => {
    const queen = person('buyer', 'Akosua Boatemaa');
    const { contracts } = await get<{ contracts: Array<{ state: string }> }>('/api/contracts', tokenFor(queen));
    expect(contracts.map((c) => c.state)).toEqual(expect.arrayContaining(['CLAIMED', 'ACCEPTED']));

    const allStates = new Set<string>();
    for (const b of world.people.filter((p) => p.role === 'buyer')) {
      for (const c of (await get<{ contracts: Array<{ state: string }> }>('/api/contracts', tokenFor(b))).contracts) allStates.add(c.state);
    }
    expect([...allStates]).toEqual(expect.arrayContaining(['ACCEPTED', 'FUNDS_HELD', 'GRADED', 'DELIVERED', 'CLAIMED', 'SETTLED']));

    const onTheRoad = person('driver', 'Issah Fuseini');
    const { jobs } = await get<{ jobs: Array<{ state: string }> }>('/api/driver/jobs', tokenFor(onTheRoad));
    expect(jobs.map((j) => j.state)).toContain('PICKED_UP');

    const farmer = person('farmer', 'Yaw Frimpong Manu');
    const dashboard = await get<{ stats: { activeListings: number; matchedContracts: number } }>('/api/farmer/dashboard', tokenFor(farmer));
    expect(dashboard.stats.matchedContracts).toBeGreaterThanOrEqual(1);

    const exporter = person('buyer', 'Nii Armah Quaye');
    const { offers } = await get<{ offers: Array<{ turn: string | null }> }>('/api/offers?status=open', tokenFor(exporter));
    expect(offers.some((o) => o.turn === 'buyer')).toBe(true); // a farmer's counter waits on the buyer
  });

  it('gives its farmers the languages of their regions, and their calls use them', async () => {
    const supported = AVAILABLE_LOCALES.map((l) => l.code as string);
    for (const f of FARMERS) expect(supported, f.key).toContain(f.locale);
    const spoken = (...regions: string[]) => FARMERS.filter((f) => regions.includes(f.regionCode)).map((f) => f.locale);
    // Twi across the Akan regions, with some English.
    const akan = spoken('ASHANTI', 'BONO', 'BONO_EAST', 'EASTERN', 'CENTRAL', 'AHAFO');
    expect(akan.filter((l) => l === 'tw').length / akan.length).toBeGreaterThan(0.75);
    expect(new Set(akan)).toEqual(new Set(['tw', 'en']));
    // Ewe in Volta and Oti, Dagbani in Northern and North East, Kusaal around Bawku.
    expect(new Set(spoken('VOLTA', 'OTI'))).toEqual(new Set(['ee']));
    expect(new Set(spoken('NORTHERN', 'NORTH_EAST'))).toEqual(new Set(['dag']));
    expect(FARMERS.filter((f) => f.locale === 'kus').map((f) => f.regionCode)).toEqual(['UPPER_EAST', 'UPPER_EAST']);
    expect(spoken('UPPER_EAST')).toContain('kus');
    // Hausa only in northern towns; English in several regions.
    const north = ['NORTHERN', 'NORTH_EAST', 'SAVANNAH', 'UPPER_EAST', 'UPPER_WEST'];
    const hausa = FARMERS.filter((f) => f.locale === 'ha');
    expect(hausa.length).toBeGreaterThanOrEqual(2);
    for (const f of hausa) expect(north, f.key).toContain(f.regionCode);
    expect(new Set(FARMERS.filter((f) => f.locale === 'en').map((f) => f.regionCode)).size).toBeGreaterThanOrEqual(4);
    // The stage farmer speaks English until the presenter switches him live: no unreviewed Twi by surprise.
    expect(FARMERS.find((f) => f.key === 'kofi')!.locale).toBe('en');

    // Stored as seeded: the small world alone speaks all six.
    const stored = (await db.select().from(schema.farmers)).filter((f) => !farmersBefore.has(f.id));
    expect(stored).toHaveLength(world.farmers);
    for (const row of stored) expect(row.locale, String(row.name)).toBe(FARMERS.find((f) => f.name === row.name)!.locale);
    expect(stored.find((f) => f.name === 'Kofi Boateng Asare')?.locale).toBe('en');
    expect(new Set(stored.map((f) => f.locale))).toEqual(new Set(supported));

    // The impact page counts every one of them.
    const impact = await get<{ languages: Array<{ code: string; farmers: number }> }>('/api/public/impact');
    expect(new Set(impact.languages.map((l) => l.code))).toEqual(new Set(supported));

    // A call to a farmer is in the farmer's language (the words fall back to English where no reviewed translation exists).
    const localeOf = new Map(stored.map((f) => [f.phone, f.locale]));
    const calls = (await db.select().from(schema.voiceCalls)).filter((c) => localeOf.has(c.phone));
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.locale, c.phone).toBe(localeOf.get(c.phone));
    expect(calls.some((c) => c.locale !== 'en')).toBe(true);

    // Nothing was said in any language: no spoken listing, no transcript, no call answered.
    expect(await db.select().from(schema.voiceListings)).toEqual([]);
    // Every call is in the world's past and closed: a made-up farmer never answered, and none is left
    // pending or ringing, so after a reset the sweep does not dial it again on the Demo phone.
    for (const c of calls) expect(['no_answer', 'failed'], c.status).toContain(c.status);
    // The sweep's call steps, as after a reset, an hour on: nothing of the world's is dialled again.
    await expireStaleVoiceCalls(Date.now() + 60 * 60_000);
    await placePendingVoiceCalls();
    const ringing = (await db.select().from(schema.voiceCalls)).filter((c) => localeOf.has(c.phone) && (c.status === 'pending' || c.status === 'placing'));
    expect(ringing).toEqual([]);
  });

  it('shows real produce photos on its maize, tomato, yam, rice and onion listings, and grades none of them', async () => {
    const buyer = person('buyer', 'Dennis Tetteh');
    const { lots } = await get<{ lots: Array<{ id: string; commodityCode: string; photoUrl: string | null }> }>('/api/market/lots', tokenFor(buyer));
    const photoCrops = ['MAIZE', 'TOMATO', 'YAM', 'RICE', 'ONION'];
    const shown = lots.filter((l) => photoCrops.includes(l.commodityCode));
    expect(new Set(shown.map((l) => l.commodityCode))).toEqual(new Set(photoCrops));
    for (const l of shown) {
      const slug = /\/photos\/commons\/([a-z0-9-]+)\.jpg$/.exec(l.photoUrl ?? '')?.[1];
      const sample = SAMPLE_PHOTOS.find((p) => p.slug === slug);
      expect(sample, `${l.commodityCode}: ${l.photoUrl}`).toBeDefined();
      expect(sample!.crop).toBe(l.commodityCode);
      expect(sample!.fromGhana).toBe(true); // a listing never shows the photo taken outside Ghana
      expect(await getMediaStore().exists(`photos/commons/${slug}.jpg`)).toBe(true);
    }
    // Other crops keep the labelled representative photo (no photo of their own).
    for (const l of lots.filter((x) => !photoCrops.includes(x.commodityCode))) expect(l.photoUrl, l.commodityCode).toBeNull();

    // The photos are listing photos: no order, and no grade read from them.
    const rows = await db.select().from(schema.photos).where(like(schema.photos.path, 'photos/commons/%'));
    expect(rows.length).toBeGreaterThanOrEqual(shown.length);
    expect(rows.every((p) => p.contractId === null && p.gradingId === null)).toBe(true);
    expect(await db.select().from(schema.gradings).where(inArray(schema.gradings.lotId, shown.map((l) => l.id)))).toEqual([]);
    // Every grade the world holds is the labelled stand-in: no model was asked about made-up produce.
    const grades = await db.select().from(schema.gradings);
    expect(grades.length).toBeGreaterThan(0);
    expect(grades.every((g) => g.provider === 'mock' && g.model === null && g.readAt === null)).toBe(true);
  });
});

describe('npm run demo:world', () => {
  it('refuses to start when DATABASE_URL is set', () => {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'demo-world.ts');
    const run = spawnSync(process.execPath, ['--import', 'tsx', script], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: 'postgres://someone@db.example.invalid:5432/postgres' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/Refusing: DATABASE_URL is set/);
  });
});
