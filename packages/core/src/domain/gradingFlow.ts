import crypto from 'node:crypto';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import { gradings, inspections, type Contract, type Grading, type Photo } from '../db/schema';
import { gradeWithFallback, GRADING_MAX_IMAGES, type GradingImage, type GradingResult } from '../providers/grading/index';
import { transitionContract } from '../state/contractMachine';
import { queueBuyerNotification } from './buyerNotifications';
import { contractPriceTerms, getContract } from './contracts';
import { DomainError } from './errors';
import { getFarmerById } from './farmers';
import { assertNoInspectionAhead } from './inspectionHold';
import { requestInspection } from './inspections';
import { queueSms } from './notifications';
import { getJobForContract } from './logistics';
import { refundHold } from './paymentFlow';
import { advanceFor, confirmReceipt, farmerPaid, markDelivered, orderTotal, payAdvance } from './settlement';
import { listPhotosForContract, photoAsGradingImage } from './photos';
import { getActiveRubric, getCommodityById, getRubricById } from './registries';
import { appendLotEvent } from './trace';
import { formatGhs, rubricDocSchema, type GradeBand } from './types';
import { queueVoiceCall } from './voiceCalls';
import { t } from '../i18n';

/**
 * Finished grades an order can have: the first, and the inspector's after a dispute. A model grades
 * an order once; a dispute is decided by an independent inspector whose grade is final (the owner's
 * rule, 2027-01-01, D-070). Orders disputed before then may hold an older model re-grade instead.
 */
const MAX_GRADING_ATTEMPTS = 2;

export async function confirmPickup(contractId: string, actor: { type: 'farmer' | 'buyer'; id: string }): Promise<Contract> {
  return transitionContract(contractId, 'PICKUP_CONFIRMED', actor);
}

export async function listGradingsForContract(contractId: string): Promise<Grading[]> {
  return (await db.select().from(gradings).where(eq(gradings.contractId, contractId)).orderBy(desc(gradings.attempt)));
}

/**
 * The gradings that count: ones that produced a grade. An attempt that failed, or was cut
 * off before it answered (a model host that hung until the request was stopped), leaves a
 * row behind; counting it would use up the farmer's one re-grade and leave a disputed
 * order with no way forward.
 */
export async function finishedGradings(contractId: string): Promise<Grading[]> {
  return (await listGradingsForContract(contractId)).filter(finished);
}

const finished = (g: Grading) => g.status !== 'failed' && g.status !== 'pending';

/** finishedGradings for many orders in one query, by order id, newest attempt first. */
export async function finishedGradingsFor(contractIds: string[]): Promise<Map<string, Grading[]>> {
  const unique = [...new Set(contractIds)];
  const out = new Map<string, Grading[]>(unique.map((id) => [id, []]));
  if (unique.length === 0) return out;
  const rows = await db.select().from(gradings).where(inArray(gradings.contractId, unique)).orderBy(desc(gradings.attempt));
  for (const g of rows) if (finished(g)) out.get(g.contractId)?.push(g);
  return out;
}

/**
 * The photos a grade is given: the newest three (GRADING_MAX_IMAGES), so a re-grade after a
 * dispute sees a photo added since. Groq's vision model takes at most three a request; sending
 * more used to cost the real grade. Ties on time fall to the id, so the choice never varies.
 */
export function photosToGrade(photos: Photo[]): Photo[] {
  return [...photos].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)).slice(0, GRADING_MAX_IMAGES);
}

/** What a real reading is saved under: the rubric version and the photos' bytes, in any order. */
export function photosHash(rubricId: string, images: GradingImage[]): string {
  const each = images.map((i) => crypto.createHash('sha256').update(Buffer.from(i.base64, 'base64')).digest('hex')).sort();
  return crypto.createHash('sha256').update([rubricId, ...each].join('\n')).digest('hex');
}

/**
 * The latest real model reading of exactly these photos under this rubric: a grade a model gave
 * itself, never a stand-in, an inspector's finding or a reading that was itself reused.
 */
async function savedReading(hash: string): Promise<Grading | undefined> {
  return (
    await db
      .select()
      .from(gradings)
      .where(
        and(
          eq(gradings.photosHash, hash),
          eq(gradings.provider, 'hf'),
          isNull(gradings.reusedFrom),
          inArray(gradings.status, ['completed', 'disputed', 'resolved']),
        ),
      )
      .orderBy(desc(gradings.createdAt))
      .limit(1)
  )[0];
}

/**
 * Who gave a grade, as every screen must say it: a real model (named, with when it read the
 * photos and which ones), the stand-in (its band comes from the photo bytes, not from looking at
 * them, so it is never called AI), or an independent inspector.
 */
export interface GraderView {
  kind: 'ai' | 'standin' | 'inspector';
  /** The vision model that read the photos ('ai' only). */
  model: string | null;
  /** When it read them; for a reused reading, the first reading's time ('ai' only). */
  readAt: number | null;
  /** The reading was reused from an earlier grade of the same photos. */
  reused: boolean;
  /** The photos the model read ('ai' only). */
  photoIds: string[];
}

/** The grader behind a grading row; null while no grade was given (pending or failed). */
export function graderOf(g: Grading): GraderView | null {
  if (g.gradeBand === null) return null;
  if (g.provider === 'inspector') return { kind: 'inspector', model: null, readAt: null, reused: false, photoIds: [] };
  if (g.provider !== 'hf') return { kind: 'standin', model: null, readAt: null, reused: false, photoIds: [] };
  let photoIds: string[] = [];
  try {
    const ids: unknown = JSON.parse(g.photoIds ?? '[]');
    if (Array.isArray(ids)) photoIds = ids.filter((id): id is string => typeof id === 'string');
  } catch {
    // an unreadable list names no photo
  }
  return { kind: 'ai', model: g.model, readAt: g.readAt ?? g.createdAt, reused: g.reusedFrom !== null, photoIds };
}

/**
 * Photograph-and-grade: reads the contract's pickup photos, grades them
 * against the commodity's PINNED rubric version and freezes grade + final amount
 * onto the contract. A model's REJECT waits through the farmer's window (D-069).
 * Never on a disputed order: an independent inspector grades that (D-070).
 */
export async function runGrading(contractId: string): Promise<Grading> {
  const contract = await getContract(contractId);
  if (contract.state !== 'PICKUP_CONFIRMED' && contract.state !== 'DISPUTED') {
    throw new DomainError(`Cannot grade a contract in ${contract.state}`, 'INVALID_STATE', 409);
  }
  await assertNoInspectionAhead(contract); // an independent inspector's finding comes first
  // A contested grade is decided by a person (the owner's rule, 2027-01-01): the farmer's dispute
  // booked an inspector, and no model grades the order again, even once that inspector is late.
  if (contract.state === 'DISPUTED') {
    throw new DomainError('The farmer disputed this grade, so an independent inspector grades it. The AI does not grade it again.', 'DISPUTE_FOR_INSPECTOR', 409);
  }
  const photos = await listPhotosForContract(contractId);
  if (photos.length === 0) {
    throw new DomainError('Grading requires at least one pickup photo', 'NO_PHOTOS', 409);
  }

  const previous = await finishedGradings(contractId);
  if (previous.length + 1 > MAX_GRADING_ATTEMPTS) {
    throw new DomainError('Re-grade already performed — the second grade is final', 'GRADING_EXHAUSTED', 409);
  }

  // Under the rubric version the lot was first graded with, if it ever was.
  const commodity = getCommodityById(contract.commodityId);
  const { rubric, doc } =
    previous.length > 0 ? getRubricById(previous[previous.length - 1]!.rubricId) : getActiveRubric(commodity.id);
  rubricDocSchema.parse(doc); // belt and braces — the rubric drives money
  // The row's own number counts every try, so two rows never share one.
  const attempt = (await listGradingsForContract(contractId)).length + 1;
  const chosen = photosToGrade(photos);
  const images = await Promise.all(chosen.map(photoAsGradingImage));
  const hash = photosHash(rubric.id, images);

  const pending = (await db
        .insert(gradings)
        .values({
          contractId,
          lotId: contract.lotId,
          rubricId: rubric.id,
          attempt,
          provider: 'mock', // overwritten with the provider that actually answered
          status: 'pending',
          photoIds: JSON.stringify(chosen.map((p) => p.id)),
          photosHash: hash,
        })
        .returning())[0]!;

  // A real model's reading of these same photos under this rubric answers again, dated and named:
  // no second call, and no stand-in while it exists. Only for a first grade.
  const saved = previous.length === 0 ? await savedReading(hash) : undefined;
  let result: GradingResult;
  let readAt: number | null = null;
  if (saved) {
    result = {
      gradeBand: saved.gradeBand!,
      confidence: saved.confidence ?? 0,
      reasons: JSON.parse(saved.reasons ?? '[]') as GradingResult['reasons'],
      provider: 'hf',
      model: saved.model ?? undefined,
      raw: { reusedFrom: saved.id },
    };
    readAt = saved.readAt ?? saved.createdAt;
  } else {
    try {
      result = await gradeWithFallback({ commodityCode: commodity.code, rubric: doc, images });
    } catch (err) {
      (await db.update(gradings).set({ status: 'failed', rawResponse: String(err) }).where(eq(gradings.id, pending.id)));
      throw err;
    }
    if (result.provider === 'hf') readAt = Date.now();
  }
  // The stand-in grader's band is a hash of the stored photos, which whoever uploads them
  // can read and choose. It may decide only where no real money moves.
  if (result.provider === 'mock' && config.PAYMENT_PROVIDER !== 'mock') {
    (await db.update(gradings).set({ status: 'failed', rawResponse: JSON.stringify(result.raw ?? 'stand-in grader') }).where(eq(gradings.id, pending.id)));
    throw new DomainError('No real grader answered: try again later or ask for an inspector', 'GRADER_UNAVAILABLE', 409);
  }

  // One step with the order's move: if someone else graded it while the model was thinking,
  // all of this rolls back and the row is left unfinished, which counts for nothing.
  const completed = await db.transaction(async () => {
    const current = await finishedGradings(contractId);
    const row = (await db
      .update(gradings)
      .set({
        status: 'completed',
        provider: result.provider,
        model: result.model ?? null,
        gradeBand: result.gradeBand,
        confidence: result.confidence,
        reasons: JSON.stringify(result.reasons),
        rawResponse: typeof result.raw === 'string' ? result.raw : JSON.stringify(result.raw ?? null),
        readAt,
        reusedFrom: saved?.id ?? null,
      })
      .where(eq(gradings.id, pending.id))
      .returning())[0]!;
    await commitGrade(contract, row, current);
    return row;
  });
  await afterGrade(contract, completed);
  return completed;
}

const parsed = (grading: Grading) => ({
  gradeBand: grading.gradeBand!,
  confidence: grading.confidence,
  provider: grading.provider,
  reasons: JSON.parse(grading.reasons ?? '[]') as Array<{ observation: string }>,
});

/** The pesewas a grade is worth: an agreed total whatever the grade, nothing for a REJECT. */
function amountFor(contract: Contract, gradeBand: string): number {
  const terms = contractPriceTerms(contract);
  // A negotiated deal pays the exact agreed total whatever the grade until Phase 3
  // reworks quality (docs/PHASE1.md); REJECT still refunds the buyer in full.
  return gradeBand === 'REJECT'
      ? 0
      : (contract.agreedTotal ?? Math.round(contract.quantityKg * (terms[gradeBand as GradeBand] ?? 0)));
}

/**
 * The part of a grade that must happen whole or not at all: the order moves to GRADED, an
 * earlier disputed grade is closed, and a REJECT is refunded. Call it inside a transaction
 * with the row that records the grade. It talks to no provider.
 */
export async function commitGrade(contract: Contract, grading: Grading, previous: Grading[]): Promise<void> {
  const contractId = contract.id;
  const attempt = grading.attempt;
  const result = parsed(grading);
  const finalAmount = amountFor(contract, result.gradeBand);
  await transitionContract(contract.id, 'GRADED', { type: 'system' }, {
        finalGrade: result.gradeBand,
        finalAmount,
        payload: {
          attempt,
          confidence: result.confidence,
          provider: result.provider,
          topReason: result.reasons[0]?.observation ?? null,
        },
      });

  if (previous.length > 0) {
    // The disputed first attempt is now resolved by this final grade: the inspector's (D-070).
    (await db.update(gradings).set({ status: 'resolved' }).where(eq(gradings.id, previous[previous.length - 1]!.id)));
    await appendLotEvent(db, {
            lotId: contract.lotId,
            type: 'DISPUTE_RESOLVED',
            actorType: 'system',
            payload: { attempt, finalGrade: result.gradeBand },
          });
  }
  // A REJECT ends the sale at once only when a person decided it: an inspector. A model's first
  // REJECT waits through the farmer's grade window with the money held (the owner's rule,
  // 2027-01-01): they may ask for an inspector, and the sweep refunds the buyer if they do not.
  // A REJECT left graded pays nothing meanwhile: payAdvance and markDelivered both refuse it.
  if (result.gradeBand === 'REJECT' && !rejectWaits(grading, previous)) await refundHold(contractId, { reason: 'grade_reject', attempt });
}

/**
 * Whether a REJECT waits for the farmer: a real model's reading on the first grade, which the farmer
 * may still dispute. An inspector's is final, and so is any grade after a dispute.
 */
function rejectWaits(grading: Grading, previous: Grading[]): boolean {
  return grading.gradeBand === 'REJECT' && previous.length === 0 && graderOf(grading)?.kind === 'ai';
}

/**
 * When a model's REJECT stops waiting for the farmer: the end of their grade window, after which
 * the sweep refunds the buyer. Null when the order is not such a reject.
 */
export async function rejectWaitsUntil(contract: Contract): Promise<number | null> {
  if (contract.state !== 'GRADED' || contract.finalGrade !== 'REJECT' || contract.gradedAt === null) return null;
  const done = await finishedGradings(contract.id);
  if (done.length !== 1 || !rejectWaits(done[0]!, [])) return null;
  return contract.gradedAt + config.DISPUTE_WINDOW_MINUTES * 60 * 1000;
}

/** A moment as Ghana's clock shows it (GMT all year, no summer time): "14:05". */
export function ghanaClock(at: number): string {
  return new Date(at).toISOString().slice(11, 16);
}

/**
 * The farmer's window on a model's REJECT closed with no dispute, or they accepted it: the
 * buyer is refunded and both sides are told, as an immediate REJECT tells them.
 */
export async function endWaitingReject(contractId: string): Promise<Contract> {
  const ended = await refundHold(contractId, { reason: 'grade_reject', attempt: 1 });
  const grading = (await finishedGradings(contractId))[0];
  if (grading) await tellRejected(ended, grading);
  return ended;
}

/** What follows a committed grade: the farmer's advance, delivery steps that were waiting, and the messages. */
export async function afterGrade(contract: Contract, grading: Grading): Promise<void> {
  const contractId = contract.id;
  const byInspector = grading.provider === 'inspector';
  const commodity = getCommodityById(contract.commodityId);
  const result = parsed(grading);
  const finalAmount = amountFor(contract, result.gradeBand);

  if (result.gradeBand !== 'REJECT') {
    // Phase 3 (the owner's rule): the farmer's advance goes out at pickup.
    // Idempotent, so the inspector's grade after a dispute never sends it twice.
    await payAdvance(contractId);
    // A job whose driver already said "arrived", or that the buyer already
    // confirmed, gets there now that the grade exists. With no transport job
    // the receipt clock waits out the farmer's grade-dispute window first
    // (sweepSettlement, or agreeGrading), so delivering never cuts it short.
    // This runs on the inspector's grade too: a driver who arrived during a
    // dispute could not deliver an order that was not GRADED, so the final grade does.
    const job = await getJobForContract(contractId);
    if (job && ['ARRIVED', 'DELIVERED', 'PAID'].includes(job.state)) {
      await markDelivered(contractId, 'driver');
      if (job.state !== 'ARRIVED') await confirmReceipt(contractId, { type: 'system' });
    }
  }

  const current = await getContract(contractId);
  const waitsUntil = await rejectWaitsUntil(current);
  if (waitsUntil !== null) return tellRejectWaits(current, grading, waitsUntil);
  if (result.gradeBand === 'REJECT') return tellRejected(current, grading);

  // A stand-in's "reason" is rubric text, not something seen in the photo: no message quotes it.
  // Each says it is a stand-in grade instead, and where there is a choice, that an inspector can be asked for.
  const standin = graderOf(grading)?.kind === 'standin';
  const reason = standin ? '' : (result.reasons[0]?.observation ?? '');
  const buyerKey = 'notif.graded';
  const kept = 0;
  await queueBuyerNotification({
        buyerId: contract.buyerId,
        templateKey: standin ? `${buyerKey}Standin` : buyerKey,
        params: {
          band: result.gradeBand,
          amount: formatGhs(finalAmount),
          reason,
          kept: formatGhs(kept),
        },
        contractId,
        lotId: contract.lotId,
      });

  // The grade reaches her phone the moment it exists — with the reason a model or an inspector gave,
  // or, for a stand-in's, that it is one and that she can ask for an inspector.
  const farmer = await getFarmerById(contract.farmerId);
  if (farmer) {
    const commodityName = t(farmer.locale, commodity.nameKey);
    await queueSms({
            phone: farmer.phone,
            locale: farmer.locale,
            templateKey: byInspector ? 'sms.gradedByInspector' : standin ? 'sms.gradedStandin' : 'sms.graded',
            params: {
              commodity: commodityName,
              band: t(farmer.locale, `band.${result.gradeBand}`),
              amount: formatGhs(finalAmount),
              advance: formatGhs(advanceFor(await getContract(contractId))),
              rest: formatGhs(orderTotal(await getContract(contractId)) - advanceFor(await getContract(contractId))),
              reason,
              code: config.USSD_SHORTCODE,
            },
            contractId,
            lotId: contract.lotId,
          });
    // An inspector's grade is final: no call offering a dispute.
    if (!byInspector) {
      // She can hear the grade and press 1 to agree / 2 to dispute.
      await queueVoiceCall({ phone: farmer.phone, locale: farmer.locale, flow: 'grade', contractId });
    }
  }
}

/**
 * A model's REJECT, waiting: the farmer hears the reason, that nothing is paid yet and until when
 * they can ask for an inspector (text and a call); the buyer, that their money stays held until then.
 */
async function tellRejectWaits(contract: Contract, grading: Grading, until: number): Promise<void> {
  const reason = parsed(grading).reasons[0]?.observation ?? '';
  const time = ghanaClock(until);
  await queueBuyerNotification({
        buyerId: contract.buyerId,
        templateKey: 'notif.rejectPending',
        params: { reason, time },
        contractId: contract.id,
        lotId: contract.lotId,
      });
  const farmer = await getFarmerById(contract.farmerId);
  if (!farmer) return;
  await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey: 'sms.rejectPending',
        params: { commodity: t(farmer.locale, getCommodityById(contract.commodityId).nameKey), reason, time, code: config.USSD_SHORTCODE },
        contractId: contract.id,
        lotId: contract.lotId,
      });
  // She can hear it and press 1 to accept the reject / 2 to ask for an inspector.
  await queueVoiceCall({ phone: farmer.phone, locale: farmer.locale, flow: 'grade', contractId: contract.id });
}

/** A REJECT that has refunded the buyer: both sides are told, in the words for who graded it. */
async function tellRejected(contract: Contract, grading: Grading): Promise<void> {
  const result = parsed(grading);
  const standin = graderOf(grading)?.kind === 'standin';
  const reason = standin ? '' : (result.reasons[0]?.observation ?? '');
  // An inspector's REJECT after a dispute leaves the farmer the advance already sent (refundHold):
  // the buyer is told what they get back, not "in full".
  const kept = await farmerPaid(contract.id).then((p) => p.landed + p.pending);
  const buyerKey = kept > 0 ? 'notif.rejectedAdvanceKept' : 'notif.rejected';
  await queueBuyerNotification({
        buyerId: contract.buyerId,
        templateKey: standin ? `${buyerKey}Standin` : buyerKey,
        params: { band: result.gradeBand, amount: formatGhs(0), reason, kept: formatGhs(kept) },
        contractId: contract.id,
        lotId: contract.lotId,
      });
  const farmer = await getFarmerById(contract.farmerId);
  if (!farmer) return;
  await queueSms({
        phone: farmer.phone,
        locale: farmer.locale,
        templateKey: standin ? 'sms.rejectedStandin' : 'sms.rejected',
        params: { commodity: t(farmer.locale, getCommodityById(contract.commodityId).nameKey), reason },
        contractId: contract.id,
        lotId: contract.lotId,
      });
}

/**
 * Why the farmer cannot dispute this grade now, or null when they can: the order is graded, the
 * window is open, no inspector has graded it or reported on it, and it has not been disputed before.
 */
async function disputeRefusal(contract: Contract): Promise<DomainError | null> {
  if (contract.state !== 'GRADED') {
    return new DomainError(`Cannot dispute a contract in ${contract.state}`, 'INVALID_STATE', 409);
  }
  const windowMs = config.DISPUTE_WINDOW_MINUTES * 60 * 1000;
  if (contract.gradedAt && Date.now() - contract.gradedAt > windowMs) {
    return new DomainError('The dispute window has closed', 'DISPUTE_WINDOW_CLOSED', 409);
  }
  const done = await finishedGradings(contract.id);
  if (done[0]?.provider === 'inspector') {
    return new DomainError('An independent inspector graded this, so the grade is final. Report a problem to F2M if you disagree.', 'INSPECTOR_FINAL', 409);
  }
  if (done.length >= MAX_GRADING_ATTEMPTS) {
    return new DomainError('The re-grade is final and cannot be disputed again', 'GRADING_EXHAUSTED', 409);
  }
  // An inspector already reported on the graded order (kept as evidence, as the buyer was told when
  // asking): no second inspector can be booked, and the report does not become the grade afterwards.
  const reported = await db.select({ id: inspections.id }).from(inspections).where(and(eq(inspections.contractId, contract.id), eq(inspections.status, 'done')));
  if (reported.length) {
    return new DomainError('An independent inspector has already reported on this order. Report a problem to F2M if you disagree.', 'ALREADY_INSPECTED', 409);
  }
  return null;
}

/** Whether the farmer can dispute this grade now (disputeGrading would take it). */
export async function canDispute(contract: Contract): Promise<boolean> {
  return (await disputeRefusal(contract)) === null;
}

/**
 * Farmer contests the grade within the dispute window. Whatever the grade, the dispute books an
 * independent inspector as the farmer's appeal, and the inspector's grade is final: no model grades
 * the order again (the owner's rule, 2027-01-01, D-070). An inspector's REJECT refunds the buyer
 * (the farmer keeps any advance already sent); any other grade from them continues the sale.
 */
export async function disputeGrading(contractId: string, farmerId: string, note?: string, channel: 'web' | 'ussd' = 'ussd'): Promise<Contract> {
  const contract = await getContract(contractId);
  if (contract.farmerId !== farmerId) throw new DomainError('Not your contract', 'FORBIDDEN_ACTOR', 403);
  const refusal = await disputeRefusal(contract);
  if (refusal) throw refusal;
  // All or nothing: a disputed order always has its inspector asked for.
  return db.transaction(async () => {
    const updated = await transitionContract(contractId, 'DISPUTED', { type: 'farmer', id: farmerId }, { disputeNote: note });
    const latest = (await finishedGradings(contractId))[0];
    if (latest) (await db.update(gradings).set({ status: 'disputed' }).where(eq(gradings.id, latest.id)));
    // The dispute is the farmer asking for an inspector: their request, or the one the buyer had
    // already made, becomes their appeal, and both sides are told one is being sent.
    await requestInspection({ contractId, by: { kind: 'farmer', id: farmerId }, channel, reason: note });
    return updated;
  });
}

/**
 * Farmer agrees with the grade. Since Phase 3 the advance already went out at
 * grading and the balance follows the buyer's receipt, so agreeing only makes
 * sure the advance is on its way (it is idempotent).
 */
export async function agreeGrading(contractId: string, farmerId: string): Promise<void> {
  const contract = await getContract(contractId);
  if (contract.farmerId !== farmerId) {
    throw new DomainError('Not your contract', 'FORBIDDEN_ACTOR', 403);
  }
  // Accepting a model's REJECT inside the window: the farmer decided, so the buyer is refunded now.
  if ((await rejectWaitsUntil(contract)) !== null) {
    await endWaitingReject(contractId);
    return;
  }
  await payAdvance(contractId);
  // No dispute coming: an order with no transport job is the buyer's to receive now.
  if ((await getContract(contractId)).state === 'GRADED' && !await liveTransport(contractId)) await markDelivered(contractId, 'no_transport');
}

/** A transport job still carrying this order (not cancelled). */
export async function liveTransport(contractId: string): Promise<boolean> {
  const job = await getJobForContract(contractId);
  return Boolean(job && !['CANCELLED', 'CANCELLED_REFUNDED', 'NO_DRIVER'].includes(job.state));
}
