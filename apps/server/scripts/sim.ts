/**
 * The made-up world behind `npm run sim` (sim-run.ts sets it up first): people to sign in
 * as without passwords, listings, one deal at each stage, drivers that move, and daily
 * prices. Run only through sim-run.ts.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  acceptJob,
  addInspector,
  addPhoto,
  confirmJobPickup,
  confirmReceipt,
  createDemand,
  db,
  driverArrived,
  driverAtPickup,
  getContract,
  getJob,
  listCommodities,
  listMarketPrices,
  MockPaymentProvider,
  normalizePhone,
  pollPaymentsOnce,
  PRIVACY_VERSION,
  recordConsent,
  registerBuyer,
  registerDriver,
  registerFarmer,
  registerLot,
  REPO_ROOT,
  requestTransport,
  runGrading,
  schema,
  setPaymentProvider,
  setTokenVerifier,
  setVerification,
  shareDriverLocation,
} from '@ftm/core';
import { acceptFor } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import { buildServer } from '../src/buildServer';
import { startSweepJobs } from '../src/jobs/sweep';

if (process.env.F2M_SIM !== '1') {
  console.error('Run this with `npm run sim`, which gives it its own database.');
  process.exit(1);
}

const DAY = 24 * 60 * 60 * 1000;
const API_PORT = 3100;
const WEB_PORT = 5273;
/** Ticks of 3 seconds for a driver to cover one leg: about three minutes. */
const TICKS_PER_LEG = 60;

// ── Signing in ───────────────────────────────────────────────────────────
// A token here is just a name. This process is the only one that accepts them.
setTokenVerifier(async (token) => {
  const [scheme, authUserId, phone] = token.split(':');
  if (scheme !== 'sim' || !authUserId) throw new Error('not a simulation token');
  return { authUserId, phone: phone || null };
});

type Role = 'farmer' | 'buyer' | 'driver' | 'inspector' | 'reviewer';
const users: Array<{ token: string; role: Role; name: string; label: string }> = [];
let made = 0;
/** Numbers nobody owns in this simulation; the mock rails fail those ending 0000 or 0001. */
const nextPhone = () => `+233200${String((made += 1)).padStart(5, '0')}7`;

function signIn(role: Role, authUserId: string, phone: string, name: string, label: string) {
  users.push({ token: `sim:${authUserId}:${normalizePhone(phone).slice(1)}`, role, name, label });
}

async function account(role: 'farmer' | 'buyer' | 'driver', roleId: string, phone: string, name: string, label: string) {
  const authUserId = `sim-${role}-${made}`;
  await db.insert(schema.accounts).values({
    authUserId,
    phone: normalizePhone(phone),
    role,
    farmerId: role === 'farmer' ? roleId : null,
    buyerId: role === 'buyer' ? roleId : null,
    driverId: role === 'driver' ? roleId : null,
  });
  // Already agreed, so the demo is not covered in reminders.
  await recordConsent({ kind: role, id: roleId }, PRIVACY_VERSION, 'web');
  signIn(role, authUserId, phone, name, label);
}

// Mock money lands at once, so nobody waits on a made-up phone.
setPaymentProvider(new MockPaymentProvider(0));

// ── People ───────────────────────────────────────────────────────────────
type Point = { lat: number; lng: number };

async function farmer(name: string, regionCode: string, town: string, at: Point, label: string) {
  const phone = nextPhone();
  const row = await registerFarmer({ phone, name, regionCode, district: town, gpsLat: at.lat, gpsLng: at.lng });
  await account('farmer', row.id, phone, name, label);
  return { ...row, town, at, regionCode };
}

async function buyer(name: string, company: string, regionCode: string, at: Point, label: string) {
  const phone = nextPhone();
  const row = await registerBuyer({ phone, name, company, regionCode });
  await db.update(schema.buyers).set({ gpsLat: at.lat, gpsLng: at.lng }).where(eq(schema.buyers.id, row.id));
  await account('buyer', row.id, phone, name, label);
  return { ...row, at, regionCode };
}

async function driver(name: string, regionCode: string, at: Point, label: string) {
  const phone = nextPhone();
  const row = await registerDriver({ phone, name, regionCode, vehicleClassCode: 'van', pin: '1234', gpsLat: at.lat, gpsLng: at.lng });
  await account('driver', row.id, phone, name, label);
  return { ...row, at };
}

type Farmer = Awaited<ReturnType<typeof farmer>>;
type Buyer = Awaited<ReturnType<typeof buyer>>;
type Driver = Awaited<ReturnType<typeof driver>>;

// ── Deals ────────────────────────────────────────────────────────────────
interface Crop {
  code: string;
  unit: string;
  qty: number;
  kg: number;
  pricePerKg: number;
}
const CROPS: Record<string, Crop> = {
  maize: { code: 'MAIZE', unit: 'BAG_50KG', qty: 10, kg: 500, pricePerKg: 420 },
  yam: { code: 'YAM', unit: 'HUNDRED', qty: 2, kg: 500, pricePerKg: 380 },
  rice: { code: 'RICE', unit: 'BAG_50KG', qty: 12, kg: 600, pricePerKg: 900 },
};

async function listing(who: Farmer, commodityCode: string, unitCode: string, unitQty: number, band: 'A' | 'B' | 'C', askingPricePerKg?: number) {
  return registerLot({
    farmerId: who.id,
    commodityCode,
    unitCode,
    unitQty,
    declaredBand: band,
    askingPricePerKg,
    community: who.town,
    landmark: `Behind the ${who.town} Presby school`,
    channel: 'web',
  });
}

/** A listing and a matching request: the bid is now waiting on the farmer. */
async function bid(who: Farmer, to: Buyer, crop: Crop) {
  const lot = await listing(who, crop.code, crop.unit, crop.qty, 'B');
  await createDemand({
    buyerId: to.id,
    commodityCode: crop.code,
    quantityKg: crop.kg,
    minBand: 'B',
    basePricePerKg: crop.pricePerKg,
    windowStart: Date.now(),
    windowEnd: Date.now() + 7 * DAY,
    regionCode: to.regionCode,
    gpsLat: to.at.lat,
    gpsLng: to.at.lng,
  });
  return lot;
}

/** An accepted, paid order. */
async function paidOrder(who: Farmer, to: Buyer, crop: Crop) {
  const lot = await bid(who, to, crop);
  const order = await acceptFor(who.id, lot.id);
  await pollPaymentsOnce();
  return { lot, orderId: order.id };
}

/** A paid delivery job this driver has taken. */
async function takenJob(who: Farmer, to: Buyer, crop: Crop, by: Driver) {
  const { orderId } = await paidOrder(who, to, crop);
  const job = await requestTransport(orderId, to.id, 'van', by.id);
  await acceptJob(job.id, by.id);
  await pollPaymentsOnce();
  return { jobId: job.id, orderId };
}

/** A random-noise photo: the offline grader reads its band from the bytes. */
async function photo(): Promise<Buffer> {
  const [w, h] = [800, 600];
  const noise = crypto.randomBytes(w * h * 3);
  return sharp(noise, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 80 }).toBuffer();
}

async function load(jobId: string, driverId: string) {
  await driverAtPickup(jobId, driverId);
  await confirmJobPickup(jobId, driverId);
  const job = await getJob(jobId);
  await addPhoto({ contractId: job.contractId, buffer: await photo(), actor: { type: 'buyer', id: job.buyerId } });
  await runGrading(job.contractId);
  await pollPaymentsOnce();
}

// ── The world ────────────────────────────────────────────────────────────
console.log('Building the simulation…');
const ama = await farmer('Ama Serwaa', 'ASHANTI', 'Ejura', { lat: 7.38, lng: -1.36 }, 'Farmer with a bid waiting');
const kofi = await farmer('Kofi Boateng', 'BONO_EAST', 'Techiman', { lat: 7.59, lng: -1.94 }, 'Farmer with a paid order');
const yaw = await farmer('Yaw Frimpong', 'BONO_EAST', 'Kintampo', { lat: 8.05, lng: -1.73 }, 'Farmer: driver coming to the farm');
const adiza = await farmer('Adiza Mahama', 'NORTHERN', 'Tamale', { lat: 9.4, lng: -0.84 }, 'Farmer: load on the road');
const akua = await farmer('Akua Donkor', 'BONO', 'Wenchi', { lat: 7.74, lng: -2.1 }, 'Farmer with listings');
const atinga = await farmer('Atinga Ayamga', 'UPPER_EAST', 'Bolgatanga', { lat: 10.79, lng: -0.85 }, 'Farmer with a finished sale');

const accra = await buyer('Adjoa Mensah', 'Accra Fresh Markets', 'GREATER_ACCRA', { lat: 5.6, lng: -0.19 }, 'Buyer in Accra');
const kumasi = await buyer('Kwabena Owusu', 'Kumasi Grain Traders', 'ASHANTI', { lat: 6.69, lng: -1.62 }, 'Buyer in Kumasi');

const you = await driver('Kwame Asante', 'ASHANTI', { lat: 7.2, lng: -1.4 }, 'Driver: a job to accept, you drive it');
const toFarm = await driver('Issah Fuseini', 'BONO_EAST', { lat: 7.75, lng: -1.7 }, 'Driver: moving by himself, to a farm');
const loaded = await driver('Mensah Tetteh', 'NORTHERN', { lat: 9.35, lng: -0.9 }, 'Driver: moving by himself, loaded');
const history = await driver('Yakubu Sanda', 'UPPER_EAST', { lat: 10.7, lng: -0.9 }, 'Driver with a finished trip');

await addInspector({ authUserId: 'sim-inspector', name: 'Efua Quaye', phone: nextPhone(), regionCode: 'ASHANTI', credentials: 'Simulation inspector', reviewer: 'sim-reviewer' });
signIn('inspector', 'sim-inspector', '+233200099997', 'Efua Quaye', 'Inspector');
signIn('reviewer', 'sim-reviewer', '+233200099987', 'F2M reviewer', 'Reviewer: money, claims, live trips');
for (const row of [ama, kofi, yaw]) await setVerification({ kind: 'farmer', id: row.id, level: 'verified', checks: ['identity', 'momo_name'], reviewer: 'admin:sim-reviewer' });

// One finished sale, so histories and numbers are not empty.
const done = await takenJob(atinga, kumasi, CROPS.maize!, history);
await load(done.jobId, history.id);
await driverArrived(done.jobId, history.id);
if ((await getContract(done.orderId)).state === 'DELIVERED') await confirmReceipt(done.orderId, { type: 'buyer', id: kumasi.id });
await pollPaymentsOnce();

interface Trip {
  jobId: string;
  driver: Driver;
  from: Farmer;
  to: Buyer;
  at: Point;
  /** Fraction of the current leg left to cover per tick, in degrees. */
  step: number | null;
}
const trips: Trip[] = [];

const farmTrip = await takenJob(yaw, accra, CROPS.yam!, toFarm);
trips.push({ jobId: farmTrip.jobId, driver: toFarm, from: yaw, to: accra, at: toFarm.at, step: null });
const roadTrip = await takenJob(adiza, kumasi, CROPS.rice!, loaded);
await load(roadTrip.jobId, loaded.id);
trips.push({ jobId: roadTrip.jobId, driver: loaded, from: adiza, to: kumasi, at: adiza.at, step: null });

// For the person at the keyboard: a job waiting to be accepted, a paid order with no
// transport yet, and a bid waiting for the farmer's answer.
const mine = await paidOrder(ama, accra, CROPS.yam!);
await requestTransport(mine.orderId, accra.id, 'van', you.id);
await paidOrder(kofi, accra, CROPS.maize!);
await bid(ama, kumasi, CROPS.rice!);

for (const [who, code, unit, qty, band, price] of [
  [akua, 'TOMATO', 'CRATE', 15, 'A', 900],
  [akua, 'PEPPER', 'SACK', 6, 'B', 850],
  [kofi, 'CASSAVA', 'SACK', 10, 'B', 380],
  [atinga, 'GROUNDNUT', 'BAG_50KG', 20, 'A', 1250],
  [adiza, 'ONION', 'BAG_50KG', 8, 'B', 690],
  [yaw, 'PLANTAIN', 'BUNCH', 80, 'B', 350],
] as const) {
  try {
    await listing(who, code, unit, qty, band, price);
  } catch (err) {
    console.warn(`  (skipped a ${code} listing: ${err instanceof Error ? err.message : err})`);
  }
}

// Daily prices for six weeks: a small walk around each crop's reference price, marked as made up.
const MARKETS = [
  { market: 'Makola', regionCode: 'GREATER_ACCRA', lift: 1.06 },
  { market: 'Kumasi Central', regionCode: 'ASHANTI', lift: 1 },
  { market: 'Tamale Aboabo', regionCode: 'NORTHERN', lift: 0.94 },
];
for (const commodity of listCommodities()) {
  const reference = (await listMarketPrices(commodity.id))[0]?.pricePerKg;
  if (!reference) continue;
  let level = reference;
  const rows = [];
  for (let ago = 45; ago >= 0; ago -= 1) {
    level = Math.max(reference * 0.7, Math.min(reference * 1.4, level * (1 + (Math.random() - 0.48) * 0.05)));
    for (const m of MARKETS) {
      rows.push({
        commodityId: commodity.id,
        regionCode: m.regionCode,
        market: m.market,
        pricePerKg: Math.round(level * m.lift),
        source: 'market' as const,
        dataset: 'sim',
        refId: `sim:${commodity.code}:${m.market}:${ago}`,
        observedAt: Date.now() - ago * DAY - 60 * 60 * 1000,
      });
    }
  }
  await db.insert(schema.priceObservations).values(rows);
}

// ── The drivers move ─────────────────────────────────────────────────────
let spare = 0;
async function nextTrip(driverRow: Driver) {
  const from = [yaw, adiza, akua, kofi][spare % 4]!;
  const to = [accra, kumasi][spare % 2]!;
  spare += 1;
  const job = await takenJob(from, to, [CROPS.yam!, CROPS.rice!, CROPS.maize!][spare % 3]!, driverRow);
  trips.push({ jobId: job.jobId, driver: driverRow, from, to, at: driverRow.at, step: null });
}

async function move(trip: Trip) {
  const job = await getJob(trip.jobId);
  if ((job.state !== 'FUNDS_HELD' && job.state !== 'PICKED_UP') || job.driverId !== trip.driver.id) {
    trips.splice(trips.indexOf(trip), 1); // finished by hand, given back or cancelled
    return;
  }
  const target = job.state === 'PICKED_UP' ? { lat: job.dropoffLat, lng: job.dropoffLng } : { lat: job.pickupLat, lng: job.pickupLng };
  const left = Math.hypot(target.lat - trip.at.lat, target.lng - trip.at.lng);
  trip.step ??= left / TICKS_PER_LEG;
  const share = left <= trip.step || left === 0 ? 1 : trip.step / left;
  trip.at = { lat: trip.at.lat + (target.lat - trip.at.lat) * share, lng: trip.at.lng + (target.lng - trip.at.lng) * share };
  // Someone signed in as this driver may have turned sharing off: respect it.
  if (job.driverStoppedAt === null) await shareDriverLocation(job.id, trip.driver.id, trip.at);
  if (share < 1) return;
  trip.step = null;
  if (job.state === 'FUNDS_HELD') {
    await load(job.id, trip.driver.id);
  } else {
    await driverArrived(job.id, trip.driver.id);
    trips.splice(trips.indexOf(trip), 1);
    setTimeout(() => void nextTrip(trip.driver).catch((err) => console.warn('  (no new trip:', err.message, ')')), 20_000);
  }
}

let moving = false;
async function tick() {
  if (moving) return; // a slow tick never overlaps the next
  moving = true;
  for (const trip of [...trips]) {
    await move(trip).catch((err) => {
      console.warn(`  (a simulated trip stopped: ${err instanceof Error ? err.message : err})`);
      trips.splice(trips.indexOf(trip), 1);
    });
  }
  moving = false;
}

// ── Serving ──────────────────────────────────────────────────────────────
const app = await buildServer({ logger: false });
// Registered here and nowhere else: no other way of running the app has this address.
app.get('/api/sim/users', async (req, reply) => {
  if (!['localhost', '127.0.0.1'].includes(req.hostname.split(':')[0]!)) return reply.code(404).send();
  return { users };
});
await app.listen({ port: API_PORT, host: '127.0.0.1' }); // this computer only
startSweepJobs(app.log);
await tick();
setInterval(() => void tick(), 3000);

const vite = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
if (process.argv.includes('--no-web') || !fs.existsSync(vite)) {
  console.log(`\nSimulation API on http://127.0.0.1:${API_PORT} (no web page started).`);
} else {
  const web = spawn(process.execPath, [vite, '--port', String(WEB_PORT), '--strictPort'], {
    cwd: path.join(REPO_ROOT, 'apps', 'web'),
    // Blank sign-in settings: the made-up people never meet the real login service.
    env: { ...process.env, F2M_API_TARGET: `http://127.0.0.1:${API_PORT}`, VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' },
    stdio: 'inherit',
  });
  web.on('exit', (code) => process.exit(code ?? 0));
  process.on('exit', () => web.kill());
  console.log(`\nSimulation ready: open http://localhost:${WEB_PORT} and pick a person. Ctrl+C stops it.`);
}
