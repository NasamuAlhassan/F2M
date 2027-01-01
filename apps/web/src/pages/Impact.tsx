import { useQuery } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { api, dateTime, ghs, intlLocale, shortDate, type Registries } from '../api';
import { CropMark, Glyph } from '../components/engrave';
import { LoadGate, PageHeader } from '../components/ui';
import { LANGUAGE_NAME } from '../lib/deal';
import { useT } from '../lib/i18n';
import { channelShares, durationParts, onAxis, priceAxis, priceComparison, wholeCedis, wholePct, type ImpactData } from '../lib/impact';

type T = ReturnType<typeof useT>['t'];

/**
 * F2M's impact on one screen (/impact), for a judge with twenty seconds: open to everyone, no login.
 * Aggregates only (GET /api/public/impact). "Simulated data" leads the page while every person
 * behind the numbers is made up. Small charts carry the numbers; each one also prints its figures,
 * and "All the numbers" lists every value as rows. It claims no income against a middleman's price
 * and no losses avoided: F2M holds no farm-gate prices (docs/OVERVIEW.md). Made-up trades are never
 * set beside real published prices (priceComparison): that would read as farmers earning more.
 */

/**
 * The two series colours, validated with the dataviz palette check for each surface: F2M green and
 * gold. Light: #0f6d3a and #d97a1f on the cream card (CVD separation passes; the gold sits under
 * 3:1, so every block carries its figure and the legend its name). Dark: #157f45 and #d9852a on the
 * forest card (all checks pass). A third part (the website) is context, in the quiet gray.
 */
const VIZ_CSS = `
.impact-viz { --viz-1: #0f6d3a; --viz-2: #d97a1f; --viz-ink-2: #14231b; }
@media screen and (prefers-color-scheme: dark) { :root:not([data-theme='light']) .impact-viz { --viz-1: #157f45; --viz-2: #d9852a; } }
@media screen { :root[data-theme='dark'] .impact-viz { --viz-1: #157f45; --viz-2: #d9852a; } }
`;

const cardCls = 'certificate p-4 sm:p-5';
const kickerCls = 'flex items-center gap-1.5 text-footnote font-semibold text-[var(--label-secondary)]';
/** A figure read at a glance: the sans, proportional digits (never the serif of the headlines). */
const figureCls = 'text-[22px] font-semibold leading-[28px] text-[var(--label)] break-words sm:text-[28px] sm:leading-[34px]';

function duration(t: T, ms: number | null): string {
  if (ms === null) return '—';
  const p = durationParts(ms);
  if (p.unit === 'dh') return t('web.impact.daysHours', '{d} d {h} h', { d: p.a, h: p.b });
  if (p.unit === 'hm') return t('web.impact.hoursMinutes', '{h} h {m} min', { h: p.a, m: p.b });
  return t('web.impact.minutes', '{m} min', { m: p.a });
}

function sourceWord(t: T, source: string): string {
  if (source === 'wfp') return t('web.impact.sourceWfp', 'WFP');
  if (source === 'mofa-srid') return t('web.impact.sourceMofa', 'MoFA');
  if (source === 'fpma') return t('web.impact.sourceFpma', 'FAO');
  return source;
}

function Kicker({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <h2 className={kickerCls}>
      <Glyph name={icon} strokeWidth={2} className="h-4 w-4 text-[var(--tint)]" />
      {children}
    </h2>
  );
}

/** Completed trades per week, the week to date in green, the weeks before in the quiet gray. */
function WeeklyBars({ weekly }: { weekly: number[] }) {
  const { t } = useT();
  const max = Math.max(1, ...weekly);
  return (
    <div
      role="img"
      aria-label={t('web.impact.weeklyLabel', 'Trades completed each week, the last {n} weeks: {counts}', { n: weekly.length, counts: weekly.join(', ') })}
      className="mt-3 flex h-8 items-end gap-[2px]"
    >
      {weekly.map((n, i) => {
        const current = i === weekly.length - 1;
        return (
          <span
            key={i}
            title={current ? t('web.impact.weekNow', 'This week: {n}', { n }) : t('web.impact.weekAgo', '{w} weeks ago: {n}', { w: weekly.length - 1 - i, n })}
            className={`block w-full max-w-[14px] rounded-t-[4px] ${n === 0 ? 'bg-[var(--fill-strong)]' : current ? 'bg-[var(--tint)]' : 'bg-[var(--label-tertiary)]'}`}
            style={{ height: n === 0 ? 2 : `${Math.max(12, (n / max) * 100)}%` }}
          />
        );
      })}
    </div>
  );
}

function StatTile({ label, icon, value, note, children }: { label: string; icon: string; value: ReactNode; note?: ReactNode; children?: ReactNode }) {
  return (
    <section className={`${cardCls} flex flex-col`}>
      <Kicker icon={icon}>{label}</Kicker>
      <p className={`mt-2 ${figureCls}`}>{value}</p>
      {note && <p className="mt-0.5 text-footnote text-[var(--label-secondary)]">{note}</p>}
      {children}
    </section>
  );
}

/**
 * One row of a meter list: a name, a bar on a shared scale, and its figure. On a phone the bar
 * takes a line of its own under the name and figure, so it stays long enough to compare.
 */
function MeterRow({ name, share, figure }: { name: string; share: number; figure: string }) {
  return (
    <li className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 py-1.5 text-subhead sm:grid-cols-[minmax(0,8rem)_1fr_6.5rem]">
      <span className="min-w-0 truncate text-[var(--label)]">{name}</span>
      <span aria-hidden="true" className="order-last col-span-2 h-2 overflow-hidden rounded-full bg-[var(--fill-strong)] sm:order-none sm:col-span-1" title={`${name}: ${figure}`}>
        <span className="block h-full rounded-full bg-[var(--viz-1)]" style={{ width: `${Math.max(2, Math.min(100, share * 100))}%` }} />
      </span>
      <span className="serial text-right text-[var(--label)]">{figure}</span>
    </li>
  );
}

export function ImpactPage() {
  const { t, tn, code } = useT();
  const query = useQuery({ queryKey: ['impact'], queryFn: () => api<ImpactData>('/api/public/impact'), staleTime: 60_000, refetchInterval: 60_000 });
  const registries = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries'), staleTime: 5 * 60_000 }).data;
  useEffect(() => {
    document.title = `${t('web.impact.title', 'Impact')} · Farm to Market`;
  }, [t]);

  const data = query.data;
  if (!data) {
    return (
      <div className="mx-auto max-w-[980px]">
        <PageHeader title={t('web.impact.title', 'Impact')} />
        <LoadGate isError={query.isError} error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} label={t('web.impact.loadLabel', 'the numbers')} />
      </div>
    );
  }

  const locale = intlLocale(code);
  const num = (n: number) => n.toLocaleString(locale);
  const cropName = (c: string) => registries?.commodities.find((x) => x.code === c)?.name ?? c.charAt(0) + c.slice(1).toLowerCase().replace(/_/g, ' ');
  const shares = channelShares(data.listings);
  const channelName = (k: 'ussd' | 'voice' | 'web') =>
    k === 'ussd' ? t('web.impact.chUssd', 'USSD') : k === 'voice' ? t('web.impact.chVoice', 'Voice call') : t('web.impact.chWeb', 'Website');
  const channelColour = (k: 'ussd' | 'voice' | 'web') => (k === 'ussd' ? 'bg-[var(--viz-1)] text-white' : k === 'voice' ? 'bg-[var(--viz-2)] text-[var(--viz-ink-2)]' : 'bg-[var(--label-tertiary)] text-white');
  const langTotal = data.languages.reduce((s, l) => s + l.farmers, 0);
  const payoutMax = Math.max(1, data.payout.advance.medianMs ?? 0, data.payout.full.medianMs ?? 0);
  const comparison = priceComparison(data);
  const compared = comparison === 'rows' ? data.prices : [];
  const axis = priceAxis(compared);
  const credits = [...new Set(compared.map((p) => p.credit).filter((c): c is string => Boolean(c)))];
  const basicPct = data.listings.basicPhoneShare === null ? null : wholePct(data.listings.basicPhoneShare);

  // Every value on the page, as rows: the table view the charts stand on.
  const rows: Array<[string, string]> = [
    [t('web.impact.trades', 'Trades completed'), num(data.trades.completed)],
    [t('web.impact.tonnes', 'Tonnes moved'), t('web.impact.tonnesValue', '{t} t', { t: data.trades.tonnes.toLocaleString(locale) })],
    [t('web.impact.value', 'Value traded'), ghs(data.trades.value, code)],
    [t('web.impact.weeklyRow', 'Trades per week, oldest first'), data.trades.weekly.join(', ')],
    [t('web.impact.books', 'Books balanced'), data.books.balanced ? t('web.impact.yes', 'Yes') : t('web.impact.no', 'No')],
    ...shares.map((s): [string, string] => [channelName(s.key), t('web.impact.listingsRow', '{n} listings ({pct}%)', { n: s.count, pct: s.pct })]),
    ...data.languages.map((l): [string, string] => [LANGUAGE_NAME[l.code] ?? l.code, tn('web.impact.farmersN', l.farmers, { one: '{count} farmer', other: '{count} farmers' })]),
    [t('web.impact.toAdvance', 'To the first money'), duration(t, data.payout.advance.medianMs)],
    [t('web.impact.toFull', 'To paid in full'), duration(t, data.payout.full.medianMs)],
    ...compared.map((p): [string, string] => [
      cropName(p.commodityCode),
      t('web.impact.priceRow', 'Agreed {agreed} a kg, {source} {published} a kg ({day})', {
        agreed: ghs(p.agreedPerKg, code),
        source: sourceWord(t, p.source),
        published: ghs(p.publishedPerKg, code),
        day: shortDate(Date.parse(p.publishedDay), code),
      }),
    ]),
    [t('web.impact.driverKm', 'Kilometres driven'), num(data.drivers.km)],
    [t('web.impact.driverEarnings', 'Paid to drivers'), ghs(data.drivers.earnings, code)],
    [t('web.impact.driverTrips', 'Trips'), num(data.drivers.trips)],
  ];

  return (
    <div className="impact-viz mx-auto max-w-[980px]">
      <style>{VIZ_CSS}</style>
      <PageHeader title={t('web.impact.title', 'Impact')} summary={<p>{t('web.impact.summary', 'What the market has done, in numbers.')}</p>} />

      {data.simulated && (
        // Leads the page: every number below comes from made-up people.
        <div role="note" className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-notice bg-[var(--orange-wash)] px-4 py-3">
          <span className="stamp inline-flex items-center gap-1.5 bg-[var(--bg-cell)] px-2.5 py-1 text-subhead font-bold uppercase tracking-[0.06em] text-[var(--label)]">
            <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />
            {t('web.impact.simulated', 'Simulated data')}
          </span>
          <span className="text-subhead text-[var(--label)]">{t('web.impact.simulatedBody', 'Made-up farmers, buyers and drivers, and mock money. No real trade yet.')}</span>
        </div>
      )}

      {/* The headline row. */}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('web.impact.trades', 'Trades completed')} icon="check" value={num(data.trades.completed)}>
          <WeeklyBars weekly={data.trades.weekly} />
          <p className="mt-1 text-caption1 text-[var(--label-secondary)]">{tn('web.impact.weeksN', data.trades.weekly.length, { one: 'Last {count} week', other: 'Last {count} weeks' })}</p>
        </StatTile>
        <StatTile label={t('web.impact.tonnes', 'Tonnes moved')} icon="scale" value={t('web.impact.tonnesValue', '{t} t', { t: data.trades.tonnes.toLocaleString(locale) })} />
        <StatTile
          label={t('web.impact.value', 'Value traded')}
          icon="tag"
          value={t('web.impact.valueCedis', 'GHS {amount}', { amount: wholeCedis(data.trades.value, locale) })}
        />
        <StatTile
          label={t('web.impact.books', 'Books balanced')}
          icon="document"
          value={
            <span className="inline-flex items-center gap-1.5 sm:gap-2">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full sm:h-7 sm:w-7 ${data.books.balanced ? 'bg-[var(--tint-fill)]' : 'bg-[var(--red-fill)]'} text-white`}>
                <Glyph name={data.books.balanced ? 'check' : 'cross'} strokeWidth={2.5} className="h-4 w-4" />
              </span>
              {data.books.balanced ? t('web.impact.balanced', 'Balanced') : t('web.impact.notBalanced', 'Not balanced')}
            </span>
          }
          note={t('web.impact.booksNote', 'Debits equal credits in every ledger entry')}
        />
      </div>

      <div className="mb-4 grid gap-3 lg:grid-cols-2">
        {/* Basic phones: the one hero figure, and how every listing was made. */}
        <section className={cardCls}>
          <Kicker icon="phone">{t('web.impact.basicTitle', 'Listed from a basic phone')}</Kicker>
          <p className="mt-2 text-[56px] font-semibold leading-none text-[var(--label)]">{basicPct === null ? '—' : t('web.why.pct', '{pct}%', { pct: basicPct })}</p>
          <p className="mt-1 text-footnote text-[var(--label-secondary)]">{tn('web.impact.listingsN', data.listings.total, { one: 'of {count} listing: USSD or a voice call', other: 'of {count} listings: USSD or a voice call' })}</p>
          {data.listings.total > 0 && (
            <>
              <div
                role="img"
                aria-label={shares.map((s) => `${channelName(s.key)} ${s.pct}%`).join(', ')}
                className="mt-4 flex h-7 gap-[2px] overflow-hidden rounded-[4px]"
              >
                {shares
                  .filter((s) => s.count > 0)
                  .map((s) => (
                    <span
                      key={s.key}
                      title={`${channelName(s.key)}: ${s.count} (${s.pct}%)`}
                      className={`flex h-full items-center rounded-[4px] px-2 text-footnote font-semibold ${channelColour(s.key)}`}
                      style={{ width: `${s.pct}%` }}
                    >
                      {s.pct >= 12 ? `${s.pct}%` : ''}
                    </span>
                  ))}
              </div>
              <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-footnote text-[var(--label-secondary)]">
                {shares.map((s) => (
                  <li key={s.key} className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-[3px] ${channelColour(s.key)}`} />
                    <span className="text-[var(--label)]">{channelName(s.key)}</span>
                    <span className="serial font-normal">{num(s.count)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        {/* The languages farmers listed in. */}
        <section className={cardCls}>
          <Kicker icon="speak">{t('web.impact.langTitle', 'Languages used')}</Kicker>
          <p className={`mt-2 ${figureCls}`}>{num(data.languages.length)}</p>
          <p className="mt-0.5 text-footnote text-[var(--label-secondary)]">{t('web.impact.langNote', 'The language each selling farmer chose for texts, calls and menus')}</p>
          <ul className="mt-3">
            {data.languages.map((l) => (
              <MeterRow
                key={l.code}
                name={LANGUAGE_NAME[l.code] ?? l.code}
                share={langTotal > 0 ? l.farmers / langTotal : 0}
                figure={tn('web.impact.farmersN', l.farmers, { one: '{count} farmer', other: '{count} farmers' })}
              />
            ))}
          </ul>
        </section>
      </div>

      <div className="mb-4 grid gap-3 lg:grid-cols-2">
        {/* From the deal to the farmer's money. */}
        <section className={cardCls}>
          <Kicker icon="clock">{t('web.impact.payTitle', 'Deal to the farmer’s money')}</Kicker>
          <ul className="mt-3">
            <MeterRow
              name={t('web.impact.toAdvance', 'To the first money')}
              share={(data.payout.advance.medianMs ?? 0) / payoutMax}
              figure={duration(t, data.payout.advance.medianMs)}
            />
            <MeterRow name={t('web.impact.toFull', 'To paid in full')} share={(data.payout.full.medianMs ?? 0) / payoutMax} figure={duration(t, data.payout.full.medianMs)} />
          </ul>
          <p className="mt-2 text-footnote text-[var(--label-secondary)]">
            {t('web.impact.payNote', 'Middle value over {n} trades. The first money is the advance paid at pickup.', { n: data.payout.full.trades })}
          </p>
          {data.demo && (
            <p className="mt-2 flex items-center gap-1.5 text-footnote font-semibold text-[var(--label)]">
              <Glyph name="clock" strokeWidth={2} className="h-4 w-4 text-[var(--accent-text)]" />
              {t('web.impact.demoClocks', 'Demo clocks are sped up: these times are compressed.')}
            </p>
          )}
        </section>

        {/* The agreed price against the published market price. */}
        <section className={cardCls}>
          <Kicker icon="chart">{t('web.impact.priceTitle', 'Agreed price and market price')}</Kicker>
          {axis ? (
            <>
              <ul className="mt-3 grid gap-3">
                {compared.map((p) => {
                  const a = onAxis(p.agreedPerKg, axis);
                  const m = onAxis(p.publishedPerKg, axis);
                  return (
                    <li key={p.commodityCode}>
                      <div className="flex items-baseline justify-between gap-2 text-subhead">
                        <span className="flex items-center gap-1.5 text-[var(--label)]">
                          <CropMark code={p.commodityCode} className="h-4 w-4" />
                          {cropName(p.commodityCode)}
                        </span>
                        <span className="serial text-[var(--label)]">{t('web.impact.gap', '{sign}{pct}%', { sign: p.gapPct > 0 ? '+' : '', pct: p.gapPct })}</span>
                      </div>
                      <div aria-hidden="true" className="relative mt-2 h-4">
                        <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-[var(--separator)]" />
                        <span className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-[var(--label-tertiary)]" style={{ left: `${Math.min(a, m)}%`, width: `${Math.abs(a - m)}%` }} />
                        <span
                          title={`${sourceWord(t, p.source)}: ${ghs(p.publishedPerKg, code)}`}
                          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--label-secondary)] bg-[var(--bg-cell)]"
                          style={{ left: `${m}%` }}
                        />
                        <span
                          title={`${t('web.impact.agreed', 'Agreed on F2M')}: ${ghs(p.agreedPerKg, code)}`}
                          className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--viz-1)] ring-2 ring-[var(--bg-cell)]"
                          style={{ left: `${a}%` }}
                        />
                      </div>
                      <p className="mt-1 text-footnote text-[var(--label-secondary)]">
                        {t('web.impact.priceLine', '{agreed} agreed · {source} {published}, {day}', {
                          agreed: ghs(p.agreedPerKg, code),
                          source: sourceWord(t, p.source),
                          published: ghs(p.publishedPerKg, code),
                          day: shortDate(Date.parse(p.publishedDay), code),
                        })}
                        {p.old && ` · ${t('web.impact.priceOld', 'an older figure')}`}
                      </p>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-footnote text-[var(--label-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--viz-1)]" />
                  {t('web.impact.agreedKg', 'Agreed on F2M, a kg')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full border-2 border-[var(--label-secondary)]" />
                  {t('web.impact.publishedKg', 'Published market price, a kg')}
                </span>
              </p>
              {credits.map((c) => (
                <p key={c} className="mt-1 text-caption1 text-[var(--label-secondary)]">
                  {c}
                </p>
              ))}
            </>
          ) : (
            <p className="mt-3 text-subhead text-[var(--label-secondary)]">
              {comparison === 'simulated'
                ? t('web.impact.priceSimulated', 'Not compared while the trades are made up: a made-up price is never set beside a real market price.')
                : t('web.impact.priceNone', 'No published market price to compare with yet.')}
            </p>
          )}
        </section>
      </div>

      {/* The drivers. */}
      <section className={`${cardCls} mb-4`}>
        <Kicker icon="route">{t('web.impact.driversTitle', 'Drivers')}</Kicker>
        <div className="mt-2 flex flex-wrap gap-x-10 gap-y-3">
          <div>
            <p className={figureCls}>{num(data.drivers.km)}</p>
            <p className="text-footnote text-[var(--label-secondary)]">{t('web.impact.driverKm', 'Kilometres driven')}</p>
          </div>
          <div>
            <p className={figureCls}>{t('web.impact.valueCedis', 'GHS {amount}', { amount: wholeCedis(data.drivers.earnings, locale) })}</p>
            <p className="text-footnote text-[var(--label-secondary)]">{t('web.impact.driverEarnings', 'Paid to drivers')}</p>
          </div>
          <div>
            <p className={figureCls}>{num(data.drivers.trips)}</p>
            <p className="text-footnote text-[var(--label-secondary)]">{t('web.impact.driverTrips', 'Trips')}</p>
          </div>
        </div>
      </section>

      <details className={`${cardCls} group mb-4`}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-subhead font-semibold text-[var(--tint)] [&::-webkit-details-marker]:hidden">
          {t('web.impact.allNumbers', 'All the numbers')}
          <Glyph name="chevronRight" strokeWidth={2} className="h-4 w-4 transition-transform group-open:rotate-90" />
        </summary>
        <dl className="mt-2 divide-y divide-[var(--separator)]">
          {rows.map(([k, v], i) => (
            <div key={i} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-subhead">
              <dt className="text-[var(--label-secondary)]">{k}</dt>
              <dd className="serial text-right text-[var(--label)]">{v}</dd>
            </div>
          ))}
        </dl>
      </details>

      <p className="px-1 text-footnote text-[var(--label-secondary)]">
        {t('web.impact.footer', 'Counted {time}. Totals only: no names, phone numbers or single trades.', { time: dateTime(data.asOf, code) })}
      </p>
    </div>
  );
}
