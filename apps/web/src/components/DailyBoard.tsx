import { useQuery } from '@tanstack/react-query';
import { api, cropWord, ghs, intlLocale, shortDate } from '../api';
import { useT } from '../lib/i18n';
import { POLL } from '../poll';
import { cropAccent, CropMark } from './engrave';
import { RowIcon } from './list';

interface Reading {
  day: string;
  pricePerKg: number;
}
interface DailyCrop {
  commodityCode: string;
  commodityName: string;
  unit: { code: string; name: string; kgPerUnit: number } | null;
  latest: Reading | null;
  previous: Reading | null;
  /** A fraction: 0.032 is 3.2% up on `previous`. */
  change: number | null;
  series: Array<Reading & { count: number }>;
}
interface Daily {
  generatedAt: number;
  /** The simulation's made-up price moves. */
  simulated: boolean;
  crops: DailyCrop[];
}

/** The last month as one line. Decoration beside the figures, so hidden from screen readers. */
function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <span aria-hidden className="w-12" />;
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 64},${22 - ((v - low) / span) * 20}`).join(' ');
  return (
    <svg aria-hidden viewBox="0 0 64 24" className="h-4 w-12 shrink-0 text-[var(--label-secondary)]" preserveAspectRatio="none">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Prices day by day, read like a currency board: the latest figure and how far
 * it moved since the day before it. The arrow and sign carry the direction;
 * colour only repeats it. Quietly absent on a server without daily prices.
 */
export function DailyBoard({ regionCode, onPick }: { regionCode: string; onPick: (commodityCode: string) => void }) {
  const { t, code } = useT();
  const { data } = useQuery({
    queryKey: ['price-daily', regionCode],
    queryFn: () => api<Daily>(`/api/prices/daily${regionCode ? `?regionCode=${encodeURIComponent(regionCode)}` : ''}`),
    refetchInterval: POLL.slow,
    retry: 1,
  });
  const crops = (data?.crops ?? []).filter((c) => c.latest).sort((a, b) => Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0));
  if (!data || crops.length === 0) return null;
  // Days are plain dates; noon keeps them on the same date in every time zone.
  const day = (d: string) => shortDate(new Date(`${d}T12:00:00Z`).getTime(), code);

  return (
    <section className="mb-8" aria-labelledby="daily-title">
      <h2 id="daily-title" className="mb-1 text-title2 text-[var(--label)]">
        {t('web.prices.dailyTitle', 'Day by day')}
      </h2>
      <p className="mb-2 text-footnote text-[var(--label-secondary)]">
        {data.simulated
          ? t('web.prices.dailySimulated', 'Simulation: these prices are made up, to show how the board moves.')
          : t('web.prices.dailyNote', 'Each price shows the day it was recorded. Change is since the day before it that has one.')}
      </p>
      <ul className="certificate overflow-hidden">
        {crops.map((c) => {
          const kg = c.unit?.kgPerUnit ?? 1;
          const change = c.change ?? 0;
          const move = c.change === null || !c.previous ? null : change > 0.0005 ? 'up' : change < -0.0005 ? 'down' : 'flat';
          const pct = Math.abs(change * 100).toLocaleString(intlLocale(code), { maximumFractionDigits: 1 });
          const accent = cropAccent(c.commodityCode);
          return (
            <li key={c.commodityCode} className="border-t border-[var(--separator)] first:border-t-0">
              <button
                type="button"
                onClick={() => onPick(c.commodityCode)}
                className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--fill)]"
              >
                <RowIcon wash={accent.wash} ink={accent.ink}>
                  <CropMark code={c.commodityCode} />
                </RowIcon>
                <span className="min-w-0 flex-1">
                  <span className="block text-body font-semibold text-[var(--label)] first-letter:uppercase">{cropWord(c.commodityName, code)}</span>
                  <span className="block text-footnote text-[var(--label-secondary)]">
                    {t('web.prices.dailyPer', 'per {unit}', { unit: c.unit?.name ?? 'kg' })} · {day(c.latest!.day)}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end">
                  <span className="serial block text-body font-semibold text-[var(--label)]">{ghs(Math.round(c.latest!.pricePerKg * kg))}</span>
                  <span className="flex items-center gap-2">
                  <Spark values={c.series.map((p) => p.pricePerKg)} />
                  {move && (
                    <span
                      className={`serial block text-footnote font-semibold ${
                        move === 'up' ? 'text-[var(--tint-strong)]' : move === 'down' ? 'text-[var(--red)]' : 'text-[var(--label-secondary)]'
                      }`}
                    >
                      <span aria-hidden>{move === 'up' ? '▲ +' : move === 'down' ? '▼ −' : '▬ '}</span>
                      <span className="sr-only">
                        {move === 'up' ? t('web.prices.dailyUp', 'up') : move === 'down' ? t('web.prices.dailyDown', 'down') : t('web.prices.dailyFlat', 'no change')}{' '}
                      </span>
                      {pct}%<span className="sr-only"> {t('web.prices.dailySince', 'since {date}', { date: day(c.previous!.day) })}</span>
                    </span>
                  )}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
