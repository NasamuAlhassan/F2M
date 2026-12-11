import {
  acceptJob,
  addPhoto,
  addReporter,
  agreeGrading,
  AVAILABLE_LOCALES,
  confirmPickup,
  createDemand,
  createGroup,
  fileClaim,
  inviteMember,
  listLotsByFarmer,
  listOffersForFarmer,
  markLotSold,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  recordPrice,
  getCommodityByCode,
  registerDriver,
  registerFarmer,
  registerLot,
  requestTransport,
  runGrading,
  setDraftLocalesLive,
  setGradingProvider,
  setPaymentProvider,
  t,
  updateDriverProfile,
  updateFarmerProfile,
  upsertMarketPrice,
  type Driver,
  type Farmer,
} from '@ftm/core';
import { acceptFor, testBuyer } from '@ftm/core/testing';
import fs from 'node:fs';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleUssdRequest } from './index';
import { endUssdSession } from './machine';

/**
 * A basic phone shows at most 182 characters on one USSD screen (docs/research/telecom-and-regulation.md);
 * past that the network cuts the menu off, often before the choices. Every screen is walked here the way a
 * farmer reaches it, with a full account (orders in every state, offers, a group invitation, a reporter's
 * appointment, prices from six markets) and long but ordinary names, in all six languages with the drafts
 * turned on, as the owner can turn them on.
 *
 * The local-language catalogs are machine drafts, redone from English by `npm run i18n:draft`. A screen
 * that fits in English but not yet in a draft is listed in AWAITING_REDRAFT; the list may only shrink: a
 * listed screen that now fits must come off it, and any screen not listed must fit.
 */

const LIMIT = 182;
const ENGLISH = JSON.parse(fs.readFileSync(new URL('../../../../packages/core/src/i18n/catalogs/en.json', import.meta.url), 'utf8')) as Record<string, string>;
const LOCALES: string[] = AVAILABLE_LOCALES.map((l) => l.code);

/** Draft screens too long today. After `npm run i18n:draft`, remove the ones that fit (the test says which). */
const AWAITING_REDRAFT: string[] = [
  // Home: the English menu lines were shortened; the Hausa draft (2026-12-10) still runs long.
  'ha farmer []',
  // A claim waiting on her answer: the Kusaal draft still runs long.
  'kus farmer [3 9 3]',
  // A group's invitation: the drafts run longer than the English.
  'dag farmer [9 1]',
  'ha farmer [9 1]',
];

const FARMER = '+233209982001';
const REPRESENTATIVE = '+233209982002';
const OTHER_FARMER = '+233209982003';
const DRIVER_WITH_OFFERS = '+233209982004';
const DRIVER_ON_A_JOB = '+233209982005';
const NEWCOMER = '+233209982006';

let farmer: Farmer;
let drivers: Driver[] = [];
/** Paths for the farmer, each walked from the home menu; every screen along the way is measured. */
const farmerPaths: string[][] = [];

/** One walk. Left mid-flow it is hung up (the practice phone's End key), unless the network `cutOff` the session. */
async function dial(phone: string, inputs: string[], cutOff = false): Promise<string[]> {
  const sessionId = `fit-${Math.random().toString(36).slice(2)}`;
  const responses = [await handleUssdRequest({ sessionId, phoneNumber: phone, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    responses.push(await handleUssdRequest({ sessionId, phoneNumber: phone, text: history.join('*') }));
    if (responses.at(-1)!.startsWith('END')) break;
  }
  if (!cutOff && !responses.at(-1)!.startsWith('END')) await endUssdSession(sessionId);
  return responses;
}

const shown = (response: string) => response.replace(/^(CON|END) /, '');
const length = (text: string) => [...text].length;

async function photo(): Promise<Buffer> {
  return sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 170, g: 90, b: 60 } } }).jpeg().toBuffer();
}

/** One of her lots sold to the test buyer: bid, accepted, the hold landed. */
async function order(farmerId: string, commodityCode: string, unitCode: string, units: number, pricePerUnit: number) {
  const buyer = await testBuyer();
  const lot = await registerLot({ farmerId, commodityCode, unitCode, unitQty: units, declaredBand: 'B' });
  await placeBid({ buyerId: buyer.id, lotId: lot.id, units, pricePerUnit });
  const contract = await acceptFor(farmerId, lot.id);
  await pollPaymentsOnce();
  return { lot, contract };
}

async function pickedUpAndGraded(farmerId: string, contractId: string) {
  await confirmPickup(contractId, { type: 'farmer', id: farmerId });
  await addPhoto({ contractId, buffer: await photo(), actor: { type: 'buyer', id: (await testBuyer()).id } });
  await runGrading(contractId);
  await pollPaymentsOnce();
}

beforeAll(async () => {
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({
      gradeBand: 'C',
      confidence: 0.88,
      reasons: [{ criterion: 'moisture', observation: 'some kernels still damp', bandForCriterion: 'C' }],
      provider: 'mock',
    }),
  });
  const buyer = await testBuyer();
  const DAY = 24 * 60 * 60 * 1000;

  farmer = await registerFarmer({ phone: FARMER, name: 'Abena Owusu-Ansah', regionCode: 'NORTHERN', district: 'Tolon' });
  // Every line of the home menu: a group invites her, and a reviewer appointed her to report prices.
  const rep = await registerFarmer({ phone: REPRESENTATIVE, name: 'Mariama Issahaku', regionCode: 'NORTHERN' });
  const group = await createGroup(rep.id, { name: 'Tolon Women Farmers', kind: 'farmer_group' });
  await inviteMember(group.id, rep.id, FARMER);
  await addReporter({ phone: FARMER, name: farmer.name, regionCode: 'NORTHERN', kind: 'agent', note: 'Screen test', reviewer: 'test' });

  // Orders in every state the lot screen speaks to: a claim, a grade, a paid hold.
  const claimed = await order(farmer.id, 'SORGHUM', 'BAG_100KG', 20, 60_000);
  await pickedUpAndGraded(farmer.id, claimed.contract.id);
  await agreeGrading(claimed.contract.id, farmer.id);
  await fileClaim({ contractId: claimed.contract.id, buyerId: buyer.id, reason: 'quality', deduction: 30_000 });
  const graded = await order(farmer.id, 'MAIZE', 'BAG_100KG', 40, 45_000);
  await pickedUpAndGraded(farmer.id, graded.contract.id);
  await order(farmer.id, 'RICE', 'BAG_50KG', 30, 50_000);

  // Listings on the market: one with a bid waiting on her, one she countered, one sold elsewhere.
  const sold = await registerLot({ farmerId: farmer.id, commodityCode: 'PEPPER', unitCode: 'SACK', unitQty: 12, declaredBand: 'B' });
  await markLotSold(sold.id, farmer.id);
  const countered = await registerLot({ farmerId: farmer.id, commodityCode: 'SOYBEAN', unitCode: 'BAG_100KG', unitQty: 25, declaredBand: 'A', askingPricePerUnit: 95_000 });
  await placeBid({ buyerId: buyer.id, lotId: countered.id, units: 25, pricePerUnit: 88_000 });
  const groundnut = await registerLot({ farmerId: farmer.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: 120, declaredBand: 'B', askingPricePerUnit: 125_050 });
  await placeBid({ buyerId: buyer.id, lotId: groundnut.id, units: 100, pricePerUnit: 118_000 });
  await registerLot({ farmerId: farmer.id, commodityCode: 'COWPEA', unitCode: 'BAG_100KG', unitQty: 60, declaredBand: 'B', readyDate: Date.now() + 30 * DAY });
  // Buyers' requests, one she can answer from her cowpea.
  await createDemand({ buyerId: buyer.id, commodityCode: 'COWPEA', quantityKg: 6000, minBand: 'B', basePricePerKg: 1_180, windowStart: Date.now(), windowEnd: Date.now() + 7 * DAY, regionCode: 'GREATER_ACCRA' });
  await createDemand({ buyerId: buyer.id, commodityCode: 'PLANTAIN', quantityKg: 12_500, minBand: 'C', basePricePerKg: 350, windowStart: Date.now(), windowEnd: Date.now() + 3 * DAY, regionCode: 'GREATER_ACCRA' });
  // Six markets and a run of deals for maize: the price screen's longest.
  for (const market of ['Agbogbloshie', 'Kumasi Central', 'Techiman', 'Tamale Aboabo', 'Bolgatanga', 'Kasoa']) {
    await upsertMarketPrice({ commodityCode: 'MAIZE', market, regionCode: 'NORTHERN', pricePerKg: 455 });
  }
  const maize = getCommodityByCode('MAIZE').id;
  for (let i = 0; i < 8; i += 1) {
    await recordPrice({ commodityId: maize, pricePerKg: 400 + i * 10, source: 'deal', regionCode: 'NORTHERN', refId: `fit-maize-${i}`, observedAt: Date.now() - i * 5 * DAY });
  }

  // Drivers: one with five job offers waiting, one on a paid job.
  const other = await registerFarmer({ phone: OTHER_FARMER, name: 'Yakubu Alhassan', regionCode: 'NORTHERN' });
  const offered = await registerDriver({ phone: DRIVER_WITH_OFFERS, name: 'Kwame Asante-Mensah', regionCode: 'NORTHERN', vehicleClassCode: 'light_truck', pin: '1234' });
  const busy = await registerDriver({ phone: DRIVER_ON_A_JOB, name: 'Ibrahim Mahama', regionCode: 'NORTHERN', vehicleClassCode: 'light_truck', pin: '1234' });
  drivers = [offered, busy];
  const job = await requestTransport((await order(other.id, 'YAM', 'HUNDRED', 4, 90_000)).contract.id, buyer.id, undefined, busy.id);
  await acceptJob(job.id, busy.id);
  await pollPaymentsOnce();
  for (let i = 0; i < 5; i += 1) {
    await requestTransport((await order(other.id, 'MAIZE', 'BAG_100KG', 10 + i, 45_000)).contract.id, buyer.id, undefined, offered.id);
  }

  // The farmer's walks. Lots are newest first, four to a page; offers three to a page; requests three.
  const lots = await listLotsByFarmer(farmer.id);
  const onMarket = new Set(lots.filter((l) => l.status === 'registered' || l.status === 'matched').map((l) => l.id));
  lots.forEach((lot, i) => {
    const at = ['3', ...Array<string>(Math.floor(i / 4)).fill('9'), String((i % 4) + 1)];
    farmerPaths.push(at);
    if (onMarket.has(lot.id)) for (const choice of ['1', '2', '3', '4', '5']) farmerPaths.push([...at, choice]);
  });
  const offers = await listOffersForFarmer(farmer.id, 'open');
  offers.forEach((_, i) => {
    const at = ['2', ...Array<string>(Math.floor(i / 3)).fill('9'), String((i % 3) + 1)];
    farmerPaths.push(at, [...at, '2', '1150', '0']);
  });
  for (const r of ['1', '2', '3']) farmerPaths.push(['8', r, '1', '1', '10', '1150']);
  farmerPaths.push(
    [],
    ['1', '9', '9'],
    ['1', '1', '1', '20', '2', '1', '900', '2'],
    ['1', '2', '1', '10', '1'],
    ['4'],
    ['5', '9', '9'],
    ['5', '1'],
    ['5', '2'],
    ['6', '1', '1'],
    ['6', '2'],
    ['6', '3'],
    ['7'],
    ['8', '9'],
    ['9', '1'],
    ['10', '1', '1', '1', '450'],
    ['10', '9', '9'],
    ['11', '1', '1'],
    ['11', '9', '9'],
  );
}, 180_000);

afterAll(() => {
  setDraftLocalesLive(null);
  setPaymentProvider(null);
  setGradingProvider(null);
});

/** Every screen of every walk in one language, as `locale who path: length` for the ones too long. */
async function tooLong(locale: string): Promise<string[]> {
  setDraftLocalesLive(true);
  await updateFarmerProfile(farmer.id, { locale });
  for (const d of drivers) await updateDriverProfile(d.id, { locale });
  const walks: Array<[string, string, string[], boolean?]> = [
    ...farmerPaths.map((p): [string, string, string[]] => ['farmer', FARMER, p]),
    // A listing cut off by the network on its price, then the next dial's offer to go on, and where it leads.
    ['farmer', FARMER, ['1', '1', '1', '20', '2', '1'], true],
    ['resume', FARMER, ['1']],
    ['driver', DRIVER_WITH_OFFERS, ['1', '9']],
    ['driver', DRIVER_WITH_OFFERS, ['1', '1']],
    ['driver', DRIVER_WITH_OFFERS, ['3']],
    ['driver', DRIVER_WITH_OFFERS, ['4']],
    ['driver', DRIVER_WITH_OFFERS, ['6']],
    ['driver', DRIVER_ON_A_JOB, ['2', '3']],
    // A new caller picks her language first, then registers (stopping short of the last 1).
    ['new', NEWCOMER, [String(LOCALES.indexOf(locale) + 1), '1', 'Abena Owusu-Ansah', '9', '9', '2', 'Tolon']],
    ['new', NEWCOMER, [String(LOCALES.indexOf(locale) + 1), '2', 'Kwame Asante-Mensah', '9', '2', '3']],
    ['new', NEWCOMER, [String(LOCALES.indexOf(locale) + 1), '3', '1']],
    // Signing up cut off on the regions: the offer to go on comes in the language she chose.
    ['new', NEWCOMER, [String(LOCALES.indexOf(locale) + 1), '1', 'Abena Owusu-Ansah', '9'], true],
    ['resume', NEWCOMER, ['1']],
  ];
  const found = new Map<string, string>();
  for (const [who, phone, path, cutOff] of walks) {
    const screens = await dial(phone, path, cutOff);
    if (who === 'resume') expect(screens[0], 'the dial after a cut-off one offers to go on').toContain(t(locale, 'ussd.resume.again'));
    screens.forEach((screen, i) => {
      const text = shown(screen);
      const where = `${locale} ${who} [${path.slice(0, i).join(' ')}]`;
      if (length(text) > LIMIT && ![...found.values()].includes(text)) found.set(where, text);
    });
  }
  return [...found].map(([where, text]) => `${where}: ${length(text)} ${JSON.stringify(text)}`);
}

describe('every USSD screen fits on a basic phone', () => {
  it.each(LOCALES)('%s', async (locale) => {
    const over = await tooLong(locale);
    const waiting = AWAITING_REDRAFT.filter((entry) => entry.startsWith(`${locale} `));
    const unexpected = over.filter((entry) => !waiting.some((w) => entry.startsWith(`${w}:`)));
    const nowFits = waiting.filter((w) => !over.some((entry) => entry.startsWith(`${w}:`)));
    expect(unexpected, 'screens over 182 characters').toEqual([]);
    expect(nowFits, 'these fit now: take them off AWAITING_REDRAFT').toEqual([]);
  }, 240_000);
});

/** What each placeholder is filled with: long but ordinary, in the language where it is a word. */
function sample(locale: string): Record<string, string | number> {
  const word = (key: string, params?: Record<string, string | number>) => t(locale, key, params);
  return {
    name: 'Abena Owusu-Ansah',
    buyer: 'Accra Fresh Markets Ltd',
    rep: 'Mariama Issahaku',
    phone: '+233209982002',
    group: 'Tolon Women Farmers',
    commodity: word('commodity.GROUNDNUT'),
    crop: word('commodity.GROUNDNUT'),
    unit: word('unit.BAG_50KG'),
    region: word('region.WESTERN_NORTH'),
    vehicle: word('vehicle.light_truck'),
    band: word('band.B'),
    status: word('ussd.lotstatus.contracted'),
    reason: word('claim.reason.short_weight'),
    month: word('outlook.month.11'),
    trend: word('price.trend.rising', { pct: 12, days: 30 }),
    language: 'Dagbanli',
    label: word('commodity.GROUNDNUT'),
    market: 'Kumasi Central',
    observation: 'some kernels still damp',
    message: 'This phone number is already registered',
    code: 'FTM-7Q2K',
    lotCode: 'FTM-7Q2K',
    ref: 'C-7Q2K9',
    price: 'GHS 1180.00',
    total: 'GHS 118000.00',
    amount: 'GHS 35400.00',
    advance: 'GHS 35400.00',
    rest: 'GHS 82600.00',
    fee: 'GHS 120.00',
    date: '2026-12-10',
    end: '17 Dec',
    when: '47h',
    badge: ' (2)',
    kg: 6000,
    qty: 120,
    units: 100,
    max: 100,
    n: 11,
    km: 12,
    mins: 5,
    days: 30,
    count: 12,
  };
}

describe('every USSD line fits on its own', () => {
  it.each(LOCALES)('%s', (locale) => {
    setDraftLocalesLive(true);
    const params = sample(locale);
    const over = Object.keys(ENGLISH)
      .filter((key) => key.startsWith('ussd.'))
      .map((key) => [key, t(locale, key, params)] as const)
      .filter(([, text]) => length(text) > LIMIT)
      .map(([key, text]) => `${locale} ${key}: ${length(text)} ${text}`);
    expect(over).toEqual([]);
  });
});
