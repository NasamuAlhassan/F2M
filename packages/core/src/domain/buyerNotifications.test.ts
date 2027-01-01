import { and, eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { buyers, demands, drivers as driversTable, lots } from '../db/schema';
import { setGradingProvider } from '../providers/grading/index';
import { MockPaymentProvider, setPaymentProvider } from '../providers/payment/index';
import { listBuyerNotifications, markNotificationsRead, unreadNotificationCount } from './buyerNotifications';
import { acceptFor, testBuyer } from '../testing/fixtures';
import { createDemand } from './demands';
import { registerDriver } from './drivers';
import { registerFarmer } from './farmers';
import { agreeGrading, confirmPickup, runGrading } from './gradingFlow';
import { acceptJob, confirmJobDelivery, confirmJobPickup, requestTransport } from './logistics';
import { registerLot } from './lots';
import { pollPaymentsOnce } from './paymentFlow';
import { addPhoto } from './photos';
import { getCommodityByCode } from './registries';

const DAY = 24 * 60 * 60 * 1000;

/** A vision model's grade: the notice quotes what it saw. (A stand-in's never does: see below.) */
const visionModel = () =>
  setGradingProvider({
    name: 'hf',
    grade: async () => ({
      gradeBand: 'B',
      confidence: 0.9,
      reasons: [{ criterion: 'rot', observation: 'clean tubers', bandForCriterion: 'B' }],
      provider: 'hf',
      model: 'test/vision-model',
    }),
  });

beforeAll(() => {
  setPaymentProvider(new MockPaymentProvider(0));
  visionModel();
});
afterAll(() => {
  setPaymentProvider(null);
  setGradingProvider(null);
});

describe('buyer notification center (M15)', () => {
  it('fans out through the whole journey: accept, funds, driver, transit, grade, delivery, settle', async () => {
    const yam = getCommodityByCode('YAM');
    (await db.update(demands)
            .set({ status: 'cancelled' })
            .where(and(eq(demands.commodityId, yam.id), inArray(demands.status, ['open', 'partially_matched']))));
    (await db.update(lots)
            .set({ status: 'withdrawn' })
            .where(and(eq(lots.commodityId, yam.id), eq(lots.status, 'registered'))));
    (await db.update(driversTable).set({ active: false }));

    const buyer = await testBuyer();

    const farmer = await registerFarmer({ phone: '+233209334455', name: 'Notif Farmer', regionCode: 'BONO_EAST' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    const driver = await registerDriver({
          phone: '+233549334455',
          name: 'Notif Driver',
          regionCode: 'BONO_EAST',
          vehicleClassCode: 'van',
          pin: '2468',
        });
    void driver;
    await createDemand({
            buyerId: buyer.id,
            commodityCode: 'YAM',
            quantityKg: 500,
            minBand: 'B',
            basePricePerKg: 400,
            windowStart: Date.now(),
            windowEnd: Date.now() + 7 * DAY,
            regionCode: 'GREATER_ACCRA',
          });

    // The farmer accepting the engine's bid creates the order (Phase 1).
    const order = await acceptFor(farmer.id, lot.id); // → notif.dealAgreed
    await pollPaymentsOnce(); // → notif.fundsHeld

    const job = await requestTransport(order.id, buyer.id);
    await acceptJob(job.id, driver.id); // → notif.driverAssigned
    await pollPaymentsOnce(); // job FUNDS_HELD (no buyer notif — their own fee)
    await confirmJobPickup(job.id, driver.id); // → notif.inTransit (+ contract PICKUP_CONFIRMED)

    const photo = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 160, g: 120, b: 60 } } })
      .jpeg()
      .toBuffer();
    await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
    await runGrading(order.id); // → notif.graded
    await confirmJobDelivery(job.id, buyer.id);
    await agreeGrading(order.id, farmer.id);
    await pollPaymentsOnce(); // → notif.settled + notif.driverPaid

    const keys = (await listBuyerNotifications(buyer.id, 100)).map((n) => n.templateKey);
    for (const expected of [
      'notif.dealAgreed',
      'notif.fundsHeld',
      'notif.driverAssigned',
      'notif.inTransit',
      'notif.graded',
      'notif.settled',
      'notif.driverPaid',
    ]) {
      expect(keys).toContain(expected);
    }
    const graded = (await listBuyerNotifications(buyer.id, 100)).find((n) => n.templateKey === 'notif.graded')!;
    expect(graded.message).toContain('Graded B');
    expect(graded.message).toContain('clean tubers');
  });

  it('scopes unread counts and mark-read to the owning buyer', async () => {
    const buyer = await testBuyer();
    expect(await unreadNotificationCount(buyer.id)).toBeGreaterThan(0);

    const other = (await db
              .insert(buyers)
              .values({
                phone: '+233555000777',
                name: 'Other Buyer',
                momoMsisdn: '233555000777',
                regionCode: 'ASHANTI',
              })
              .returning())[0]!;

    // The other buyer cannot clear the demo buyer's rows.
    expect(await markNotificationsRead(other.id)).toBe(0);
    expect(await unreadNotificationCount(buyer.id)).toBeGreaterThan(0);

    const cleared = await markNotificationsRead(buyer.id);
    expect(cleared).toBeGreaterThan(0);
    expect(await unreadNotificationCount(buyer.id)).toBe(0);
  });
});

describe('a stand-in grade in the buyer’s notices', () => {
  afterAll(() => visionModel());

  /** A yam order picked up and photographed, graded by the stand-in with `band`: its reason is rubric text, not a look at the photo. */
  async function standinGraded(phone: string, band: 'B' | 'REJECT') {
    const yam = getCommodityByCode('YAM');
    await db.update(demands).set({ status: 'cancelled' }).where(and(eq(demands.commodityId, yam.id), inArray(demands.status, ['open', 'partially_matched'])));
    await db.update(lots).set({ status: 'withdrawn' }).where(and(eq(lots.commodityId, yam.id), eq(lots.status, 'registered')));
    const buyer = await testBuyer();
    const farmer = await registerFarmer({ phone, name: 'Notif Standin', regionCode: 'AHAFO' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'YAM', unitCode: 'HUNDRED', unitQty: 2, declaredBand: 'B' });
    await createDemand({
      buyerId: buyer.id,
      commodityCode: 'YAM',
      quantityKg: 500,
      minBand: 'B',
      basePricePerKg: 400,
      windowStart: Date.now(),
      windowEnd: Date.now() + 7 * DAY,
      regionCode: 'AHAFO',
    });
    const order = await acceptFor(farmer.id, lot.id);
    await pollPaymentsOnce();
    await confirmPickup(order.id, { type: 'farmer', id: farmer.id });
    const photo = await sharp({ create: { width: 300, height: 200, channels: 3, background: { r: 110, g: 95, b: band === 'B' ? 40 : 45 } } })
      .jpeg()
      .toBuffer();
    await addPhoto({ contractId: order.id, buffer: photo, actor: { type: 'buyer', id: buyer.id } });
    setGradingProvider({
      name: 'mock',
      grade: async () => ({
        gradeBand: band,
        confidence: 0.6,
        reasons: [{ criterion: 'rot', observation: 'rubric says no rot visible', bandForCriterion: band }],
        provider: 'mock',
      }),
    });
    await runGrading(order.id);
    return (await listBuyerNotifications(buyer.id, 100)).find((n) => n.contractId === order.id && /^notif\.(graded|rejected)/.test(n.templateKey))!;
  }

  it('says it is a stand-in grade, not read from the photo, and quotes no reason', async () => {
    const notice = await standinGraded('+233209334461', 'B');
    expect(notice.templateKey).toBe('notif.gradedStandin');
    expect(notice.message).toContain('Graded B');
    expect(notice.message).toContain('stand-in grade, not read from the photo');
    expect(notice.message).not.toContain('rubric says no rot visible');
    expect(notice.message).not.toMatch(/reason/i);
  });

  it('says so on a rejection too, with the refund and no reason', async () => {
    const notice = await standinGraded('+233209334462', 'REJECT');
    expect(notice.templateKey).toBe('notif.rejectedStandin');
    expect(notice.message).toContain('stand-in grade, not read from the photo');
    expect(notice.message).toContain('Your hold was refunded in full.');
    expect(notice.message).not.toContain('rubric says no rot visible');
  });
});
