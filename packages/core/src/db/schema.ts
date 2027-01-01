import { sql } from 'drizzle-orm';
import { bigint, boolean, doublePrecision, index, integer, pgSchema, text, uniqueIndex } from 'drizzle-orm/pg-core';

// Postgres (Supabase in production, PGlite in tests and local dev; docs/HOSTING.md).
// Every whole number is a 64-bit bigint read as a JS number: epoch milliseconds
// (~1.8e12) do not fit Postgres's 32-bit integer.
//
// Every table lives in the `f2m` schema, not `public`: Supabase publishes `public` through its
// REST API to anyone holding the anon key (which the web app ships with), so
// F2M's data stays out of it and only the server's own connection reaches it.
export const f2m = pgSchema('f2m');

const id = () =>
  text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

const createdAt = () =>
  bigint('created_at', { mode: 'number' })
    .notNull()
    .$defaultFn(() => Date.now());

// All money columns are integer pesewas (GHS minor units). See D-011.
// All JSON columns are text, parsed through Zod accessors in domain services. See D-004.

export const regions = f2m.table('regions', {
  code: text('code').primaryKey(),
  nameKey: text('name_key').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
});

export const farmers = f2m.table(
  'farmers',
  {
    id: id(),
    phone: text('phone').notNull(), // E.164 — the USSD identity
    name: text('name').notNull(),
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    district: text('district'),
    gpsLat: doublePrecision('gps_lat'),
    gpsLng: doublePrecision('gps_lng'),
    momoMsisdn: text('momo_msisdn').notNull(),
    locale: text('locale').notNull().default('en'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('farmers_phone_idx').on(t.phone)],
);

export const buyers = f2m.table(
  'buyers',
  {
    id: id(),
    email: text('email'), // optional contact; logins are phone + password in Supabase (D-047)
    name: text('name').notNull(),
    company: text('company'),
    phone: text('phone'), // E.164 — the login identity for buyers who signed up on the web
    momoMsisdn: text('momo_msisdn').notNull(),
    regionCode: text('region_code').references(() => regions.code),
    gpsLat: doublePrecision('gps_lat'),
    gpsLng: doublePrecision('gps_lng'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('buyers_email_idx').on(t.email), uniqueIndex('buyers_phone_idx').on(t.phone)],
);

/**
 * One row per web login (D-047): the Supabase user (the JWT `sub`) and the
 * one F2M role that phone holds. Exactly one of farmerId/buyerId/driverId is
 * set, matching `role`. USSD and IVR never need an account — the carrier
 * tells us the caller's number.
 */
export const accounts = f2m.table(
  'accounts',
  {
    id: id(),
    authUserId: text('auth_user_id').notNull(),
    phone: text('phone').notNull(), // E.164
    role: text('role', { enum: ['farmer', 'buyer', 'driver'] }).notNull(),
    farmerId: text('farmer_id').references(() => farmers.id),
    buyerId: text('buyer_id').references(() => buyers.id),
    driverId: text('driver_id').references(() => drivers.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('accounts_auth_user_idx').on(t.authUserId), uniqueIndex('accounts_phone_idx').on(t.phone)],
);

export const commodities = f2m.table(
  'commodities',
  {
    id: id(),
    code: text('code').notNull(),
    nameKey: text('name_key').notNull(),
    category: text('category', { enum: ['grain', 'perishable', 'tuber'] }).notNull(),
    clockType: text('clock_type', { enum: ['storable', 'perishable'] }).notNull(),
    clockConfig: text('clock_config').notNull(), // JSON ClockConfig
    activeRubricVersion: bigint('active_rubric_version', { mode: 'number' }).notNull().default(1),
    sortOrder: bigint('sort_order', { mode: 'number' }).notNull().default(100), // menu position — most-traded first
  },
  (t) => [uniqueIndex('commodities_code_idx').on(t.code)],
);

export const units = f2m.table(
  'units',
  {
    id: id(),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    code: text('code').notNull(),
    nameKey: text('name_key').notNull(),
    kgPerUnit: doublePrecision('kg_per_unit').notNull(), // commodity-scoped: maize-olonka ≠ groundnut-olonka
    isInformal: boolean('is_informal').notNull().default(false),
  },
  (t) => [uniqueIndex('units_commodity_code_idx').on(t.commodityId, t.code)],
);

export const rubrics = f2m.table(
  'rubrics',
  {
    id: id(),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    version: bigint('version', { mode: 'number' }).notNull(),
    doc: text('doc').notNull(), // JSON RubricDoc
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('rubrics_commodity_version_idx').on(t.commodityId, t.version)],
);

export const lots = f2m.table(
  'lots',
  {
    id: id(),
    lotCode: text('lot_code').notNull(), // short human code read back over USSD, e.g. FTM-7Q2K
    farmerId: text('farmer_id')
      .notNull()
      .references(() => farmers.id),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    quantityKg: doublePrecision('quantity_kg').notNull(), // canonical — converted once, at intake
    remainingKg: doublePrecision('remaining_kg').notNull(),
    unitId: text('unit_id')
      .notNull()
      .references(() => units.id),
    unitQty: doublePrecision('unit_qty').notNull(),
    declaredBand: text('declared_band').notNull(), // farmer self-assessment, soft signal only
    // False when the farmer was not asked about quality (the short voice listing): the band
    // above is then only a neutral placeholder for matching, and screens say "not yet graded".
    qualityDeclared: boolean('quality_declared').notNull().default(true),
    // How the listing was made (D-036): web sellers upload photos; ussd/ivr
    // sellers may not read SMS, so buyers see their phone and call instead.
    channel: text('channel', { enum: ['web', 'ussd', 'ivr'] }).notNull().default('ussd'),
    readyDate: bigint('ready_date', { mode: 'number' }).notNull(), // ms; future date on a storable = forward listing
    askingPricePerKg: bigint('asking_price_per_kg', { mode: 'number' }), // pesewas, optional — derived from the per-unit price when one is set
    // The farmer's own asking price per unit of the listing (per bag, crate…), pesewas (Phase 1).
    askingPricePerUnit: bigint('asking_price_per_unit', { mode: 'number' }),
    harvestedAt: bigint('harvested_at', { mode: 'number' }), // ms, optional
    community: text('community'), // town/village — finer than the region (vision §5.2)
    landmark: text('landmark'), // "behind the Methodist school" — for the driver
    expiresAt: bigint('expires_at', { mode: 'number' }), // ms; the listing lapses then unless renewed (Phase 1)
    expiryWarnedAt: bigint('expiry_warned_at', { mode: 'number' }), // ms; the warning SMS went out
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    gpsLat: doublePrecision('gps_lat'),
    gpsLng: doublePrecision('gps_lng'),
    status: text('status', {
      enum: ['registered', 'matched', 'contracted', 'graded', 'settled', 'expired', 'withdrawn', 'sold'],
    })
      .notNull()
      .default('registered'),
    /**
     * What makes one request one listing: the USSD session id (or a web form's own key), so that the same
     * request arriving twice is one lot, not two. Null where no such id exists. Unique per farmer when set.
     */
    clientKey: text('client_key'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('lots_code_idx').on(t.lotCode),
    uniqueIndex('lots_farmer_client_key_idx')
      .on(t.farmerId, t.clientKey)
      .where(sql`client_key is not null`),
    index('lots_farmer_idx').on(t.farmerId),
    index('lots_commodity_status_idx').on(t.commodityId, t.status),
    // Every open listing (the price overview's supply, the engine feed), optionally in one region.
    index('lots_status_region_idx').on(t.status, t.regionCode),
  ],
);

export const demands = f2m.table(
  'demands',
  {
    id: id(),
    buyerId: text('buyer_id')
      .notNull()
      .references(() => buyers.id),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    quantityKg: doublePrecision('quantity_kg').notNull(),
    remainingKg: doublePrecision('remaining_kg').notNull(),
    minBand: text('min_band').notNull(),
    priceTerms: text('price_terms').notNull(), // JSON: { band: pesewasPerKg }
    windowStart: bigint('window_start', { mode: 'number' }).notNull(),
    windowEnd: bigint('window_end', { mode: 'number' }).notNull(),
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    gpsLat: doublePrecision('gps_lat'),
    gpsLng: doublePrecision('gps_lng'),
    status: text('status', {
      enum: ['open', 'partially_matched', 'fulfilled', 'expired', 'cancelled'],
    })
      .notNull()
      .default('open'),
    // 'request' = a buyer's public request; 'deal' = the record behind a negotiated
    // order (Phase 1) — never shown as a request, never re-opened for matching.
    origin: text('origin', { enum: ['request', 'deal'] }).notNull().default('request'),
    // One combined order from several farmers (docs/specs/groups.md). Null = an ordinary request.
    // Set: the buyer is charged only on confirming parts that add up to at least this.
    combinedMinKg: doublePrecision('combined_min_kg'),
    combinedReadyAt: bigint('combined_ready_at', { mode: 'number' }), // the buyer was told the minimum is reached
    combinedConfirmedAt: bigint('combined_confirmed_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('demands_buyer_idx').on(t.buyerId),
    index('demands_commodity_status_idx').on(t.commodityId, t.status),
    // Every open request (the price overview's demand, the engine feed), optionally in one region.
    index('demands_status_region_idx').on(t.status, t.regionCode),
  ],
);

export const matches = f2m.table(
  'matches',
  {
    id: id(),
    demandId: text('demand_id')
      .notNull()
      .references(() => demands.id),
    lotId: text('lot_id')
      .notNull()
      .references(() => lots.id),
    allocatedKg: doublePrecision('allocated_kg').notNull(),
    score: doublePrecision('score').notNull(),
    scoreBreakdown: text('score_breakdown').notNull(), // JSON — rendered in portal, matching is explainable
    status: text('status', {
      enum: ['proposed', 'offered', 'accepted', 'declined', 'expired', 'superseded'],
    })
      .notNull()
      .default('proposed'),
    offeredAt: bigint('offered_at', { mode: 'number' }),
    expiresAt: bigint('expires_at', { mode: 'number' }), // from commodity clock_config.offerTtlMinutes
    createdAt: createdAt(),
  },
  (t) => [index('matches_demand_idx').on(t.demandId), index('matches_lot_idx').on(t.lotId)],
);

export const CONTRACT_STATES = [
  'OFFERED',
  'DECLINED',
  'EXPIRED',
  'ACCEPTED',
  'FUNDING_FAILED',
  'CANCELLED',
  'FUNDS_HELD',
  'PICKUP_CONFIRMED',
  'GRADED',
  'DISPUTED',
  // Phase 3 (docs/PHASE3.md): the produce has arrived and the buyer's receipt
  // clock runs; the buyer reported a problem; the buyer received it (or the
  // clock did) and the farmer's balance is on its way.
  'DELIVERED',
  'CLAIMED',
  'RECEIVED',
  'CANCELLED_REFUNDED',
  'SETTLED',
] as const;
export type ContractState = (typeof CONTRACT_STATES)[number];

export const contracts = f2m.table(
  'contracts',
  {
    id: id(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id),
    demandId: text('demand_id')
      .notNull()
      .references(() => demands.id),
    lotId: text('lot_id')
      .notNull()
      .references(() => lots.id),
    buyerId: text('buyer_id')
      .notNull()
      .references(() => buyers.id),
    farmerId: text('farmer_id')
      .notNull()
      .references(() => farmers.id),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    quantityKg: doublePrecision('quantity_kg').notNull(),
    priceTerms: text('price_terms').notNull(), // JSON, frozen at offer time — D-015
    holdAmount: bigint('hold_amount', { mode: 'number' }).notNull(), // pesewas = qty × best-band price
    // F2M's fee on this order (pesewas), on top of holdAmount and paid by the buyer; 0 when none (PLATFORM_FEE_PERCENT).
    // Frozen at acceptance: changing the setting never reprices an order already made.
    platformFee: bigint('platform_fee', { mode: 'number' }).notNull().default(0),
    displayCurrency: text('display_currency').notNull().default('GHS'),
    settlementCurrency: text('settlement_currency').notNull().default('GHS'), // the currency the payment rail moves
    state: text('state', { enum: CONTRACT_STATES }).notNull().default('OFFERED'),
    finalGrade: text('final_grade'),
    finalAmount: bigint('final_amount', { mode: 'number' }), // pesewas = qty × price_terms[final_grade]
    // A negotiated deal's exact total (units × price per unit), pesewas. Set → the farmer is
    // paid this whatever the grade (REJECT still refunds) until Phase 3 reworks quality.
    agreedTotal: bigint('agreed_total', { mode: 'number' }),
    // Phase 3 money: the advance paid at pickup, the deduction agreed on a claim (pesewas).
    advanceAmount: bigint('advance_amount', { mode: 'number' }),
    deductionAmount: bigint('deduction_amount', { mode: 'number' }),
    declineReasonKey: text('decline_reason_key'),
    disputeNote: text('dispute_note'),
    /**
     * Who ended the order, set where it moves to DECLINED, EXPIRED, CANCELLED or CANCELLED_REFUNDED: the party
     * who took the action, or 'system' when a timer or the grader closed it. Null while it is live, and on orders
     * that ended before this column existed. It says who acted, not who was at fault: risk checks read it with
     * `endReasonKey` and never treat it alone as a cause (docs/plans/intelligence.md, section 7).
     */
    endedBy: text('ended_by', { enum: ['farmer', 'buyer', 'driver', 'system', 'staff'] }),
    /** Why, as a short code: offer_declined, offer_expired, funding_failed, pickup_window_missed, grade_reject, combined_order_short. */
    endReasonKey: text('end_reason_key'),
    fundingAttempts: bigint('funding_attempts', { mode: 'number' }).notNull().default(0),
    acceptedAt: bigint('accepted_at', { mode: 'number' }),
    fundedAt: bigint('funded_at', { mode: 'number' }),
    pickupConfirmedAt: bigint('pickup_confirmed_at', { mode: 'number' }),
    gradedAt: bigint('graded_at', { mode: 'number' }),
    deliveredAt: bigint('delivered_at', { mode: 'number' }),
    /** When a silent buyer's delivery confirms itself (Phase 3: delivered + 24 h). */
    receiptDueAt: bigint('receipt_due_at', { mode: 'number' }),
    receivedAt: bigint('received_at', { mode: 'number' }),
    settledAt: bigint('settled_at', { mode: 'number' }),
    closedAt: bigint('closed_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('contracts_match_idx').on(t.matchId),
    index('contracts_farmer_idx').on(t.farmerId),
    index('contracts_buyer_idx').on(t.buyerId),
    index('contracts_state_idx').on(t.state),
  ],
);

export const gradings = f2m.table(
  'gradings',
  {
    id: id(),
    contractId: text('contract_id')
      .notNull()
      .references(() => contracts.id),
    lotId: text('lot_id')
      .notNull()
      .references(() => lots.id),
    rubricId: text('rubric_id')
      .notNull()
      .references(() => rubrics.id), // pinned version — disputes re-grade under the same rubric
    attempt: bigint('attempt', { mode: 'number' }).notNull().default(1),
    provider: text('provider', { enum: ['hf', 'mock', 'inspector'] }).notNull(),
    model: text('model'),
    gradeBand: text('grade_band'),
    confidence: doublePrecision('confidence'),
    reasons: text('reasons'), // JSON GradingReason[]
    rawResponse: text('raw_response'),
    status: text('status', { enum: ['pending', 'completed', 'failed', 'disputed', 'resolved'] })
      .notNull()
      .default('pending'),
    /** The photos this grade was given, as a JSON array of photo ids: at most three (GRADING_MAX_IMAGES). */
    photoIds: text('photo_ids'),
    /** sha256 of the rubric id and those photos' bytes. A real reading of the same photos is reused by it. */
    photosHash: text('photos_hash'),
    /** When a real model read the photos: at grading, or the first reading's time when reused. Null for a stand-in or an inspector. */
    readAt: bigint('read_at', { mode: 'number' }),
    /** The grading whose real reading this one reuses (same photos, same rubric), or null. */
    reusedFrom: text('reused_from'),
    createdAt: createdAt(),
  },
  (t) => [index('gradings_contract_idx').on(t.contractId), index('gradings_photos_hash_idx').on(t.photosHash)],
);

export const photos = f2m.table(
  'photos',
  {
    id: id(),
    lotId: text('lot_id')
      .notNull()
      .references(() => lots.id),
    contractId: text('contract_id').references(() => contracts.id),
    gradingId: text('grading_id').references(() => gradings.id),
    path: text('path').notNull(), // relative, posix separators — becomes a URL
    mime: text('mime').notNull(),
    bytes: bigint('bytes', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('photos_lot_idx').on(t.lotId), index('photos_contract_idx').on(t.contractId)],
);

export const payments = f2m.table(
  'payments',
  {
    id: id(),
    contractId: text('contract_id')
      .notNull()
      .references(() => contracts.id),
    jobId: text('job_id').references(() => deliveryJobs.id), // set for transport-fee payments
    direction: text('direction', { enum: ['collection', 'disbursement'] }).notNull(),
    /** What a farmer payout is for (Phase 3): the advance at pickup, or the balance on receipt. Null for holds, driver fees, legacy rows. */
    kind: text('kind', { enum: ['advance', 'balance'] }),
    provider: text('provider', { enum: ['mock', 'manual'] }).notNull(), // a licensed payment provider joins in Phase 6
    providerRef: text('provider_ref').notNull(), // UUID sent as X-Reference-Id — idempotency key
    amount: bigint('amount', { mode: 'number' }).notNull(), // pesewas
    currency: text('currency').notNull(),
    counterpartyMsisdn: text('counterparty_msisdn').notNull(),
    status: text('status', { enum: ['pending', 'successful', 'failed'] }).notNull().default('pending'),
    raw: text('raw'), // last status/callback payload, JSON
    createdAt: createdAt(),
    updatedAt: bigint('updated_at', { mode: 'number' })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (t) => [uniqueIndex('payments_provider_ref_idx').on(t.providerRef), index('payments_contract_idx').on(t.contractId)],
);

export const ledgerEntries = f2m.table(
  'ledger_entries',
  {
    id: id(),
    journalId: text('journal_id').notNull(), // groups a balanced posting — every journal sums to zero
    account: text('account').notNull(), // external:momo | escrow:contract:{id} | farmer:{id}:payable | buyer:{id}:refunds
    debit: bigint('debit', { mode: 'number' }).notNull().default(0), // pesewas; exactly one of debit/credit is non-zero
    credit: bigint('credit', { mode: 'number' }).notNull().default(0),
    contractId: text('contract_id').references(() => contracts.id),
    jobId: text('job_id').references(() => deliveryJobs.id), // set for transport-fee journals
    memoKey: text('memo_key'),
    createdAt: createdAt(),
  },
  (t) => [
    index('ledger_journal_idx').on(t.journalId),
    index('ledger_account_idx').on(t.account),
    index('ledger_contract_idx').on(t.contractId), // an order's ledger, on its page
  ],
);

export const LOT_EVENT_TYPES = [
  'LOT_REGISTERED',
  'LOT_WITHDRAWN',
  'LOT_UPDATED',
  'LOT_SOLD',
  'LOT_EXPIRED',
  'MATCHED',
  'CONTRACT_OFFERED',
  'CONTRACT_ACCEPTED',
  'CONTRACT_DECLINED',
  'OFFER_EXPIRED',
  'FUNDING_FAILED',
  'FUNDS_HELD',
  'PICKUP_CONFIRMED',
  'PHOTO_ADDED',
  'GRADED',
  'DISPUTE_OPENED',
  'DISPUTE_RESOLVED',
  'PAYMENT_RELEASED',
  'REFUNDED',
  'CANCELLED',
  'SETTLED',
  'TRANSPORT_SUGGESTED', // farmer asked for a driver — buyer approves (D-037)
  'TRANSPORT_REQUESTED',
  'DRIVER_ASSIGNED',
  'TRANSPORT_FUNDED',
  'IN_TRANSIT',
  'TRANSPORT_DELIVERED',
  'DRIVER_PAID',
  'TRANSPORT_CANCELLED',
  'VOICE_CALL',
  // Phase 3: delivery milestones, receipt, claims.
  'DRIVER_AT_PICKUP',
  'DRIVER_RELEASED', // the assigned driver gave the job back, or never came
  'DRIVER_DEPARTED',
  'DRIVER_ARRIVED',
  'DELIVERED',
  'RECEIPT_CONFIRMED',
  'CLAIM_RAISED',
  'CLAIM_ANSWERED',
  'CLAIM_RESOLVED',
  // Independent inspection.
  'INSPECTION_REQUESTED',
  'INSPECTED',
] as const;
export type LotEventType = (typeof LOT_EVENT_TYPES)[number];

export const lotEvents = f2m.table(
  'lot_events',
  {
    id: id(),
    lotId: text('lot_id')
      .notNull()
      .references(() => lots.id),
    seq: bigint('seq', { mode: 'number' }).notNull(), // per-lot monotonic — append-only, never updated or deleted
    type: text('type', { enum: LOT_EVENT_TYPES }).notNull(),
    actorType: text('actor_type', { enum: ['farmer', 'buyer', 'system', 'inspector'] }).notNull(),
    actorId: text('actor_id'),
    payload: text('payload'), // JSON
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('lot_events_lot_seq_idx').on(t.lotId, t.seq)],
);

// Published reference prices — what her onions fetch in Techiman before she
// agrees to a number at her gate. Latest-only per (commodity, market); real
// feeds can relax this later.
export const marketPrices = f2m.table(
  'market_prices',
  {
    id: id(),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    market: text('market').notNull(), // proper noun, e.g. 'Techiman', 'Agbogbloshie'
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    pricePerKg: bigint('price_per_kg', { mode: 'number' }).notNull(), // pesewas
    recordedAt: bigint('recorded_at', { mode: 'number' }).notNull(),
  },
  (t) => [uniqueIndex('market_prices_commodity_market_idx').on(t.commodityId, t.market)],
);

// ---- Logistics: the middle-mile bridge ----

/**
 * Every price the platform has ever seen, one row each (D-053). `market_prices`
 * keeps only the latest quote per market, so it cannot show a trend; this is
 * the history behind trends, the fair-price range and the alerts.
 *
 * `source` says how much to trust a row: 'deal' is money that changed hands,
 * 'market' is a survey or feed (WFP, FAO, a partner's file), 'ask' and 'offer'
 * are what people hoped for, 'reference' is seed placeholder data.
 */
export const PRICE_SOURCES = ['deal', 'market', 'ask', 'offer', 'request', 'reference'] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

export const PRICE_OBSERVATION_STATUSES = ['accepted', 'held', 'rejected'] as const;
export type PriceObservationStatus = (typeof PRICE_OBSERVATION_STATUSES)[number];

export const priceObservations = f2m.table(
  'price_observations',
  {
    id: id(),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    regionCode: text('region_code').references(() => regions.code),
    market: text('market'), // proper noun when the price is a market quote
    pricePerKg: bigint('price_per_kg', { mode: 'number' }).notNull(), // pesewas
    source: text('source', { enum: PRICE_SOURCES }).notNull(),
    /** Where a 'market' row came from: 'wfp', 'fpma', 'feed', 'manual'. */
    dataset: text('dataset'),
    /** The thing this price describes (a lot, an offer, a feed row) — lets a changed listing update its row, and an import run twice add nothing. */
    refId: text('ref_id'),
    /**
     * Who reported it, as an opaque key and never a phone number: 'farmer:<id>', 'buyer:<id>',
     * 'deal:<contractId>', 'reporter:<id>', 'feed:<dataset>:<place>'. The daily board counts independent
     * reporters from this. Null on rows from before it existed (each then counts as its own reporter at half weight).
     */
    reporterKey: text('reporter_key'),
    /** 'accepted' counts; 'held' waits for a person to confirm it; 'rejected' never counts. */
    status: text('status', { enum: PRICE_OBSERVATION_STATUSES }).notNull().default('accepted'),
    /** The unit the reporter quoted in (the price per kg is already worked out from it). */
    unitCode: text('unit_code'),
    observedAt: bigint('observed_at', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('price_obs_commodity_time_idx').on(t.commodityId, t.observedAt),
    // The daily board's newest-per-dataset read, and its "recent prices" window.
    index('price_obs_dataset_commodity_time_idx').on(t.dataset, t.commodityId, t.observedAt),
    index('price_obs_time_idx').on(t.observedAt),
    uniqueIndex('price_obs_source_ref_idx').on(t.source, t.refId),
  ],
);

/**
 * What a buyer or farmer asked to be told (D-055). 'listing': tell me when
 * someone lists this crop at or under the price (per kg, pesewas). 'price_above'
 * / 'price_below': tell me when the market price crosses it.
 */
export const WATCH_KINDS = ['listing', 'price_above', 'price_below'] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];

export const priceWatches = f2m.table(
  'price_watches',
  {
    id: id(),
    role: text('role', { enum: ['buyer', 'farmer'] }).notNull(),
    ownerId: text('owner_id').notNull(), // buyers.id or farmers.id, by role
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    regionCode: text('region_code').references(() => regions.code), // null = anywhere in Ghana
    kind: text('kind', { enum: WATCH_KINDS }).notNull(),
    thresholdPerKg: bigint('threshold_per_kg', { mode: 'number' }).notNull(), // pesewas
    lastNotifiedAt: bigint('last_notified_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [index('price_watches_owner_idx').on(t.role, t.ownerId), index('price_watches_commodity_idx').on(t.commodityId)],
);

/**
 * Every alert we sent, so the same news never reaches the same person twice
 * and nobody is texted more than a few times a day (D-055).
 */
export const alertLog = f2m.table(
  'alert_log',
  {
    id: id(),
    kind: text('kind').notNull(), // 'lot_match', 'request_nearby', 'price_move', 'watch_price', 'watch_listing'
    recipient: text('recipient').notNull(), // 'buyer:<id>' or 'farmer:<id>'
    subject: text('subject').notNull(), // the lot, request or crop-and-week it was about
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('alert_log_once_idx').on(t.kind, t.recipient, t.subject),
    index('alert_log_recipient_idx').on(t.recipient, t.createdAt),
  ],
);

export const vehicleClasses = f2m.table('vehicle_classes', {
  code: text('code').primaryKey(), // tricycle | van | light_truck
  nameKey: text('name_key').notNull(),
  capacityKg: doublePrecision('capacity_kg').notNull(),
  baseFee: bigint('base_fee', { mode: 'number' }).notNull(), // pesewas
  perKmRate: bigint('per_km_rate', { mode: 'number' }).notNull(), // pesewas per km
  sortOrder: bigint('sort_order', { mode: 'number' }).notNull().default(100),
});

export const drivers = f2m.table(
  'drivers',
  {
    id: id(),
    phone: text('phone').notNull(), // E.164 — the USSD identity, same as farmers
    name: text('name').notNull(),
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    gpsLat: doublePrecision('gps_lat'), // home base; region centroid fallback
    gpsLng: doublePrecision('gps_lng'),
    momoMsisdn: text('momo_msisdn').notNull(),
    locale: text('locale').notNull().default('en'),
    vehicleClassCode: text('vehicle_class_code')
      .notNull()
      .references(() => vehicleClasses.code),
    pinHash: text('pin_hash'), // 4-digit PIN set at USSD registration; web-registered drivers have none (D-047)
    active: boolean('active').notNull().default(true), // the ONLINE/OFFLINE availability toggle
    routeRegions: text('route_regions').notNull().default('[]'), // JSON region codes served; empty = anywhere
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('drivers_phone_idx').on(t.phone)],
);

export const DELIVERY_JOB_STATES = [
  'REQUESTED',
  'NO_DRIVER',
  'ASSIGNED',
  'FUNDING_FAILED',
  'FUNDS_HELD',
  'PICKED_UP',
  'ARRIVED', // the driver is at the destination (Phase 3) — the buyer confirms receipt next
  'DELIVERED',
  'PAID',
  'CANCELLED',
  'CANCELLED_REFUNDED',
] as const;
export type DeliveryJobState = (typeof DELIVERY_JOB_STATES)[number];

export const deliveryJobs = f2m.table(
  'delivery_jobs',
  {
    id: id(),
    jobCode: text('job_code').notNull(), // human short code read over USSD, e.g. DLV-7Q2K
    contractId: text('contract_id')
      .notNull()
      .references(() => contracts.id),
    lotId: text('lot_id')
      .notNull()
      .references(() => lots.id),
    buyerId: text('buyer_id') // the requester and payer
      .notNull()
      .references(() => buyers.id),
    farmerId: text('farmer_id')
      .notNull()
      .references(() => farmers.id),
    driverId: text('driver_id').references(() => drivers.id),
    vehicleClassCode: text('vehicle_class_code')
      .notNull()
      .references(() => vehicleClasses.code),
    distanceKm: doublePrecision('distance_km').notNull(), // frozen at request time
    quoteAmount: bigint('quote_amount', { mode: 'number' }).notNull(), // pesewas, frozen = base + perKm × km
    pickupLat: doublePrecision('pickup_lat').notNull(),
    pickupLng: doublePrecision('pickup_lng').notNull(),
    dropoffLat: doublePrecision('dropoff_lat').notNull(),
    dropoffLng: doublePrecision('dropoff_lng').notNull(),
    // The driver's latest shared position, only while the job is on the road (domain/tracking.ts).
    driverLat: doublePrecision('driver_lat'),
    driverLng: doublePrecision('driver_lng'),
    driverSeenAt: bigint('driver_seen_at', { mode: 'number' }),
    // Set when the driver turns sharing off mid-trip, so the others can be told.
    driverStoppedAt: bigint('driver_stopped_at', { mode: 'number' }),
    state: text('state', { enum: DELIVERY_JOB_STATES }).notNull().default('REQUESTED'),
    fundingAttempts: bigint('funding_attempts', { mode: 'number' }).notNull().default(0),
    assignedAt: bigint('assigned_at', { mode: 'number' }),
    fundedAt: bigint('funded_at', { mode: 'number' }),
    pickedUpAt: bigint('picked_up_at', { mode: 'number' }),
    deliveredAt: bigint('delivered_at', { mode: 'number' }),
    paidAt: bigint('paid_at', { mode: 'number' }),
    closedAt: bigint('closed_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('delivery_jobs_code_idx').on(t.jobCode),
    index('delivery_jobs_contract_idx').on(t.contractId),
    index('delivery_jobs_driver_idx').on(t.driverId),
    index('delivery_jobs_state_idx').on(t.state),
  ],
);

// One shot per (job, driver) — mirrors the matches rule (D-016).
export const deliveryJobOffers = f2m.table(
  'delivery_job_offers',
  {
    id: id(),
    jobId: text('job_id')
      .notNull()
      .references(() => deliveryJobs.id),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id),
    offeredAt: bigint('offered_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    status: text('status', { enum: ['offered', 'accepted', 'declined', 'expired'] }).notNull().default('offered'),
  },
  (t) => [uniqueIndex('delivery_job_offers_job_driver_idx').on(t.jobId, t.driverId)],
);

// SMS outbox — "we will text you" made true. Messages are resolved into the
// recipient's locale at queue time; the sweep delivers via the configured
// provider (mock offline, Africa's Talking when the key lands).
export const notifications = f2m.table(
  'notifications',
  {
    id: id(),
    phone: text('phone').notNull(), // E.164
    templateKey: text('template_key').notNull(),
    message: text('message').notNull(),
    contractId: text('contract_id').references(() => contracts.id),
    lotId: text('lot_id').references(() => lots.id),
    // 'sending' = a server has claimed it and is talking to the carrier (sent_at is then when
    // that began). A text column, so the extra value needs no migration.
    status: text('status', { enum: ['pending', 'sending', 'sent', 'failed'] }).notNull().default('pending'),
    provider: text('provider'),
    error: text('error'),
    createdAt: createdAt(),
    sentAt: bigint('sent_at', { mode: 'number' }),
  },
  (t) => [index('notifications_phone_idx').on(t.phone), index('notifications_status_idx').on(t.status)],
);

// Outbound IVR calls — the deep-accessibility layer. One call = one flow bound
// to one contract; per-call node cursor, no session table needed (D-027).
export const VOICE_CALL_STATUSES = ['pending', 'placing', 'in_progress', 'completed', 'failed', 'no_answer'] as const;
export type VoiceCallStatus = (typeof VOICE_CALL_STATUSES)[number];

export const voiceCalls = f2m.table(
  'voice_calls',
  {
    id: id(),
    phone: text('phone').notNull(),
    locale: text('locale').notNull().default('en'),
    // 'listing' = a guided voice listing (Phase 2), 'line' = a farmer calling
    // the listing line: sell, hear and change listings, answer offers.
    flow: text('flow', { enum: ['offer', 'grade', 'bridge', 'bid', 'listing', 'line', 'claim'] }).notNull(), // 'claim' = a buyer's claim read to the farmer (Phase 3)
    direction: text('direction', { enum: ['outbound', 'inbound'] }).notNull().default('outbound'),
    /** The call's memory between answers (Phase 2): a listing draft, the offer being heard, retries. JSON. */
    state: text('state'),
    contractId: text('contract_id').references(() => contracts.id),
    offerId: text('offer_id').references(() => offers.id), // the 'bid' flow: hear an offer thread's proposal (Phase 1)
    currentNode: text('current_node'),
    status: text('status', { enum: VOICE_CALL_STATUSES }).notNull().default('pending'),
    attempts: bigint('attempts', { mode: 'number' }).notNull().default(0),
    providerRef: text('provider_ref'),
    sessionRef: text('session_ref'), // the gateway's call session id
    outcome: text('outcome'), // JSON: { digits?, result? }
    lastAttemptAt: bigint('last_attempt_at', { mode: 'number' }),
    createdAt: createdAt(),
    updatedAt: bigint('updated_at', { mode: 'number' })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (t) => [index('voice_calls_status_idx').on(t.status), index('voice_calls_phone_idx').on(t.phone)],
);

// Buyer in-app notification center — read/unread semantics, distinct from the
// SMS delivery outbox (D-026). Message resolved at queue time, same archival
// principle as SMS.
export const buyerNotifications = f2m.table(
  'buyer_notifications',
  {
    id: id(),
    buyerId: text('buyer_id')
      .notNull()
      .references(() => buyers.id),
    templateKey: text('template_key').notNull(),
    message: text('message').notNull(),
    contractId: text('contract_id').references(() => contracts.id),
    lotId: text('lot_id').references(() => lots.id),
    demandId: text('demand_id').references(() => demands.id),
    jobId: text('job_id').references(() => deliveryJobs.id),
    readAt: bigint('read_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [index('buyer_notifications_buyer_idx').on(t.buyerId, t.readAt)],
);

// Voice listings (D-038): one open-ended call = one row — the audio ref, what
// ASR heard, what MT made of it, what the parser extracted, and the lot it
// became. The audit trail for "the AI listed this for me".
export const voiceListings = f2m.table(
  'voice_listings',
  {
    id: id(),
    phone: text('phone').notNull(),
    farmerId: text('farmer_id').references(() => farmers.id),
    audioRef: text('audio_ref'), // recording URL from the gateway; null in mock
    transcript: text('transcript'),
    translatedText: text('translated_text'),
    locale: text('locale').notNull().default('en'),
    parsed: text('parsed'), // JSON ParsedListing
    lotId: text('lot_id').references(() => lots.id),
    status: text('status', { enum: ['recorded', 'listed', 'failed'] })
      .notNull()
      .default('recorded'),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [index('voice_listings_phone_idx').on(t.phone)],
);

/**
 * Offer threads (Phase 1): one negotiation between one buyer and one farmer
 * about one listing, whoever started it — a buyer bid, a farmer answering a
 * buyer request, or the matching engine. The current proposal lives on the
 * row; every move is an offer_events row.
 */
export const OFFER_STATUSES = ['open', 'accepted', 'rejected', 'withdrawn', 'expired'] as const;
export const offers = f2m.table(
  'offers',
  {
    id: id(),
    lotId: text('lot_id')
      .notNull()
      .references(() => lots.id),
    buyerId: text('buyer_id')
      .notNull()
      .references(() => buyers.id),
    farmerId: text('farmer_id')
      .notNull()
      .references(() => farmers.id),
    demandId: text('demand_id').references(() => demands.id), // set when it started from a buyer request
    // The group that put this listing forward for a combined order. The offer stays the farmer's own.
    organisationId: text('organisation_id').references(() => organisations.id),
    status: text('status', { enum: OFFER_STATUSES }).notNull().default('open'),
    turn: text('turn', { enum: ['buyer', 'farmer'] }), // who must act; null once closed
    units: doublePrecision('units').notNull(), // in the listing's unit
    pricePerUnit: bigint('price_per_unit', { mode: 'number' }).notNull(), // pesewas
    proposedBy: text('proposed_by', { enum: ['buyer', 'farmer'] }).notNull(),
    proposedAt: bigint('proposed_at', { mode: 'number' }).notNull(),
    expiresAt: bigint('expires_at', { mode: 'number' }), // the current proposal lapses then
    // Request-started threads hold this many kg of the request so the engine never over-buys.
    heldDemandKg: doublePrecision('held_demand_kg').notNull().default(0),
    contractId: text('contract_id').references(() => contracts.id),
    reminderSentAt: bigint('reminder_sent_at', { mode: 'number' }), // the "someone is waiting for your answer" SMS for this proposal
    createdAt: createdAt(),
    updatedAt: bigint('updated_at', { mode: 'number' })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (t) => [
    index('offers_lot_idx').on(t.lotId),
    index('offers_buyer_idx').on(t.buyerId),
    index('offers_farmer_idx').on(t.farmerId),
    index('offers_status_idx').on(t.status),
    // A request's offers (its page, and the matcher once per request) and an order's own offer (its trace).
    index('offers_demand_idx').on(t.demandId),
    index('offers_contract_idx').on(t.contractId),
  ],
);

export const offerEvents = f2m.table(
  'offer_events',
  {
    id: id(),
    offerId: text('offer_id')
      .notNull()
      .references(() => offers.id),
    by: text('by', { enum: ['buyer', 'farmer', 'system'] }).notNull(),
    // 'agree': a farmer's yes to be part of a combined order. Not a sale yet.
    action: text('action', { enum: ['bid', 'counter', 'agree', 'accept', 'reject', 'withdraw', 'expire'] }).notNull(),
    units: doublePrecision('units'),
    pricePerUnit: bigint('price_per_unit', { mode: 'number' }),
    channel: text('channel', { enum: ['web', 'ussd', 'ivr', 'system'] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('offer_events_offer_idx').on(t.offerId)],
);

/**
 * Farmer groups, cooperatives and agents acting for farmers (docs/specs/groups.md).
 * A group owns no produce and is paid nothing: it only knows who joined it, and which
 * of its members' own offers it put forward. An aggregator who buys is a buyer, not this.
 */
export const ORGANISATION_KINDS = ['cooperative', 'farmer_group', 'association', 'agent'] as const;
export const organisations = f2m.table(
  'organisations',
  {
    id: id(),
    name: text('name').notNull(),
    kind: text('kind', { enum: ORGANISATION_KINDS }).notNull(),
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    community: text('community'),
    /** Who is authorised to act for the group: one farmer login, the person who created it. */
    representativeFarmerId: text('representative_farmer_id')
      .notNull()
      .references(() => farmers.id),
    verifiedAt: bigint('verified_at', { mode: 'number' }),
    verifiedBy: text('verified_by'),
    closedAt: bigint('closed_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [index('organisations_representative_idx').on(t.representativeFarmerId)],
);

/** One row per invitation, so what a farmer agreed to, and when, is kept. */
export const MEMBERSHIP_STATUSES = ['invited', 'active', 'declined', 'left', 'removed'] as const;
export const organisationMembers = f2m.table(
  'organisation_members',
  {
    id: id(),
    organisationId: text('organisation_id')
      .notNull()
      .references(() => organisations.id),
    farmerId: text('farmer_id')
      .notNull()
      .references(() => farmers.id),
    status: text('status', { enum: MEMBERSHIP_STATUSES }).notNull().default('invited'),
    invitedAt: bigint('invited_at', { mode: 'number' }).notNull(),
    answeredAt: bigint('answered_at', { mode: 'number' }), // the farmer's own yes or no
    answerChannel: text('answer_channel', { enum: ['web', 'ussd'] }),
    endedAt: bigint('ended_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('organisation_members_farmer_idx').on(t.farmerId),
    uniqueIndex('organisation_members_open_idx')
      .on(t.organisationId, t.farmerId)
      .where(sql`status in ('invited', 'active')`),
  ],
);

export const ussdSessions = f2m.table('ussd_sessions', {
  sessionId: text('session_id').primaryKey(), // the gateway's sessionId
  phone: text('phone').notNull(),
  screen: text('screen').notNull(),
  ctx: text('ctx').notNull().default('{}'), // JSON — partial form data, pagination cursors, selected ids
  updatedAt: bigint('updated_at', { mode: 'number' })
    .notNull()
    .$defaultFn(() => Date.now()),
}, (t) => [
  // A fresh dial looks for this phone's half-done session to offer back (and clears its older ones).
  index('ussd_sessions_phone_idx').on(t.phone),
]);

export type Farmer = typeof farmers.$inferSelect;
export type Buyer = typeof buyers.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Commodity = typeof commodities.$inferSelect;
export type Unit = typeof units.$inferSelect;
export type Rubric = typeof rubrics.$inferSelect;
export type Lot = typeof lots.$inferSelect;
export type Demand = typeof demands.$inferSelect;
export type Match = typeof matches.$inferSelect;
export type Contract = typeof contracts.$inferSelect;
export type Grading = typeof gradings.$inferSelect;
export type Photo = typeof photos.$inferSelect;
export type Payment = typeof payments.$inferSelect;
export type LedgerEntry = typeof ledgerEntries.$inferSelect;
export type LotEvent = typeof lotEvents.$inferSelect;
export type UssdSession = typeof ussdSessions.$inferSelect;
export type Region = typeof regions.$inferSelect;
export type MarketPrice = typeof marketPrices.$inferSelect;
export type PriceObservation = typeof priceObservations.$inferSelect;
export type PriceWatch = typeof priceWatches.$inferSelect;
export type AlertLogRow = typeof alertLog.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type VehicleClass = typeof vehicleClasses.$inferSelect;
export type BuyerNotification = typeof buyerNotifications.$inferSelect;
export type VoiceCall = typeof voiceCalls.$inferSelect;
export type VoiceListing = typeof voiceListings.$inferSelect;
export type Driver = typeof drivers.$inferSelect;
export type DeliveryJob = typeof deliveryJobs.$inferSelect;
export type DeliveryJobOffer = typeof deliveryJobOffers.$inferSelect;
export type Offer = typeof offers.$inferSelect;
export type Organisation = typeof organisations.$inferSelect;
export type OrganisationMember = typeof organisationMembers.$inferSelect;
export type OfferEvent = typeof offerEvents.$inferSelect;

/**
 * A buyer's claim on a delivered order (Phase 3, vision §20): what is wrong,
 * the deduction the buyer proposes, the farmer's answer, and F2M's review.
 * Every claim is reviewed — an accepted one as an audit, a refused one for a
 * decision on the disputed amount.
 */
export const CLAIM_REASONS = ['short_weight', 'quality', 'damaged', 'late', 'not_delivered', 'other'] as const;
export const CLAIM_STATUSES = ['awaiting_farmer', 'accepted', 'awaiting_review', 'resolved'] as const;
export const orderClaims = f2m.table(
  'order_claims',
  {
    id: id(),
    contractId: text('contract_id')
      .notNull()
      .references(() => contracts.id),
    buyerId: text('buyer_id')
      .notNull()
      .references(() => buyers.id),
    reason: text('reason', { enum: CLAIM_REASONS }).notNull(),
    note: text('note'),
    proposedDeduction: bigint('proposed_deduction', { mode: 'number' }).notNull(), // pesewas, ≤ what was still held
    status: text('status', { enum: CLAIM_STATUSES }).notNull().default('awaiting_farmer'),
    farmerAnswer: text('farmer_answer', { enum: ['accepted', 'refused', 'no_answer'] }),
    answerDueAt: bigint('answer_due_at', { mode: 'number' }).notNull(),
    answeredAt: bigint('answered_at', { mode: 'number' }),
    /** F2M's decision (Phase 4 admin; the simulator route until then). */
    finalDeduction: bigint('final_deduction', { mode: 'number' }),
    reviewStatus: text('review_status', { enum: ['pending', 'reviewed'] }).notNull().default('pending'),
    reviewNote: text('review_note'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: bigint('reviewed_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [index('order_claims_contract_idx').on(t.contractId), index('order_claims_status_idx').on(t.status)],
);
export type OrderClaim = typeof orderClaims.$inferSelect;

/**
 * What F2M has checked about a farmer, buyer or driver (concept doc: "Register and verify").
 * Append-only: the newest row for a person is their standing, and the older ones are the record
 * of how it changed and who changed it. A person with no row is "unverified".
 */
export const VERIFICATION_LEVELS = ['unverified', 'partly', 'verified'] as const;
export const VERIFICATION_CHECKS = ['phone', 'identity', 'momo_name', 'location', 'references'] as const;
export const verifications = f2m.table(
  'verifications',
  {
    id: id(),
    subjectKind: text('subject_kind', { enum: ['farmer', 'buyer', 'driver'] }).notNull(),
    subjectId: text('subject_id').notNull(),
    level: text('level', { enum: VERIFICATION_LEVELS }).notNull(),
    checks: text('checks').notNull().default('[]'), // JSON list of VERIFICATION_CHECKS that were done
    note: text('note'),
    reviewedBy: text('reviewed_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('verifications_subject_idx').on(t.subjectKind, t.subjectId, t.createdAt)],
);
export type Verification = typeof verifications.$inferSelect;

/**
 * A rating one party of a finished order gives another (concept doc: ratings). One per
 * rater, person rated and order, and it cannot be changed: it is tied to a real, delivered
 * trade, so it cannot be faked by someone who never dealt with the person.
 */
export const ratings = f2m.table(
  'ratings',
  {
    id: id(),
    contractId: text('contract_id')
      .notNull()
      .references(() => contracts.id),
    raterKind: text('rater_kind', { enum: ['farmer', 'buyer', 'driver'] }).notNull(),
    raterId: text('rater_id').notNull(),
    rateeKind: text('ratee_kind', { enum: ['farmer', 'buyer', 'driver'] }).notNull(),
    rateeId: text('ratee_id').notNull(),
    stars: integer('stars').notNull(), // 1..5
    comment: text('comment'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('ratings_once_idx').on(t.contractId, t.raterKind, t.raterId, t.rateeKind, t.rateeId),
    index('ratings_ratee_idx').on(t.rateeKind, t.rateeId),
  ],
);
export type Rating = typeof ratings.$inferSelect;

/**
 * A complaint or request for help (concept doc 7.10: "a reference, status, evidence record,
 * responsible reviewer and escalation path"). It never moves money: money disputes on a delivery
 * are order claims. support_case_events is the evidence record, append-only.
 */
export const CASE_CATEGORIES = ['payment', 'quality', 'delivery', 'fraud', 'cancellation', 'other'] as const;
export const CASE_STATUSES = ['open', 'in_review', 'escalated', 'resolved'] as const;
export const supportCases = f2m.table(
  'support_cases',
  {
    id: id(),
    reference: text('reference').notNull(), // short, read out over the phone: F2M-C-7KQ4M
    reporterKind: text('reporter_kind', { enum: ['farmer', 'buyer', 'driver'] }).notNull(),
    reporterId: text('reporter_id').notNull(),
    category: text('category', { enum: CASE_CATEGORIES }).notNull(),
    contractId: text('contract_id').references(() => contracts.id),
    channel: text('channel', { enum: ['web', 'ussd'] }).notNull(),
    status: text('status', { enum: CASE_STATUSES }).notNull().default('open'),
    assignee: text('assignee'), // the reviewer working on it
    createdAt: createdAt(),
    updatedAt: bigint('updated_at', { mode: 'number' })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (t) => [uniqueIndex('support_cases_reference_idx').on(t.reference), index('support_cases_reporter_idx').on(t.reporterKind, t.reporterId), index('support_cases_status_idx').on(t.status)],
);
export type SupportCase = typeof supportCases.$inferSelect;

export const supportCaseEvents = f2m.table(
  'support_case_events',
  {
    id: id(),
    caseId: text('case_id')
      .notNull()
      .references(() => supportCases.id),
    actor: text('actor').notNull(), // 'reporter' or 'admin:<user id>'
    kind: text('kind', { enum: ['opened', 'note', 'status'] }).notNull(),
    text: text('text'),
    toStatus: text('to_status', { enum: CASE_STATUSES }),
    /** False for a reviewer's private note: the reporter never sees it. */
    visibleToReporter: boolean('visible_to_reporter').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index('support_case_events_case_idx').on(t.caseId, t.createdAt)],
);
export type SupportCaseEvent = typeof supportCaseEvents.$inferSelect;

/** Refunds a reviewer sent by hand on the pilot rail, with the MoMo reference that proves it. */
export const refundRecords = f2m.table(
  'refund_records',
  {
    id: id(),
    contractId: text('contract_id')
      .notNull()
      .references(() => contracts.id),
    buyerId: text('buyer_id')
      .notNull()
      .references(() => buyers.id),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    reference: text('reference').notNull(),
    note: text('note'),
    recordedBy: text('recorded_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('refund_records_contract_idx').on(t.contractId)],
);

/**
 * People F2M appoints to grade produce independently (concept doc §7.3). A reviewer adds them by
 * their Supabase user id; it is not a trading role.
 */
export const inspectors = f2m.table(
  'inspectors',
  {
    id: id(),
    authUserId: text('auth_user_id').notNull(),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    regionCode: text('region_code').notNull(),
    /** What qualifies them, as the reviewer recorded it. Shown to the people they inspect for. */
    credentials: text('credentials').notNull(),
    active: boolean('active').notNull().default(true),
    addedBy: text('added_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('inspectors_auth_user_idx').on(t.authUserId)],
);
export type Inspector = typeof inspectors.$inferSelect;

export const INSPECTION_STATUSES = ['requested', 'assigned', 'done', 'cancelled'] as const;

/** One request for an independent check of an order, and what the inspector found. */
export const inspections = f2m.table(
  'inspections',
  {
    id: id(),
    contractId: text('contract_id')
      .notNull()
      .references(() => contracts.id),
    requestedByKind: text('requested_by_kind', { enum: ['buyer', 'farmer'] }).notNull(),
    requestedById: text('requested_by_id').notNull(),
    channel: text('channel', { enum: ['web', 'ussd'] }).notNull(),
    reason: text('reason'),
    status: text('status', { enum: INSPECTION_STATUSES }).notNull().default('requested'),
    inspectorId: text('inspector_id').references(() => inspectors.id),
    /** Until then the AI grade can be made to wait for the inspector. */
    dueAt: bigint('due_at', { mode: 'number' }).notNull(),
    /** Set when the farmer appeals a disputed grade to an inspector: the AI re-grade waits until then. */
    appealDueAt: bigint('appeal_due_at', { mode: 'number' }),
    completedAt: bigint('completed_at', { mode: 'number' }),
    gradeBand: text('grade_band'),
    // Measurements, kept apart from what was judged by eye. Empty when not measured.
    measuredKg: doublePrecision('measured_kg'),
    moisturePercent: doublePrecision('moisture_percent'),
    sampleNote: text('sample_note'),
    observations: text('observations'),
    /** True when this finding became the order's grade; false when it is evidence only. */
    appliedAsGrade: boolean('applied_as_grade').notNull().default(false),
    cancelReason: text('cancel_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('inspections_contract_idx').on(t.contractId),
    index('inspections_status_idx').on(t.status),
    index('inspections_inspector_idx').on(t.inspectorId),
    uniqueIndex('inspections_one_open_idx')
      .on(t.contractId)
      .where(sql`status in ('requested', 'assigned')`),
  ],
);
export type Inspection = typeof inspections.$inferSelect;

/** Which version of the privacy notice a person agreed to, and where. Append-only. */
export const consents = f2m.table(
  'consents',
  {
    id: id(),
    subjectKind: text('subject_kind', { enum: ['farmer', 'buyer', 'driver'] }).notNull(),
    subjectId: text('subject_id').notNull(),
    version: text('version').notNull(),
    channel: text('channel', { enum: ['web', 'ussd', 'ivr'] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('consents_subject_idx').on(t.subjectKind, t.subjectId)],
);

/** A person asking for their data to be removed. A reviewer completes it (domain/privacy.ts). */
export const deletionRequests = f2m.table(
  'deletion_requests',
  {
    id: id(),
    subjectKind: text('subject_kind', { enum: ['farmer', 'buyer', 'driver'] }).notNull(),
    subjectId: text('subject_id').notNull(),
    channel: text('channel', { enum: ['web', 'ussd'] }).notNull(),
    status: text('status', { enum: ['pending', 'cancelled', 'completed'] }).notNull().default('pending'),
    decidedBy: text('decided_by'),
    decidedAt: bigint('decided_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [index('deletion_requests_subject_idx').on(t.subjectKind, t.subjectId), index('deletion_requests_status_idx').on(t.status)],
);
export type DeletionRequest = typeof deletionRequests.$inferSelect;

/**
 * Small facts the server must remember between requests (docs/HOSTING.md):
 * on serverless no module variable survives from one call to the next, so
 * "when did we last pull the price feed" lives here.
 */
export const settings = f2m.table('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

// A driver who left an accepted job (D-064). Points build up to a pause in new offers.
export const driverStrikes = f2m.table(
  'driver_strikes',
  {
    id: id(),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id),
    jobId: text('job_id')
      .notNull()
      .references(() => deliveryJobs.id),
    kind: text('kind', { enum: ['dropped', 'no_show'] }).notNull(),
    waivedAt: bigint('waived_at', { mode: 'number' }),
    waivedBy: text('waived_by'),
    createdAt: createdAt(),
  },
  (t) => [index('driver_strikes_driver_idx').on(t.driverId)],
);
export type DriverStrike = typeof driverStrikes.$inferSelect;

/**
 * People F2M pays or asks to report what a crop is fetching in their market (docs/plans/intelligence.md,
 * section 4). Modelled like inspectors: a reviewer appoints them, by phone (USSD) and optionally by web
 * login. Their weight on the daily board starts low and ramps up (domain/priceReporters.ts).
 */
export const PRICE_REPORTER_KINDS = ['agent', 'aggregator', 'driver', 'queen'] as const;
export type PriceReporterKind = (typeof PRICE_REPORTER_KINDS)[number];

export const priceReporters = f2m.table(
  'price_reporters',
  {
    id: id(),
    /** The Supabase user id of their web login, when they have one. USSD-only reporters have none. */
    authUserId: text('auth_user_id'),
    phone: text('phone').notNull(), // E.164 — the USSD identity
    name: text('name').notNull(),
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    kind: text('kind', { enum: PRICE_REPORTER_KINDS }).notNull(),
    /** When their weight started to ramp up, ms. */
    rampStart: bigint('ramp_start', { mode: 'number' }).notNull(),
    /** 0..1, set by a reviewer from how their reports compare with others. Weight uses it between 0.5 and 1. */
    reliability: doublePrecision('reliability').notNull().default(0.5),
    status: text('status', { enum: ['active', 'paused'] }).notNull().default('active'),
    addedBy: text('added_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('price_reporters_phone_idx').on(t.phone), uniqueIndex('price_reporters_auth_user_idx').on(t.authUserId)],
);
export type PriceReporter = typeof priceReporters.$inferSelect;

/** Append-only: who added, paused, rescored a reporter, or decided a held report, and why. Never updated or deleted. */
export const priceReporterEvents = f2m.table(
  'price_reporter_events',
  {
    id: id(),
    reporterId: text('reporter_id').references(() => priceReporters.id),
    observationId: text('observation_id').references(() => priceObservations.id),
    action: text('action').notNull(), // 'added', 'paused', 'resumed', 'reliability', 'report_accepted', 'report_rejected'
    actor: text('actor').notNull(), // 'admin:<authUserId>'
    note: text('note').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('price_reporter_events_reporter_idx').on(t.reporterId)],
);

/**
 * Every outlook F2M issues, kept so that we can later mark each with what actually happened and
 * publish our own accuracy (docs/plans/intelligence.md, section 5). Written when the outlook is
 * issued, filled in ('actual', 'resolved_at') when its target date has passed. One row per outlook.
 */
export const FORECAST_KINDS = ['price', 'supply', 'demand'] as const;
export type ForecastKind = (typeof FORECAST_KINDS)[number];

export const forecastLog = f2m.table(
  'forecast_log',
  {
    id: id(),
    kind: text('kind', { enum: FORECAST_KINDS }).notNull(),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    regionCode: text('region_code').references(() => regions.code),
    /** Which method produced it, e.g. 'seasonal-ratio-v1'. */
    method: text('method').notNull(),
    /** 'ok', 'not_enough_data', 'no_better_than_baseline', 'stale', 'not_applicable'. */
    status: text('status').notNull(),
    issuedAt: bigint('issued_at', { mode: 'number' }).notNull(),
    /** The moment the outlook is about (end of the horizon), ms. */
    targetAt: bigint('target_at', { mode: 'number' }).notNull(),
    /** Pesewas per kg for a price outlook; kilograms for supply and demand. Null when none was given. */
    point: bigint('point', { mode: 'number' }),
    low: bigint('low', { mode: 'number' }),
    high: bigint('high', { mode: 'number' }),
    /** The nominal coverage of low..high, e.g. 0.8. */
    intervalLevel: doublePrecision('interval_level'),
    /** What the same-day "naive" baseline said, so skill can be scored later. */
    baselinePoint: bigint('baseline_point', { mode: 'number' }),
    /** Where the outlook was when issued, for the direction count: 'up', 'down' or 'flat'. */
    direction: text('direction'),
    /** The whole outlook as served, JSON. */
    payload: text('payload').notNull().default('{}'),
    actual: bigint('actual', { mode: 'number' }),
    resolvedAt: bigint('resolved_at', { mode: 'number' }),
    createdAt: createdAt(),
  },
  (t) => [index('forecast_log_commodity_idx').on(t.commodityId, t.issuedAt), index('forecast_log_open_idx').on(t.resolvedAt)],
);
export type ForecastLogRow = typeof forecastLog.$inferSelect;

/**
 * When each published source (the MoFA price file, WFP on HDX, the World Bank series) was last fetched,
 * and what the newest date in its data was. The board reads it to say "last updated" and "data through".
 * A failed fetch records its error here and leaves the last good data in place.
 */
export const sourceFetches = f2m.table('source_fetches', {
  source: text('source').primaryKey(), // 'mofa-srid', 'wfp-hdx', 'worldbank'
  lastRunAt: bigint('last_run_at', { mode: 'number' }),
  lastOkAt: bigint('last_ok_at', { mode: 'number' }),
  lastRows: bigint('last_rows', { mode: 'number' }),
  /** The newest observation date in the data, ISO yyyy-mm-dd. */
  lastDataDate: text('last_data_date'),
  /** What went wrong the last time, in words; never a URL with a token in it. */
  lastError: text('last_error'),
});
export type SourceFetch = typeof sourceFetches.$inferSelect;

/**
 * What a farmer says she will have to sell, asked by USSD ("Will you have maize to sell? Next month /
 * In two months / Not planting") and shown only as a summary labelled "farmers say" once enough farmers
 * have answered (domain/supplyOutlook.ts). A newer answer for the same crop and month supersedes the old
 * one, which stays on record. docs/plans/intelligence.md, section 5.
 */
export const SUPPLY_INTENTION_STATUSES = ['planned', 'not_planting', 'superseded'] as const;
export type SupplyIntentionStatus = (typeof SUPPLY_INTENTION_STATUSES)[number];

export const supplyIntentions = f2m.table(
  'supply_intentions',
  {
    id: id(),
    farmerId: text('farmer_id')
      .notNull()
      .references(() => farmers.id),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    regionCode: text('region_code')
      .notNull()
      .references(() => regions.code),
    /** Kilograms the farmer expects to have; 0 for "not planting". */
    expectedKg: doublePrecision('expected_kg').notNull().default(0),
    /** The month she expects to have it, 'YYYY-MM' (UTC). */
    expectedMonth: text('expected_month').notNull(),
    status: text('status', { enum: SUPPLY_INTENTION_STATUSES }).notNull().default('planned'),
    createdAt: createdAt(),
  },
  (t) => [index('supply_intentions_farmer_idx').on(t.farmerId, t.commodityId), index('supply_intentions_crop_month_idx').on(t.commodityId, t.expectedMonth)],
);
export type SupplyIntention = typeof supplyIntentions.$inferSelect;

/**
 * Sowing, harvest and lean-season months, curated by hand from sources a person read (never scraped, never
 * guessed): each row carries where it was read and on what date. `zone` is 'north' (one rainy season) or
 * 'south' (two); null means the source does not say. `commodityId` null means "cereals" or "the whole
 * country" as the source words it, in `note`. A month may be missing when the source gives only one end
 * ("harvest ends in September"). The outlook reads it as a plausibility note, never as a volume.
 */
export const CROP_CALENDAR_KINDS = ['sowing', 'harvest', 'lean'] as const;
export type CropCalendarKind = (typeof CROP_CALENDAR_KINDS)[number];

export const cropCalendar = f2m.table(
  'crop_calendar',
  {
    id: id(),
    zone: text('zone', { enum: ['north', 'south'] }),
    regionCode: text('region_code').references(() => regions.code),
    commodityId: text('commodity_id').references(() => commodities.id),
    kind: text('kind', { enum: CROP_CALENDAR_KINDS }).notNull(),
    /** Calendar months 1 to 12; either may be null when the source gives only one end. */
    monthFrom: bigint('month_from', { mode: 'number' }),
    monthTo: bigint('month_to', { mode: 'number' }),
    sourceTitle: text('source_title').notNull(),
    sourceUrl: text('source_url').notNull(),
    /** The day a person read the source, ISO yyyy-mm-dd. */
    readOn: text('read_on').notNull(),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [index('crop_calendar_commodity_idx').on(t.commodityId)],
);
export type CropCalendarRow = typeof cropCalendar.$inferSelect;

/** A staff switch that hides one kind of outlook for one crop (a kill switch with a reason). One row per crop and kind. */
export const outlookSwitches = f2m.table(
  'outlook_switches',
  {
    id: id(),
    commodityId: text('commodity_id')
      .notNull()
      .references(() => commodities.id),
    kind: text('kind', { enum: FORECAST_KINDS }).notNull(),
    suppressed: boolean('suppressed').notNull().default(true),
    note: text('note').notNull(),
    /** 'admin:<authUserId>' */
    reviewer: text('reviewer').notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (t) => [uniqueIndex('outlook_switches_crop_kind_idx').on(t.commodityId, t.kind)],
);
export type OutlookSwitch = typeof outlookSwitches.$inferSelect;

export const ADVICE_RATINGS = ['helpful', 'not_helpful', 'wrong'] as const;
export const ADVICE_ROLES = ['farmer', 'buyer', 'driver'] as const;

/**
 * A person's verdict on one advice item (docs/plans/intelligence.md, section 6). Deliberately anonymous: the rule and
 * its version, the kind of account (never which one), the rating, an optional short note, and when. No phone, name or id.
 */
export const adviceFeedback = f2m.table(
  'advice_feedback',
  {
    id: id(),
    ruleId: text('rule_id').notNull(),
    ruleVersion: integer('rule_version').notNull(),
    role: text('role', { enum: ADVICE_ROLES }).notNull(),
    rating: text('rating', { enum: ADVICE_RATINGS }).notNull(),
    note: text('note'),
    createdAt: createdAt(),
  },
  (t) => [index('advice_feedback_rule_idx').on(t.ruleId, t.rating)],
);
export type AdviceFeedback = typeof adviceFeedback.$inferSelect;

/** A staff switch that pulls one advice rule at once, with the reason. One row per rule. */
export const adviceSwitches = f2m.table('advice_switches', {
  ruleId: text('rule_id').primaryKey(),
  suppressed: boolean('suppressed').notNull().default(true),
  note: text('note').notNull(),
  /** 'admin:<authUserId>' */
  reviewer: text('reviewer').notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' })
    .notNull()
    .$defaultFn(() => Date.now()),
});
export type AdviceSwitch = typeof adviceSwitches.$inferSelect;

export const FLAG_CATEGORIES = ['trust', 'help', 'system'] as const;
export const FLAG_SEVERITIES = ['info', 'review', 'urgent'] as const;
export const FLAG_SUBJECT_KINDS = ['farmer', 'buyer', 'lot', 'contract', 'group'] as const;
export const FLAG_STATUSES = ['open', 'in_review', 'dismissed', 'confirmed', 'expired'] as const;
export const FLAG_EVENT_KINDS = ['opened', 'status', 'note', 'expired'] as const;

/**
 * A question for a person (docs/plans/intelligence.md, section 7): something unusual that a reviewer may want to look
 * at, never a finding. A flag changes nothing about the people or records it names. It holds ids and counts only:
 * no names, phone numbers, transcripts or device data (a reviewer looks the person up through the admin screens).
 * `sentence`, `evidence`, `minimumEvidence`, `found`, `harmlessExplanations` and `suggestedActions` are JSON text;
 * the sentence is a catalogue key with counts as parameters, never a baked string.
 */
export const riskFlags = f2m.table(
  'risk_flags',
  {
    id: id(),
    rule: text('rule').notNull(),
    category: text('category', { enum: FLAG_CATEGORIES }).notNull(),
    severity: text('severity', { enum: FLAG_SEVERITIES }).notNull(),
    subjectKind: text('subject_kind', { enum: FLAG_SUBJECT_KINDS }).notNull(),
    subjectId: text('subject_id').notNull(),
    sentence: text('sentence').notNull(), // JSON { key, params }
    evidence: text('evidence').notNull().default('{}'), // JSON: ids and counts
    minimumEvidence: text('minimum_evidence').notNull().default('{}'), // JSON: what the rule needs before it speaks
    found: text('found').notNull().default('{}'), // JSON: what was found against that
    harmlessExplanations: text('harmless_explanations').notNull().default('[]'), // JSON [{ key, state: present | absent | unknown }]
    moneyAtStake: bigint('money_at_stake', { mode: 'number' }), // pesewas
    suggestedActions: text('suggested_actions').notNull().default('[]'), // JSON list of catalogue keys
    status: text('status', { enum: FLAG_STATUSES }).notNull().default('open'),
    /** True while RISK_FLAGS is 'shadow': computed and stored, shown to staff only on request, to nobody else. */
    shadow: boolean('shadow').notNull().default(true),
    /** One flag per rule, subject and episode: a rule does not raise the same flag twice. */
    dedupeKey: text('dedupe_key').notNull(),
    createdAt: createdAt(),
    updatedAt: bigint('updated_at', { mode: 'number' })
      .notNull()
      .$defaultFn(() => Date.now()),
    closedAt: bigint('closed_at', { mode: 'number' }),
  },
  (t) => [
    uniqueIndex('risk_flags_dedupe_idx').on(t.dedupeKey),
    index('risk_flags_status_idx').on(t.status, t.shadow),
    index('risk_flags_subject_idx').on(t.subjectKind, t.subjectId),
  ],
);
export type RiskFlag = typeof riskFlags.$inferSelect;

/** What happened to a flag, append-only: opened, moved by a reviewer, annotated, or closed by the clock. */
export const flagEvents = f2m.table(
  'flag_events',
  {
    id: id(),
    flagId: text('flag_id')
      .notNull()
      .references(() => riskFlags.id),
    at: bigint('at', { mode: 'number' })
      .notNull()
      .$defaultFn(() => Date.now()),
    kind: text('kind', { enum: FLAG_EVENT_KINDS }).notNull(),
    toStatus: text('to_status', { enum: FLAG_STATUSES }),
    note: text('note'),
    /** 'admin:<authUserId>', or 'system' for the engine. */
    reviewer: text('reviewer'),
  },
  (t) => [index('flag_events_flag_idx').on(t.flagId, t.at)],
);
export type FlagEvent = typeof flagEvents.$inferSelect;
