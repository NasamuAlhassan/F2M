import {
  ACCOUNTS,
  acceptJob,
  addInspector,
  addLotPhoto,
  addPhoto,
  assessLotForDemand,
  assignInspection,
  bestBand,
  confirmJobPickup,
  confirmReceipt,
  contractPriceTerms,
  createDemand,
  db,
  dealNextStep,
  describeOffer,
  driverArrived,
  estimatePrice,
  estimatePrices,
  fileClaim,
  fitForContract,
  fitView,
  getCommodityByCode,
  getCommodityById,
  getContract,
  getContractByMatchId,
  getDemand,
  getFarmerById,
  getLot,
  getMatch,
  listCommodities,
  listContractsForBuyer,
  listContractsForFarmer,
  listListingPhotos,
  listLotsByFarmer,
  listMatchesWithFit,
  listOffersForBuyer,
  listOpenOffersForLot,
  listPaymentsForFarmer,
  listUnits,
  loadRegistries,
  marketOverview,
  mediaUrl,
  MockPaymentProvider,
  OFFICIAL_DATASETS,
  placeBid,
  pollPaymentsOnce,
  postJournal,
  priceSeries,
  priceTrend,
  publishedStretches,
  quoteTransportOptions,
  rateOnDeal,
  refundedOn,
  refundHold,
  refundOwedOn,
  registerDriver,
  registerFarmer,
  registerLot,
  requestInspection,
  requestTransport,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
  t,
  trendText,
  type Buyer,
  type Contract,
  type Demand,
  type Driver,
  type Farmer,
} from '@ftm/core';
import { acceptFor, countQueries, testBuyer, testBuyerToken, testToken } from '@ftm/core/testing';
import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildServer } from './buildServer';

/**
 * Database round trips on the busiest routes. Production runs on a remote Postgres, so each
 * query is a network round trip, and the web re-reads these lists every few seconds: a list
 * that reads once per row gets slower with every order. On realistic data (one farmer with 30
 * listings and 15 orders at every stage, one buyer with 20 requests) each route stays under a
 * ceiling, the count does not move when more rows arrive, and the batched answers are field for
 * field what the per-row reads gave. The price overview reads three times however many crops
 * there are (it read three times per crop). Cowpea, tomato, BUDGET_CROP and the +2332074988xx
 * numbers are this suite's own.
 */

const DAY = 24 * 60 * 60 * 1000;
let app: FastifyInstance;
let buyer: Buyer;
let farmer: Farmer;
let buyerToken: string;
let farmerToken: string;
let driverToken: string;
let maizeDemand: Demand;
let richOrder: Contract;
let photo: Buffer;
const orders: Contract[] = [];
const drivers: Driver[] = [];

let seq = 0;
const phone = () => `+2332074988${String(++seq).padStart(2, '0')}`;

const listLot = (commodityCode: string, unitCode: string, unitQty: number) =>
  registerLot({ farmerId: farmer.id, commodityCode, unitCode, unitQty, declaredBand: 'B', askingPricePerUnit: 40_000 });
const request = (commodityCode: string, quantityKg: number, basePricePerKg: number) =>
  createDemand({ buyerId: buyer.id, commodityCode, quantityKg, minBand: 'B', basePricePerKg, windowStart: Date.now(), windowEnd: Date.now() + DAY, regionCode: 'GREATER_ACCRA' });

/** A cowpea listing the buyer bids on and the farmer accepts: an order. */
async function cowpeaOrder(): Promise<Contract> {
  const lot = await listLot('COWPEA', 'BAG_100KG', 4);
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 4, pricePerUnit: 95_000 });
  return acceptFor(farmer.id, lot.id);
}

/** A tomato listing with a photo and the buyer's bid on it. */
async function tomatoWithBid(): Promise<void> {
  const lot = await listLot('TOMATO', 'CRATE', 6);
  await addLotPhoto({ lotId: lot.id, farmerId: farmer.id, buffer: photo });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 2, pricePerUnit: 30_000 });
}

async function seed() {
  buyer = await testBuyer();
  buyerToken = await testBuyerToken();
  farmer = await registerFarmer({ phone: phone(), name: 'Abena Budget', regionCode: 'BONO_EAST', district: 'Techiman' });
  farmerToken = await testToken('farmer', farmer.id, farmer.phone);
  photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 200, g: 180, b: 150 } } }).jpeg().toBuffer();

  // 9 orders through requests: the engine bids each listing, the farmer accepts.
  for (const [crop, unit, kgPerUnit, count, price] of [
    ['MAIZE', 'BAG_100KG', 100, 5, 420],
    ['RICE', 'BAG_50KG', 50, 2, 1000],
    ['GROUNDNUT', 'BAG_50KG', 50, 2, 1300],
  ] as const) {
    const listed = [];
    for (let i = 0; i < count; i++) listed.push(await listLot(crop, unit, 2));
    const d = await request(crop, count * 2 * kgPerUnit, price);
    if (crop === 'MAIZE') maizeDemand = d;
    for (const l of listed) orders.push(await acceptFor(farmer.id, l.id));
  }
  // 6 orders from direct bids.
  for (let i = 0; i < 6; i++) orders.push(await cowpeaOrder());
  await pollPaymentsOnce(); // the holds land: every order is paid for

  // Orders at every stage, so each branch of the next step, the money and the people is read.
  const drive = async (order: Contract, until: 'pickup' | 'graded' | 'arrived') => {
    const driver = await registerDriver({ phone: phone(), name: `Driver ${seq}`, regionCode: 'BONO_EAST', vehicleClassCode: 'van', pin: '1234' });
    drivers.push(driver);
    const job = await requestTransport(order.id, buyer.id, undefined, driver.id);
    await acceptJob(job.id, driver.id);
    await pollPaymentsOnce();
    await confirmJobPickup(job.id, driver.id);
    if (until === 'pickup') return;
    await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
    await runGrading(order.id);
    await pollPaymentsOnce(); // the advance lands
    if (until === 'graded') return;
    await driverArrived(job.id, driver.id);
  };
  for (const order of orders.slice(9, 13)) await drive(order, 'arrived');
  richOrder = orders[9]!;
  await confirmReceipt(orders[12]!.id, { type: 'buyer', id: buyer.id });
  await pollPaymentsOnce(); // the balance goes out
  await rateOnDeal({ contractId: orders[12]!.id, rater: { kind: 'buyer', id: buyer.id }, about: 'farmer', stars: 5 });
  await fileClaim({ contractId: orders[11]!.id, buyerId: buyer.id, reason: 'short_weight', deduction: 40_000 });
  await drive(orders[7]!, 'graded');
  // Picked up, with an inspector on the way.
  await drive(orders[6]!, 'pickup');
  const inspector = await addInspector({ authUserId: 'auth-inspector-budget', name: 'Ins Pector', phone: phone(), regionCode: 'ASHANTI', credentials: 'MoFA', reviewer: 'auth-admin-1' });
  const { inspection } = await requestInspection({ contractId: orders[6]!.id, by: { kind: 'buyer', id: buyer.id }, channel: 'web' });
  await assignInspection(inspection.id, inspector.id);
  await refundHold(orders[8]!.id); // cancelled: the buyer's money went back
  // Paid by hand (the pilot rail), with money owed back to the buyer.
  const manual = orders[5]!;
  await db.insert(schema.payments).values({ contractId: manual.id, direction: 'collection', provider: 'manual', providerRef: `manual-${manual.id}`, amount: manual.holdAmount, currency: 'GHS', counterpartyMsisdn: '233555000123', status: 'successful' });
  await postJournal(db, manual.id, [{ account: 'platform:suspense', debit: 40_000 }, { account: ACCOUNTS.buyerRefunds(buyer.id), credit: 40_000 }]);
  // Two wait for a driver.
  for (const order of orders.slice(13, 15)) await requestTransport(order.id, buyer.id);

  // 15 listings still on the market: five with a photo and a bid, five with a photo, five bare.
  for (let i = 0; i < 5; i++) {
    await tomatoWithBid();
    const yam = await listLot('YAM', 'HUNDRED', 2);
    await addLotPhoto({ lotId: yam.id, farmerId: farmer.id, buffer: photo });
    await listLot('ONION', 'BAG_50KG', 8);
  }
  // 17 more requests (20 in all): the yam and onion ones bid on her listings; the rest wait.
  for (const [crop, n, price] of [['YAM', 3, 380], ['ONION', 2, 720], ['SOYBEAN', 4, 400], ['CASSAVA', 4, 400], ['PEPPER', 4, 900]] as const) {
    for (let i = 0; i < n; i++) await request(crop, 300, price);
  }
  // Published prices (WFP, MoFA), months old: the board reads each source's 90 days up to its newest row.
  const published = [];
  for (const code of ['MAIZE', 'RICE', 'YAM']) {
    const commodityId = getCommodityByCode(code).id;
    for (const [d, dataset] of ['wfp', 'mofa-srid'].entries()) {
      for (const daysAgo of [140 + d, 190 + d, 215 + d, 260 + d, 320 + d]) {
        published.push({ commodityId, regionCode: 'ASHANTI', market: 'Kumasi Central', pricePerKg: 400 + daysAgo, source: 'market' as const, dataset, refId: `budget-${code}-${dataset}-${daysAgo}`, observedAt: Date.now() - daysAgo * DAY });
      }
    }
  }
  await db.insert(schema.priceObservations).values(published);
  // Reporters' market prices over the last twelve weeks for three crops, in two regions and with none given: the
  // overview's prices, trends and sparklines. A held and a rejected report must never count.
  const reports: Array<typeof schema.priceObservations.$inferInsert> = [];
  for (const [code, base] of [['MAIZE', 450], ['TOMATO', 900], ['YAM', 380]] as const) {
    const commodityId = getCommodityByCode(code).id;
    for (let daysAgo = 2; daysAgo <= 80; daysAgo += 6) {
      for (const [i, regionCode] of (['ASHANTI', 'GREATER_ACCRA', null] as const).entries()) {
        reports.push({ commodityId, regionCode, market: regionCode && `Budget market ${i}`, pricePerKg: base + daysAgo * (i + 1), source: 'market', dataset: 'reporter', reporterKey: `reporter:budget-${i}`, refId: `budget-report-${code}-${daysAgo}-${i}`, observedAt: Date.now() - daysAgo * DAY - i * 3_600_000 });
      }
    }
    for (const status of ['held', 'rejected'] as const) {
      reports.push({ commodityId, regionCode: 'ASHANTI', market: 'Budget market 0', pricePerKg: 50_000, source: 'market', dataset: 'reporter', reporterKey: 'reporter:budget-0', refId: `budget-report-${code}-${status}`, observedAt: Date.now() - DAY, status });
    }
  }
  await db.insert(schema.priceObservations).values(reports);
  // One open thread put forward by her group, on a request for one combined order.
  const thread = (await db.select().from(schema.offers).where(and(eq(schema.offers.farmerId, farmer.id), eq(schema.offers.status, 'open'), isNotNull(schema.offers.demandId))))[0]!;
  const [group] = await db.insert(schema.organisations).values({ name: 'Techiman Yam Growers', kind: 'cooperative', regionCode: 'BONO_EAST', representativeFarmerId: farmer.id }).returning();
  await db.update(schema.offers).set({ organisationId: group!.id }).where(eq(schema.offers.id, thread.id));
  await db.update(schema.demands).set({ combinedMinKg: 200 }).where(eq(schema.demands.id, thread.demandId!));
}

beforeAll(async () => {
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({ gradeBand: 'B', confidence: 0.9, reasons: [{ criterion: 'moisture', observation: 'dry', bandForCriterion: 'B' }], provider: 'mock' }),
  });
  app = await buildServer({ logger: false });
  await seed();
  driverToken = await testToken('driver', drivers[0]!.id, drivers[0]!.phone);
}, 300_000);
afterAll(async () => {
  setPaymentProvider(null);
  setGradingProvider(null);
  await app.close();
});

async function get(url: string, token?: string) {
  const res = await app.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} });
  expect(res.statusCode, `${url}: ${res.body.slice(0, 300)}`).toBe(200);
  return res.json();
}

/** The queries one request makes, once a first request has signed the login in (that lookup is remembered). */
async function queriesFor(url: string, token?: string): Promise<number> {
  await get(url, token);
  return (await countQueries(() => get(url, token))).queries;
}

/** As the JSON answer carries it. */
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));

// Each ceiling sits a little above today's count. One query per row would add at least 8 (the
// engine feed's orders), most routes 15 or more.
const ROUTES = () => [
  { name: 'farmer dashboard', url: '/api/farmer/dashboard', token: farmerToken, ceiling: 25 },
  { name: 'buyer orders', url: '/api/contracts', token: buyerToken, ceiling: 12 },
  { name: 'one order', url: `/api/contracts/${richOrder.id}`, token: buyerToken, ceiling: 20 },
  { name: 'market', url: '/api/market/lots', token: buyerToken, ceiling: 10 },
  { name: 'deals (buyer)', url: '/api/deals', token: buyerToken, ceiling: 25 },
  { name: 'deals (farmer)', url: '/api/deals', token: farmerToken, ceiling: 23 },
  { name: 'deals (driver)', url: '/api/deals', token: driverToken, ceiling: 20 },
  { name: 'one request', url: `/api/demands/${maizeDemand.id}`, token: buyerToken, ceiling: 16 },
  { name: 'engine feed', url: '/api/engine/feed', token: buyerToken, ceiling: 20 },
  { name: 'price board', url: '/api/prices/board', token: undefined, ceiling: 10 },
  { name: 'price overview', url: '/api/prices/overview', token: undefined, ceiling: 5 },
  { name: 'price overview (one region)', url: '/api/prices/overview?regionCode=ASHANTI', token: undefined, ceiling: 5 },
  { name: 'buyer offers', url: '/api/offers', token: buyerToken, ceiling: 10 },
  { name: 'farmer offers', url: '/api/farmer/offers', token: farmerToken, ceiling: 10 },
];

describe('database round trips on the busiest routes', () => {
  it('has orders at every stage to read', async () => {
    expect(orders).toHaveLength(15);
    expect((await listLotsByFarmer(farmer.id)).length).toBeGreaterThanOrEqual(30);
    const states = new Set(await Promise.all(orders.map(async (o) => (await getContract(o.id)).state)));
    expect([...states].sort()).toEqual(['CANCELLED_REFUNDED', 'CLAIMED', 'DELIVERED', 'FUNDS_HELD', 'GRADED', 'PICKUP_CONFIRMED', 'SETTLED']);
  });

  it('stays under each route’s ceiling, and the count does not grow with more orders and listings', async () => {
    const first = new Map<string, number>();
    for (const r of ROUTES()) {
      const n = await queriesFor(r.url, r.token);
      expect(n, r.name).toBeLessThanOrEqual(r.ceiling);
      first.set(r.name, n);
    }
    // Three more orders, three more listings with a photo and a bid: rows of kinds already there.
    for (let i = 0; i < 3; i++) await cowpeaOrder();
    await pollPaymentsOnce();
    for (let i = 0; i < 3; i++) await tomatoWithBid();
    for (const r of ROUTES()) expect(await queriesFor(r.url, r.token), `${r.name}, with more rows`).toBe(first.get(r.name));
  });
});

describe('the batched lists answer field for field as the per-row reads did', () => {
  it('each deal in the list is its deal page’s line, viewer, next step, people and money: the buyer’s, the farmer’s and the driver’s own only', async () => {
    const own = {
      buyer: (await listContractsForBuyer(buyer.id)).map((c) => c.id),
      farmer: (await listContractsForFarmer(farmer.id)).map((c) => c.id),
      driver: [orders[9]!.id], // the first driver's one job
    };
    for (const [role, token] of [['buyer', buyerToken], ['farmer', farmerToken], ['driver', driverToken]] as const) {
      const deals = (await get('/api/deals', token)).deals as Array<{ id: string }>;
      expect(deals.map((d) => d.id).sort(), role).toEqual([...own[role]].sort());
      for (const deal of deals) {
        const page = await get(`/api/deals/${deal.id}`, token);
        expect(deal, `${role} ${deal.id}`).toEqual({ ...page.deal, viewer: page.viewer, next: page.next, people: page.people, money: page.money });
      }
    }
    // Every branch was read: whose move it is at each stage, the pilot rail, phones only while live, and no money for the driver.
    const deals = (await get('/api/deals', buyerToken)).deals as Array<{ id: string; next: { action: string } | null; money: { manualRail: boolean; refundOwed: number } | null; people: { farmer: { phone: string | null } } }>;
    for (const action of ['arrange_pickup', 'await_inspection', 'review_grade', 'confirm_receipt', 'answer_claim', null]) {
      expect(deals.some((d) => (d.next?.action ?? null) === action), String(action)).toBe(true);
    }
    expect(deals.find((d) => d.id === orders[5]!.id)!.money).toMatchObject({ manualRail: true, refundOwed: 40_000 });
    expect(deals.find((d) => d.id === orders[9]!.id)!.people.farmer.phone).toBe(farmer.phone); // delivered: live
    expect(deals.find((d) => d.id === orders[12]!.id)!.people.farmer.phone).toBeNull(); // settled: closed
    expect((await get('/api/deals', driverToken)).deals[0].money).toBeNull();
  });

  it('each offer thread in a list is the thread as read on its own', async () => {
    for (const [list, one, token] of [['/api/offers', '/api/offers/', buyerToken], ['/api/farmer/offers', '/api/farmer/offers/', farmerToken]] as const) {
      const threads = (await get(list, token)).offers as Array<{ id: string }>;
      expect(threads.length).toBeGreaterThan(15);
      for (const thread of threads) expect(thread).toEqual((await get(one + thread.id, token)).offer);
    }
    const threads = (await get('/api/farmer/offers', farmerToken)).offers as Array<{ combined: unknown; group: unknown; lot: { photoUrl: string | null }; history: unknown[] }>;
    expect(threads.some((o) => o.combined !== null && o.group !== null)).toBe(true);
    expect(threads.some((o) => o.lot.photoUrl !== null)).toBe(true);
    expect(threads.every((o) => o.history.length > 0)).toBe(true);
  });

  it('the buyer’s orders', async () => {
    const expected = await Promise.all((await listContractsForBuyer(buyer.id)).map(async (c) => {
      const lot = await getLot(c.lotId);
      const commodity = getCommodityById(c.commodityId);
      const next = await dealNextStep(c);
      return {
        ...c,
        priceTerms: contractPriceTerms(c),
        nextActor: next?.actor ?? null,
        nextAction: next?.action ?? null,
        nextDueAt: next?.dueAt ?? null,
        lotCode: lot.lotCode,
        commodityCode: commodity.code,
        commodityName: t('en', commodity.nameKey),
        farmerName: (await getFarmerById(c.farmerId))?.name ?? null,
        refundOwed: await refundOwedOn(c),
        refundAmount: await refundedOn(c),
      };
    }));
    const listed = (await get('/api/contracts', buyerToken)).contracts as Array<{ id: string; refundOwed: number; refundAmount: number | null }>;
    expect(listed).toEqual(json(expected));
    expect(listed.find((c) => c.id === orders[5]!.id)!.refundOwed).toBe(40_000);
    expect(listed.find((c) => c.id === orders[8]!.id)!.refundAmount).toEqual(expect.any(Number));
  });

  it('the farmer dashboard: each listing’s unit, bids and photo, each order’s buyer and deadline, each payout’s listing, each thread', async () => {
    const body = await get('/api/farmer/dashboard', farmerToken);
    const lots = await Promise.all((await listLotsByFarmer(farmer.id)).map(async (l) => {
      const unit = (await db.select().from(schema.units).where(eq(schema.units.id, l.unitId)))[0];
      const photo = (await listListingPhotos(l.id))[0];
      return { id: l.id, unitName: unit ? t('en', unit.nameKey) : 'unit', bids: (await listOpenOffersForLot(l.id)).length, photoUrl: photo ? mediaUrl(photo.path) : null };
    }));
    expect(body.lots.map((l: (typeof lots)[number]) => ({ id: l.id, unitName: l.unitName, bids: l.bids, photoUrl: l.photoUrl }))).toEqual(lots);
    expect(lots.some((l) => l.bids > 0) && lots.some((l) => l.photoUrl !== null)).toBe(true);

    const contracts = await Promise.all((await listContractsForFarmer(farmer.id)).filter((c) => c.state !== 'OFFERED').slice(0, 15).map(async (c) => {
      const buyerRow = (await db.select().from(schema.buyers).where(eq(schema.buyers.id, c.buyerId)))[0];
      const terms = contractPriceTerms(c);
      return { id: c.id, buyerName: buyerRow?.company ?? buyerRow?.name ?? 'Buyer', expiresAt: (await getMatch(c.matchId)).expiresAt, bestPricePerKg: terms[bestBand(terms)] ?? 0 };
    }));
    expect(body.contracts.map((c: (typeof contracts)[number]) => ({ id: c.id, buyerName: c.buyerName, expiresAt: c.expiresAt, bestPricePerKg: c.bestPricePerKg }))).toEqual(contracts);

    const payouts = await Promise.all((await listPaymentsForFarmer(farmer.id, 50)).map(async (p) => ({ id: p.id, lotCode: (await getLot((await getContract(p.contractId)).lotId)).lotCode })));
    expect(payouts.length).toBeGreaterThan(0);
    expect(body.payouts.map((p: (typeof payouts)[number]) => ({ id: p.id, lotCode: p.lotCode }))).toEqual(payouts);

    for (const thread of body.offerThreads) expect(thread).toEqual((await get(`/api/farmer/offers/${thread.id}`, farmerToken)).offer);
  });

  it('a request’s page: each match’s listing, farmer, order and fit, and each thread', async () => {
    const body = await get(`/api/demands/${maizeDemand.id}`, buyerToken);
    const demand = await getDemand(maizeDemand.id);
    expect(body.matches).toHaveLength(5);
    for (const m of body.matches) {
      const lot = await getLot(m.lotId);
      const seller = await getFarmerById(lot.farmerId);
      const contract = await getContractByMatchId(m.id);
      const fit = fitView(assessLotForDemand(lot, demand, { supplyKg: m.allocatedKg, wantedKg: demand.quantityKg }));
      expect(m).toMatchObject({
        lotCode: lot.lotCode,
        farmerName: seller?.name ?? null,
        farmerRegion: seller?.regionCode ?? null,
        farmerDistrict: seller?.district ?? null,
        lotCommunity: lot.community ?? null,
        contractId: contract?.id ?? null,
        contractState: contract?.state ?? null,
        ...json(fit),
      });
    }
    expect(body.matches.map((m: { id: string }) => m.id)).toEqual((await listMatchesWithFit(maizeDemand.id)).map((m) => m.id));
    for (const thread of body.offers) expect(thread).toEqual((await get(`/api/offers/${thread.id}`, buyerToken)).offer);
  });

  it('the engine feed: each listing’s farmer, each order’s match, farmer, listing, haul and fit, and each thread', async () => {
    const feed = await get('/api/engine/feed', buyerToken);
    for (const l of feed.lots) expect(l.farmerName).toBe(farmer.name); // every listing here is hers
    const recent = (await listContractsForBuyer(buyer.id)).slice(0, 8);
    expect(feed.matches.map((m: { contractId: string }) => m.contractId)).toEqual(recent.map((c) => c.id));
    for (const [i, c] of recent.entries()) {
      let logisticsEstimate: number | null = null;
      try {
        logisticsEstimate = (await quoteTransportOptions(c.id))[0]?.quoteAmount ?? null;
      } catch {
        logisticsEstimate = null;
      }
      const fit = await fitForContract(c);
      expect(feed.matches[i]).toMatchObject({
        scorePct: Math.round((await getMatch(c.matchId)).score * 100),
        farmerName: (await getFarmerById(c.farmerId))?.name ?? null,
        lotCode: (await getLot(c.lotId)).lotCode,
        logisticsEstimate,
        fit: fit?.fit ?? null,
        gaps: json(fit?.gaps ?? []),
        missing: json(fit?.missing ?? []),
        explain: fit?.explain ?? null,
      });
    }
    expect(feed.matches.some((m: { logisticsEstimate: number | null }) => m.logisticsEstimate !== null)).toBe(true);
    expect(feed.offers).toEqual(json(await Promise.all((await listOffersForBuyer(buyer.id, 'open')).map((o) => describeOffer(o)))));
  });

  it('the price board: each published source’s newest 90 days in one read, and every crop’s estimate', async () => {
    // As the board read them before, one crop and source at a time.
    const po = schema.priceObservations;
    const sets = await db
      .select({ commodityId: po.commodityId, dataset: po.dataset, newest: sql<number>`max(${po.observedAt})::double precision` })
      .from(po)
      .where(and(inArray(po.dataset, Object.keys(OFFICIAL_DATASETS)), eq(po.status, 'accepted')))
      .groupBy(po.commodityId, po.dataset);
    const expected: string[] = [];
    for (const s of sets) {
      const rows = await db.select({ id: po.id }).from(po).where(and(eq(po.commodityId, s.commodityId), eq(po.dataset, s.dataset!), eq(po.status, 'accepted'), gte(po.observedAt, s.newest - 90 * DAY)));
      expected.push(...rows.map((r) => r.id));
    }
    expect(sets.length).toBeGreaterThanOrEqual(6); // the 3 crops × 2 sources seeded here
    expect(expected.length).toBeGreaterThanOrEqual(18); // 3 rows of each in its window, 2 left out
    expect((await publishedStretches()).map((r) => r.id).sort()).toEqual(expected.sort());

    const now = Date.now();
    const ids = listCommodities().map((c) => c.id);
    for (const regionCode of [undefined, 'ASHANTI']) {
      const all = await estimatePrices(ids, { regionCode, now });
      for (const id of ids) expect(all.get(id), `${id} ${regionCode}`).toEqual(await estimatePrice(id, { regionCode, now }));
    }
  });

  it('the price overview: each crop’s estimate, trend, sparkline, supply and demand, everywhere and in each region', async () => {
    // The route's clock stands still so its answer can be set beside the reference, read at the same moment.
    const now = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now });
    try {
      for (const regionCode of [undefined, 'ASHANTI', 'BONO_EAST', 'GREATER_ACCRA']) {
        const expected = await overviewPerCrop(regionCode, now);
        expect(await marketOverview({ regionCode, now }), String(regionCode)).toEqual(expected);
        const body = await get(`/api/prices/overview${regionCode ? `?regionCode=${regionCode}` : ''}`);
        expect(body.generatedAt).toBe(now);
        expect(body.crops.map(({ commodityName: _n, unit: _u, trendText: _t, ...row }: Record<string, unknown>) => row), String(regionCode)).toEqual(json(expected));
        expect(body.crops.map((c: { trendText: string }) => c.trendText)).toEqual(expected.map((o) => trendText(o.trend, 'en')));
      }
    } finally {
      vi.useRealTimers();
    }

    type Row = Awaited<ReturnType<typeof overviewPerCrop>>[number];
    const crop = async (code: string, regionCode?: string) =>
      ((await get(`/api/prices/overview${regionCode ? `?regionCode=${regionCode}` : ''}`)).crops as Row[]).find((c) => c.commodityCode === code)!;
    // A held or rejected report (GHS 500/kg here) never counts.
    for (const code of ['MAIZE', 'TOMATO', 'YAM']) {
      const c = await crop(code);
      expect(c.trend, code).not.toBeNull();
      expect(Math.max(c.estimate!.highPerKg, ...c.spark), code).toBeLessThan(5_000);
    }
    // A crop with only the seed's sample prices says so, and the samples draw no trend or sparkline.
    const samples = ((await get('/api/prices/overview')).crops as Row[]).filter((c) => c.estimate?.confidence === 'reference');
    expect(samples.length).toBeGreaterThan(0);
    for (const c of samples) expect({ code: c.commodityCode, trend: c.trend, spark: c.spark }).toEqual({ code: c.commodityCode, trend: null, spark: [] });
    // Supply and demand are the region's own: her listings are in Bono East, the requests in Greater Accra.
    expect((await crop('ONION', 'BONO_EAST')).supplyKg).toBe((await crop('ONION')).supplyKg);
    expect((await crop('ONION', 'BONO_EAST')).supplyKg).toBeGreaterThan(0);
    expect((await crop('ONION', 'GREATER_ACCRA')).supplyKg).toBe(0);
    expect((await crop('PEPPER', 'GREATER_ACCRA')).demandKg).toBeGreaterThan(0);
    expect((await crop('PEPPER', 'ASHANTI')).demandKg).toBe(0);
  });
});

/** The price overview as it was read before: the open listings and requests, then three price reads for each crop. */
async function overviewPerCrop(regionCode: string | undefined, now: number) {
  const region = regionCode ?? null;
  const openLots = (await db
    .select()
    .from(schema.lots)
    .where(and(inArray(schema.lots.status, ['registered', 'matched']), region ? eq(schema.lots.regionCode, region) : undefined)))
    .filter((l) => l.remainingKg > 0 && (l.expiresAt === null || l.expiresAt > now));
  const openRequests = (await db
    .select()
    .from(schema.demands)
    .where(and(inArray(schema.demands.status, ['open', 'partially_matched']), eq(schema.demands.origin, 'request'), region ? eq(schema.demands.regionCode, region) : undefined)))
    .filter((d) => d.remainingKg > 0 && d.windowEnd > now);
  return Promise.all(listCommodities().map(async (c) => {
    const mine = openLots.filter((l) => l.commodityId === c.id);
    const supplyKg = Math.round(mine.reduce((s, l) => s + l.remainingKg, 0));
    const demandKg = Math.round(openRequests.filter((d) => d.commodityId === c.id).reduce((s, d) => s + d.remainingKg, 0));
    return {
      commodityCode: c.code,
      estimate: await estimatePrice(c.id, { regionCode, now }),
      trend: await priceTrend(c.id, { regionCode, now }),
      spark: (await priceSeries(c.id, { regionCode, days: 84, bucketDays: 7, now })).map((p) => p.median),
      supplyKg,
      demandKg,
      sellers: new Set(mine.map((l) => l.farmerId)).size,
      balance: demandKg > 0 ? supplyKg / demandKg : null,
    };
  }));
}

describe('the price overview with one more crop', () => {
  it('reads the database as many times as before', async () => {
    const before = { all: await queriesFor('/api/prices/overview'), region: await queriesFor('/api/prices/overview?regionCode=ASHANTI') };
    // A crop the registry did not have, priced in Ashanti and elsewhere.
    const maize = getCommodityByCode('MAIZE');
    const [extra] = await db
      .insert(schema.commodities)
      .values({ code: 'BUDGET_CROP', nameKey: maize.nameKey, category: maize.category, clockType: maize.clockType, clockConfig: maize.clockConfig, sortOrder: 999 })
      .returning();
    const unit = listUnits(maize.id)[0]!;
    await db.insert(schema.units).values({ commodityId: extra!.id, code: unit.code, nameKey: unit.nameKey, kgPerUnit: unit.kgPerUnit });
    await db.insert(schema.priceObservations).values(
      [3, 10, 17, 24, 38, 45, 52].map((daysAgo, i) => ({ commodityId: extra!.id, regionCode: i % 2 ? 'ASHANTI' : 'VOLTA', pricePerKg: 600 + daysAgo, source: 'deal' as const, refId: `budget-extra-${daysAgo}`, observedAt: Date.now() - daysAgo * DAY })),
    );
    await loadRegistries();
    try {
      const added = ((await get('/api/prices/overview')).crops as Array<{ commodityCode: string; estimate: unknown; spark: number[] }>).find((c) => c.commodityCode === 'BUDGET_CROP');
      expect(added?.estimate).not.toBeNull();
      expect(added?.spark.length).toBeGreaterThan(0);
      expect({ all: await queriesFor('/api/prices/overview'), region: await queriesFor('/api/prices/overview?regionCode=ASHANTI') }).toEqual(before);
    } finally {
      await db.delete(schema.priceObservations).where(eq(schema.priceObservations.commodityId, extra!.id));
      await db.delete(schema.units).where(eq(schema.units.commodityId, extra!.id));
      await db.delete(schema.commodities).where(eq(schema.commodities.id, extra!.id));
      await loadRegistries();
    }
  });
});
