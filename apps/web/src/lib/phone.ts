/**
 * Ghana phone numbers, the way people write them. Everything that stores or
 * sends a number uses E.164 (+233XXXXXXXXX); everything a person reads uses
 * the local form with spaces (024 123 4567).
 */

import type { UiLanguage } from './i18n';

/**
 * Any common way of writing a Ghana number to E.164, or null.
 * Accepts +233…, 233…, 00233…, "+233 (0)24…", 0XXXXXXXXX and nine digits
 * without the leading 0. Spaces, hyphens, brackets and dots are ignored.
 */
export function normalizeGh(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.replace(/[\s\-(). ]/g, '');
  if (s.startsWith('+')) {
    s = s.slice(1);
    if (!s.startsWith('233')) return null;
  } else if (s.startsWith('00')) {
    s = s.slice(2);
    if (!s.startsWith('233')) return null;
  }
  if (!/^\d+$/.test(s)) return null;
  if (s.startsWith('233') && s.length >= 12) {
    let rest = s.slice(3);
    // "+233 (0)24 …": the trunk 0 written after the country code.
    if (rest.length === 10 && rest.startsWith('0')) rest = rest.slice(1);
    return /^[1-9]\d{8}$/.test(rest) ? `+233${rest}` : null;
  }
  if (/^0[1-9]\d{8}$/.test(s)) return `+233${s.slice(1)}`;
  if (/^[1-9]\d{8}$/.test(s)) return `+233${s}`;
  return null;
}

/** "+233241234567" (or any form normalizeGh accepts) as "024 123 4567". Unrecognised input comes back as given. */
export function formatMsisdn(e164: string | null | undefined): string {
  const n = normalizeGh(e164);
  if (!n) return e164 ?? '';
  const local = `0${n.slice(4)}`;
  return `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
}

/** The same number with the middle hidden: "024 *** 4567". For places other people can see. */
export function maskMsisdn(e164: string | null | undefined): string {
  const n = normalizeGh(e164);
  if (!n) return e164 ? '*** ****' : '';
  const local = `0${n.slice(4)}`;
  return `${local.slice(0, 3)} *** ${local.slice(6)}`;
}

/**
 * What is wrong with a typed number, in words, or null when it is a Ghana number.
 * Use it for a field's error line on blur and on submit. Pass useT() itself
 * (it needs `tn`, so "1 digit" and "9 digits" both read right):
 * `phoneProblem(value, useT())` or `phoneProblem(value, { t, tn })`.
 */
export function phoneProblem(raw: string, { t, tn }: Pick<UiLanguage, 't' | 'tn'>): string | null {
  if (normalizeGh(raw)) return null;
  const n = raw.replace(/\D/g, '').length;
  if (n === 0) return t('web.phone.empty', 'Enter a phone number, like 024 123 4567.');
  if (n !== 10)
    return tn('web.phone.digits', n, {
      one: 'That number has {count} digit. A Ghana number has 10, like 024 123 4567.',
      other: 'That number has {count} digits. A Ghana number has 10, like 024 123 4567.',
    });
  return t('web.phone.invalid', 'That is not a Ghana number. It should look like 024 123 4567.');
}
