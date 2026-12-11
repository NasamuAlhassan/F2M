import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api, cropWord, ghs, intlLocale, shortDate, type BoardCrop, type BoardLine, type PriceBoard } from '../api';
import { useT } from '../lib/i18n';
import { POLL } from '../poll';
import { cropAccent, CropMark } from './engrave';
import { cedis } from './LotBidForm';
import { RowIcon } from './list';
import { LoadGate } from './ui';

/**
 * The daily price board (docs/plans/intelligence.md, section 4; wording rules in
 * docs/research/ux-intelligence.md). A crop shows one price only when enough different
 * people reported it. With fewer it shows a range and says so; with none it says so and
 * never shows an old number as today's. A figure that is not a confirmed report (an
 * estimate, a practice figure, an old price) is grey, lighter, and carries its word
 * right under it, so it cannot be read as a market price. Arrow, sign and words carry
 * the direction; colour is not used for it.
 *
 * The board is the page's one list of crops: a row is short (name, unit, figure, one
 * word), and everything a figure rests on sits in the crop's own panel (PriceLines).
 */

/** Days are plain dates; noon keeps them on the same date in every time zone. */
const dayMs = (d: string) => new Date(`${d}T12:00:00Z`).getTime();

export function useBoard(regionCode: string) {
  const { code } = useT();
  return useQuery({
    queryKey: ['price-board', regionCode, code],
    queryFn: () => api<PriceBoard>(`/api/prices/board?locale=${encodeURIComponent(code)}${regionCode ? `&regionCode=${encodeURIComponent(regionCode)}` : ''}`),
    refetchInterval: POLL.slow,
    retry: 1,
  });
}

/** The last two weeks of confirmed days as one line. The sentence is the accessible text. */
function Spark({ crop }: { crop: BoardCrop }) {
  const values = crop.series.flatMap((p) => (p.pricePerKg === null ? [] : [p.pricePerKg]));
  if (values.length < 2) return null;
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 64},${22 - ((v - low) / span) * 20}`).join(' ');
  return (
    <svg role="img" aria-label={crop.sparklineSentence} viewBox="0 0 64 24" className="h-4 w-12 shrink-0 text-[var(--label-secondary)]" preserveAspectRatio="none">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Up, down or flat since the day it is measured from: a mark, a sign and words, never colour alone. */
function Move({ crop }: { crop: BoardCrop }) {
  const { t, code } = useT();
  if (!crop.change) return null;
  const pct = Math.round(Math.abs(crop.change.pct) * 100);
  const move = pct < 1 ? 'flat' : crop.change.pct > 0 ? 'up' : 'down';
  return (
    <span className="serial block whitespace-nowrap text-footnote font-semibold text-[var(--label)]">
      <span aria-hidden>{move === 'up' ? '▲ +' : move === 'down' ? '▼ −' : '▬ '}</span>
      <span className="sr-only">{move === 'up' ? t('web.board.up', 'up') : move === 'down' ? t('web.board.down', 'down') : t('web.board.flat', 'little changed')} </span>
      {move === 'flat' ? t('web.board.flatShort', 'no change') : `${pct.toLocaleString(intlLocale(code))}%`}
      <span className="sr-only"> {t('web.board.since', 'since {date}', { date: shortDate(dayMs(crop.change.fromDay), code) })}</span>
    </span>
  );
}

/** A made-up or estimated figure a crop with no confirmed price can still show, labelled. */
function softLine(c: BoardCrop): BoardLine | null {
  const observed = c.lines.observed;
  if (!c.headline && observed?.kind === 'practice' && observed.pricePerKg !== null) return observed;
  const estimate = c.lines.estimate;
  return estimate && estimate.pricePerKg !== null ? estimate : null;
}

const rank = (c: BoardCrop): number => (c.status === 'confirmed' ? 0 : c.status === 'thin' ? 1 : c.status === 'stale' ? 2 : softLine(c) ? 3 : 4);

const tagCls = 'stamp inline-flex min-h-6 items-center whitespace-nowrap bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]';

export function DailyBoard({ regionCode, selected, onPick }: { regionCode: string; selected: string | null; onPick: (commodityCode: string) => void }) {
  const { t, code } = useT();
  const { data, isError, error, isFetching, refetch } = useBoard(regionCode);
  // The board is the page's list of crops: while it loads or fails, say so here, never an empty space.
  if (!data) return <LoadGate isError={isError} error={error} retrying={isFetching} onRetry={() => void refetch()} label={t('web.prices.loadLabel', 'market prices')} />;
  const day = (d: string) => shortDate(dayMs(d), code);
  const crops = [...data.crops].sort((a, b) => rank(a) - rank(b) || Math.abs(b.change?.pct ?? 0) - Math.abs(a.change?.pct ?? 0));

  const row = (c: BoardCrop) => {
    const kg = c.unit?.kgPerUnit ?? 1;
    const perUnit = (v: number) => ghs(Math.round(v * kg), code);
    const unitName = c.unit ? cropWord(c.unit.name, code) : 'kg';
    const accent = cropAccent(c.commodityCode);
    const h = c.headline;
    const on = c.commodityCode === selected;
    const soft = softLine(c);

    let figure: ReactNode = null;
    let tag: ReactNode = null;
    if (c.status === 'confirmed' && h?.pricePerKg != null) {
      figure = <span className="serial block whitespace-nowrap text-body font-semibold text-[var(--label)]">{perUnit(h.pricePerKg)}</span>;
      tag = c.change ? (
        <span className="flex items-center gap-2">
          <Spark crop={c} />
          <Move crop={c} />
        </span>
      ) : (
        <span className="text-footnote text-[var(--label-secondary)]">{day(h.day)}</span>
      );
    } else if (c.status === 'thin' && h) {
      figure = (
        <span className="serial block whitespace-nowrap text-subhead text-[var(--label)]">
          {t('web.board.rangeShort', '{low}–{high}', { low: perUnit(h.low), high: cedis(Math.round(h.high * kg), code) })}
        </span>
      );
      tag = <span className={tagCls}>{t('web.board.fewReports', 'Few reports')}</span>;
    } else if (c.status === 'stale' && c.lastConfirmed) {
      figure = <span className="serial block whitespace-nowrap text-body text-[var(--label-secondary)]">{perUnit(c.lastConfirmed.pricePerKg)}</span>;
      tag = <span className={tagCls}>{t('web.board.tagOld', 'Old · {date}', { date: day(c.lastConfirmed.day) })}</span>;
    } else if (soft && soft.pricePerKg !== null) {
      figure = <span className="serial block whitespace-nowrap text-body text-[var(--label-secondary)]">{perUnit(soft.pricePerKg)}</span>;
      tag = <span className={tagCls}>{soft.kind === 'practice' ? t('web.board.tagPractice', 'Practice') : t('web.board.tagEstimate', 'Estimate')}</span>;
    } else {
      tag = <span className="text-footnote text-[var(--label-secondary)]">{t('web.board.tagNone', 'No reports')}</span>;
    }
    // A practice figure on a real server: say so on the row itself, whatever else it shows.
    const practiceHeadline = c.lines.observed?.kind === 'practice' && !data.simulated && c.status !== 'none';

    return (
      <li key={c.commodityCode} className="border-t border-[var(--separator)] first:border-t-0">
        <button
          type="button"
          aria-pressed={on}
          onClick={() => onPick(c.commodityCode)}
          className={`flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--fill)] ${on ? 'bg-[var(--fill)] shadow-[inset_3px_0_0_var(--tint)]' : ''}`}
        >
          <RowIcon wash={accent.wash} ink={accent.ink}>
            <CropMark code={c.commodityCode} />
          </RowIcon>
          <span className="min-w-0 flex-1">
            <span className="block text-body font-semibold text-[var(--label)] first-letter:uppercase">{cropWord(c.commodityName, code)}</span>
            <span className="block text-footnote text-[var(--label-secondary)]">{t('web.board.per', 'per {unit}', { unit: unitName })}</span>
            {practiceHeadline && <span className={`${tagCls} mt-0.5`}>{t('web.board.practice', 'Practice, not a real price')}</span>}
            <span className="sr-only">{c.sentence}</span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-0.5">
            {figure}
            {tag}
          </span>
        </button>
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
          : t('web.board.noteShort', 'Bold prices are confirmed by several reporters. They are not official prices.')}
      </p>
      {crops.length > 0 ? (
        <ul className="certificate overflow-hidden">{crops.map(row)}</ul>
      ) : (
        <p className="certificate px-4 py-3 text-subhead leading-relaxed text-[var(--label-secondary)]">{t('web.board.emptyShort', 'No prices yet.')}</p>
      )}
    </section>
  );
}

/**
 * What a crop's board figure rests on, for the crop's own panel: the reported price with how many reports and
 * people, where the nearest reports are when there are none here, and the published record on its own line with
 * the credit it must carry. The F2M estimate is the panel's to show, on a third line.
 */
export function PriceLines({ crop: c, simulated }: { crop: BoardCrop; simulated: boolean }) {
  const { t, tn, code } = useT();
  const day = (d: string) => shortDate(dayMs(d), code);
  const kg = c.unit?.kgPerUnit ?? 1;
  const perUnit = (v: number) => ghs(Math.round(v * kg), code);
  const unitName = c.unit ? cropWord(c.unit.name, code) : 'kg';
  const h = c.headline;
  const observed = c.lines.observed;
  const practice = observed?.kind === 'practice';
  const practiceOnly = practice && !h && observed !== null && observed.pricePerKg !== null ? observed : null;
  const kindWords = (kinds: Array<'deal' | 'report' | 'ask'>): string =>
    kinds
      .map((k) => (k === 'report' ? t('web.board.kindReport', 'market reports') : k === 'deal' ? t('web.board.kindDeal', 'deals') : t('web.board.kindAsk', 'asking prices')))
      .join(', ');
  const labelCls = 'text-footnote font-semibold text-[var(--label-secondary)]';
  const noteCls = 'text-footnote leading-relaxed text-[var(--label-secondary)]';

  return (
    <div className="mt-3 flex flex-col gap-3">
      <div>
        <p className={labelCls}>
          {t('web.board.lineReported', 'Reported')}
          {practice && (simulated ? ` · ${t('web.board.tagPractice', 'Practice')}` : ` · ${t('web.board.practice', 'Practice, not a real price')}`)}
        </p>
        {c.status === 'confirmed' && h?.pricePerKg != null ? (
          <p className="flex flex-wrap items-baseline gap-x-3">
            <span className="serial text-title3 font-semibold text-[var(--label)]">{t('web.board.nearestPrice', '{price} per {unit}', { price: perUnit(h.pricePerKg), unit: unitName })}</span>
            <Move crop={c} />
          </p>
        ) : c.status === 'thin' && h ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="serial text-body text-[var(--label)]">
              {t('web.board.nearestRange', '{low} to {high} per {unit}', { low: perUnit(h.low), high: perUnit(h.high), unit: unitName })}
            </span>
            <span className={tagCls}>{t('web.board.fewReports', 'Few reports')}</span>
          </p>
        ) : c.status === 'stale' && c.lastConfirmed ? (
          <>
            <p className="serial text-body text-[var(--label-secondary)]">{t('web.board.nearestPrice', '{price} per {unit}', { price: perUnit(c.lastConfirmed.pricePerKg), unit: unitName })}</p>
            <p className={noteCls}>{t('web.board.lastConfirmed', 'Last confirmed {date}. May have changed.', { date: day(c.lastConfirmed.day) })}</p>
          </>
        ) : (
          <p className="text-body text-[var(--label-secondary)]">{t('web.board.noRecent', 'No recent reports')}</p>
        )}
        {h && (c.status === 'confirmed' || c.status === 'thin') && (
          <p className={noteCls}>
            {t('web.board.basis', '{reports} from {people}', {
              reports: tn('web.board.reports', h.nReports, { one: '{count} report', other: '{count} reports' }),
              people: tn('web.board.people', h.nReporters, { one: '{count} person', other: '{count} people' }),
            })}
            {' · '}
            {day(h.day)}
            {h.kinds.length > 0 && ` · ${kindWords(h.kinds)}`}
          </p>
        )}
        {h && h.unattributed > 0 && (
          <p className={noteCls}>
            {tn('web.board.unattributed', h.unattributed, {
              one: '{count} of these reports has no named reporter and counts for less.',
              other: '{count} of these reports have no named reporter and count for less.',
            })}
          </p>
        )}
        {practiceOnly && practiceOnly.pricePerKg !== null && (
          <p className={noteCls}>
            {t('web.board.practiceFigure', 'Practice figure, not a real price: {price} per kg ({date}).', { price: ghs(practiceOnly.pricePerKg, code), date: day(practiceOnly.day) })}
          </p>
        )}
        {c.nearest && c.status !== 'confirmed' && (
          <p className={noteCls}>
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
      </div>
      {c.lines.official && c.lines.official.pricePerKg !== null && <OfficialLine line={c.lines.official} />}
    </div>
  );
}

/** A published record: its own date, the credit it must carry, and when F2M last looked. */
function OfficialLine({ line }: { line: BoardLine }) {
  const { t, code } = useT();
  if (line.pricePerKg === null) return null;
  // A published record is often a year or more old: always say which year.
  const date = new Date(dayMs(line.day)).toLocaleDateString(intlLocale(code), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return (
    <div>
      <p className="text-footnote font-semibold text-[var(--label-secondary)]">
        {t('web.board.lineOfficial', 'Published record')}
        {line.old && ` · ${t('web.board.oldData', 'old data')}`}
      </p>
      <p className="serial text-body text-[var(--label)]">{t('web.board.officialValue', '{price} per kg · {date}', { price: ghs(line.pricePerKg, code), date })}</p>
      <p className="text-footnote leading-relaxed text-[var(--label-secondary)]">
        {line.credit ? `${line.credit}. ` : ''}
        {line.updatedAt ? t('web.board.checked', 'Last checked {date}.', { date: shortDate(line.updatedAt, code) }) : ''}
      </p>
    </div>
  );
}
