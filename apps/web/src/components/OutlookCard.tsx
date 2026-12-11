import { useQuery } from '@tanstack/react-query';
import { api, ghs, intlLocale, shortDate, type DemandOutlookAnswer, type MarketBucket, type PriceOutlookAnswer, type SupplyOutlookAnswer } from '../api';
import { useT } from '../lib/i18n';
import { POLL } from '../poll';

/**
 * The season and the coming weeks for one crop (docs/plans/intelligence.md, section 5; wording rules in
 * docs/research/ux-intelligence.md). Descriptions of what the records say, never an instruction. A range for
 * next month appears only for a crop whose forecast has beaten "same as now" on past months; "not enough
 * data yet" is the normal state, said in the server's own sentence. Whatever is shown carries the standing
 * disclaimer, unchanged.
 */

const monthName = (m: number, code: string): string => new Date(Date.UTC(2001, m - 1, 1)).toLocaleDateString(intlLocale(code), { month: 'short', timeZone: 'UTC' });

/** The year as twelve bars: a month's usual level against the year's. Words carry the meaning; the bars repeat it. */
function SeasonStrip({ spread, lowMonth, highMonth, label }: { spread: Array<{ month: number; index: number }>; lowMonth: number; highMonth: number; label: string }) {
  const { code } = useT();
  if (spread.length < 2) return null;
  const lo = Math.min(...spread.map((s) => s.index));
  const hi = Math.max(...spread.map((s) => s.index));
  const span = hi - lo || 1;
  return (
    <div role="img" aria-label={label} className="mt-3 flex items-end gap-1">
      {spread.map((s) => {
        const mark = s.month === lowMonth ? 'low' : s.month === highMonth ? 'high' : null;
        return (
          <div key={s.month} className="flex min-w-0 flex-1 flex-col items-center gap-1">
            <div
              aria-hidden
              className={`w-full rounded-sm ${mark ? 'bg-[var(--tint)]' : 'bg-[var(--fill-strong)]'}`}
              style={{ height: `${10 + ((s.index - lo) / span) * 34}px` }}
            />
            <span aria-hidden className={`text-caption2 ${mark ? 'font-semibold text-[var(--label)]' : 'text-[var(--label-secondary)]'}`}>
              {monthName(s.month, code).slice(0, 1)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Weeks({ weeks, otherKg, perishable }: { weeks: MarketBucket[]; otherKg: number; perishable: boolean }) {
  const { t, code } = useT();
  const max = Math.max(1, ...weeks.map((w) => w.kg), otherKg);
  const kg = (v: number) => Math.round(v).toLocaleString(intlLocale(code));
  return (
    <ul className="mt-2 flex flex-col gap-2">
      {weeks.map((w) => (
        <li key={w.weekStart}>
          <div className="flex items-baseline justify-between gap-3 text-subhead text-[var(--label)]">
            <span>
              {perishable
                ? t('web.outlook.today', 'From today')
                : t('web.outlook.weekOf', 'Week of {date}', { date: shortDate(w.weekStart, code) })}
            </span>
            <span className="serial">{t('web.outlook.kg', '{kg} kg', { kg: kg(w.kg) })}</span>
          </div>
          <div aria-hidden className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--fill-strong)]">
            <div className="h-full rounded-full bg-[var(--tint-fill)]" style={{ width: `${Math.max(4, (w.kg / max) * 100)}%` }} />
          </div>
        </li>
      ))}
      {otherKg > 0 && (
        <li className="flex items-baseline justify-between gap-3 text-subhead text-[var(--label-secondary)]">
          <span>{t('web.outlook.otherWeeks', 'Other weeks')}</span>
          <span className="serial">{t('web.outlook.kg', '{kg} kg', { kg: kg(otherKg) })}</span>
        </li>
      )}
    </ul>
  );
}

const KIND_WORD = (kind: string, t: ReturnType<typeof useT>['t']): string =>
  kind === 'sowing' || kind === 'planting'
    ? t('web.outlook.calSowing', 'Planting')
    : kind === 'harvest'
      ? t('web.outlook.calHarvest', 'Harvest')
      : kind === 'lean'
        ? t('web.outlook.calLean', 'Lean season')
        : kind.replace(/_/g, ' ');

export function OutlookCard({ commodityCode, regionCode }: { commodityCode: string; regionCode: string }) {
  const { t, code } = useT();
  const q = `commodity=${encodeURIComponent(commodityCode)}&locale=${encodeURIComponent(code)}${regionCode ? `&regionCode=${encodeURIComponent(regionCode)}` : ''}`;
  const price = useQuery({ queryKey: ['outlook-price', commodityCode, regionCode, code], queryFn: () => api<PriceOutlookAnswer>(`/api/outlook/price?${q}`), refetchInterval: POLL.slow, retry: 1 });
  const supply = useQuery({ queryKey: ['outlook-supply', commodityCode, regionCode, code], queryFn: () => api<SupplyOutlookAnswer>(`/api/outlook/supply?${q}`), refetchInterval: POLL.slow, retry: 1 });
  const demand = useQuery({ queryKey: ['outlook-demand', commodityCode, regionCode, code], queryFn: () => api<DemandOutlookAnswer>(`/api/outlook/demand?${q}`), refetchInterval: POLL.slow, retry: 1 });
  const p = price.data?.outlook;
  const s = supply.data;
  const d = demand.data;
  // A server without outlooks (older build): say nothing rather than an empty box.
  if (!p && !s && !d) return null;
  const perKg = (v: number) => t('web.outlook.perKg', '{price} per kg', { price: ghs(v, code) });
  const dateOf = (ms: number) => shortDate(ms, code);
  const disclaimer = price.data?.disclaimer ?? s?.disclaimer ?? d?.disclaimer ?? null;

  return (
    <section aria-labelledby="outlook-title" className="flex flex-col gap-4 rounded-notice bg-[var(--bg-cell-nested)] px-4 py-4">
      <h3 id="outlook-title" className="text-headline text-[var(--label)]">
        {t('web.outlook.title', 'The season and the weeks ahead')}
      </h3>

      {p && (
        <div>
          <h4 className="text-subhead font-semibold text-[var(--label)]">{t('web.outlook.priceHead', 'Prices through the year')}</h4>
          {p.descriptor ? (
            <>
              <p className="mt-1 text-subhead leading-relaxed text-[var(--label)]">{p.descriptor.sentence}</p>
              <SeasonStrip
                spread={p.descriptor.spread}
                lowMonth={p.descriptor.lowMonth}
                highMonth={p.descriptor.highMonth}
                label={t('web.outlook.stripLabel', 'Usually lowest in {low} and highest in {high}', {
                  low: monthName(p.descriptor.lowMonth, code),
                  high: monthName(p.descriptor.highMonth, code),
                })}
              />
            </>
          ) : (
            <p className="mt-1 text-subhead leading-relaxed text-[var(--label-secondary)]">{p.sentence}</p>
          )}
          {p.trend && <p className="mt-2 text-subhead leading-relaxed text-[var(--label)]">{p.trend.sentence}</p>}
          {[p.nextMonth, p.twoMonths].flatMap((m) => (m ? [m] : [])).map((m) => (
            <div key={m.monthsAhead} className="mt-2 rounded-notice bg-[var(--fill)] px-3 py-2">
              <p className="text-subhead leading-relaxed text-[var(--label)]">{m.sentence}</p>
              <p className="serial mt-0.5 text-footnote text-[var(--label-secondary)]">
                {t('web.outlook.range', 'Estimate {date}: {low} to {high}', { date: dateOf(m.targetAt), low: perKg(m.low), high: perKg(m.high) })}
                {p.confidence ? ` · ${p.confidence === 'medium' ? t('web.outlook.confMedium', 'some confidence') : t('web.outlook.confLow', 'low confidence')}` : ''}
              </p>
            </div>
          ))}
          {!p.nextMonth && !p.twoMonths && p.descriptor && (
            <p className="mt-2 text-footnote text-[var(--label-secondary)]">{p.sentence && p.sentence !== p.descriptor.sentence ? p.sentence : t('web.outlook.noForwardShort', 'No price range for the coming months yet.')}</p>
          )}
          {p.calendar.length > 0 && (
            <details className="mt-3">
              <summary className="flex min-h-11 cursor-pointer items-center text-subhead font-semibold text-[var(--tint)]">{t('web.outlook.calendar', 'Planting and harvest months')}</summary>
              <ul className="mt-1 flex flex-col gap-2">
              {p.calendar.map((c, i) => (
                <li key={`${c.kind}-${c.zone}-${i}`} className="text-subhead text-[var(--label)]">
                  <span className="font-semibold">
                    {c.zone === 'north' ? `${t('web.outlook.zoneNorth', 'North')}: ` : c.zone === 'south' ? `${t('web.outlook.zoneSouth', 'South')}: ` : ''}
                    {KIND_WORD(c.kind, t)}
                  </span>
                  {c.note ? `. ${c.note}` : c.monthFrom !== null && c.monthTo !== null ? `: ${monthName(c.monthFrom, code)} to ${monthName(c.monthTo, code)}` : ''}
                  <span className="block text-footnote text-[var(--label-secondary)]">{t('web.outlook.source', 'Source: {title}', { title: c.sourceTitle })}</span>
                </li>
              ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {s && (
        <div>
          <h4 className="text-subhead font-semibold text-[var(--label)]">{t('web.outlook.supplyHead', 'Listed as ready to sell')}</h4>
          {s.reported.status === 'ok' ? (
            <>
              <p className="mt-1 text-subhead leading-relaxed text-[var(--label)]">{s.reported.sentence}</p>
              <Weeks weeks={s.reported.weeks} otherKg={s.reported.otherKg} perishable={s.reported.perishable} />
            </>
          ) : (
            <p className="mt-1 text-subhead leading-relaxed text-[var(--label-secondary)]">{s.reported.sentence}</p>
          )}
          {s.farmersSay.status === 'ok' && s.farmersSay.months.length > 0 && (
            <div className="mt-3">
              <p className="text-subhead leading-relaxed text-[var(--label)]">{s.farmersSay.sentence}</p>
              <ul className="mt-1 flex flex-col gap-1">
                {s.farmersSay.months.map((m) => (
                  <li key={m.month} className="flex items-baseline justify-between gap-3 text-subhead text-[var(--label)]">
                    <span>{monthName(Number(m.month.slice(5, 7)), code)}</span>
                    <span className="serial text-[var(--label-secondary)]">
                      {t('web.outlook.farmersSayRow', '{farmers} of {answered} farmers · {kg} kg', { farmers: m.farmers, answered: m.answered, kg: Math.round(m.kg).toLocaleString(intlLocale(code)) })}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-footnote text-[var(--label-secondary)]">{t('web.outlook.farmersSayNote', 'This is what the farmers who answered said. It is not a count of the whole market.')}</p>
            </div>
          )}
        </div>
      )}

      {d && (
        <div>
          <h4 className="text-subhead font-semibold text-[var(--label)]">{t('web.outlook.demandHead', 'Asked for by buyers')}</h4>
          {d.requests.status === 'ok' ? (
            <>
              <p className="mt-1 text-subhead leading-relaxed text-[var(--label)]">{d.requests.sentence}</p>
              <Weeks weeks={d.requests.weeks} otherKg={d.requests.otherKg} perishable={false} />
            </>
          ) : (
            <p className="mt-1 text-subhead leading-relaxed text-[var(--label-secondary)]">{d.requests.sentence}</p>
          )}
          {d.cadence.status === 'ok' && <p className="mt-2 text-subhead leading-relaxed text-[var(--label)]">{d.cadence.sentence}</p>}
        </div>
      )}

      {disclaimer && <p className="text-footnote leading-relaxed text-[var(--label-secondary)]">{disclaimer}</p>}
    </section>
  );
}
