import { z } from 'zod';
import { parseListingDraft, type ListingDraft } from './voiceParse';

/**
 * How often does a spoken listing come out right? Each case is a recording (or a typed sentence)
 * with what the speaker meant; the same steps a call takes are run on it, and each field is scored
 * on its own, because a right crop with a wrong price is still a wrong listing.
 */
export const voiceCase = z.object({
  /** A WAV recording, relative to the cases file. Leave out to test a typed `transcript`. */
  file: z.string().optional(),
  transcript: z.string().optional(),
  locale: z.string().default('en'),
  expect: z.object({
    crop: z.string().optional(),
    unit: z.string().optional(),
    quantity: z.number().optional(),
    /** Cedis per unit. */
    price: z.number().optional(),
  }),
});
export type VoiceCase = z.infer<typeof voiceCase>;

export const VOICE_FIELDS = ['crop', 'unit', 'quantity', 'price'] as const;
export type VoiceField = (typeof VOICE_FIELDS)[number];

const heardValue: Record<VoiceField, (d: ListingDraft) => string | number | undefined> = {
  crop: (d) => d.commodityCode,
  unit: (d) => d.unitCode,
  quantity: (d) => d.unitQty,
  price: (d) => (typeof d.pricePerUnit === 'number' ? d.pricePerUnit / 100 : undefined),
};

export interface VoiceResult {
  case: VoiceCase;
  /** What speech recognition wrote, and its English; empty when the recording could not be heard. */
  transcript: string;
  english: string;
  error: string | null;
  /** Only the fields the case expects. */
  fields: Partial<Record<VoiceField, boolean>>;
  wrong: string[];
}

export function scoreVoiceCase(c: VoiceCase, heard: { transcript: string; english: string; error?: string }): VoiceResult {
  const draft = parseListingDraft(heard.english);
  const fields: VoiceResult['fields'] = {};
  const wrong: string[] = [];
  for (const field of VOICE_FIELDS) {
    const meant = c.expect[field];
    if (meant === undefined) continue;
    const got = heardValue[field](draft);
    fields[field] = got === meant;
    if (got !== meant) wrong.push(`${field}: meant ${meant}, got ${got ?? 'nothing'}`);
  }
  return { case: c, transcript: heard.transcript, english: heard.english, error: heard.error ?? null, fields, wrong };
}

/** Right answers out of tries for each field, and for whole listings, per language. */
export function voiceSummary(results: VoiceResult[]) {
  const locales = [...new Set(results.map((r) => r.case.locale))].sort();
  return locales.map((locale) => {
    const mine = results.filter((r) => r.case.locale === locale);
    const tally = (field: VoiceField) => {
      const tried = mine.filter((r) => r.fields[field] !== undefined);
      return { right: tried.filter((r) => r.fields[field]).length, of: tried.length };
    };
    return {
      locale,
      cases: mine.length,
      notHeard: mine.filter((r) => r.error !== null).length,
      allRight: mine.filter((r) => r.error === null && r.wrong.length === 0).length,
      crop: tally('crop'),
      unit: tally('unit'),
      quantity: tally('quantity'),
      price: tally('price'),
    };
  });
}
