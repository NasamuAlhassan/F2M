import { ghs } from '../api';
import { useT } from '../lib/i18n';
import { usePublicConfig } from './publicConfig';

/**
 * F2M's service fee, said before the buyer commits: bid and offer screens price the goods only,
 * and the charge is goods plus fee. Renders nothing while the fee is off (0, the default), still
 * loading, or the total is not known yet. Rounds as the server does (platformFeeFor); several
 * orders round one by one, so `about` softens the figure there. Buyer-side screens only: the
 * farmer keeps the full price and is never charged.
 */
export function FeeNote({ total, about = false, className = '' }: { total: number | null; about?: boolean; className?: string }) {
  const { t, code } = useT();
  const percent = usePublicConfig()?.platformFeePercent ?? 0;
  if (!(percent > 0) || total === null || total <= 0) return null;
  const fee = Math.round((total * percent) / 100);
  const values = { percent, fee: ghs(fee, code), pay: ghs(total + fee, code) };
  return (
    <p className={`text-footnote text-[var(--label-secondary-strong)] ${className}`}>
      {about
        ? t('web.fee.noteAbout', 'Plus F2M’s service fee of {percent}% (about {fee}), so you pay about {pay}.', values)
        : t('web.fee.note', 'Plus F2M’s service fee of {percent}% ({fee}), so you pay {pay}.', values)}
    </p>
  );
}
