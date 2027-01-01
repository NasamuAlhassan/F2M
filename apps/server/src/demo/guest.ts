/**
 * "Look around as a buyer / farmer / driver" (docs/DEMO.md): a visitor to the demo site gets a
 * private made-up person of their own and is signed in as them, with no phone number or password.
 *
 * Safe by construction:
 * - demo mode only. The route refuses outside it, and the server refuses a guest token outright
 *   whenever demo mode is off (buildServer.ts readLogin), however valid the token.
 * - every guest phone is in the demo world's made-up range (DEMO_PHONE_PREFIX), in a block of its
 *   own: +233 60 555 4000 to 9999. No Ghanaian number starts with 06, so none is a real person's.
 * - a guest token is signed with a random secret this server keeps in its own settings (never the
 *   presenter key, which a person types and which must not be guessable from a token), names one
 *   guest, and lasts at most two hours. It is checked in constant time, and its shape is told
 *   apart from a Supabase login before either is read, so normal logins are verified exactly as before.
 * - a guest is an ordinary farmer, buyer or driver: the role guards give them their own account
 *   and nothing else. Reviewer, inspector and reporter desks refuse any guest (buildServer.ts).
 * - the sweep removes each guest two hours after it was made, with everything only it owned and
 *   every order it took part in (removeGuests below); a presenter's reset removes them all.
 */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  db,
  DomainError,
  getCommodityByCode,
  getSetting,
  getUnit,
  PRIVACY_VERSION,
  recordConsent,
  registerBuyer,
  registerDriver,
  registerFarmer,
  registerLot,
  schema,
} from '@ftm/core';
import { and, eq, gte, inArray, like, lt, notInArray, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { CROPS, DEMO_PHONE_PREFIX } from './world';

export type GuestRole = 'buyer' | 'farmer' | 'driver';
export const GUEST_ROLES: readonly GuestRole[] = ['buyer', 'farmer', 'driver'];

/** How long a guest session and the guest behind it last. */
export const GUEST_SESSION_MS = 2 * 60 * 60 * 1000;
/** Every guest's login id starts with this; no Supabase user id can (those are bare UUIDs). */
export const GUEST_ID_PREFIX = 'demo-guest-';
/** A guest token starts with this, so it is never mistaken for a Supabase token (which is a JWT, "eyJ…"). */
export const GUEST_TOKEN_PREFIX = 'f2mguest.';

const GUEST_ID = /^demo-guest-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The demo world uses 1001–3999 (world.ts); guests have 4000–9999 to themselves. */
const GUEST_PHONE = /^\+23360555[4-9]\d{3}$/;
export const isGuestPhone = (phone: string | null | undefined): boolean => typeof phone === 'string' && GUEST_PHONE.test(phone);
export const isGuestToken = (token: string): boolean => token.startsWith(GUEST_TOKEN_PREFIX);
export const isGuestLogin = (authUserId: string): boolean => authUserId.startsWith(GUEST_ID_PREFIX);

// ── The token ────────────────────────────────────────────────────────────────

interface GuestClaims {
  v: 1;
  sub: string;
  role: GuestRole;
  phone: string;
  /** Issued and expires, ms epoch. */
  iat: number;
  exp: number;
}

const SECRET_KEY = 'demo.guest.secret';
let secret: Promise<Buffer> | null = null;

/**
 * The signing secret: 32 random bytes made once and kept in this server's settings, so every
 * instance behind the hosted site signs and checks with the same one. A reset keeps it (settings
 * stay); deleting the row starts a new one, which ends every guest session at once.
 */
function guestSecret(): Promise<Buffer> {
  secret ??= (async () => {
    const made = randomBytes(32).toString('base64url');
    await db.insert(schema.settings).values({ key: SECRET_KEY, value: made, updatedAt: Date.now() }).onConflictDoNothing();
    const kept = await getSetting(SECRET_KEY);
    if (!kept || kept.length < 32) throw new Error('demo guest secret missing');
    return Buffer.from(kept, 'base64url');
  })().catch((err: unknown) => {
    secret = null; // a database hiccup must not stick: the next request asks again
    throw err;
  });
  return secret;
}

const sign = (key: Buffer, body: string): string => createHmac('sha256', key).update(`${GUEST_TOKEN_PREFIX}v1.${body}`).digest('base64url');

/** A signed guest token. Exported for the tests, which make expired and over-long ones. */
export async function signGuestToken(claims: GuestClaims): Promise<string> {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${GUEST_TOKEN_PREFIX}${body}.${sign(await guestSecret(), body)}`;
}

/**
 * The login a guest token stands for, or null for anything not a valid, unexpired guest token.
 * The caller decides whether guests are allowed at all (demo mode).
 */
export async function verifyGuestToken(token: string, now = Date.now()): Promise<{ authUserId: string; phone: string } | null> {
  if (!isGuestToken(token) || token.length > 1024) return null;
  const [body, sig, extra] = token.slice(GUEST_TOKEN_PREFIX.length).split('.');
  if (!body || !sig || extra !== undefined) return null;
  const want = Buffer.from(sign(await guestSecret(), body));
  const given = Buffer.from(sig);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  let claims: Partial<GuestClaims>;
  try {
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<GuestClaims>;
  } catch {
    return null;
  }
  const { v, sub, role, phone, iat, exp } = claims;
  if (v !== 1 || typeof sub !== 'string' || !GUEST_ID.test(sub) || !GUEST_ROLES.includes(role as GuestRole)) return null;
  if (!isGuestPhone(phone) || typeof iat !== 'number' || typeof exp !== 'number') return null;
  // Never longer than a guest lives, never from the future, never past its time.
  if (exp - iat > GUEST_SESSION_MS || iat > now + 60_000 || exp <= now) return null;
  return { authUserId: sub, phone: phone! };
}

// ── Making a guest ───────────────────────────────────────────────────────────

export interface GuestSession {
  token: string;
  role: GuestRole;
  name: string;
  /** When the session (and the guest) ends, ms epoch. */
  expiresAt: number;
}

/**
 * Where each kind of guest is: real towns, as in the demo world. The buyer is in Kumasi, near the
 * farms, as the feed mill is: from Accra a driver's quote on the stage farmer's Techiman maize was
 * GHS 1,219 on a GHS 4,120 sale (295 km straight, at the van's rate); from Kumasi it is about GHS 480.
 */
const PLACES = {
  buyer: { regionCode: 'ASHANTI', town: 'Kumasi', lat: 6.66, lng: -1.6 },
  farmer: { regionCode: 'ASHANTI', town: 'Ejura', lat: 7.383, lng: -1.356 },
  driver: { regionCode: 'ASHANTI', town: 'Ejisu', lat: 6.72, lng: -1.47 },
} as const;

/**
 * Crops a guest farmer may list: each one a demo buyer has a standing request for in the small world
 * (world.ts openMarket), at the grade that request asks at least, so an offer still comes at once.
 */
const GUEST_CROPS = [
  { crop: 'MAIZE', band: 'B' }, // Golden Hen Feeds, Kumasi
  { crop: 'GROUNDNUT', band: 'A' }, // Tano Valley Exports, grade A
  { crop: 'COWPEA', band: 'B' }, // Bright Future School Kitchen
] as const;

export interface GuestListing {
  crop: string;
  unit: string;
  units: number;
  band: 'A' | 'B';
  /** Asking price, pesewas a kg: about the demo world's usual price for the crop. */
  perKg: number;
}

/**
 * The guest farmer's one open listing, ready now: their own crop and amount, worked out from their
 * id, so a booth queue does not list the same twenty bags of maize again and again. Amounts are in
 * the demo world's own range for the crop.
 */
export function guestListing(seed: string): GuestListing {
  const h = createHash('sha256').update(seed).digest();
  const { crop, band } = GUEST_CROPS[h[0]! % GUEST_CROPS.length]!;
  const spec = CROPS[crop]!;
  const [low, high] = spec.units;
  return { crop, unit: spec.unit, units: low + (h.readUInt16BE(1) % (high - low + 1)), band, perKg: Math.round(spec.base * 1.05) };
}

async function phoneTaken(phone: string): Promise<boolean> {
  for (const table of [schema.accounts, schema.farmers, schema.buyers, schema.drivers]) {
    if ((await db.select({ id: table.id }).from(table).where(eq(table.phone, phone)).limit(1)).length > 0) return true;
  }
  return false;
}

/** A guest number nobody holds: four random digits from 4000 to 9999 after the demo prefix. */
async function freeGuestPhone(): Promise<string> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const phone = `${DEMO_PHONE_PREFIX}${4000 + (randomBytes(2).readUInt16BE(0) % 6000)}`;
    if (!(await phoneTaken(phone))) return phone;
  }
  throw new DomainError('The demo is busy right now. Try again in a minute.', 'DEMO_FULL', 503);
}

/** How many guests exist now, whatever their age. */
export async function countGuests(): Promise<number> {
  const rows = await db.select({ n: sql<number>`count(*)::int` }).from(schema.accounts).where(like(schema.accounts.authUserId, `${GUEST_ID_PREFIX}%`));
  return Number(rows[0]?.n ?? 0);
}

/**
 * A new made-up guest and a session for them. A buyer; a farmer with one open listing; or a driver
 * with a van. Demo mode is the caller's to check (routes/api/guest.ts).
 */
export async function createGuest(role: GuestRole, now = Date.now()): Promise<GuestSession> {
  const authUserId = `${GUEST_ID_PREFIX}${randomUUID()}`;
  const phone = await freeGuestPhone();
  const tag = phone.slice(-4);
  const place = PLACES[role];
  const made: { farmers: string[]; buyers: string[]; drivers: string[] } = { farmers: [], buyers: [], drivers: [] };
  let name: string;
  try {
    let id: string;
    if (role === 'buyer') {
      name = `Guest buyer ${tag}`;
      // No business name: texts, menus and the stage card say "Guest buyer 1234", never a made-up firm.
      const row = await registerBuyer({ phone, name, regionCode: place.regionCode });
      made.buyers.push(row.id);
      await db.update(schema.buyers).set({ gpsLat: place.lat, gpsLng: place.lng }).where(eq(schema.buyers.id, row.id));
      id = row.id;
    } else if (role === 'farmer') {
      name = `Guest farmer ${tag}`;
      const row = await registerFarmer({ phone, name, regionCode: place.regionCode, district: place.town, gpsLat: place.lat, gpsLng: place.lng });
      made.farmers.push(row.id);
      id = row.id;
    } else {
      name = `Guest driver ${tag}`;
      const row = await registerDriver({ phone, name, regionCode: place.regionCode, vehicleClassCode: 'van', gpsLat: place.lat, gpsLng: place.lng });
      made.drivers.push(row.id);
      id = row.id;
    }
    await db.insert(schema.accounts).values({
      authUserId,
      phone,
      role,
      farmerId: role === 'farmer' ? id : null,
      buyerId: role === 'buyer' ? id : null,
      driverId: role === 'driver' ? id : null,
      createdAt: now,
    });
    // The notice is agreed, so a short visit is not covered in reminders (as for the demo world's people).
    await recordConsent({ kind: role, id }, PRIVACY_VERSION, 'web');
    if (role === 'farmer') {
      const listing = guestListing(authUserId);
      const kgPerUnit = getUnit(getCommodityByCode(listing.crop).id, listing.unit).kgPerUnit;
      await registerLot({
        farmerId: id,
        commodityCode: listing.crop,
        unitCode: listing.unit,
        unitQty: listing.units,
        declaredBand: listing.band,
        askingPricePerUnit: Math.round((listing.perKg * kgPerUnit) / 100) * 100,
        harvestedAt: now - 2 * 24 * 60 * 60 * 1000,
        community: place.town,
        landmark: 'Near the lorry station',
        channel: 'web',
        clientKey: `guest-${authUserId}`,
      });
    }
  } catch (err) {
    // Nothing half-made stays behind.
    await removeGuests({ ...made, authUserIds: [authUserId] }).catch(() => undefined);
    throw err;
  }
  const expiresAt = now + GUEST_SESSION_MS;
  const token = await signGuestToken({ v: 1, sub: authUserId, role, phone, iat: now, exp: expiresAt });
  return { token, role, name, expiresAt };
}

// ── Removing guests ──────────────────────────────────────────────────────────

/**
 * Every table removeGuests deletes from. The test reads the database's foreign keys and fails when a
 * table pointing at one of these is missing here, so a new table is decided on, not forgotten.
 */
export const GUEST_REMOVAL_TABLES = [
  'offer_events',
  'voice_calls',
  'photos',
  'inspections',
  'gradings',
  'payments',
  'ledger_entries',
  'lot_events',
  'delivery_job_offers',
  'driver_strikes',
  'notifications',
  'buyer_notifications',
  'voice_listings',
  'order_claims',
  'ratings',
  'support_case_events',
  'support_cases',
  'refund_records',
  'offers',
  'delivery_jobs',
  'contracts',
  'matches',
  'price_reporter_events',
  'price_observations',
  'supply_intentions',
  'organisation_members',
  'organisations',
  'lots',
  'demands',
  'price_watches',
  'alert_log',
  'flag_events',
  'risk_flags',
  'consents',
  'verifications',
  'deletion_requests',
  'ussd_sessions',
  'accounts',
  'farmers',
  'buyers',
  'drivers',
] as const;

/** `col in (ids)`, and plain false for none (no query sends an empty list). */
const within = (col: AnyColumn, ids: readonly string[]): SQL => (ids.length > 0 ? inArray(col, [...ids]) : sql`false`);
const anyOf = (...parts: SQL[]): SQL => or(...parts) ?? sql`false`;
const idsOf = async (rows: Promise<Array<{ id: string }>>): Promise<string[]> => [...new Set((await rows).map((r) => r.id))];

/**
 * Remove the guests made more than two hours before `now`, and everything that was theirs.
 * Run by the sweep (jobs/sweep.ts). Only logins made by createGuest qualify: the id prefix AND
 * a number in the guest block.
 */
export async function sweepGuests(now = Date.now()): Promise<number> {
  const old = await db
    .select()
    .from(schema.accounts)
    .where(and(like(schema.accounts.authUserId, `${GUEST_ID_PREFIX}%`), lt(schema.accounts.createdAt, now - GUEST_SESSION_MS)))
    .limit(100);
  const guests = old.filter((a) => isGuestLogin(a.authUserId) && isGuestPhone(a.phone));
  if (guests.length === 0) return 0;
  await removeGuests({
    authUserIds: guests.map((a) => a.authUserId),
    farmers: guests.flatMap((a) => (a.farmerId ? [a.farmerId] : [])),
    buyers: guests.flatMap((a) => (a.buyerId ? [a.buyerId] : [])),
    drivers: guests.flatMap((a) => (a.driverId ? [a.driverId] : [])),
  });
  return guests.length;
}

/**
 * Delete these guests and everything that hangs off them, in one transaction:
 * - what only they owned: their listings, requests, offers, watches, groups, messages, consents;
 * - every order they took part in, with its payments, ledger journals, jobs, grades, photos,
 *   claims and ratings, whoever the other side was. Each journal goes whole, so the ledger stays
 *   balanced;
 * - what those orders took from the demo world is given back: the kilos on a demo farmer's
 *   listing and on a demo buyer's request, so the market a judge finds next is as full as before;
 * - an order between a demo farmer and a demo buyer that a guest driver took is not theirs, so it
 *   is handed back rather than removed (handBack): unassigned, at the stage it was at when the
 *   guest took it, with only what followed from the guest's taking it gone.
 * The database's own foreign keys refuse the whole transaction if anything still points at a row
 * going, so a table added later and missed here fails loudly instead of leaving half a guest.
 */
export async function removeGuests(who: { authUserIds?: string[]; farmers?: string[]; buyers?: string[]; drivers?: string[] }): Promise<void> {
  const F = who.farmers ?? [];
  const B = who.buyers ?? [];
  const D = who.drivers ?? [];
  const people = [...F, ...B, ...D];
  const S = schema;

  await db.transaction(async (tx) => {
    const phones = [
      ...(await tx.select({ phone: S.farmers.phone }).from(S.farmers).where(within(S.farmers.id, F))).map((r) => r.phone),
      ...(await tx.select({ phone: S.buyers.phone }).from(S.buyers).where(within(S.buyers.id, B))).flatMap((r) => (r.phone ? [r.phone] : [])),
      ...(await tx.select({ phone: S.drivers.phone }).from(S.drivers).where(within(S.drivers.id, D))).map((r) => r.phone),
    ].filter(isGuestPhone);

    const L = await idsOf(tx.select({ id: S.lots.id }).from(S.lots).where(within(S.lots.farmerId, F)));
    const requests = await idsOf(tx.select({ id: S.demands.id }).from(S.demands).where(within(S.demands.buyerId, B)));
    const Org = await idsOf(tx.select({ id: S.organisations.id }).from(S.organisations).where(within(S.organisations.representativeFarmerId, F)));
    const drivenJobs = await tx.select().from(S.deliveryJobs).where(within(S.deliveryJobs.driverId, D));
    const touched = await tx
      .select()
      .from(S.contracts)
      .where(
        anyOf(
          within(S.contracts.farmerId, F),
          within(S.contracts.buyerId, B),
          within(S.contracts.lotId, L),
          within(S.contracts.demandId, requests),
          within(S.contracts.id, drivenJobs.map((j) => j.contractId)),
        ),
      );
    // A guest's own order goes. One the demo world made, which a guest only drove, is handed back.
    const guestsOwn = (c: (typeof touched)[number]) => F.includes(c.farmerId) || B.includes(c.buyerId) || L.includes(c.lotId) || requests.includes(c.demandId);
    const contracts = touched.filter(guestsOwn);
    const handedBack = touched
      .filter((c) => !guestsOwn(c))
      .flatMap((contract) => drivenJobs.filter((j) => j.contractId === contract.id).map((job) => ({ contract, job })));
    const C = contracts.map((c) => c.id);
    // A bid's order rides a request made for it alone (origin 'deal'): it goes with the order,
    // where a buyer's own request made by a demo buyer gets its kilos back instead.
    const dealOnly = await idsOf(
      tx
        .select({ id: S.demands.id })
        .from(S.demands)
        .where(and(within(S.demands.id, contracts.map((c) => c.demandId)), eq(S.demands.origin, 'deal'))),
    );
    const Dm = [...new Set([...requests, ...dealOnly])];
    const J = await idsOf(
      tx
        .select({ id: S.deliveryJobs.id })
        .from(S.deliveryJobs)
        // Not every job a guest drove: a handed-back order keeps its job.
        .where(anyOf(within(S.deliveryJobs.contractId, C), within(S.deliveryJobs.lotId, L), within(S.deliveryJobs.buyerId, B), within(S.deliveryJobs.farmerId, F))),
    );
    const offers = await tx
      .select()
      .from(S.offers)
      .where(anyOf(within(S.offers.lotId, L), within(S.offers.buyerId, B), within(S.offers.farmerId, F), within(S.offers.demandId, Dm), within(S.offers.contractId, C), within(S.offers.organisationId, Org)));
    const O = offers.map((o) => o.id);
    const M = [
      ...new Set([
        ...(await idsOf(tx.select({ id: S.matches.id }).from(S.matches).where(anyOf(within(S.matches.demandId, Dm), within(S.matches.lotId, L))))),
        ...contracts.map((c) => c.matchId),
      ]),
    ].filter((id): id is string => typeof id === 'string');
    const G = await idsOf(tx.select({ id: S.gradings.id }).from(S.gradings).where(anyOf(within(S.gradings.contractId, C), within(S.gradings.lotId, L))));
    const cases = await idsOf(tx.select({ id: S.supportCases.id }).from(S.supportCases).where(anyOf(within(S.supportCases.contractId, C), within(S.supportCases.reporterId, people))));
    const flags = await idsOf(tx.select({ id: S.riskFlags.id }).from(S.riskFlags).where(within(S.riskFlags.subjectId, [...people, ...C, ...L, ...J, ...O, ...Dm])));
    const journals = [
      ...new Set(
        (await tx.select({ id: S.ledgerEntries.journalId }).from(S.ledgerEntries).where(anyOf(within(S.ledgerEntries.contractId, C), within(S.ledgerEntries.jobId, J)))).map((r) => r.id),
      ),
    ];
    const observations = await idsOf(
      tx
        .select({ id: S.priceObservations.id })
        .from(S.priceObservations)
        .where(
          and(
            inArray(S.priceObservations.source, ['deal', 'ask', 'offer', 'request']),
            anyOf(
              within(S.priceObservations.refId, [...C, ...O, ...L, ...Dm]),
              within(S.priceObservations.reporterKey, [...F.map((id) => `farmer:${id}`), ...B.map((id) => `buyer:${id}`), ...C.map((id) => `deal:${id}`)]),
            ),
          ),
        ),
    );

    // Give back to the demo world what the guests' orders and open offers were holding.
    for (const o of offers) {
      if (o.status !== 'open' || !o.demandId || Dm.includes(o.demandId) || o.heldDemandKg <= 0) continue;
      await giveBackToRequest(tx, o.demandId, o.heldDemandKg);
    }
    for (const c of contracts) {
      if (c.demandId && !Dm.includes(c.demandId) && !offers.some((o) => o.contractId === c.id && o.status === 'open')) {
        await giveBackToRequest(tx, c.demandId, c.quantityKg);
      }
    }
    const touchedLots = [...new Set(contracts.map((c) => c.lotId).filter((id) => !L.includes(id)))];

    // The demo world's orders a guest drove, back to where they were (before the guest driver goes).
    for (const { contract, job } of handedBack) await handBack(tx, contract, job);

    // Children before parents.
    const gone = (t: Parameters<typeof tx.delete>[0], where: SQL) => tx.delete(t).where(where);
    await gone(S.offerEvents, within(S.offerEvents.offerId, O));
    await gone(S.voiceCalls, anyOf(within(S.voiceCalls.offerId, O), within(S.voiceCalls.contractId, C), within(S.voiceCalls.phone, phones)));
    await gone(S.photos, anyOf(within(S.photos.lotId, L), within(S.photos.contractId, C), within(S.photos.gradingId, G)));
    await gone(S.inspections, within(S.inspections.contractId, C));
    await gone(S.gradings, within(S.gradings.id, G));
    await gone(S.payments, anyOf(within(S.payments.contractId, C), within(S.payments.jobId, J)));
    await gone(S.ledgerEntries, within(S.ledgerEntries.journalId, journals));
    await gone(
      S.lotEvents,
      anyOf(
        within(S.lotEvents.lotId, L),
        // The steps of a removed order on a demo farmer's listing go with it.
        and(within(S.lotEvents.lotId, touchedLots), anyOf(sql`(${S.lotEvents.payload})::jsonb ->> 'contractId' = any(${pgArray(C)})`, sql`(${S.lotEvents.payload})::jsonb ->> 'jobId' = any(${pgArray(J)})`)) ?? sql`false`,
      ),
    );
    await gone(S.deliveryJobOffers, anyOf(within(S.deliveryJobOffers.jobId, J), within(S.deliveryJobOffers.driverId, D)));
    await gone(S.driverStrikes, anyOf(within(S.driverStrikes.driverId, D), within(S.driverStrikes.jobId, J)));
    await gone(S.notifications, anyOf(within(S.notifications.contractId, C), within(S.notifications.lotId, L), within(S.notifications.phone, phones)));
    await gone(
      S.buyerNotifications,
      anyOf(within(S.buyerNotifications.buyerId, B), within(S.buyerNotifications.contractId, C), within(S.buyerNotifications.lotId, L), within(S.buyerNotifications.demandId, Dm), within(S.buyerNotifications.jobId, J)),
    );
    await gone(S.voiceListings, anyOf(within(S.voiceListings.farmerId, F), within(S.voiceListings.lotId, L)));
    await gone(S.orderClaims, anyOf(within(S.orderClaims.contractId, C), within(S.orderClaims.buyerId, B)));
    await gone(S.ratings, anyOf(within(S.ratings.contractId, C), within(S.ratings.raterId, people), within(S.ratings.rateeId, people)));
    await gone(S.supportCaseEvents, within(S.supportCaseEvents.caseId, cases));
    await gone(S.supportCases, within(S.supportCases.id, cases));
    await gone(S.refundRecords, anyOf(within(S.refundRecords.contractId, C), within(S.refundRecords.buyerId, B)));
    await gone(S.offers, within(S.offers.id, O));
    await gone(S.deliveryJobs, within(S.deliveryJobs.id, J));
    await gone(S.contracts, within(S.contracts.id, C));
    await gone(S.matches, within(S.matches.id, M));
    await gone(S.priceReporterEvents, within(S.priceReporterEvents.observationId, observations));
    await gone(S.priceObservations, within(S.priceObservations.id, observations));
    await gone(S.supplyIntentions, within(S.supplyIntentions.farmerId, F));
    await gone(S.organisationMembers, anyOf(within(S.organisationMembers.organisationId, Org), within(S.organisationMembers.farmerId, F)));
    await gone(S.organisations, within(S.organisations.id, Org));
    await gone(S.lots, within(S.lots.id, L));
    await gone(S.demands, within(S.demands.id, Dm));
    await gone(S.priceWatches, within(S.priceWatches.ownerId, people));
    await gone(S.alertLog, anyOf(within(S.alertLog.recipient, [...F.map((id) => `farmer:${id}`), ...B.map((id) => `buyer:${id}`)]), within(S.alertLog.subject, [...L, ...Dm])));
    await gone(S.flagEvents, within(S.flagEvents.flagId, flags));
    await gone(S.riskFlags, within(S.riskFlags.id, flags));
    await gone(S.consents, within(S.consents.subjectId, people));
    await gone(S.verifications, within(S.verifications.subjectId, people));
    await gone(S.deletionRequests, within(S.deletionRequests.subjectId, people));
    await gone(S.ussdSessions, within(S.ussdSessions.phone, phones));
    await gone(S.accounts, anyOf(within(S.accounts.authUserId, (who.authUserIds ?? []).filter(isGuestLogin)), within(S.accounts.farmerId, F), within(S.accounts.buyerId, B), within(S.accounts.driverId, D)));
    await gone(S.farmers, within(S.farmers.id, F));
    await gone(S.buyers, within(S.buyers.id, B));
    await gone(S.drivers, within(S.drivers.id, D));

    // A demo farmer's listing the guests bought from is on the market again, with its kilos back.
    for (const lotId of touchedLots) await giveBackToListing(tx, lotId, contracts.filter((c) => c.lotId === lotId).reduce((kg, c) => kg + c.quantityKg, 0));
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Order states after which there is nothing to hand back: the order is over, whoever drove it. */
const ENDED_ORDER = ['DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED'];

/**
 * Hand a demo-world order a guest driver took back to the demo world, as it was the moment the guest
 * took the job (its assignedAt). A job is taken only from REQUESTED, and only while its order is
 * FUNDS_HELD (domain/logistics.ts acceptJob), so that is where both go back to:
 * - everything on the order or its job made from that moment on goes: the fee hold, pickup, grade,
 *   photos, advance, payout, claims, ratings, texts and notices, trace events. Journals go whole,
 *   so the ledger still balances;
 * - the order is FUNDS_HELD again, the job REQUESTED with no driver, still funded only if its fee
 *   was held before the guest came (a driver who gave it back leaves the fee held). The sweep offers
 *   it to another driver (redispatchOrphanedJobs).
 * An order that has ended since is left as it is: only the guest's name comes off its job.
 * What is the guest's own (their offers, strikes, texts, ratings) goes with the guest in removeGuests.
 */
async function handBack(tx: Tx, contract: typeof schema.contracts.$inferSelect, job: typeof schema.deliveryJobs.$inferSelect): Promise<void> {
  const S = schema;
  if (ENDED_ORDER.includes(contract.state) || job.assignedAt === null) {
    await tx.update(S.deliveryJobs).set({ driverId: null }).where(eq(S.deliveryJobs.id, job.id));
    return;
  }
  const since = job.assignedAt;
  const c = contract.id;
  const onOrder = (contractCol: AnyColumn, createdCol: AnyColumn) => and(eq(contractCol, c), gte(createdCol, since))!;
  const onOrderOrJob = (contractCol: AnyColumn, jobCol: AnyColumn, createdCol: AnyColumn) => and(or(eq(contractCol, c), eq(jobCol, job.id)), gte(createdCol, since))!;

  const grades = await idsOf(tx.select({ id: S.gradings.id }).from(S.gradings).where(onOrder(S.gradings.contractId, S.gradings.createdAt)));
  const cases = await idsOf(tx.select({ id: S.supportCases.id }).from(S.supportCases).where(onOrder(S.supportCases.contractId, S.supportCases.createdAt)));
  const flags = await idsOf(tx.select({ id: S.riskFlags.id }).from(S.riskFlags).where(and(inArray(S.riskFlags.subjectId, [c, job.id]), gte(S.riskFlags.createdAt, since))));
  const journals = [
    ...new Set((await tx.select({ id: S.ledgerEntries.journalId }).from(S.ledgerEntries).where(onOrderOrJob(S.ledgerEntries.contractId, S.ledgerEntries.jobId, S.ledgerEntries.createdAt))).map((r) => r.id)),
  ];
  const prices = await idsOf(
    tx
      .select({ id: S.priceObservations.id })
      .from(S.priceObservations)
      .where(and(inArray(S.priceObservations.source, ['deal', 'ask', 'offer', 'request']), eq(S.priceObservations.refId, c), gte(S.priceObservations.createdAt, since))),
  );

  // Children before parents. A photo from before keeps itself, not the grade that read it.
  await tx.update(S.photos).set({ gradingId: null }).where(and(within(S.photos.gradingId, grades), lt(S.photos.createdAt, since)));
  await tx.delete(S.photos).where(anyOf(onOrder(S.photos.contractId, S.photos.createdAt), within(S.photos.gradingId, grades)));
  await tx.delete(S.voiceCalls).where(onOrder(S.voiceCalls.contractId, S.voiceCalls.createdAt));
  await tx.delete(S.inspections).where(onOrder(S.inspections.contractId, S.inspections.createdAt));
  await tx.delete(S.gradings).where(within(S.gradings.id, grades));
  await tx.delete(S.payments).where(onOrderOrJob(S.payments.contractId, S.payments.jobId, S.payments.createdAt));
  await tx.delete(S.ledgerEntries).where(within(S.ledgerEntries.journalId, journals));
  await tx
    .delete(S.lotEvents)
    .where(
      and(
        eq(S.lotEvents.lotId, contract.lotId),
        gte(S.lotEvents.createdAt, since),
        // Made when the job was, never after: kept even in the same millisecond.
        sql`${S.lotEvents.type} <> 'TRANSPORT_REQUESTED'`,
        or(sql`(${S.lotEvents.payload})::jsonb ->> 'contractId' = ${c}`, sql`(${S.lotEvents.payload})::jsonb ->> 'jobId' = ${job.id}`),
      ),
    );
  await tx.delete(S.notifications).where(onOrder(S.notifications.contractId, S.notifications.createdAt));
  await tx.delete(S.buyerNotifications).where(onOrderOrJob(S.buyerNotifications.contractId, S.buyerNotifications.jobId, S.buyerNotifications.createdAt));
  await tx.delete(S.orderClaims).where(onOrder(S.orderClaims.contractId, S.orderClaims.createdAt));
  await tx.delete(S.ratings).where(onOrder(S.ratings.contractId, S.ratings.createdAt));
  await tx.delete(S.supportCaseEvents).where(within(S.supportCaseEvents.caseId, cases));
  await tx.delete(S.supportCases).where(within(S.supportCases.id, cases));
  await tx.delete(S.refundRecords).where(onOrder(S.refundRecords.contractId, S.refundRecords.createdAt));
  await tx.delete(S.flagEvents).where(within(S.flagEvents.flagId, flags));
  await tx.delete(S.riskFlags).where(within(S.riskFlags.id, flags));
  await tx.delete(S.priceReporterEvents).where(within(S.priceReporterEvents.observationId, prices));
  await tx.delete(S.priceObservations).where(within(S.priceObservations.id, prices));

  // The order as it was: produce paid for, waiting to be collected.
  await tx
    .update(S.contracts)
    .set({
      state: 'FUNDS_HELD',
      pickupConfirmedAt: null,
      gradedAt: null,
      finalGrade: null,
      finalAmount: null,
      advanceAmount: null,
      deductionAmount: null,
      disputeNote: null,
      deliveredAt: null,
      receiptDueAt: null,
      receivedAt: null,
      settledAt: null,
      closedAt: null,
      endedBy: null,
      endReasonKey: null,
    })
    .where(eq(S.contracts.id, c));
  // A sold-out listing whose order had been graded or settled is back to sold, not yet collected.
  await tx.update(S.lots).set({ status: 'contracted' }).where(and(eq(S.lots.id, contract.lotId), inArray(S.lots.status, ['graded', 'settled'])));

  // The job as it was: waiting for a driver, funded only if its fee was held before the guest came.
  const fundedBefore = (
    await tx
      .select({ at: S.lotEvents.createdAt })
      .from(S.lotEvents)
      .where(and(eq(S.lotEvents.lotId, job.lotId), eq(S.lotEvents.type, 'TRANSPORT_FUNDED'), lt(S.lotEvents.createdAt, since), sql`(${S.lotEvents.payload})::jsonb ->> 'jobId' = ${job.id}`))
  ).reduce<number | null>((latest, e) => Math.max(latest ?? 0, e.at), null);
  const failedHolds = (
    await tx
      .select({ id: S.payments.id })
      .from(S.payments)
      .where(and(eq(S.payments.jobId, job.id), eq(S.payments.direction, 'collection'), eq(S.payments.status, 'failed')))
  ).length;
  await tx
    .update(S.deliveryJobs)
    .set({
      state: 'REQUESTED',
      driverId: null,
      assignedAt: null,
      fundedAt: fundedBefore,
      fundingAttempts: failedHolds,
      pickedUpAt: null,
      deliveredAt: null,
      paidAt: null,
      closedAt: null,
      driverLat: null,
      driverLng: null,
      driverSeenAt: null,
      driverStoppedAt: null,
    })
    .where(eq(S.deliveryJobs.id, job.id));
}

/** A text array parameter for `= any(…)`: drizzle would spread a JS array into a list instead. */
const pgArray = (ids: readonly string[]): SQL => (ids.length > 0 ? sql`array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::text[]` : sql`array[]::text[]`);

/** The same give-back the offers use when a thread lapses (domain/offers.ts releaseHeldDemand). */
async function giveBackToRequest(tx: Tx, demandId: string, kg: number): Promise<void> {
  const d = schema.demands;
  const freed = sql`least(${d.quantityKg}, ${d.remainingKg} + ${kg}::double precision)`;
  await tx
    .update(d)
    .set({ remainingKg: freed, status: sql`case when ${freed} >= ${d.quantityKg} then 'open' else 'partially_matched' end` })
    .where(and(eq(d.id, demandId), notInArray(d.status, ['expired', 'cancelled']), sql`${d.combinedConfirmedAt} is null`));
}

/**
 * A demo listing after the guests' orders on it are gone: its kilos back, and open again when
 * nothing else was sold from it. A listing that lapsed, was withdrawn or sold elsewhere stays so.
 */
async function giveBackToListing(tx: Tx, lotId: string, kg: number): Promise<void> {
  const l = schema.lots;
  const others = await tx.select({ id: schema.contracts.id }).from(schema.contracts).where(eq(schema.contracts.lotId, lotId)).limit(1);
  const back = sql`least(${l.quantityKg}, ${l.remainingKg} + ${kg}::double precision)`;
  await tx
    .update(l)
    .set(
      others.length === 0
        ? { remainingKg: sql`${l.quantityKg}`, status: 'registered' }
        : { remainingKg: back, status: sql`case when ${l.status} = 'contracted' then 'registered' else ${l.status} end` },
    )
    .where(and(eq(l.id, lotId), inArray(l.status, others.length === 0 ? ['registered', 'matched', 'contracted', 'graded', 'settled'] : ['registered', 'matched', 'contracted'])));
}
