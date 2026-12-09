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
 * - unverified: no badge, except where `showUnverified` is set. A buyer weighing a listing is
 *   told plainly that nobody has checked the seller (neutral, with no mark or warning colour).
 * - nothing sent: no badge, since nothing is known either way.
 */
export function VerificationBadge({
  verification,
  showUnverified = false,
  className = '',
}: {
  verification: Verification | null | undefined;
  showUnverified?: boolean;
  className?: string;
}) {
  const { t } = useT();
  if (!verification || (verification.level === 'unverified' && !showUnverified)) return null;
  const { level } = verification;
  const label =
    level === 'verified'
      ? t('web.verify.verified', 'Verified')
      : level === 'partly'
        ? t('web.verify.partly', 'Partly verified')
        : t('web.verify.notYet', 'Not yet verified');
  return (
    <span
      title={verification.meaning}
      aria-label={`${label}. ${verification.meaning}`}
      className={`inline-flex min-h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-footnote font-semibold ${
        level === 'verified'
          ? 'bg-[var(--tint-wash)] text-[var(--tint-strong)]'
          : level === 'partly'
            ? 'border border-[var(--tint-strong)] text-[var(--tint-strong)]'
            : 'bg-[var(--fill)] text-[var(--label-secondary-strong)]'
      } ${className}`}
    >
      {level !== 'unverified' && <Glyph name="check" strokeWidth={2.25} className="h-3.5 w-3.5" aria-hidden />}
      {label}
    </span>
  );
}
