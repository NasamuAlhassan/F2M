import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { settings } from '../db/schema';

/** A remembered value, or null (docs/HOSTING.md: nothing in memory outlives a serverless call). */
export async function getSetting(key: string): Promise<string | null> {
  return (await db.select().from(settings).where(eq(settings.key, key)))[0]?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const now = Date.now();
  await db
    .insert(settings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } });
}

export async function deleteSetting(key: string): Promise<void> {
  await db.delete(settings).where(eq(settings.key, key));
}

/**
 * Take a lease: "this work is mine until `ttlMs` from now". One statement, so of
 * two servers asking at the same moment exactly one gets it. Returns the token
 * to release it with, or null when someone else holds it.
 *
 * Hosted serverless, the every-minute sweep and the 20-second fast lane arrive
 * as separate requests, often on different instances, and both send SMS, place
 * calls and settle payments. Without this a farmer could be texted twice. A
 * lease that is never released (the instance died) simply runs out.
 */
export async function acquireLease(key: string, ttlMs: number, now = Date.now()): Promise<string | null> {
  const token = `${now + ttlMs}:${crypto.randomUUID()}`;
  const rows = await db
    .insert(settings)
    .values({ key, value: token, updatedAt: now })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: token, updatedAt: now },
      // The stored value starts with the time the lease runs out.
      setWhere: sql`split_part(${settings.value}, ':', 1)::bigint <= ${now}`,
    })
    .returning({ key: settings.key });
  return rows.length > 0 ? token : null;
}

/** Give a lease back early. Only its holder can: a lease that ran out and was taken by another is left alone. */
export async function releaseLease(key: string, token: string): Promise<void> {
  await db.update(settings).set({ value: '0:released', updatedAt: Date.now() }).where(and(eq(settings.key, key), eq(settings.value, token)));
}

/**
 * Run `fn` only if nobody else is running it. Resolves `{ ran: false }` when
 * the lease is held elsewhere; otherwise `{ ran: true, value }`.
 */
export async function withLease<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  /** `waitMs`: keep asking this long before giving up, for work that must not be skipped just because it arrived second. */
  opts: { waitMs?: number; retryEveryMs?: number } = {},
): Promise<{ ran: true; value: T } | { ran: false }> {
  const giveUpAt = Date.now() + (opts.waitMs ?? 0);
  let token = await acquireLease(key, ttlMs);
  while (!token && Date.now() < giveUpAt) {
    await new Promise((r) => setTimeout(r, opts.retryEveryMs ?? 1000));
    token = await acquireLease(key, ttlMs);
  }
  if (!token) return { ran: false };
  try {
    return { ran: true, value: await fn() };
  } finally {
    await releaseLease(key, token).catch(() => {});
  }
}

/** True at most once per `everyMs` across every server: for work the sweep should not repeat each minute. */
export async function dueEvery(key: string, everyMs: number, now = Date.now()): Promise<boolean> {
  return (await acquireLease(key, everyMs, now)) !== null;
}
