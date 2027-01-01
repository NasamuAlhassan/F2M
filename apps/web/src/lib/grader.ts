/**
 * Who gave a grade, as the screens say it. A real model is named, with when it read the photos;
 * the stand-in's band comes from the photo bytes, not from looking at them, so it is never called
 * AI; an inspector is an inspector. The server sends this (`grader`); an older server sends only
 * the provider, read here the same way.
 */
export type GraderKind = 'ai' | 'standin' | 'inspector';

export interface Grader {
  kind: GraderKind;
  model: string | null;
  /** When the model read the photos (the first reading's time when reused). */
  readAt: number | null;
  /** The reading was reused from an earlier grade of the same photos. */
  reused: boolean;
  /** The photos the model read. */
  photoIds: string[];
}

export type PublicGrader = Pick<Grader, 'kind' | 'model' | 'readAt'>;

/** A grading on the order page; null while no grade was given. */
export function gradingGrader(g: {
  provider: string;
  model: string | null;
  gradeBand: string | null;
  createdAt: number;
  grader?: Grader | null;
}): Grader | null {
  if (g.grader !== undefined) return g.grader;
  if (g.gradeBand === null) return null;
  if (g.provider === 'inspector') return { kind: 'inspector', model: null, readAt: null, reused: false, photoIds: [] };
  if (g.provider === 'hf') return { kind: 'ai', model: g.model, readAt: g.createdAt, reused: false, photoIds: [] };
  return { kind: 'standin', model: null, readAt: null, reused: false, photoIds: [] };
}

/**
 * The public record's grade. An older server sends no grader: an inspector is told apart by the
 * page (`byInspector`), and a grade is a model's only when a model is named (the stand-in names none).
 */
export function certificationGrader(
  c: { model: string | null; gradedAt: number; confidence?: number | null; grader?: PublicGrader | null } | null,
  byInspector: boolean,
): PublicGrader | null {
  if (!c) return null;
  if (c.grader !== undefined && c.grader !== null) return c.grader;
  if (byInspector) return { kind: 'inspector', model: null, readAt: null };
  return c.model ? { kind: 'ai', model: c.model, readAt: c.gradedAt } : { kind: 'standin', model: null, readAt: null };
}

/** How many of the order's photos a model read; null when that is not known or no model read them. */
export function photosReadCount(grader: Grader, photoIds: string[]): { read: number; total: number } | null {
  if (grader.kind !== 'ai' || grader.photoIds.length === 0) return null;
  const read = grader.photoIds.filter((id) => photoIds.includes(id)).length;
  return { read, total: Math.max(photoIds.length, read) };
}
