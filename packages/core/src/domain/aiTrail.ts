import { and, desc, eq } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import { contracts, demands, lots, matches, offers, voiceListings, type Contract, type Grading, type Lot, type VoiceListing } from '../db/schema';
import type { DealRole } from './deals';
import { notFound } from './errors';
import { finishedGradings, graderOf, type GraderView } from './gradingFlow';
import { matchWhy, whyForOffer, type MatchWhy } from './matchWhy';
import { estimatePrice, type Confidence } from './priceIntel';
import { practicePricesCount } from './practice';
import { getTrace, type TraceEvent } from './trace';
import { scoreBreakdownSchema } from './types';

/**
 * "AI at work" on the deal page: what F2M's machinery did on one trade, read only from what
 * was stored when it happened. Four steps at most: how the listing was made (and, for a spoken
 * listing, what the speech models heard, translated and filled in), the price check the listing
 * got, how the buyer and the listing met, and the grade.
 *
 * Each step carries one mark, said plainly: 'ai' where a model did the work, 'rules' where F2M's
 * fixed arithmetic did, 'person' where someone did it by hand. And each says who decided, because
 * every decision on a trade is a person's: the farmer confirmed the listing and set the price,
 * one side agreed to the deal, the farmer could question the grade (or an inspector set it).
 *
 * What each viewer may read follows the deal page: what the speech model heard is the farmer's
 * own words, for the farmer and staff only; the driver sees no price and is not told how the
 * produce was graded. No risk check is ever part of this.
 */

export type TrailViewer = DealRole | 'staff';
export type TrailMark = 'ai' | 'rules' | 'person';
export type TrailField = 'crop' | 'unit' | 'quantity' | 'price' | 'harvest' | 'ready' | 'grade' | 'place';

export interface TrailVoice {
  /** The language the farmer spoke in (the call's language). */
  locale: string;
  /** A recording was heard by the speech model; false when the words were typed (the demo phone, no recording). */
  recorded: boolean;
  /** Translation changed the words: the farmer did not speak English, and the English differs from what was heard. */
  translated: boolean;
  /** The listing's fields read from the call. */
  filled: TrailField[];
  /** Of those, the ones the language model added (the rest were read by F2M's rules or keyed in). */
  aiFilled: TrailField[];
  /** What was heard, and its English: the farmer and staff only. Absent for everyone else. */
  transcript?: string | null;
  translatedText?: string | null;
}

export interface TrailListing {
  mark: TrailMark;
  channel: Lot['channel'];
  at: number;
  /** A spoken listing (the call's words were heard); null for USSD, the website or a keypad call. */
  voice: TrailVoice | null;
  /** The farmer confirms every listing before it goes live. */
  decidedBy: 'farmer';
}

export interface TrailPrice {
  mark: 'rules';
  /** When the listing went live: the estimate is the one F2M's price guide gave then. Pesewas per kg. */
  at: number;
  lowPerKg: number;
  midPerKg: number;
  highPerKg: number;
  confidence: Confidence;
  /** Made-up sample figures, not market data: they never say a price is good or bad. */
  sample: boolean;
  /**
   * Made-up practice prices may count in this range (the practice server and demo mode:
   * practicePricesCount), so the page labels it "Practice", as the price board does.
   */
  practice: boolean;
  /** The farmer's asking price, per kg; null when they let buyers offer. */
  askingPerKg: number | null;
  position: 'below' | 'within' | 'above' | null;
  /** The farmer set their own price, whatever the estimate said. */
  decidedBy: 'farmer';
}

export interface TrailMatch {
  /** 'rules': F2M's match engine paired the listing with a buyer's request; 'person': the buyer picked the listing. */
  mark: 'rules' | 'person';
  /** The five factors the engine scored (rules only). The driver gets no price in it. */
  why: MatchWhy | null;
  /** Who said yes to the deal. */
  agreedBy: 'farmer' | 'buyer' | null;
  at: number;
}

export interface TrailGrade {
  /** 'ai': a named model read the photos; 'rules': the stand-in (from the photo bytes, not read); 'person': an inspector. */
  mark: TrailMark;
  at: number;
  band: string;
  attempt: number;
  grader: Pick<GraderView, 'kind' | 'model' | 'readAt' | 'reused'>;
  /** How sure the model was, 0..1; null for the stand-in and an inspector. */
  confidence: number | null;
  reasons: Array<{ criterion: string; observation: string; band: string }>;
  /** The farmer may question a model's grade; an inspector's is final; nobody decides a REJECT's refund (null). */
  decidedBy: 'farmer' | 'inspector' | null;
  /**
   * open: the farmer can still question it (until `openUntil`); accepted: they let it stand, by
   * agreeing or by letting their time run out; questioned: they disputed it, and the inspector it
   * booked has not reported yet (D-070); regraded: a model's second look, final, on an order disputed
   * before every dispute went to an inspector; final: an inspector's finding; refunded: a REJECT
   * not from a model (a stand-in's, from before it stopped rejecting), which refunded the buyer at
   * once, with nobody asked. A model's REJECT is open, then accepted or questioned; closedEarly: the goods were delivered
   * (the buyer's receipt, or the driver's arrival) before the farmer's time to question it ran out.
   */
  decision: 'open' | 'accepted' | 'questioned' | 'regraded' | 'final' | 'refunded' | 'closedEarly';
  openUntil: number | null;
}

export interface AiTrail {
  listing: TrailListing;
  price: TrailPrice | null;
  match: TrailMatch | null;
  grade: TrailGrade | null;
}

const FIELD_OF: Record<string, TrailField> = {
  commodityCode: 'crop',
  unitCode: 'unit',
  unitQty: 'quantity',
  pricePerUnit: 'price',
  harvestedDaysAgo: 'harvest',
  readyInDays: 'ready',
  declaredBand: 'grade',
  community: 'place',
};
const FIELD_ORDER: TrailField[] = ['crop', 'quantity', 'unit', 'price', 'grade', 'harvest', 'ready', 'place'];
const inOrder = (fields: Iterable<TrailField>) => {
  const set = new Set(fields);
  return FIELD_ORDER.filter((f) => set.has(f));
};

function readJson(text: string | null): Record<string, unknown> {
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** A spoken listing's record, as this viewer may read it; null when nothing was heard (a keypad call). */
function voiceStep(row: VoiceListing | undefined, viewer: TrailViewer): TrailVoice | null {
  if (!row?.transcript?.trim()) return null;
  const parsed = readJson(row.parsed);
  // A voice note after a keypad listing names the fields it heard; a spoken listing fills its draft.
  const note = parsed.voiceNote as { heard?: unknown } | undefined;
  const keys = Array.isArray(note?.heard)
    ? note.heard.filter((k): k is string => typeof k === 'string')
    : Object.keys(parsed).filter((k) => parsed[k] !== undefined && k in FIELD_OF);
  const aiKeys = Array.isArray(parsed.aiFilled) ? parsed.aiFilled.filter((k): k is string => typeof k === 'string') : [];
  const toFields = (list: string[]) => inOrder(list.map((k) => FIELD_OF[k]).filter((f): f is TrailField => f !== undefined));
  const english = row.translatedText?.trim() ?? '';
  const own = viewer === 'farmer' || viewer === 'staff';
  return {
    locale: row.locale,
    recorded: Boolean(row.audioRef),
    translated: row.locale !== 'en' && english !== '' && english !== row.transcript.trim(),
    filled: toFields(keys),
    aiFilled: toFields(aiKeys),
    ...(own ? { transcript: row.transcript, translatedText: row.translatedText } : {}),
  };
}

/** The estimate F2M's price guide gave when the listing went live, from the prices stored by then. */
async function priceStep(lot: Lot): Promise<TrailPrice | null> {
  // Just before the listing: its own asking price is recorded as a price the moment it goes live.
  const estimate = await estimatePrice(lot.commodityId, { regionCode: lot.regionCode, now: lot.createdAt - 1 });
  if (!estimate) return null;
  const ask = lot.askingPricePerKg ?? null;
  return {
    mark: 'rules',
    at: lot.createdAt,
    lowPerKg: estimate.lowPerKg,
    midPerKg: estimate.pricePerKg,
    highPerKg: estimate.highPerKg,
    confidence: estimate.confidence,
    sample: estimate.confidence === 'reference',
    practice: practicePricesCount(),
    askingPerKg: ask,
    position: ask === null ? null : ask < estimate.lowPerKg ? 'below' : ask > estimate.highPerKg ? 'above' : 'within',
    decidedBy: 'farmer',
  };
}

async function matchStep(contract: Contract, viewer: TrailViewer, trace: TraceEvent[]): Promise<TrailMatch> {
  const accepted = trace.find((e) => e.type === 'CONTRACT_ACCEPTED' && e.payload?.contractId === contract.id);
  const agreedBy = accepted?.actorType === 'farmer' || accepted?.actorType === 'buyer' ? accepted.actorType : null;
  const at = contract.acceptedAt ?? contract.createdAt;
  const thread = (await db.select().from(offers).where(eq(offers.contractId, contract.id)))[0];

  let why: MatchWhy | null = null;
  if (thread?.demandId) {
    why = await whyForOffer(thread.id);
  } else if (!thread) {
    // An order the engine offered before offer threads existed: its request and its stored breakdown.
    const demand = (await db.select().from(demands).where(eq(demands.id, contract.demandId)))[0];
    const match = demand?.origin === 'request' ? (await db.select().from(matches).where(eq(matches.id, contract.matchId)))[0] : undefined;
    const stored = match ? scoreBreakdownSchema.safeParse(readJson(match.scoreBreakdown)) : null;
    if (stored?.success) why = matchWhy(stored.data);
  }
  if (!why) return { mark: 'person', why: null, agreedBy, at };
  // The driver sees no prices anywhere on the deal.
  if (viewer === 'driver') why = { ...why, price: { askingPerKg: null, maxPerKg: null, gapPct: null, within: false } };
  return { mark: 'rules', why, agreedBy, at };
}

function gradeStep(contract: Contract, grading: Grading | undefined, gradings: Grading[], trace: TraceEvent[]): TrailGrade | null {
  const grader = grading ? graderOf(grading) : null;
  if (!grading || !grader || grading.gradeBand === null) return null;
  const standin = grader.kind === 'standin';
  const inspector = grader.kind === 'inspector';
  const reasons = standin ? [] : (() => {
    try {
      const list: unknown = JSON.parse(grading.reasons ?? '[]');
      return Array.isArray(list)
        ? list
            .filter((r): r is { criterion: string; observation: string; bandForCriterion: string } => typeof r?.criterion === 'string' && typeof r?.observation === 'string')
            .map((r) => ({ criterion: r.criterion, observation: r.observation, band: String(r.bandForCriterion ?? '') }))
        : [];
    } catch {
      return [];
    }
  })();

  const window = contract.gradedAt ? contract.gradedAt + config.DISPUTE_WINDOW_MINUTES * 60_000 : null;
  // Delivered inside the window other than by the farmer's own "agree" (which hands a sale with no
  // driver to the buyer at once: gradingFlow.ts agreeGrading): the delivery closed it, not the farmer.
  const delivered = trace.find((e) => e.type === 'DELIVERED' && e.payload?.contractId === contract.id);
  const closedEarly =
    window !== null && contract.deliveredAt !== null && contract.deliveredAt < window && delivered?.payload?.via !== 'no_transport';
  let decision: TrailGrade['decision'];
  if (inspector) decision = 'final';
  else if (contract.state === 'DISPUTED' || grading.status === 'disputed') decision = 'questioned';
  else if (gradings.length > 1) decision = 'regraded';
  // A model's REJECT waits through the farmer's window (the owner's rule, 2027-01-01): open until it
  // closes, then "let it stand" (no inspector asked, or they accepted it). Any other REJECT refunded at once.
  else if (grading.gradeBand === 'REJECT' && grader.kind !== 'ai') decision = 'refunded';
  else if (contract.state === 'GRADED' && window !== null && Date.now() < window) decision = 'open';
  else if (grading.gradeBand === 'REJECT') decision = 'accepted';
  else if (closedEarly) decision = 'closedEarly';
  else decision = 'accepted';

  return {
    mark: grader.kind === 'ai' ? 'ai' : inspector ? 'person' : 'rules',
    at: grading.createdAt,
    band: grading.gradeBand,
    attempt: grading.attempt,
    grader: { kind: grader.kind, model: grader.model, readAt: grader.readAt, reused: grader.reused },
    confidence: standin || inspector ? null : grading.confidence,
    reasons,
    decidedBy: inspector ? 'inspector' : decision === 'refunded' ? null : 'farmer',
    decision,
    openUntil: decision === 'open' ? window : null,
  };
}

/** The trail for one deal, as this viewer may read it. The caller has checked the viewer is a party (or staff). */
export async function aiTrail(contractId: string, viewer: TrailViewer): Promise<AiTrail> {
  const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!contract) throw notFound('deal');
  const lot = (await db.select().from(lots).where(eq(lots.id, contract.lotId)))[0]!;
  const voiceRow = (await db.select().from(voiceListings).where(and(eq(voiceListings.lotId, lot.id))).orderBy(desc(voiceListings.createdAt)).limit(1))[0];
  const voice = voiceStep(voiceRow, viewer);
  const machine = voice !== null && (voice.recorded || voice.translated || voice.aiFilled.length > 0);

  const gradings = await finishedGradings(contract.id);
  const trace = await getTrace(contract.lotId);
  return {
    listing: {
      // Words typed on the demo phone and read by the rules alone are the rules' work, not a model's.
      mark: voice === null ? 'person' : machine ? 'ai' : 'rules',
      channel: lot.channel,
      at: lot.createdAt,
      voice,
      decidedBy: 'farmer',
    },
    price: viewer === 'driver' ? null : await priceStep(lot),
    match: await matchStep(contract, viewer, trace),
    grade: viewer === 'driver' ? null : gradeStep(contract, gradings[0], gradings, trace),
  };
}
