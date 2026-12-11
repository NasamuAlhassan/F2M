import { and, desc, eq, gte, like } from 'drizzle-orm';
import { db } from '../db/client';
import {
  accounts,
  priceObservations,
  priceReporterEvents,
  priceReporters,
  type PriceObservation,
  type PriceObservationStatus,
  type PriceReporter,
  type PriceReporterKind,
} from '../db/schema';
import { DomainError, notFound } from './errors';
import { publishLive } from './events';
import { normalizePhone } from './farmers';
import { baselineMedian, outlierVerdict, reporterFactor, RAMP_DAYS, RAMP_START_WEIGHT, RELIABILITY_FLOOR } from './priceBoard';
import { normaliseMarket } from './priceImportMofa';
import { recordPrice } from './priceIntel';
import { getCommodityByCode, getCommodityById, getRegion, listUnits } from './registries';

/**
 * Price reporters (docs/plans/intelligence.md, section 4.1): the paid or recruited people who tell F2M
 * what a crop is fetching in their market. Staff appoint them (by phone for USSD, and by web login when
 * they have one), pause them, and score them. Every such step is written to the append-only
 * `price_reporter_events`, with who did it and why.
 *
 * HOW A REPORTER'S WEIGHT WORKS (priceBoard.ts `reporterFactor`; kept simple so staff can explain it):
 *   weight = ramp x reliability
 *   ramp        = RAMP_START_WEIGHT (0.25) on the day they are appointed, rising in a straight line to 1
 *                 over RAMP_DAYS (14) days. A new reporter is heard, but cannot move the board alone.
 *   reliability = RELIABILITY_FLOOR (0.5) at a score of 0, up to 1 at a score of 1. Staff set the score
 *                 (default 0.5) from how the reporter's numbers compare with other people's. Someone who is
 *                 often wrong still counts for half, so a reviewer's mistake never silences a person.
 *   A paused reporter has weight 0.
 * On top of that, the board never lets one person carry more than a quarter of the weight, and a figure
 * needs at least three independent people (priceBoard.ts). Nothing here pays or promises a reward for
 * reports: that is the owner's decision.
 *
 * HOW A REPORT IS CHECKED when it arrives (`submitReport`): its price per kg is set against the 90-day
 * weighted median of F2M's own evidence for the crop. Beyond HOLD_FACTOR (1.6x) it is stored 'held' and
 * waits for a person; beyond REJECT_FACTOR (3x) it is stored 'rejected'. Otherwise 'accepted'. Held and
 * rejected rows never reach the board or the estimate.
 */

export { RAMP_DAYS, RAMP_START_WEIGHT, RELIABILITY_FLOOR, reporterFactor as reporterWeight };

/** One report per reporter per crop per market per day, and this many in a day in all. */
export const MAX_REPORTS_PER_DAY = 40;
/** A report may be about a price seen up to this many days ago, never in the future. */
export const MAX_REPORT_AGE_DAYS = 3;
/** Clock slack for a phone that is a minute ahead. */
const FUTURE_SLACK_MS = 5 * 60_000;
/** Bounds on a price per kg, in pesewas: below GHS 0.10 or above GHS 1,000 is a slip, not a price. */
export const MIN_PRICE_PER_KG = 10;
export const MAX_PRICE_PER_KG = 100_000;
export const REPORT_DATASET = 'reporter';

const DAY = 24 * 60 * 60 * 1000;

export const reporterKeyOf = (id: string) => `reporter:${id}`;

async function audit(entry: { reporterId?: string | null; observationId?: string | null; action: string; actor: string; note: string }): Promise<void> {
  await db.insert(priceReporterEvents).values({ reporterId: entry.reporterId ?? null, observationId: entry.observationId ?? null, action: entry.action, actor: entry.actor, note: entry.note });
}

// ── staff: appoint, pause, score ────────────────────────────────────────────

export async function addReporter(input: {
  phone: string;
  name: string;
  regionCode: string;
  kind: PriceReporterKind;
  authUserId?: string | null;
  reliability?: number;
  note: string;
  reviewer: string;
  now?: number;
}): Promise<PriceReporter> {
  getRegion(input.regionCode);
  const phone = normalizePhone(input.phone);
  if (!input.note.trim()) throw new DomainError('Say why in a few words', 'NOTE_REQUIRED');
  const clash = (await db.select().from(priceReporters).where(eq(priceReporters.phone, phone)))[0];
  if (clash) throw new DomainError('That phone number is already a reporter', 'REPORTER_EXISTS', 409);
  // No login id given: the web login that already holds this phone, so the person can also report from the web.
  const authUserId =
    input.authUserId?.trim() || (await db.select({ authUserId: accounts.authUserId }).from(accounts).where(eq(accounts.phone, phone)))[0]?.authUserId || null;
  if (authUserId && (await db.select({ id: priceReporters.id }).from(priceReporters).where(eq(priceReporters.authUserId, authUserId)))[0]) {
    throw new DomainError('That login is already a reporter', 'REPORTER_EXISTS', 409);
  }
  const row = (
    await db
      .insert(priceReporters)
      .values({
        phone,
        name: input.name.trim(),
        regionCode: input.regionCode,
        kind: input.kind,
        authUserId,
        rampStart: input.now ?? Date.now(),
        reliability: input.reliability ?? 0.5,
        addedBy: input.reviewer,
      })
      .returning()
  )[0]!;
  await audit({ reporterId: row.id, action: 'added', actor: input.reviewer, note: input.note.trim() });
  return row;
}

async function getReporter(id: string): Promise<PriceReporter> {
  const row = (await db.select().from(priceReporters).where(eq(priceReporters.id, id)))[0];
  if (!row) throw notFound('reporter');
  return row;
}

export async function setReporterStatus(id: string, status: 'active' | 'paused', by: { reviewer: string; note: string }): Promise<PriceReporter> {
  if (!by.note.trim()) throw new DomainError('Say why in a few words', 'NOTE_REQUIRED');
  await getReporter(id);
  const row = (await db.update(priceReporters).set({ status }).where(eq(priceReporters.id, id)).returning())[0]!;
  await audit({ reporterId: id, action: status === 'paused' ? 'paused' : 'resumed', actor: by.reviewer, note: by.note.trim() });
  publishLive({ topic: 'prices', audience: ['all'] }); // a paused reporter's weight left the board
  return row;
}

export async function setReporterReliability(id: string, reliability: number, by: { reviewer: string; note: string }): Promise<PriceReporter> {
  if (!by.note.trim()) throw new DomainError('Say why in a few words', 'NOTE_REQUIRED');
  if (!(reliability >= 0 && reliability <= 1)) throw new DomainError('Reliability is between 0 and 1', 'INVALID_RELIABILITY');
  const before = await getReporter(id);
  const row = (await db.update(priceReporters).set({ reliability }).where(eq(priceReporters.id, id)).returning())[0]!;
  await audit({ reporterId: id, action: 'reliability', actor: by.reviewer, note: `${before.reliability} to ${reliability}: ${by.note.trim()}` });
  publishLive({ topic: 'prices', audience: ['all'] });
  return row;
}

export async function listReporters(): Promise<Array<PriceReporter & { weight: number; reportsToday: number }>> {
  const now = Date.now();
  const rows = await db.select().from(priceReporters).orderBy(desc(priceReporters.createdAt));
  const startOfDay = Math.floor(now / DAY) * DAY;
  const out = [];
  for (const r of rows) {
    const today = await db
      .select({ id: priceObservations.id })
      .from(priceObservations)
      .where(and(eq(priceObservations.reporterKey, reporterKeyOf(r.id)), gte(priceObservations.createdAt, startOfDay)));
    out.push({ ...r, weight: reporterFactor(r, now), reportsToday: today.length });
  }
  return out;
}

export async function reporterEvents(id: string) {
  return db.select().from(priceReporterEvents).where(eq(priceReporterEvents.reporterId, id)).orderBy(desc(priceReporterEvents.createdAt));
}

export async function reporterForLogin(authUserId: string): Promise<PriceReporter | undefined> {
  return (await db.select().from(priceReporters).where(and(eq(priceReporters.authUserId, authUserId), eq(priceReporters.status, 'active'))))[0];
}

/** The active reporter behind a phone, for the USSD menu. */
export async function reporterByPhone(phone: string): Promise<PriceReporter | undefined> {
  let normalised: string;
  try {
    normalised = normalizePhone(phone);
  } catch {
    return undefined;
  }
  return (await db.select().from(priceReporters).where(and(eq(priceReporters.phone, normalised), eq(priceReporters.status, 'active'))))[0];
}

// ── a report arrives ────────────────────────────────────────────────────────

export interface ReportInput {
  commodityCode: string;
  regionCode: string;
  market: string;
  unitCode: string;
  /** Pesewas per unit. */
  price: number;
  observedAt?: number;
}

export interface ReportOutcome {
  status: PriceObservationStatus;
  reasonKey: string;
  id: string;
}

/** A crop's accepted evidence from the last 90 days, which the usual price is worked out from. */
async function usualEvidence(commodityId: string, now: number): Promise<PriceObservation[]> {
  return db
    .select()
    .from(priceObservations)
    .where(and(eq(priceObservations.commodityId, commodityId), eq(priceObservations.status, 'accepted'), gte(priceObservations.observedAt, now - 90 * DAY)));
}

/**
 * The usual price a report is set against: this region's own evidence when it has at least three rows, else
 * all of Ghana's. One rule for checking a report and for showing staff what it was checked against.
 */
function usualPrice(evidence: PriceObservation[], regionCode: string | null, now: number): number | null {
  const regional = regionCode ? evidence.filter((r) => r.regionCode === regionCode) : [];
  return (regional.length >= 3 ? baselineMedian(regional, now) : null) ?? baselineMedian(evidence, now);
}

export async function submitReport(reporter: PriceReporter, input: ReportInput, now = Date.now()): Promise<ReportOutcome> {
  if (reporter.status !== 'active') throw new DomainError('This reporter is paused', 'REPORTER_PAUSED', 403);
  const commodity = getCommodityByCode(input.commodityCode.toUpperCase());
  getRegion(input.regionCode);
  const unit = listUnits(commodity.id).find((u) => u.code === input.unitCode);
  if (!unit) throw new DomainError(`That unit is not used for ${input.commodityCode}`, 'UNKNOWN_UNIT');
  const market = normaliseMarket(input.market);
  if (market.length < 2 || market.length > 60) throw new DomainError('Give the market name', 'INVALID_MARKET');
  if (!Number.isFinite(input.price) || input.price <= 0) throw new DomainError('Enter a price above zero', 'INVALID_PRICE');
  const pricePerKg = Math.round(input.price / unit.kgPerUnit);
  if (pricePerKg < MIN_PRICE_PER_KG || pricePerKg > MAX_PRICE_PER_KG) {
    throw new DomainError('That price per kg is outside what we record. Check the amount and the unit.', 'INVALID_PRICE');
  }
  const observedAt = input.observedAt ?? now;
  if (!Number.isFinite(observedAt) || observedAt > now + FUTURE_SLACK_MS) throw new DomainError('A report cannot be about a time that has not come', 'INVALID_DATE');
  if (now - observedAt > MAX_REPORT_AGE_DAYS * DAY) throw new DomainError(`A report must be about the last ${MAX_REPORT_AGE_DAYS} days`, 'INVALID_DATE');

  const key = reporterKeyOf(reporter.id);
  const day = new Date(observedAt).toISOString().slice(0, 10);
  const refId = `report:${reporter.id}:${commodity.code}:${market.toLowerCase().replace(/\s+/g, '-')}:${day}`;
  const dup = (await db.select({ id: priceObservations.id }).from(priceObservations).where(and(eq(priceObservations.source, 'market'), eq(priceObservations.refId, refId))))[0];
  if (dup) throw new DomainError('You have already reported this crop in this market for that day', 'REPORT_DUPLICATE', 409);
  const today = await db
    .select({ id: priceObservations.id })
    .from(priceObservations)
    .where(and(eq(priceObservations.reporterKey, key), gte(priceObservations.createdAt, Math.floor(now / DAY) * DAY)));
  if (today.length >= MAX_REPORTS_PER_DAY) throw new DomainError(`Daily limit of ${MAX_REPORTS_PER_DAY} reports reached`, 'REPORT_LIMIT', 429);

  const baseline = usualPrice(await usualEvidence(commodity.id, now), input.regionCode, now);
  const verdict = outlierVerdict(pricePerKg, baseline);
  const status: PriceObservationStatus = verdict === 'reject' ? 'rejected' : verdict === 'hold' ? 'held' : 'accepted';

  const row = await recordPrice({
    commodityId: commodity.id,
    regionCode: input.regionCode,
    market,
    pricePerKg,
    source: 'market',
    dataset: REPORT_DATASET,
    refId,
    reporterKey: key,
    status,
    unitCode: unit.code,
    observedAt,
  });
  return { status, reasonKey: `price.report.reason.${status}`, id: row.id };
}

// ── staff: the held queue ───────────────────────────────────────────────────

export interface ReportForReview {
  id: string;
  status: PriceObservationStatus;
  commodityCode: string;
  regionCode: string | null;
  market: string | null;
  pricePerKg: number;
  unitCode: string | null;
  observedAt: number;
  createdAt: number;
  reporter: { id: string; name: string; kind: PriceReporterKind } | null;
  /** The 90-day usual price it was set against, and how many times that it is. */
  usualPerKg: number | null;
  ratio: number | null;
}

export async function listReports(opts: { status?: PriceObservationStatus; limit?: number } = {}): Promise<ReportForReview[]> {
  const status = opts.status ?? 'held';
  const rows = await db
    .select()
    .from(priceObservations)
    .where(and(like(priceObservations.reporterKey, 'reporter:%'), eq(priceObservations.status, status)))
    .orderBy(desc(priceObservations.createdAt))
    .limit(opts.limit ?? 200);
  const reporters = new Map((await db.select().from(priceReporters)).map((r) => [reporterKeyOf(r.id), r]));
  const now = Date.now();
  const evidenceByCrop = new Map<string, PriceObservation[]>();
  const out: ReportForReview[] = [];
  for (const r of rows) {
    if (!evidenceByCrop.has(r.commodityId)) evidenceByCrop.set(r.commodityId, await usualEvidence(r.commodityId, now));
    const usual = usualPrice(evidenceByCrop.get(r.commodityId)!, r.regionCode, now);
    const rep = reporters.get(r.reporterKey!);
    out.push({
      id: r.id,
      status: r.status,
      commodityCode: getCommodityById(r.commodityId).code,
      regionCode: r.regionCode,
      market: r.market,
      pricePerKg: r.pricePerKg,
      unitCode: r.unitCode,
      observedAt: r.observedAt,
      createdAt: r.createdAt,
      reporter: rep ? { id: rep.id, name: rep.name, kind: rep.kind } : null,
      usualPerKg: usual === null ? null : Math.round(usual),
      ratio: usual ? r.pricePerKg / usual : null,
    });
  }
  return out;
}

/** A person decides a held report: accepted, it counts from now on; rejected, it never does. The note is the record. */
export async function decideReport(id: string, to: 'accepted' | 'rejected', by: { reviewer: string; note: string }): Promise<PriceObservation> {
  if (!by.note.trim()) throw new DomainError('Say why in a few words', 'NOTE_REQUIRED');
  const row = (await db.select().from(priceObservations).where(eq(priceObservations.id, id)))[0];
  if (!row || !row.reporterKey?.startsWith('reporter:')) throw notFound('report');
  if (row.status !== 'held') throw new DomainError('Only a held report can be decided', 'NOT_HELD', 409);
  const updated = (
    await db
      .update(priceObservations)
      .set({ status: to })
      .where(and(eq(priceObservations.id, id), eq(priceObservations.status, 'held')))
      .returning()
  )[0];
  if (!updated) throw new DomainError('Someone decided this report first', 'NOT_HELD', 409);
  await audit({
    reporterId: row.reporterKey.slice('reporter:'.length),
    observationId: id,
    action: to === 'accepted' ? 'report_accepted' : 'report_rejected',
    actor: by.reviewer,
    note: by.note.trim(),
  });
  publishLive({ topic: 'prices', audience: ['all'], ref: { commodityId: updated.commodityId } });
  return updated;
}
