import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';

export interface PriceCheck {
  verdict: 'very_low' | 'low' | 'fair' | 'high' | 'very_high' | 'unknown';
  message: string;
  trendText: string;
  ageDays: number | null;
  estimate: { confidence: 'high' | 'medium' | 'low' | 'reference'; count: number } | null;
  /** What the market has been paying, in pesewas: per kg, and per unit when a unit was asked about. */
  suggested?: {
    perKg: { low: number; mid: number; high: number };
    perUnit: { low: number; mid: number; high: number } | null;
  } | null;
}

/** Wait for typing to pause, so every keystroke is not a request. */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export interface PriceCheckArgs {
  commodityCode: string;
  unitCode?: string | null;
  regionCode?: string | null;
  /** Pesewas, per `unitCode` when one is given, else per kg. Null asks only what the crop has been fetching. */
  price: number | null;
  side: 'sell' | 'buy';
}

/**
 * The price check behind PriceHint, for a form that also needs the market's
 * reference (a review before a large request). Two calls with the same
 * arguments share one request.
 */
export function usePriceCheck({ commodityCode, unitCode, regionCode, price, side }: PriceCheckArgs): PriceCheck | undefined {
  const { code } = useT();
  const settled = useDebounced(price, 450);
  const { data } = useQuery({
    queryKey: ['price-check', commodityCode, unitCode ?? '', regionCode ?? '', settled ?? 0, side, code],
    queryFn: () => {
      const q = new URLSearchParams({ commodity: commodityCode, side, locale: code });
      if (unitCode) q.set('unit', unitCode);
      if (regionCode) q.set('regionCode', regionCode);
      if (settled && settled > 0) q.set('price', String(Math.round(settled)));
      return api<PriceCheck>(`/api/prices/check?${q}`);
    },
    enabled: Boolean(commodityCode),
    staleTime: 30_000,
    refetchInterval: 60_000, // the market moves while the form is open
    retry: false,
    // Keep the last line while a new price is checked, but never carry one crop's line to another.
    placeholderData: (prev, prevQuery) =>
      prevQuery?.queryKey[1] === commodityCode && prevQuery?.queryKey[2] === (unitCode ?? '') ? prev : undefined,
  });
  return data;
}

/**
 * "Is this a sensible price?" under a price box (D-053). The wording comes from
 * the server so the web, USSD and calls say the same thing. It advises; it
 * never blocks: the person decides.
 *
 * `price` is pesewas, per `unitCode` when one is given, else per kg. Pass null
 * to just show what the crop has been fetching.
 */
export function PriceHint(props: PriceCheckArgs) {
  const { t } = useT();
  const data = usePriceCheck(props);

  if (!data || (data.verdict === 'unknown' && !data.message)) return null;

  // Tone is a second channel; the sentence and the mark carry the meaning on
  // their own. The words are --label on the hue's wash (red paragraphs are hard
  // to read in sun); only the round mark takes the hue.
  const tone =
    data.verdict === 'fair'
      ? { wash: 'bg-[var(--green-wash)]', mark: 'bg-[var(--green)]', glyph: 'check' as const }
      : data.verdict === 'unknown'
        ? { wash: 'bg-[var(--fill)]', mark: 'bg-[var(--label-secondary-strong)]', glyph: 'info' as const }
        : data.verdict.startsWith('very')
          ? { wash: 'bg-[var(--red-wash)]', mark: 'bg-[var(--red)]', glyph: 'alert' as const }
          : { wash: 'bg-[var(--orange-wash)]', mark: 'bg-[var(--orange)]', glyph: 'alert' as const };

  const text = `${data.message}${data.trendText ? ` ${data.trendText}.` : ''}${
    data.estimate?.confidence === 'reference' || data.estimate?.confidence === 'low' ? ` ${t('web.prices.hintThin', 'Based on very little recent data.')}` : ''
  }`;

  return (
    <p role="status" aria-live="polite" className={`mt-2 flex items-start gap-2.5 rounded-notice px-3 py-2.5 text-footnote text-[var(--label)] ${tone.wash}`}>
      <span aria-hidden="true" className={`mt-px inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[var(--on-hue)] ${tone.mark}`}>
        {tone.glyph === 'check' ? (
          <Glyph name="check" strokeWidth={2.75} className="h-2.5 w-2.5" />
        ) : (
          <span className="text-[12px] font-bold leading-none">{tone.glyph === 'info' ? 'i' : '!'}</span>
        )}
      </span>
      <span>{withFigures(text)}</span>
    </p>
  );
}

/** Money, weights and percentages in the server's sentence set as tabular figures (.serial). */
function withFigures(text: string): ReactNode[] {
  const parts = text.split(/(GHS\s?[\d,]+(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?(?:kg|%))/g);
  return parts.map((p, i) => (i % 2 === 1 ? <span key={i} className="serial">{p}</span> : p));
}
