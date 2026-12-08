import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client';
import { buyers, contracts, drivers, farmers, ratings, type Contract } from '../db/schema';
import { DomainError, notFound } from './errors';
import { getJobForContract } from './logistics';
import type { SubjectKind } from './verification';

/** An average on fewer ratings than this says more about luck than the person, so it is not shown. */
export const MIN_RATINGS_TO_SHOW = 3;
export const RATEABLE_STATES: Contract['state'][] = ['RECEIVED', 'SETTLED'];

export interface Reputation {
  /** Mean stars to one decimal, or null until there are MIN_RATINGS_TO_SHOW ratings. */
  average: number | null;
  count: number;
}

export async function reputationMap(kind: SubjectKind, ids: string[]): Promise<Map<string, Reputation>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, Reputation>(unique.map((id) => [id, { average: null, count: 0 }]));
  if (unique.length === 0) return out;
  const rows = await db.select({ id: ratings.rateeId, stars: ratings.stars }).from(ratings).where(and(eq(ratings.rateeKind, kind), inArray(ratings.rateeId, unique)));
  const sums = new Map<string, { sum: number; n: number }>();
  for (const r of rows) {
    const s = sums.get(r.id) ?? { sum: 0, n: 0 };
    sums.set(r.id, { sum: s.sum + r.stars, n: s.n + 1 });
  }
  for (const [id, s] of sums) {
    out.set(id, { average: s.n >= MIN_RATINGS_TO_SHOW ? Math.round((s.sum / s.n) * 10) / 10 : null, count: s.n });
  }
  return out;
}

export async function reputationOf(kind: SubjectKind, id: string): Promise<Reputation> {
  return (await reputationMap(kind, [id])).get(id)!;
}

/** Who is on an order: the three people who can rate each other. */
async function partiesOf(c: Contract): Promise<Array<{ kind: SubjectKind; id: string }>> {
  const job = await getJobForContract(c.id);
  const driver = job?.driverId && ['DELIVERED', 'PAID'].includes(job.state) ? [{ kind: 'driver' as const, id: job.driverId }] : [];
  return [{ kind: 'buyer', id: c.buyerId }, { kind: 'farmer', id: c.farmerId }, ...driver];
}

async function nameOf(kind: SubjectKind, id: string): Promise<string> {
  const table = kind === 'farmer' ? farmers : kind === 'buyer' ? buyers : drivers;
  return (await db.select({ name: table.name }).from(table).where(eq(table.id, id)))[0]?.name ?? '';
}

/** What this person has rated on the order, and who they can still rate. Empty while the order is open. */
export async function ratingsForDeal(contractId: string, me: { kind: SubjectKind; id: string }) {
  const c = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
  if (!c) throw notFound('contract');
  const given = await db.select().from(ratings).where(and(eq(ratings.contractId, contractId), eq(ratings.raterKind, me.kind), eq(ratings.raterId, me.id)));
  const open = RATEABLE_STATES.includes(c.state);
  const parties = open ? await partiesOf(c) : [];
  // A driver whose job never delivered sees the deal but is not one of the people who can rate it.
  const iAmOne = parties.some((p) => p.kind === me.kind && p.id === me.id);
  const others = iAmOne ? parties.filter((p) => !(p.kind === me.kind && p.id === me.id)) : [];
  const done = new Set(given.map((g) => `${g.rateeKind}:${g.rateeId}`));
  return {
    given: given.map((g) => ({ about: g.rateeKind, stars: g.stars, comment: g.comment, at: g.createdAt })),
    canRate: await Promise.all(others.filter((p) => !done.has(`${p.kind}:${p.id}`)).map(async (p) => ({ about: p.kind, name: await nameOf(p.kind, p.id) }))),
  };
}

export async function rateOnDeal(input: {
  contractId: string;
  rater: { kind: SubjectKind; id: string };
  about: SubjectKind;
  stars: number;
  comment?: string;
}): Promise<void> {
  const c = (await db.select().from(contracts).where(eq(contracts.id, input.contractId)))[0];
  if (!c) throw notFound('contract');
  const parties = await partiesOf(c);
  if (!parties.some((p) => p.kind === input.rater.kind && p.id === input.rater.id)) throw new DomainError('Deal not found', 'NOT_FOUND', 404);
  if (!RATEABLE_STATES.includes(c.state)) throw new DomainError('You can rate once the produce has been received', 'INVALID_STATE', 409);
  if (!Number.isInteger(input.stars) || input.stars < 1 || input.stars > 5) throw new DomainError('Give 1 to 5 stars', 'VALIDATION', 400);
  if (input.about === input.rater.kind) throw new DomainError('You cannot rate your own side of the deal', 'VALIDATION', 400);
  const ratee = parties.find((p) => p.kind === input.about);
  if (!ratee) throw new DomainError('There is no one of that kind to rate on this deal', 'VALIDATION', 400);
  const comment = input.comment?.trim() || null;
  if (comment && comment.length > 300) throw new DomainError('Keep the comment under 300 characters', 'VALIDATION', 400);
  const added = await db
    .insert(ratings)
    .values({ contractId: c.id, raterKind: input.rater.kind, raterId: input.rater.id, rateeKind: ratee.kind, rateeId: ratee.id, stars: input.stars, comment })
    .onConflictDoNothing()
    .returning({ id: ratings.id });
  if (added.length === 0) throw new DomainError('You have already rated them for this deal', 'ALREADY_RATED', 409);
}
