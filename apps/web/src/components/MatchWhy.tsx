import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, intlLocale, type MatchRow } from '../api';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';
import { Bar } from './ui';

/** Why a lot was matched (GET …/offers/:id/why, the feed's `why`). F2M's fixed rules, not a model. */
export interface MatchWhyData {
  factors: { distance: number; quantity: number; grade: number; timing: number; record: number };
  weights: { distance: number; quantity: number; grade: number; timing: number; record: number };
  distanceKm: number;
  price: { askingPerKg: number | null; maxPerKg: number | null; gapPct: number | null; within: boolean };
}

/** A request's match row carries the factors but not the prices (its gap sentences say those). */
export function whyFromBreakdown(b: MatchRow['breakdown']): MatchWhyData {
  return {
    factors: { distance: b.distance, quantity: b.quantityFit, grade: b.qualityBand, timing: b.windowFit, record: b.farmerHistory },
    weights: { distance: 0, quantity: 0, grade: 0, timing: 0, record: 0 },
    distanceKm: b.distanceKm,
    price: { askingPerKg: null, maxPerKg: null, gapPct: null, within: false },
  };
}

const iconCls = 'h-4 w-4 shrink-0';

/**
 * The five factors the match engine scores, as small icon bars, and where the asking price sits
 * against the buyer's. Captioned "F2M matching rules": it is arithmetic, never called AI, and it
 * states numbers without saying a match is good or bad.
 */
export function MatchWhyCard({ why, showPrice = true, className = '' }: { why: MatchWhyData; showPrice?: boolean; className?: string }) {
  const { t, code } = useT();
  const pct = (v: number) => t('web.why.pct', '{pct}%', { pct: Math.round(Math.max(0, Math.min(1, v)) * 100) });
  const { factors: f, price } = why;
  const gap = price.gapPct !== null ? Math.max(1, Math.round(price.gapPct)) : null;
  return (
    <section className={className} aria-label={t('web.why.caption', 'F2M matching rules')}>
      <p className="mb-1.5 flex items-center gap-1.5 text-footnote font-semibold text-[var(--label-secondary)]">
        <Glyph name="ruler" strokeWidth={2} className="h-4 w-4 text-[var(--tint)]" />
        {t('web.why.caption', 'F2M matching rules')}
      </p>
      <div className="grid gap-1.5">
        <Bar
          icon={<Glyph name="pin" className={iconCls} />}
          label={t('web.demand.barDistance', 'Nearby')}
          value={f.distance}
          note={t('web.why.km', '{km} km', { km: Math.round(why.distanceKm).toLocaleString(intlLocale(code)) })}
        />
        <Bar icon={<Glyph name="scale" className={iconCls} />} label={t('web.demand.barQuantity', 'Amount fit')} value={f.quantity} note={pct(f.quantity)} />
        <Bar icon={<Glyph name="grade" className={iconCls} />} label={t('web.why.grade', 'Grade')} value={f.grade} note={pct(f.grade)} />
        <Bar icon={<Glyph name="calendar" className={iconCls} />} label={t('web.why.timing', 'On time')} value={f.timing} note={pct(f.timing)} />
        <Bar icon={<Glyph name="star" className={iconCls} />} label={t('web.demand.barHistory', 'Track record')} value={f.record} note={pct(f.record)} />
        {showPrice && (
          <div className="flex items-center gap-3 text-footnote">
            <span className="flex w-28 shrink-0 items-center gap-1.5 text-[var(--label-secondary)]">
              <Glyph name="tag" className={iconCls} />
              {t('web.why.price', 'Price')}
            </span>
            {gap !== null ? (
              <span className="stamp inline-flex min-h-6 items-center bg-[var(--orange-wash)] px-2 py-0.5 text-[var(--label)]">
                {t('web.why.priceOver', '{pct}% over the buyer’s price', { pct: gap })}
              </span>
            ) : price.within ? (
              <span className="stamp inline-flex min-h-6 items-center gap-1 bg-[var(--green-wash)] px-2 py-0.5 text-[var(--label)]">
                <Glyph name="check" strokeWidth={2} className="h-3.5 w-3.5 text-[var(--green)]" />
                {t('web.why.priceWithin', 'Within the buyer’s price')}
              </span>
            ) : (
              <span className="text-[var(--label-secondary)]">{t('web.why.priceUnknown', 'No asking price')}</span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** The card for one offer thread, loaded when opened. Nothing shows for a thread no request matched. */
export function OfferWhy({ offerId, party }: { offerId: string; party: 'buyer' | 'farmer' }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const path = party === 'buyer' ? `/api/offers/${offerId}/why` : `/api/farmer/offers/${offerId}/why`;
  const { data, isError } = useQuery({
    queryKey: ['offer-why', offerId],
    queryFn: () => api<{ why: MatchWhyData | null }>(path),
    enabled: open,
    staleTime: 60_000,
  });
  if (open && data && data.why === null) return null;
  return (
    <details className="group mt-3" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-subhead text-[var(--tint)] transition-opacity active:opacity-50 [&::-webkit-details-marker]:hidden">
        <Glyph name="ruler" strokeWidth={2} className="h-4 w-4" />
        {t('web.why.toggle', 'Why this match')}
        <Glyph name="chevronRight" strokeWidth={2} className="h-3 w-3 transition-transform group-open:rotate-90" />
      </summary>
      {data?.why ? (
        <MatchWhyCard why={data.why} className="mt-1" />
      ) : (
        <p role="status" className="py-2 text-footnote text-[var(--label-secondary)]">
          {isError ? t('web.why.failed', 'Could not load this. Try again later.') : t('web.common.loading', 'Loading')}
        </p>
      )}
    </details>
  );
}
