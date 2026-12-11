import { and, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../db/client';
import { demands, lots, matches, offers, type Contract, type Demand, type Lot, type Match, type Unit } from '../db/schema';
import { t } from '../i18n';
import { demandPriceTerms, getDemand } from './demands';
import { getFarmerById } from './farmers';
import { haversineKm, resolvePoint } from './geo';
import { clockCompatible, farmerStats, gradeAccepted, scoreLotForDemand } from './matching';
import { getCommodityById, getUnitById } from './registries';
import { formatGhs, type ClockConfig, type PriceTerms, type ScoreBreakdown } from './types';

/**
 * Matching that says what it knows and what it does not (docs/VISION.md section 6.2).
 *
 * This file only reads and labels. It never bids, holds, offers or contracts anything, and the
 * engine's bidding in matching.ts does not call it: who is asked, and in what order, is unchanged.
 * Wording stays neutral (VISION section 17): it states numbers and gaps, never "good" or "bad",
 * and never tells anyone to sell, hold, accept or counter.
 */

// ── Named judgment constants (tune from real use; nothing here is measured) ─────────────────────

/**
 * JUDGMENT: a farmer asking more than this share above the buyer's stated maximum for the grade is
 * left out of the candidate list. Up to it, the match stays and carries a price gap.
 */
export const MAX_PRICE_GAP_PCT = 35;
/** JUDGMENT: added to the score of a candidate whose asking price is within the buyer's maximum. */
export const PRICE_WITHIN_BONUS = 0.04;
/** JUDGMENT: taken off the score for every percentage point the asking price is above the maximum. */
export const PRICE_GAP_PENALTY_PER_PCT = 0.004;
/** JUDGMENT: the most a price gap can take off (what 35 points above costs). */
export const PRICE_GAP_PENALTY_CAP = 0.14;
/** Two rank scores closer than this are equal, so an exact match can break the tie. */
const RANK_EPSILON = 1e-9;

// ── Shapes ─────────────────────────────────────────────────────────────────────────────────────

export type GapKind = 'price' | 'quantity' | 'grade' | 'distance' | 'readyDate' | 'unit';
export type MissingKind = 'askingPrice' | 'maxPrice' | 'quality' | 'readyDate' | 'location' | 'unitWeight';
/** Why a lot is not a candidate at all (the hard filters, plus a price gap too wide to show). */
export type ExcludedReason = 'crop' | 'expired' | 'status' | 'noStock' | 'grade' | 'window' | 'priceFar';

export interface Gap {
  kind: GapKind;
  /** The English catalogue key the sentence came from (match.gap.*). */
  key: string;
  sentence: string;
  /** The figures behind the sentence: pesewas for prices, kilograms, kilometres, whole days, percent. */
  numbers: Record<string, number>;
}

export interface MissingInfo {
  kind: MissingKind;
  /** The English catalogue key (match.missing.*), so a screen can show or translate it. */
  key: string;
  sentence: string;
}

export interface MatchAssessment {
  fit: 'exact' | 'partial';
  gaps: Gap[];
  missing: MissingInfo[];
  /** Null when the lot is a candidate; otherwise the first hard filter it fails. */
  excluded: ExcludedReason | null;
  /** One English line: the farmer's price expectation, the buyer's maximum, the gap, the quantity. */
  explain: string;
  /** Pesewas per kg the farmer asks, and the most the request allows for this lot's grade; null when not stated. */
  askingPerKg: number | null;
  maxPerKg: number | null;
  /** Percent the ask is above the maximum (one decimal); null unless it is above. */
  priceGapPct: number | null;
  /** True only when both prices are known and the ask is at or under the maximum. */
  priceWithin: boolean;
}

/** The part of a match a screen shows. Every field is additive to what the match already carried. */
export interface MatchFitView {
  fit: 'exact' | 'partial';
  gaps: Array<Pick<Gap, 'kind' | 'sentence' | 'numbers'>>;
  missing: Array<Pick<MissingInfo, 'kind' | 'sentence'>>;
  explain: string;
}

export interface AssessInput {
  lot: Pick<
    Lot,
    | 'commodityId'
    | 'status'
    | 'remainingKg'
    | 'declaredBand'
    | 'qualityDeclared'
    | 'readyDate'
    | 'askingPricePerKg'
    | 'askingPricePerUnit'
    | 'gpsLat'
    | 'gpsLng'
    | 'community'
    | 'expiresAt'
  >;
  demand: Pick<Demand, 'commodityId' | 'minBand' | 'windowStart' | 'windowEnd' | 'remainingKg'>;
  terms: PriceTerms;
  unit: Pick<Unit, 'isInformal' | 'kgPerUnit'> & { name?: string };
  /** Kilograms the lot can supply here (default: what it has left). */
  supplyKg?: number;
  /** Kilograms the buyer wants (default: what the request still needs). */
  wantedKg?: number;
  distanceKm?: number | null;
  /** The crop's clock; with it, a ready date outside the request's window is a hard filter. */
  clock?: ClockConfig;
  now?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const SELLABLE = ['registered', 'matched'];

const round1 = (n: number) => Math.round(n * 10) / 10;

function gap(kind: GapKind, params: Record<string, string | number>, numbers: Record<string, number>): Gap {
  const key = `match.gap.${kind}`;
  return { kind, key, sentence: t('en', key, params), numbers };
}

function absent(kind: MissingKind, params: Record<string, string | number> = {}): MissingInfo {
  const key = `match.missing.${kind}`;
  return { kind, key, sentence: t('en', key, params) };
}

/** The farmer's asking price per kg in pesewas, from the per-kg figure or the per-unit one; null when none was given. */
function askingPerKgOf(lot: AssessInput['lot'], unit: AssessInput['unit']): number | null {
  if (lot.askingPricePerKg !== null && lot.askingPricePerKg > 0) return lot.askingPricePerKg;
  if (lot.askingPricePerUnit !== null && lot.askingPricePerUnit > 0 && unit.kgPerUnit > 0) {
    return Math.round(lot.askingPricePerUnit / unit.kgPerUnit);
  }
  return null;
}

/**
 * The most the request allows per kg for this lot: the buyer's price for the grade the farmer declared,
 * or for the lowest grade taken when the farmer was not asked about quality. Null when the request
 * states no price for it.
 */
function maxPerKgOf(lot: AssessInput['lot'], demand: AssessInput['demand'], terms: PriceTerms): number | null {
  const band = lot.qualityDeclared ? lot.declaredBand : demand.minBand;
  const price = (terms as Record<string, number | undefined>)[band] ?? (terms as Record<string, number | undefined>)[demand.minBand];
  return price !== undefined && price > 0 ? price : null;
}

/**
 * Pure: how well one lot fits one request, what is off, and what nobody has said yet.
 *
 * Price: only a farmer asking MORE than the buyer's maximum is a gap (with the percent above it). Asking
 * the same or less is within range and not a gap. No asking price, or no price in the request, is
 * missing information, not a gap. Quantity: a lot with fewer kilograms than wanted is a gap saying how
 * many are short; a bigger lot is fine. Grade below the lowest the buyer takes is a gap (and a hard
 * filter); a lot never asked about quality is missing information, not a gap. A distance beyond the
 * crop's decay reach and a ready date after the needed-by date are gaps; an informal unit with no
 * usable weight is a gap too, and quantity is then not judged.
 */
export function assessMatch(input: AssessInput): MatchAssessment {
  const { lot, demand, terms, unit } = input;
  const now = input.now ?? Date.now();
  const gaps: Gap[] = [];
  const missing: MissingInfo[] = [];

  const unitName = unit.name ?? 'unit';
  const weightKnown = unit.kgPerUnit > 0 && Number.isFinite(unit.kgPerUnit);
  if (unit.isInformal && !weightKnown) gaps.push(gap('unit', { unit: unitName }, {}));
  if (unit.isInformal) missing.push(absent('unitWeight', { unit: unitName }));

  const askingPerKg = askingPerKgOf(lot, unit);
  const maxPerKg = maxPerKgOf(lot, demand, terms);
  let priceGapPct: number | null = null;
  let priceWithin = false;
  if (askingPerKg === null) missing.push(absent('askingPrice'));
  if (maxPerKg === null) missing.push(absent('maxPrice'));
  if (askingPerKg !== null && maxPerKg !== null) {
    if (askingPerKg > maxPerKg) {
      priceGapPct = round1(((askingPerKg - maxPerKg) / maxPerKg) * 100);
      gaps.push(
        gap(
          'price',
          { ask: formatGhs(askingPerKg), max: formatGhs(maxPerKg), pct: Math.max(1, Math.round(priceGapPct)) },
          { askingPerKg, maxPerKg, pct: priceGapPct },
        ),
      );
    } else {
      priceWithin = true;
    }
  }

  const supplyKg = input.supplyKg ?? lot.remainingKg;
  const wantedKg = input.wantedKg ?? demand.remainingKg;
  let quantityGap: Gap | null = null;
  if (weightKnown && wantedKg > 0 && supplyKg < wantedKg - 1e-9) {
    const shortKg = round1(wantedKg - supplyKg);
    quantityGap = gap('quantity', { have: round1(supplyKg), want: round1(wantedKg), short: shortKg }, { supplyKg: round1(supplyKg), wantedKg: round1(wantedKg), shortKg });
    gaps.push(quantityGap);
  }

  const gradeOk = gradeAccepted(lot, demand);
  if (!gradeOk) gaps.push(gap('grade', { have: lot.declaredBand, min: demand.minBand }, {}));
  if (!lot.qualityDeclared) missing.push(absent('quality'));

  if (!Number.isFinite(lot.readyDate)) {
    missing.push(absent('readyDate'));
  } else if (lot.readyDate > demand.windowEnd) {
    const days = Math.max(1, Math.ceil((lot.readyDate - demand.windowEnd) / DAY_MS));
    gaps.push(gap('readyDate', { days }, { days }));
  }

  if (lot.gpsLat === null && lot.gpsLng === null && !lot.community) missing.push(absent('location'));
  if (input.distanceKm !== undefined && input.distanceKm !== null && input.clock && input.distanceKm > input.clock.distanceDecayKm) {
    gaps.push(
      gap('distance', { km: Math.round(input.distanceKm), reach: input.clock.distanceDecayKm }, { distanceKm: Math.round(input.distanceKm), reachKm: input.clock.distanceDecayKm }),
    );
  }

  let excluded: ExcludedReason | null = null;
  if (lot.commodityId !== demand.commodityId) excluded = 'crop';
  else if (lot.expiresAt !== null && lot.expiresAt <= now) excluded = 'expired';
  else if (!SELLABLE.includes(lot.status)) excluded = 'status';
  else if (lot.remainingKg <= 0) excluded = 'noStock';
  else if (!gradeOk) excluded = 'grade';
  else if (input.clock && !clockCompatible(lot, demand, input.clock)) excluded = 'window';
  else if (priceGapPct !== null && priceGapPct > MAX_PRICE_GAP_PCT) excluded = 'priceFar';

  const lines: string[] = [];
  if (askingPerKg !== null && maxPerKg !== null) {
    const p = { ask: formatGhs(askingPerKg), max: formatGhs(maxPerKg), pct: Math.max(1, Math.round(priceGapPct ?? 0)) };
    lines.push(t('en', priceGapPct === null ? 'match.explain.priceWithin' : 'match.explain.priceApart', p));
  } else if (askingPerKg !== null) {
    lines.push(t('en', 'match.explain.priceNoMax', { ask: formatGhs(askingPerKg) }));
  } else if (maxPerKg !== null) {
    lines.push(t('en', 'match.explain.priceNoAsk', { max: formatGhs(maxPerKg) }));
  } else {
    lines.push(t('en', 'match.explain.priceNeither'));
  }
  if (quantityGap) lines.push(quantityGap.sentence);
  else if (weightKnown && wantedKg > 0) lines.push(t('en', 'match.explain.quantityFits'));
  for (const g of gaps) if (g.kind !== 'price' && g.kind !== 'quantity') lines.push(g.sentence);

  return {
    fit: gaps.length === 0 ? 'exact' : 'partial',
    gaps,
    missing,
    excluded,
    explain: lines.join(' '),
    askingPerKg,
    maxPerKg,
    priceGapPct,
    priceWithin,
  };
}

/** What a screen shows of an assessment (no internal reason, no catalogue keys on gaps). */
export function fitView(a: MatchAssessment): MatchFitView {
  return {
    fit: a.fit,
    gaps: a.gaps.map(({ kind, sentence, numbers }) => ({ kind, sentence, numbers })),
    missing: a.missing.map(({ kind, sentence }) => ({ kind, sentence })),
    explain: a.explain,
  };
}

// ── Ranking ────────────────────────────────────────────────────────────────────────────────────

/**
 * The score, nudged by price: a modest bonus when the ask is within the buyer's maximum, a penalty that
 * grows with how far above it is. Unknown prices change nothing. The score still decides the order.
 */
export function rankScore(score: number, a: Pick<MatchAssessment, 'priceGapPct' | 'priceWithin'>): number {
  if (a.priceGapPct !== null) return score - Math.min(PRICE_GAP_PENALTY_CAP, a.priceGapPct * PRICE_GAP_PENALTY_PER_PCT);
  return a.priceWithin ? score + PRICE_WITHIN_BONUS : score;
}

/** Sort order: higher rank score first; at an equal rank score an exact match goes before a partial one. */
export function compareRanked(a: { rank: number; fit: 'exact' | 'partial' }, b: { rank: number; fit: 'exact' | 'partial' }): number {
  if (Math.abs(a.rank - b.rank) > RANK_EPSILON) return b.rank - a.rank;
  if (a.fit !== b.fit) return a.fit === 'exact' ? -1 : 1;
  return 0;
}

// ── Reading the database (read-only) ──────────────────────────────────────────────────────────

/** Assess a lot against a request using the crop, the unit and the distance between them. */
export function assessLotForDemand(lot: Lot, demand: Demand, over: { supplyKg?: number; wantedKg?: number; now?: number } = {}): MatchAssessment {
  const commodity = getCommodityById(demand.commodityId);
  const unit = getUnitById(lot.unitId);
  const distanceKm = haversineKm(resolvePoint(lot.gpsLat, lot.gpsLng, lot.regionCode), resolvePoint(demand.gpsLat, demand.gpsLng, demand.regionCode));
  return assessMatch({
    lot,
    demand,
    terms: demandPriceTerms(demand),
    unit: { isInformal: unit.isInformal, kgPerUnit: unit.kgPerUnit, name: t('en', unit.nameKey) },
    distanceKm,
    clock: commodity.clock,
    ...over,
  });
}

export type MatchWithFit = Match & { breakdown: ScoreBreakdown; rankScore: number } & MatchFitView;

/**
 * A request's matches with fit, gaps and what is missing, in the order the screen should show: rank score
 * (the score nudged by price), exact before partial at a tie. Nothing is dropped, however wide the gap:
 * these matches already exist. Kilograms are compared as the match's allocation against the whole request.
 */
export async function listMatchesWithFit(demandId: string): Promise<Array<MatchWithFit & { assessment: MatchAssessment }>> {
  const demand = await getDemand(demandId);
  const rows = await db.select().from(matches).where(eq(matches.demandId, demandId));
  const lotIds = [...new Set(rows.map((m) => m.lotId))];
  const lotById = new Map((lotIds.length ? await db.select().from(lots).where(inArray(lots.id, lotIds)) : []).map((l) => [l.id, l]));
  const out: Array<MatchWithFit & { assessment: MatchAssessment }> = [];
  for (const m of rows) {
    const lot = lotById.get(m.lotId);
    const base = { ...m, breakdown: JSON.parse(m.scoreBreakdown) as ScoreBreakdown };
    if (!lot) continue;
    const assessment = assessLotForDemand(lot, demand, { supplyKg: m.allocatedKg, wantedKg: demand.quantityKg });
    out.push({ ...base, rankScore: rankScore(m.score, assessment), ...fitView(assessment), assessment });
  }
  return out.sort((a, b) => compareRanked({ rank: a.rankScore, fit: a.fit }, { rank: b.rankScore, fit: b.fit }));
}

/**
 * The same labels for an order that already exists, from its listing and its request: this order's
 * kilograms against the whole request. Null when either record is gone.
 */
export async function fitForContract(contract: Pick<Contract, 'lotId' | 'demandId' | 'quantityKg'>): Promise<MatchFitView | null> {
  const lot = (await db.select().from(lots).where(eq(lots.id, contract.lotId)))[0];
  const demand = (await db.select().from(demands).where(eq(demands.id, contract.demandId)))[0];
  return fitForContractFrom(contract, lot, demand);
}

/** fitForContract, from the order's listing and request already read (either may be gone). */
export function fitForContractFrom(contract: Pick<Contract, 'quantityKg'>, lot: Lot | undefined, demand: Demand | undefined): MatchFitView | null {
  if (!lot || !demand) return null;
  return fitView(assessLotForDemand(lot, demand, { supplyKg: contract.quantityKg, wantedKg: demand.quantityKg }));
}

export interface Candidate extends MatchFitView {
  lotId: string;
  lotCode: string;
  farmerName: string | null;
  regionCode: string;
  community: string | null;
  remainingKg: number;
  declaredBand: string;
  qualityDeclared: boolean;
  /** Pesewas per kg the farmer asks, or null when no price was given. */
  askingPricePerKg: number | null;
  /** Pesewas per kg the request allows for this lot's grade, or null when it states none. */
  maxPricePerKg: number | null;
  distanceKm: number;
  score: number;
  rankScore: number;
  /** A bid or match for this lot and this request already exists. */
  alreadyAsked: boolean;
}

/**
 * Lots that could supply an open request, best first, each labelled exact or partial with its gaps and
 * what is missing. Read-only: it asks no farmer and bids on nothing. The same hard filters as the
 * engine's own pass (crop, sellable status, stock, grade floor, delivery window) plus a lapsed listing
 * and a price more than MAX_PRICE_GAP_PCT above the buyer's maximum.
 */
export async function listCandidatesForDemand(demandId: string, now = Date.now()): Promise<Candidate[]> {
  const demand = await getDemand(demandId);
  if ((demand.status !== 'open' && demand.status !== 'partially_matched') || demand.remainingKg <= 0) return [];
  const commodity = getCommodityById(demand.commodityId);
  // Only listings on the market now: not every lot of this crop ever listed.
  const rows = await db
    .select()
    .from(lots)
    .where(and(eq(lots.commodityId, demand.commodityId), inArray(lots.status, ['registered', 'matched']), gt(lots.remainingKg, 0)));
  // One farmer often has several listings: read each farmer's name and record once.
  const farmerName = new Map<string, Promise<string | null>>();
  const farmerRecord = new Map<string, ReturnType<typeof farmerStats>>();
  const nameOf = (id: string) => farmerName.get(id) ?? farmerName.set(id, getFarmerById(id).then((f) => f?.name ?? null)).get(id)!;
  const statsOf = (id: string) => farmerRecord.get(id) ?? farmerRecord.set(id, farmerStats(id)).get(id)!;
  const asked = new Set<string>();
  for (const o of await db.select({ lotId: offers.lotId }).from(offers).where(eq(offers.demandId, demandId))) asked.add(o.lotId);
  for (const m of await db.select({ lotId: matches.lotId }).from(matches).where(eq(matches.demandId, demandId))) asked.add(m.lotId);

  const out: Array<Candidate & { fit: 'exact' | 'partial' }> = [];
  for (const lot of rows) {
    if (!['registered', 'matched'].includes(lot.status)) continue;
    const assessment = assessLotForDemand(lot, demand, { now });
    if (assessment.excluded) continue;
    const distanceKm = haversineKm(resolvePoint(lot.gpsLat, lot.gpsLng, lot.regionCode), resolvePoint(demand.gpsLat, demand.gpsLng, demand.regionCode));
    const { score } = scoreLotForDemand({
      lot,
      demand,
      clockType: commodity.clockType,
      clock: commodity.clock,
      distanceKm,
      stats: await statsOf(lot.farmerId),
    });
    out.push({
      lotId: lot.id,
      lotCode: lot.lotCode,
      farmerName: await nameOf(lot.farmerId),
      regionCode: lot.regionCode,
      community: lot.community,
      remainingKg: lot.remainingKg,
      declaredBand: lot.declaredBand,
      qualityDeclared: lot.qualityDeclared,
      askingPricePerKg: assessment.askingPerKg,
      maxPricePerKg: assessment.maxPerKg,
      distanceKm: Math.round(distanceKm * 10) / 10,
      score,
      rankScore: rankScore(score, assessment),
      alreadyAsked: asked.has(lot.id),
      ...fitView(assessment),
    });
  }
  return out.sort((a, b) => compareRanked({ rank: a.rankScore, fit: a.fit }, { rank: b.rankScore, fit: b.fit }));
}
