import type { Verification } from '../api';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';

/**
 * What F2M has checked about a person, in two words and a mark. The server's `meaning` says in
 * plain words what the checks are and what they do NOT guarantee: it rides along as the
 * tooltip and the accessible description, so the badge never reads as a promise of quality.
 *
 * - verified: a filled check on the tint wash.
 * - partly:   the same mark, outlined.
 * - unverified (or nothing sent): no badge at all. Not having one is not a mark against anyone.
 */
export function VerificationBadge({ verification, className = '' }: { verification: Verification | null | undefined; className?: string }) {
  const { t } = useT();
  if (!verification || verification.level === 'unverified') return null;
  const verified = verification.level === 'verified';
  const label = verified ? t('web.verify.verified', 'Verified') : t('web.verify.partly', 'Partly verified');
  return (
    <span
      title={verification.meaning}
      aria-label={`${label}. ${verification.meaning}`}
      className={`inline-flex min-h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-footnote font-semibold ${
        verified
          ? 'bg-[var(--tint-wash)] text-[var(--tint-strong)]'
          : 'border border-[var(--tint-strong)] text-[var(--tint-strong)]'
      } ${className}`}
    >
      <Glyph name="check" strokeWidth={2.25} className="h-3.5 w-3.5" aria-hidden />
      {label}
    </span>
  );
}
