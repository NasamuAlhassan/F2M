import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client';
import { buyers, drivers, farmers, verifications, VERIFICATION_CHECKS, VERIFICATION_LEVELS } from '../db/schema';
import { DomainError, notFound } from './errors';

export type SubjectKind = 'farmer' | 'buyer' | 'driver';
export type VerificationLevel = (typeof VERIFICATION_LEVELS)[number];
export type VerificationCheck = (typeof VERIFICATION_CHECKS)[number];
export { VERIFICATION_CHECKS, VERIFICATION_LEVELS };

export interface Standing {
  level: VerificationLevel;
  /** What F2M checked: some of phone, identity, momo_name, location, references. */
  checks: VerificationCheck[];
  /** What the status means, and what it does not guarantee (the concept doc asks for both). */
  meaning: string;
  at: number | null;
}

/** Plain-words meaning of each level. Shown beside the badge. */
const MEANING: Record<VerificationLevel, string> = {
  unverified: 'F2M has not checked this person yet. Treat them as you would any new contact.',
  partly: 'F2M has checked some details, such as the phone number. It does not mean every detail is confirmed.',
  verified:
    'F2M staff checked this person’s identity and mobile-money name. It does not guarantee the quality of produce or that a deal will go through.',
};

function toStanding(row: { level: VerificationLevel; checks: string; createdAt: number } | undefined): Standing {
  const level = row?.level ?? 'unverified';
  let checks: VerificationCheck[] = [];
  try {
    checks = row ? (JSON.parse(row.checks) as VerificationCheck[]) : [];
  } catch {
    checks = [];
  }
  return { level, checks, meaning: MEANING[level], at: row?.createdAt ?? null };
}

/** The current standing of each person, by id (people with no record are unverified). */
export async function verificationMap(kind: SubjectKind, ids: string[]): Promise<Map<string, Standing>> {
  const out = new Map<string, Standing>();
  const unique = [...new Set(ids)];
  if (unique.length > 0) {
    const rows = await db
      .select()
      .from(verifications)
      .where(and(eq(verifications.subjectKind, kind), inArray(verifications.subjectId, unique)))
      .orderBy(desc(verifications.createdAt));
    for (const r of rows) if (!out.has(r.subjectId)) out.set(r.subjectId, toStanding(r));
  }
  for (const id of unique) if (!out.has(id)) out.set(id, toStanding(undefined));
  return out;
}

export async function verificationOf(kind: SubjectKind, id: string): Promise<Standing> {
  return (await verificationMap(kind, [id])).get(id)!;
}

async function subjectExists(kind: SubjectKind, id: string): Promise<boolean> {
  const table = kind === 'farmer' ? farmers : kind === 'buyer' ? buyers : drivers;
  return (await db.select({ id: table.id }).from(table).where(eq(table.id, id))).length > 0;
}

/** A reviewer sets a person's standing. Appends; nothing is overwritten. */
export async function setVerification(input: {
  kind: SubjectKind;
  id: string;
  level: VerificationLevel;
  checks: VerificationCheck[];
  note?: string;
  reviewer: string;
}): Promise<Standing> {
  if (!(await subjectExists(input.kind, input.id))) throw notFound(input.kind);
  const checks = [...new Set(input.checks)].filter((c) => (VERIFICATION_CHECKS as readonly string[]).includes(c));
  if (input.level === 'verified' && !(checks.includes('identity') && checks.includes('momo_name'))) {
    throw new DomainError('Verified needs the identity and the mobile-money name both checked', 'VALIDATION', 400);
  }
  if (input.level !== 'unverified' && checks.length === 0) {
    throw new DomainError('Say what was checked', 'VALIDATION', 400);
  }
  const row = (
    await db
      .insert(verifications)
      .values({ subjectKind: input.kind, subjectId: input.id, level: input.level, checks: JSON.stringify(checks), note: input.note ?? null, reviewedBy: input.reviewer })
      .returning()
  )[0]!;
  return toStanding(row);
}

/** For the reviewer: people of one kind, with their standing, newest first. */
export async function listPeopleForReview(kind: SubjectKind, opts: { q?: string; level?: VerificationLevel; limit?: number } = {}) {
  const table = kind === 'farmer' ? farmers : kind === 'buyer' ? buyers : drivers;
  const all = (await db.select().from(table).orderBy(desc(table.createdAt))) as Array<{ id: string; name: string; phone: string | null; createdAt: number }>;
  const q = opts.q?.trim().toLowerCase();
  // A number typed any way (024 412 3456, 233244123456, +233…) matches the stored +233 form:
  // compare the digits after the country code or the leading 0.
  const digits = q && /^[\d\s+()-]+$/.test(q) ? q.replace(/\D/g, '').replace(/^(233|0)/, '') : null;
  const present = all.filter((p) => !p.phone?.startsWith('deleted:'));
  const filtered = q
    ? present.filter((p) => (digits ? (p.phone ?? '').replace(/\D/g, '').includes(digits) : p.name.toLowerCase().includes(q)))
    : present;
  const limit = opts.limit ?? 50;
  // Without a standing filter only the page shown needs its standing looked up.
  const wanted = opts.level ? filtered : filtered.slice(0, limit);
  const standing = await verificationMap(kind, wanted.map((p) => p.id));
  return wanted
    .map((p) => ({ id: p.id, name: p.name, phone: p.phone, createdAt: p.createdAt, verification: standing.get(p.id)! }))
    .filter((p) => !opts.level || p.verification.level === opts.level)
    .slice(0, limit);
}
