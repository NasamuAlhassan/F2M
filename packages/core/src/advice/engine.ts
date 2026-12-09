import { hasOwnText, isLocaleReviewed, t } from '../i18n/index';
import { formatGhs } from '../domain/types';
import { ADVICE_RULES } from './catalog';
import { HOLD_TOPICS, isExpired, type AdviceRule, type FactName, type FactValue, type Predicate, type Topic, type Trigger } from './rules';

/**
 * The advice engine (docs/plans/intelligence.md, section 6). `evaluateAdvice` is pure: facts in, a list of items out.
 * It reads no database, writes nothing and calls no model. A rule speaks only when its trigger holds and its data
 * minimum is met; otherwise it stays silent or reports "not enough data". It never makes up a number.
 */

export type AdviceAudience = 'farmer' | 'buyer' | 'public';

/** Everything one piece of advice may rest on, gathered by `advice/facts.ts` (or built by hand in a test). */
export interface AdviceFacts {
  now: number;
  audience: AdviceAudience;
  /** The named facts a trigger may read. A fact that is absent or null makes any predicate on it false. */
  values: Partial<Record<FactName, FactValue>>;
  /** Plain values for the sentence's placeholders (counts, dates, years, numbers). */
  params: Record<string, string | number>;
  /** Placeholders that are amounts of money, in pesewas: shown as "GHS 4.20". */
  money: Record<string, number>;
  /** Placeholders that are words (a crop, a place, a unit): catalogue keys, resolved in the reader's language. */
  nameKeys: Record<string, string>;
  /** What the figures rest on, passed through untouched to the item's `basis`. */
  basis: Record<string, unknown> | null;
  subject: { lotId?: string; commodityCode?: string; demandId?: string; offerId?: string };
  /** When set, only these rules are considered (an offer's facts carry per-unit amounts that only its own rule may use). */
  onlyRules?: string[];
}

export interface AdviceItem {
  id: string;
  version: number;
  topic: Topic;
  audience: 'farmer' | 'buyer' | 'both';
  text: string;
  /** One line for USSD and voice. */
  short: string;
  /** Why this is shown, in one sentence. */
  why: string;
  basis: Record<string, unknown> | null;
  source: { title: string; url: string; readOn: string };
  evidenceGrade: AdviceRule['evidenceGrade'];
  reviewState: 'published-research';
  /** Always null: nobody has reviewed these rules. */
  reviewedOn: null;
  expiresOn: string;
  /** Sentences a screen shows unchanged next to the advice. */
  standing: string[];
  /** The language this item is actually in: English unless that language's catalogue has been reviewed. */
  locale: string;
  lotId?: string;
  commodityCode?: string;
}

export interface NotEnoughData {
  topic: Topic | 'general';
  ruleId: string | null;
  text: string;
  commodityCode?: string;
}

export interface AdviceStanding {
  research: string;
  estimate: string;
}

export interface AdviceResult {
  /** The language asked for, and the language served (English when the asked-for catalogue has not been reviewed). */
  requestedLocale: string;
  locale: string;
  items: AdviceItem[];
  notEnoughData: NotEnoughData[];
  standing: AdviceStanding;
}

export interface EvaluateOptions {
  /** Rules switched off by staff. */
  suppressed?: ReadonlySet<string>;
  /** Replace the catalogue (tests). */
  rules?: readonly AdviceRule[];
  /** The most items returned (default 6). */
  max?: number;
}

// ── Language guard ──────────────────────────────────────────────────────────

/**
 * Advice is shown in a language other than English only when that language's catalogue carries a non-empty
 * `_reviewed` marker. Machine drafts never serve advice, even when the owner has drafts switched live for other
 * screens: a wrong "do not" or number in a local language is a safety problem.
 */
export const adviceLocale = (locale: string): string => (isLocaleReviewed(locale) ? locale : 'en');

/** The text for one key: the reviewed language's own wording when it has it, else English. */
function say(locale: string, key: string, params?: Record<string, string | number>): { text: string; locale: string } {
  const served = locale !== 'en' && hasOwnText(locale, key) ? locale : 'en';
  return { text: t(served, key, params), locale: served };
}

export function adviceStanding(locale: string): AdviceStanding {
  const l = adviceLocale(locale);
  return { research: say(l, 'advice.standing.research').text, estimate: say(l, 'advice.standing.estimate').text };
}

// ── Triggers ────────────────────────────────────────────────────────────────

function holds(p: Predicate, values: AdviceFacts['values']): boolean {
  const v = values[p.fact];
  if (v === undefined || v === null) return false;
  const want = p.value;
  switch (p.op) {
    case 'eq':
      return v === want;
    case 'ne':
      return v !== want;
    case 'in':
      return Array.isArray(want) && (want as Array<string | number>).includes(v as string | number);
    case 'notIn':
      return Array.isArray(want) && !(want as Array<string | number>).includes(v as string | number);
    default: {
      if (typeof v !== 'number' || typeof want !== 'number') return false;
      return p.op === 'lt' ? v < want : p.op === 'lte' ? v <= want : p.op === 'gt' ? v > want : v >= want;
    }
  }
}

export function triggerHolds(trigger: Trigger, values: AdviceFacts['values']): boolean {
  if ('all' in trigger) return trigger.all.every((x) => triggerHolds(x, values));
  if ('any' in trigger) return trigger.any.some((x) => triggerHolds(x, values));
  return holds(trigger, values);
}

/** A rule about one particular lot (it needs `lot.present` true), so the same crop on two lots is two items. */
export function requiresLot(rule: AdviceRule): boolean {
  const t0 = rule.trigger;
  const preds = 'all' in t0 ? t0.all : [t0];
  return preds.some((p) => 'fact' in p && p.fact === 'lot.present' && p.op === 'eq' && p.value === true);
}

const audienceFits = (rule: AdviceRule, audience: AdviceAudience): boolean => rule.audience === 'both' || audience === 'public' || rule.audience === audience;

const TOPIC_ORDER: Topic[] = ['offer', 'price', 'perishable', 'quality', 'handling', 'storage', 'season', 'supply'];

// ── Wording ─────────────────────────────────────────────────────────────────

function paramsFor(facts: AdviceFacts, locale: string): Record<string, string | number> {
  const out: Record<string, string | number> = { caveat: '', ...facts.params };
  for (const [name, pesewas] of Object.entries(facts.money)) out[name] = formatGhs(pesewas);
  for (const [name, key] of Object.entries(facts.nameKeys)) out[name] = say(locale, key).text;
  // A month given as 1 to 12 is read as the month's name.
  for (const [name, value] of Object.entries(out)) {
    if (/Month$/.test(name) && typeof value === 'number' && value >= 1 && value <= 12) out[name] = say(locale, `outlook.month.${value}`).text;
  }
  if (out['place'] === undefined) out['place'] = say(locale, 'advice.place.national').text;
  return out;
}

const tidy = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Does this fact set show a price anywhere? Only the rules flagged `showsPrice` carry the estimate line. */
function render(rule: AdviceRule, facts: AdviceFacts, locale: string): AdviceItem {
  const buyerView = facts.audience === 'buyer' && rule.buyerMessageKey;
  const params = paramsFor(facts, locale);
  const text = say(locale, buyerView ? rule.buyerMessageKey! : rule.messageKey, params);
  const short = say(locale, buyerView && rule.buyerShortKey ? rule.buyerShortKey : rule.shortKey, params);
  const why = say(locale, `advice.why.${rule.id}`, params);
  // A line is served in a reviewed language only when every part of it is in that language.
  const served = text.locale === short.locale && short.locale === why.locale ? text.locale : 'en';
  const finalText = served === text.locale ? text : say('en', buyerView ? rule.buyerMessageKey! : rule.messageKey, paramsFor(facts, 'en'));
  const finalShort = served === short.locale ? short : say('en', buyerView && rule.buyerShortKey ? rule.buyerShortKey : rule.shortKey, paramsFor(facts, 'en'));
  const finalWhy = served === why.locale ? why : say('en', `advice.why.${rule.id}`, paramsFor(facts, 'en'));
  const standing = adviceStanding(served);
  return {
    id: rule.id,
    version: rule.version,
    topic: rule.topic,
    audience: rule.audience,
    text: tidy(finalText.text),
    short: tidy(finalShort.text),
    why: tidy(finalWhy.text),
    basis: facts.basis,
    source: rule.source,
    evidenceGrade: rule.evidenceGrade,
    reviewState: rule.reviewState,
    reviewedOn: null,
    expiresOn: rule.expiresOn,
    standing: rule.showsPrice ? [standing.research, standing.estimate] : [standing.research],
    locale: served,
    ...(facts.subject.lotId ? { lotId: facts.subject.lotId } : {}),
    ...(facts.subject.commodityCode ? { commodityCode: facts.subject.commodityCode } : {}),
  };
}

// ── The engine ──────────────────────────────────────────────────────────────

/** Whether a rule is allowed to speak at all, before any fact is read. */
export function ruleIsServable(rule: AdviceRule, now: number, suppressed?: ReadonlySet<string>): boolean {
  return rule.status === 'live' && !isExpired(rule.expiresOn, now) && !suppressed?.has(rule.id);
}

/**
 * Advice for one set of facts. Returns the items that apply, and, for a topic where a rule applied but its data
 * minimum was not met and nothing else covered the topic, a `notEnoughData` entry in words. An empty list always
 * carries at least one such entry.
 */
export function evaluateAdvice(facts: AdviceFacts, locale = 'en', opts: EvaluateOptions = {}): AdviceResult {
  const served = adviceLocale(locale);
  const rules = opts.rules ?? ADVICE_RULES;
  const storable = facts.values['crop.clockType'] === 'storable';
  const items: AdviceItem[] = [];
  const lacking: Array<{ rule: AdviceRule }> = [];

  for (const rule of rules) {
    if (facts.onlyRules && !facts.onlyRules.includes(rule.id)) continue;
    if (!ruleIsServable(rule, facts.now, opts.suppressed)) continue;
    if (!audienceFits(rule, facts.audience)) continue;
    // Absolute: nothing that amounts to "keep it for later" is ever said about a crop that is not storable.
    if (HOLD_TOPICS.includes(rule.topic) && !storable) continue;
    if (!triggerHolds(rule.trigger, facts.values)) continue;
    if (rule.minData && !triggerHolds(rule.minData, facts.values)) {
      lacking.push({ rule });
      continue;
    }
    items.push(render(rule, facts, served));
  }

  items.sort((a, b) => TOPIC_ORDER.indexOf(a.topic) - TOPIC_ORDER.indexOf(b.topic));
  const covered = new Set(items.map((i) => i.topic));
  const notEnoughData: NotEnoughData[] = [];
  for (const { rule } of lacking) {
    if (covered.has(rule.topic) || notEnoughData.some((n) => n.topic === rule.topic)) continue;
    const key = rule.notEnoughKey ?? 'advice.notEnough.general';
    notEnoughData.push({
      topic: rule.topic,
      ruleId: rule.id,
      text: tidy(say(served, key, paramsFor(facts, served)).text),
      ...(facts.subject.commodityCode ? { commodityCode: facts.subject.commodityCode } : {}),
    });
  }
  if (items.length === 0 && notEnoughData.length === 0) notEnoughData.push(generalNotEnough(served));

  return { requestedLocale: locale, locale: served, items: items.slice(0, opts.max ?? 6), notEnoughData, standing: adviceStanding(served) };
}

const generalNotEnough = (locale: string): NotEnoughData => ({ topic: 'general', ruleId: null, text: say(locale, 'advice.notEnough.general').text });

/**
 * Advice across several fact sets (a farmer's lots, a buyer's requests). A crop-level rule that applies to two lots
 * of the same crop is shown once; a rule about one lot is shown per lot.
 */
export function evaluateAdviceMany(factSets: AdviceFacts[], locale = 'en', opts: EvaluateOptions = {}): AdviceResult {
  const served = adviceLocale(locale);
  const rules = opts.rules ?? ADVICE_RULES;
  const lotRule = new Set(rules.filter(requiresLot).map((r) => r.id));
  const seen = new Set<string>();
  const items: AdviceItem[] = [];
  const notEnoughData: NotEnoughData[] = [];
  for (const facts of factSets) {
    const one = evaluateAdvice(facts, locale, { ...opts, max: 100 });
    for (const item of one.items) {
      const key = lotRule.has(item.id) ? `${item.id}:${item.lotId ?? ''}` : `${item.id}:${item.commodityCode ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    for (const n of one.notEnoughData) {
      if (n.topic === 'general') continue;
      const key = `${n.topic}:${n.commodityCode ?? ''}`;
      if (notEnoughData.some((x) => `${x.topic}:${x.commodityCode ?? ''}` === key)) continue;
      notEnoughData.push(n);
    }
  }
  // A topic covered for one crop is not "not enough" for the list as a whole only if the same crop was covered.
  const covered = new Set(items.map((i) => `${i.topic}:${i.commodityCode ?? ''}`));
  const missing = notEnoughData.filter((n) => !covered.has(`${n.topic}:${n.commodityCode ?? ''}`));
  items.sort((a, b) => TOPIC_ORDER.indexOf(a.topic) - TOPIC_ORDER.indexOf(b.topic));
  const final = missing.length > 0 || items.length > 0 ? missing : [generalNotEnough(served)];
  return { requestedLocale: locale, locale: served, items: items.slice(0, opts.max ?? 6), notEnoughData: final, standing: adviceStanding(served) };
}
