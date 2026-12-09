import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, cropWord, ghs, intlLocale, shortDate, type Registries } from '../api';
import { DailyBoard } from '../components/DailyBoard';
import { Advice } from '../components/Advice';
import { OutlookCard } from '../components/OutlookCard';
import { cropAccent, CropMark, Glyph } from '../components/engrave';
import { ListRow, RowIcon } from '../components/list';
import { PriceChart, type SeriesPoint } from '../components/PriceChart';
import { PriceHint } from '../components/PriceHint';
import { pillItemCls, SegmentedControl } from '../components/SlidingPill';
import { WatchBox } from '../components/WatchBox';
import { Card, EmptyState, Field, LoadGate, PageHeader, inputCls, textLinkCls } from '../components/ui';
import { useT, type UiLanguage } from '../lib/i18n';
import { useAccount, useOptionalAccount } from '../lib/session';
import { POLL } from '../poll';

type Confidence = 'high' | 'medium' | 'low' | 'reference';
interface Estimate {
  pricePerKg: number;
  lowPerKg: number;
  highPerKg: number;
  confidence: Confidence;
  basis: Partial<Record<'deal' | 'market' | 'ask' | 'offer' | 'request' | 'reference', number>>;
  count: number;
  newestAt: number;
}
interface Trend {
  windowDays: number;
  change: number;
  direction: 'rising' | 'falling' | 'steady';
  currentPerKg?: number;
  previousPerKg?: number;
}
interface Unit {
  code: string;
  name: string;
  kgPerUnit: number;
}
interface CropRow {
  commodityCode: string;
  commodityName: string;
  unit: Unit | null;
  estimate: Estimate | null;
  trend: Trend | null;
  /** Already in the reader's language (the server localises it from ?locale=). */
  trendText: string;
  spark: number[];
  supplyKg: number;
  demandKg: number;
  sellers: number;
  balance: number | null;
}
interface Overview {
  generatedAt: number;
  crops: CropRow[];
}
interface CropDetail {
  commodityCode: string;
  commodityName: string;
  unit: Unit | null;
  estimate: Estimate | null;
  trend30: Trend | null;
  trend90: Trend | null;
  recent: SeriesPoint[];
  history: SeriesPoint[];
  markets: Array<{ market: string; regionCode: string | null; pricePerKg: number; observedAt: number; kind: 'report' | 'reference' }>;
  /** text is localised by the server from ?locale=. */
  outlook: { text: string | null; peakMonth: number; lowMonth: number; years: number } | null;
  whereItIs: Array<{ regionCode: string; regionName: string; supplyKg: number; sellers: number; demandKg: number; buyers: number; balance: number | null }>;
}

const DAY = 86_400_000;
const kgFmt = (kg: number, code: string) => kg.toLocaleString(intlLocale(code), { maximumFractionDigits: 0 });
/** "today", "yesterday", "3 days ago", in the reader's language. */
const ageText = ({ t, tn }: Pick<UiLanguage, 't' | 'tn'>, ms: number) => {
  const d = Math.max(0, Math.round((Date.now() - ms) / DAY));
  return d === 0
    ? t('web.prices.ageToday', 'today')
    : d === 1
      ? t('web.prices.ageYesterday', 'yesterday')
      : tn('web.prices.ageDays', d, { one: '{count} day ago', other: '{count} days ago' });
};
/** The query string for a price call: the region if one is picked, and the
 *  reader's language so trendText and the outlook come back in it. */
const priceQuery = (regionCode: string, locale: string) => {
  const p = new URLSearchParams();
  if (regionCode) p.set('regionCode', regionCode);
  p.set('locale', locale);
  return `?${p.toString()}`;
};
const signedPct = (trend: Trend) =>
  `${trend.direction === 'rising' ? '+' : trend.direction === 'falling' ? '−' : ''}${Math.round(Math.abs(trend.change) * 100)}%`;

/** For a signed-in price reporter only: a way to the page where they send prices. The server says who is one. */
function ReporterLink() {
  const { t } = useT();
  const { signedIn } = useAccount();
  const me = useQuery({
    queryKey: ['price-reporter-me'],
    queryFn: () => api<{ kind: string; status: string }>('/api/prices/reporter/me'),
    enabled: signedIn,
    retry: false,
    staleTime: 10 * 60_000,
  });
  if (!me.data) return null;
  return (
    <p className="mb-6 text-subhead text-[var(--label)]">
      {t('web.prices.reporterNote', 'You send market prices for F2M.')}{' '}
      <Link to="/report-price" viewTransition className={`${textLinkCls} inline-flex min-h-11 items-center font-semibold text-[var(--tint)]`}>
        {t('web.prices.reporterLink', 'Report a price')}
      </Link>
    </p>
  );
}

/** Direction as an arrow plus words: never colour alone, and no good/bad colour — rising is good news to a seller and bad news to a buyer. */
function TrendMark({ trend, text }: { trend: Trend | null; text: string }) {
  if (!trend) return null;
  const arrow = trend.direction === 'rising' ? '↑' : trend.direction === 'falling' ? '↓' : '→';
  return (
    <span className="inline-flex items-baseline gap-1 text-subhead font-semibold text-[var(--label)]">
      <span aria-hidden="true" className="serial">
        {arrow}
      </span>
      {text}
    </span>
  );
}

/** A Title 2 header outside a white group of rows (the Card pattern, for lists). */
function RowGroup({ title, children, label }: { title: string; children: ReactNode; label?: string }) {
  return (
    <section className="mb-8" aria-label={label}>
      <h2 className="mb-2 text-title2 text-[var(--label)]">{title}</h2>
      <div className="certificate overflow-hidden">{children}</div>
    </section>
  );
}

export function PricesPage() {
  const i18n = useT();
  const { t, tn, code } = i18n;
  // The crop and the region live in the address (?crop=MAIZE&region=UPPER_EAST),
  // so refresh, Back and a shared link all keep the view.
  const [params, setParams] = useSearchParams();
  const regionCode = params.get('region') ?? '';
  const selected = params.get('crop');
  const setView = (next: { crop?: string | null; region?: string }) => {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next.crop !== undefined) {
          if (next.crop) p.set('crop', next.crop);
          else p.delete('crop');
        }
        if (next.region !== undefined) {
          if (next.region) p.set('region', next.region);
          else p.delete('region');
        }
        return p;
      },
      { replace: true },
    );
  };
  const setRegionCode = (region: string) => setView({ region });
  const setSelected = (crop: string) => setView({ crop });

  const { data: registries } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries'), staleTime: 5 * 60_000 });
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['price-overview', regionCode, code],
    queryFn: () => api<Overview>(`/api/prices/overview${priceQuery(regionCode, code)}`),
    refetchInterval: POLL.slow,
  });

  // Open on the crop with the most to say, unless the link named one we know.
  useEffect(() => {
    if (data && (!selected || !data.crops.some((c) => c.commodityCode === selected))) {
      const first = [...data.crops].sort((a, b) => (b.estimate?.count ?? 0) - (a.estimate?.count ?? 0))[0];
      if (first) setSelected(first.commodityCode);
    }
  }, [data, selected]);

  const header = (
    <PageHeader
      title={t('web.tab.prices', 'Prices')}
      summary={t(
        'web.prices.subtitleLive',
        'What each crop is fetching now, which way it is moving, and who has it or wants it. Updated as deals and listings happen.',
      )}
    />
  );

  if (!data) {
    return (
      <div>
        {header}
        <LoadGate isError={isError} error={error} retrying={isFetching} onRetry={() => void refetch()} label={t('web.prices.loadLabel', 'market prices')} />
      </div>
    );
  }

  if (data.crops.length === 0) {
    return (
      <div>
        {header}
        <EmptyState
          icon={<Glyph name="scale" />}
          title={t('web.prices.emptyTitle', 'No prices yet')}
          body={t('web.prices.emptyBody', 'Prices show here as soon as the first market reports them.')}
        />
      </div>
    );
  }

  const withData = data.crops.filter((c) => c.estimate && c.estimate.confidence !== 'reference');
  const movers = data.crops.filter((c) => c.trend).sort((a, b) => Math.abs(b.trend!.change) - Math.abs(a.trend!.change));
  // Only a crop buyers want more of than is listed is "scarce"; otherwise name the one most wanted.
  const wanted = data.crops.filter((c) => c.balance !== null).sort((a, b) => a.balance! - b.balance!)[0];
  const tightest = wanted && wanted.balance! < 1 ? wanted : undefined;
  const mostWanted = tightest ? undefined : data.crops.filter((c) => c.demandKg > 0).sort((a, b) => b.demandKg - a.demandKg)[0];
  const newest = Math.max(0, ...data.crops.map((c) => c.estimate?.newestAt ?? 0));
  const pick = (cropCode: string) => {
    setSelected(cropCode);
    // On a phone the detail sits below every crop: bring it into view.
    requestAnimationFrame(() => {
      const el = document.getElementById('crop-detail');
      if (!el || el.getBoundingClientRect().top < window.innerHeight * 0.6) return;
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    });
  };

  return (
    <div>
      {header}

      <div className="mb-6 flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="w-full sm:w-72">
          <Field label={t('web.prices.region', 'Where')}>
            <select className={inputCls} value={regionCode} onChange={(e) => setRegionCode(e.target.value)}>
              <option value="">{t('web.prices.allGhana', 'All of Ghana')}</option>
              {(registries?.regions ?? []).map((r) => (
                <option key={r.code} value={r.code}>
                  {r.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="flex items-center gap-1.5 pb-3 text-footnote text-[var(--label-secondary)]" aria-live="polite">
          <Glyph name="clock" className="h-4 w-4 shrink-0" />
          {newest > 0
            ? t('web.prices.newestReading', 'Newest reading {when}', { when: ageText(i18n, newest) })
            : t('web.prices.noLiveReadings', 'No live readings yet. Showing reference prices.')}
        </p>
      </div>

      <ReporterLink />

      <DailyBoard regionCode={regionCode} onPick={pick} />

      <section aria-label={t('web.prices.glance', 'At a glance')} className="certificate mb-8 grid grid-cols-2 gap-x-4 gap-y-5 p-4 sm:p-5 lg:grid-cols-4">
        <Kpi
          label={t('web.prices.kpiLive', 'Crops with live prices')}
          value={`${withData.length} / ${data.crops.length}`}
          sub={t('web.prices.kpiLiveSub', 'backed by recent deals or reports')}
        />
        <Kpi
          label={t('web.prices.kpiMover', 'Biggest move')}
          value={movers[0] ? signedPct(movers[0].trend!) : t('web.prices.kpiNone', 'None yet')}
          sub={
            movers[0]
              ? tn('web.prices.kpiMoverSub', movers[0].trend!.windowDays, { one: '{crop}, {count} day', other: '{crop}, {count} days' }, { crop: movers[0].commodityName })
              : t('web.prices.kpiMoverNone', 'needs two months of readings')
          }
        />
        <Kpi
          label={tightest ? t('web.prices.kpiTight', 'Scarcest right now') : t('web.prices.kpiWanted', 'Most wanted')}
          value={(tightest ?? mostWanted)?.commodityName ?? t('web.prices.kpiNone', 'None yet')}
          sub={
            tightest || mostWanted
              ? t('web.prices.kpiTightSub', 'buyers want {want} kg, {have} kg listed', {
                  want: kgFmt((tightest ?? mostWanted)!.demandKg, code),
                  have: kgFmt((tightest ?? mostWanted)!.supplyKg, code),
                })
              : t('web.prices.kpiTightNone', 'no open buyer requests')
          }
        />
        <Kpi
          label={t('web.prices.kpiSupply', 'Listed for sale')}
          value={t('web.prices.kgValue', '{kg} kg', { kg: kgFmt(data.crops.reduce((s, c) => s + c.supplyKg, 0), code) })}
          sub={tn('web.prices.kpiSupplySellers', data.crops.reduce((s, c) => s + c.sellers, 0), { one: 'from {count} seller', other: 'from {count} sellers' })}
        />
      </section>

      <div className="grid gap-x-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
        <RowGroup title={t('web.prices.todayTitle', 'Today’s prices')}>
          {data.crops.map((c) => {
            const on = c.commodityCode === selected;
            const accent = cropAccent(c.commodityCode);
            return (
              <ListRow
                key={c.commodityCode}
                onClick={() => pick(c.commodityCode)}
                pressed={on}
                accessory={on ? 'check' : undefined}
                leading={
                  <RowIcon wash={accent.wash} ink={accent.ink}>
                    <CropMark code={c.commodityCode} />
                  </RowIcon>
                }
                record
                title={
                  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                    {c.commodityName}
                    <ConfidenceChip level={c.estimate?.confidence ?? null} />
                  </span>
                }
                subtitle={
                  <>
                    {c.trend && (
                      <span className="block">
                        <TrendMark trend={c.trend} text={c.trendText} />
                      </span>
                    )}
                    <span className="block">
                      {t('web.prices.supplyDemand', '{have} kg listed · {want} kg wanted', { have: kgFmt(c.supplyKg, code), want: kgFmt(c.demandKg, code) })}
                    </span>
                  </>
                }
                trailing={
                  // Not right-aligned inside: with large text the value wraps under the name and reads from the left.
                  <span>
                    {c.estimate ? (
                      <>
                        <span className="serial block whitespace-nowrap text-body text-[var(--label)]">
                          {t('web.prices.perKgValue', '{price} / kg', { price: ghs(c.estimate.pricePerKg, code) })}
                        </span>
                        {c.unit && (
                          <span className="block text-subhead text-[var(--label-secondary)]">
                            {t('web.prices.perUnit', '{price} per {unit}', {
                              price: ghs(Math.round(c.estimate.pricePerKg * c.unit.kgPerUnit), code),
                              unit: cropWord(c.unit.name, code),
                            })}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-subhead text-[var(--label-secondary)]">{t('web.prices.noPrice', 'No recent price yet')}</span>
                    )}
                  </span>
                }
              />
            );
          })}
        </RowGroup>

        {selected && data.crops.some((c) => c.commodityCode === selected) && (
          <div id="crop-detail" className="min-w-0 scroll-mt-24">
            <CropPanel code={selected} regionCode={regionCode} />
          </div>
        )}
      </div>
    </div>
  );
}

/** How much to trust a price, as a neutral capsule (--label-secondary-strong on a fill: 5.90). */
function ConfidenceChip({ level }: { level: Confidence | null }) {
  const { t } = useT();
  const text =
    level === 'high'
      ? t('web.prices.confHigh', 'Live')
      : level === 'medium'
        ? t('web.prices.confMedium', 'Fairly recent')
        : level === 'low'
          ? t('web.prices.confLow', 'Few reports')
          : level === 'reference'
            ? t('web.prices.confReference', 'Reference only')
            : t('web.prices.confNone', 'No data');
  return (
    <span className="stamp inline-flex min-h-6 items-center whitespace-nowrap bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
      {text}
    </span>
  );
}

function CropPanel({ code, regionCode }: { code: string; regionCode: string }) {
  const i18n = useT();
  const { t, tn } = i18n;
  const account = useOptionalAccount();
  const adviceAudience = account?.role === 'farmer' ? 'farmer' : account?.role === 'buyer' ? 'buyer' : '';
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['price-crop', code, regionCode, i18n.code],
    queryFn: () => api<CropDetail>(`/api/prices/crop/${encodeURIComponent(code)}${priceQuery(regionCode, i18n.code)}`),
    refetchInterval: POLL.slow,
  });
  const [side, setSide] = useState<'sell' | 'buy'>('sell');
  const [typed, setTyped] = useState('');
  const [range, setRange] = useState<'recent' | 'history'>('recent');

  if (!data) {
    return (
      <LoadGate
        isError={isError}
        error={error}
        retrying={isFetching}
        onRetry={() => void refetch()}
        label={t('web.prices.loadLabel', 'market prices')}
      />
    );
  }
  const e = data.estimate;
  const longHasRecent = data.history.some((p) => p.t > Date.now() - 365 * DAY);
  const lastHistory = data.history[data.history.length - 1];
  const typedPesewas = typed.trim() && Number(typed) > 0 ? Math.round(Number(typed) * 100) : null;
  const basisText = e
    ? Object.entries(e.basis)
        .filter(([, n]) => n)
        .map(([k, n]) => BASIS_WORD(tn, k, n as number))
        .join(', ')
    : '';
  // Two real series: weekly over four months, monthly over six years. Only
  // the ranges the server keeps are offered; a range with one reading is not.
  const hasRecent = data.recent.length > 1;
  const hasHistory = data.history.length > 1;
  const shown: 'recent' | 'history' | null = hasRecent && hasHistory ? range : hasRecent ? 'recent' : hasHistory ? 'history' : null;

  return (
    <section aria-label={data.commodityName}>
      <div className="certificate mb-8 space-y-4 p-4 sm:p-5">
        {/* The answer first: the price in Title 2, then the trend with its arrow. */}
        {e ? (
          <div>
            <h2 className="text-title2 text-[var(--label)]">
              {t('web.prices.answerKg', '{crop}: {price} a kg', { crop: data.commodityName, price: ghs(e.pricePerKg, i18n.code) })}
            </h2>
            {(data.trend30 || data.trend90) && (
              <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                {data.trend30 && <TrendMark trend={data.trend30} text={`${signedPct(data.trend30)} ${t('web.prices.in30', 'in 30 days')}`} />}
                {data.trend90 && (
                  <span className="text-subhead text-[var(--label-secondary)]">{`${signedPct(data.trend90)} ${t('web.prices.in90', 'in 90 days')}`}</span>
                )}
              </p>
            )}
            <p className="mt-1 text-subhead text-[var(--label-secondary)]">
              {t('web.prices.usually', 'Usually {low} – {high}', { low: ghs(e.lowPerKg, i18n.code), high: ghs(e.highPerKg, i18n.code) })}
              {data.unit &&
                ` · ${t('web.prices.perUnit', '{price} per {unit}', {
                  price: ghs(Math.round(e.pricePerKg * data.unit.kgPerUnit), i18n.code),
                  unit: cropWord(data.unit.name, i18n.code),
                })}`}
            </p>
          </div>
        ) : (
          <div>
            <h2 className="text-title2 text-[var(--label)]">{data.commodityName}</h2>
            <p className="mt-1 text-subhead text-[var(--label-secondary)]">
              {t(
                'web.prices.noPriceLong',
                'There is no recent price for this crop yet. It appears as soon as someone lists it, bids or reports a market price.',
              )}
            </p>
          </div>
        )}

        {e && (
          <p className="text-footnote leading-relaxed text-[var(--label-secondary)]">
            {t('web.prices.basedOn', 'Based on {basis}. Newest {when}.', { basis: basisText, when: ageText(i18n, e.newestAt) })}
            {e.confidence === 'reference' && ` ${t('web.prices.referenceWarn', 'These are placeholder reference prices, not live ones.')}`}
          </p>
        )}

        <OutlookCard commodityCode={code} regionCode={regionCode} />

        <Advice
          path={`/api/prices/crop/${encodeURIComponent(code)}/advice?x=1${adviceAudience ? `&audience=${adviceAudience}` : ''}${regionCode ? `&regionCode=${encodeURIComponent(regionCode)}` : ''}`}
          queryKey={['crop', code, regionCode, adviceAudience]}
          title={t('web.advice.cropTitle', 'Good to know about this crop')}
        />

        {hasRecent && hasHistory && (
          <SegmentedControl watch={range} role="group" aria-label={t('web.prices.rangeLabel', 'How far back')} className="w-full sm:w-auto sm:max-w-sm">
            {(['recent', 'history'] as const).map((r) => (
              <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)} className={pillItemCls(range === r)}>
                {r === 'recent' ? t('web.prices.rangeRecent', '4 months') : t('web.prices.rangeHistory', '6 years')}
              </button>
            ))}
          </SegmentedControl>
        )}

        {shown === 'recent' && <PriceChart points={data.recent} bucketDays={7} label={t('web.prices.chartRecent', 'Last four months, weekly')} />}
        {shown === 'history' && (
          <div>
            <PriceChart points={data.history} bucketDays={30} long label={t('web.prices.chartHistory', 'Six years, monthly')} />
            {!longHasRecent && lastHistory && (
              <p className="mt-2 text-footnote leading-relaxed text-[var(--label-secondary)]">
                {t(
                  'web.prices.historyEnds',
                  'The official market history ends {date}. Prices then were lower across the board, so use it for the shape of the year, not today’s level.',
                  {
                    date: new Date(lastHistory.t).toLocaleDateString(intlLocale(i18n.code), { month: 'long', year: 'numeric' }),
                  },
                )}
              </p>
            )}
          </div>
        )}
        {shown === null && e && (
          <p className="text-footnote text-[var(--label-secondary)]">
            {t('web.prices.chartThin', 'A chart appears once there are readings in two different weeks.')}
          </p>
        )}
      </div>

      <Card title={t('web.prices.checkTitle', 'Check a price')}>
        <div className="space-y-4">
          <SegmentedControl watch={side} role="group" aria-label={t('web.prices.iAm', 'I am')} className="w-full">
            {(['sell', 'buy'] as const).map((s) => (
              <button key={s} type="button" aria-pressed={side === s} onClick={() => setSide(s)} className={pillItemCls(side === s)}>
                {s === 'sell' ? t('web.prices.selling', 'Selling') : t('web.prices.buying', 'Buying')}
              </button>
            ))}
          </SegmentedControl>
          <Field
            label={
              data.unit
                ? t('web.prices.priceUnitLabel', 'Price per {unit} (GHS)', { unit: cropWord(data.unit.name, i18n.code) })
                : t('web.prices.priceKgLabel', 'Price per kg (GHS)')
            }
          >
            <input className={`${inputCls} serial`} inputMode="decimal" value={typed} onChange={(ev) => setTyped(ev.target.value)} placeholder="0.00" />
          </Field>
          <PriceHint commodityCode={code} unitCode={data.unit?.code ?? null} price={typedPesewas} side={side} />
        </div>
      </Card>

      <RowGroup title={t('web.prices.whereTitle', 'Where it is, where it is wanted')} label={t('web.prices.whereCaption', 'Kilograms listed and requested, by region')}>
        {data.whereItIs.length === 0 ? (
          <ListRow title={<span className="text-[var(--label-secondary)]">{t('web.prices.whereNone', 'Nobody has listed or asked for this crop right now.')}</span>} />
        ) : (
          data.whereItIs.map((r) => (
            <ListRow
              key={r.regionCode}
              title={
                <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                  {r.regionName}
                  {r.balance !== null && r.balance < 1 && (
                    <span className="stamp inline-flex min-h-6 items-center bg-[var(--orange-wash)] px-2 py-0.5 text-footnote text-[var(--orange)]">
                      {t('web.prices.scarce', 'short')}
                    </span>
                  )}
                </span>
              }
              subtitle={
                <>
                  {tn('web.prices.sellersCount', r.sellers, { one: '{count} seller', other: '{count} sellers' })}
                  {' · '}
                  {tn('web.prices.buyersCount', r.buyers, { one: '{count} buyer', other: '{count} buyers' })}
                </>
              }
              trailing={
                <span>
                  <span className="serial block whitespace-nowrap text-body text-[var(--label)]">
                    {t('web.prices.listedKg', '{kg} kg listed', { kg: kgFmt(r.supplyKg, i18n.code) })}
                  </span>
                  <span className="serial block whitespace-nowrap text-subhead font-normal text-[var(--label-secondary)]">
                    {t('web.prices.wantedKg', '{kg} kg wanted', { kg: kgFmt(r.demandKg, i18n.code) })}
                  </span>
                </span>
              }
            />
          ))
        )}
      </RowGroup>

      <Card title={t('web.alerts.title', 'Alerts')}>
        {account ? (
          <WatchBox commodityCode={code} commodityName={data.commodityName} />
        ) : (
          // A visitor: no alert calls at all, just the way in and back here.
          <p className="text-body text-[var(--label)]">
            <Link
              to={`/login?next=${encodeURIComponent(`/prices?crop=${code}${regionCode ? `&region=${regionCode}` : ''}`)}`}
              className={`${textLinkCls} inline-flex min-h-11 items-center text-[var(--tint)]`}
            >
              {t('web.prices.signInAlerts', 'Sign in to get price alerts')}
            </Link>
          </p>
        )}
      </Card>

      <RowGroup title={t('web.prices.byMarket', 'By market')} label={t('web.prices.marketCaption', 'Latest price per kg at each market')}>
        {data.markets.length === 0 ? (
          <ListRow title={<span className="text-[var(--label-secondary)]">{t('web.prices.noMarkets', 'No market has reported this crop recently.')}</span>} />
        ) : (
          data.markets.map((m) => (
            <ListRow
              key={m.market}
              title={m.market}
              subtitle={
                <>
                  {t('web.prices.seenOn', 'Seen {date}', { date: shortDate(m.observedAt, i18n.code) })}
                  {m.kind === 'reference' && ` · ${t('web.prices.refTag', 'reference')}`}
                </>
              }
              trailing={
                <span className="serial whitespace-nowrap text-body text-[var(--label)]">
                  {t('web.prices.perKgValue', '{price} / kg', { price: ghs(m.pricePerKg, i18n.code) })}
                </span>
              }
            />
          ))
        )}
      </RowGroup>
    </section>
  );
}

/** One figure in the "at a glance" group: its name, the value in Title 2, and what it rests on. */
function Kpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="min-w-0">
      <p className="text-footnote font-semibold text-[var(--label-secondary)]">{label}</p>
      <p className="serial mt-1 break-words text-title2 text-[var(--label)]">{value}</p>
      <p className="mt-0.5 text-footnote text-[var(--label-secondary)]">{sub}</p>
    </div>
  );
}

/** "1 deal", "2 deals": each kind of price reading, counted in the reader's plural rules. */
function BASIS_WORD(tn: UiLanguage['tn'], kind: string, n: number): string {
  switch (kind) {
    case 'deal':
      return tn('web.prices.basisDeal', n, { one: '{count} deal', other: '{count} deals' });
    case 'market':
      return tn('web.prices.basisMarket', n, { one: '{count} market report', other: '{count} market reports' });
    case 'ask':
      return tn('web.prices.basisAsk', n, { one: '{count} asking price', other: '{count} asking prices' });
    case 'offer':
      return tn('web.prices.basisOffer', n, { one: '{count} offer', other: '{count} offers' });
    case 'request':
      return tn('web.prices.basisRequest', n, { one: '{count} buyer request', other: '{count} buyer requests' });
    default:
      return tn('web.prices.basisRef', n, { one: '{count} reference quote', other: '{count} reference quotes' });
  }
}
