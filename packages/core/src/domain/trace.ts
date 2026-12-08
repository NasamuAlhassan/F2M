import { eq, max, sql } from 'drizzle-orm';
import { db, type Db } from '../db/client';
import { lotEvents, type LotEvent, type LotEventType } from '../db/schema';
import { publishLive } from './events';

// Accept either the root db or a transaction handle — events must append in the
// SAME transaction as the state change they describe.
export type DbLike = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export interface LotEventInput {
  lotId: string;
  type: LotEventType;
  actorType: 'farmer' | 'buyer' | 'system' | 'inspector';
  actorId?: string | null;
  payload?: Record<string, unknown>;
}

export async function appendLotEvent(tx: DbLike, ev: LotEventInput): Promise<void> {
  // "Highest number so far, plus one" is two steps. With several servers, two events
  // for one lot at the same moment would both pick the same number, and the second
  // would fail on the unique index, taking its whole request (a payment landing, a
  // driver's step) down with it. So the numbering for one lot is taken in turn: a
  // lock on the lot's id, held to the end of the transaction. `db.transaction` joins
  // the caller's transaction when there is one (db/client.ts).
  await db.transaction(async (t) => {
    await t.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`lot-events:${ev.lotId}`}, 0))`);
    const row = (await t
        .select({ maxSeq: max(lotEvents.seq) })
        .from(lotEvents)
        .where(eq(lotEvents.lotId, ev.lotId)))[0];
    (await t.insert(lotEvents)
          .values({
            lotId: ev.lotId,
            seq: (row?.maxSeq ?? 0) + 1,
            type: ev.type,
            actorType: ev.actorType,
            actorId: ev.actorId ?? null,
            payload: ev.payload ? JSON.stringify(ev.payload) : null,
          }));
  });
  void tx; // kept in the signature: callers pass their transaction to show the event belongs to it
  // Every change to a listing changes what buyers see (D-054). Only the id travels.
  publishLive({ topic: 'market', audience: ['all'], ref: { lotId: ev.lotId } });
}

export interface TraceEvent extends Omit<LotEvent, 'payload'> {
  payload: Record<string, unknown> | null;
}

export async function getTrace(lotId: string): Promise<TraceEvent[]> {
  return (await db
      .select()
      .from(lotEvents)
      .where(eq(lotEvents.lotId, lotId))
      .orderBy(lotEvents.seq))
    .map((e) => ({ ...e, payload: e.payload ? (JSON.parse(e.payload) as Record<string, unknown>) : null }));
}
