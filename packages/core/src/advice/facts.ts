import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { lots, offers, type Demand, type Lot } from '../db/schema';
import { adviseOffer } from '../domain/aiAssist';
import { getDemand, listDemandsByBuyer } from '../domain/demands';
import { notFound } from '../domain/errors';
import { getLot, listLotsByFarmer } from '../domain/lots';
import { getOffer } from '../domain/offers';
import { usualSeason } from '../domain/outlook';
import { estimatePrice } from '../domain/priceIntel';
import { getCommodityByCode, getCommodityById, getRegion, getUnitById } from '../domain/registries';
import type { AdviceAudience, AdviceFacts } from './engine';

/**
 * Facts gatherers: the only part of the advice engine that reads the database. Each returns facts for the engine;
 * none writes anything. A fact it cannot know is left out (never guessed), so a rule that needs it stays silent.
 */

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/** The usual season is computed only for the crops the catalogue has season rules for; the rules also name them.
 * Maize only: the forecasting research found no stable yam season, and its records mix units and varieties. */
const SEASON_CROPS = new Set(['MAIZE']);
/** A day as a person would say it ("9 Dec", or "31 Oct 2025" when it is not this year): advice is read aloud. */
const spokenDay = (ms: number, now: number) =>
  new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(new Date(ms).getUTCFullYear() === new Date(now).getUTCFullYear() ? {} : { year: 'numeric' }), timeZone: 'UTC' });

const empty = (now: number, audience: AdviceAudience): AdviceFacts => ({ now, audience, values: {}, params: {}, money: {}, nameKeys: {}, basis: null, subject: {} });

/** Lots on the market now in one place (or everywhere): how many farmers and how many kilograms. */
async function openSupply(commodityId: string, regionCode: string | null, now: number): Promise<{ sellers: number; listedKg: number }> {
  const rows = (await db
    .select()
    .from(lots)
    .where(and(eq(lots.commodityId, commodityId), inArray(lots.status, ['registered', 'matched']), ...(regionCode ? [eq(lots.regionCode, regionCode)] : []))))
    .filter((l) => l.remainingKg > 0 && (l.expiresAt === null || l.expiresAt > now));
  return { sellers: new Set(rows.map((l) => l.farmerId)).size, listedKg: Math.round(rows.reduce((s, l) => s + l.remainingKg, 0)) };
}

/** What is known about a crop in a place: its clock, its recent prices, its usual season, and what is listed. */
export async function cropAdviceFacts(commodityCode: string, regionCode: string | null = null, opts: { now?: number; audience?: AdviceAudience } = {}): Promise<AdviceFacts> {
  const now = opts.now ?? Date.now();
  const commodity = getCommodityByCode(commodityCode.toUpperCase());
  const region = regionCode ? getRegion(regionCode) : null;
  const facts = empty(now, opts.audience ?? 'public');
  facts.subject.commodityCode = commodity.code;
  facts.values['crop.present'] = true;
  facts.values['crop.code'] = commodity.code;
  facts.values['crop.clockType'] = commodity.clockType;
  facts.values['month'] = new Date(now).getUTCMonth() + 1;
  // No lot and no request until a gatherer adds one: a rule that works on the crop alone says so with `lot.present` false.
  facts.values['lot.present'] = false;
  facts.values['demand.present'] = false;
  facts.nameKeys['crop'] = commodity.nameKey;
  if (region) facts.nameKeys['place'] = region.nameKey;

  const estimate = await estimatePrice(commodity.id, { regionCode, now });
  facts.values['price.present'] = estimate !== null;
  if (estimate) {
    const ageDays = Math.max(0, Math.floor((now - estimate.newestAt) / DAY));
    facts.values['price.confidence'] = estimate.confidence;
    facts.values['price.count'] = estimate.count;
    facts.values['price.ageDays'] = ageDays;
    facts.money['low'] = estimate.lowPerKg;
    facts.money['high'] = estimate.highPerKg;
    facts.params['count'] = estimate.count;
    facts.params['priceDate'] = spokenDay(estimate.newestAt, now);
    facts.basis = { kind: 'f2m-estimate', confidence: estimate.confidence, count: estimate.count, newestAt: estimate.newestAt, scope: estimate.scope, unit: 'kg', sources: estimate.basis };
  }

  facts.values['season.present'] = false;
  if (SEASON_CROPS.has(commodity.code)) {
    const season = await usualSeason(commodity.code, regionCode);
    if (season) {
      facts.values['season.present'] = true;
      facts.values['season.years'] = season.years;
      facts.params['lowMonth'] = season.lowMonth;
      facts.params['highMonth'] = season.highMonth;
      facts.params['years'] = season.years;
      facts.basis = { ...(facts.basis ?? {}), season: { kind: 'official-history', years: season.years, newestAt: season.newestAt } };
    }
  }

  const supply = await openSupply(commodity.id, regionCode, now);
  facts.values['market.sellers'] = supply.sellers;
  facts.values['market.listedKg'] = supply.listedKg;
  facts.params['sellers'] = supply.sellers;
  facts.params['listedKg'] = supply.listedKg;
  return facts;
}

async function addLot(facts: AdviceFacts, lot: Lot): Promise<void> {
  const now = facts.now;
  const offerCount = Number((await db.select({ n: sql<number>`count(*)::int` }).from(offers).where(eq(offers.lotId, lot.id)))[0]?.n ?? 0);
  facts.subject.lotId = lot.id;
  facts.values['lot.present'] = true;
  facts.values['lot.ageDays'] = Math.max(0, Math.floor((now - lot.createdAt) / DAY));
  facts.values['lot.ageHours'] = Math.max(0, Math.floor((now - lot.createdAt) / HOUR));
  facts.values['lot.remainingKg'] = lot.remainingKg;
  facts.values['lot.qualityDeclared'] = lot.qualityDeclared;
  facts.values['lot.offerCount'] = offerCount;
  if (lot.expiresAt !== null) facts.values['lot.hoursToExpiry'] = Math.floor((lot.expiresAt - now) / HOUR);
  facts.params['listedOn'] = spokenDay(lot.createdAt, now);
}

async function lotFacts(lot: Lot, now: number): Promise<AdviceFacts> {
  const facts = await cropAdviceFacts(getCommodityById(lot.commodityId).code, lot.regionCode, { now, audience: 'farmer' });
  await addLot(facts, lot);
  return facts;
}

/** A lot's own facts and its crop's. */
export async function lotAdviceFacts(lotId: string, now = Date.now()): Promise<AdviceFacts> {
  return lotFacts(await getLot(lotId), now);
}

/** Facts for each of a farmer's lots still on the market. */
export async function farmerAdviceFacts(farmerId: string, now = Date.now()): Promise<AdviceFacts[]> {
  const mine = (await listLotsByFarmer(farmerId)).filter((l) => (l.status === 'registered' || l.status === 'matched') && l.remainingKg > 0 && (l.expiresAt === null || l.expiresAt > now));
  return Promise.all(mine.map((l) => lotFacts(l, now)));
}

/** A buyer's request: the crop in the place they want it, and what is listed there against what they asked for. */
export async function demandAdviceFacts(demandId: string, now = Date.now()): Promise<AdviceFacts> {
  return demandFacts(await getDemand(demandId), now);
}

async function demandFacts(demand: Demand, now: number): Promise<AdviceFacts> {
  const commodity = getCommodityById(demand.commodityId);
  const facts = await cropAdviceFacts(commodity.code, demand.regionCode, { now, audience: 'buyer' });
  const listed = Number(facts.values['market.listedKg'] ?? 0);
  facts.subject.demandId = demand.id;
  facts.values['demand.present'] = true;
  facts.values['demand.remainingKg'] = demand.remainingKg;
  facts.values['market.shortKg'] = Math.max(0, Math.round(demand.remainingKg - listed));
  return facts;
}

/** Facts for each of a buyer's open requests. */
export async function buyerAdviceFacts(buyerId: string, now = Date.now()): Promise<AdviceFacts[]> {
  const open = (await listDemandsByBuyer(buyerId)).filter((d) => d.origin === 'request' && (d.status === 'open' || d.status === 'partially_matched') && d.remainingKg > 0 && d.windowEnd > now);
  return Promise.all(open.map((d) => demandFacts(d, now)));
}

/**
 * Where an offer sits against recent prices, from `adviseOffer` (arithmetic over the price history). The facts
 * carry a position and a range, never a verdict.
 */
export async function offerAdviceFacts(offerId: string, party: 'buyer' | 'farmer', now = Date.now()): Promise<AdviceFacts> {
  const offer = await getOffer(offerId);
  const lot = await getLot(offer.lotId);
  if (!lot) throw notFound('lot');
  const advice = await adviseOffer(offer.id, party);
  const facts = await cropAdviceFacts(getCommodityById(lot.commodityId).code, lot.regionCode, { now, audience: party });
  facts.subject.offerId = offer.id;
  facts.onlyRules = ['offer.context'];
  facts.subject.lotId = lot.id;
  facts.values['offer.position'] = advice.position;
  facts.nameKeys['unit'] = getUnitById(lot.unitId).nameKey;
  facts.nameKeys['position'] = `advice.position.${advice.position === 'unknown' ? 'inside' : advice.position}`;
  if (advice.range) {
    facts.money['low'] = advice.range.low;
    facts.money['high'] = advice.range.high;
  }
  return facts;
}
