import { and, eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../db/client';
import { buyerNotifications, demands, notifications } from '../db/schema';
import { openOfferFor, testBuyer } from '../testing/fixtures';
import { createDemand, getDemand } from './demands';
import { registerFarmer } from './farmers';
import { getLot, registerLot, sweepListings, updateLot, withdrawLot } from './lots';
import { acceptProposal, getOffer } from './offers';
import { getCommodityByCode } from './registries';
import { getTrace } from './trace';

const DAY = 24 * 60 * 60 * 1000;

// Plantain: no other suite trades it, so no stray demand matches these lots.
async function plantainLot(phone: string) {
  const farmer = await registerFarmer({ phone, name: 'Remove Farmer', regionCode: 'ASHANTI' });
  const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'PLANTAIN', unitCode: 'BUNCH', unitQty: 10, declaredBand: 'B' });
  return { farmer, lot };
}
async function plantainDemand(kg: number) {
  const now = Date.now();
  return createDemand({
    buyerId: (await testBuyer()).id,
    commodityCode: 'PLANTAIN',
    quantityKg: kg,
    minBand: 'C',
    basePricePerKg: 300,
    windowStart: now,
    windowEnd: now + 2 * DAY,
    regionCode: 'ASHANTI',
  });
}

describe('removing a listing', () => {
  it('takes an unsold lot off the market and records it on the trace', async () => {
    const { farmer, lot } = await plantainLot('+233207490001');
    const removed = await withdrawLot(lot.id, farmer.id);
    expect(removed.status).toBe('withdrawn');
    expect(removed.remainingKg).toBe(0);
    expect((await getTrace(lot.id)).at(-1)).toMatchObject({ type: 'LOT_WITHDRAWN', payload: { withdrawnKg: 120 } });
    expect((await withdrawLot(lot.id, farmer.id)).status).toBe('withdrawn'); // removing twice is harmless
  });

  it('closes open offers first, giving the buyer their kilograms back', async () => {
    const { farmer, lot } = await plantainLot('+233207490002');
    const demand = await plantainDemand(60);
    const offer = await openOfferFor(farmer.id, lot.id);
    expect(offer).toBeDefined();
    expect((await getDemand(demand.id)).remainingKg).toBe(0); // held by the open thread

    await withdrawLot(lot.id, farmer.id);
    expect((await getOffer(offer!.id)).status).toBe('withdrawn');
    expect((await getDemand(demand.id)).remainingKg).toBe(60); // free to match another farmer
    expect((await getLot(lot.id)).status).toBe('withdrawn');
    // The buyer is told their offer ended with the listing.
    const told = (await db.select().from(buyerNotifications).where(eq(buyerNotifications.lotId, lot.id)));
    expect(told.map((n) => n.templateKey)).toContain('notif.listingClosed');
  });

  it("refuses another farmer's lot, and a lot with an accepted order", async () => {
    // The previous test left its 60kg request open again; it would bid on this
    // listing first and (one open thread per buyer per listing) block the 120kg one.
    const plantain = getCommodityByCode('PLANTAIN');
    (await db.update(demands)
            .set({ status: 'cancelled' })
            .where(and(eq(demands.commodityId, plantain.id), inArray(demands.status, ['open', 'partially_matched']))));

    const { farmer, lot } = await plantainLot('+233207490003');
    const other = await registerFarmer({ phone: '+233207490004', name: 'Other Farmer', regionCode: 'ASHANTI' });
    await expect((() => withdrawLot(lot.id, other.id))()).rejects.toThrow(/Not your lot/);

    await plantainDemand(120);
    const offer = (await openOfferFor(farmer.id, lot.id))!;
    expect(offer.units).toBe(10); // the whole listing
    await acceptProposal(offer.id, 'farmer', farmer.id);
    // Nothing left on it, so the listing has left the market with its order.
    expect((await getLot(lot.id)).status).toBe('contracted');
    await expect((() => withdrawLot(lot.id, farmer.id))()).rejects.toThrow(/already has an order/);
  });
});

describe('the listing sweep', () => {
  const texts = async (lotId: string, templateKey: string) =>
    db.select().from(notifications).where(and(eq(notifications.lotId, lotId), eq(notifications.templateKey, templateKey)));

  it('warns and then expires a listing once each, even when two sweep passes overlap', async () => {
    const { lot } = await plantainLot('+233207490005');
    const warnAt = lot.expiresAt! - DAY;
    await Promise.all([sweepListings(warnAt), sweepListings(warnAt)]);
    expect(await texts(lot.id, 'sms.listingExpiring')).toHaveLength(1);

    const lapseAt = lot.expiresAt! + 1000;
    await Promise.all([sweepListings(lapseAt), sweepListings(lapseAt)]);
    expect((await getLot(lot.id)).status).toBe('expired');
    expect(await texts(lot.id, 'sms.listingExpired')).toHaveLength(1);
    expect((await getTrace(lot.id)).filter((e) => e.type === 'LOT_EXPIRED')).toHaveLength(1);
  });
});

describe('a listing made ahead of harvest', () => {
  it('stays on the market for a full term after it is ready, not 30 days after it was listed', async () => {
    const farmer = await registerFarmer({ phone: '+233207490011', name: 'Forward Farmer', regionCode: 'NORTHERN' });
    const now = Date.now();
    const readyDate = now + 90 * DAY;
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: 4, declaredBand: 'B', readyDate });
    expect(lot.expiresAt).toBe(readyDate + 30 * DAY);

    // The sweep 31 days on leaves it alone, and sends no "expiring" text.
    await sweepListings(now + 31 * DAY);
    expect((await getLot(lot.id)).status).toBe('registered');
    expect(await db.select().from(notifications).where(and(eq(notifications.lotId, lot.id), eq(notifications.templateKey, 'sms.listingExpiring')))).toHaveLength(0);
  });

  it('moves its lapse date when the farmer changes the ready date, and any change keeps a ready listing up a full term', async () => {
    const farmer = await registerFarmer({ phone: '+233207490012', name: 'Forward Farmer Two', regionCode: 'NORTHERN' });
    const lot = await registerLot({ farmerId: farmer.id, commodityCode: 'GROUNDNUT', unitCode: 'BAG_50KG', unitQty: 4, declaredBand: 'B', readyDate: Date.now() + 60 * DAY });

    const later = Date.now() + 120 * DAY;
    expect((await updateLot(lot.id, farmer.id, { readyDate: later })).expiresAt).toBe(later + 30 * DAY);

    // A change that leaves the date alone keeps it counted from the ready date.
    expect((await updateLot(lot.id, farmer.id, { community: 'Savelugu' })).expiresAt).toBe(later + 30 * DAY);

    // Ready now: a full term from today, as before.
    const before = Date.now();
    const ready = await updateLot(lot.id, farmer.id, { readyDate: before });
    expect(ready.expiresAt! - before).toBeGreaterThanOrEqual(30 * DAY);
    expect(ready.expiresAt! - Date.now()).toBeLessThanOrEqual(30 * DAY);
  });
});
