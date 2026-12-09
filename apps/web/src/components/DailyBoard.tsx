import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api, cropWord, ghs, intlLocale, shortDate, type BoardCrop, type BoardLine, type PriceBoard } from '../api';
import { useT } from '../lib/i18n';
import { POLL } from '../poll';
import { cropAccent, CropMark } from './engrave';
import { cedis } from './LotBidForm';
import { RowIcon } from './list';

/**
 * The daily price board (docs/plans/intelligence.md, section 4; wording rules in
 * docs/research/ux-intelligence.md). A crop shows one price only when enough different
 * people reported it. With fewer it shows a range and says so; with none it says "no recent
 * reports" and never an old number as today's. Prices from published sources and F2M's own
 * estimate sit on their own lines, labelled, and never set the headline or the arrow.
 * Arrow, sign and words carry the direction; colour is not used for it.
 */

/** The last two weeks of confirmed days as one line. The sentence is the accessible text. */
function Spark({ crop }: { crop: BoardCrop }) {
  const values = crop.series.flatMap((p) => (p.pricePerKg === null ? [] : [p.pricePerKg]));
  if (values.length < 2) return <span aria-hidden className="w-12" />;
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 64},${22 - ((v - low) / span) * 20}`).join(' ');
  return (
    <svg role="img" aria-label={crop.sparklineSentence} viewBox="0 0 64 24" className="h-4 w-12 shrink-0 text-[var(--label-secondary)]" preserveAspectRatio="none">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const rank = (c: BoardCrop): number => (c.status === 'confirmed' ? 0 : c.status === 'thin' ? 1 : c.status === 'stale' ? 2 : 3);
const hasExtra = (c: BoardCrop): boolean => c.lines.official !== null || c.lines.estimate !== null || c.nearest !== null;

export function DailyBoard({ regionCode, onPick }: { regionCode: string; onPick: (commodityCode: string) => void }) {
  const { t, tn, code } = useT();
  const { data } = useQuery({
    queryKey: ['price-board', regionCode, code],
    queryFn: () => api<PriceBoard>(`/api/prices/board?locale=${encodeURIComponent(code)}${regionCode ? `&regionCode=${encodeURIComponent(regionCode)}` : ''}`),
    refetchInterval: POLL.slow,
    retry: 1,
  });
  if (!data) return null;
  // Days are plain dates; noon keeps them on the same date in every time zone.
  const day = (d: string) => shortDate(new Date(`${d}T12:00:00Z`).getTime(), code);
  const crops = [...data.crops]
    .filter((c) => c.status !== 'none' || hasExtra(c))
    .sort((a, b) => rank(a) - rank(b) || Math.abs(b.change?.pct ?? 0) - Math.abs(a.change?.pct ?? 0));
  const quiet = data.crops.filter((c) => c.status === 'none' && !hasExtra(c)).map((c) => cropWord(c.commodityName, code));

  const kindWords = (kinds: Array<'deal' | 'report' | 'ask'>): string =>
    kinds
      .map((k) => (k === 'report' ? t('web.board.kindReport', 'market reports') : k === 'deal' ? t('web.board.kindDeal', 'deals') : t('web.board.kindAsk', 'asking prices')))
      .join(', ');

  const row = (c: BoardCrop) => {
    const kg = c.unit?.kgPerUnit ?? 1;
    const perUnit = (v: number) => ghs(Math.round(v * kg), code);
    const unitName = c.unit?.name ?? 'kg';
    const accent = cropAccent(c.commodityCode);
    const h = c.headline;
    const practice = c.lines.observed?.kind === 'practice';
    const pct = c.change ? Math.round(Math.abs(c.change.pct) * 100) : 0;
    const move = !c.change ? null : pct < 1 ? 'flat' : c.change.pct > 0 ? 'up' : 'down';
    const official = c.lines.official;
    const estimate = c.lines.estimate;
    const observed = c.lines.observed;
    // A made-up estimate beside a made-up headline is two practice numbers for one crop: keep the headline.
    // On a practice server a crop with no confirmed price can still hold made-up observations: show them as practice, labelled.
    const practiceOnly = practice && !h && observed !== null && observed.pricePerKg !== null ? observed : null;
    const showEstimate = estimate !== null && estimate.pricePerKg !== null && !(estimate.kind === 'practice' && (h || practiceOnly));

    let figure: ReactNode = null;
    let sub: string | null = null;
    if (c.status === 'confirmed' && h?.pricePerKg != null) {
      figure = <span className="serial block text-body font-semibold text-[var(--label)]">{perUnit(h.pricePerKg)}</span>;
      sub = `${t('web.board.per', 'per {unit}', { unit: unitName })} · ${day(h.day)}`;
    } else if (c.status === 'thin' && h) {
      figure = <span className="stamp inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">{t('web.board.fewReports', 'Few reports')}</span>;
      sub = t('web.board.range', '{low}–{high} per {unit} · {date}', { low: perUnit(h.low), high: cedis(Math.round(h.high * kg), code), unit: unitName, date: day(h.day) });
    } else if (c.status === 'stale' && c.lastConfirmed) {
      figure = <span className="serial block text-body font-semibold text-[var(--label-secondary)]">{perUnit(c.lastConfirmed.pricePerKg)}</span>;
      sub = t('web.board.lastConfirmed', 'Last confirmed {date}. May have changed.', { date: day(c.lastConfirmed.day) });
    } else {
      figure = <span className="block text-subhead text-[var(--label-secondary)]">{t('web.board.noRecent', 'No recent reports')}</span>;
    }

    const basis =
      h && (c.status === 'confirmed' || c.status === 'thin')
        ? t('web.board.basis', '{reports} from {people}', {
            reports: tn('web.board.reports', h.nReports, { one: '{count} report', other: '{count} reports' }),
            people: tn('web.board.people', h.nReporters, { one: '{count} person', other: '{count} people' }),
          })
        : null;

    return (
      <li key={c.commodityCode} className="border-t border-[var(--separator)] first:border-t-0">
        <button type="button" onClick={() => onPick(c.commodityCode)} className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--fill)]">
          <RowIcon wash={accent.wash} ink={accent.ink}>
            <CropMark code={c.commodityCode} />
          </RowIcon>
          <span className="min-w-0 flex-1">
            <span className="block text-body font-semibold text-[var(--label)] first-letter:uppercase">{cropWord(c.commodityName, code)}</span>
            {sub && <span className="block text-footnote text-[var(--label-secondary)]">{sub}</span>}
            {basis && (
              <span className="block text-footnote text-[var(--label-secondary)]">{basis}</span>
            )}
            {practice && !data.simulated && (
              <span className="stamp mt-0.5 inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
                {t('web.board.practice', 'Practice, not a real price')}
              </span>
            )}
            <span className="sr-only">{c.sentence}</span>
          </span>
          <span className="flex shrink-0 flex-col items-end">
            {figure}
            {c.status === 'confirmed' && (
              <span className="flex items-center gap-2">
                <Spark crop={c} />
                {move && c.change && (
                  <span className="serial block text-footnote font-semibold text-[var(--label)]">
                    <span aria-hidden>{move === 'up' ? '▲ +' : move === 'down' ? '▼ −' : '▬ '}</span>
                    <span className="sr-only">{move === 'up' ? t('web.board.up', 'up') : move === 'down' ? t('web.board.down', 'down') : t('web.board.flat', 'little changed')} </span>
                    {move === 'flat' ? t('web.board.flatShort', 'no change') : `${pct.toLocaleString(intlLocale(code))}%`}
                    <span className="sr-only"> {t('web.board.since', 'since {date}', { date: day(c.change.fromDay) })}</span>
                  </span>
                )}
              </span>
            )}
          </span>
        </button>
        {(c.nearest || official || showEstimate || practiceOnly || (h && h.unattributed > 0) || (h && h.kinds.length > 0)) && (
          <div className="flex flex-col gap-1 px-4 pb-3 pl-[4.25rem] text-footnote text-[var(--label-secondary)]">
            {h && h.kinds.length > 0 && (c.status === 'confirmed' || c.status === 'thin') && <p>{t('web.board.fromKinds', 'From {kinds}.', { kinds: kindWords(h.kinds) })}</p>}
            {c.nearest && c.status !== 'confirmed' && (
              <p>
                {t('web.board.nearest', 'Nearest reports: {place}, {km} km away, {date}: {price}', {
                  place: c.nearest.name,
                  km: c.nearest.distanceKm.toLocaleString(intlLocale(code)),
                  date: day(c.nearest.day),
                  price:
                    c.nearest.status === 'confirmed' && c.nearest.pricePerKg !== null
                      ? t('web.board.nearestPrice', '{price} per {unit}', { price: perUnit(c.nearest.pricePerKg), unit: unitName })
                      : t('web.board.nearestRange', '{low} to {high} per {unit}', { low: perUnit(c.nearest.low), high: perUnit(c.nearest.high), unit: unitName }),
                })}
              </p>
            )}
            {official && <OfficialLine line={official} day={day} />}
            {practiceOnly && practiceOnly.pricePerKg !== null && (
              <p>{t('web.board.practiceFigure', 'Practice figure, not a real price: {price} per kg ({date}).', { price: ghs(practiceOnly.pricePerKg, code), date: day(practiceOnly.day) })}</p>
            )}
            {showEstimate && estimate && estimate.pricePerKg !== null && (
              <p>
                {estimate.kind === 'practice'
                  ? t('web.board.practiceFigure', 'Practice figure, not a real price: {price} per kg ({date}).', { price: ghs(estimate.pricePerKg, code), date: day(estimate.day) })
                  : t('web.board.estimate', 'F2M estimate, not a real market price: {price} per kg ({date}).', { price: ghs(estimate.pricePerKg, code), date: day(estimate.day) })}
              </p>
            )}
            {h && h.unattributed > 0 && (
              <p>
                {tn('web.board.unattributed', h.unattributed, {
                  one: '{count} of these reports has no named reporter and counts for less.',
                  other: '{count} of these reports have no named reporter and count for less.',
                })}
              </p>
            )}
          </div>
        )}
      </li>
    );
  };

  return (
    <section className="mb-8" aria-labelledby="daily-title">
      <h2 id="daily-title" className="mb-1 text-title2 text-[var(--label)]">
        {t('web.board.title', 'Prices today')}
      </h2>
      <p className="mb-2 text-footnote text-[var(--label-secondary)]">
        {data.simulated
          ? t('web.board.simulated', 'Practice: these prices are made up, to show how the board moves.')
          : t('web.board.note', 'A price shows only when several different people have reported it. These are reports, not official prices.')}
      </p>
      {crops.length > 0 ? (
        <ul className="certificate overflow-hidden">{crops.map(row)}</ul>
      ) : (
        <p className="certificate px-4 py-3 text-subhead leading-relaxed text-[var(--label-secondary)]">
          {t('web.board.empty', 'No recent prices yet. A price appears here once different people have reported one for a crop.')}
        </p>
      )}
      {crops.length > 0 && quiet.length > 0 && (
        <p className="mt-2 px-1 text-footnote text-[var(--label-secondary)]">{t('web.board.quiet', 'No recent reports yet for {crops}.', { crops: quiet.join(', ') })}</p>
      )}
    </section>
  );
}

/** A published record: its own date, the credit it must carry, and when F2M last looked. */
function OfficialLine({ line, day }: { line: BoardLine; day: (d: string) => string }) {
  const { t, code } = useT();
  if (line.pricePerKg === null) return null;
  // A published record is often a year or more old: always say which year.
  const date = new Date(`${line.dataThrough ?? line.day}T12:00:00Z`).toLocaleDateString(intlLocale(code), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return (
    <p>
      {line.old
        ? t('web.board.officialOld', 'Published record, {date} (old data): {price} per kg.', { date, price: ghs(line.pricePerKg, code) })
        : t('web.board.official', 'Published record, {date}: {price} per kg.', { date, price: ghs(line.pricePerKg, code) })}
      {line.credit ? ` ${line.credit}.` : ''}
      {line.updatedAt ? ` ${t('web.board.checked', 'Last checked {date}.', { date: shortDate(line.updatedAt, code) })}` : ''}
    </p>
  );
}
