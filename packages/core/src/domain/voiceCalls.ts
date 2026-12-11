import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { config } from '../config';
import { db } from '../db/client';
import { contracts, offers, voiceCalls, type VoiceCall } from '../db/schema';
import { getVoiceProvider } from '../providers/voice/index';
import { carrierCallbackUrl } from './carrier';
import { appendLotEvent } from './trace';

const MAX_CALL_ATTEMPTS = 2;
const ACTIVE_STATUSES = ['pending', 'placing', 'in_progress'] as const;

export interface QueueVoiceCallInput {
  phone: string;
  locale: string;
  flow: 'offer' | 'grade' | 'bridge' | 'bid' | 'listing' | 'claim';
  contractId?: string;
  /** The 'bid' flow (Phase 1): the offer thread whose proposal the call reads out. */
  offerId?: string;
}

/** Queue an outbound IVR call. Deduped: one active call per (phone, flow, contract or offer). */
export async function queueVoiceCall(input: QueueVoiceCallInput): Promise<VoiceCall> {
  // One at a time per phone and flow (a lock held to the end of the transaction): two taps on
  // "call the farmer" landing together must see each other, or she is rung twice.
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`voice-call:${input.phone}:${input.flow}`}))`);
    const existing = (await tx
        .select()
        .from(voiceCalls)
        .where(
          and(
            eq(voiceCalls.phone, input.phone),
            eq(voiceCalls.flow, input.flow),
            inArray(voiceCalls.status, [...ACTIVE_STATUSES]),
          ),
        ))
      .find((c) => c.contractId === (input.contractId ?? null) && c.offerId === (input.offerId ?? null));
    if (existing) return existing;

    return (await tx
          .insert(voiceCalls)
          .values({
            phone: input.phone,
            locale: input.locale,
            flow: input.flow,
            contractId: input.contractId ?? null,
            offerId: input.offerId ?? null,
          })
          .returning())[0]!;
  });
}

export async function getVoiceCall(id: string): Promise<VoiceCall | undefined> {
  return (await db.select().from(voiceCalls).where(eq(voiceCalls.id, id)))[0];
}

/** The call a gateway callback without a callId belongs to: latest live call for the phone. */
export async function getActiveCallForPhone(phone: string): Promise<VoiceCall | undefined> {
  return (await db
      .select()
      .from(voiceCalls)
      .where(and(eq(voiceCalls.phone, phone), inArray(voiceCalls.status, ['placing', 'in_progress'])))
      .orderBy(desc(voiceCalls.createdAt))
      .limit(1))[0];
}

/**
 * The call F2M placed that a gateway request belongs to, when the request does
 * not carry our call id. A real gateway's first POST for an outbound call goes
 * to the one callback URL set on its dashboard, with its own session id and
 * the two numbers, never our id. Matched by, in order: the session id the
 * gateway gave back when the call was placed; then a call still ringing one of
 * the numbers named. Without this an outbound offer call would be answered as
 * if the farmer had rung the listing line.
 */
export async function findOutboundCall(input: { sessionId?: string; phones?: Array<string | null | undefined> }): Promise<VoiceCall | undefined> {
  const live = inArray(voiceCalls.status, ['placing', 'in_progress']);
  const outbound = eq(voiceCalls.direction, 'outbound');
  if (input.sessionId) {
    const bySession = (await db
        .select()
        .from(voiceCalls)
        .where(and(outbound, live, or(eq(voiceCalls.providerRef, input.sessionId), eq(voiceCalls.sessionRef, input.sessionId))))
        .orderBy(desc(voiceCalls.createdAt))
        .limit(1))[0];
    if (bySession) return bySession;
  }
  const phones = [...new Set((input.phones ?? []).filter((p): p is string => Boolean(p)))];
  if (phones.length === 0) return undefined;
  // Only a call still ringing: one already answered is driven by its own callback URL.
  return (await db
      .select()
      .from(voiceCalls)
      .where(and(outbound, eq(voiceCalls.status, 'placing'), inArray(voiceCalls.phone, phones)))
      .orderBy(desc(voiceCalls.lastAttemptAt))
      .limit(1))[0];
}

/** Any live call (placed or received) a gateway session id belongs to: for the gateway's "the call ended" notice. */
export async function getLiveCallForSession(sessionId: string): Promise<VoiceCall | undefined> {
  if (!sessionId) return undefined;
  return (await db
      .select()
      .from(voiceCalls)
      .where(and(inArray(voiceCalls.status, ['placing', 'in_progress']), or(eq(voiceCalls.providerRef, sessionId), eq(voiceCalls.sessionRef, sessionId))))
      .orderBy(desc(voiceCalls.createdAt))
      .limit(1))[0];
}

/**
 * The gateway says the call is over. One that was answered is complete, however
 * far the farmer got; one that never was goes back for its second try, or ends
 * as not answered.
 */
export async function endCallFromGateway(call: VoiceCall, now = Date.now()): Promise<void> {
  if (call.status === 'in_progress') {
    await finishVoiceCall(call.id, 'completed', { result: 'hung_up', node: call.currentNode });
  } else if (call.status === 'placing') {
    if (call.direction === 'outbound' && call.attempts < MAX_CALL_ATTEMPTS) {
      (await db.update(voiceCalls)
            .set({ status: 'pending', currentNode: null, sessionRef: null, updatedAt: now })
            .where(and(eq(voiceCalls.id, call.id), eq(voiceCalls.status, 'placing'))));
    } else {
      await finishVoiceCall(call.id, 'no_answer');
    }
  }
}

export async function listVoiceCallsForPhone(phone: string, limit = 10): Promise<VoiceCall[]> {
  return (await db
      .select()
      .from(voiceCalls)
      .where(eq(voiceCalls.phone, phone))
      .orderBy(desc(voiceCalls.createdAt))
      .limit(limit));
}

/** Calls placed in one pass: a pass must end well inside its sweep lease. */
const PLACE_BATCH = 20;
/** And how long one pass may spend dialling (each dial is cut off at 10 s). */
const PLACE_BUDGET_MS = 12_000;

/** Sweep (fast lane): place pending calls via the configured provider. */
export async function placePendingVoiceCalls(): Promise<number> {
  const provider = getVoiceProvider();
  const pending = (await db
      .select()
      .from(voiceCalls)
      .where(eq(voiceCalls.status, 'pending'))
      .orderBy(asc(voiceCalls.createdAt))
      .limit(PLACE_BATCH));
  let placed = 0;
  const deadline = Date.now() + PLACE_BUDGET_MS;
  for (const call of pending) {
    const now = Date.now();
    if (now > deadline) break; // a slow gateway: the rest are placed on the next pass
    const attempts = call.attempts + 1;
    // Claimed before dialling: only the server whose update finds it still pending rings the
    // farmer. And marked 'placing' first, because a gateway's answer callback can arrive
    // before its own "call queued" reply does, and must find a call to answer.
    const claimed = (await db.update(voiceCalls)
          .set({ status: 'placing', attempts, lastAttemptAt: now, updatedAt: now })
          .where(and(eq(voiceCalls.id, call.id), eq(voiceCalls.status, 'pending')))
          .returning({ id: voiceCalls.id }));
    if (claimed.length === 0) continue;
    try {
      const result = await provider.initiateCall({
        callId: call.id,
        phone: call.phone,
        callbackUrl: carrierCallbackUrl(`/voice/answer?callId=${call.id}`),
      });
      if (result.status === 'queued') {
        if (result.providerRef) (await db.update(voiceCalls).set({ providerRef: result.providerRef }).where(eq(voiceCalls.id, call.id)));
        placed += 1;
      } else {
        await failOrRetry(call.id, attempts, now, JSON.stringify(result.raw ?? null));
      }
    } catch (err) {
      await failOrRetry(call.id, attempts, now, String(err));
    }
  }
  return placed;
}

/** The dial itself failed (the attempt is already counted): back to pending for one more try, or failed. */
async function failOrRetry(callId: string, attempts: number, now: number, raw: string): Promise<void> {
  (await db.update(voiceCalls)
        .set({
          status: attempts >= MAX_CALL_ATTEMPTS ? 'failed' : 'pending',
          outcome: raw.slice(0, 1000),
          lastAttemptAt: now,
          updatedAt: now,
        })
        // Only while it is still ringing: not if the farmer answered in the meantime.
        .where(and(eq(voiceCalls.id, callId), eq(voiceCalls.status, 'placing'))));
}

export async function markCallInProgress(callId: string, sessionRef: string): Promise<void> {
  (await db.update(voiceCalls)
        .set({ status: 'in_progress', sessionRef, updatedAt: Date.now() })
        .where(eq(voiceCalls.id, callId)));
}

export async function setCallNode(callId: string, node: string): Promise<void> {
  (await db.update(voiceCalls).set({ currentNode: node, updatedAt: Date.now() }).where(eq(voiceCalls.id, callId)));
}

/**
 * A farmer calling the listing line (Phase 2) gets a call row like the calls
 * F2M places, so a call to the line can also go over several questions and
 * answers. It starts in progress: the farmer is already on the line.
 */
export async function startInboundCall(input: { phone: string; locale: string; sessionRef: string }): Promise<VoiceCall> {
  return (await db
        .insert(voiceCalls)
        .values({ phone: input.phone, locale: input.locale, flow: 'line', direction: 'inbound', status: 'in_progress', sessionRef: input.sessionRef, attempts: 1 })
        .returning())[0]!;
}

/** The live inbound call for a gateway session, if the farmer is still on it. */
export async function getInboundCallForSession(sessionRef: string): Promise<VoiceCall | undefined> {
  if (!sessionRef) return undefined;
  return (await db
      .select()
      .from(voiceCalls)
      .where(and(eq(voiceCalls.sessionRef, sessionRef), eq(voiceCalls.direction, 'inbound'), eq(voiceCalls.status, 'in_progress'))))[0];
}

/** A new caller chooses their language on the call itself. */
export async function setCallLocale(callId: string, locale: string): Promise<void> {
  await db.update(voiceCalls).set({ locale, updatedAt: Date.now() }).where(eq(voiceCalls.id, callId));
}

/** The call's memory between answers (Phase 2). */
export function getCallState<T extends Record<string, unknown> = Record<string, unknown>>(call: VoiceCall): T {
  try {
    return (call.state ? JSON.parse(call.state) : {}) as T;
  } catch {
    return {} as T;
  }
}

export async function setCallState(callId: string, state: Record<string, unknown>): Promise<void> {
  (await db.update(voiceCalls).set({ state: JSON.stringify(state), updatedAt: Date.now() }).where(eq(voiceCalls.id, callId)));
}

/**
 * Terminal call outcome + a VOICE_CALL trace event on the lot it was about. Once: a call already
 * finished keeps its outcome. `from`: finish it only if it is still in the state the caller saw.
 */
export async function finishVoiceCall(
  callId: string,
  status: 'completed' | 'no_answer' | 'failed',
  outcome?: Record<string, unknown>,
  from?: VoiceCall['status'],
): Promise<void> {
  const call = await getVoiceCall(callId);
  if (!call) return;
  const finished = await db
    .update(voiceCalls)
    .set({ status, outcome: outcome ? JSON.stringify(outcome) : call.outcome, updatedAt: Date.now() })
    .where(and(eq(voiceCalls.id, callId), inArray(voiceCalls.status, from ? [from] : [...ACTIVE_STATUSES])))
    .returning({ id: voiceCalls.id });
  if (finished.length === 0) return;
  // The call belongs to a contract's lot, or (Phase 1 bid calls, which ring
  // before any contract exists) to the lot the offer is about.
  const lotId = call.contractId
    ? (await db.select().from(contracts).where(eq(contracts.id, call.contractId)))[0]?.lotId
    : call.offerId
      ? (await db.select().from(offers).where(eq(offers.id, call.offerId)))[0]?.lotId
      : undefined;
  if (lotId) {
    await appendLotEvent(db, {
            lotId,
            type: 'VOICE_CALL',
            actorType: 'system',
            payload: { flow: call.flow, status, ...(outcome ?? {}) },
          });
  }
}

/**
 * Sweep (slow lane): calls stuck placing/in_progress past the answer timeout.
 * One retry, then no_answer — SMS already went out unconditionally, so an
 * unanswered call costs the farmer nothing.
 */
export async function expireStaleVoiceCalls(now = Date.now()): Promise<number> {
  const stale = (await db
      .select()
      .from(voiceCalls)
      .where(inArray(voiceCalls.status, ['placing', 'in_progress'])))
    // An answered call is stale when its last step is old, not its dialling:
    // a guided listing (Phase 2) can run for minutes.
    .filter((c) => now - (c.status === 'in_progress' ? c.updatedAt : (c.lastAttemptAt ?? c.updatedAt)) > config.VOICE_ANSWER_TIMEOUT_MS);
  for (const call of stale) {
    if (call.status === 'in_progress') {
      // The farmer answered (or called the line) and then went quiet or hung
      // up. Ringing them again would be a stranger's call out of nowhere;
      // whatever they were doing waits for them on USSD and the SMS.
      await finishVoiceCall(call.id, 'completed', { result: 'hung_up', node: call.currentNode });
    } else if (call.attempts < MAX_CALL_ATTEMPTS) {
      (await db.update(voiceCalls)
                .set({ status: 'pending', currentNode: null, sessionRef: null, updatedAt: now })
                // Only while it is still ringing: a farmer who picked up since the list was read is
                // on the line, and must not be dialled again.
                .where(and(eq(voiceCalls.id, call.id), eq(voiceCalls.status, 'placing'))));
    } else {
      await finishVoiceCall(call.id, 'no_answer', undefined, 'placing'); // not if she has just picked up
    }
  }
  return stale.length;
}
