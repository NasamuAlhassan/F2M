import { db, DomainError, demoModeSafe, REPORT_DATASET, SIM_DATASET } from '@ftm/core';
import { sql } from 'drizzle-orm';
import { withSweepLease } from '../jobs/sweep';

/**
 * "Reset scene" on the presenter panel (docs/DEMO.md): the demo starts again from a clean stage.
 *
 * It runs against whatever database the server uses, the hosted one included, so it is narrow
 * on purpose and every table is named below: a table added later and not named here makes the
 * test that lists the database's tables fail until someone decides which list it belongs to.
 *
 * - Demo mode only, with every provider the mock (demoModeSafe), and the presenter key on the
 *   route. Anything else is refused before a row is touched.
 * - Everything goes in one transaction, holding the sweep's lease so no sweep runs halfway
 *   through. Then, with the lease given back, `seed` puts the demo's people and orders in.
 * - Supabase Auth's users (the logins themselves) live outside the f2m schema and are never
 *   touched here; a login whose F2M profile was removed simply has none until it signs up again.
 */

/** Every row removed: people, logins' links to them, listings, requests, offers, orders, money, messages, and what hangs off them. */
export const WIPED_TABLES = [
  'farmers',
  'buyers',
  'drivers',
  'accounts',
  'lots',
  'demands',
  'matches',
  'contracts',
  'gradings',
  'photos',
  'payments',
  'ledger_entries',
  'lot_events',
  'price_watches',
  'alert_log',
  'delivery_jobs',
  'delivery_job_offers',
  'notifications',
  'voice_calls',
  'buyer_notifications',
  'voice_listings',
  'offers',
  'offer_events',
  'organisations',
  'organisation_members',
  'ussd_sessions',
  'order_claims',
  'verifications',
  'ratings',
  'support_cases',
  'support_case_events',
  'refund_records',
  'inspectors',
  'inspections',
  'consents',
  'deletion_requests',
  'driver_strikes',
  'price_reporters',
  'price_reporter_events',
  'supply_intentions',
  'advice_feedback',
  'risk_flags',
  'flag_events',
] as const;

/** Untouched: crops, regions, units, grading rubrics, the rate card, reference prices, crop calendar, fetch records, outlooks and staff switches. */
export const KEPT_TABLES = [
  'regions',
  'commodities',
  'units',
  'rubrics',
  'vehicle_classes',
  'market_prices',
  'crop_calendar',
  'source_fetches',
  'forecast_log',
  'outlook_switches',
  'advice_switches',
] as const;

/**
 * Some rows go, the rest stay:
 * - price_observations: prices made by trading (deals, asks, offers, requests), practice rows and
 *   price reporters' reports go; published and imported prices (WFP, FAO, MoFA, a feed, staff's
 *   market quotes) and the seed's reference prices stay.
 * - settings: a call's memory between answers ('hearing:…') goes; the server's own facts (when
 *   each price source was fetched, the sweep's marks and leases) stay.
 */
export const PARTLY_KEPT_TABLES = ['price_observations', 'settings'] as const;

export interface ResetResult {
  /** Rows removed, by table (only tables that had any). */
  removed: Record<string, number>;
}

/** A raw query's rows: PGlite answers `{ rows }`, postgres-js a plain array. */
const rowsOf = <T>(result: unknown): T[] => (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];

const refusal = () => new DomainError('The scene can only be reset in demo mode, with simulated money and messages', 'DEMO_MODE_OFF', 403);

export async function resetDemoScene(seed: () => Promise<void>): Promise<ResetResult> {
  if (!demoModeSafe()) throw refusal();
  const held = await withSweepLease(async () => {
    if (!demoModeSafe()) throw refusal(); // asked again with the lease held, just before the first row goes
    return db.transaction(async (tx) => {
      const removed: Record<string, number> = {};
      const counts = rowsOf<{ t: string; n: number }>(
        await tx.execute(sql.raw(WIPED_TABLES.map((t) => `select '${t}' as t, count(*)::int as n from f2m.${t}`).join(' union all '))),
      );
      for (const { t, n } of counts) if (Number(n) > 0) removed[t] = Number(n);

      // One statement for all of them. Without CASCADE, Postgres refuses if a table that points at
      // one of these is missing from the list, so nothing outside it can be emptied by accident.
      await tx.execute(sql.raw(`truncate table ${WIPED_TABLES.map((t) => `f2m.${t}`).join(', ')}`));

      const prices = rowsOf<{ n: number }>(
        await tx.execute(sql`
          with gone as (
            delete from f2m.price_observations
            where source in ('deal', 'ask', 'offer', 'request')
               or dataset in (${SIM_DATASET}, 'practice', ${REPORT_DATASET})
            returning 1
          )
          select count(*)::int as n from gone`),
      );
      if (Number(prices[0]?.n ?? 0) > 0) removed.price_observations = Number(prices[0]!.n);

      const memory = rowsOf<{ n: number }>(
        await tx.execute(sql`with gone as (delete from f2m.settings where key like 'hearing:%' returning 1) select count(*)::int as n from gone`),
      );
      if (Number(memory[0]?.n ?? 0) > 0) removed.settings = Number(memory[0]!.n);
      return removed;
    });
  });
  if (!held.ran) throw new DomainError('A sweep is running. Try again in a few seconds.', 'SWEEP_BUSY', 409);
  await seed();
  return { removed: held.value };
}
