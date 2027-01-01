import {
  cancelStaleJobs,
  expireDemands,
  expireJobOffers,
  expireOffers,
  expireStaleVoiceCalls,
  placePendingVoiceCalls,
  pollPaymentsOnce,
  recoverStuckFunding,
  recoverStuckJobFunding,
  forgetStaleLocations,
  redispatchOrphanedJobs,
  refundIdleFees,
  releaseNoShows,
  refreshPriceFeeds,
  resolveDueOutlooks,
  runRiskFlagsIfDue,
  startScheduledPriceFetch,
  sweepAlerts,
  refundMissedPickups,
  releaseDuePayments,
  runMatching,
  sendPendingNotifications,
  sweepListings,
  sweepOffers,
  sweepSettlement,
  deleteSetting,
  dueEvery,
  setSetting,
  withLease,
} from '@ftm/core';
import type { FastifyBaseLogger } from 'fastify';
import { sweepGuests } from '../demo/guest';

export interface SweepResult {
  expiredOffers: number;
  expiredDemands: number;
  missedPickupsRefunded: number;
  expiredJobOffers: number;
  staleJobsCancelled: number;
  releasesStarted: number;
  paymentsResolved: number;
  smsDelivered: number;
  /** Offer threads (Phase 1): proposals that lapsed, and farmers reminded that a buyer is waiting. */
  offerThreadsExpired: number;
  offerReminders: number;
  /** Listings warned two days before they lapse, and listings that lapsed. */
  listingsWarned: number;
  listingsExpired: number;
  /** Phase 3: deliveries received by the 24 h clock, and claims the farmer did not answer in time. */
  receiptsAutoConfirmed: number;
  claimsUnanswered: number;
  /** Outside prices pulled this pass (a configured feed, or WFP's history on first run). */
  priceRowsPulled: number;
  /** Price-line and sharp-move alerts sent this pass. */
  priceAlertsSent: number;
}

/**
 * One full sweep pass: expiries → missed-pickup refunds → job dispatch upkeep → rematch → releases → payment polling.
 *
 * Each step stands on its own: one that throws (a database hiccup in the
 * matching, a bug in one clock) must not take the steps after it down, least of
 * all the SMS and payment steps at the end. Every step runs; if any failed, the
 * failures are thrown once they all have (sweepFailure), so it is still logged as a failed sweep.
 */
/**
 * What a pass with failed steps throws: one failure as it was; several as one error naming
 * each, so a step that fails every minute cannot hide a later one in the log or diagnostics.
 */
export function sweepFailure(failures: unknown[]): unknown {
  if (failures.length === 1) return failures[0];
  const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
  return new AggregateError(failures, `${failures.length} sweep steps failed: ${failures.map(text).join(' | ')}`);
}

export async function sweepOnce(now = Date.now(), opts: { alerts?: boolean } = {}): Promise<SweepResult> {
  const failures: unknown[] = [];
  const step = async <T>(run: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      failures.push(err);
      return otherwise;
    }
  };
  const expiredOffers = await step(() => expireOffers(now), 0);
  const threads = await step(() => sweepOffers(now), { expired: 0, reminded: 0 });
  const listings = await step(() => sweepListings(now), { warned: 0, expired: 0 });
  const expiredDemands = await step(() => expireDemands(now), 0);
  const missedPickupsRefunded = await step(() => refundMissedPickups(now), 0);
  const expiredJobOffers = await step(() => expireJobOffers(now), 0);
  const staleJobsCancelled = await step(() => cancelStaleJobs(), 0);
  await step(async () => void (await releaseNoShows(now)), undefined);
  await step(async () => void (await refundIdleFees(now)), undefined);
  await step(async () => void (await redispatchOrphanedJobs(now)), undefined);
  await step(async () => await forgetStaleLocations(now), undefined);
  await step(async () => void (await runMatching()), undefined); // catch demand/lot pairs that appeared between event-driven runs
  const settlement = await step(() => sweepSettlement(now), { autoReceived: 0, unanswered: 0 });
  const releasesStarted = await step(() => releaseDuePayments(), 0);
  // Funding left with nothing in flight by a server that stopped mid-step: picked up again.
  await step(async () => void (await recoverStuckFunding(now)), undefined);
  await step(async () => void (await recoverStuckJobFunding(now)), undefined);
  const { resolved: paymentsResolved } = await step(() => pollPaymentsOnce(now), { resolved: 0 });
  const prices = await step(() => refreshPriceFeeds(now), { feedAccepted: 0, wfpImported: 0 });
  // Published price sources (MoFA, WFP): off unless PRICE_FETCH allows it; at most once per source per 20 hours;
  // runs after the sweep's own work (in the background) and cannot throw into it.
  await step(async () => startScheduledPriceFetch(now), undefined);
  // Score the outlooks whose date has passed against what happened: once a day, however many servers run the sweep.
  await step(async () => ((await dueEvery('lease.sweep.outlook', OUTLOOK_RESOLVE_EVERY_MS, now)) ? void (await resolveDueOutlooks(now)) : undefined), undefined);
  // Risk flags for staff (RISK_FLAGS: off, shadow or on): at most once an hour; changes nothing but the flag tables and cannot throw.
  await step(async () => void (await runRiskFlagsIfDue(now)), undefined);
  const alerts = opts.alerts === false ? { watches: 0, moves: 0 } : await step(() => sweepAlerts(now), { watches: 0, moves: 0 });
  const smsDelivered = await step(() => sendPendingNotifications(), 0);
  await step(async () => void (await placePendingVoiceCalls()), undefined);
  await step(async () => void (await expireStaleVoiceCalls(now)), undefined);
  // Demo guests two hours old go, with everything that was theirs (demo/guest.ts). Only logins the
  // guest route made qualify, so it also clears any left behind after demo mode was switched off.
  await step(async () => void (await sweepGuests(now)), undefined);
  if (failures.length > 0) throw sweepFailure(failures);
  return {
    expiredOffers,
    expiredDemands,
    missedPickupsRefunded,
    expiredJobOffers,
    staleJobsCancelled,
    releasesStarted,
    paymentsResolved,
    smsDelivered,
    offerThreadsExpired: threads.expired,
    offerReminders: threads.reminded,
    listingsWarned: listings.warned,
    listingsExpired: listings.expired,
    receiptsAutoConfirmed: settlement.autoReceived,
    claimsUnanswered: settlement.unanswered,
    priceRowsPulled: prices.feedAccepted + prices.wfpImported,
    priceAlertsSent: alerts.watches + alerts.moves,
  };
}

/**
 * One lease for both lanes (docs/HOSTING.md): hosted serverless, the every-minute
 * sweep and the 20-second fast lane arrive as separate requests, often on
 * different instances, and both send SMS, place calls and settle payments. Two
 * running at once would text a farmer twice.
 *
 * The lanes are not equals. The fast lane that finds a sweep going skips its
 * turn: its work is done by whoever holds the lease, and its next tick is
 * seconds away. The slow lane WAITS for the lease: the two schedules share a
 * beat (60 is a multiple of 20, and of 5), so a fast run that lands on the
 * minute once lands on it every minute, and a slow lane that skipped would
 * never run at all, with no offer expiring and no receipt clock moving.
 *
 * The lease outlasts a serverless pass (a function is stopped 60 s after it
 * began; the lease runs 75 s from when it was taken) and is given back the
 * moment a pass ends. On an always-on server a pass with every outside call at
 * its time limit could run longer than the lease, so the lease is the first
 * line and not the only one: each SMS, call and payment is also claimed by the
 * one server that handles it (notifications.ts, voiceCalls.ts, payments.ts).
 */
const SWEEP_LEASE = 'lease.sweep';
const LEASE_MS = 75_000;
const SLOW_WAIT_MS = 20_000;
/** Price lines and sharp moves are worked out over days of prices: every five minutes is plenty. */
const ALERTS_EVERY_MS = 5 * 60_000;
/** Outlooks come due by the day: resolving them more often finds nothing new (docs/plans/intelligence.md, section 5). */
const OUTLOOK_RESOLVE_EVERY_MS = 24 * 60 * 60_000;
/** When the slow lane last finished a pass: what the diagnostics read (the lease row alone cannot tell the lanes apart). */
export const SLOW_SWEEP_LAST_RAN = 'sweep.slow.last';
/** Set while the latest slow pass had a step that failed; cleared by the next clean pass. */
export const SLOW_SWEEP_FAILED = 'sweep.slow.failed';

/** The fast lane once: payment checks, then SMS and calls, each on its own like the slow lane's steps. */
export async function fastLaneOnce(): Promise<void> {
  const failures: unknown[] = [];
  for (const run of [() => pollPaymentsOnce(), () => sendPendingNotifications(), () => placePendingVoiceCalls()]) {
    try {
      await run();
    } catch (err) {
      failures.push(err);
    }
  }
  if (failures.length > 0) throw sweepFailure(failures);
}

export type SweepTick = { ran: false } | { ran: true; lane: 'fast' } | { ran: true; lane: 'slow'; result: SweepResult };

/**
 * What a timer or the cron endpoint runs: one lane, unless a sweep is already
 * going somewhere. `sweepOnce` stays the plain, whole pass for tests and the
 * simulator's clock.
 */
export async function sweepTick(lane: 'slow' | 'fast', opts: { waitMs?: number } = {}): Promise<SweepTick> {
  if (lane === 'fast') {
    // The timers' fast lane never waits (its next turn is seconds away). Demo mode's kick after a
    // request (demo/kick.ts) waits a little, in short steps, rather than lose its one turn.
    const fast = await withLease(SWEEP_LEASE, LEASE_MS, fastLaneOnce, { waitMs: opts.waitMs ?? 0, retryEveryMs: 250 });
    return fast.ran ? { ran: true, lane } : { ran: false };
  }
  const slow = await withLease(
    SWEEP_LEASE,
    LEASE_MS,
    async () => {
      const now = Date.now();
      try {
        // sweepOnce ends with the fast lane's work (payments, SMS, calls), so nothing more to run here.
        const result = await sweepOnce(now, { alerts: await dueEvery('lease.sweep.alerts', ALERTS_EVERY_MS, now) });
        await deleteSetting(SLOW_SWEEP_FAILED).catch(() => {});
        return result;
      } catch (err) {
        // Every step ran (sweepOnce), but one failed: remembered for the diagnostics, which
        // would otherwise call a sweep that fails every minute healthy.
        const message = err instanceof Error ? err.message : String(err);
        await setSetting(SLOW_SWEEP_FAILED, JSON.stringify({ at: Date.now(), message: message.slice(0, 300) })).catch(() => {});
        throw err;
      } finally {
        await setSetting(SLOW_SWEEP_LAST_RAN, String(Date.now())).catch(() => {});
      }
    },
    { waitMs: opts.waitMs ?? SLOW_WAIT_MS },
  );
  return slow.ran ? { ran: true, lane, result: slow.value } : { ran: false };
}

/**
 * Other work that must never run beside a sweep (resetting the demo scene, demo/reset.ts): the
 * same lease, waited for like the slow lane waits. `{ ran: false }` when a sweep kept it.
 */
export async function withSweepLease<T>(fn: () => Promise<T>, opts: { waitMs?: number } = {}): Promise<{ ran: true; value: T } | { ran: false }> {
  return withLease(SWEEP_LEASE, LEASE_MS, fn, { waitMs: opts.waitMs ?? SLOW_WAIT_MS });
}

export function startSweepJobs(log: FastifyBaseLogger): NodeJS.Timeout[] {
  // Slow lane: expiries, rematch, settlement clocks, every 60s.
  const slow = setInterval(() => {
    void sweepTick('slow').then(
      (tick) => {
        if (!tick.ran || tick.lane !== 'slow') return;
        const r = tick.result;
        const activity =
          r.expiredOffers + r.expiredDemands + r.missedPickupsRefunded + r.expiredJobOffers + r.staleJobsCancelled + r.releasesStarted +
          r.offerThreadsExpired + r.offerReminders + r.listingsWarned + r.listingsExpired + r.receiptsAutoConfirmed + r.claimsUnanswered + r.priceRowsPulled + r.priceAlertsSent;
        if (activity > 0) log.info(r, 'sweep');
      },
      (err) => log.error(err, 'sweep failed'),
    );
  }, 60_000);
  // Fast lane: payment status polling + SMS delivery every 5s — sandbox
  // callbacks are unreliable (D-009), and a farmer's SMS should not wait a minute.
  const fast = setInterval(() => {
    void sweepTick('fast').catch((err) => log.error(err, 'fast sweep failed'));
  }, 5_000);
  slow.unref();
  fast.unref();
  return [slow, fast];
}
