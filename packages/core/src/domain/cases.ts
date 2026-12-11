import { and, asc, desc, eq, inArray, max, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/client';
import { buyers, contracts, drivers, farmers, supportCaseEvents, supportCases, CASE_CATEGORIES, CASE_STATUSES, type SupportCase } from '../db/schema';
import { queueBuyerNotification } from './buyerNotifications';
import { dealRoleOf } from './deals';
import { DomainError, notFound } from './errors';
import { queueSms } from './notifications';
import { getCommodityById } from './registries';
import type { SubjectKind } from './verification';

export type CaseCategory = (typeof CASE_CATEGORIES)[number];
export type CaseStatus = (typeof CASE_STATUSES)[number];
export { CASE_CATEGORIES, CASE_STATUSES };

/** A person may have this many unresolved reports at once: enough for real trouble, too few to flood the desk. */
export const MAX_OPEN_CASES = 5;
/** A report nobody has picked up after this long is shown as overdue. */
export const CASE_OVERDUE_MS = 48 * 60 * 60 * 1000;
const MAX_TEXT = 1000;
/** A reviewer's answer goes out by SMS, so it stays short. */
export const MAX_ANSWER = 300;

export interface Reporter {
  kind: SubjectKind;
  id: string;
}

// No 0/O or 1/I: the reference is read aloud and typed from a feature phone's SMS.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function newReference(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return `F2M-C-${Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('')}`;
}

async function person(who: Reporter): Promise<{ name: string; phone: string | null; locale: string } | undefined> {
  const table = who.kind === 'farmer' ? farmers : who.kind === 'buyer' ? buyers : drivers;
  const row = (await db.select().from(table).where(eq(table.id, who.id)))[0] as { name: string; phone: string | null; locale?: string } | undefined;
  return row ? { name: row.name, phone: row.phone, locale: row.locale ?? 'en' } : undefined;
}

/** Tell the reporter: buyers in the web app, farmers and drivers by SMS. */
async function tell(c: SupportCase, template: 'caseOpened' | 'caseUpdate' | 'caseEscalated', message?: string): Promise<void> {
  const params = { ref: c.reference, ...(message ? { message } : {}) };
  if (c.reporterKind === 'buyer') {
    await queueBuyerNotification({ buyerId: c.reporterId, templateKey: `notif.${template}`, params, contractId: c.contractId ?? undefined });
    return;
  }
  const p = await person({ kind: c.reporterKind, id: c.reporterId });
  if (p?.phone) await queueSms({ phone: p.phone, locale: p.locale, templateKey: `sms.${template}`, params, contractId: c.contractId ?? undefined });
}

const mine = (who: Reporter) => and(eq(supportCases.reporterKind, who.kind), eq(supportCases.reporterId, who.id));

/**
 * Open a report. The same person reporting the same kind of problem about the same order while
 * the first is still unresolved gets that report back (`duplicate`), with any new words added to
 * it: a redial or a double tap must not open two.
 */
export async function openCase(input: {
  reporter: Reporter;
  category: CaseCategory;
  channel: 'web' | 'ussd';
  contractId?: string | null;
  description?: string;
}): Promise<{ case: SupportCase; duplicate: boolean }> {
  if (!CASE_CATEGORIES.includes(input.category)) throw new DomainError('Say what kind of problem it is', 'VALIDATION', 400);
  const description = input.description?.trim() || null;
  if (description && description.length > MAX_TEXT) throw new DomainError(`Keep it under ${MAX_TEXT} characters`, 'VALIDATION', 400);
  const contractId = input.contractId || null;
  if (contractId) {
    const contract = (await db.select().from(contracts).where(eq(contracts.id, contractId)))[0];
    const role = contract ? await dealRoleOf(contract, { kind: input.reporter.kind, sub: input.reporter.id }) : null;
    // A stranger learns nothing about whether the order exists.
    if (!role) throw new DomainError('Deal not found', 'NOT_FOUND', 404);
  }

  // One person's reports are filed one at a time (a lock held to the end of the transaction),
  // so two taps landing together see each other and the second gets the first's report.
  const filed = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`case:${input.reporter.kind}:${input.reporter.id}`}))`);
    const unresolved = await tx.select().from(supportCases).where(and(mine(input.reporter), ne(supportCases.status, 'resolved')));
    const same = unresolved.find((c) => c.category === input.category && c.contractId === contractId);
    if (same) {
      if (description) await tx.insert(supportCaseEvents).values({ caseId: same.id, actor: 'reporter', kind: 'note', text: description });
      return { case: same, duplicate: true };
    }
    if (unresolved.length >= MAX_OPEN_CASES) {
      throw new DomainError('You already have several reports open. Add to one of those, or wait for an answer.', 'TOO_MANY_CASES', 429);
    }
    let row: SupportCase | undefined;
    for (let attempt = 0; attempt < 5 && !row; attempt++) {
      row = (
        await tx
          .insert(supportCases)
          .values({ reference: newReference(), reporterKind: input.reporter.kind, reporterId: input.reporter.id, category: input.category, contractId, channel: input.channel })
          .onConflictDoNothing()
          .returning()
      )[0];
    }
    if (!row) throw new DomainError('Could not file the report, try again', 'CASE_FAILED', 500);
    await tx.insert(supportCaseEvents).values({ caseId: row.id, actor: 'reporter', kind: 'opened', text: description, toStatus: 'open' });
    return { case: row, duplicate: false };
  });
  if (!filed.duplicate) await tell(filed.case, 'caseOpened');
  return filed;
}

/** What a request to be rung back says on the report, and how the desk tells it from other reports. */
export const CALLBACK_NOTE = 'Please call me back. I want to speak to a person.';

async function callbackCaseIds(caseIds: string[]): Promise<Set<string>> {
  if (caseIds.length === 0) return new Set();
  const rows = await db
    .select({ caseId: supportCaseEvents.caseId })
    .from(supportCaseEvents)
    .where(and(inArray(supportCaseEvents.caseId, caseIds), eq(supportCaseEvents.actor, 'reporter'), eq(supportCaseEvents.text, CALLBACK_NOTE)));
  return new Set(rows.map((r) => r.caseId));
}

/**
 * Someone on a phone asks for a person to call them. It goes on the reviewers' desk as a report,
 * once: asking again gives the same one back. Someone with as many reports open as are allowed is
 * not turned away, the request is added to their newest. No time is promised.
 *
 * Reports have no category of their own for this and no channel for a voice call, so it is filed
 * as 'other' from a basic phone ('ussd'), which is what both callers are using.
 */
export async function requestCallback(reporter: Reporter): Promise<{ case: SupportCase; duplicate: boolean }> {
  const unresolved = await db
    .select()
    .from(supportCases)
    .where(and(mine(reporter), ne(supportCases.status, 'resolved')))
    .orderBy(desc(supportCases.createdAt));
  const asked = await callbackCaseIds(unresolved.map((c) => c.id));
  const already = unresolved.find((c) => asked.has(c.id));
  if (already) return { case: already, duplicate: true };
  try {
    return await openCase({ reporter, channel: 'ussd', category: 'other', description: CALLBACK_NOTE });
  } catch (err) {
    if (!(err instanceof DomainError && err.code === 'TOO_MANY_CASES')) throw err;
    await addReporterNote(unresolved[0]!.id, reporter, CALLBACK_NOTE);
    return { case: unresolved[0]!, duplicate: true };
  }
}

async function caseRow(id: string): Promise<SupportCase> {
  const c = (await db.select().from(supportCases).where(eq(supportCases.id, id)))[0];
  if (!c) throw notFound('case');
  return c;
}

async function ownCase(id: string, who: Reporter): Promise<SupportCase> {
  const c = (await db.select().from(supportCases).where(and(eq(supportCases.id, id), mine(who))))[0];
  if (!c) throw notFound('case');
  return c;
}

export async function listCasesFor(who: Reporter): Promise<SupportCase[]> {
  return db.select().from(supportCases).where(mine(who)).orderBy(desc(supportCases.createdAt));
}

/** The reporter's own view: no private notes, and no reviewer's name or number. */
export async function caseForReporter(id: string, who: Reporter) {
  const c = await ownCase(id, who);
  const events = await db
    .select()
    .from(supportCaseEvents)
    .where(and(eq(supportCaseEvents.caseId, c.id), eq(supportCaseEvents.visibleToReporter, true)))
    .orderBy(asc(supportCaseEvents.createdAt));
  return {
    case: { id: c.id, reference: c.reference, category: c.category, status: c.status, contractId: c.contractId, createdAt: c.createdAt, updatedAt: c.updatedAt },
    events: events.map((e) => ({ at: e.createdAt, from: e.actor === 'reporter' ? ('you' as const) : ('f2m' as const), kind: e.kind, text: e.text, status: e.toStatus })),
  };
}

/** The reporter adds to their report. On a resolved one this reopens it: that is the appeal. */
export async function addReporterNote(id: string, who: Reporter, text: string): Promise<void> {
  const c = await ownCase(id, who);
  const body = text.trim();
  if (body.length < 3 || body.length > MAX_TEXT) throw new DomainError(`Write between 3 and ${MAX_TEXT} characters`, 'VALIDATION', 400);
  if (c.status === 'resolved') {
    const unresolved = await db.select({ id: supportCases.id }).from(supportCases).where(and(mine(who), ne(supportCases.status, 'resolved')));
    if (unresolved.length >= MAX_OPEN_CASES) {
      throw new DomainError('You already have several reports open. Add to one of those, or wait for an answer.', 'TOO_MANY_CASES', 429);
    }
  }
  await db.insert(supportCaseEvents).values({ caseId: c.id, actor: 'reporter', kind: 'note', text: body });
  if (c.status === 'resolved') {
    await db.insert(supportCaseEvents).values({ caseId: c.id, actor: 'reporter', kind: 'status', toStatus: 'open' });
    await db.update(supportCases).set({ status: 'open', updatedAt: Date.now() }).where(eq(supportCases.id, c.id));
  } else {
    await db.update(supportCases).set({ updatedAt: Date.now() }).where(eq(supportCases.id, c.id));
  }
}

/**
 * Since when an open report has waited on the desk: when it was filed or reopened, or a reviewer
 * last acted on it. Not `updatedAt`: the reporter's own notes move that, and someone chasing an
 * untouched report must not push it off the overdue list.
 */
async function waitingSince(c: SupportCase): Promise<number> {
  const row = (
    await db
      .select({ at: max(supportCaseEvents.createdAt) })
      .from(supportCaseEvents)
      .where(and(eq(supportCaseEvents.caseId, c.id), or(ne(supportCaseEvents.actor, 'reporter'), ne(supportCaseEvents.kind, 'note'))))
  )[0];
  return row?.at ?? c.createdAt;
}

async function describeForReview(c: SupportCase, now: number) {
  const reporter = await person({ kind: c.reporterKind, id: c.reporterId });
  const contract = c.contractId ? (await db.select().from(contracts).where(eq(contracts.id, c.contractId)))[0] : undefined;
  return {
    ...c,
    callbackRequested: (await callbackCaseIds([c.id])).size > 0,
    overdue: c.status === 'open' && now - (await waitingSince(c)) > CASE_OVERDUE_MS,
    reporter: reporter ? { name: reporter.name, phone: reporter.phone } : null,
    order: contract ? { id: contract.id, state: contract.state, commodity: getCommodityById(contract.commodityId).code, quantityKg: contract.quantityKg } : null,
  };
}

/** The reviewer's desk: escalated first, then the rest, oldest first. Resolved only when asked for. */
export async function caseQueue(opts: { status?: CaseStatus } = {}, now = Date.now()) {
  const rows = await db
    .select()
    .from(supportCases)
    .where(opts.status ? eq(supportCases.status, opts.status) : inArray(supportCases.status, ['open', 'in_review', 'escalated']))
    .orderBy(asc(supportCases.createdAt));
  rows.sort((a, b) => Number(b.status === 'escalated') - Number(a.status === 'escalated'));
  return Promise.all(rows.map((c) => describeForReview(c, now)));
}

export async function caseForReview(id: string, now = Date.now()) {
  const c = await caseRow(id);
  const events = await db.select().from(supportCaseEvents).where(eq(supportCaseEvents.caseId, c.id)).orderBy(asc(supportCaseEvents.createdAt));
  return { case: await describeForReview(c, now), events };
}

/**
 * A reviewer acts on a report: a private note, an answer the reporter sees, and/or a new status.
 * Resolving needs an answer, so nobody's report is closed without being told why.
 */
export async function reviewCase(
  id: string,
  input: { reviewer: string; status?: CaseStatus; note?: string; answer?: string },
): Promise<SupportCase> {
  const c = await caseRow(id);
  const note = input.note?.trim() || null;
  const answer = input.answer?.trim() || null;
  const status = input.status && input.status !== c.status ? input.status : null;
  if (!note && !answer && !status) throw new DomainError('Nothing to change', 'VALIDATION', 400);
  if (answer && answer.length > MAX_ANSWER) throw new DomainError(`Keep the answer under ${MAX_ANSWER} characters`, 'VALIDATION', 400);
  if (status === 'resolved' && !answer) throw new DomainError('Write the answer the person will get', 'VALIDATION', 400);

  if (note) await db.insert(supportCaseEvents).values({ caseId: c.id, actor: input.reviewer, kind: 'note', text: note, visibleToReporter: false });
  if (answer) await db.insert(supportCaseEvents).values({ caseId: c.id, actor: input.reviewer, kind: 'note', text: answer });
  if (status) await db.insert(supportCaseEvents).values({ caseId: c.id, actor: input.reviewer, kind: 'status', toStatus: status });
  const updated = (
    await db
      .update(supportCases)
      .set({ ...(status ? { status } : {}), assignee: input.reviewer, updatedAt: Date.now() })
      .where(eq(supportCases.id, c.id))
      .returning()
  )[0]!;
  if (answer) await tell(updated, 'caseUpdate', answer);
  else if (status === 'escalated') await tell(updated, 'caseEscalated');
  return updated;
}
