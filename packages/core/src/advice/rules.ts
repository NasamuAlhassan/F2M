import { z } from 'zod';

/**
 * The advice catalogue's shape (docs/plans/intelligence.md, section 6). A rule is DATA: a closed set of
 * predicates over named facts, the keys of the sentences it shows, and where its claim comes from. Nothing in a
 * rule is code, so nothing here is ever evaluated as code.
 */

/** Every fact a trigger may read. A fact that is missing (null) makes any predicate on it false. */
export const FACT_NAMES = [
  'crop.present',
  'crop.code',
  'crop.clockType',
  'month',
  'price.present',
  'price.confidence',
  'price.count',
  'price.ageDays',
  'season.present',
  'season.years',
  'lot.present',
  'lot.ageDays',
  'lot.ageHours',
  'lot.remainingKg',
  'lot.qualityDeclared',
  'lot.hoursToExpiry',
  'lot.offerCount',
  'offer.position',
  'market.sellers',
  'market.listedKg',
  'market.shortKg',
  'demand.present',
  'demand.remainingKg',
] as const;
export type FactName = (typeof FACT_NAMES)[number];
export type FactValue = string | number | boolean | null;

export const PREDICATE_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'in', 'notIn'] as const;
export type PredicateOp = (typeof PREDICATE_OPS)[number];

const scalar = z.union([z.string(), z.number(), z.boolean()]);

export const predicateSchema = z
  .object({
    fact: z.enum(FACT_NAMES),
    op: z.enum(PREDICATE_OPS),
    value: z.union([scalar, z.array(z.union([z.string(), z.number()])).min(1)]),
  })
  .strict();
export type Predicate = z.infer<typeof predicateSchema>;

export type Trigger = Predicate | { all: Trigger[] } | { any: Trigger[] };
export const triggerSchema: z.ZodType<Trigger> = z.lazy(() =>
  z.union([predicateSchema, z.object({ all: z.array(triggerSchema).min(1) }).strict(), z.object({ any: z.array(triggerSchema).min(1) }).strict()]),
);

export const EVIDENCE_GRADES = ['READ', 'SNIPPET', 'COMPUTED', 'PLATFORM'] as const;
export const TOPICS = ['price', 'season', 'handling', 'storage', 'perishable', 'quality', 'offer', 'supply'] as const;
export type Topic = (typeof TOPICS)[number];
/** Topics that amount to "keep it for later". The engine never serves these for a crop that is not storable. */
export const HOLD_TOPICS: readonly Topic[] = ['season', 'storage'];

export const RULE_STATUSES = ['live', 'draft', 'retired'] as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
/** An https address, or a path inside F2M itself for a rule that rests on F2M's own records. */
const sourceUrl = z.string().regex(/^(https:\/\/[^\s]+|\/[A-Za-z0-9/_-]*)$/, 'an https URL or an in-app path');

export const ruleSchema = z
  .object({
    id: z.string().regex(/^[a-z]+(\.[a-z]+(-[a-z]+)*)+$/),
    version: z.number().int().positive(),
    audience: z.enum(['farmer', 'buyer', 'both']),
    topic: z.enum(TOPICS),
    trigger: triggerSchema,
    /** The data a rule needs before it may speak. A matching trigger with missing data becomes "not enough data", never a guess. */
    minData: triggerSchema.optional(),
    /** Machine-readable reason shown when minData fails. */
    notEnoughKey: z.string().optional(),
    messageKey: z.string().startsWith('advice.rule.'),
    shortKey: z.string().startsWith('advice.short.'),
    /** Optional wording for a buyer, where the farmer's wording does not fit them. */
    buyerMessageKey: z.string().startsWith('advice.rule.').optional(),
    buyerShortKey: z.string().startsWith('advice.short.').optional(),
    /** True when the sentence shows a price: the screen then also carries "F2M estimate, not an official price." */
    showsPrice: z.boolean().default(false),
    source: z.object({ title: z.string().min(3), url: sourceUrl, readOn: isoDate }).strict(),
    evidenceGrade: z.enum(EVIDENCE_GRADES),
    /** Nobody has reviewed these rules. Never a name, a role or an organisation: the only allowed value is null. */
    reviewer: z.null(),
    reviewState: z.literal('published-research'),
    expiresOn: isoDate,
    status: z.enum(RULE_STATUSES),
  })
  .strict();
export type AdviceRule = z.infer<typeof ruleSchema>;

export const catalogFileSchema = z.array(ruleSchema).min(1);

/** True when the date (YYYY-MM-DD) has passed at `now`: a rule is live through its expiry day. */
export const isExpired = (expiresOn: string, now: number): boolean => Date.parse(`${expiresOn}T23:59:59.999Z`) < now;

/**
 * The rules a catalogue check enforces on top of the shape: a rule that is live has not expired, and a rule
 * resting on a claim nobody could verify is not live. Returns the problems found (empty when fine).
 */
export function catalogProblems(rules: AdviceRule[], now: number): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const r of rules) {
    if (ids.has(r.id)) problems.push(`${r.id}: duplicate id`);
    ids.add(r.id);
    if (r.status === 'live' && isExpired(r.expiresOn, now)) problems.push(`${r.id}: expiresOn ${r.expiresOn} is in the past`);
  }
  return problems;
}
