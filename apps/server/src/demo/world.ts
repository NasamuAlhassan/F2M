/**
 * The demo world: made-up farmers, buyers and drivers, open listings and requests, one order at
 * every stage, and about sixty days of finished trades behind them, so a judge opening F2M sees a
 * market that works. A presenter's reset calls `seedDemoWorld` on a database holding only the
 * reference data; `npm run demo:world -w @ftm/server` builds one in a throwaway local database.
 *
 * Honest by construction:
 * - every person, business and number is invented; phones are in one range no real Ghanaian
 *   number uses (DEMO_PHONE_PREFIX);
 * - everything runs inside the practice scope (domain/practice.ts): every price the world records,
 *   its deals included, is practice data (dataset 'sim'), never evidence on the real board, and its
 *   produce is graded by the offline grader, whose grades every screen labels a stand-in;
 * - its farmers use the languages of their regions (people.ts), so their texts and calls are in
 *   that language where a reviewed translation exists, English where not. Nothing is said in any
 *   language on their behalf: no spoken listing, no transcript;
 * - its maize, tomato, yam, rice and onion listings (open, and the orders on stage) show real
 *   photos from Wikimedia Commons (photos.ts), credited on every screen. A listing photo is card
 *   art: nothing grades it;
 * - trades go through the same domain steps a real trade takes (list, request or bid, accept, hold,
 *   hire a driver, pickup, grade, deliver, receive), so the ledger, the trace and every invariant hold.
 *   The past is made by running those steps on the world's own clock (clock.ts). The only direct
 *   inserts are the account links for signing in and the daily practice market prices.
 * - seeded random: the same call builds the same world (ids and lot codes aside).
 */
import crypto from 'node:crypto';
import {
  acceptJob,
  acceptOfferThread,
  addLotPhoto,
  addPhoto,
  asPractice,
  answerInvite,
  confirmJobPickup,
  confirmReceipt,
  config,
  counterOffer,
  createDemand,
  createGroup,
  db,
  DomainError,
  driverArrived,
  driverAtPickup,
  driverDeparted,
  fileClaim,
  finishVoiceCall,
  getCommodityByCode,
  getContract,
  getJob,
  getUnit,
  inviteMember,
  listCommodities,
  listOffersForFarmer,
  getPaymentProvider,
  placeBid,
  placePendingVoiceCalls,
  pollPaymentsOnce,
  PRACTICE_DATASET,
  PRIVACY_VERSION,
  rateOnDeal,
  readPhoto,
  recordConsent,
  registerBuyer,
  registerDriver,
  registerFarmer,
  registerLot,
  requestTransport,
  runGrading,
  schema,
  sendPendingNotifications,
  setVerification,
  shareDriverLocation,
  stillHeld,
  verifyGroup,
  type Buyer,
  type Contract,
  type Driver,
  type Farmer,
  type Lot,
  type Offer,
} from '@ftm/core';
import { and, eq, inArray, like, or } from 'drizzle-orm';
import sharp from 'sharp';
import { withWorldClock, type WorldClock } from './clock';
import { LISTING_PHOTOS, samplePhotoBytes } from './photos';
import { BUYERS, DRIVERS, FARMERS, GROUPS, SMALL, type Band, type BuyerSeed, type DriverSeed, type FarmerSeed, type Point } from './people';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HISTORY_DAYS = 60;

// ── Phones ─────────────────────────────────────────────────────────────────

/**
 * Every demo phone is +233 60 555 XXXX ("060 555 XXXX"). No Ghanaian mobile or fixed-line range
 * starts with 06, and 555 is the well-known made-up exchange, so none can be a real person's. Farmers
 * are 1001 on, buyers 2001 on, drivers 3001 on; none ends in 0000 or 0001, the numbers the mock
 * payment rail fails or leaves pending.
 */
export const DEMO_PHONE_PREFIX = '+23360555';
const demoPhone = (block: 1 | 2 | 3, n: number) => `${DEMO_PHONE_PREFIX}${block * 1000 + n}`;
export const isDemoPhone = (phone: string | null | undefined): boolean => typeof phone === 'string' && /^\+23360555\d{4}$/.test(phone);

// ── Crops ──────────────────────────────────────────────────────────────────

export interface CropSpec {
  unit: string;
  /** Usual price, pesewas per kg (the seed's reference figures). */
  base: number;
  /** A sale in units, smallest to largest. */
  units: [number, number];
  /** How the practice price moves over the sixty days, as a fraction (0.1 = ten percent up). */
  drift: number;
}

/** The demo world's crops: their unit, usual price and sale sizes (guests list from these too: demo/guest.ts). */
export const CROPS: Record<string, CropSpec> = {
  MAIZE: { unit: 'BAG_50KG', base: 400, units: [20, 70], drift: 0.05 },
  TOMATO: { unit: 'CRATE', base: 620, units: [6, 20], drift: 0.18 },
  YAM: { unit: 'HUNDRED', base: 360, units: [2, 6], drift: -0.08 },
  RICE: { unit: 'BAG_50KG', base: 960, units: [16, 50], drift: 0.02 },
  GROUNDNUT: { unit: 'BAG_50KG', base: 1250, units: [10, 36], drift: -0.04 },
  PEPPER: { unit: 'SACK', base: 860, units: [6, 18], drift: 0.08 },
  ONION: { unit: 'BAG_50KG', base: 690, units: [10, 28], drift: 0.1 },
  PLANTAIN: { unit: 'BUNCH', base: 355, units: [30, 110], drift: 0.03 },
  CASSAVA: { unit: 'SACK', base: 380, units: [6, 16], drift: 0 },
  MILLET: { unit: 'BAG_100KG', base: 750, units: [5, 18], drift: 0.04 },
  SORGHUM: { unit: 'BAG_100KG', base: 690, units: [5, 18], drift: 0.03 },
  SOYBEAN: { unit: 'BAG_100KG', base: 380, units: [8, 30], drift: -0.03 },
  COWPEA: { unit: 'BAG_100KG', base: 1010, units: [4, 14], drift: 0.06 },
};

/** The open listings: farmer, crop, units, declared grade, asking price against the day's level, ready in days, channel, days listed. */
type OpenListing = [farmer: string, crop: string, units: number, band: Band, ask: number, readyInDays: number, channel: 'ussd' | 'web' | 'ivr', daysListed: number];
const OPEN_SMALL: OpenListing[] = [
  ['ama', 'MAIZE', 60, 'B', 1.05, 0, 'ussd', 4],
  ['yawf', 'MAIZE', 30, 'A', 1.08, 0, 'ussd', 2],
  ['ayamba', 'GROUNDNUT', 25, 'A', 1.06, 0, 'ussd', 3],
  ['atinga', 'TOMATO', 12, 'B', 1.04, 0, 'ussd', 0],
  ['korkor', 'PEPPER', 10, 'B', 1.05, 0, 'web', 1],
  ['nana', 'PLANTAIN', 80, 'B', 1.03, 0, 'ivr', 1],
  ['kafui', 'CASSAVA', 12, 'B', 1.02, 0, 'ussd', 2],
  ['adiza', 'SOYBEAN', 20, 'B', 1.05, 0, 'web', 5],
  ['atinga', 'MILLET', 10, 'B', 1.04, 12, 'ussd', 3],
  ['ama', 'YAM', 3, 'B', 1.05, 0, 'ussd', 6],
  ['adiza', 'RICE', 30, 'A', 1.05, 0, 'ivr', 2],
  ['ayamba', 'ONION', 14, 'B', 1.05, 0, 'ussd', 1],
];

const OPEN_MORE: OpenListing[] = [
  ['sarpong', 'MAIZE', 50, 'B', 1.04, 21, 'web', 2],
  ['iddrisu', 'RICE', 40, 'A', 1.05, 0, 'ussd', 3],
  ['adongo', 'RICE', 30, 'A', 1.06, 0, 'ivr', 1],
  ['esi', 'RICE', 20, 'B', 1.04, 0, 'ussd', 4],
  ['dery', 'GROUNDNUT', 30, 'B', 1.05, 0, 'ussd', 2],
  ['edem', 'ONION', 18, 'B', 1.06, 0, 'ussd', 1],
  ['kwaku', 'TOMATO', 15, 'B', 1.05, 0, 'web', 0],
  ['akosua', 'PLANTAIN', 100, 'B', 1.02, 0, 'ussd', 2],
  ['ampofo', 'CASSAVA', 10, 'B', 1.03, 0, 'ussd', 3],
  ['bayor', 'MILLET', 12, 'B', 1.05, 0, 'ussd', 5],
  ['nabie', 'SORGHUM', 15, 'B', 1.04, 0, 'ussd', 4],
  ['wumbei', 'SORGHUM', 18, 'B', 1.03, 9, 'ussd', 2],
  ['fatimatu', 'SOYBEAN', 25, 'B', 1.05, 0, 'ussd', 3],
  ['memunatu', 'SOYBEAN', 20, 'A', 1.06, 0, 'ivr', 1],
  ['zenabu', 'COWPEA', 10, 'B', 1.05, 0, 'ussd', 2],
  ['azure', 'COWPEA', 8, 'A', 1.07, 0, 'ussd', 6],
  ['safia', 'YAM', 4, 'B', 1.04, 0, 'ussd', 3],
  ['nsor', 'YAM', 5, 'B', 1.05, 0, 'ussd', 1],
  ['quansah', 'PLANTAIN', 60, 'B', 1.04, 0, 'ivr', 2],
  ['ocansey', 'PEPPER', 8, 'B', 1.06, 0, 'ussd', 1],
];

/** Farmers with open listings: the ones judges meet first, so most of the history is theirs. */
const REGULARS = new Set([...OPEN_SMALL, ...OPEN_MORE].map((l) => l[0]));

const CAPACITY: Record<DriverSeed['vehicle'], number> = { tricycle: 400, van: 1500, light_truck: 5000 };

/** Practice market reports: real market names, made-up prices. */
const MARKETS = [
  { market: 'Makola', regionCode: 'GREATER_ACCRA', lift: 1.08 },
  { market: 'Kumasi Central', regionCode: 'ASHANTI', lift: 1 },
  { market: 'Techiman', regionCode: 'BONO_EAST', lift: 0.95 },
  { market: 'Tamale Aboabo', regionCode: 'NORTHERN', lift: 0.93 },
];

// ── Seeded random ──────────────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Dice {
  private readonly next: () => number;
  constructor(seed: number) {
    this.next = mulberry32(seed);
  }
  float(): number {
    return this.next();
  }
  between(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }
  int(lo: number, hi: number): number {
    return Math.floor(this.between(lo, hi + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(list: readonly T[]): T {
    if (list.length === 0) throw new Error('pick from an empty list');
    return list[Math.floor(this.next() * list.length)]!;
  }
}

// ── Summary ────────────────────────────────────────────────────────────────

export type DemoWorldSize = 'small' | 'full';
export type DemoStage = 'offered' | 'accepted' | 'fundsHeld' | 'driverHired' | 'pickedUp' | 'delivered' | 'claimOpen' | 'completed';

export interface DemoPerson {
  role: 'farmer' | 'buyer' | 'driver';
  id: string;
  name: string;
  phone: string;
  /** The account link made for this person, for a presenter's sign-in. */
  authUserId: string;
  /** What this person shows in the demo, when they have a scene. */
  scene: string | null;
}

export interface DemoWorldSummary {
  size: DemoWorldSize;
  /** The world's present moment. */
  now: number;
  tookMs: number;
  farmers: number;
  buyers: number;
  drivers: number;
  groups: number;
  regions: number;
  openListings: number;
  openRequests: number;
  /** Orders (and offers, for 'offered') at each stage when the world was made. */
  stages: Record<DemoStage, number>;
  history: { days: number; trades: number };
  /** Practice price rows the world holds (every one dataset 'sim'). */
  practicePrices: number;
  people: DemoPerson[];
}

const STAGE_SCENES: Partial<Record<DemoStage, string>> = {
  accepted: 'order accepted, payment hold on its way',
  fundsHeld: 'money held, no driver yet',
  driverHired: 'driver hired and heading to the farm',
  pickedUp: 'picked up, farmer’s advance paid, on the road',
  delivered: 'delivered, waiting for the buyer’s receipt',
  claimOpen: 'buyer reported a problem, farmer to answer',
};

// ── The builder ────────────────────────────────────────────────────────────

interface FarmerRow extends FarmerSeed {
  row: Farmer;
}
interface BuyerRow extends BuyerSeed {
  row: Buyer;
}
interface DriverRow extends DriverSeed {
  row: Driver;
}

type TradeEnd = 'accepted' | 'fundsHeld' | 'driverHired' | 'pickedUp' | 'delivered' | 'claimOpen' | 'completed';

interface TradePlan {
  farmer: FarmerRow;
  buyer: BuyerRow;
  crop: string;
  units: number;
  band: Band;
  /** Agreed price, pesewas per kg (before any counter). */
  perKg: number;
  /** 'request': the buyer posts a request and the engine bids; 'bid': the buyer bids on the listing. */
  via: 'request' | 'bid';
  counter: boolean;
  channel: 'ussd' | 'web' | 'ivr';
  driver: DriverRow | null;
  end: TradeEnd;
  /** How long each step waits, in ms. */
  pace: { toBid: number; negotiate: number; toTransport: number; toPickup: number; travel: number; toReceipt: number };
  ratings?: { farmerStars: number; buyerStars: number; driverStars: number; comment: string | null };
  /** The listing shows the crop's real photo, where there is one (the orders on stage; the past needs none). */
  photo?: boolean;
}

interface TradeResult {
  contract: Contract;
  jobId: string | null;
  driver: DriverRow | null;
}

let building: Promise<DemoWorldSummary> | null = null;

/** True when demo people are already in this database. */
export async function demoWorldExists(): Promise<boolean> {
  const pattern = `${DEMO_PHONE_PREFIX}%`;
  for (const table of [schema.farmers, schema.buyers, schema.drivers]) {
    if ((await db.select({ id: table.id }).from(table).where(like(table.phone, pattern)).limit(1)).length > 0) return true;
  }
  return false;
}

/**
 * Build the demo world on a database that holds only reference data (migrated and seeded).
 * Refuses, with a DomainError, when demo people are already here, when the reference data is
 * missing, or when payments are not simulated (a made-up trade must never touch a real rail).
 */
export async function seedDemoWorld(opts: { now?: number; size?: DemoWorldSize } = {}): Promise<DemoWorldSummary> {
  if (building) throw new DomainError('A demo world is being built already', 'DEMO_WORLD_BUSY', 409);
  building = (async () => {
    try {
      return await build(opts.now ?? Date.now(), opts.size ?? 'full');
    } finally {
      building = null;
    }
  })();
  return building;
}

async function build(now: number, size: DemoWorldSize): Promise<DemoWorldSummary> {
  const started = Date.now();
  try {
    if (listCommodities().length === 0) throw new Error('no crops');
  } catch {
    throw new DomainError('The reference data (crops, regions, prices) is missing: migrate and seed the database first', 'DEMO_NEEDS_REFERENCE_DATA', 409);
  }
  if (await demoWorldExists()) {
    throw new DomainError('Demo people are already in this database: wipe it (reset) before building the world again', 'DEMO_WORLD_EXISTS', 409);
  }
  if (getPaymentProvider().name !== 'mock') {
    throw new DomainError('The demo world needs simulated payments (PAYMENT_PROVIDER=mock): its trades must never touch a real money rail', 'DEMO_NEEDS_MOCK_PAYMENTS', 409);
  }

  const world = new World(now, size);
  const summary = await asPractice(() => withWorldClock(now - 80 * DAY, (clock) => world.build(clock)));
  return { ...summary, tookMs: Date.now() - started };
}

class World {
  private readonly dice = new Dice(20270124);
  private readonly farmers: FarmerRow[] = [];
  private readonly buyers: BuyerRow[] = [];
  private readonly drivers: DriverRow[] = [];
  private readonly people: DemoPerson[] = [];
  private readonly photos = new Map<Band, Buffer>();
  private clock!: WorldClock;
  private groups = 0;
  private trades = 0;
  private lotSeq = 0;
  /** Practice price level per crop, by days ago (0 = today). */
  private readonly walk = new Map<string, number[]>();

  constructor(
    private readonly now: number,
    private readonly size: DemoWorldSize,
  ) {}

  async build(clock: WorldClock): Promise<Omit<DemoWorldSummary, 'tookMs'>> {
    this.clock = clock;
    this.makeWalks();
    await this.makePeople();
    await this.makeGroups();
    await this.makeHistory();
    await this.makePresent();
    const practicePrices = await this.makeMarketPrices();
    await this.flushMessages();
    return {
      size: this.size,
      now: this.now,
      farmers: this.farmers.length,
      buyers: this.buyers.length,
      drivers: this.drivers.length,
      groups: this.groups,
      regions: new Set(this.farmers.map((f) => f.regionCode)).size,
      openListings: await this.countOpenListings(),
      openRequests: await this.countOpenRequests(),
      stages: await this.countStages(),
      history: { days: HISTORY_DAYS, trades: this.trades },
      practicePrices,
      people: this.people,
    };
  }

  private get full(): boolean {
    return this.size === 'full';
  }

  // ── prices ────────────────────────────────────────────────────────────────

  /** A gentle random walk per crop with a drift, so charts have a shape and deals follow it. */
  private makeWalks(): void {
    const dice = new Dice(7);
    for (const [code, spec] of Object.entries(CROPS)) {
      const levels: number[] = new Array(HISTORY_DAYS + 1);
      let noise = 0;
      for (let ago = HISTORY_DAYS; ago >= 0; ago -= 1) {
        noise = Math.max(-0.06, Math.min(0.06, noise * 0.8 + dice.between(-0.025, 0.025)));
        const trend = spec.drift * ((HISTORY_DAYS - ago) / HISTORY_DAYS);
        levels[ago] = spec.base * (1 - spec.drift / 2 + trend + noise);
      }
      this.walk.set(code, levels);
    }
  }

  private priceOn(crop: string, daysAgo: number): number {
    const levels = this.walk.get(crop)!;
    return levels[Math.max(0, Math.min(HISTORY_DAYS, Math.round(daysAgo)))]!;
  }

  private async makeMarketPrices(): Promise<number> {
    const markets = this.full ? MARKETS : MARKETS.slice(0, 2);
    const dice = new Dice(11);
    for (const commodity of listCommodities()) {
      if (!CROPS[commodity.code]) continue;
      const rows = [];
      for (let ago = HISTORY_DAYS; ago >= 0; ago -= 1) {
        for (const m of markets) {
          rows.push({
            commodityId: commodity.id,
            regionCode: m.regionCode,
            market: m.market,
            pricePerKg: Math.round(this.priceOn(commodity.code, ago) * m.lift * dice.between(0.97, 1.03)),
            source: 'market' as const,
            // Practice data, by name: weight 0 on the board and shown only as "Practice".
            dataset: PRACTICE_DATASET,
            refId: `demo:${commodity.code}:${m.market}:${ago}`,
            reporterKey: `demo-market:${m.market.toLowerCase().replace(/\s+/g, '-')}`,
            observedAt: this.dayStart(ago) + 9 * HOUR + dice.int(0, 90) * MINUTE,
          });
        }
      }
      await db.insert(schema.priceObservations).values(rows);
    }
    const all = await db.select({ id: schema.priceObservations.id }).from(schema.priceObservations).where(eq(schema.priceObservations.dataset, PRACTICE_DATASET));
    return all.length;
  }

  // ── people ────────────────────────────────────────────────────────────────

  private async makePeople(): Promise<void> {
    const farmerSeeds = this.full ? FARMERS : FARMERS.filter((f) => SMALL.farmers.includes(f.key));
    const driverSeeds = this.full ? DRIVERS : DRIVERS.filter((d) => SMALL.drivers.includes(d.key));

    // People join over the two weeks before the history starts.
    const joinFrom = this.now - (HISTORY_DAYS + 18) * DAY; // all in by about day 68
    let i = 0;
    for (const seed of BUYERS) {
      this.clock.set(joinFrom + i++ * 7 * HOUR);
      const phone = demoPhone(2, BUYERS.indexOf(seed) + 1);
      const row = await registerBuyer({ phone, name: seed.name, company: seed.company, regionCode: seed.regionCode });
      await db.update(schema.buyers).set({ gpsLat: seed.at.lat, gpsLng: seed.at.lng }).where(eq(schema.buyers.id, row.id));
      this.buyers.push({ ...seed, row: { ...row, gpsLat: seed.at.lat, gpsLng: seed.at.lng } });
      await this.account('buyer', row.id, phone, seed.name, `demo-buyer-${seed.key}`);
      await setVerification({ kind: 'buyer', id: row.id, level: 'verified', checks: ['phone', 'identity', 'momo_name'], reviewer: 'admin:demo-world' });
    }
    for (const seed of farmerSeeds) {
      this.clock.set(joinFrom + i++ * 4 * HOUR);
      const phone = demoPhone(1, FARMERS.indexOf(seed) + 1);
      const row = await registerFarmer({ phone, name: seed.name, regionCode: seed.regionCode, district: seed.town, gpsLat: seed.at.lat, gpsLng: seed.at.lng, locale: seed.locale });
      this.farmers.push({ ...seed, row });
      await this.account('farmer', row.id, phone, seed.name, `demo-farmer-${seed.key}`);
      // Most farmers have had their identity and mobile-money name checked; some only their phone.
      const verified = this.dice.chance(0.6);
      await setVerification({
        kind: 'farmer',
        id: row.id,
        level: verified ? 'verified' : 'partly',
        checks: verified ? ['phone', 'identity', 'momo_name'] : ['phone'],
        reviewer: 'admin:demo-world',
      });
    }
    for (const seed of driverSeeds) {
      this.clock.set(joinFrom + i++ * 5 * HOUR);
      const phone = demoPhone(3, DRIVERS.indexOf(seed) + 1);
      const row = await registerDriver({ phone, name: seed.name, regionCode: seed.regionCode, vehicleClassCode: seed.vehicle, gpsLat: seed.at.lat, gpsLng: seed.at.lng });
      this.drivers.push({ ...seed, row });
      await this.account('driver', row.id, phone, seed.name, `demo-driver-${seed.key}`);
      await setVerification({ kind: 'driver', id: row.id, level: 'verified', checks: ['phone', 'identity', 'momo_name'], reviewer: 'admin:demo-world' });
    }
  }

  /** The account link a presenter signs in through, and the privacy notice already agreed. */
  private async account(role: DemoPerson['role'], id: string, phone: string, name: string, authUserId: string): Promise<void> {
    await db.insert(schema.accounts).values({
      authUserId,
      phone,
      role,
      farmerId: role === 'farmer' ? id : null,
      buyerId: role === 'buyer' ? id : null,
      driverId: role === 'driver' ? id : null,
    });
    await recordConsent({ kind: role, id }, PRIVACY_VERSION, 'web');
    this.people.push({ role, id, name, phone, authUserId, scene: null });
  }

  private scene(role: DemoPerson['role'], id: string, scene: string): void {
    const person = this.people.find((p) => p.role === role && p.id === id);
    if (person && !person.scene) person.scene = scene;
  }

  private farmer(key: string): FarmerRow {
    const found = this.farmers.find((f) => f.key === key);
    if (!found) throw new Error(`demo farmer ${key} is not in the ${this.size} world`);
    return found;
  }
  private buyer(key: string): BuyerRow {
    return this.buyers.find((b) => b.key === key)!;
  }
  private driver(key: string): DriverRow {
    const found = this.drivers.find((d) => d.key === key);
    if (!found) throw new Error(`demo driver ${key} is not in the ${this.size} world`);
    return found;
  }
  private has(key: string): boolean {
    return this.farmers.some((f) => f.key === key);
  }

  private async makeGroups(): Promise<void> {
    let day = HISTORY_DAYS + 3;
    for (const g of GROUPS) {
      if (!this.full && !g.small) continue;
      if (!this.has(g.rep)) continue;
      this.clock.set(this.dayStart(day--) + 10 * HOUR);
      const rep = this.farmer(g.rep);
      const org = await createGroup(rep.row.id, { name: g.name, kind: g.kind, community: rep.town });
      for (const key of g.members.filter((k) => this.has(k))) {
        const member = this.farmer(key);
        await inviteMember(org.id, rep.row.id, member.row.phone);
        this.clock.advance(this.dice.int(20, 180) * MINUTE);
        await answerInvite(org.id, member.row.id, true, this.dice.chance(0.6) ? 'ussd' : 'web');
      }
      if (g.verified) await verifyGroup(org.id, 'admin:demo-world');
      this.groups += 1;
    }
  }

  // ── history ───────────────────────────────────────────────────────────────

  private async makeHistory(): Promise<void> {
    const days: number[] = [];
    if (this.full) {
      for (let ago = HISTORY_DAYS; ago >= 3; ago -= 1) {
        const roll = this.dice.float();
        const count = roll < 0.12 ? 0 : roll > 0.88 ? 2 : 1;
        for (let k = 0; k < count; k += 1) days.push(ago);
      }
    } else {
      days.push(56, 41, 27, 14, 6);
    }
    let previous = -1;
    for (const ago of days) {
      const start = this.dayStart(ago) + (ago === previous ? 11 : 7) * HOUR + this.dice.int(0, 90) * MINUTE;
      previous = ago;
      const plan = this.historyPlan(ago);
      if (!plan) continue;
      this.clock.set(start);
      await this.trade(plan);
      this.trades += 1;
      await this.flushMessages();
    }
  }

  private historyPlan(ago: number): TradePlan | null {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const buyer = this.dice.pick(this.buyers);
      const crop = this.dice.pick(buyer.crops);
      const growers = this.farmers.filter((f) => f.crops.includes(crop));
      if (growers.length === 0) continue;
      // Most of the history belongs to a core of farmers, so their records (and ratings, shown from
      // three up) fill out; the rest to others with open listings, a little to everyone.
      const core = growers.filter((f) => SMALL.farmers.includes(f.key));
      const regulars = growers.filter((f) => REGULARS.has(f.key));
      const roll = this.dice.float();
      const farmer = this.dice.pick(core.length > 0 && roll < 0.6 ? core : regulars.length > 0 && roll < 0.9 ? regulars : growers);
      const spec = CROPS[crop]!;
      const kgPerUnit = getUnit(getCommodityByCode(crop).id, spec.unit).kgPerUnit;
      let units = this.dice.int(spec.units[0], spec.units[1]);
      units = Math.max(1, Math.min(units, Math.floor(4800 / kgPerUnit)));
      const driver = this.driverFor(units * kgPerUnit);
      if (!driver) continue;
      return {
        farmer,
        buyer,
        crop,
        units,
        band: this.dice.pick(['A', 'B', 'B', 'B', 'C'] as const),
        perKg: Math.round(this.priceOn(crop, ago) * this.dice.between(0.95, 1.03)),
        via: this.dice.chance(0.55) ? 'request' : 'bid',
        counter: this.dice.chance(0.3),
        channel: this.dice.pick(['ussd', 'ussd', 'ussd', 'ivr', 'web'] as const),
        driver,
        end: 'completed',
        pace: {
          toBid: this.dice.int(40, 180) * MINUTE,
          negotiate: this.dice.int(15, 50) * MINUTE,
          toTransport: this.dice.int(30, 120) * MINUTE,
          toPickup: this.dice.int(2, 6) * HOUR,
          travel: 0, // from the distance
          toReceipt: this.dice.int(1, 5) * HOUR,
        },
        ratings: {
          farmerStars: this.dice.pick([4, 5, 5, 5]),
          buyerStars: this.dice.pick([3, 4, 4, 5, 5]),
          driverStars: this.dice.pick([4, 4, 5, 5]),
          comment: this.dice.chance(0.35) ? this.dice.pick(['Well bagged and on time.', 'Good clean produce.', 'Paid quickly, will sell again.', 'Driver was careful with the load.', 'Sizes were even, as promised.']) : null,
        },
      };
    }
    return null;
  }

  /** A driver whose vehicle carries the load, the smallest that does; any of that size. */
  private driverFor(kg: number): DriverRow | null {
    const fits = this.drivers.filter((d) => CAPACITY[d.vehicle] >= kg).sort((a, b) => CAPACITY[a.vehicle] - CAPACITY[b.vehicle]);
    if (fits.length === 0) return null;
    const smallest = CAPACITY[fits[0]!.vehicle];
    return this.dice.pick(fits.filter((d) => CAPACITY[d.vehicle] === smallest));
  }

  // ── one trade, through the domain ───────────────────────────────────────────

  private async listing(
    farmer: FarmerRow,
    crop: string,
    units: number,
    band: Band,
    askPerKg: number,
    channel: 'ussd' | 'web' | 'ivr',
    opts: { readyDate?: number; photo?: boolean } = {},
  ): Promise<Lot> {
    const spec = CROPS[crop]!;
    const kgPerUnit = getUnit(getCommodityByCode(crop).id, spec.unit).kgPerUnit;
    this.lotSeq += 1;
    const lot = await registerLot({
      farmerId: farmer.row.id,
      commodityCode: crop,
      unitCode: spec.unit,
      unitQty: units,
      declaredBand: band,
      askingPricePerUnit: cedis(askPerKg * kgPerUnit),
      harvestedAt: this.clock.now() - this.dice.int(1, 6) * DAY,
      readyDate: opts.readyDate,
      community: farmer.town,
      landmark: farmer.landmark,
      channel,
      clientKey: `demo-lot-${this.lotSeq}`,
    });
    await this.listingPhoto(farmer, lot, crop, opts.photo === true);
    return lot;
  }

  /** The crop's real photo on the listing card, through the same step a farmer's upload takes. */
  private async listingPhoto(farmer: FarmerRow, lot: Lot, crop: string, wanted: boolean): Promise<void> {
    const photo = wanted ? LISTING_PHOTOS[crop] : undefined;
    if (!photo) return;
    const bytes = await samplePhotoBytes(photo);
    if (bytes) await addLotPhoto({ lotId: lot.id, farmerId: farmer.row.id, buffer: bytes });
  }

  /** The offer now waiting on this farmer for this listing. */
  private async offerFor(farmer: FarmerRow, lotId: string): Promise<Offer> {
    const offer = (await listOffersForFarmer(farmer.row.id, 'open')).find((o) => o.lotId === lotId);
    if (!offer) throw new Error(`demo world: no offer reached ${farmer.name}'s listing`);
    return offer;
  }

  private async trade(plan: TradePlan): Promise<TradeResult> {
    const { farmer, buyer, crop, units, band } = plan;
    const kgPerUnit = getUnit(getCommodityByCode(crop).id, CROPS[crop]!.unit).kgPerUnit;
    const lot = await this.listing(farmer, crop, units, band, plan.perKg * 1.06, plan.channel, { photo: plan.photo });
    this.clock.advance(plan.pace.toBid);

    let offer: Offer;
    if (plan.via === 'request') {
      const commodity = getCommodityByCode(crop);
      const windowDays = Math.min(commodity.clock.maxWindowDays, 7);
      await createDemand({
        buyerId: buyer.row.id,
        commodityCode: crop,
        quantityKg: lot.quantityKg,
        minBand: band,
        basePricePerKg: plan.perKg,
        windowStart: this.clock.now(),
        windowEnd: this.clock.now() + windowDays * DAY - HOUR,
        regionCode: buyer.regionCode,
        gpsLat: buyer.at.lat,
        gpsLng: buyer.at.lng,
      });
      offer = await this.offerFor(farmer, lot.id);
    } else {
      offer = await placeBid({ buyerId: buyer.row.id, lotId: lot.id, units, pricePerUnit: Math.round(plan.perKg * kgPerUnit) });
    }
    this.clock.advance(plan.pace.negotiate);

    let contract: Contract;
    if (plan.counter) {
      await counterOffer(offer.id, 'farmer', farmer.row.id, { pricePerUnit: cedis(offer.pricePerUnit * 1.04) }, plan.channel);
      this.clock.advance(Math.round(plan.pace.negotiate / 2));
      contract = (await acceptOfferThread(offer.id, 'buyer', buyer.row.id, 'web')).contract!;
    } else {
      contract = (await acceptOfferThread(offer.id, 'farmer', farmer.row.id, plan.channel)).contract!;
    }
    if (plan.end === 'accepted') return { contract, jobId: null, driver: null };
    await this.settlePayments();
    await this.expect(contract.id, 'FUNDS_HELD');
    if (plan.end === 'fundsHeld') return { contract: await getContract(contract.id), jobId: null, driver: null };

    // The buyer hires a driver; the driver takes the job and the fee is held.
    this.clock.advance(plan.pace.toTransport);
    const hire = plan.driver!;
    const requested = await requestTransport(contract.id, buyer.row.id, undefined, hire.row.id);
    const offered = (await db
      .select()
      .from(schema.deliveryJobOffers)
      .where(and(eq(schema.deliveryJobOffers.jobId, requested.id), eq(schema.deliveryJobOffers.status, 'offered'))))[0];
    if (!offered) throw new Error(`demo world: no driver was offered job ${requested.jobCode}`);
    const driver = this.drivers.find((d) => d.row.id === offered.driverId) ?? hire;
    this.clock.advance(this.dice.int(2, 8) * MINUTE);
    await acceptJob(requested.id, driver.row.id);
    await this.settlePayments();
    const jobId = requested.id;
    if ((await getJob(jobId)).state !== 'FUNDS_HELD') throw new Error(`demo world: job ${requested.jobCode} is not funded`);
    if (plan.end === 'driverHired') return { contract: await getContract(contract.id), jobId, driver };

    // Pickup: loaded, photographed, graded; the farmer's advance goes out.
    this.clock.advance(plan.pace.toPickup);
    await driverAtPickup(jobId, driver.row.id);
    this.clock.advance(this.dice.int(20, 50) * MINUTE);
    await confirmJobPickup(jobId, driver.row.id);
    await addPhoto({ contractId: contract.id, buffer: await this.photo(band), actor: { type: 'buyer', id: buyer.row.id } });
    const grading = await runGrading(contract.id);
    if (grading.gradeBand === 'REJECT') throw new Error('demo world: a pickup photo graded REJECT');
    await this.settlePayments();
    this.clock.advance(this.dice.int(10, 30) * MINUTE);
    await driverDeparted(jobId, driver.row.id);
    if (plan.end === 'pickedUp') return { contract: await getContract(contract.id), jobId, driver };

    // The road: about 45 km an hour, and the driver says "arrived".
    const job = await getJob(jobId);
    const travel = plan.pace.travel || Math.min(12 * HOUR, Math.max(HOUR, Math.round((job.distanceKm / 45) * HOUR)));
    this.clock.advance(travel);
    await driverArrived(jobId, driver.row.id);
    await this.expect(contract.id, 'DELIVERED');
    if (plan.end === 'delivered') return { contract: await getContract(contract.id), jobId, driver };

    if (plan.end === 'claimOpen') {
      this.clock.advance(plan.pace.toReceipt);
      const delivered = await getContract(contract.id);
      const held = await stillHeld(delivered);
      await fileClaim({
        contractId: contract.id,
        buyerId: buyer.row.id,
        reason: 'short_weight',
        note: 'Two bags came in light on our scale.',
        deduction: Math.min(held, Math.round((delivered.agreedTotal ?? held) * 0.05)),
      });
      await this.settlePayments();
      return { contract: await getContract(contract.id), jobId, driver };
    }

    // The buyer confirms receipt: the driver is paid and the farmer's balance goes out.
    this.clock.advance(plan.pace.toReceipt);
    await confirmReceipt(contract.id, { type: 'buyer', id: buyer.row.id });
    await this.settlePayments();
    await this.expect(contract.id, 'SETTLED');
    if (plan.ratings) {
      this.clock.advance(this.dice.int(1, 6) * HOUR);
      const r = plan.ratings;
      await rateOnDeal({ contractId: contract.id, rater: { kind: 'buyer', id: buyer.row.id }, about: 'farmer', stars: r.farmerStars, comment: r.comment ?? undefined });
      await rateOnDeal({ contractId: contract.id, rater: { kind: 'farmer', id: farmer.row.id }, about: 'buyer', stars: r.buyerStars });
      await rateOnDeal({ contractId: contract.id, rater: { kind: 'buyer', id: buyer.row.id }, about: 'driver', stars: r.driverStars });
    }
    return { contract: await getContract(contract.id), jobId, driver };
  }

  /** The simulated rail answers after a moment: let it, then read every answer. */
  private async settlePayments(): Promise<void> {
    this.clock.advance(Math.max(config.MOCK_PAYMENT_DELAY_MS, 1000) + 30_000);
    await pollPaymentsOnce();
  }

  private async expect(contractId: string, state: Contract['state']): Promise<void> {
    const c = await getContract(contractId);
    if (c.state !== state) throw new Error(`demo world: order ${contractId.slice(0, 8)} is ${c.state}, expected ${state}`);
  }

  /**
   * A pickup photo the offline grader scores `band`: a crop-coloured texture, re-drawn until the
   * grader's hash of the stored picture lands on that band. Made once per band.
   */
  private async photo(band: Band): Promise<Buffer> {
    const cached = this.photos.get(band);
    if (cached) return cached;
    const dice = new Dice(band.charCodeAt(0) * 97);
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [w, h] = [320, 240];
      const pixels = Buffer.alloc(w * h * 3);
      for (let p = 0; p < pixels.length; p += 3) {
        const v = 140 + Math.floor(dice.float() * 90);
        pixels[p] = Math.min(255, v + 45);
        pixels[p + 1] = v;
        pixels[p + 2] = 40 + Math.floor(dice.float() * 40);
      }
      const raw = await sharp(pixels, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();
      if (mockBand(await readPhoto(raw)) === band) {
        this.photos.set(band, raw);
        return raw;
      }
    }
    throw new Error(`demo world: no photo grades ${band}`);
  }

  // ── the present: one order at every stage ──────────────────────────────────

  private async makePresent(): Promise<void> {
    const at = (hoursAgo: number) => this.now - hoursAgo * HOUR;
    const pace = (m: number) => ({ toBid: 30 * m * MINUTE, negotiate: 30 * m * MINUTE, toTransport: 40 * m * MINUTE, toPickup: 3 * m * HOUR, travel: 0, toReceipt: 90 * m * MINUTE });
    const price = (crop: string) => Math.round(this.priceOn(crop, 0));
    const plan = (p: Omit<TradePlan, 'via' | 'counter' | 'pace'> & Partial<Pick<TradePlan, 'via' | 'counter' | 'pace'>>): TradePlan => ({ via: 'request', counter: false, pace: pace(1), photo: true, ...p });

    // A claim: delivered last night, the buyer found two bags light this morning.
    this.clock.set(at(23));
    await this.present('claimOpen', plan({ farmer: this.farmer('ayamba'), buyer: this.buyer('queen'), crop: 'ONION', units: 24, band: 'B', perKg: price('ONION'), channel: 'ussd', driver: this.driver('kwame'), end: 'claimOpen', pace: { ...pace(1), travel: 7 * HOUR } }));
    // Delivered a few hours ago; the buyer has the rest of the day to confirm.
    this.clock.set(at(13));
    await this.present('delivered', plan({ farmer: this.farmer('adiza'), buyer: this.buyer('school'), crop: 'RICE', units: 40, band: 'A', perKg: price('RICE'), channel: 'ivr', via: 'bid', driver: this.driver('mensah'), end: 'delivered', pace: { ...pace(1), travel: 5 * HOUR } }));
    // On the road now: loaded this morning, graded, the farmer's advance paid.
    this.clock.set(at(7));
    const road = await this.present('pickedUp', plan({ farmer: this.farmer('yawf'), buyer: this.buyer('hotel'), crop: 'YAM', units: 6, band: 'B', perKg: price('YAM'), channel: 'ussd', driver: this.driver('issah'), end: 'pickedUp' }));
    await this.onTheRoad(road, 0.4);
    if (this.full) {
      this.clock.set(at(6.5));
      const second = await this.present('pickedUp', plan({ farmer: this.farmer('abdulai'), buyer: this.buyer('feedmill'), crop: 'MAIZE', units: 28, band: 'A', perKg: price('MAIZE'), channel: 'ussd', via: 'bid', counter: true, driver: this.driver('abu'), end: 'pickedUp', pace: pace(0.9) }));
      await this.onTheRoad(second, 0.25);
    }
    // A driver hired and on the way to the farm.
    this.clock.set(at(2.5));
    const hired = await this.present('driverHired', plan({ farmer: this.farmer('korkor'), buyer: this.buyer('hotel'), crop: 'TOMATO', units: 7, band: 'A', perKg: price('TOMATO'), channel: 'ussd', via: 'bid', driver: this.driver('kwesi'), end: 'driverHired', pace: pace(0.6) }));
    await this.toTheFarm(hired, 0.55);
    // Money held, no driver asked for yet.
    this.clock.set(at(1.6));
    await this.present('fundsHeld', plan({ farmer: this.farmer('kofi'), buyer: this.buyer('feedmill'), crop: 'MAIZE', units: 40, band: 'B', perKg: price('MAIZE'), channel: 'ussd', driver: null, end: 'fundsHeld' }));
    if (this.full) {
      this.clock.set(at(1.4));
      await this.present('fundsHeld', plan({ farmer: this.farmer('kwabena'), buyer: this.buyer('exporter'), crop: 'GROUNDNUT', units: 20, band: 'A', perKg: price('GROUNDNUT'), channel: 'web', via: 'bid', driver: null, end: 'fundsHeld' }));
    }

    await this.openMarket();

    // Last: an order just accepted, its payment hold still on its way (nothing polls after this).
    this.clock.set(at(0.1));
    await this.present('accepted', plan({ farmer: this.farmer('akua'), buyer: this.buyer('queen'), crop: 'TOMATO', units: 10, band: 'B', perKg: price('TOMATO'), channel: 'ussd', via: 'bid', driver: null, end: 'accepted', pace: pace(0.05) }));
    const lastMoment = this.clock.now();
    if (lastMoment > this.now + MINUTE) throw new Error('demo world: the present ran past now');
  }

  private async present(stage: TradeEnd, plan: TradePlan): Promise<TradeResult> {
    const result = await this.trade(plan);
    if (stage !== 'completed') {
      const scene = STAGE_SCENES[stage as DemoStage]!;
      this.scene('farmer', plan.farmer.row.id, scene);
      this.scene('buyer', plan.buyer.row.id, scene);
      if (result.driver) this.scene('driver', result.driver.row.id, scene);
    }
    return result;
  }

  /** The driver's shared position, part way from the farm to the buyer. */
  private async onTheRoad(result: TradeResult, share: number): Promise<void> {
    const job = await getJob(result.jobId!);
    this.clock.advance(Math.round(share * Math.max(HOUR, (job.distanceKm / 45) * HOUR)) / 4);
    await shareDriverLocation(job.id, result.driver!.row.id, along({ lat: job.pickupLat, lng: job.pickupLng }, { lat: job.dropoffLat, lng: job.dropoffLng }, share), { start: true });
  }

  /** The driver's shared position, part way from where they waited to the farm. */
  private async toTheFarm(result: TradeResult, share: number): Promise<void> {
    const job = await getJob(result.jobId!);
    this.clock.advance(20 * MINUTE);
    await shareDriverLocation(job.id, result.driver!.row.id, along(result.driver!.at, { lat: job.pickupLat, lng: job.pickupLng }, share), { start: true });
  }

  /**
   * Open listings for most crops, then the buyers' open requests. Requests made after the listings
   * get the engine's bids on the listings that fit, which wait on the farmers: the "offered" stage.
   * Perishable requests ask for a grade no listing declares, so they stay open instead of bidding on
   * produce whose offers lapse in two hours.
   */
  private async openMarket(): Promise<void> {
    const lots: Array<{ farmer: FarmerRow; lot: Lot }> = [];
    for (const [key, crop, units, band, ask, readyInDays, channel, daysListed] of this.full ? [...OPEN_SMALL, ...OPEN_MORE] : OPEN_SMALL) {
      const farmer = this.farmer(key);
      this.clock.set(this.now - daysListed * DAY - this.dice.int(3, 10) * HOUR);
      const readyDate = readyInDays > 0 ? this.clock.now() + readyInDays * DAY : undefined;
      lots.push({ farmer, lot: await this.listing(farmer, crop, units, band, this.priceOn(crop, daysListed) * ask, channel, { readyDate, photo: true }) });
    }

    type R = [buyer: string, crop: string, kg: number, minBand: Band, priceLift: number, windowDays: number, hoursAgo: number];
    const requests: R[] = [
      ['feedmill', 'MAIZE', 20_000, 'B', 0.98, 30, 5],
      ['exporter', 'GROUNDNUT', 8_000, 'A', 1.0, 45, 4.5],
      ['hotel', 'TOMATO', 520, 'A', 1.02, 2, 3],
      ['school', 'COWPEA', 3_000, 'B', 1.0, 20, 4],
    ];
    if (this.full) {
      requests.push(
        ['ricemill', 'RICE', 15_000, 'A', 0.99, 30, 3.5],
        ['queen', 'PEPPER', 900, 'A', 1.03, 2, 2.5],
        ['feedmill', 'SOYBEAN', 12_000, 'B', 0.98, 30, 2],
        ['school', 'YAM', 4_000, 'B', 1.0, 14, 1.8],
      );
    }
    for (const [key, crop, kg, minBand, lift, windowDays, hoursAgo] of requests) {
      const buyer = this.buyer(key);
      this.clock.set(this.now - hoursAgo * HOUR);
      await createDemand({
        buyerId: buyer.row.id,
        commodityCode: crop,
        quantityKg: kg,
        minBand,
        basePricePerKg: Math.round(this.priceOn(crop, 0) * lift),
        windowStart: this.clock.now(),
        windowEnd: this.clock.now() + windowDays * DAY - HOUR,
        regionCode: buyer.regionCode,
        gpsLat: buyer.at.lat,
        gpsLng: buyer.at.lng,
      });
      this.scene('buyer', buyer.row.id, 'open request, with the engine’s bids on matching listings');
    }

    // A farmer haggles: the groundnut bid the engine made is countered, so it is the buyer's turn.
    this.clock.set(this.now - 50 * MINUTE);
    const groundnut = lots.find((l) => l.farmer.key === 'ayamba' && l.lot.commodityId === getCommodityByCode('GROUNDNUT').id);
    if (groundnut) {
      const waiting = (await listOffersForFarmer(groundnut.farmer.row.id, 'open')).find((o) => o.lotId === groundnut.lot.id && o.turn === 'farmer');
      if (waiting) {
        await counterOffer(waiting.id, 'farmer', groundnut.farmer.row.id, { pricePerUnit: cedis(waiting.pricePerUnit * 1.05) }, 'ussd');
        this.scene('farmer', groundnut.farmer.row.id, 'countered a buyer’s bid, waiting for the answer');
      }
    }
    // A buyer bids straight on a listing: the plantain waits on the farmer's answer.
    this.clock.set(this.now - 25 * MINUTE);
    const plantain = lots.find((l) => l.farmer.key === 'nana');
    if (plantain) {
      const kgPerUnit = getUnit(plantain.lot.commodityId, CROPS.PLANTAIN!.unit).kgPerUnit;
      await placeBid({ buyerId: this.buyer('hotel').row.id, lotId: plantain.lot.id, units: Math.min(40, plantain.lot.unitQty), pricePerUnit: Math.round(this.priceOn('PLANTAIN', 0) * 0.98 * kgPerUnit) });
      this.scene('farmer', plantain.farmer.row.id, 'a buyer’s bid waiting for the answer');
    }
  }

  // ── tidying and counting ────────────────────────────────────────────────────

  /**
   * The texts and calls the world queued. On the simulated rails they go out now, at the world's
   * time, so an inbox reads as it happened and nothing months old goes out later. With a real
   * carrier configured they never go: the world's own (made-up numbers only) are closed as not sent.
   */
  private async flushMessages(): Promise<void> {
    const reason = 'Made-up demo number: never sent to a carrier';
    if (config.NOTIFY_PROVIDER === 'mock') await sendPendingNotifications();
    else {
      await db
        .update(schema.notifications)
        .set({ status: 'failed', error: reason })
        .where(and(eq(schema.notifications.status, 'pending'), like(schema.notifications.phone, `${DEMO_PHONE_PREFIX}%`)));
    }
    if (config.VOICE_PROVIDER === 'mock') await placePendingVoiceCalls();
    else {
      await db
        .update(schema.voiceCalls)
        .set({ status: 'failed', outcome: JSON.stringify({ result: reason }), updatedAt: Date.now() })
        .where(and(eq(schema.voiceCalls.status, 'pending'), like(schema.voiceCalls.phone, `${DEMO_PHONE_PREFIX}%`)));
    }
    // A made-up farmer never picks up. Left ringing, a call from the world's past would be dialled
    // again by the sweep after a reset, and ring over the presenter on the Demo phone: it ends
    // here, unanswered, at the world's time.
    const phones = this.farmers.map((f) => f.row.phone);
    const ringing = await db
      .select({ id: schema.voiceCalls.id })
      .from(schema.voiceCalls)
      .where(and(inArray(schema.voiceCalls.status, ['pending', 'placing']), inArray(schema.voiceCalls.phone, phones)));
    for (const call of ringing) await finishVoiceCall(call.id, 'no_answer', { result: 'no_answer' });
  }

  private dayStart(daysAgo: number): number {
    const day = this.now - daysAgo * DAY;
    return day - (day % DAY);
  }

  private async countOpenListings(): Promise<number> {
    const ids = this.farmers.map((f) => f.row.id);
    return (await db.select({ id: schema.lots.id }).from(schema.lots).where(and(inArray(schema.lots.farmerId, ids), inArray(schema.lots.status, ['registered', 'matched'])))).length;
  }

  private async countOpenRequests(): Promise<number> {
    const ids = this.buyers.map((b) => b.row.id);
    return (await db
      .select({ id: schema.demands.id })
      .from(schema.demands)
      .where(and(inArray(schema.demands.buyerId, ids), eq(schema.demands.origin, 'request'), or(eq(schema.demands.status, 'open'), eq(schema.demands.status, 'partially_matched'))))).length;
  }

  /** Every stage counted from the database as it stands, not from what the builder meant to make. */
  private async countStages(): Promise<Record<DemoStage, number>> {
    const ids = this.farmers.map((f) => f.row.id);
    const offers = await db.select({ id: schema.offers.id }).from(schema.offers).where(and(inArray(schema.offers.farmerId, ids), eq(schema.offers.status, 'open')));
    const orders = await db.select({ id: schema.contracts.id, state: schema.contracts.state }).from(schema.contracts).where(inArray(schema.contracts.farmerId, ids));
    const jobs = await db.select({ contractId: schema.deliveryJobs.contractId, state: schema.deliveryJobs.state }).from(schema.deliveryJobs).where(inArray(schema.deliveryJobs.farmerId, ids));
    const jobOf = new Map(jobs.map((j) => [j.contractId, j.state]));
    const count = (pick: (state: string, job: string | undefined) => boolean) => orders.filter((o) => pick(o.state, jobOf.get(o.id))).length;
    return {
      offered: offers.length,
      accepted: count((s) => s === 'ACCEPTED'),
      fundsHeld: count((s, j) => s === 'FUNDS_HELD' && j === undefined),
      driverHired: count((s, j) => s === 'FUNDS_HELD' && j === 'FUNDS_HELD'),
      pickedUp: count((_, j) => j === 'PICKED_UP'),
      delivered: count((s) => s === 'DELIVERED'),
      claimOpen: count((s) => s === 'CLAIMED'),
      completed: count((s) => s === 'SETTLED'),
    };
  }
}

// ── helpers ────────────────────────────────────────────────────────────────

/** Pesewas rounded to whole cedis, the way people price. */
function cedis(pesewas: number): number {
  return Math.max(100, Math.round(pesewas / 100) * 100);
}

function along(from: Point, to: Point, share: number): Point {
  return { lat: from.lat + (to.lat - from.lat) * share, lng: from.lng + (to.lng - from.lng) * share };
}

/** The band the offline grader gives one stored picture (providers/grading/mockProvider.ts): never REJECT. */
function mockBand(stored: Buffer): Band {
  const hash = crypto.createHash('sha256').update(stored.toString('base64')).digest();
  const roll = (hash[0]! / 255) * 100;
  return roll < 25 ? 'A' : roll < 70 ? 'B' : 'C';
}
