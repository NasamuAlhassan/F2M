import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import {
  accounts,
  buyers,
  contracts,
  deliveryJobs,
  drivers,
  farmers,
  gradings,
  inspections,
  inspectors,
  lots,
  type Contract,
  type Inspection,
  type Inspector,
} from '../db/schema';
import { t } from '../i18n';
import { queueBuyerNotification } from './buyerNotifications';
import { getContract } from './contracts';
import { DomainError, notFound } from './errors';
import { normalizePhone } from './farmers';
import { afterGrade, canDispute, commitGrade, finishedGradings } from './gradingFlow';
import { openInspection, standDown, startAppeal } from './inspectionHold';
import { queueSms } from './notifications';
import { listPhotosForContract } from './photos';
import { getActiveRubric, getCommodityById, getRegion, getRubricById } from './registries';
import { appendLotEvent } from './trace';

/**
 * Independent inspection (vision §12, "inspected"). Either side of an order asks; a reviewer
 * sends someone who is neither side; the inspector records what they saw and what they
 * measured. While the order has no final grade the finding becomes the grade; later it is
 * evidence for whoever decides a claim. Nobody pays the inspector through the app.
 */

/** An order can be inspected from the money being held until the buyer has it. */
const INSPECTABLE = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DISPUTED', 'DELIVERED', 'CLAIMED'];
/** The order has no final grade yet, so the inspector's finding is it. */
const GRADE_OPEN = ['PICKUP_CONFIRMED', 'DISPUTED'];

export const INSPECTION_BANDS = ['A', 'B', 'C', 'REJECT'] as const;
export type InspectionBand = (typeof INSPECTION_BANDS)[number];

const dueFrom = (now: number) => now + config.INSPECTION_DUE_HOURS * 60 * 60 * 1000;

export interface InspectionParty {
  kind: 'buyer' | 'farmer';
  id: string;
}

export function canBeInspected(contract: Pick<Contract, 'state'>): boolean {
  return INSPECTABLE.includes(contract.state);
}

// ── inspectors ───────────────────────────────────────────────────────────

export async function addInspector(input: {
  authUserId: string;
  name: string;
  phone: string;
  regionCode: string;
  credentials: string;
  reviewer: string;
}): Promise<Inspector> {
  getRegion(input.regionCode); // refuses an unknown region
  const values = {
    name: input.name.trim(),
    phone: normalizePhone(input.phone),
    regionCode: input.regionCode,
    credentials: input.credentials.trim(),
    active: true,
    addedBy: input.reviewer,
  };
  return (
    await db
      .insert(inspectors)
      .values({ authUserId: input.authUserId.trim(), ...values })
      .onConflictDoUpdate({ target: inspectors.authUserId, set: values })
      .returning()
  )[0]!;
}

export async function setInspectorActive(id: string, active: boolean): Promise<Inspector> {
  const row = (await db.update(inspectors).set({ active }).where(eq(inspectors.id, id)).returning())[0];
  if (!row) throw notFound('inspector');
  if (!active) {
    // Their open jobs go back to the desk: nothing waits on someone who can no longer report.
    const theirs = await db.select().from(inspections).where(and(eq(inspections.inspectorId, id), eq(inspections.status, 'assigned')));
    for (const job of theirs) {
      const freed = await db
        .update(inspections)
        .set({ status: 'requested', inspectorId: null })
        .where(and(eq(inspections.id, job.id), eq(inspections.status, 'assigned'), eq(inspections.inspectorId, id)))
        .returning({ id: inspections.id });
      if (freed.length) await standDown(job);
    }
  }
  return row;
}

export async function listInspectors(opts: { regionCode?: string } = {}): Promise<Array<Inspector & { inspectionsDone: number }>> {
  const all = await db.select().from(inspectors).orderBy(asc(inspectors.name));
  const done = await db.select({ inspectorId: inspections.inspectorId }).from(inspections).where(eq(inspections.status, 'done'));
  return all
    .filter((i) => !opts.regionCode || i.regionCode === opts.regionCode)
    .map((i) => ({ ...i, inspectionsDone: done.filter((d) => d.inspectorId === i.id).length }));
}

export async function inspectorForLogin(authUserId: string): Promise<Inspector | undefined> {
  return (await db.select().from(inspectors).where(and(eq(inspectors.authUserId, authUserId), eq(inspectors.active, true))))[0];
}

// ── asking ───────────────────────────────────────────────────────────────

type Step = 'Requested' | 'Assigned' | 'Done' | 'Cancelled';

async function tellBoth(c: Contract, step: Step, params: Record<string, string> = {}): Promise<void> {
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  const commodity = getCommodityById(c.commodityId);
  if (farmer) {
    await queueSms({
      phone: farmer.phone,
      locale: farmer.locale,
      templateKey: `sms.inspection${step}`,
      params: { commodity: t(farmer.locale, commodity.nameKey), ...params, ...(params.band ? { band: t(farmer.locale, `band.${params.band}`) } : {}) },
      contractId: c.id,
      lotId: c.lotId,
    });
  }
  await queueBuyerNotification({
    buyerId: c.buyerId,
    templateKey: `notif.inspection${step}`,
    params: { commodity: t('en', commodity.nameKey), ...params, ...(params.band ? { band: t('en', `band.${params.band}`) } : {}) },
    contractId: c.id,
    lotId: c.lotId,
  });
}

export async function requestInspection(input: {
  contractId: string;
  by: InspectionParty;
  channel: 'web' | 'ussd';
  reason?: string;
}): Promise<{ inspection: Inspection; already: boolean }> {
  const first = await getContract(input.contractId);
  // Not theirs: say nothing about it.
  if ((input.by.kind === 'buyer' ? first.buyerId : first.farmerId) !== input.by.id) throw notFound('order');

  const result = await db.transaction(async (tx) => {
    // Two taps, or both sides asking at once, make one request.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`inspection:${first.id}`}))`);
    const c = await getContract(first.id);
    if (!canBeInspected(c)) throw new DomainError('This order can no longer be inspected', 'INVALID_STATE', 409);
    const appealing = c.state === 'DISPUTED' && input.by.kind === 'farmer';
    const open = await openInspection(c.id);
    if (open) {
      // Someone had already asked: the farmer asking now, on a disputed grade, still counts as their appeal.
      const appealed = appealing && (await startAppeal(open));
      return { contract: c, inspection: (await openInspection(c.id))!, already: !appealed };
    }
    const done = await tx.select({ id: inspections.id }).from(inspections).where(and(eq(inspections.contractId, c.id), eq(inspections.status, 'done')));
    if (done.length) throw new DomainError('This order has already been inspected. Report a problem to F2M if you disagree.', 'ALREADY_INSPECTED', 409);
    let inspection = (
      await tx
        .insert(inspections)
        .values({
          contractId: c.id,
          requestedByKind: input.by.kind,
          requestedById: input.by.id,
          channel: input.channel,
          reason: input.reason?.trim() || null,
          dueAt: dueFrom(Date.now()),
        })
        .returning()
    )[0]!;
    if (appealing && (await startAppeal(inspection))) inspection = (await openInspection(c.id))!;
    await appendLotEvent(tx, { lotId: c.lotId, type: 'INSPECTION_REQUESTED', actorType: input.by.kind, actorId: input.by.id, payload: { contractId: c.id } });
    return { contract: c, inspection, already: false };
  });
  if (!result.already) await tellBoth(result.contract, 'Requested');
  return { inspection: result.inspection, already: result.already };
}

/**
 * Whether this side can still ask: nothing asked yet, a farmer who may still dispute the grade (asking
 * is their dispute, even after the buyer asked: D-070), or one who has not appealed their disputed grade.
 */
export async function canAskForInspection(contract: Contract, kind: InspectionParty['kind']): Promise<boolean> {
  if (!canBeInspected(contract)) return false;
  if (kind === 'farmer' && (await canDispute(contract))) return true;
  const rows = await db.select().from(inspections).where(eq(inspections.contractId, contract.id));
  if (rows.every((r) => r.status === 'cancelled')) return true;
  const open = rows.find((r) => r.status === 'requested' || r.status === 'assigned');
  return kind === 'farmer' && contract.state === 'DISPUTED' && open !== undefined && rows.every((r) => r.appealDueAt === null);
}

// ── F2M sends someone ────────────────────────────────────────────────────

/** An inspector must be neither side of the order, nor its driver. */
async function assertIndependent(c: Contract, inspector: Inspector): Promise<void> {
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, c.buyerId)))[0];
  const jobs = await db.select().from(deliveryJobs).where(eq(deliveryJobs.contractId, c.id));
  const driverIds = jobs.flatMap((j) => (j.driverId ? [j.driverId] : []));
  const carriers = driverIds.length ? await db.select().from(drivers).where(inArray(drivers.id, driverIds)) : [];
  const login = (await db.select().from(accounts).where(eq(accounts.authUserId, inspector.authUserId)))[0];

  // Compare the last nine digits, so 0244…, 233244… and +233244… are one number.
  const tail = (n: string | null | undefined) => (n ?? '').replace(/\D/g, '').slice(-9);
  const phones = [farmer, buyer, ...carriers].flatMap((p) => [tail(p?.phone), tail(p?.momoMsisdn)]).filter(Boolean);
  const loginIsAParty =
    login && (login.farmerId === c.farmerId || login.buyerId === c.buyerId || (login.driverId !== null && driverIds.includes(login.driverId)));
  if (phones.includes(tail(inspector.phone)) || loginIsAParty) {
    throw new DomainError('That inspector is one of the people on this order', 'NOT_INDEPENDENT', 409);
  }
}

async function getInspection(id: string): Promise<Inspection> {
  const row = (await db.select().from(inspections).where(eq(inspections.id, id)))[0];
  if (!row) throw notFound('inspection');
  return row;
}

const closed = () => new DomainError('This inspection is closed', 'INSPECTION_CLOSED', 409);
const stillOpen = (id: string) => and(eq(inspections.id, id), inArray(inspections.status, ['requested', 'assigned']));

export async function assignInspection(id: string, inspectorId: string): Promise<Inspection> {
  const inspection = await getInspection(id);
  if (inspection.status !== 'requested' && inspection.status !== 'assigned') throw closed();
  const inspector = (await db.select().from(inspectors).where(and(eq(inspectors.id, inspectorId), eq(inspectors.active, true))))[0];
  if (!inspector) throw notFound('inspector');
  const c = await getContract(inspection.contractId);
  if (!canBeInspected(c)) throw new DomainError('This order can no longer be inspected', 'INVALID_STATE', 409);
  await assertIndependent(c, inspector);

  const asSeen = inspection.inspectorId === null ? isNull(inspections.inspectorId) : eq(inspections.inspectorId, inspection.inspectorId);
  const updated = (await db.update(inspections).set({ status: 'assigned', inspectorId, dueAt: dueFrom(Date.now()) }).where(and(stillOpen(id), asSeen)).returning())[0];
  if (!updated) throw closed();
  if (inspection.inspectorId && inspection.inspectorId !== inspectorId) await standDown(inspection);
  await tellBoth(c, 'Assigned', { name: inspector.name, phone: inspector.phone });
  await queueSms({
    phone: inspector.phone,
    locale: 'en',
    templateKey: 'sms.inspectorJob',
    params: { commodity: t('en', getCommodityById(c.commodityId).nameKey), kg: c.quantityKg },
    contractId: c.id,
    lotId: c.lotId,
  });
  return updated;
}

export async function cancelInspection(id: string, reason: string): Promise<void> {
  const inspection = await getInspection(id);
  const cancelled = await db
    .update(inspections)
    .set({ status: 'cancelled', cancelReason: reason.trim() })
    .where(stillOpen(id))
    .returning({ id: inspections.id });
  if (!cancelled.length) throw closed();
  await standDown(inspection);
  await tellBoth(await getContract(inspection.contractId), 'Cancelled', { reason: reason.trim() });
}

/** The rubric this order is judged by: the one it was first graded with, else the current one. */
async function rubricFor(c: Contract) {
  const previous = await finishedGradings(c.id);
  return previous.length ? getRubricById(previous[previous.length - 1]!.rubricId) : getActiveRubric(c.commodityId);
}

// ── the finding ──────────────────────────────────────────────────────────

export interface Finding {
  gradeBand: InspectionBand;
  measuredKg?: number;
  moisturePercent?: number;
  sampleNote?: string;
  observations: string;
}

export async function submitInspection(id: string, inspector: Inspector, finding: Finding): Promise<Inspection> {
  const inspection = await getInspection(id);
  if (inspection.inspectorId !== inspector.id) throw notFound('inspection'); // someone else's job
  if (inspection.status !== 'assigned') throw closed();
  const observations = finding.observations.trim();

  // The finding, its trace and, when it is the grade, the order's move: all or none.
  const record = () =>
    db.transaction(async () => {
      const c = await getContract(inspection.contractId);
      if (!canBeInspected(c)) throw closed();
      if (c.state === 'FUNDS_HELD') {
        throw new DomainError('Ask the farmer or buyer to confirm pickup first, then send the finding', 'PICKUP_NOT_CONFIRMED', 409);
      }
      await assertIndependent(c, inspector);
      const applies = GRADE_OPEN.includes(c.state);
      const done = (
        await db
          .update(inspections)
          .set({
            status: 'done',
            completedAt: Date.now(),
            gradeBand: finding.gradeBand,
            measuredKg: finding.measuredKg ?? null,
            moisturePercent: finding.moisturePercent ?? null,
            sampleNote: finding.sampleNote?.trim() || null,
            observations,
            appliedAsGrade: applies,
          })
          .where(and(eq(inspections.id, id), eq(inspections.status, 'assigned'), eq(inspections.inspectorId, inspector.id)))
          .returning()
      )[0];
      if (!done) throw closed();
      await appendLotEvent(db, {
        lotId: c.lotId,
        type: 'INSPECTED',
        actorType: 'inspector',
        actorId: inspector.id,
        payload: { contractId: c.id, applied: applies, gradeBand: finding.gradeBand, ...(finding.measuredKg ? { measuredKg: finding.measuredKg } : {}) },
      });
      if (!applies) return { done, contract: c, grading: null };

      const previous = await finishedGradings(c.id);
      const { rubric } = await rubricFor(c);
      const attempt = (await db.select({ id: gradings.id }).from(gradings).where(eq(gradings.contractId, c.id))).length + 1;
      const grading = (
        await db
          .insert(gradings)
          .values({
            contractId: c.id,
            lotId: c.lotId,
            rubricId: rubric.id,
            attempt,
            provider: 'inspector',
            gradeBand: finding.gradeBand,
            reasons: JSON.stringify([{ criterion: 'inspection', observation: observations, bandForCriterion: finding.gradeBand }]),
            status: 'completed',
          })
          .returning()
      )[0]!;
      await commitGrade(c, grading, previous);
      return { done, contract: c, grading };
    });

  let result;
  try {
    result = await record();
  } catch (err) {
    // The order moved under us (an AI grade landed): record again against where it is now.
    if (!(err instanceof DomainError && (err.code === 'STATE_CHANGED' || err.code === 'INVALID_TRANSITION'))) throw err;
    result = await record();
  }
  if (result.grading) await afterGrade(result.contract, result.grading);
  await tellBoth(result.contract, 'Done', { band: finding.gradeBand });
  return result.done;
}

// ── who sees what ────────────────────────────────────────────────────────

const findingOf = (r: Inspection) =>
  r.status === 'done'
    ? { gradeBand: r.gradeBand, measuredKg: r.measuredKg, moisturePercent: r.moisturePercent, sampleNote: r.sampleNote, observations: r.observations }
    : null;

/** An order's inspections as its two sides, and a claim reviewer, see them. */
export async function inspectionsForContract(contractId: string) {
  const rows = await db.select().from(inspections).where(eq(inspections.contractId, contractId)).orderBy(desc(inspections.createdAt));
  const people = rows.length ? await db.select().from(inspectors) : [];
  return rows.map((r) => {
    const who = people.find((p) => p.id === r.inspectorId);
    return {
      id: r.id,
      status: r.status,
      requestedBy: r.requestedByKind,
      requestedAt: r.createdAt,
      dueAt: r.dueAt,
      completedAt: r.completedAt,
      appliedAsGrade: r.appliedAsGrade,
      cancelReason: r.cancelReason,
      // The inspector's number only while they are expected.
      inspector: who ? { name: who.name, credentials: who.credentials, phone: r.status === 'assigned' ? who.phone : null } : null,
      finding: findingOf(r),
    };
  });
}

/** What an inspector needs to do a job: the produce, the place and who to meet. No prices. */
async function jobView(r: Inspection) {
  const c = await getContract(r.contractId);
  const lot = (await db.select().from(lots).where(eq(lots.id, c.lotId)))[0]!;
  const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
  const buyer = (await db.select().from(buyers).where(eq(buyers.id, c.buyerId)))[0];
  const commodity = getCommodityById(c.commodityId);
  const open = r.status === 'assigned' && canBeInspected(c);
  return {
    id: r.id,
    status: r.status,
    dueAt: r.dueAt,
    completedAt: r.completedAt,
    reason: r.reason,
    requestedBy: r.requestedByKind,
    order: { id: c.id, state: c.state, commodity: commodity.code, quantityKg: c.quantityKg, declaredBand: lot.qualityDeclared ? lot.declaredBand : null },
    rubric: (await rubricFor(c)).doc,
    findingBecomesGrade: open && GRADE_OPEN.includes(c.state),
    place: open ? { region: lot.regionCode, community: lot.community, landmark: lot.landmark, lat: lot.gpsLat, lng: lot.gpsLng } : null,
    farmer: farmer ? { name: farmer.name, phone: open ? farmer.phone : null } : null,
    buyer: buyer ? { name: buyer.name, phone: open ? buyer.phone : null } : null,
    photos: open ? (await listPhotosForContract(c.id)).map((p) => ({ id: p.id, path: p.path, createdAt: p.createdAt })) : [],
    finding: findingOf(r),
  };
}

export async function inspectorJobs(inspector: Inspector) {
  const withStatus = (status: 'assigned' | 'done') =>
    db.select().from(inspections).where(and(eq(inspections.inspectorId, inspector.id), eq(inspections.status, status)));
  // Every open job, oldest first, then recent finished ones: a busy list never hides work still to do.
  const rows = [...(await withStatus('assigned').orderBy(asc(inspections.createdAt))), ...(await withStatus('done').orderBy(desc(inspections.createdAt)).limit(30))];
  return Promise.all(rows.map(jobView));
}

/** The order of a job this inspector still has open (to add photos to it). */
export async function inspectorOpenOrder(id: string, inspector: Inspector): Promise<string> {
  const inspection = await getInspection(id);
  if (inspection.inspectorId !== inspector.id || inspection.status !== 'assigned') throw notFound('inspection');
  return inspection.contractId;
}

/** The reviewer's desk: what still needs someone sent or a finding, oldest first. */
export async function inspectionQueue(now = Date.now()) {
  const rows = await db.select().from(inspections).where(inArray(inspections.status, ['requested', 'assigned'])).orderBy(asc(inspections.createdAt));
  return Promise.all(
    rows.map(async (r) => {
      const c = (await db.select().from(contracts).where(eq(contracts.id, r.contractId)))[0]!;
      const lot = (await db.select().from(lots).where(eq(lots.id, c.lotId)))[0]!;
      const farmer = (await db.select().from(farmers).where(eq(farmers.id, c.farmerId)))[0];
      const buyer = (await db.select().from(buyers).where(eq(buyers.id, c.buyerId)))[0];
      return {
        id: r.id,
        status: r.status,
        requestedBy: r.requestedByKind,
        channel: r.channel,
        reason: r.reason,
        requestedAt: r.createdAt,
        dueAt: r.dueAt,
        overdue: now > r.dueAt,
        inspectorId: r.inspectorId,
        order: { id: c.id, state: c.state, commodity: getCommodityById(c.commodityId).code, quantityKg: c.quantityKg, region: lot.regionCode, community: lot.community },
        farmer: farmer ? { name: farmer.name, phone: farmer.phone } : null,
        buyer: buyer ? { name: buyer.name, phone: buyer.phone ?? null } : null,
      };
    }),
  );
}
