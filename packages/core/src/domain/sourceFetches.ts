import { asc, eq } from 'drizzle-orm';
import { db } from '../db/client';
import { sourceFetches, type SourceFetch } from '../db/schema';

/**
 * When each published source (the MoFA price file, WFP on HDX, the World Bank series) was last
 * fetched, and how far its data reaches. The daily board reads this to say "last updated" and
 * "data through". A failed fetch records its error and leaves the last good data and dates alone.
 * (The scheduled fetch itself is a separate piece; this is its record.)
 */
export interface FetchResult {
  /** True when the fetch worked. */
  ok: boolean;
  rows?: number;
  /** The newest observation date in the data, ISO yyyy-mm-dd. */
  dataDate?: string | null;
  /** What went wrong, in words. Never a URL carrying a token, never a secret. */
  error?: string | null;
  at?: number;
}

const MAX_ERROR = 300;

export async function recordFetch(source: string, result: FetchResult): Promise<SourceFetch> {
  const at = result.at ?? Date.now();
  const error = result.ok ? null : (result.error ?? 'The fetch failed').slice(0, MAX_ERROR);
  const set = result.ok
    ? { lastRunAt: at, lastOkAt: at, lastRows: result.rows ?? 0, lastDataDate: result.dataDate ?? null, lastError: null }
    : { lastRunAt: at, lastError: error }; // keeps the last good rows, date and success time
  const row = (await db
    .insert(sourceFetches)
    .values({ source, ...set })
    .onConflictDoUpdate({ target: sourceFetches.source, set })
    .returning())[0]!;
  return row;
}

/** An attempt has begun: moves only the run time, so the last result (good or bad) stays as it was. */
export async function markAttempt(source: string, at = Date.now()): Promise<void> {
  await db
    .insert(sourceFetches)
    .values({ source, lastRunAt: at })
    .onConflictDoUpdate({ target: sourceFetches.source, set: { lastRunAt: at } });
}

export async function getFetches(): Promise<SourceFetch[]> {
  return db.select().from(sourceFetches).orderBy(asc(sourceFetches.source));
}

export async function getFetch(source: string): Promise<SourceFetch | undefined> {
  return (await db.select().from(sourceFetches).where(eq(sourceFetches.source, source)))[0];
}
