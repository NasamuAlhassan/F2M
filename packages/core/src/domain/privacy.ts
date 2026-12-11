import { and, asc, desc, eq, inArray, notInArray, or } from 'drizzle-orm';
import { db } from '../db/client';
import {
  accounts,
  alertLog,
  buyerNotifications,
  buyers,
  consents,
  contracts,
  deletionRequests,
  deliveryJobs,
  demands,
  drivers,
  farmers,
  flagEvents,
  inspections,
  lots,
  notifications,
  offers,
  orderClaims,
  payments,
  priceReporterEvents,
  priceReporters,
  priceWatches,
  ratings,
  riskFlags,
  supplyIntentions,
  supportCaseEvents,
  supportCases,
  ussdSessions,
  verifications,
  voiceCalls,
  voiceListings,
  type DeletionRequest,
} from '../db/schema';
import { DomainError, notFound } from './errors';
import { withdrawLot } from './lots';
import { endGroupsFor, groupRecordsFor } from './groups';
import { jobEscrowBalance } from './ledger';
import { owedRefunds } from './paymentFlow';
import { rejectOffer, withdrawDemand, withdrawOffer } from './offers';
import type { SubjectKind } from './verification';
import { getMediaStore } from '../storage';

/**
 * Consent, a copy of your data, and deletion (concept doc: data protection).
 *
 * Deletion removes what identifies a person and what they wrote, and keeps what the
 * law and the other side of a trade still need: orders, payments, the ledger and
 * claims. It runs only once nothing is open, and only after a reviewer completes it,
 * so a stolen session cannot erase an account in one tap.
 *
 * The wording below is a plain-language draft. It has not been reviewed by a lawyer,
 * and Ghana's Data Protection Act, 2012 (Act 843) also has registration duties that
 * are the owner's to meet.
 */
export const PRIVACY_VERSION = '2026-12.4';

export const PRIVACY_NOTICE: string[] = [
  'Farm to Market keeps your name, phone number, region and mobile-money number, and what you list, buy, carry and are paid.',
  'It uses them to match and complete sales, to send you messages about them, and to settle problems.',
  'People you trade with see your name and, once a sale is paid for, your phone number. If you list produce by phone call or by dialling the short code, signed-in buyers can see your number before that, so they can call you. F2M staff see what they need to help you, and an inspector sent to check produce sees the names, phone numbers and pickup place.',
  'If you join a farmer group, the person who runs it sees your phone number and name, your listings, and what you sell through the group and are paid for it.',
  'A driver can share their location during a delivery, and on the driver page sharing starts when the produce is loaded. The driver can turn it off, and the buyer and farmer are then told it is off. F2M keeps only the latest position. The buyer and farmer of that delivery, and F2M staff, can see it on a map. It is deleted when the driver arrives, gives up the job or turns sharing off, or after six hours with no update.',
  'The map comes from OpenFreeMap (using OpenStreetMap data), so OpenFreeMap learns which area you are looking at and your internet address.',
  'Photos of produce may be graded by an AI service. What you say on a call may be recorded, and turned into text and translated by services on computers outside Ghana.',
  'You can ask for a copy of your data, or ask for your account to be deleted. Records of sales and money, including the mobile-money numbers payments went to, are kept after deletion.',
  'F2M never asks for your mobile-money PIN.',
];

export interface Subject {
  kind: SubjectKind;
  id: string;
}

const FINISHED: Array<'DECLINED' | 'EXPIRED' | 'CANCELLED' | 'CANCELLED_REFUNDED' | 'SETTLED'> = ['DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED', 'SETTLED'];

const table = (kind: SubjectKind) => (kind === 'farmer' ? farmers : kind === 'buyer' ? buyers : drivers);

async function profile(s: Subject): Promise<Record<string, unknown> & { id: string; phone: string | null }> {
  const t = table(s.kind);
  const row = (await db.select().from(t).where(eq(t.id, s.id)))[0];
  if (!row) throw notFound(s.kind);
  return row;
}

export async function recordConsent(s: Subject, version: string, channel: 'web' | 'ussd' | 'ivr'): Promise<void> {
  if (version !== PRIVACY_VERSION) throw new DomainError('That privacy notice is out of date; read the current one', 'OLD_NOTICE', 409);
  if ((await acceptedVersion(s)) === version) return;
  await db.insert(consents).values({ subjectKind: s.kind, subjectId: s.id, version, channel });
}

export async function acceptedVersion(s: Subject): Promise<string | null> {
  const row = (
    await db
      .select()
      .from(consents)
      .where(and(eq(consents.subjectKind, s.kind), eq(consents.subjectId, s.id)))
      .orderBy(desc(consents.createdAt))
      .limit(1)
  )[0];
  return row?.version ?? null;
}

const contractsOf = (s: Subject) =>
  s.kind === 'farmer' ? eq(contracts.farmerId, s.id) : s.kind === 'buyer' ? eq(contracts.buyerId, s.id) : undefined;

/** A copy of what F2M holds about a person, in plain JSON. Other people's details are not in it. */
export async function exportData(s: Subject) {
  const { pinHash: _pin, ...mine } = (await profile(s)) as Record<string, unknown> & { phone: string | null };
  const phone = mine.phone as string | null;
  const own = contractsOf(s);
  const myContracts = own ? await db.select().from(contracts).where(own) : [];
  const myJobs = s.kind === 'driver' ? await db.select().from(deliveryJobs).where(eq(deliveryJobs.driverId, s.id)) : [];
  return {
    exportedAt: Date.now(),
    profile: mine,
    consents: await db.select().from(consents).where(and(eq(consents.subjectKind, s.kind), eq(consents.subjectId, s.id))),
    listings: s.kind === 'farmer' ? await db.select().from(lots).where(eq(lots.farmerId, s.id)) : [],
    groups: s.kind === 'farmer' ? await groupRecordsFor(s.id) : [],
    requests: s.kind === 'buyer' ? await db.select().from(demands).where(eq(demands.buyerId, s.id)) : [],
    intentions: s.kind === 'farmer' ? await db.select().from(supplyIntentions).where(eq(supplyIntentions.farmerId, s.id)) : [], // what she said she will plant
    orders: myContracts.map((c) => ({ id: c.id, state: c.state, quantityKg: c.quantityKg, agreedTotal: c.agreedTotal, platformFee: s.kind === 'buyer' ? c.platformFee : undefined, createdAt: c.createdAt })),
    deliveries: myJobs.map((j) => ({ id: j.id, jobCode: j.jobCode, state: j.state, fee: j.quoteAmount, sharedLocation: j.driverSeenAt ? { lat: j.driverLat, lng: j.driverLng, at: j.driverSeenAt } : null })),
    messages:
      s.kind === 'buyer'
        ? (await db.select().from(buyerNotifications).where(eq(buyerNotifications.buyerId, s.id))).map((n) => ({ at: n.createdAt, message: n.message }))
        : phone
          ? (await db.select().from(notifications).where(eq(notifications.phone, phone))).map((n) => ({ at: n.createdAt, message: n.message }))
          : [],
    inspectionsYouAskedFor: (await db.select().from(inspections).where(eq(inspections.requestedById, s.id))).map((i) => ({ at: i.createdAt, status: i.status, reason: i.reason })),
    ratingsYouGave: (await db.select().from(ratings).where(and(eq(ratings.raterKind, s.kind), eq(ratings.raterId, s.id)))).map((r) => ({ about: r.rateeKind, stars: r.stars, comment: r.comment, at: r.createdAt })),
    reports: (await db.select().from(supportCases).where(and(eq(supportCases.reporterKind, s.kind), eq(supportCases.reporterId, s.id)))).map((c) => ({ reference: c.reference, category: c.category, status: c.status, at: c.createdAt })),
  };
}

/** Why an account cannot be removed yet, in words for the person and the reviewer. Empty: it can. */
export async function deletionBlockers(s: Subject): Promise<string[]> {
  const out: string[] = [];
  const own = contractsOf(s);
  if (own) {
    const open = await db.select({ id: contracts.id }).from(contracts).where(and(own, notInArray(contracts.state, FINISHED)));
    if (open.length) out.push(`${open.length} order(s) still open`);
    const all = (await db.select({ id: contracts.id }).from(contracts).where(own)).map((c) => c.id);
    if (all.length) {
      const owing = await db.select({ id: payments.id }).from(payments).where(and(inArray(payments.contractId, all), eq(payments.status, 'pending')));
      if (owing.length) out.push('a payment is still on its way');
      const claims = await db.select({ id: orderClaims.id }).from(orderClaims).where(and(inArray(orderClaims.contractId, all), inArray(orderClaims.status, ['awaiting_farmer', 'awaiting_review'])));
      if (claims.length) out.push('a claim is still being decided');
    }
  }
  if (s.kind === 'driver') {
    const jobs = await db
      .select({ id: deliveryJobs.id })
      .from(deliveryJobs)
      .where(and(eq(deliveryJobs.driverId, s.id), notInArray(deliveryJobs.state, ['PAID', 'CANCELLED', 'CANCELLED_REFUNDED', 'NO_DRIVER'])));
    if (jobs.length) out.push(`${jobs.length} delivery job(s) still open`);
  }
  // On the pilot rail a refund is still owed until a person sends it, to the number deletion would remove.
  if (s.kind === 'buyer') {
    if ((await owedRefunds(s.id)).length) out.push('a refund is still to be sent to you');
    // A transport fee still in play can become a refund after the order itself has closed.
    const moving = await db
      .select({ id: deliveryJobs.id })
      .from(deliveryJobs)
      .where(and(eq(deliveryJobs.buyerId, s.id), inArray(deliveryJobs.state, ['ASSIGNED', 'FUNDING_FAILED', 'FUNDS_HELD', 'PICKED_UP', 'ARRIVED', 'DELIVERED'])));
    // A fee kept for a replacement driver is the buyer's money too.
    const searching = await db
      .select({ id: deliveryJobs.id })
      .from(deliveryJobs)
      .where(and(eq(deliveryJobs.buyerId, s.id), inArray(deliveryJobs.state, ['REQUESTED', 'NO_DRIVER'])));
    let feeHeld = false;
    for (const j of searching) if ((await jobEscrowBalance(j.id)) > 0) feeHeld = true;
    if (moving.length || feeHeld) out.push('a delivery you paid for is still open');
  }
  const reports = await db
    .select({ id: supportCases.id })
    .from(supportCases)
    .where(and(eq(supportCases.reporterKind, s.kind), eq(supportCases.reporterId, s.id), inArray(supportCases.status, ['open', 'in_review', 'escalated'])));
  if (reports.length) out.push('a report you filed is still open');
  return out;
}

export async function pendingDeletion(s: Subject): Promise<DeletionRequest | undefined> {
  return (
    await db
      .select()
      .from(deletionRequests)
      .where(and(eq(deletionRequests.subjectKind, s.kind), eq(deletionRequests.subjectId, s.id), eq(deletionRequests.status, 'pending')))
  )[0];
}

export async function requestDeletion(s: Subject, channel: 'web' | 'ussd'): Promise<DeletionRequest> {
  await profile(s);
  return (
    (await pendingDeletion(s)) ??
    (await db.insert(deletionRequests).values({ subjectKind: s.kind, subjectId: s.id, channel }).returning())[0]!
  );
}

export async function cancelDeletion(s: Subject): Promise<void> {
  await db
    .update(deletionRequests)
    .set({ status: 'cancelled', decidedAt: Date.now() })
    .where(and(eq(deletionRequests.subjectKind, s.kind), eq(deletionRequests.subjectId, s.id), eq(deletionRequests.status, 'pending')));
}

export async function deletionQueue() {
  const rows = await db.select().from(deletionRequests).where(eq(deletionRequests.status, 'pending')).orderBy(asc(deletionRequests.createdAt));
  return Promise.all(
    rows.map(async (r) => {
      const s = { kind: r.subjectKind, id: r.subjectId };
      const p = (await profile(s)) as unknown as { name: string; phone: string | null };
      return { id: r.id, kind: r.subjectKind, name: p.name, phone: p.phone, channel: r.channel, requestedAt: r.createdAt, blockers: await deletionBlockers(s) };
    }),
  );
}

/** What a removed account is called where its name still has to appear (an old order, a receipt). */
export const DELETED_NAME = 'Deleted account';

export async function completeDeletion(requestId: string, reviewer: string): Promise<void> {
  const request = (await db.select().from(deletionRequests).where(eq(deletionRequests.id, requestId)))[0];
  if (!request) throw notFound('request');
  if (request.status !== 'pending') throw new DomainError('This request has already been dealt with', 'DELETION_DONE', 409);
  const s: Subject = { kind: request.subjectKind, id: request.subjectId };
  const blockers = await deletionBlockers(s);
  if (blockers.length) throw new DomainError(`Not yet: ${blockers.join('; ')}`, 'DELETION_BLOCKED', 409);
  const before = await profile(s);
  const phone = before.phone;
  // Phones are unique: the placeholder keeps the row valid and lets the real number register afresh.
  const gone = `deleted:${s.id}`;

  // Close their side of every open offer (a bid on a listing hangs off no request of theirs).
  if (s.kind !== 'driver') {
    const side = s.kind;
    const mine = side === 'farmer' ? eq(offers.farmerId, s.id) : eq(offers.buyerId, s.id);
    for (const o of await db.select().from(offers).where(and(mine, eq(offers.status, 'open')))) {
      if (o.turn === side) await rejectOffer(o.id, side, s.id, 'web');
      else await withdrawOffer(o.id, side, s.id, 'web');
    }
  }

  // Withdraw what is still on the market, through the same code the owner would use, so open offers close.
  if (s.kind === 'farmer') {
    const live = await db.select({ id: lots.id }).from(lots).where(and(eq(lots.farmerId, s.id), inArray(lots.status, ['registered', 'matched'])));
    for (const l of live) await withdrawLot(l.id, s.id);
    await endGroupsFor(s.id);
  }
  if (s.kind === 'buyer') {
    const live = await db.select({ id: demands.id }).from(demands).where(and(eq(demands.buyerId, s.id), inArray(demands.status, ['open', 'partially_matched'])));
    for (const d of live) await withdrawDemand(d.id, s.id);
  }

  const recordings = phone
    ? (await db.select({ audioRef: voiceListings.audioRef }).from(voiceListings).where(eq(voiceListings.phone, phone))).map((r) => r.audioRef)
    : [];

  await db.transaction(async (tx) => {
    const taken = await tx
      .update(deletionRequests)
      .set({ status: 'completed', decidedBy: reviewer, decidedAt: Date.now() })
      .where(and(eq(deletionRequests.id, request.id), eq(deletionRequests.status, 'pending')))
      .returning({ id: deletionRequests.id });
    if (taken.length === 0) throw new DomainError('This request has already been dealt with', 'DELETION_DONE', 409);
    // Checked again here: an offer may have been accepted while the market was being cleared.
    const now = await deletionBlockers(s);
    if (now.length) throw new DomainError(`Not yet: ${now.join('; ')}`, 'DELETION_BLOCKED', 409);

    if (s.kind === 'farmer') {
      await tx.update(farmers).set({ name: DELETED_NAME, phone: gone, momoMsisdn: '', district: null, gpsLat: null, gpsLng: null }).where(eq(farmers.id, s.id));
      await tx.update(lots).set({ community: null, landmark: null, gpsLat: null, gpsLng: null }).where(eq(lots.farmerId, s.id));
    } else if (s.kind === 'buyer') {
      await tx.update(buyers).set({ name: DELETED_NAME, phone: gone, momoMsisdn: '', email: null, company: null, gpsLat: null, gpsLng: null }).where(eq(buyers.id, s.id));
      await tx.update(demands).set({ gpsLat: null, gpsLng: null }).where(eq(demands.buyerId, s.id));
      await tx.delete(buyerNotifications).where(eq(buyerNotifications.buyerId, s.id));
    } else {
      await tx.update(drivers).set({ name: DELETED_NAME, phone: gone, momoMsisdn: '', pinHash: null, gpsLat: null, gpsLng: null, active: false }).where(eq(drivers.id, s.id));
    }

    // Reporting prices is a role F2M gives a person by their phone or login: the same person, so it goes too.
    // The reporter row stays (its reports and their audit trail point at it), without name, number or login.
    const logins = (await tx.select({ authUserId: accounts.authUserId }).from(accounts).where(or(eq(accounts.farmerId, s.id), eq(accounts.buyerId, s.id), eq(accounts.driverId, s.id)))).map((a) => a.authUserId);
    const asReporter = [...(phone ? [eq(priceReporters.phone, phone)] : []), ...(logins.length ? [inArray(priceReporters.authUserId, logins)] : [])];
    if (asReporter.length) {
      for (const r of await tx.select({ id: priceReporters.id }).from(priceReporters).where(or(...asReporter))) {
        await tx.update(priceReporters).set({ name: DELETED_NAME, phone: `deleted:${r.id}`, authUserId: null, status: 'paused' }).where(eq(priceReporters.id, r.id));
        await tx.insert(priceReporterEvents).values({ reporterId: r.id, action: 'paused', actor: reviewer, note: 'Account deleted at their request' });
      }
    }

    // The login no longer leads anywhere.
    await tx.delete(accounts).where(or(eq(accounts.farmerId, s.id), eq(accounts.buyerId, s.id), eq(accounts.driverId, s.id)));
    if (s.kind !== 'driver') {
      await tx.delete(priceWatches).where(and(eq(priceWatches.role, s.kind), eq(priceWatches.ownerId, s.id)));
    }
    await tx.delete(alertLog).where(eq(alertLog.recipient, `${s.kind}:${s.id}`));
    // Review flags about this person and their history (Act 843 s.26: data must not outlive its use). Flags about a
    // lot or an order stay with that record; they carry only ids and counts.
    if (s.kind !== 'driver') {
      const theirFlags = (await tx.select({ id: riskFlags.id }).from(riskFlags).where(and(eq(riskFlags.subjectKind, s.kind), eq(riskFlags.subjectId, s.id)))).map((f) => f.id);
      if (theirFlags.length) {
        await tx.delete(flagEvents).where(inArray(flagEvents.flagId, theirFlags));
        await tx.delete(riskFlags).where(inArray(riskFlags.id, theirFlags));
      }
    }
    // What they wrote, and the notes about them.
    await tx.update(ratings).set({ comment: null }).where(and(eq(ratings.raterKind, s.kind), eq(ratings.raterId, s.id)));
    await tx.update(verifications).set({ note: null }).where(and(eq(verifications.subjectKind, s.kind), eq(verifications.subjectId, s.id)));
    await tx.update(inspections).set({ reason: null }).where(and(eq(inspections.requestedByKind, s.kind as 'buyer' | 'farmer'), eq(inspections.requestedById, s.id)));
    // The words of their reports; the reports themselves, and F2M's answers, stay.
    const theirCases = (await tx.select({ id: supportCases.id }).from(supportCases).where(and(eq(supportCases.reporterKind, s.kind), eq(supportCases.reporterId, s.id)))).map((c) => c.id);
    if (theirCases.length) {
      await tx.update(supportCaseEvents).set({ text: '(removed)' }).where(and(inArray(supportCaseEvents.caseId, theirCases), eq(supportCaseEvents.actor, 'reporter')));
    }
    // Where their deliveries started or ended. The columns cannot be empty, so each point becomes (0, 0).
    if (s.kind !== 'driver') {
      const orders = (await tx.select({ id: contracts.id }).from(contracts).where(contractsOf(s)!)).map((c) => c.id);
      if (orders.length) {
        await tx
          .update(deliveryJobs)
          .set(s.kind === 'farmer' ? { pickupLat: 0, pickupLng: 0 } : { dropoffLat: 0, dropoffLng: 0 })
          .where(inArray(deliveryJobs.contractId, orders));
      }
    }
    if (phone) {
      await tx.delete(notifications).where(eq(notifications.phone, phone));
      await tx.delete(ussdSessions).where(eq(ussdSessions.phone, phone));
      await tx.update(voiceCalls).set({ phone: gone, state: null, outcome: null }).where(eq(voiceCalls.phone, phone));
      await tx.update(voiceListings).set({ phone: gone, audioRef: null, transcript: null, translatedText: null, parsed: null }).where(eq(voiceListings.phone, phone));
    }
  });

  // The recordings F2M itself holds (a carrier keeps its own). After the records are gone: a file
  // that will not delete must not leave the account half removed.
  for (const ref of recordings) {
    const key = /recordings\/[\w-]+\.(wav|webm)$/.exec(ref ?? '')?.[0];
    if (key) await getMediaStore().remove(key).catch((err) => console.error(`[privacy] recording ${key} not removed:`, err));
  }
}
