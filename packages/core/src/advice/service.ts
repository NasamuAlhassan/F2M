import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { ADVICE_RATINGS, ADVICE_ROLES, adviceFeedback, adviceSwitches } from '../db/schema';
import { DomainError, notFound } from '../domain/errors';
import { ADVICE_RULES, getAdviceRule } from './catalog';
import { adviceStanding, evaluateAdvice, evaluateAdviceMany, ruleIsServable, type AdviceFacts, type AdviceResult } from './engine';

export { ADVICE_RATINGS, ADVICE_ROLES };
export type AdviceRating = (typeof ADVICE_RATINGS)[number];
export type AdviceRole = (typeof ADVICE_ROLES)[number];

/** The rules staff have pulled. */
export async function suppressedRuleIds(): Promise<Set<string>> {
  const rows = await db.select().from(adviceSwitches).where(eq(adviceSwitches.suppressed, true));
  return new Set(rows.map((r) => r.ruleId));
}

/** Advice for one set of facts, honouring staff switches. */
export async function adviceFor(facts: AdviceFacts, locale = 'en'): Promise<AdviceResult> {
  return evaluateAdvice(facts, locale, { suppressed: await suppressedRuleIds() });
}

/** Advice across several sets of facts (a farmer's lots, a buyer's requests), honouring staff switches. */
export async function adviceForMany(factSets: AdviceFacts[], locale = 'en', max?: number): Promise<AdviceResult> {
  return evaluateAdviceMany(factSets, locale, { suppressed: await suppressedRuleIds(), max });
}

// ── Feedback: anonymous by construction ─────────────────────────────────────

export const MAX_FEEDBACK_NOTE = 200;

/**
 * A verdict on one rule. Stores the rule, its current version, the kind of account, the rating, an optional short
 * note and the time. It takes no phone number, name or account id, so none can be stored.
 */
export async function recordAdviceFeedback(input: { ruleId: string; rating: AdviceRating; role: AdviceRole; note?: string | null }): Promise<{ id: string }> {
  const rule = getAdviceRule(input.ruleId);
  if (!rule) throw notFound('advice rule');
  if (!ADVICE_RATINGS.includes(input.rating)) throw new DomainError('Unknown rating', 'INVALID_RATING', 400);
  const note = input.note?.trim() || null;
  if (note && note.length > MAX_FEEDBACK_NOTE) throw new DomainError(`A note is at most ${MAX_FEEDBACK_NOTE} characters`, 'NOTE_TOO_LONG', 400);
  const [row] = await db.insert(adviceFeedback).values({ ruleId: rule.id, ruleVersion: rule.version, role: input.role, rating: input.rating, note }).returning({ id: adviceFeedback.id });
  return { id: row!.id };
}

// ── Staff: the rule list and the switch ─────────────────────────────────────

export type RuleState = 'live' | 'draft' | 'retired' | 'expired' | 'suppressed';

export async function listAdviceRules(locale = 'en', now = Date.now()) {
  const switches = new Map((await db.select().from(adviceSwitches)).map((s) => [s.ruleId, s]));
  const counts = await db
    .select({ ruleId: adviceFeedback.ruleId, rating: adviceFeedback.rating, n: sql<number>`count(*)::int` })
    .from(adviceFeedback)
    .groupBy(adviceFeedback.ruleId, adviceFeedback.rating);
  const suppressedIds = new Set([...switches.values()].filter((s) => s.suppressed).map((s) => s.ruleId));
  return {
    generatedAt: now,
    standing: adviceStanding(locale),
    rules: ADVICE_RULES.map((r) => {
      const sw = switches.get(r.id);
      const feedback: Record<AdviceRating, number> = { helpful: 0, not_helpful: 0, wrong: 0 };
      for (const c of counts) if (c.ruleId === r.id) feedback[c.rating] = Number(c.n);
      const state: RuleState = suppressedIds.has(r.id) ? 'suppressed' : r.status !== 'live' ? r.status : ruleIsServable(r, now) ? 'live' : 'expired';
      return {
        id: r.id,
        version: r.version,
        audience: r.audience,
        topic: r.topic,
        status: r.status,
        state,
        serving: state === 'live',
        source: r.source,
        evidenceGrade: r.evidenceGrade,
        reviewer: r.reviewer,
        reviewState: r.reviewState,
        reviewedOn: null,
        expiresOn: r.expiresOn,
        feedback,
        suppression: sw ? { suppressed: sw.suppressed, note: sw.note, reviewer: sw.reviewer, updatedAt: sw.updatedAt } : null,
      };
    }),
  };
}

/** Pull a rule at once, or put it back. A reason is required; `reviewer` is the staff member as recorded ('admin:<id>'). */
export async function setAdviceSwitch(input: { ruleId: string; suppressed: boolean; note: string; reviewer: string }) {
  const rule = getAdviceRule(input.ruleId);
  if (!rule) throw notFound('advice rule');
  const note = input.note.trim();
  if (note.length < 3) throw new DomainError('Say why, in a few words', 'NOTE_REQUIRED', 400);
  const now = Date.now();
  await db
    .insert(adviceSwitches)
    .values({ ruleId: rule.id, suppressed: input.suppressed, note, reviewer: input.reviewer, updatedAt: now })
    .onConflictDoUpdate({ target: adviceSwitches.ruleId, set: { suppressed: input.suppressed, note, reviewer: input.reviewer, updatedAt: now } });
  return { ruleId: rule.id, suppressed: input.suppressed, note, reviewer: input.reviewer, updatedAt: now };
}
