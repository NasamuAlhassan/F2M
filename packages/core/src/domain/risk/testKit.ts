/**
 * Test-only builders for the risk checks. They write rows straight into the tables (no SMS, no matching, no price
 * side effects) so a test can set up exactly the history a rule reads. Never imported by app code.
 */
import { db } from '../../db/client';
import {
  buyers,
  contracts,
  deliveryJobs,
  demands,
  farmers,
  flagEvents,
  gradings,
  lots,
  matches,
  offerEvents,
  offers,
  organisationMembers,
  organisations,
  payments,
  priceObservations,
  riskFlags,
  supportCases,
  verifications,
  voiceCalls,
  buyerNotifications,
  deliveryJobOffers,
  driverStrikes,
  inspections,
  ledgerEntries,
  lotEvents,
  notifications,
  orderClaims,
  photos,
  ratings,
  refundRecords,
  supplyIntentions,
  supportCaseEvents,
  voiceListings,
  type Buyer,
  type Contract,
  type Farmer,
  type Lot,
} from '../../db/schema';
import { getCommodityByCode, getUnit, listRegions } from '../registries';
import { eq } from 'drizzle-orm';

export const DAY = 24 * 60 * 60 * 1000;
export const HOUR = 60 * 60 * 1000;

let seq = 0;
const next = () => ++seq;

/** Clear what these builders write, children first. Leaves the seeded registries and the shared test buyer alone. */
export async function wipeRiskData(): Promise<void> {
  for (const table of [flagEvents, riskFlags, voiceCalls, voiceListings, driverStrikes, deliveryJobOffers, ledgerEntries, buyerNotifications, notifications, ratings, orderClaims, refundRecords, inspections, photos, lotEvents, supplyIntentions, supportCaseEvents, gradings, payments, deliveryJobs, supportCases, offerEvents, offers, contracts, matches, demands, lots, organisationMembers, organisations, verifications, priceObservations]) {
    await db.delete(table);
  }
  await db.delete(farmers);
  // Buyers made by tests; the shared one (+233555000123) stays.
  for (const b of await db.select().from(buyers)) if (b.phone !== '+233555000123') await db.delete(buyers).where(eq(buyers.id, b.id));
}

export async function makeFarmer(over: Partial<typeof farmers.$inferInsert> = {}): Promise<Farmer> {
  const n = next();
  const phone = over.phone ?? `+23320${String(1000000 + n).slice(-7)}`;
  const region = over.regionCode ?? 'ASHANTI';
  if (!listRegions().some((r) => r.code === region)) throw new Error(`no region ${region}`);
  return (
    await db
      .insert(farmers)
      .values({ phone, name: `Farmer Number${n}`, regionCode: region, momoMsisdn: phone.slice(1), ...over })
      .returning()
  )[0]!;
}

export async function makeBuyer(over: Partial<typeof buyers.$inferInsert> = {}): Promise<Buyer> {
  const n = next();
  const phone = over.phone === undefined ? `+23355${String(2000000 + n).slice(-7)}` : over.phone;
  return (
    await db
      .insert(buyers)
      .values({ name: `Buyer Number${n}`, momoMsisdn: phone ? phone.slice(1) : '233550000000', regionCode: 'GREATER_ACCRA', ...over, phone })
      .returning()
  )[0]!;
}

export async function makeLot(
  farmer: Farmer,
  over: Partial<typeof lots.$inferInsert> & { commodityCode?: string; unitCode?: string; unitQty?: number; perUnit?: number } = {},
): Promise<Lot> {
  const { commodityCode = 'MAIZE', unitCode = 'BAG_100KG', unitQty = 10, perUnit, ...rest } = over;
  const commodity = getCommodityByCode(commodityCode);
  const unit = getUnit(commodity.id, unitCode);
  const createdAt = rest.createdAt ?? Date.now();
  return (
    await db
      .insert(lots)
      .values({
        lotCode: `T${next()}${Math.random().toString(36).slice(2, 6)}`.toUpperCase(),
        farmerId: farmer.id,
        commodityId: commodity.id,
        quantityKg: unit.kgPerUnit * unitQty,
        remainingKg: unit.kgPerUnit * unitQty,
        unitId: unit.id,
        unitQty,
        declaredBand: 'A',
        readyDate: createdAt,
        regionCode: farmer.regionCode,
        askingPricePerUnit: perUnit ?? null,
        askingPricePerKg: perUnit ? Math.round(perUnit / unit.kgPerUnit) : null,
        createdAt,
        ...rest,
      })
      .returning()
  )[0]!;
}

/** Live price reports for one crop: one per price, each from its own reporter, `daysAgo` old. Not sample data. */
export async function seedPrices(commodityCode: string, perKg: number[], opts: { regionCode?: string; daysAgo?: number; now?: number } = {}): Promise<void> {
  const commodity = getCommodityByCode(commodityCode);
  const now = opts.now ?? Date.now();
  for (const price of perKg) {
    const n = next();
    await db.insert(priceObservations).values({
      commodityId: commodity.id,
      regionCode: opts.regionCode ?? 'ASHANTI',
      pricePerKg: price,
      source: 'market',
      dataset: 'manual',
      refId: `seed-${n}`,
      reporterKey: `reporter:seed-${n}`,
      status: 'accepted',
      observedAt: now - (opts.daysAgo ?? 1) * DAY,
    });
  }
}

export interface MakeContract {
  state?: Contract['state'];
  quantityKg?: number;
  holdAmount?: number;
  fundedAt?: number | null;
  acceptedAt?: number | null;
  closedAt?: number | null;
  gradedAt?: number | null;
  endedBy?: Contract['endedBy'];
  endReasonKey?: string | null;
  fundingAttempts?: number;
  finalGrade?: string | null;
  disputeNote?: string | null;
  createdAt?: number;
}

/** An order on a lot, with its request and match, in any state the test needs. */
export async function makeContract(farmer: Farmer, buyer: Buyer, lot: Lot, over: MakeContract = {}): Promise<Contract> {
  const now = Date.now();
  const demand = (
    await db
      .insert(demands)
      .values({
        buyerId: buyer.id,
        commodityId: lot.commodityId,
        quantityKg: over.quantityKg ?? lot.quantityKg,
        remainingKg: 0,
        minBand: 'C',
        priceTerms: '{}',
        windowStart: now,
        windowEnd: now + 7 * DAY,
        regionCode: lot.regionCode,
        origin: 'deal',
      })
      .returning()
  )[0]!;
  const match = (
    await db
      .insert(matches)
      .values({ demandId: demand.id, lotId: lot.id, allocatedKg: over.quantityKg ?? lot.quantityKg, score: 1, scoreBreakdown: '{}', status: 'accepted' })
      .returning()
  )[0]!;
  return (
    await db
      .insert(contracts)
      .values({
        matchId: match.id,
        demandId: demand.id,
        lotId: lot.id,
        buyerId: buyer.id,
        farmerId: farmer.id,
        commodityId: lot.commodityId,
        quantityKg: over.quantityKg ?? lot.quantityKg,
        priceTerms: '{}',
        holdAmount: over.holdAmount ?? 100_000,
        state: over.state ?? 'FUNDS_HELD',
        fundedAt: over.fundedAt === undefined ? now - DAY : over.fundedAt,
        acceptedAt: over.acceptedAt === undefined ? now - 2 * DAY : over.acceptedAt,
        closedAt: over.closedAt ?? null,
        gradedAt: over.gradedAt ?? null,
        endedBy: over.endedBy ?? null,
        endReasonKey: over.endReasonKey ?? null,
        fundingAttempts: over.fundingAttempts ?? 0,
        finalGrade: over.finalGrade ?? null,
        disputeNote: over.disputeNote ?? null,
        createdAt: over.createdAt ?? now - 3 * DAY,
      })
      .returning()
  )[0]!;
}
