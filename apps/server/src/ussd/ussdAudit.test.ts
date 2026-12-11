import {
  addPhoto,
  agreeGrading,
  answerInvite,
  confirmPickup,
  createDemand,
  createGroup,
  db,
  fileClaim,
  getClaim,
  inviteMember,
  markLotSold,
  MockPaymentProvider,
  placeBid,
  pollPaymentsOnce,
  putForward,
  registerBuyer,
  registerFarmer,
  registerLot,
  runGrading,
  schema,
  setGradingProvider,
  setPaymentProvider,
  sweepSettlement,
  t,
} from '@ftm/core';
import { acceptFor, testBuyer } from '@ftm/core/testing';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleUssdRequest } from './index';
import { endUssdSession } from './machine';
import { parseCount, parseGhs, parseGhsAmount } from './screens/common';

/** Bugs found auditing the basic-phone menu: each test is a farmer's scenario that went wrong. */

const DAY = 24 * 60 * 60 * 1000;
let seq = 0;
const nextPhone = () => `+2332099810${String(++seq).padStart(2, '0')}`;
const en = (key: string, params?: Record<string, string | number>) => t('en', key, params);

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
  setGradingProvider({
    name: 'mock',
    grade: async () => ({ gradeBand: 'B', confidence: 0.9, reasons: [{ criterion: 'moisture', observation: 'dry grain', bandForCriterion: 'B' }], provider: 'mock' }),
  });
});
afterAll(() => {
  setPaymentProvider(null);
  setGradingProvider(null);
});

async function dial(phone: string, inputs: string[]): Promise<string[]> {
  const sessionId = `audit-${Math.random().toString(36).slice(2)}`;
  const responses = [await handleUssdRequest({ sessionId, phoneNumber: phone, text: '' })];
  const history: string[] = [];
  for (const input of inputs) {
    history.push(input);
    responses.push(await handleUssdRequest({ sessionId, phoneNumber: phone, text: history.join('*') }));
    if (responses.at(-1)!.startsWith('END')) break;
  }
  // Left mid-flow: hung up, as the practice phone's End key does, so the next dial starts afresh.
  if (!responses.at(-1)!.startsWith('END')) await endUssdSession(sessionId);
  return responses;
}

const farmer = (name = 'Audit Farmer') => registerFarmer({ phone: nextPhone(), name, regionCode: 'NORTHERN', district: 'Tolon' });

describe('what a farmer types', () => {
  it('reads amounts the way people write them, and nothing else', () => {
    expect(parseGhs('2000')).toBe(200_000);
    expect(parseGhs('1,000')).toBe(100_000);
    expect(parseGhs('1 000')).toBe(100_000);
    expect(parseGhs('GH₵20')).toBe(2_000);
    expect(parseGhs('GHS 20')).toBe(2_000);
    expect(parseGhs('20 cedis')).toBe(2_000);
    expect(parseGhs('0450')).toBe(45_000);
    expect(parseGhs('2.5')).toBe(250);
    expect(parseGhs('2,5')).toBe(250); // a decimal comma, not twenty-five cedis
    expect(parseGhs('2,50')).toBe(250);
    for (const nonsense of ['0x10', '1e3', '', 'abc', '2,5,0', '1,00,0', '-5', '0']) expect(parseGhs(nonsense)).toBeNull();
    expect(parseGhsAmount('00')).toBe(0);
    expect(parseGhsAmount('GHS 0')).toBe(0);
  });

  it('reads counts the same way', () => {
    expect(parseCount('1,000', { whole: true })).toBe(1000);
    expect(parseCount('1 000', { whole: true })).toBe(1000);
    expect(parseCount('007', { whole: true })).toBe(7);
    expect(parseCount('2,5', { whole: false })).toBe(2.5);
    expect(parseCount('2,5', { whole: true })).toBeNull();
    for (const nonsense of ['0x10', '1e3', 'Infinity', '', '12 bags']) expect(parseCount(nonsense, { whole: false })).toBeNull();
  });

  it('takes "1,000" bags, refuses "0x10", and lists "2,5" cedis as GHS 2.50 rather than GHS 25', async () => {
    const f = await farmer();
    // home > sell > maize > first unit > quantity
    expect((await dial(f.phone, ['1', '1', '1', '1,000'])).at(-1)).toContain(en('ussd.sell.band'));
    expect((await dial(f.phone, ['1', '1', '1', '0x10'])).at(-1)).toContain(en('ussd.sell.qtyInvalid'));
    const toPrice = ['1', '1', '1', '20', '2', '1'];
    expect((await dial(f.phone, [...toPrice, '2,5'])).at(-1)).toContain('GHS 2.50 each');
    expect((await dial(f.phone, [...toPrice, 'GH₵20'])).at(-1)).toContain('GHS 20.00 each');
    // "00" is zero like "0": let buyers make offers, not "enter a price".
    const none = (await dial(f.phone, [...toPrice, '00'])).at(-1)!;
    expect(none).not.toContain(en('ussd.offer.priceInvalid'));
    expect(none).toContain(en('ussd.common.confirm'));
  });
});

describe('getting around', () => {
  it('names a listing marked sold elsewhere, rather than showing a raw key', async () => {
    const f = await farmer();
    const lot = await registerLot({ farmerId: f.id, commodityCode: 'MAIZE', unitCode: 'BAG_100KG', unitQty: 3, declaredBand: 'B' });
    await markLotSold(lot.id, f.id);
    const [, list] = await dial(f.phone, ['3']);
    expect(list).not.toContain('ussd.');
    expect(list).toContain(en('ussd.lotstatus.sold'));
  });

  it('reaches an older listing with a paid order behind five newer ones, to confirm the pickup', async () => {
    const f = await farmer();
    const older = await registerLot({ farmerId: f.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'A' });
    await placeBid({ buyerId: (await testBuyer()).id, lotId: older.id, units: 5, pricePerUnit: 60_000 });
    await acceptFor(f.id, older.id);
    await pollPaymentsOnce();
    for (let i = 0; i < 5; i += 1) await registerLot({ farmerId: f.id, commodityCode: 'MAIZE', unitCode: 'BAG_100KG', unitQty: 10 + i, declaredBand: 'B' });

    const [, first, second] = await dial(f.phone, ['3', '9']);
    expect(first).not.toContain('Sorghum');
    expect(second).toContain('Sorghum');
    const n = /(\d)\. [^\n]*Sorghum/.exec(second!)![1]!;
    expect((await dial(f.phone, ['3', '9', n])).at(-1)).toContain(en('ussd.lot.pickup'));
  });

  it('goes back one page of crops on 0, not all the way home', async () => {
    const f = await farmer();
    const [, , page2, back] = await dial(f.phone, ['1', '9', '0']);
    expect(page2).not.toContain(en('ussd.sell.callInstead'));
    expect(back).toContain(en('ussd.sell.callInstead'));
  });

  it('lets a new farmer page back to a region she skipped past', async () => {
    // welcome > register > name > two pages on > back one: Northern is on the second page.
    const r = await dial(nextPhone(), ['1', 'Ama Test', '9', '9', '0']);
    expect(r.at(-2)).not.toContain('Northern');
    expect(r.at(-1)).toContain('Northern');
  });

  it('shows a combined order asked through her group on one screen, choices and all', async () => {
    const rep = await farmer('Mariama Issahaku');
    const f = await farmer('Abena Owusu-Ansah');
    const group = await createGroup(rep.id, { name: 'Tolon Women Farmers', kind: 'cooperative' });
    await inviteMember(group.id, rep.id, f.phone);
    await answerInvite(group.id, f.id, true, 'ussd');
    const lot = await registerLot({ farmerId: f.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: 100, declaredBand: 'B' });
    const demand = await createDemand({
      buyerId: (await testBuyer()).id,
      commodityCode: 'GROUNDNUT',
      quantityKg: 5000,
      combinedMinKg: 5000,
      minBand: 'B',
      basePricePerKg: 2360,
      windowStart: Date.now(),
      windowEnd: Date.now() + 7 * DAY,
      regionCode: 'GREATER_ACCRA',
    });
    await putForward(group.id, rep.id, demand.id, { lotId: lot.id, units: 100 });
    // A 100-bag order leaves no room for "Via Tolon Women Farmers." (a smaller one shows it: groups.test.ts).
    const screen = (await dial(f.phone, ['2', '1'])).at(-1)!;
    expect(screen).toContain('Combined order');
    expect(screen).toContain(en('ussd.offer.yes'));
    expect(screen).toContain(en('ussd.common.back'));
    expect([...screen.replace(/^CON /, '')].length).toBeLessThanOrEqual(182);
  });

  it('does not ask for a quantity no answer can satisfy when the buyer needs less than one of her units', async () => {
    const f = await farmer();
    await registerLot({ farmerId: f.id, commodityCode: 'RICE', unitCode: 'BAG_50KG', unitQty: 4, declaredBand: 'B', readyDate: Date.now() + 30 * DAY });
    await createDemand({
      buyerId: (await testBuyer()).id,
      commodityCode: 'RICE',
      quantityKg: 40,
      minBand: 'B',
      basePricePerKg: 600,
      windowStart: Date.now(),
      windowEnd: Date.now() + 7 * DAY,
      regionCode: 'GREATER_ACCRA',
    });
    const [, requests] = await dial(f.phone, ['8']);
    const pick = /(\d)\. 40kg Rice/.exec(requests!)![1]!;
    const r = await dial(f.phone, ['8', pick, '1', '1']);
    expect(r.join('\n')).not.toContain('Up to 0');
    expect(r.at(-1)).toMatch(/^END /);
    expect(r.at(-1)).toContain('40kg');
  });
});

describe('what My lots says about a claim', () => {
  it('says she did not answer in time, not that she answered, when the sweep answered for her', async () => {
    const f = await farmer();
    const buyer = await testBuyer();
    const lot = await registerLot({ farmerId: f.id, commodityCode: 'SORGHUM', unitCode: 'BAG_100KG', unitQty: 5, declaredBand: 'B' });
    await placeBid({ buyerId: buyer.id, lotId: lot.id, units: 5, pricePerUnit: 60_000 });
    const order = await acceptFor(f.id, lot.id);
    await pollPaymentsOnce();
    await confirmPickup(order.id, { type: 'farmer', id: f.id });
    const picture = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 170, g: 90, b: 60 } } }).jpeg().toBuffer();
    await addPhoto({ contractId: order.id, buffer: picture, actor: { type: 'buyer', id: buyer.id } });
    await runGrading(order.id);
    await pollPaymentsOnce();
    await agreeGrading(order.id, f.id);
    const claim = await fileClaim({ contractId: order.id, buyerId: buyer.id, reason: 'quality', deduction: 30_000 });
    await db.update(schema.orderClaims).set({ answerDueAt: Date.now() - 1000 }).where(eq(schema.orderClaims.id, claim.id));
    await sweepSettlement();
    expect((await getClaim(claim.id)).farmerAnswer).toBe('no_answer');

    const detail = (await dial(f.phone, ['3', '1'])).at(-1)!;
    expect(detail).toContain('Sorghum');
    expect(detail).not.toContain(en('ussd.lot.claimReview'));
    expect(detail).toContain(en('ussd.lot.claimNoAnswer'));
  });
});

describe('registering a number that already belongs to a buyer', () => {
  it('says so plainly instead of an error and the confirm screen again', async () => {
    const phone = nextPhone();
    await registerBuyer({ phone, name: 'Buyer On This Phone', company: 'Audit Foods', regionCode: 'GREATER_ACCRA' });
    const screens = await dial(phone, ['1', '1', 'Ama Buyer', '9', '2', 'Tolon', '1']);
    const last = screens.at(-1)!;
    expect(last).toMatch(/^END/);
    expect(last).toContain(en('ussd.reg.roleTaken'));
  });
});
