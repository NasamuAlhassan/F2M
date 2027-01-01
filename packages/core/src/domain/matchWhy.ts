import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { contracts, demands, lots, matches, offers } from '../db/schema';
import { notFound } from './errors';
import { haversineKm, resolvePoint } from './geo';
import { assessLotForDemand, type MatchAssessment } from './matchFit';
import { farmerStats, scoreLotForDemand } from './matching';
import { getCommodityById, getUnitById } from './registries';
import { scoreBreakdownSchema, type ScoreBreakdown } from './types';

/**
 * Why a lot was matched to a request, for the "F2M matching rules" card: the five factors the
 * match engine scores (scoreLotForDemand in matching.ts), each between 0 and 1 with the weight it
 * carries, and where the farmer's price sits against the buyer's. Fixed arithmetic, not a model,
 * and it never says to accept or decline (docs/VISION.md section 17).
 */
export interface MatchWhy {
  factors: { distance: number; quantity: number; grade: number; timing: number; record: number };
  weights: { distance: number; quantity: number; grade: number; timing: number; record: number };
  distanceKm: number;
  /** Pesewas per kg. `gapPct` is how far the ask is above the buyer's maximum, null unless it is above. */
  price: { askingPerKg: number | null; maxPerKg: number | null; gapPct: number | null; within: boolean };
}

const round3 = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 1000) / 1000;

/** The card's numbers from a stored or fresh breakdown, and (when known) the price comparison. */
export function matchWhy(b: ScoreBreakdown, a?: Pick<MatchAssessment, 'askingPerKg' | 'maxPerKg' | 'priceGapPct' | 'priceWithin'> | null): MatchWhy {
  const w = b.weights ?? {};
  return {
    factors: {
      distance: round3(b.distance),
      quantity: round3(b.quantityFit),
      grade: round3(b.qualityBand),
      timing: round3(b.windowFit),
      record: round3(b.farmerHistory),
    },
    weights: {
      distance: w.distance ?? 0,
      quantity: w.quantityFit ?? 0,
      grade: w.qualityBand ?? 0,
      timing: w.windowFit ?? 0,
      record: w.farmerHistory ?? 0,
    },
    distanceKm: b.distanceKm,
    price: {
      askingPerKg: a?.askingPerKg ?? null,
      maxPerKg: a?.maxPerKg ?? null,
      gapPct: a?.priceGapPct ?? null,
      within: a?.priceWithin ?? false,
    },
  };
}

/**
 * The card for one offer thread. Only a thread that came from a buyer's request has a match to
 * explain; a direct bid on a listing returns null. Once the offer became a sale, the breakdown the
 * engine stored for it is used; before that it is worked out now, the way the engine scores, for
 * this offer's kilograms against the whole request.
 */
export async function whyForOffer(offerId: string): Promise<MatchWhy | null> {
  const offer = (await db.select().from(offers).where(eq(offers.id, offerId)))[0];
  if (!offer) throw notFound('offer');
  if (!offer.demandId) return null;
  const [lot, demand] = await Promise.all([
    db.select().from(lots).where(eq(lots.id, offer.lotId)).then((r) => r[0]),
    db.select().from(demands).where(eq(demands.id, offer.demandId)).then((r) => r[0]),
  ]);
  if (!lot || !demand) return null;
  const unit = getUnitById(lot.unitId);
  const offerKg = Math.round(offer.units * unit.kgPerUnit * 10) / 10;
  const assessment = assessLotForDemand(lot, demand, { supplyKg: offerKg, wantedKg: demand.quantityKg });

  if (offer.contractId) {
    const contract = (await db.select().from(contracts).where(eq(contracts.id, offer.contractId)))[0];
    const match = contract ? (await db.select().from(matches).where(eq(matches.id, contract.matchId)))[0] : undefined;
    const stored = match ? scoreBreakdownSchema.safeParse(JSON.parse(match.scoreBreakdown)) : null;
    if (stored?.success) return matchWhy(stored.data, assessment);
  }

  const commodity = getCommodityById(demand.commodityId);
  const { breakdown } = scoreLotForDemand({
    lot: { ...lot, remainingKg: offerKg },
    demand: { ...demand, remainingKg: demand.quantityKg },
    clockType: commodity.clockType,
    clock: commodity.clock,
    distanceKm: haversineKm(resolvePoint(lot.gpsLat, lot.gpsLng, lot.regionCode), resolvePoint(demand.gpsLat, demand.gpsLng, demand.regionCode)),
    stats: await farmerStats(lot.farmerId),
  });
  return matchWhy(breakdown, assessment);
}
