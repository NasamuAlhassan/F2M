// Thin fetch client. All calls ride the Vite proxy to the Fastify API.
import { accessToken } from './lib/session';
import type { Grader, PublicGrader } from './lib/grader';

export interface PriceTerms {
  A: number;
  B: number;
  C: number;
  REJECT: number;
}

export interface Registries {
  commodities: Array<{
    id: string;
    code: string;
    name: string;
    category: string;
    clockType: 'storable' | 'perishable';
    clock: { offerTtlMinutes: number; maxWindowDays: number; allowsForward: boolean };
    units: Array<{ id: string; code: string; name: string; kgPerUnit: number; isInformal: boolean }>;
  }>;
  regions: Array<{ code: string; name: string }>;
  vehicleClasses: Array<{ code: string; name: string; capacityKg: number; baseFee: number; perKmRate: number }>;
}

export interface Demand {
  id: string;
  commodityId: string;
  quantityKg: number;
  remainingKg: number;
  minBand: string;
  priceTerms: PriceTerms;
  windowStart: number;
  windowEnd: number;
  regionCode: string;
  status: string;
  createdAt: number;
  /** Set when this is one combined order from several farmers: the least the buyer will take, in kg. */
  combinedMinKg?: number | null;
  combinedReadyAt?: number | null;
  combinedConfirmedAt?: number | null;
}

/* ── Farmer groups and combined orders (docs/specs/groups.md) ── */

export type GroupKind = 'cooperative' | 'farmer_group' | 'association' | 'agent';

export interface GroupTag {
  id: string;
  name: string;
  kind: GroupKind;
  verified: boolean;
}

export interface CombinedPart {
  offerId: string;
  status: 'asked' | 'agreed' | 'ordered';
  farmerName: string;
  regionName: string;
  community: string | null;
  group: GroupTag | null;
  units: number;
  unitName: string;
  kg: number;
  pricePerUnit: number;
  total: number;
  grade: string;
  qualityDeclared: boolean;
  readyDate: number;
  expiresAt: number | null;
  contractId: string | null;
  contractState: string | null;
}

export interface CombinedProposal {
  demandId: string;
  quantityKg: number;
  minKg: number;
  agreedKg: number;
  askedKg: number;
  complete: boolean;
  confirmedAt: number | null;
  total: number;
  platformFee: number;
  buyerPays: number;
  parts: CombinedPart[];
}

export interface GroupSummary extends GroupTag {
  regionName: string;
  community: string | null;
  representative: { name: string; phone: string };
  role: 'representative' | 'member';
  status: 'invited' | 'active';
}

export interface GroupMember {
  memberId: string;
  /** Null until the farmer says yes: before that only the number that was typed is shown. */
  farmerId: string | null;
  name: string | null;
  phone: string;
  status: 'invited' | 'active';
  joinedAt: number | null;
}

export interface GroupPart {
  offerId: string;
  demandId: string;
  farmerName: string;
  buyerName: string;
  commodityCode: string;
  units: number;
  unitName: string;
  kg: number;
  pricePerUnit: number;
  total: number;
  status: 'asked' | 'agreed' | 'ordered' | 'rejected' | 'withdrawn' | 'expired';
  contractId: string | null;
  contractState: string | null;
  /** Pesewas that have reached the farmer for this part. */
  paidOut: number;
}

export interface GroupView {
  group: GroupSummary;
  members: GroupMember[];
  parts: GroupPart[];
}

export interface GroupRequest {
  demandId: string;
  buyerName: string;
  commodityCode: string;
  commodityName: string;
  quantityKg: number;
  remainingKg: number;
  minKg: number;
  pricePerKg: number;
  windowEnd: number;
  listings: Array<{
    lotId: string;
    lotCode: string;
    farmerName: string;
    maxUnits: number;
    /** Matching already asked this farmer: putting it forward adds the group's name to that ask. */
    alreadyAsked: boolean;
    unitName: string;
    kgPerUnit: number;
    grade: string;
  }>;
}

export interface MatchRow {
  id: string;
  lotId: string;
  lotCode: string;
  farmerName: string | null;
  farmerRegion: string | null;
  allocatedKg: number;
  score: number;
  breakdown: {
    quantityFit: number;
    distance: number;
    qualityBand: number;
    windowFit: number;
    farmerHistory: number;
    distanceKm: number;
  };
  status: string;
  expiresAt: number | null;
  contractId: string | null;
  contractState: string | null;
}

export interface ContractSettlement {
  total: number;
  advance: number;
  paidToFarmer: number;
  onTheWay: number;
  stillHeld: number;
  deduction: number;
  receiptDueAt: number | null;
  deliveredAt: number | null;
  receivedAt: number | null;
  /** F2M's service fee on this order (0 unless the pilot charges one) and what the buyer pays in all. */
  platformFee?: number | null;
  buyerPays?: number | null;
}

export interface ContractDetail {
  contract: {
    id: string;
    state: string;
    quantityKg: number;
    priceTerms: PriceTerms;
    holdAmount: number;
    finalGrade: string | null;
    finalAmount: number | null;
    disputeNote: string | null;
    createdAt: number;
    acceptedAt: number | null;
    fundedAt: number | null;
    pickupConfirmedAt: number | null;
    gradedAt: number | null;
    settledAt: number | null;
    lotId: string;
    deliveredAt?: number | null;
    receivedAt?: number | null;
    agreedTotal?: number | null;
    deductionAmount?: number | null;
  };
  /** `fit` is the server's own word for the match; null on an order made before it existed. */
  match: { score: number; expiresAt: number | null; breakdown: MatchRow['breakdown']; fit?: 'exact' | 'partial' | null; gaps?: Array<{ kind: string; sentence: string }> };
  lot: { id: string; lotCode: string; quantityKg: number; declaredBand: string; status: string };
  farmer: { id: string; name: string; phone: string; regionCode: string; district: string | null; regionName?: string } | null;
  commodity: { code: string; name: string };
  payments: Array<{
    id: string;
    direction: string;
    provider: string;
    amount: number;
    currency: string;
    status: string;
    counterpartyMsisdn: string;
    providerRef: string;
    jobId: string | null;
    createdAt: number;
    kind?: 'advance' | 'balance' | null;
    /** A real network name, once a live provider records one. */
    network?: string | null;
  }>;
  /** Where the money stands, in pesewas; newer servers only. */
  settlement?: ContractSettlement;
  /** How to pay on the manual rail while a hold is waiting; empty otherwise. */
  payInstructions?: PayInstruction[];
  claims?: Array<{ id: string; createdAt: number; status?: string }>;
  ledger: Array<{ id: string; journalId: string; account: string; debit: number; credit: number; memoKey: string | null }>;
  photos: Array<{ id: string; url: string; createdAt: number }>;
  gradings: Array<{
    id: string;
    attempt: number;
    provider: string;
    model: string | null;
    gradeBand: string | null;
    confidence: number | null;
    status: string;
    reasons: Array<{ criterion: string; observation: string; bandForCriterion: string }>;
    createdAt: number;
    /** Who gave the grade: a named model and when it read which photos, the stand-in, or an inspector. Newer servers only. */
    grader?: Grader | null;
  }>;
  trace: TraceEvent[];
}

export interface TraceEvent {
  id: string;
  seq: number;
  type: string;
  actorType: string;
  createdAt: number;
  payload: Record<string, unknown> | null;
}

export type Role = 'buyer' | 'driver' | 'farmer';

export interface LocaleInfo {
  code: string;
  label: string;
  endonym: string;
  reviewed: boolean; // native speaker signed off
  live: boolean; // allowed on real farmer-facing surfaces (D-040)
}

export interface FarmerDashboard {
  profile: { name: string; phone: string; regionCode: string; district: string | null; momoMsisdn: string; locale: string };
  stats: { activeListings: number; matchedContracts: number; totalEarned: number };
  offers: FarmerContractRow[];
  contracts: FarmerContractRow[];
  /** The negotiations on this farmer's lots (newer servers). */
  offerThreads?: OfferThread[];
  lots: Array<{
    id: string;
    lotCode: string;
    commodityCode: string;
    commodityName: string;
    quantityKg: number;
    remainingKg: number;
    unitName: string;
    declaredBand: string;
    askingPricePerKg: number | null;
    askingPricePerUnit?: number | null;
    status: string;
    channel: 'web' | 'ussd' | 'ivr';
    photoUrl: string | null;
    bids: number;
    createdAt: number;
  }>;
  payouts: Array<{
    id: string;
    lotCode: string;
    amount: number;
    status: string;
    provider: string;
    providerRef: string;
    counterpartyMsisdn: string;
    createdAt: number;
  }>;
}

export interface FarmerContractRow {
  id: string;
  state: string;
  commodityCode: string;
  commodityName: string;
  quantityKg: number;
  bestPricePerKg: number;
  holdAmount: number;
  finalAmount: number | null;
  finalGrade: string | null;
  buyerName: string;
  lotId: string;
  expiresAt: number | null;
  createdAt: number;
  /** One price per grade, once the server sends it; until then the best-grade price stands alone. */
  priceTerms?: Partial<PriceTerms> | null;
  /** What of this sale has reached the farmer's MoMo. */
  paidSoFar?: number;
  /** What is on its way to the farmer's MoMo (not sent yet). */
  payingNow?: number;
}

export interface ContractListRow {
  /** Manual rail: pesewas booked back to the buyer and not yet sent. 0 otherwise. */
  refundOwed?: number;
  /** Pesewas actually returned to the buyer on a refunded order, fee included; null otherwise. Older servers leave it out. */
  refundAmount?: number | null;
  id: string;
  state: string;
  quantityKg: number;
  lotId: string;
  lotCode: string;
  commodityCode: string;
  commodityName: string;
  farmerName: string | null;
  finalGrade: string | null;
  createdAt: number;
  /** The contract row is spread into each list row, so these always come. */
  holdAmount: number;
  finalAmount: number | null;
  priceTerms: PriceTerms;
  agreedTotal?: number | null;
  deductionAmount?: number | null;
  /** Set when the farmer's advance lands (at grading): that much has left the hold. */
  advanceAmount?: number | null;
  /** F2M's fee on the sale, which a cancelled sale returns with the rest. */
  platformFee?: number | null;
  /** Set once the produce is delivered: the buyer's window to confirm or report a problem. */
  receiptDueAt?: number | null;
}

export interface PublicTrace {
  lot: {
    id: string;
    lotCode: string;
    commodityCode: string;
    commodityName: string;
    clockType: string;
    quantityKg: number;
    unitName: string;
    declaredBand: string;
    regionName: string;
    readyDate: number;
    status: string;
    createdAt: number;
  };
  farmer: { name: string; regionName: string; district: string | null } | null;
  /** `grader`: who gave the grade (newer servers only). A stand-in grade is never shown as AI. */
  certification: { gradeBand: string | null; confidence: number | null; model: string | null; gradedAt: number; grader?: PublicGrader | null } | null;
  events: TraceEvent[];
}

export interface JobView {
  id: string;
  jobCode: string;
  contractId: string;
  lotId: string;
  state: string;
  vehicleClassCode: string;
  vehicleClassName: string;
  distanceKm: number;
  quoteAmount: number;
  commodityCode: string;
  quantityKg: number;
  driver: { name: string; phone: string } | null;
  /**
   * Where the load is collected and where it goes (logistics.ts jobView). Any part may be
   * null. `landmark` ("behind the Methodist school") is non-null only for the driver the
   * job is assigned to while it is live; never show a missing one as "unknown place".
   */
  pickup?: JobPickupPlace | null;
  dropoff?: { regionName: string | null } | null;
  assignedAt: number | null;
  pickedUpAt: number | null;
  deliveredAt: number | null;
  paidAt: number | null;
  createdAt: number;
}

export interface MarketLot {
  id: string;
  lotCode: string;
  status: string;
  commodityCode: string;
  commodityName: string;
  clockType: 'storable' | 'perishable';
  listingType: 'SAME_DAY' | 'FORWARD';
  declaredBand: string;
  /** False for a short voice listing: the farmer named no grade. Older servers leave it out. */
  qualityDeclared?: boolean;
  harvestedAt?: number | null;
  remainingKg: number;
  unitCode: string | null;
  unitName: string;
  kgPerUnit: number;
  unitsRemaining: number | null;
  pricePerKg: number | null;
  pricePerUnit: number | null;
  priceSource: 'asking' | 'market' | null;
  fairPrice: boolean;
  farmerName: string | null;
  /** What F2M has checked about the seller; null or 'unverified' shows nothing. */
  farmerVerification?: Verification | null;
  farmerRating?: Rating | null;
  channel: 'web' | 'ussd' | 'ivr';
  photoUrl: string | null;
  farmerPhone: string | null;
  district: string | null;
  regionCode: string;
  regionName: string;
  distanceKm: number;
  readyDate: number;
  createdAt: number;
  /** The farmer's own price per unit (null when they left it to the market). */
  askingPricePerUnit?: number | null;
  /** This buyer's live offer on the lot, if any. */
  myOffer?: { id: string; status: string; turn: string | null } | null;
  /** How many offer threads are open on the lot. */
  openBids?: number;
  community?: string | null;
  expiresAt?: number | null;
}

/** One page of the marketplace search (GET /api/market/lots). */
export interface MarketPage {
  lots: MarketLot[];
  /** Every lot that matches, not just this page. */
  total: number;
  nextOffset: number | null;
}

/** What GET /api/market/lots/:id adds to a lot's card. */
export interface MarketLotDetail {
  /** Newest first. */
  photos: string[];
  seller: { completedOrders: number; memberSince: number | null; otherOpenLots: number };
  /** One trip from the farm to the buyer's own location. No option means more than one trip. */
  transport: {
    distanceKm: number;
    forKg: number;
    options: Array<{ vehicleClassCode: string; name: string; capacityKg: number; fee: number }>;
  };
  similar: MarketLot[];
}

/** A job a driver gave back, or never came for (GET /api/admin/driver-strikes). */
export interface DriverStrike {
  id: string;
  kind: 'dropped' | 'no_show';
  createdAt: number;
  waivedAt: number | null;
  waivedBy: string | null;
  driverId: string;
  driverName: string;
  driverPhone: string;
  jobCode: string;
  contractId: string;
}

export interface AvailableDriver {
  id: string;
  name: string;
  phone: string;
  regionCode: string;
  vehicleClassCode: string;
  vehicleClassName: string;
  capacityKg: number;
  routeRegions: string[];
  busy: boolean;
  verification?: Verification | null;
  rating?: Rating | null;
}

export interface TransportQuoteView {
  vehicleClassCode: string;
  vehicleClassName: string;
  capacityKg: number;
  baseFee: number;
  perKmRate: number;
  distanceKm: number;
  quoteAmount: number;
}

/**
 * One negotiation thread between a buyer and a farmer about one listing, as
 * the server's describeOffer (packages/core/src/domain/offers.ts) draws it.
 * Prices are integer pesewas per unit of the listing (a bag, a crate).
 */
export type OfferParty = 'buyer' | 'farmer';
export interface OfferThread {
  id: string;
  status: 'open' | 'accepted' | 'rejected' | 'withdrawn' | 'expired';
  /** Who must act next; null once the thread is closed. */
  turn: OfferParty | null;
  lot: {
    id: string;
    lotCode: string;
    commodityCode: string;
    commodityName: string;
    unitCode: string;
    unitName: string;
    kgPerUnit: number;
    askingPricePerUnit: number | null;
    unitsAvailable: number;
    declaredBand: string;
    community: string | null;
    regionName: string;
    photoUrl: string | null;
  };
  buyer: { id: string; name: string; company: string | null };
  farmer: { id: string; name: string; regionName: string };
  requestId: string | null;
  /** Set when this is one part of a combined order: it is a sale only once the buyer confirms the whole. */
  combined?: { minKg: number; confirmed: boolean } | null;
  /** The farmer group that put this part forward. */
  group?: GroupTag | null;
  current: { units: number; pricePerUnit: number; total: number; by: OfferParty; at: number };
  expiresAt: number | null;
  contractId: string | null;
  history: Array<{
    by: OfferParty | 'system';
    /** 'agree' is a farmer's yes to a part of a combined order: nothing is sold by it. */
    action: 'bid' | 'counter' | 'agree' | 'accept' | 'reject' | 'withdraw' | 'expire';
    units: number | null;
    pricePerUnit: number | null;
    total: number | null;
    /** The price before this move (counters only), so a screen can say "up GHS 20". */
    previousPricePerUnit: number | null;
    channel: 'web' | 'ussd' | 'ivr' | 'system';
    at: number;
  }>;
  createdAt: number;
}

/**
 * What F2M has checked about a person (same shape on farmers, buyers and drivers). `meaning` is
 * plain words including what the checks do NOT guarantee; show it with the badge. Everyone is
 * 'unverified' until a reviewer acts; `at` is when the latest standing was set.
 */
export type VerificationCheck = 'phone' | 'identity' | 'momo_name' | 'location' | 'references';
export type VerificationLevel = 'unverified' | 'partly' | 'verified';
export interface Verification {
  level: VerificationLevel;
  checks: VerificationCheck[];
  meaning: string;
  at: number | null;
}

/** A person's reputation. `average` is null until there are three ratings: never show a lone score. */
export interface Rating {
  average: number | null;
  count: number;
}
export type RatingParty = 'farmer' | 'buyer' | 'driver';
/** On GET /api/deals/:id for the signed-in person. `canRate` is empty until the order is received. */
export interface DealRatings {
  given: Array<{ about: RatingParty; stars: number; comment: string | null; at: number }>;
  canRate: Array<{ about: RatingParty; name: string }>;
}

/**
 * A support case: a person telling F2M something went wrong (/api/cases, apps/server). It never
 * moves money; a delivery money dispute is the order claim on the sale page.
 */
export type CaseCategory = 'payment' | 'quality' | 'delivery' | 'fraud' | 'cancellation' | 'other';
export type CaseStatus = 'open' | 'in_review' | 'escalated' | 'resolved';
export interface SupportCase {
  id: string;
  /** What the person quotes when they call, like F2M-C-7KQ4M. */
  reference: string;
  category: CaseCategory;
  status: CaseStatus;
  contractId: string | null;
  createdAt: number;
  updatedAt: number;
}
/** The reporter's view of the story: private reviewer notes and names never appear. */
export interface SupportCaseEvent {
  at: number;
  from: 'you' | 'f2m';
  kind: 'opened' | 'note' | 'status';
  text: string | null;
  status: CaseStatus | null;
}
export interface AdminCase {
  id: string;
  reference: string;
  reporterKind: 'farmer' | 'buyer' | 'driver';
  reporterId: string;
  category: CaseCategory;
  contractId: string | null;
  channel: 'web' | 'ussd';
  status: CaseStatus;
  assignee: string | null;
  /** The reporter asked to be rung back. */
  callbackRequested?: boolean;
  createdAt: number;
  updatedAt: number;
  overdue: boolean;
  reporter: { name: string; phone: string | null } | null;
  order: { id: string; state: string; commodity: string; quantityKg: number } | null;
}
/**
 * The daily price board (GET /api/prices/board, docs/plans/intelligence.md section 4). Prices are
 * pesewas per kg. A crop has a headline price only when enough different people support it; the
 * three lines (observed, official, estimate) are never merged.
 */
export type BoardKind = 'report' | 'deal' | 'ask' | 'estimate' | 'official' | 'practice';
export type BoardStatus = 'confirmed' | 'thin' | 'stale' | 'none';
export interface BoardLine {
  pricePerKg: number | null;
  low: number;
  high: number;
  /** A plain date, YYYY-MM-DD. */
  day: string;
  ageDays: number;
  n: number;
  kind: BoardKind;
  place: string;
  unit: 'kg';
  source: string;
  /** A published source: when F2M last fetched it, and the newest date in its data. */
  updatedAt: number | null;
  dataThrough: string | null;
  /** The credit a published line must carry. */
  credit: string | null;
  /** Older than the crop's stale limit: say so, never lead with it. */
  old: boolean;
}
export interface BoardCrop {
  commodityCode: string;
  commodityName: string;
  perishable: boolean;
  unit: { code: string; name: string; kgPerUnit: number } | null;
  status: BoardStatus;
  headline: {
    /** Null while thin: only the range is known. */
    pricePerKg: number | null;
    pricePerUnit: number | null;
    low: number;
    high: number;
    day: string;
    ageDays: number;
    nReports: number;
    nReporters: number;
    kinds: Array<'deal' | 'report' | 'ask'>;
    unattributed: number;
  } | null;
  /** pct is a fraction: 0.05 is 5% up on fromDay. */
  change: { pct: number; fromDay: string } | null;
  lastConfirmed: { day: string; pricePerKg: number } | null;
  lines: { observed: BoardLine | null; official: BoardLine | null; estimate: BoardLine | null };
  nearest: {
    regionCode: string;
    name: string;
    distanceKm: number;
    status: 'confirmed' | 'thin';
    pricePerKg: number | null;
    low: number;
    high: number;
    day: string;
    kind: BoardKind;
  } | null;
  series: Array<{ day: string; pricePerKg: number | null; n: number; status: 'confirmed' | 'thin' }>;
  /** One server-built sentence, in the reader's language, for screen readers and for USSD and voice. */
  sentence: string;
  sparklineSentence: string;
}
export interface PriceBoard {
  generatedAt: number;
  simulated: boolean;
  regionCode: string | null;
  crops: BoardCrop[];
}

/** An open buyer request as a farmer sees it (GET /api/farmer/requests), nearest first. */
export interface FarmerRequest {
  id: string;
  commodityCode: string;
  commodityName: string;
  remainingKg: number;
  minBand: string;
  combined: boolean;
  /** The buyer's price per kg for the lowest grade they take. */
  targetPricePerKg: number | null;
  windowStart: number;
  windowEnd: number;
  regionCode: string;
  regionName: string;
  buyerName: string;
  distanceKm: number;
}

/**
 * Outlooks (docs/plans/intelligence.md, section 5): what the records say about the season and the weeks
 * ahead. Descriptions, never instructions. Every answer says "not enough data" in its own sentence when so.
 */
export type OutlookStatus = 'ok' | 'not_enough_data' | 'no_better_than_baseline' | 'stale' | 'not_applicable';
export interface OutlookCommon {
  status: OutlookStatus;
  reasonKeys: string[];
  nature: 'reported' | 'estimated';
  confidence?: 'low' | 'medium';
  /** One server-built sentence in the reader's language. */
  sentence: string;
}
export interface OutlookForwardMove {
  monthsAhead: 1 | 2;
  targetAt: number;
  /** Pesewas per kg. */
  point: number;
  low: number;
  high: number;
  move: number;
  sentence: string;
}
export interface OutlookCalendarNote {
  kind: string;
  zone: string;
  monthFrom: number | null;
  monthTo: number | null;
  note: string | null;
  sourceTitle: string;
  sourceUrl: string;
  readOn: string;
}
export interface PriceOutlookView extends OutlookCommon {
  descriptor: { years: number; lowMonth: number; highMonth: number; spread: Array<{ month: number; index: number; low: number; high: number; years: number }>; sentence: string } | null;
  trend: { windowDays: number; direction: string; change: number; sentence: string } | null;
  /** Present only for a crop whose forecast has beaten "same as now" on past months. */
  nextMonth?: OutlookForwardMove;
  twoMonths?: OutlookForwardMove;
  calendar: OutlookCalendarNote[];
}
export interface PriceOutlookAnswer {
  generatedAt: number;
  outlook: PriceOutlookView;
  disclaimer: string;
}
export interface MarketBucket {
  weekStart: number;
  kg: number;
  lots: number;
  people: number;
}
export interface BucketedOutlookView extends OutlookCommon {
  perishable: boolean;
  totalKg: number;
  weeks: MarketBucket[];
  otherKg: number;
}
export interface SupplyOutlookAnswer {
  generatedAt: number;
  reported: BucketedOutlookView;
  farmersSay: OutlookCommon & { months: Array<{ month: string; farmers: number; answered: number; kg: number }> };
  disclaimer: string;
}
export interface DemandOutlookAnswer {
  generatedAt: number;
  requests: BucketedOutlookView;
  cadence: OutlookCommon & { buyers?: number; medianGapDays?: number | null };
  disclaimer: string;
}

/** One piece of advice from published research (GET /api/farmer/advice and the others). Never an instruction; no reviewer exists. */
export interface AdviceItem {
  id: string;
  text: string;
  short: string;
  why: string;
  source: { title: string; url: string; readOn: string };
  evidenceGrade: string;
  reviewState: 'published-research';
  reviewedOn: null;
  expiresOn: string;
  standing: string[];
  locale: string;
  lotId?: string;
  commodityCode?: string;
}

export interface AdviceAnswer {
  items: AdviceItem[];
  notEnoughData: Array<{ topic: string; ruleId: string | null; text: string; commodityCode?: string }>;
  standing: { research: string; estimate: string };
  locale: string;
  requestedLocale: string;
}

/** An advice rule as staff see it (GET /api/admin/advice-rules). */
export interface AdminAdviceRule {
  id: string;
  version: number;
  audience: string;
  topic: string;
  status: string;
  state: 'live' | 'draft' | 'retired' | 'expired' | 'suppressed';
  serving: boolean;
  source: { title: string; url: string; readOn: string };
  evidenceGrade: string;
  expiresOn: string;
  feedback: { helpful: number; not_helpful: number; wrong: number };
  suppression: { suppressed: boolean; note: string; reviewer: string; updatedAt: number } | null;
}

/** A risk flag: a question for a reviewer, never a finding about a person (GET /api/admin/flags). Staff only. */
export interface AdminFlag {
  id: string;
  rule: string;
  ruleTitle: string;
  severity: 'info' | 'review' | 'urgent';
  category: 'trust' | 'help' | 'system';
  subject: { kind: 'farmer' | 'buyer' | 'lot' | 'contract' | 'group'; id: string };
  sentence: string;
  evidence: unknown;
  minimumEvidence: unknown;
  found: unknown;
  harmlessExplanations: Array<{ key: string; label: string; state: 'present' | 'absent' | 'unknown' }>;
  moneyAtStake: number | null;
  suggestedActions: Array<{ key: string; label: string }>;
  ageDays: number;
  status: 'open' | 'in_review' | 'dismissed' | 'confirmed' | 'expired';
  shadow: boolean;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  expiresAt: number | null;
}

export interface AdminFlagEvent {
  id: string;
  at: number;
  kind: 'opened' | 'status' | 'note' | 'expired';
  toStatus: AdminFlag['status'] | null;
  note: string | null;
  reviewer: string | null;
}

export interface AdminFlagList {
  mode: 'off' | 'shadow' | 'on';
  flags: AdminFlag[];
  nextCursor: string | null;
}

/** A crop and outlook kind a person has switched off or back on (GET /api/admin/outlook-switches). */
export interface OutlookSwitch {
  commodityCode: string;
  kind: 'price' | 'supply' | 'demand';
  suppressed: boolean;
  note: string;
  reviewer: string | null;
  updatedAt: number;
}

/** A published price source and when F2M last fetched it (GET /api/admin/price-sources). */
export interface AdminPriceSource {
  source: string;
  label: string;
  note: string;
  /** Loaded by hand: never fetched on a schedule. */
  manual: boolean;
  lastRunAt: number | null;
  lastOkAt: number | null;
  lastRows: number | null;
  /** The newest date in the data, YYYY-MM-DD. */
  lastDataDate: string | null;
  lastError: string | null;
}

/** A market price a reporter sent that looks far from the usual (GET /api/admin/price-reports). */
export interface AdminPriceReport {
  id: string;
  status: 'accepted' | 'held' | 'rejected';
  commodityCode: string;
  regionCode: string | null;
  market: string | null;
  /** Pesewas per kg. */
  pricePerKg: number;
  unitCode: string | null;
  observedAt: number;
  createdAt: number;
  reporter: { id: string; name: string; kind: 'agent' | 'aggregator' | 'driver' | 'queen' } | null;
  /** The 90-day usual price it was set against, and how many times that it is. */
  usualPerKg: number | null;
  ratio: number | null;
}
export interface AdminReporter {
  id: string;
  phone: string;
  name: string;
  regionCode: string;
  kind: 'agent' | 'aggregator' | 'driver' | 'queen';
  /** The web login holding this phone number; null when there is none, so they report by phone menu only. */
  authUserId: string | null;
  reliability: number;
  status: 'active' | 'paused';
  createdAt: number;
  /** What their reports count for now, 0 to 1. */
  weight: number;
  reportsToday: number;
}

/** A group as a reviewer sees it (GET /api/admin/groups). */
export interface AdminGroup {
  id: string;
  name: string;
  kind: GroupKind;
  regionName: string;
  community: string | null;
  representative: { name: string; phone: string | null };
  members: number;
  verifiedAt: number | null;
  createdAt: number;
}
export interface AdminCaseEvent {
  id: string;
  /** 'reporter', or 'admin:233…'. */
  actor: string;
  kind: string;
  text: string | null;
  toStatus: CaseStatus | null;
  visibleToReporter: boolean;
  createdAt: number;
}

/**
 * Independent inspection. Weight and moisture are only ever what was measured;
 * the grade and observations are what the inspector judged. Keep the two apart on screen.
 */
export type InspectionBand = 'A' | 'B' | 'C' | 'REJECT';
export type InspectionStatus = 'requested' | 'assigned' | 'done' | 'cancelled';
export interface InspectionFinding {
  gradeBand: InspectionBand;
  measuredKg: number | null;
  moisturePercent: number | null;
  sampleNote: string | null;
  observations: string;
}
export interface Inspection {
  id: string;
  status: InspectionStatus;
  requestedBy: 'buyer' | 'farmer';
  requestedAt: number;
  dueAt: number;
  completedAt: number | null;
  /** The finding became the order's grade (otherwise it is evidence for a claim). */
  appliedAsGrade: boolean | null;
  cancelReason: string | null;
  /** The phone is given only while the inspector is expected. */
  inspector: { name: string; credentials: string; phone: string | null } | null;
  finding: InspectionFinding | null;
}
/** GET /api/inspector/me: 403 for a login that is not an appointed inspector. */
export interface InspectorSelf {
  id: string;
  name: string;
  regionCode: string;
  credentials: string;
}
export interface InspectorJob {
  id: string;
  status: 'assigned' | 'done';
  dueAt: number;
  completedAt: number | null;
  reason: string | null;
  requestedBy: 'buyer' | 'farmer';
  order: { id: string; state: string; commodity: string; quantityKg: number; declaredBand: string | null };
  rubric: {
    gradeBands: string[];
    criteria: Array<{ key: string; labelKey: string; visualCues: string; bandDescriptors: Record<string, string> }>;
  };
  findingBecomesGrade: boolean;
  place: { region: string; community: string | null; landmark: string | null; lat: number | null; lng: number | null } | null;
  farmer: { name: string; phone: string | null } | null;
  buyer: { name: string; phone: string | null } | null;
  photos: Array<{ id: string; url: string; createdAt: number }>;
  finding: InspectionFinding | null;
}
export interface AdminInspector {
  id: string;
  authUserId: string;
  name: string;
  phone: string;
  regionCode: string;
  credentials: string;
  active: boolean;
  inspectionsDone: number;
}
export interface AdminInspection {
  id: string;
  status: 'requested' | 'assigned';
  requestedBy: 'buyer' | 'farmer';
  channel: 'web' | 'ussd';
  reason: string | null;
  requestedAt: number;
  dueAt: number;
  overdue: boolean;
  inspectorId: string | null;
  order: { id: string; state: string; commodity: string; quantityKg: number; region: string; community: string | null };
  farmer: { name: string; phone: string | null } | null;
  buyer: { name: string; phone: string | null } | null;
}

/**
 * The reviewer's side (/api/admin/*, apps/server routes/api/admin). Open only to a login whose
 * user id is in ADMIN_USER_IDS: anyone else gets 403 and the page says so.
 */
export interface AdminClaim {
  id: string;
  contractId: string;
  reason: string;
  note: string | null;
  proposedDeduction: number;
  status: string;
  farmerAnswer: string | null;
  answerDueAt: number | null;
  finalDeduction: number | null;
  reviewStatus: string | null;
  reviewNote: string | null;
  reviewedBy: string | null;
  reviewedAt: number | null;
  createdAt: number;
}
export interface AdminClaimCase {
  claim: AdminClaim;
  inspections?: Inspection[];
  order: {
    id: string;
    state: string;
    commodity: string;
    quantityKg: number;
    total: number;
    advancePaid: number;
    paidToFarmer: number;
    stillHeld: number;
    deliveredAt: number | null;
  };
  buyer: { id: string; name: string; phone: string | null } | null;
  farmer: { id: string; name: string; phone: string | null } | null;
}
export type AdminPersonKind = 'farmer' | 'buyer' | 'driver';
export interface AdminPerson {
  id: string;
  name: string;
  phone: string | null;
  createdAt: number;
  verification: Verification;
}

/** One manual MoMo job for a person at F2M (the pilot rail, PAYMENT_PROVIDER=manual). */
export interface AdminPaymentTask {
  id: string;
  task: 'collect' | 'send';
  party: 'buyer' | 'farmer' | 'driver';
  /** The reference the payer writes, like F2M-3FA9C1. */
  reference: string;
  amount: number;
  msisdn: string;
  contractId: string;
  jobId: string | null;
  kind: 'advance' | 'balance' | null;
  createdAt: number;
  /** When it counts as overdue. Nothing happens to it then; a person decides. */
  dueBy: number;
  overdue: boolean;
}

/** Money a cancelled or settled sale owes back to a buyer, to be sent by hand. */
export interface AdminRefund {
  contractId: string;
  buyerId: string;
  name: string;
  msisdn: string;
  amount: number;
}

export interface AdminDeletion {
  id: string;
  kind: AdminPersonKind;
  name: string;
  phone: string | null;
  channel: 'web' | 'ussd';
  requestedAt: number;
  /** Why it cannot be done yet, in the server's words. */
  blockers: string[];
}

export interface PrivacyNotice {
  version: string;
  notice: string[];
}

export interface PrivacyStatus {
  version: string;
  acceptedVersion: string | null;
  deletion: { requestedAt: number; blockers: string[] } | null;
}

/**
 * How a buyer pays on the pilot's manual rail: send `amount` to `payTo` and write `reference`.
 * Empty unless the server is on that rail and a hold is waiting (deals and contracts both carry it).
 */
export interface PayInstruction {
  amount: number;
  payTo: string;
  payToName: string | null;
  reference: string;
  dueBy: number;
  forTransport: boolean;
}

/**
 * `AbortSignal.timeout` where the browser has it; a timer-driven controller where it
 * does not (Safari before 16, Chrome before 103 — older Android phones), so those
 * phones get a slow-network message instead of every request failing outright.
 */
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException('The request timed out.', 'TimeoutError')), ms);
  return controller.signal;
}

/**
 * A failed API call. `status` 0 means no answer came back (code 'NETWORK' or
 * 'TIMEOUT'); 401 carries code 'AUTH'; 500 and above, or an answer that was
 * not the API's JSON, carries code 'SERVER'. Otherwise `code` is the server's
 * own error code. Turn one into words with errorText() from components/ui.
 */
export interface JobPickupPlace {
  regionName: string | null;
  district: string | null;
  community: string | null;
  landmark: string | null;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
  }
}

/** The message of a 4xx that came back without the server's own words. errorText() skips it. */
export const NO_SERVER_MESSAGE = 'Request failed';

/** Fired on window when an API call comes back 401: main.tsx re-checks the account. */
export const AUTH_LOST_EVENT = 'f2m:auth-lost';

/**
 * Call the F2M API as the signed-in person (D-047): the Supabase access token
 * goes along as a bearer token, and the server maps it to their farmer, buyer
 * or driver profile. A 401 means the login is gone: the account is checked
 * again and RequireAuth sends the person to /login?next=… without a reload.
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  const token = await accessToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.body && !(init.body instanceof FormData)) headers['Content-Type'] = 'application/json';

  // A request that never answers (a phone between masts) must end, or its spinner never
  // does. Reads get 20 s; writes get longer, because grading a photo can take most of a
  // minute; uploads longest. A caller's own `signal` wins.
  const method = (init.method ?? 'GET').toUpperCase();
  const limitMs = init.body instanceof FormData ? 90_000 : method === 'GET' ? 20_000 : 60_000;
  const signal = init.signal ?? timeoutSignal(limitMs);
  const isAbort = (err: unknown) =>
    err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError');
  const slow = () => new ApiError('The network is slow. Try again.', 0, 'TIMEOUT');
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers, signal });
  } catch (err) {
    if (init.signal?.aborted) throw err; // the caller cancelled it: theirs to handle
    // status 0 = no answer came back at all; `code` says why.
    throw isAbort(err) ? slow() : new ApiError('Could not reach F2M. Check your connection and try again.', 0, 'NETWORK');
  }
  if (res.status === 401) {
    // Public and phrase-catalog calls never mean "your login is gone".
    if (!path.startsWith('/api/public') && !path.startsWith('/api/i18n')) {
      window.dispatchEvent(new Event(AUTH_LOST_EVENT));
    }
    throw new ApiError('Login required', 401, 'AUTH');
  }
  const serverFailed = () =>
    new ApiError('F2M had a problem. Nothing was changed. Try again in a minute.', res.status || 500, 'SERVER');
  // The same timer also covers reading the body: headers can arrive at 18 s and the
  // body still be on its way at 20 s. That is a timeout, never a successful `null`.
  let text = '';
  try {
    text = await res.text();
  } catch (err) {
    if (isAbort(err)) {
      if (init.signal?.aborted) throw err;
      throw slow();
    }
    throw new ApiError('Could not reach F2M. Check your connection and try again.', 0, 'NETWORK');
  }
  let body: unknown = null;
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      // Not the API's JSON: a proxy's HTML error page, or a host serving the app shell
      // where the API should be. Never hand that to a page as data.
      throw serverFailed();
    }
  }
  if (res.status >= 500) throw serverFailed();
  if (!res.ok) {
    const err = (body as { error?: { message?: string; code?: string } } | null)?.error;
    throw new ApiError(err?.message ?? NO_SERVER_MESSAGE, res.status, err?.code);
  }
  return body as T;
}

// Voice/USSD parsing can mis-capture identity fields; never print raw parser
// output as a person. Anything without letters falls back honestly, and the
// fallback claims nothing (no "verified": F2M verifies nobody yet).
export const sellerName = (name: string | null, t?: (key: string, english: string) => string): string =>
  name && /\p{L}/u.test(name) ? name : (t ?? ((_k: string, en: string) => en))('web.common.farmerUnnamed', 'A farmer');
/** The same, for use inside a sentence ("Grown by a farmer in Tamale"). */
export const sellerNameInline = (name: string | null, t?: (key: string, english: string) => string): string =>
  name && /\p{L}/u.test(name) ? name : (t ?? ((_k: string, en: string) => en))('web.common.farmerUnnamedInline', 'a farmer');
/**
 * A name (a crop, a unit, a claim reason) inside a sentence ("500 kg maize").
 * English lower-cases it; other languages keep their own spelling, where case
 * can carry meaning.
 */
export const cropWord = (name: string, code?: string | null): string => (!code || code === 'en' ? name.toLowerCase() : name);
export const placeName = (place: string | null): string | null =>
  place && /[a-z]/i.test(place) ? place : null;

/**
 * The Intl locale for one of the app's language codes ('en', 'tw', 'ee'…).
 * A code the browser has no data for (or an invalid one) falls back to en-GB,
 * so figures never switch to another country's separators by accident.
 */
export function intlLocale(code?: string | null): string {
  if (!code || code === 'en') return 'en-GB';
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([code])[0] ?? 'en-GB';
  } catch {
    return 'en-GB';
  }
}

/** Pesewas as "GHS 1,234.50". Pass the UI language code (useT().code) to localise the figure. */
export const ghs = (pesewas: number, locale?: string | null): string =>
  `GHS ${(pesewas / 100).toLocaleString(locale ? intlLocale(locale) : 'en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "2 Dec". Pass the UI language code to localise the month. */
export const shortDate = (ms: number | null, locale?: string | null): string =>
  ms ? new Date(ms).toLocaleDateString(intlLocale(locale), { day: 'numeric', month: 'short' }) : '—';

/** "2 Dec, 15:00". Pass the UI language code to localise the month. */
export const dateTime = (ms: number | null, locale?: string | null): string =>
  ms
    ? new Date(ms).toLocaleString(intlLocale(locale), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '—';
