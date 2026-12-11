import { t, type I18nText } from '@ftm/core';
import type { UssdCtx } from '../machine';

export const PAGE_SIZE = 6;

/** A basic phone shows at most 182 characters on one USSD screen; past that the network cuts it off, choices and all. */
export const SCREEN_LIMIT = 182;

/** The `optional` lines, in order, that still fit on one screen beside the `fixed` ones; the rest are left off. */
export function linesThatFit(locale: string, fixed: I18nText[], optional: I18nText[]): I18nText[] {
  const size = (line: I18nText) => [...t(locale, line.key, line.params)].length + 1; // with its newline
  let room = SCREEN_LIMIT + 1 - fixed.reduce((sum, line) => sum + size(line), 0);
  const kept: I18nText[] = [];
  for (const line of optional) {
    if (size(line) > room) break;
    room -= size(line);
    kept.push(line);
  }
  return kept;
}

/** Words someone else wrote (a grader's note), cut short so they cannot push the choices off the screen. */
export function clip(text: string, max: number): string {
  const chars = [...text.trim()];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 3).join('').trimEnd()}...`;
}

/** A person's, buyer's or group's name on a screen: names run to 60 letters, and a screen holds 182. */
export const shortName = (name: string) => clip(name, 24);

/** One page of a list, numbered from 1. A page past the end (the list shrank since) shows the last one. */
export function paginate<T>(items: T[], page: number, size = PAGE_SIZE): { pageItems: T[]; hasMore: boolean; start: number; page: number } {
  const last = Math.max(0, Math.ceil(items.length / size) - 1);
  const p = Math.min(Math.max(0, page), last);
  const start = p * size;
  return { pageItems: items.slice(start, start + size), hasMore: start + size < items.length, start, page: p };
}

/**
 * The keys every paged list shares: 9 turns to the next page, 0 to the one before, and 0 on the
 * first page leaves the list. Null when the input is neither, for the screen to read as a choice.
 */
export function pageKeys(input: string, ctx: UssdCtx, pageKey: string, hasMore: boolean): 'turned' | 'leave' | null {
  const page = (ctx.data[pageKey] as number | undefined) ?? 0;
  if (input === '9' && hasMore) {
    ctx.data[pageKey] = page + 1;
    return 'turned';
  }
  if (input !== '0') return null;
  if (page > 0) {
    ctx.data[pageKey] = page - 1;
    return 'turned';
  }
  return 'leave';
}

/** Numbered list lines + optional More/Back footer. */
export function listLines(labels: string[], opts: { hasMore: boolean; back?: boolean }): I18nText[] {
  const lines: I18nText[] = labels.map((label, i) => ({ key: 'ussd.listItem', params: { n: i + 1, label } }));
  if (opts.hasMore) lines.push({ key: 'ussd.common.more' });
  if (opts.back !== false) lines.push({ key: 'ussd.common.back' });
  return lines;
}

export function invalid(): { error: I18nText } {
  return { error: { key: 'ussd.common.invalid' } };
}

/** Parse a 1-based list selection against the current page; returns the absolute index. */
export function parseSelection(input: string, pageItemCount: number, start: number): number | null {
  if (!/^\d{1,2}$/.test(input)) return null;
  const n = Number(input);
  if (n < 1 || n > pageItemCount) return null;
  return start + n - 1;
}

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A number as a farmer types it, before it is read: spaces around and between digit groups
 * ("1 000") go, a comma before three digits is a thousands mark ("1,000"), and a comma before one
 * or two is a decimal comma ("2,5"). Null for anything else, hex and "1e3" included.
 */
function plainNumber(input: string, decimals: number): string | null {
  const text = input.trim().replace(/(?<=\d) (?=\d)/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) return checked(text.replace(/,/g, ''), decimals);
  if (/^\d+,\d{1,2}$/.test(text)) return checked(text.replace(',', '.'), decimals);
  return checked(text, decimals);
}

function checked(text: string, decimals: number): string | null {
  const pattern = decimals > 0 ? new RegExp(`^\\d{1,9}(\\.\\d{1,${decimals}})?$`) : /^\d{1,9}$/;
  return pattern.test(text) ? text : null;
}

/** A count typed on the keypad: "20", "1,000", "1 000"; with `whole: false` also "2.5" or "2,5". Null if it is not one. */
export function parseCount(input: string, opts: { whole: boolean }): number | null {
  const text = plainNumber(input, opts.whole ? 0 : 2);
  return text === null ? null : Number(text);
}

/**
 * Pesewas from an amount typed in cedis, zero included: "2000", "2,000", "2 000", "2000.50",
 * "2,5" (a decimal comma), "GHS 20", "GH₵20", "20 cedis". Null if it is not an amount.
 */
export function parseGhsAmount(input: string): number | null {
  const bare = input
    .trim()
    .replace(/^(gh\s*[s₵¢c]|[₵¢])\.?\s*/i, '')
    .replace(/\s*(ghs|gh₵|cedis?)\.?$/i, '');
  const text = plainNumber(bare, 2);
  return text === null ? null : Math.round(Number(text) * 100);
}

/** A price above nothing, in pesewas; null for zero or for anything that is not an amount. */
export function parseGhs(input: string): number | null {
  const pesewas = parseGhsAmount(input);
  return pesewas !== null && pesewas > 0 ? pesewas : null;
}
