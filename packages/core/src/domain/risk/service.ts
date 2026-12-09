import { and, desc, eq, inArray, lt, or, type SQL } from 'drizzle-orm';
import { db } from '../../db/client';
import {
  FLAG_CATEGORIES,
  FLAG_SEVERITIES,
  FLAG_STATUSES,
  FLAG_SUBJECT_KINDS,
  contracts,
  flagEvents,
  lots,
  riskFlags,
  type FlagEvent,
  type RiskFlag,
} from '../../db/schema';
import { DomainError, notFound } from '../errors';
import { renderActions, renderHarmless, renderSentence, RULE_TITLE_KEYS } from './explain';
import { riskFlagsMode, type RiskMode } from './engine';
import { FLAG_EXPIRY_DAYS, type Explanation, type RuleId } from './rules';
import { t } from '../../i18n';

/**
 * What staff see of a flag, and the one thing they can do to it: say where it stands, with a note. Nothing here
 * reaches the person, the lot or the order a flag names (docs/plans/intelligence.md, section 7).
 */

export { FLAG_CATEGORIES, FLAG_SEVERITIES, FLAG_STATUSES, FLAG_SUBJECT_KINDS };
/** Where a reviewer may take a flag. 'expired' is the clock's alone. */
export const REVIEW_STATUSES = ['in_review', 'dismissed', 'confirmed'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

const DAY = 24 * 60 * 60 * 1000;

export interface FlagView {
  id: string;
  rule: string;
  ruleTitle: string;
  severity: RiskFlag['severity'];
  category: RiskFlag['category'];
  subject: { kind: RiskFlag['subjectKind']; id: string };
  /** One plain line, in English, from the catalogue. */
  sentence: string;
  sentenceKey: string;
  sentenceParams: Record<string, string | number>;
  evidence: unknown;
  minimumEvidence: unknown;
  found: unknown;
  harmlessExplanations: Array<{ key: string; label: string; state: Explanation['state'] }>;
  moneyAtStake: number | null;
  suggestedActions: Array<{ key: string; label: string }>;
  ageDays: number;
  status: RiskFlag['status'];
  shadow: boolean;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  /** When the clock closes an unconfirmed flag; null once it is closed. */
  expiresAt: number | null;
}

const parse = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

export function flagView(row: RiskFlag, now = Date.now()): FlagView {
  const s = renderSentence(row.sentence);
  const open = row.status === 'open' || row.status === 'in_review';
  return {
    id: row.id,
    rule: row.rule,
    ruleTitle: t('en', RULE_TITLE_KEYS[row.rule as RuleId] ?? `risk.rule.${row.rule}`),
    severity: row.severity,
    category: row.category,
    subject: { kind: row.subjectKind, id: row.subjectId },
    sentence: s.text,
    sentenceKey: s.key,
    sentenceParams: s.params,
    evidence: parse(row.evidence, {}),
    minimumEvidence: parse(row.minimumEvidence, {}),
    found: parse(row.found, {}),
    harmlessExplanations: renderHarmless(parse<Explanation[]>(row.harmlessExplanations, [])),
    moneyAtStake: row.moneyAtStake,
    suggestedActions: renderActions(parse<string[]>(row.suggestedActions, [])),
    ageDays: Math.floor(Math.max(0, now - row.createdAt) / DAY),
    status: row.status,
    shadow: row.shadow,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    closedAt: row.closedAt,
    expiresAt: open ? row.createdAt + FLAG_EXPIRY_DAYS * DAY : null,
  };
}

export interface FlagFilter {
  status?: RiskFlag['status'];
  severity?: RiskFlag['severity'];
  category?: RiskFlag['category'];
  rule?: string;
  subjectKind?: RiskFlag['subjectKind'];
  subjectId?: string;
  /** true: shadow flags only; false or left out: flags that are not shadow. A shadow flag is never in a list that did not ask for it. */
  shadow?: boolean;
  cursor?: string;
  limit?: number;
}

const encodeCursor = (row: Pick<RiskFlag, 'createdAt' | 'id'>) => Buffer.from(`${row.createdAt}|${row.id}`).toString('base64url');
function decodeCursor(cursor: string): { createdAt: number; id: string } {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = Number(at);
  if (!id || !Number.isFinite(createdAt)) throw new DomainError('That page marker is not valid', 'INVALID_CURSOR', 400);
  return { createdAt, id };
}

/** Newest first, a page at a time. Flags that are in shadow appear only when asked for. */
export async function listFlags(filter: FlagFilter = {}): Promise<{ mode: RiskMode; flags: FlagView[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  const conds: SQL[] = [eq(riskFlags.shadow, filter.shadow === true)];
  if (filter.status) conds.push(eq(riskFlags.status, filter.status));
  if (filter.severity) conds.push(eq(riskFlags.severity, filter.severity));
  if (filter.category) conds.push(eq(riskFlags.category, filter.category));
  if (filter.rule) conds.push(eq(riskFlags.rule, filter.rule));
  if (filter.subjectKind) conds.push(eq(riskFlags.subjectKind, filter.subjectKind));
  if (filter.subjectId) conds.push(eq(riskFlags.subjectId, filter.subjectId));
  if (filter.cursor) {
    const c = decodeCursor(filter.cursor);
    conds.push(or(lt(riskFlags.createdAt, c.createdAt), and(eq(riskFlags.createdAt, c.createdAt), lt(riskFlags.id, c.id)))!);
  }
  const rows = await db
    .select()
    .from(riskFlags)
    .where(and(...conds))
    .orderBy(desc(riskFlags.createdAt), desc(riskFlags.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const now = Date.now();
  return { mode: riskFlagsMode(), flags: page.map((r) => flagView(r, now)), nextCursor: rows.length > limit ? encodeCursor(page[page.length - 1]!) : null };
}

export interface FlagEventView {
  id: string;
  at: number;
  kind: FlagEvent['kind'];
  toStatus: FlagEvent['toStatus'];
  note: string | null;
  /** 'system' or 'admin:<authUserId>'. */
  reviewer: string | null;
}

/** A flag with its history, oldest event first. A shadow flag is found only when asked for (`shadow`). */
export async function getFlag(id: string, opts: { shadow?: boolean } = {}): Promise<FlagView & { events: FlagEventView[] }> {
  const row = (await db.select().from(riskFlags).where(eq(riskFlags.id, id)))[0];
  if (!row || (row.shadow && !opts.shadow)) throw notFound('flag');
  const events = await db.select().from(flagEvents).where(eq(flagEvents.flagId, id)).orderBy(flagEvents.at, flagEvents.id);
  return {
    ...flagView(row),
    events: events.map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      toStatus: e.toStatus,
      // The engine's own closing notes are catalogue keys: shown in words.
      note: e.note?.startsWith('risk.event.') ? t('en', e.note) : e.note,
      reviewer: e.reviewer,
    })),
  };
}

/**
 * Every flag about one person, closed ones too: the flags that name them, and those that name their lots and
 * orders. A shadow flag appears only when asked for.
 */
export async function flagsForPerson(kind: 'farmer' | 'buyer', id: string, opts: { shadow?: boolean } = {}): Promise<FlagView[]> {
  const ownLots = kind === 'farmer' ? (await db.select({ id: lots.id }).from(lots).where(eq(lots.farmerId, id))).map((l) => l.id) : [];
  const ownOrders = (await db.select({ id: contracts.id }).from(contracts).where(kind === 'farmer' ? eq(contracts.farmerId, id) : eq(contracts.buyerId, id))).map((c) => c.id);
  const named = [
    and(eq(riskFlags.subjectKind, kind), eq(riskFlags.subjectId, id)),
    ownLots.length ? and(eq(riskFlags.subjectKind, 'lot'), inArray(riskFlags.subjectId, ownLots)) : undefined,
    ownOrders.length ? and(eq(riskFlags.subjectKind, 'contract'), inArray(riskFlags.subjectId, ownOrders)) : undefined,
  ].filter((c): c is NonNullable<typeof c> => !!c);
  const rows = await db
    .select()
    .from(riskFlags)
    .where(and(eq(riskFlags.shadow, opts.shadow === true), or(...named)))
    .orderBy(desc(riskFlags.createdAt));
  const now = Date.now();
  return rows.map((r) => flagView(r, now));
}

/** Where a flag may go from where it stands. A closed flag stays closed. */
const ALLOWED: Record<RiskFlag['status'], readonly ReviewStatus[]> = {
  open: ['in_review', 'dismissed', 'confirmed'],
  in_review: ['dismissed', 'confirmed'],
  dismissed: [],
  confirmed: [],
  expired: [],
};

/**
 * A reviewer's decision about a flag: in review, dismissed or confirmed, with the reason. It changes the flag and
 * adds an event, and nothing else: no lot, order, price, rating, payment or account is touched, here or by the
 * engine afterwards. Acting on the person is a separate, deliberate step through the existing admin screens.
 */
export async function moveFlag(id: string, to: ReviewStatus, input: { note: string; reviewer: string }, now = Date.now()): Promise<FlagView> {
  const note = input.note.trim();
  if (note.length < 3) throw new DomainError('Say why, in a few words', 'NOTE_REQUIRED', 400);
  return db.transaction(async (tx) => {
    const row = (await tx.select().from(riskFlags).where(eq(riskFlags.id, id)))[0];
    if (!row) throw notFound('flag');
    if (!ALLOWED[row.status].includes(to)) {
      throw new DomainError(`A flag that is ${row.status} cannot be moved to ${to}`, 'FLAG_NOT_MOVABLE', 409);
    }
    const closes = to === 'dismissed' || to === 'confirmed';
    const updated = (
      await tx
        .update(riskFlags)
        .set({ status: to, updatedAt: now, closedAt: closes ? now : null })
        .where(and(eq(riskFlags.id, id), eq(riskFlags.status, row.status)))
        .returning()
    )[0];
    if (!updated) throw new DomainError('That flag has just changed; look again', 'FLAG_CHANGED', 409);
    await tx.insert(flagEvents).values({ flagId: id, at: now, kind: 'status', toStatus: to, note, reviewer: input.reviewer });
    return flagView(updated, now);
  });
}
