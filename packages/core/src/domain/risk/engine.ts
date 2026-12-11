import { and, eq, inArray, lt, or } from 'drizzle-orm';
import { db } from '../../db/client';
import { flagEvents, riskFlags, type RiskFlag } from '../../db/schema';
import { dueEvery } from '../settings';
import { gatherRiskFacts, type RiskFacts } from './facts';
import {
  CONFIRMED_RETENTION_DAYS,
  DISMISSED_COOLDOWN_DAYS,
  DISMISSED_RETENTION_DAYS,
  EXPIRED_COOLDOWN_DAYS,
  EXPIRED_RETENTION_DAYS,
  FLAG_EXPIRY_DAYS,
  RULE_FAMILY,
  SPIKES,
  r1PriceFar,
  r10SelfDealing,
  r10SharedNumber,
  r11Concentration,
  r11PairDeal,
  r12TwoReports,
  r14NewAccountBurst,
  r15Unreachable,
  r2QuantityUnusual,
  r3DuplicateListing,
  r4DoubleCommitted,
  r5FarmerFailures,
  r6BuyerFailures,
  r7NewBuyerHighBids,
  r9GradeBelowDeclared,
  s1FailureSpike,
  spiking,
  type FlagCandidate,
  type RuleId,
  type SpikeFamily,
} from './rules';

/**
 * The engine: run every rule over the gathered facts, apply the platform-wide spike check, and keep the flags.
 *
 * What it may do to a flag, and nothing else: raise it, refresh the evidence on one that is still open, and CLOSE one
 * that has gone stale (older than FLAG_EXPIRY_DAYS and unconfirmed, or whose condition no longer holds). It never
 * touches the person or the records a flag names: this file writes to the two flag tables, and (to keep two servers from
 * running at once) one lease row, and to no other. A reviewer's dismissal or confirmation is never changed by the engine; a flag still "in review" after FLAG_EXPIRY_DAYS is closed like any other unconfirmed one.
 */

/** 'off': compute nothing. 'shadow': compute and store, shown to staff only on request. 'on': shown to staff by default. */
export type RiskMode = 'off' | 'shadow' | 'on';

/** RISK_FLAGS wins; unset means 'shadow', and 'off' under NODE_ENV=test. Read at call time so a test can switch it. */
export function riskFlagsMode(env: NodeJS.ProcessEnv = process.env): RiskMode {
  const set = (env.RISK_FLAGS ?? '').trim().toLowerCase();
  if (set === 'off' || set === 'shadow' || set === 'on') return set;
  return env.NODE_ENV === 'test' ? 'off' : 'shadow';
}

/** The engine runs from the sweep at most this often. Judgment: the rules read days of records; an hour is plenty. */
export const RISK_RUN_EVERY_MS = 60 * 60 * 1000;
const RUN_LEASE = 'lease.risk.flags';

const DAY = 24 * 60 * 60 * 1000;

/** Which gatherers feed which rules: a rule whose gatherer failed was not evaluated, so nothing it raised before is closed as "cleared". */
const GATHERERS_OF_RULE: Record<RuleId, Array<keyof RiskFacts | 'spikes'>> = {
  R1_price_far: ['priceFar'],
  R2_quantity_unusual: ['quantity'],
  R3_duplicate_listing: ['duplicates'],
  R4_double_committed: ['doubleCommit'],
  R5_farmer_failures: ['farmerFailures'],
  R6_buyer_failures: ['buyerFailures'],
  R7_new_buyer_high_bids: ['newBuyers'],
  R9_grade_below_declared: ['grades'],
  R10_shared_number: ['sharedNumbers', 'selfDealing'],
  R11_price_signal: ['pairDeals', 'concentration'],
  R12_two_reports: ['twoReports'],
  R14_new_account_burst: ['bursts'],
  R15_unreachable: ['unreachable'],
  S1_failure_spike: ['spikes'],
};

export interface Evaluation {
  /** What the rules say, before the spike check. */
  raised: FlagCandidate[];
  /** What goes forward: the above, minus per-person flags silenced by a platform-wide spike, plus the system flags. */
  candidates: FlagCandidate[];
  /** Per-person flags held back because their whole family of events is failing. */
  silenced: FlagCandidate[];
  spikes: SpikeFamily[];
  /** Rules that were evaluated in full this time (gatherer worked, not silenced by a spike). Only these may close their old flags as "cleared". */
  evaluatedRules: Set<RuleId>;
}

const compact = <T>(list: Array<T | null>): T[] => list.filter((x): x is T => x !== null);
const dayKey = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Pure: facts in, candidate flags out. No database, no clock but `facts.now`. */
export function evaluateRules(facts: RiskFacts): Evaluation {
  const raised: FlagCandidate[] = [
    ...compact(facts.priceFar.map(r1PriceFar)),
    ...compact(facts.quantity.map(r2QuantityUnusual)),
    ...compact(facts.duplicates.map(r3DuplicateListing)),
    ...compact(facts.doubleCommit.map(r4DoubleCommitted)),
    ...compact(facts.farmerFailures.map(r5FarmerFailures)),
    ...compact(facts.buyerFailures.map(r6BuyerFailures)),
    ...compact(facts.newBuyers.map(r7NewBuyerHighBids)),
    ...compact(facts.grades.map(r9GradeBelowDeclared)),
    ...compact(facts.sharedNumbers.map(r10SharedNumber)),
    ...compact(facts.selfDealing.map(r10SelfDealing)),
    ...compact(facts.pairDeals.map(r11PairDeal)),
    ...compact(facts.concentration.map(r11Concentration)),
    ...compact(facts.twoReports.map(r12TwoReports)),
    ...compact(facts.bursts.map(r14NewAccountBurst)),
    ...compact(facts.unreachable.map(r15Unreachable)),
  ];

  // A platform-wide failure is one flag about the platform, and the people inside it are left alone. If the spike
  // check itself could not run, nothing can be said about whether the platform is failing, so the families are held.
  const spikeCheckFailed = facts.failed.includes('spikes');
  const spikes = (Object.keys(SPIKES) as SpikeFamily[]).filter((f) => spiking(f, facts.spikeCounts[f].failed, facts.spikeCounts[f].total));
  const held = (rule: RuleId): boolean => {
    const family = RULE_FAMILY[rule];
    return !!family && (spikeCheckFailed || spikes.includes(family));
  };
  const silenced = raised.filter((c) => held(c.rule));
  const system = compact(spikes.map((family) => s1FailureSpike({ family, ...facts.spikeCounts[family], day: dayKey(facts.now) })));

  const evaluatedRules = new Set<RuleId>();
  for (const rule of Object.keys(GATHERERS_OF_RULE) as RuleId[]) {
    if (GATHERERS_OF_RULE[rule].some((g) => facts.failed.includes(g as string))) continue;
    if (held(rule)) continue;
    evaluatedRules.add(rule);
  }
  return { raised, candidates: [...raised.filter((c) => !held(c.rule)), ...system], silenced, spikes, evaluatedRules };
}

export interface RiskRunResult {
  mode: RiskMode;
  ran: boolean;
  /** Why it did not run, when it did not. */
  reason?: 'off' | 'not_due' | 'error';
  raised: number;
  refreshed: number;
  /** Candidates not stored: a reviewer dismissed or the clock closed the same flag recently, and nothing new has been found. */
  cooledDown: number;
  /** Per-person flags held back by a platform-wide spike. */
  silencedBySpike: number;
  systemFlags: number;
  expiredStale: number;
  expiredCleared: number;
  purged: number;
  /** Gatherers that failed this run (their rules were skipped). */
  failed: string[];
}

const empty = (mode: RiskMode, reason?: RiskRunResult['reason']): RiskRunResult => ({
  mode,
  ran: false,
  reason,
  raised: 0,
  refreshed: 0,
  cooledDown: 0,
  silencedBySpike: 0,
  systemFlags: 0,
  expiredStale: 0,
  expiredCleared: 0,
  purged: 0,
  failed: [],
});

const baseKey = (dedupeKey: string): string => (dedupeKey.includes('#') ? dedupeKey.slice(0, dedupeKey.lastIndexOf('#')) : dedupeKey);
const foundCount = (row: Pick<RiskFlag, 'found'>): number => {
  try {
    const n = (JSON.parse(row.found) as { count?: unknown }).count;
    return typeof n === 'number' ? n : 1;
  } catch {
    return 1;
  }
};

const rowValues = (c: FlagCandidate, shadow: boolean, now: number) => ({
  rule: c.rule,
  category: c.category,
  severity: c.severity,
  subjectKind: c.subjectKind,
  subjectId: c.subjectId,
  sentence: JSON.stringify(c.sentence),
  evidence: JSON.stringify(c.evidence),
  minimumEvidence: JSON.stringify(c.minimumEvidence),
  found: JSON.stringify(c.found),
  harmlessExplanations: JSON.stringify(c.harmless),
  moneyAtStake: c.moneyAtStake,
  suggestedActions: JSON.stringify(c.suggestedActions),
  shadow,
  updatedAt: now,
});

/**
 * One run: gather, evaluate, keep. Writes only to the flag tables. `force` skips nothing but the hourly gate (the
 * switch RISK_FLAGS still applies: 'off' computes nothing, even when a reviewer asks).
 */
export async function runRiskFlags(opts: { now?: number; facts?: RiskFacts } = {}): Promise<RiskRunResult> {
  const mode = riskFlagsMode();
  if (mode === 'off') return empty(mode, 'off');
  const now = opts.now ?? Date.now();
  const facts = opts.facts ?? (await gatherRiskFacts(now));
  const evaluation = evaluateRules(facts);
  const shadow = mode === 'shadow';
  const result: RiskRunResult = { ...empty(mode), ran: true, failed: facts.failed, silencedBySpike: evaluation.silenced.length };

  const existing = await db.select().from(riskFlags);
  const byBase = new Map<string, RiskFlag[]>();
  for (const row of existing) byBase.set(baseKey(row.dedupeKey), [...(byBase.get(baseKey(row.dedupeKey)) ?? []), row]);
  for (const list of byBase.values()) list.sort((a, b) => a.createdAt - b.createdAt);

  const seen = new Set<string>();
  for (const c of evaluation.candidates) {
    const base = c.dedupeKey;
    if (seen.has(base)) continue; // two facts that make the same flag: once
    seen.add(base);
    const history = byBase.get(base) ?? [];
    const latest = history[history.length - 1];

    if (latest && (latest.status === 'open' || latest.status === 'in_review')) {
      // Still standing: refresh what it says. A reviewer's status is left as it is. In 'on' a shadow flag comes into view.
      await db
        .update(riskFlags)
        .set({ ...rowValues(c, latest.shadow && !shadow ? false : latest.shadow, now) })
        .where(and(eq(riskFlags.id, latest.id), inArray(riskFlags.status, ['open', 'in_review'])));
      result.refreshed += 1;
      continue;
    }
    if (latest && latest.status === 'confirmed') continue; // a reviewer confirmed it: nothing new to say
    if (latest) {
      // Dismissed or closed by the clock: quiet for a while, unless the evidence has doubled.
      const cooldown = (latest.status === 'dismissed' ? DISMISSED_COOLDOWN_DAYS : EXPIRED_COOLDOWN_DAYS) * DAY;
      const quiet = now - (latest.closedAt ?? latest.updatedAt) < cooldown && c.found.count < 2 * foundCount(latest);
      if (quiet) {
        result.cooledDown += 1;
        continue;
      }
    }
    // Number the episode after the highest one still on record: an older episode may have been purged, and counting rows would reuse a kept key.
    const episode = Math.max(0, ...history.map((r) => (r.dedupeKey === base ? 1 : Number(r.dedupeKey.slice(base.length + 1)) || 1)));
    const dedupeKey = episode === 0 ? base : `${base}#${episode + 1}`;
    const row = (await db.insert(riskFlags).values({ ...rowValues(c, shadow, now), dedupeKey, createdAt: now }).onConflictDoNothing({ target: riskFlags.dedupeKey }).returning({ id: riskFlags.id }))[0];
    if (!row) continue; // another server raised it a moment ago
    await db.insert(flagEvents).values({ flagId: row.id, at: now, kind: 'opened', toStatus: 'open', note: null, reviewer: 'system' });
    result.raised += 1;
    if (c.rule === 'S1_failure_spike') result.systemFlags += 1;
  }

  // Closing, the only thing the engine does on its own to a flag that already exists.
  const live = await db.select().from(riskFlags).where(inArray(riskFlags.status, ['open', 'in_review']));
  for (const row of live) {
    const stale = now - row.createdAt > FLAG_EXPIRY_DAYS * DAY;
    const cleared = row.status === 'open' && evaluation.evaluatedRules.has(row.rule as RuleId) && !seen.has(baseKey(row.dedupeKey));
    if (!stale && !cleared) continue;
    const closed = await db
      .update(riskFlags)
      .set({ status: 'expired', closedAt: now, updatedAt: now })
      .where(and(eq(riskFlags.id, row.id), eq(riskFlags.status, row.status)))
      .returning({ id: riskFlags.id });
    if (!closed.length) continue;
    await db.insert(flagEvents).values({ flagId: row.id, at: now, kind: 'expired', toStatus: 'expired', note: stale ? 'risk.event.expired_stale' : 'risk.event.expired_cleared', reviewer: 'system' });
    if (stale) result.expiredStale += 1;
    else result.expiredCleared += 1;
  }

  result.purged = await purgeOldFlags(now);
  return result;
}

/**
 * Delete flags that have outlived their keeping period (Act 843 s.24: no longer than the purpose needs). Confirmed
 * flags are kept longest, for the person to be able to ask what was held; dismissed and expired ones are not. A flag
 * goes with its events. Judgment: the periods are constants in rules.ts, to be set by the owner and a lawyer.
 */
export async function purgeOldFlags(now = Date.now()): Promise<number> {
  const old = await db
    .select({ id: riskFlags.id })
    .from(riskFlags)
    .where(
      or(
        and(eq(riskFlags.status, 'expired'), lt(riskFlags.closedAt, now - EXPIRED_RETENTION_DAYS * DAY)),
        and(eq(riskFlags.status, 'dismissed'), lt(riskFlags.closedAt, now - DISMISSED_RETENTION_DAYS * DAY)),
        and(eq(riskFlags.status, 'confirmed'), lt(riskFlags.closedAt, now - CONFIRMED_RETENTION_DAYS * DAY)),
      ),
    );
  if (old.length === 0) return 0;
  const ids = old.map((r) => r.id);
  await db.delete(flagEvents).where(inArray(flagEvents.flagId, ids));
  await db.delete(riskFlags).where(inArray(riskFlags.id, ids));
  return ids.length;
}

/**
 * The sweep's entry: at most once an hour, and never anything but a result. An error is swallowed into the result,
 * because a risk check that fails must not stop an offer from expiring or a payment from being polled.
 */
export async function runRiskFlagsIfDue(now = Date.now()): Promise<RiskRunResult> {
  const mode = riskFlagsMode();
  if (mode === 'off') return empty(mode, 'off');
  try {
    if (!(await dueEvery(RUN_LEASE, RISK_RUN_EVERY_MS, now))) return empty(mode, 'not_due');
    return await runRiskFlags({ now });
  } catch {
    return empty(mode, 'error');
  }
}
