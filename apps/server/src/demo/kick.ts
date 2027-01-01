import { config, db, demoModeSafe, schema } from '@ftm/core';
import { and, eq } from 'drizzle-orm';
import { sweepTick } from '../jobs/sweep';

/**
 * Demo mode's "at once" (docs/DEMO.md). Hosted, payment checks, texts and calls go out on the
 * fast lane every 20 seconds; on stage that is a long silence after every tap. In demo mode a
 * request that changed something is followed straight away by one fast-lane pass: accept an
 * offer, and the money shows as held and the farmer's text and call appear within seconds.
 *
 * It takes the same lease as the timers and pg_cron (jobs/sweep.ts), so it never runs beside
 * another sweep, and it does nothing at all unless demo mode is on with every provider the mock
 * (demoModeSafe).
 */

/** How long one pass waits for a sweep that holds the lease before leaving the work to it. */
const LEASE_WAIT_MS = 10_000;
/** A mock payment is answered this long after it began (MOCK_PAYMENT_DELAY_MS); never wait longer than this for one. */
const MAX_SETTLE_WAIT_MS = 10_000;
/** Passes after the first, for payments that settle a moment later and the texts they bring. */
const MAX_FOLLOW_UPS = 3;
/**
 * The longest one run may last, follow-ups and requests that joined it included. Hosted, the run
 * lives in the request's waitUntil, and the function is stopped at 60 seconds (vercel.json): one
 * stopped while holding the sweep lease would hold up every sweep until the lease runs out. So no
 * wait starts past this budget, and a pass begun at its end is a short one.
 */
const RUN_BUDGET_MS = 40_000;

/** Whether this finished request changed something a pass could act on. */
export function shouldKick(method: string, url: string, status: number): boolean {
  if (status >= 400) return false;
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) return false;
  const path = url.split('?')[0] ?? '';
  if (path.startsWith('/api/cron')) return false; // the sweep itself
  return path.startsWith('/api/') || path === '/ussd' || path.startsWith('/ussd/') || path === '/voice' || path.startsWith('/voice/');
}

let running: Promise<void> | null = null;
let again = false;
let lastOptions: { waitMs?: number } = {};

/**
 * Run the fast lane now, then again once this request's mock payments are due to settle. Many
 * requests at once share one run: a request that arrives during a pass asks for one more pass
 * after it, not a run of its own. Never throws.
 */
export function kickFastLane(opts: { waitMs?: number } = {}): Promise<void> {
  lastOptions = opts;
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    const deadline = Date.now() + RUN_BUDGET_MS;
    try {
      do {
        again = false;
        await onePass(lastOptions, deadline).catch(() => undefined);
      } while (again && Date.now() < deadline);
    } finally {
      // Work asked for after the budget is left to the next request's run, or to the cron lane.
      again = false;
      running = null;
    }
  })();
  return running;
}

/** Resolves once no kick is running (tests, and anything that must see the pass's result). */
export async function demoKickIdle(): Promise<void> {
  while (running) await running;
}

async function onePass(opts: { waitMs?: number }, deadline: number): Promise<void> {
  const waitMs = opts.waitMs ?? LEASE_WAIT_MS;
  for (let pass = 0; pass <= MAX_FOLLOW_UPS; pass++) {
    if (!demoModeSafe() || Date.now() >= deadline) return;
    if (pass > 0) {
      const wait = await untilNextMockPayment();
      if (wait === null || Date.now() + wait >= deadline) return;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    const tick = await sweepTick('fast', { waitMs: Math.min(waitMs, Math.max(0, deadline - Date.now())) });
    if (!tick.ran) return; // a sweep holds the lease: it does this work itself
  }
}

/**
 * Milliseconds until the next pending mock payment is due to be answered, a moment over; null
 * when none is still to come. A payment started by the request settles MOCK_PAYMENT_DELAY_MS
 * after it began, and the pass that sees it settled also sends the texts it brings. One already
 * past its time and still pending is stuck on purpose (the mock's test numbers): not waited for.
 */
async function untilNextMockPayment(): Promise<number | null> {
  const pending = await db
    .select({ createdAt: schema.payments.createdAt })
    .from(schema.payments)
    .where(and(eq(schema.payments.status, 'pending'), eq(schema.payments.provider, 'mock')));
  const now = Date.now();
  const toCome = pending.map((p) => p.createdAt + config.MOCK_PAYMENT_DELAY_MS - now).filter((ms) => ms > 0);
  if (toCome.length === 0) return null;
  const next = Math.min(...toCome);
  return next > MAX_SETTLE_WAIT_MS ? null : next + 150; // a long delay: the cron lane has it
}
