/**
 * Test-only helpers (imported as `@ftm/core/testing`). Never imported by app
 * code. Tests cannot sign in to the real Supabase project, so they use a
 * stand-in token verifier and create the accounts they need directly.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { TokenVerifier } from '../auth/tokens';
import { db, pglite } from '../db/client';
import { accounts, type Account, type Buyer, type Contract, type Inspection, type Offer } from '../db/schema';
import { openInspection } from '../domain/inspectionHold';
import { addInspector, assignInspection, submitInspection, type InspectionBand } from '../domain/inspections';
import { listOffersForFarmer } from '../domain/offers';
import { acceptOfferThread } from '../domain/paymentFlow';
import { getBuyerByPhone, registerBuyer } from '../domain/buyers';
import { normalizePhone } from '../domain/farmers';

/** The buyer most suites trade with — the same details the old seeded demo buyer had. */
export const TEST_BUYER = {
  phone: '+233555000123',
  name: 'Adjoa Mensah',
  company: 'Accra Fresh Markets Ltd',
  regionCode: 'GREATER_ACCRA',
} as const;

export async function testBuyer(): Promise<Buyer> {
  return await getBuyerByPhone(TEST_BUYER.phone) ?? await registerBuyer({ ...TEST_BUYER });
}

/** Accepts `test:<authUserId>:<phone digits>` and nothing else. */
export const testTokenVerifier: TokenVerifier = async (token) => {
  const [scheme, authUserId, phone] = token.split(':');
  if (scheme !== 'test' || !authUserId) throw new Error('not a test token');
  return { authUserId, phone: phone || null };
};

/** A bearer token for a login that has not registered an F2M profile yet. */
export function testLoginToken(authUserId: string, phone: string): string {
  return `test:${authUserId}:${normalizePhone(phone).slice(1)}`;
}

/**
 * A bearer token acting as an existing farmer, buyer or driver row — creating
 * the account link on first use. The row's own phone becomes the login.
 */
export async function testToken(role: Account['role'], roleId: string, phone: string): Promise<string> {
  const authUserId = `auth-${role}-${roleId}`;
  const existing = (await db.select().from(accounts).where(eq(accounts.authUserId, authUserId)))[0];
  if (!existing) {
    (await db.insert(accounts)
            .values({
              authUserId,
              phone: normalizePhone(phone),
              role,
              farmerId: role === 'farmer' ? roleId : null,
              buyerId: role === 'buyer' ? roleId : null,
              driverId: role === 'driver' ? roleId : null,
            }));
  }
  return testLoginToken(authUserId, phone);
}

/** Shorthand: a token for the shared test buyer. */
export async function testBuyerToken(): Promise<string> {
  const buyer = await testBuyer();
  return testToken('buyer', buyer.id, buyer.phone!);
}

/** The newest open offer thread waiting on this farmer (Phase 1) — what the engine or a buyer bid made. */
export async function openOfferFor(farmerId: string, lotId?: string): Promise<Offer | undefined> {
  return (await listOffersForFarmer(farmerId, 'open')).find((o) => o.turn === 'farmer' && (!lotId || o.lotId === lotId));
}

/**
 * Accept the offer waiting on this farmer, as the farmer: the order is created
 * and the buyer's payment hold starts — what "press 1" did before Phase 1.
 */
export async function acceptFor(farmerId: string, lotId?: string): Promise<Contract> {
  const offer = await openOfferFor(farmerId, lotId);
  if (!offer) throw new Error(`no open offer waiting on farmer ${farmerId}`);
  const { contract } = await acceptOfferThread(offer.id, 'farmer', farmerId);
  return contract!;
}

/**
 * Run `fn` and count the database round trips it makes: every statement sent to the in-process
 * Postgres (PGlite), inside a transaction or not. Each one is a network round trip in production,
 * so a list that reads once per row grows with the data; the route budget tests hold a ceiling.
 * `statements` gets the SQL text of each, to see which one repeats.
 */
export async function countQueries<T>(fn: () => Promise<T>, statements?: string[]): Promise<{ result: T; queries: number }> {
  const engine = pglite;
  if (!engine) throw new Error('countQueries needs the in-process database (tests run on PGlite)');
  let queries = 0;
  const counted = <Q extends (sql: string, ...rest: never[]) => Promise<unknown>>(target: object, query: Q): Q =>
    ((sql: string, ...rest: never[]) => {
      queries++;
      statements?.push(sql);
      return query.call(target, sql, ...rest);
    }) as Q;
  const query = engine.query;
  const transaction = engine.transaction;
  engine.query = counted(engine, query);
  engine.transaction = ((cb: (tx: Parameters<Parameters<typeof transaction>[0]>[0]) => Promise<unknown>) =>
    transaction.call(engine, (tx) => {
      tx.query = counted(tx, tx.query);
      return cb(tx);
    })) as typeof transaction;
  try {
    return { result: await fn(), queries };
  } finally {
    engine.query = query;
    engine.transaction = transaction;
  }
}

/**
 * F2M's desk sends a made-up independent inspector to the order's open inspection, and they report
 * this grade: how a test stands in for the reviewer and the inspector. Each call appoints a new
 * inspector, whose number (+23327…) is no party's on any test order.
 */
export async function inspectorGrades(contractId: string, gradeBand: InspectionBand, observations = 'Checked on site by the test inspector'): Promise<Inspection> {
  const open = await openInspection(contractId);
  if (!open) throw new Error(`no open inspection on order ${contractId}`);
  const inspector = await addInspector({
    authUserId: `test-inspector-${randomUUID()}`,
    name: 'Test Inspector',
    phone: `+23327${String(randomInt(0, 10_000_000)).padStart(7, '0')}`,
    regionCode: 'NORTHERN',
    credentials: 'Test grading course',
    reviewer: 'test',
  });
  await assignInspection(open.id, inspector.id);
  return submitInspection(open.id, inspector, { gradeBand, observations });
}
