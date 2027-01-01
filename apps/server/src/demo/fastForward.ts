import { config, db, DomainError, getCommodityById, getContract, liveTransport, openInspectionsFor, rejectWaitsUntil, schema, t, type Contract } from '@ftm/core';
import { and, desc, eq, gt, inArray, notInArray } from 'drizzle-orm';

/**
 * Skipping ONE order ahead on stage (docs/DEMO.md), instead of the simulator's site-wide clock
 * (POST /api/dev/sweep with a later `now`), which would expire everyone's offers and confirm
 * every delivery at once.
 *
 * Only the clock the order is waiting on right now is moved to the present; the sweep then does
 * what it always does when that clock runs out, through the same code and the same lease, so the
 * state machine, the ledger and the messages behave exactly as they would a day later. Nothing
 * here moves money or decides for a person: a claim whose answer time runs out goes to F2M's
 * review, as the rules say, and an order waiting for someone to act is left as it is.
 */

/** The clocks a skip can move, by the words the presenter panel shows. */
export type ClockKind = 'offer expiry' | 'dispute window' | 'receipt window' | 'claim answer time';

/** Orders still in motion. Ended ones (declined, expired, cancelled, refunded, settled) are not listed. */
const ENDED: Contract['state'][] = ['DECLINED', 'EXPIRED', 'CANCELLED', 'CANCELLED_REFUNDED', 'SETTLED'];

/** When the order's grade-dispute window closes, or null when no such window applies. */
async function disputeWindowEnd(c: Contract): Promise<number | null> {
  if (c.state !== 'GRADED' || c.gradedAt === null) return null;
  // A model's REJECT waits for the farmer whatever the transport: the sweep refunds when it closes.
  if (c.finalGrade === 'REJECT') return rejectWaitsUntil(c);
  if (await liveTransport(c.id)) return null; // delivery comes when the driver arrives, not by the clock
  return c.gradedAt + config.DISPUTE_WINDOW_MINUTES * 60_000;
}

/** The clock this order waits on, if it waits on one. */
export async function orderClock(c: Contract): Promise<{ kind: ClockKind; at: number } | null> {
  if (c.state === 'OFFERED') {
    const match = (await db.select().from(schema.matches).where(eq(schema.matches.id, c.matchId)))[0];
    return match?.status === 'offered' && match.expiresAt !== null ? { kind: 'offer expiry', at: match.expiresAt } : null;
  }
  if (c.state === 'GRADED') {
    const at = await disputeWindowEnd(c);
    return at === null ? null : { kind: 'dispute window', at };
  }
  if (c.state === 'DELIVERED') return c.receiptDueAt === null ? null : { kind: 'receipt window', at: c.receiptDueAt };
  if (c.state === 'CLAIMED') {
    const claim = (await db
      .select()
      .from(schema.orderClaims)
      .where(and(eq(schema.orderClaims.contractId, c.id), eq(schema.orderClaims.status, 'awaiting_farmer'))))[0];
    return claim ? { kind: 'claim answer time', at: claim.answerDueAt } : null;
  }
  return null;
}

/**
 * Move this order's running clock to now. Returns which clock moved (none when the order waits
 * for a person, or its clock has already run out). Each update names the state it expects, so an
 * order a person moved a moment ago is left alone.
 */
export async function fastForwardOrder(contractId: string, now = Date.now()): Promise<{ contract: Contract; moved: ClockKind[] }> {
  // Moving a clock moves money: simulated money only, like every simulator shortcut.
  if (config.PAYMENT_PROVIDER !== 'mock') throw new DomainError('Not found', 'NOT_FOUND', 404);
  const c = await getContract(contractId); // 404 when unknown
  const moved: ClockKind[] = [];
  const clock = await orderClock(c);
  if (!clock || clock.at <= now) return { contract: c, moved };

  if (clock.kind === 'offer expiry') {
    // The sweep expires offers strictly past their time.
    const done = await db
      .update(schema.matches)
      .set({ expiresAt: now - 1 })
      .where(and(eq(schema.matches.id, c.matchId), eq(schema.matches.status, 'offered'), gt(schema.matches.expiresAt, now)))
      .returning({ id: schema.matches.id });
    if (done.length) moved.push(clock.kind);
  } else if (clock.kind === 'dispute window') {
    // The window is counted from the grade, so the grade's time is what moves: as if graded a window ago.
    const done = await db
      .update(schema.contracts)
      .set({ gradedAt: now - config.DISPUTE_WINDOW_MINUTES * 60_000 })
      .where(and(eq(schema.contracts.id, c.id), eq(schema.contracts.state, 'GRADED')))
      .returning({ id: schema.contracts.id });
    if (done.length) moved.push(clock.kind);
  } else if (clock.kind === 'receipt window') {
    const done = await db
      .update(schema.contracts)
      .set({ receiptDueAt: now })
      .where(and(eq(schema.contracts.id, c.id), eq(schema.contracts.state, 'DELIVERED')))
      .returning({ id: schema.contracts.id });
    if (done.length) moved.push(clock.kind);
  } else if (clock.kind === 'claim answer time') {
    const done = await db
      .update(schema.orderClaims)
      .set({ answerDueAt: now })
      .where(and(eq(schema.orderClaims.contractId, c.id), eq(schema.orderClaims.status, 'awaiting_farmer')))
      .returning({ id: schema.orderClaims.id });
    if (done.length) moved.push(clock.kind);
  }
  return { contract: c, moved };
}

export interface OpenOrder {
  id: string;
  state: Contract['state'];
  crop: string;
  quantityKg: number;
  /** The agreed total (or the amount held), pesewas. */
  amount: number;
  farmer: string;
  buyer: string;
  clock: { kind: ClockKind; at: number } | null;
  /**
   * An independent inspector has been asked for and has not reported. On a disputed order that
   * inspector's grade decides it (D-070): the presenter gives the simulated inspector's finding.
   */
  inspection: boolean;
  createdAt: number;
}

/**
 * Whose orders: the stage view (/demo/stage) follows only its own story, the farmer on its Demo
 * phone selling to the buyer signed in beside it, never a booth visitor's or the demo world's order.
 */
export interface OrderFilter {
  /** The farmer's phone, as +233XXXXXXXXX. */
  farmerPhone?: string;
  buyerId?: string;
}

/** The orders still in motion, newest first, each with the clock it waits on: the presenter panel's list. */
export async function listOpenOrders(limit = 40, only: OrderFilter = {}): Promise<OpenOrder[]> {
  const conditions = [notInArray(schema.contracts.state, ENDED)];
  if (only.farmerPhone) {
    const farmer = db.select({ id: schema.farmers.id }).from(schema.farmers).where(eq(schema.farmers.phone, only.farmerPhone));
    conditions.push(inArray(schema.contracts.farmerId, farmer));
  }
  if (only.buyerId) conditions.push(eq(schema.contracts.buyerId, only.buyerId));
  const rows = await db
    .select()
    .from(schema.contracts)
    .where(and(...conditions))
    .orderBy(desc(schema.contracts.createdAt))
    .limit(limit);
  if (rows.length === 0) return [];
  const farmerIds = [...new Set(rows.map((r) => r.farmerId))];
  const buyerIds = [...new Set(rows.map((r) => r.buyerId))];
  const farmers = new Map((await db.select({ id: schema.farmers.id, name: schema.farmers.name }).from(schema.farmers).where(inArray(schema.farmers.id, farmerIds))).map((f) => [f.id, f.name]));
  const buyers = new Map((await db.select({ id: schema.buyers.id, name: schema.buyers.name, company: schema.buyers.company }).from(schema.buyers).where(inArray(schema.buyers.id, buyerIds))).map((b) => [b.id, b.company || b.name]));
  const asked = await openInspectionsFor(rows.map((r) => r.id));
  const out: OpenOrder[] = [];
  for (const c of rows) {
    out.push({
      id: c.id,
      state: c.state,
      crop: t('en', getCommodityById(c.commodityId).nameKey),
      quantityKg: c.quantityKg,
      amount: c.agreedTotal ?? c.finalAmount ?? c.holdAmount,
      farmer: farmers.get(c.farmerId) ?? 'Farmer',
      buyer: buyers.get(c.buyerId) ?? 'Buyer',
      clock: await orderClock(c),
      inspection: asked.has(c.id),
      createdAt: c.createdAt,
    });
  }
  return out;
}
