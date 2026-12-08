import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { RatingLine } from '../components/Ratings';
import { VerificationBadge } from '../components/VerificationBadge';
import { api, ApiError, cropWord, ghs, intlLocale, placeName, sellerName, shortDate, type Registries, type MarketLot } from '../api';
import { POLL } from '../poll';
import { cedis, LotBidSheet, wholeUnitsLeft } from '../components/LotBidForm';
import { CropMark, cropAccent, cropPhoto, Glyph } from '../components/engrave';
import { ListCell, ListRow, ListSection, RowIcon, SectionHeader } from '../components/list';
import { SheetFrame } from '../components/Sheets';
import { SegmentedControl, pillItemCls } from '../components/SlidingPill';
import {
  btnCls,
  btnGhostCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  EmptyState,
  errorText,
  GradeBadge,
  gradeWord,
  greetingFor,
  LoadGate,
  PageHeader,
  pushNav,
  quietBtnCls,
  RadioCard,
  searchInputCls,
  toast,
} from '../components/ui';
import { useT } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { useAccount } from '../lib/session';
import { useScrolled } from '../lib/useScrolled';
import { PoolBuilder } from './Consolidate';

type SortKey = 'newest' | 'nearest' | 'largest' | 'cheapest';
type Perish = 'all' | 'perishable' | 'storable';
const DAY = 86_400_000;

/**
 * A market lot as the server now sends it. `qualityDeclared` is false for a
 * short voice listing: the farmer named no grade, so the lot shows "Not yet
 * graded" (neutral) and never a grade seal. Older servers leave it out.
 */
export type Lot = MarketLot & { qualityDeclared?: boolean };
/** True only when the farmer actually declared a grade. */
export const hasDeclaredGrade = (l: Lot): boolean => l.qualityDeclared !== false;

/**
 * The price per kg a buyer would actually pay: the unit price shown on the
 * card divided by the unit's weight. The "cheapest per kg" sort and the
 * "≈ GHS x per kg" line both use this, so they always agree.
 */
function perKgOf(l: MarketLot): number | null {
  if (l.pricePerUnit !== null && l.kgPerUnit > 0) return Math.round(l.pricePerUnit / l.kgPerUnit);
  return l.pricePerKg;
}

/** A lot photo: fades in over the placeholder once loaded, at once if it
 *  was cached. The first cards on screen load first. */
function LotPhoto({ src, alt, priority }: { src: string; alt: string; priority: boolean }) {
  const ref = useRef<HTMLImageElement>(null);
  const [state, setState] = useState<'cached' | 'loading' | 'loaded'>('loading');
  useLayoutEffect(() => {
    if (ref.current?.complete && ref.current.naturalWidth > 0) setState('cached');
  }, [src]);
  return (
    <img
      ref={ref}
      src={src}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      decoding="async"
      onLoad={() => setState((s) => (s === 'cached' ? s : 'loaded'))}
      className={`h-full w-full object-cover ${state === 'cached' ? '' : `photo-fade ${state === 'loaded' ? 'is-loaded' : ''}`}`}
    />
  );
}

/**
 * A label over a photo: 12/600 white on solid black at 60% (5.74:1 even over
 * a white photo). Never blurred. (Dark-mode note: black and white are kept on
 * purpose; photos are never dimmed.)
 */
const photoCapsuleCls = 'inline-flex items-center rounded-full bg-black/60 px-2 py-0.5 text-[12px] font-semibold leading-4 text-white';

/** "Not yet graded": neutral, with no grade seal or colour (owner decision, short voice listing). */
export function NotGradedBadge() {
  const { t } = useT();
  return (
    <span className="stamp inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
      {t('web.market.notGraded', 'Not yet graded')}
    </span>
  );
}

interface FilterState {
  crops: Set<string>;
  grades: Set<string>;
  perish: Perish;
  maxKm: number;
}

/** The filter groups, as grouped rows inside the Filters sheet. */
function FilterPanel({
  registries,
  registriesFailed,
  registriesFetching,
  onRetryRegistries,
  f,
  toggleCrop,
  toggleGrade,
  setPerish,
  setMaxKm,
}: {
  registries: Registries | undefined;
  registriesFailed: boolean;
  registriesFetching: boolean;
  onRetryRegistries: () => void;
  f: FilterState;
  toggleCrop: (code: string) => void;
  toggleGrade: (g: string) => void;
  setPerish: (v: Perish) => void;
  setMaxKm: (km: number) => void;
}) {
  const { t } = useT();
  const uid = useId();
  return (
    <div>
      <ListSection header={t('web.market.fCrop', 'Crop')}>
        {registriesFailed && !registries ? (
          <ListCell>
            <p className="text-subhead text-[var(--label-secondary)]">{t('web.market.cropsFailed', 'Could not load the crop list.')}</p>
            <button
              type="button"
              className={`${btnGhostCls} mt-2`}
              onClick={onRetryRegistries}
              aria-disabled={registriesFetching || undefined}
              aria-busy={registriesFetching || undefined}
            >
              <BusyLabel busy={registriesFetching} label={t('web.market.tryAgain', 'Try again')} busyLabel={t('web.market.retrying', 'Retrying…')} />
            </button>
          </ListCell>
        ) : (
          (registries?.commodities ?? []).map((c) => {
            const accent = cropAccent(c.code);
            const photo = cropPhoto(c.code);
            const on = f.crops.has(c.code);
            return (
              <ListRow
                key={c.code}
                title={c.name}
                pressed={on}
                onClick={() => toggleCrop(c.code)}
                accessory={on ? 'check' : <span aria-hidden className="block h-5 w-5" />}
                leading={
                  photo ? (
                    <img src={photo} alt="" className="h-[30px] w-[30px] shrink-0 rounded-tile object-cover" />
                  ) : (
                    <RowIcon wash={accent.wash} ink={accent.ink}>
                      <CropMark code={c.code} />
                    </RowIcon>
                  )
                }
              />
            );
          })
        )}
      </ListSection>

      <section className="mb-8">
        <SectionHeader id={`${uid}-perish`}>{t('web.market.fKeeps', 'Keeps how long')}</SectionHeader>
        <div role="radiogroup" aria-labelledby={`${uid}-perish`} className="certificate overflow-hidden">
          {(
            [
              ['all', t('web.market.fKeepsAll', 'Any')],
              ['perishable', t('web.market.fPerishable', 'Spoils fast')],
              ['storable', t('web.market.fStorable', 'Keeps well')],
            ] as const
          ).map(([value, label]) => (
            <RadioCard
              key={value}
              name={`${uid}-perish-choice`}
              value={value}
              checked={f.perish === value}
              onChange={() => setPerish(value)}
              title={label}
            />
          ))}
        </div>
      </section>

      <ListSection header={t('web.market.fDistance', 'Distance from you')}>
        <ListCell>
          <p className="serial text-title3 text-[var(--label)]" aria-hidden="true">
            {f.maxKm >= 700 ? t('web.market.anyDistance', 'Any distance') : t('web.market.km', '{km} km', { km: f.maxKm })}
          </p>
          <input
            type="range"
            aria-label={t('web.market.fDistanceAria', 'Furthest distance in kilometres')}
            aria-valuetext={t('web.market.km', '{km} km', { km: f.maxKm })}
            min={50}
            max={700}
            step={10}
            value={f.maxKm}
            onChange={(e) => setMaxKm(Number(e.target.value))}
            className="mt-2 h-11 w-full accent-[var(--tint)]"
          />
          <div className="serial flex justify-between text-caption1 text-[var(--label-secondary)]">
            <span>{t('web.market.km', '{km} km', { km: 50 })}</span>
            <span>{t('web.market.km', '{km} km', { km: 700 })}</span>
          </div>
        </ListCell>
      </ListSection>

      <ListSection
        header={t('web.market.fGrade', 'Grade the farmer gave')}
        footer={t('web.market.fGradeNote', 'Lots listed by a short phone call have no grade yet. A grade filter hides them.')}
      >
        {(['A', 'B', 'C'] as const).map((g) => {
          const on = f.grades.has(g);
          return (
            <ListRow
              key={g}
              title={gradeWord(g, t)}
              pressed={on}
              onClick={() => toggleGrade(g)}
              leading={<GradeBadge grade={g} />}
              accessory={on ? 'check' : <span aria-hidden className="block h-5 w-5" />}
            />
          );
        })}
      </ListSection>
    </div>
  );
}

/** A chip in the filter row: gray at rest; active ones are the green wash with a cross. */
const chipCls =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--fill)] px-3.5 text-subhead font-medium text-[var(--label)] transition-[background-color,scale] hover:bg-[var(--fill-strong)] active:bg-[var(--fill-strong)] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-[34px]';
const chipOnCls =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--tint-wash)] pl-3.5 pr-3 text-subhead font-medium text-[var(--tint-strong)] transition-[background-color,scale] hover:bg-[var(--tint-wash-pressed)] active:bg-[var(--tint-wash-pressed)] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-[34px]';

export function MarketplacePage() {
  const { t, tn, code } = useT();
  const { account } = useAccount();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawQ = searchParams.get('q') ?? '';
  const q = rawQ.trim().toLowerCase();
  const mode = searchParams.get('mode') === 'pool' ? 'pool' : 'browse';
  const scrolled = useScrolled(4);

  const {
    data: registries,
    isError: registriesFailed,
    isFetching: registriesFetching,
    refetch: refetchRegistries,
  } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const {
    data,
    dataUpdatedAt,
    isPending: lotsQueryPending,
    isError: lotsError,
    error: lotsErr,
    isFetching: lotsFetching,
    refetch: refetchLots,
  } = useQuery({
    queryKey: ['market-lots'],
    queryFn: () => api<{ lots: Lot[] }>('/api/market/lots'),
    refetchInterval: POLL.ambient,
  });
  // react-query v5 leaves a failed first fetch not pending and without data:
  // that is a failure to say so, never an empty market.
  const lotsFailed = !data && lotsError;
  const lotsPending = lotsQueryPending && !lotsFailed;

  // Filters live in the URL (?crop=MAIZE,RICE&grade=A&km=300&type=perishable&sort=nearest),
  // so refresh, Back/Forward and a shared link all keep the buyer's view.
  // Each setter edits the latest params (functional update), so several in
  // a row ("Clear all") never overwrite one another.
  const listParam = (key: string) => new Set((searchParams.get(key) ?? '').split(',').filter(Boolean));
  const crops = listParam('crop');
  const grades = listParam('grade');
  const perishRaw = searchParams.get('type');
  const perish: Perish = perishRaw === 'perishable' || perishRaw === 'storable' ? perishRaw : 'all';
  const kmRaw = Number(searchParams.get('km'));
  const maxKm = kmRaw >= 50 && kmRaw <= 700 ? kmRaw : 700;
  const sortRaw = searchParams.get('sort');
  const sort: SortKey = sortRaw === 'nearest' || sortRaw === 'largest' || sortRaw === 'cheapest' ? sortRaw : 'newest';
  const setParams = (edits: Record<string, string | null>) =>
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(edits)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );
  const setParam = (key: string, value: string | null) => setParams({ [key]: value });
  const setCrops = (next: Set<string>) => setParam('crop', [...next].join(',') || null);
  const setGrades = (next: Set<string>) => setParam('grade', [...next].join(',') || null);
  const setPerish = (v: Perish) => setParam('type', v === 'all' ? null : v);
  const setMaxKm = (km: number) => setParam('km', km >= 700 ? null : String(km));
  const setSort = (k: SortKey) => setParam('sort', k === 'newest' ? null : k);
  const clearFilters = () => setParams({ crop: null, grade: null, type: null, km: null });
  // From the empty result: the search counts too, since it may be what hides everything.
  const clearAll = () => setParams({ crop: null, grade: null, type: null, km: null, q: null });

  // Lots already on screen do not animate again when the list refetches.
  // (first-seen time, so a re-render mid-animation keeps the class until it ends).
  const seenLots = useRef(new Map<string, number>());
  useEffect(() => {
    const now = Date.now();
    for (const l of data?.lots ?? []) if (!seenLots.current.has(l.id)) seenLots.current.set(l.id, now);
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = crops.size + grades.size + (perish !== 'all' ? 1 : 0) + (maxKm < 700 ? 1 : 0);

  const all = data?.lots ?? [];
  const lots = useMemo(() => {
    const filtered = all.filter((l) => {
      if (crops.size && !crops.has(l.commodityCode)) return false;
      if (perish !== 'all' && l.clockType !== perish) return false;
      if (l.distanceKm > maxKm) return false;
      // A lot with no declared grade never passes a grade filter.
      if (grades.size && (!hasDeclaredGrade(l) || !grades.has(l.declaredBand))) return false;
      if (q) {
        const hay = `${l.commodityName} ${l.farmerName ?? ''} ${l.regionName} ${l.district ?? ''} ${l.community ?? ''} ${l.lotCode}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const by: Record<SortKey, (a: Lot, b: Lot) => number> = {
      newest: (a, b) => b.createdAt - a.createdAt,
      nearest: (a, b) => a.distanceKm - b.distanceKm,
      largest: (a, b) => b.remainingKg - a.remainingKg,
      cheapest: (a, b) => (perKgOf(a) ?? Infinity) - (perKgOf(b) ?? Infinity),
    };
    return [...filtered].sort(by[sort]);
    // crops/grades/perish/maxKm/sort all derive from searchParams.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, searchParams, q]);

  // ?bid=<lotId> opens the offer sheet for that lot (links from a lot's history).
  // The list holds only the newest lots, so a lot not in it is asked for by id
  // (GET /api/market/lots/:id): a 404 means it is off the market.
  const bidId = mode === 'browse' ? searchParams.get('bid') : null;
  const lastBidLot = useRef<Lot | null>(null);
  const foundBid = bidId ? (all.find((l) => l.id === bidId) ?? null) : null;
  const heldBid = bidId && lastBidLot.current?.id === bidId ? lastBidLot.current : null;
  const lookUp = Boolean(bidId && data && !foundBid && !heldBid);
  const single = useQuery({
    queryKey: ['market-lot', bidId],
    queryFn: () => api<{ lot: Lot }>(`/api/market/lots/${encodeURIComponent(bidId ?? '')}`),
    enabled: lookUp,
    retry: false,
    staleTime: 15_000,
  });
  const fetchedBid = bidId && single.data?.lot?.id === bidId ? single.data.lot : null;
  const nowBid = foundBid ?? fetchedBid;
  if (nowBid) lastBidLot.current = nowBid;
  // A lot that sells while its sheet is open keeps the sheet; the server answers honestly if it is gone.
  const bidLot = nowBid ?? heldBid;
  const bidFailed = lookUp && single.isError ? single.error : null;
  useEffect(() => {
    if (!bidFailed) return;
    toast(
      bidFailed instanceof ApiError && bidFailed.status === 404
        ? t('web.market.bidGone', 'That lot is no longer on the market. It may have sold.')
        : errorText(bidFailed, t, t('web.market.bidLoadFailed', 'We could not open that lot. Try again.')),
      'info',
    );
    setParam('bid', null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bidFailed]);
  const openBid = (id: string) => setParam('bid', id);
  const closeBid = () => setParam('bid', null);

  const updatedMin = dataUpdatedAt ? Math.max(0, Math.round((Date.now() - dataUpdatedAt) / 60000)) : null;

  const toggle = (set: Set<string>, value: string, apply: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    apply(next);
  };

  // Mode rides in the URL beside ?q: edit a copy of the live params so
  // switching Browse and Pool never drops an active search term.
  const switchMode = (m: 'browse' | 'pool') => setParams({ mode: m === 'pool' ? 'pool' : null, bid: null });

  const cropName = (c: string) =>
    registries?.commodities.find((x) => x.code === c)?.name ?? all.find((l) => l.commodityCode === c)?.commodityName ?? c;
  const chips: Array<{ key: string; name: string; remove: () => void }> = [
    ...[...crops].map((c) => ({ key: `crop-${c}`, name: cropName(c), remove: () => toggle(crops, c, setCrops) })),
    ...[...grades].map((g) => ({ key: `grade-${g}`, name: gradeWord(g, t), remove: () => toggle(grades, g, setGrades) })),
    ...(perish !== 'all'
      ? [
          {
            key: 'perish',
            name: perish === 'perishable' ? t('web.market.fPerishable', 'Spoils fast') : t('web.market.fStorable', 'Keeps well'),
            remove: () => setPerish('all'),
          },
        ]
      : []),
    ...(maxKm < 700 ? [{ key: 'km', name: t('web.market.chipKm', 'Within {km} km', { km: maxKm }), remove: () => setMaxKm(700) }] : []),
  ];

  const panelProps = {
    registries,
    registriesFailed,
    registriesFetching,
    onRetryRegistries: () => void refetchRegistries(),
    f: { crops, grades, perish, maxKm },
    toggleCrop: (c: string) => toggle(crops, c, setCrops),
    toggleGrade: (g: string) => toggle(grades, g, setGrades),
    setPerish,
    setMaxKm,
  };

  const summary =
    mode === 'pool'
      ? t(
          'web.pool.subtitleOffers',
          'Pick small lots of the same crop to fill one vehicle. We send each farmer an offer for their part, and each one says yes or no.',
        )
      : lotsPending
        ? t('web.market.loading', 'Looking for produce…')
        : lotsFailed
          ? t('web.market.loadFailedLine', 'Could not load the lots.')
          : (
              <>
                {lots.length === all.length
                  ? tn('web.market.countAll', all.length, { one: '{count} lot listed', other: '{count} lots listed' })
                  : tn('web.market.countSome', all.length, { one: 'Showing {shown} of {count} lot', other: 'Showing {shown} of {count} lots' }, { shown: lots.length })}
                {updatedMin !== null && (
                  <span className="text-[var(--label-secondary)]">
                    {' · '}
                    {updatedMin === 0
                      ? t('web.market.updatedNow', 'updated just now')
                      : tn('web.market.updatedMin', updatedMin, { one: 'updated {count} min ago', other: 'updated {count} min ago' })}
                  </span>
                )}
              </>
            );

  const now = Date.now();

  return (
    <div>
      <PageHeader
        title={t('web.market.title', 'Marketplace')}
        kicker={account ? `${greetingFor(t)}, ${account.name.split(/\s+/)[0]}` : undefined}
        summary={summary}
      />

      {/* The search capsule (phones and tablets; the desk sidebar has its own).
          It pins under the nav bar on a solid strip while the lots scroll. */}
      <div
        className={`sticky top-[calc(var(--navbar-h)+env(safe-area-inset-top))] z-10 -mx-[max(var(--gutter),env(safe-area-inset-left))] mb-3 px-gutter py-2 transition-colors lg:hidden ${
          scrolled ? 'bg-[var(--bar-solid)]' : 'bg-[var(--bg-grouped)]'
        }`}
      >
        <div className="relative">
          <Glyph
            name="search"
            className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-[var(--label-secondary-strong)]"
          />
          <input
            type="search"
            aria-label={t('web.nav.search', 'Search crops and regions')}
            enterKeyHint="search"
            autoComplete="off"
            className={`${searchInputCls} pl-10 ${rawQ ? 'pr-11' : ''}`}
            placeholder={t('web.nav.searchPlaceholder', 'Search crops or towns')}
            value={rawQ}
            onChange={(e) => setParam('q', e.target.value || null)}
          />
          {rawQ && (
            <button
              type="button"
              aria-label={t('web.market.clearSearch', 'Clear the search')}
              onClick={() => setParam('q', null)}
              className="absolute right-0 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-[var(--label-secondary-strong)] active:opacity-50"
            >
              <span aria-hidden className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--fill-strong)]">
                <Glyph name="cross" strokeWidth={2.5} className="h-2.5 w-2.5" />
              </span>
            </button>
          )}
        </div>
      </div>

      <SegmentedControl watch={mode} className="mb-5 w-full sm:w-auto sm:max-w-md" role="group" aria-label={t('web.market.modeLabel', 'What to do')}>
        {(
          [
            ['browse', t('web.market.modeBrowse', 'Browse produce')],
            ['pool', t('web.market.modePool', 'Pool small lots')],
          ] as const
        ).map(([m, label]) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => switchMode(m)} className={pillItemCls(mode === m)}>
            {label}
          </button>
        ))}
      </SegmentedControl>

      {mode === 'pool' ? (
        <PoolBuilder />
      ) : (
        <>
          {/* ── The filter row: what is filtering the list, each a tap from gone ── */}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <button type="button" className={chipCls} onClick={() => setFiltersOpen(true)} aria-haspopup="dialog">
              <Glyph name="list" className="h-4 w-4" />
              {activeFilters > 0
                ? t('web.market.filtersN', 'Filters ({n})', { n: activeFilters })
                : t('web.market.filters', 'Filters')}
            </button>
            <label className="relative inline-flex">
              <span className="sr-only">{t('web.market.sort', 'Sort lots')}</span>
              <select
                className={`${chipCls.replace('text-subhead', 'text-callout')} cursor-pointer appearance-none pr-8`}
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
              >
                <option value="newest">{t('web.market.sortNewest', 'Newest first')}</option>
                <option value="nearest">{t('web.market.sortNearest', 'Nearest to you')}</option>
                <option value="largest">{t('web.market.sortLargest', 'Largest lots')}</option>
                <option value="cheapest">{t('web.market.sortCheapest', 'Lowest price per kg')}</option>
              </select>
              <Glyph
                name="chevronRight"
                strokeWidth={2}
                className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 rotate-90 text-[var(--label-secondary-strong)]"
              />
            </label>
            {chips.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={c.remove}
                aria-label={t('web.market.removeFilter', 'Remove filter {name}', { name: c.name })}
                className={chipOnCls}
              >
                {c.name}
                <Glyph name="cross" strokeWidth={2.25} className="h-3 w-3" />
              </button>
            ))}
            {chips.length > 1 && (
              <button type="button" onClick={clearFilters} className={quietBtnCls}>
                {t('web.market.clearAll', 'Clear all')}
              </button>
            )}
          </div>

          {/* An unfetched market and an empty one look identical once the grid is
              gone, and a market emptied by filters looks like both. So pending
              is answered first, and the empty copy names which of the two it is. */}
          {lotsPending ? (
            <div
              className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-4"
              role="status"
              aria-label={t('web.market.loadingLots', 'Loading the lots on the market')}
            >
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="certificate tile overflow-hidden">
                  <div className="skeleton aspect-[4/3]" />
                  <div className="space-y-2 p-4">
                    <div className="skeleton h-4 w-2/3 rounded-full" />
                    <div className="skeleton h-3 w-1/2 rounded-full" />
                    <div className="skeleton mt-4 h-11 rounded-full" />
                  </div>
                </div>
              ))}
            </div>
          ) : lotsFailed ? (
            <div className="certificate p-4 sm:p-5">
              <LoadGate
                isError
                error={lotsErr}
                retrying={lotsFetching}
                onRetry={() => void refetchLots()}
                label={t('web.market.loadLabel', 'the lots on the market')}
              />
            </div>
          ) : lots.length === 0 ? (
            all.length === 0 ? (
              <EmptyState
                icon={<CropMark code="MAIZE" />}
                title={t('web.market.emptyTitle', 'The market is quiet right now')}
                body={t(
                  'web.market.emptyBody',
                  'New lots appear here the moment a farmer lists one, by phone or on the web. Post what you need and we will match it for you.',
                )}
                action={
                  <Link to="/orders?new=1" viewTransition onClick={pushNav} className={`${btnTintedCls} inline-flex items-center`}>
                    {t('web.market.emptyAction', 'Post what you need')}
                  </Link>
                }
              />
            ) : (
              <EmptyState
                icon={<Glyph name="search" />}
                title={q ? t('web.market.noResults', 'No results for “{q}”', { q: rawQ.trim() }) : t('web.market.noMatchTitle', 'Nothing matches those filters')}
                body={
                  q
                    ? t('web.market.noResultsBody', 'Check the spelling or try another town.')
                    : tn('web.market.noMatchBody', all.length, {
                        one: 'The one lot listed is hidden by your filters. Widen the distance or grade, or clear them all.',
                        other: '{count} lots are hidden by your filters. Widen the distance or grade, or clear them all.',
                      })
                }
                action={
                  <button type="button" className={btnTintedCls} onClick={clearAll}>
                    {q && activeFilters === 0 ? t('web.market.clearSearch', 'Clear the search') : t('web.market.clearFilters', 'Clear all filters')}
                  </button>
                }
              />
            )
          ) : (
            <>
              {/* Advice that applies to every lot, said once above the grid. */}
              {lots.some((l) => l.channel !== 'web') && (
                <p className="mb-3 flex items-start gap-2 px-4 text-footnote text-[var(--label-secondary)]">
                  <Glyph name="phone" className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  {t(
                    'web.market.phoneNoteOffer',
                    'Most farmers here list from a basic phone. Make an offer and they hear it in a voice call in their own language. Or call them.',
                  )}
                </p>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-4">
                {lots.map((l, i) => {
                  const seenAt = seenLots.current.get(l.id);
                  const first = seenAt === undefined || now - seenAt < 600;
                  return (
                    <LotTile
                      key={l.id}
                      lot={l}
                      index={i}
                      rise={first}
                      now={now}
                      onBid={() => openBid(l.id)}
                    />
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {/* ── Filters: a sheet of grouped rows, with the result count in reach ── */}
      {filtersOpen && (
        <SheetFrame
          title={t('web.market.filters', 'Filters')}
          onClose={() => setFiltersOpen(false)}
          surface="grouped"
          swipeToDismiss
          footer={
            <div className="flex flex-col gap-2">
              {activeFilters > 0 && (
                <button type="button" className={`${quietBtnCls} self-center`} onClick={clearFilters}>
                  {t('web.market.clearAll', 'Clear all')}
                </button>
              )}
              <button type="button" className={btnLargeCls} onClick={() => setFiltersOpen(false)}>
                {tn('web.market.showN', lots.length, { one: 'Show {count} lot', other: 'Show {count} lots' })}
              </button>
            </div>
          }
        >
          <FilterPanel {...panelProps} />
        </SheetFrame>
      )}

      {bidLot && <LotBidSheet key={bidLot.id} lot={bidLot} onClose={closeBid} />}
    </div>
  );
}

/**
 * One lot (DESIGN.md "Lot tile"): a 4:3 photo (or the crop's no-photo panel),
 * then the crop and quantity, who and where, the price in Title 3, one filled
 * "Make an offer", a tinted call circle, and the lot's history as a plain link.
 */
function LotTile({ lot: l, index: i, rise, now, onBid }: { lot: Lot; index: number; rise: boolean; now: number; onBid: () => void }) {
  const { t, tn, code } = useT();
  const accent = cropAccent(l.commodityCode);
  const farmer = sellerName(l.farmerName, t);
  const perKg = perKgOf(l);
  const days = Math.max(0, Math.floor((now - l.createdAt) / DAY));
  const myOpen = l.myOffer?.status === 'open' ? l.myOffer : null;
  const unit = cropWord(l.unitName, code);
  const kgText = l.remainingKg.toLocaleString(intlLocale(code));
  // Whole units counted the way an offer counts them (floor). The server may
  // send 0 when less than one unit is left: then the kilograms say it.
  const whole = l.unitsRemaining === 0 ? 0 : wholeUnitsLeft(l);
  const place = [placeName(l.district), l.regionName].filter(Boolean).join(', ');
  const repPhoto = !l.photoUrl ? cropPhoto(l.commodityCode) : null;
  const graded = hasDeclaredGrade(l);

  return (
    <article
      className={`certificate tile flex flex-col overflow-hidden ${rise ? 'rise-in' : ''}`}
      style={rise ? { animationDelay: `${Math.min(i, 5) * 35}ms` } : undefined}
    >
      {/* A real seller photo where one was uploaded; otherwise a representative
          photo of the crop (D-042), always labelled so it is never taken for this
          farmer's own produce; otherwise the crop's no-photo panel. */}
      <div className="relative aspect-[4/3] flex-shrink-0 overflow-hidden bg-[var(--fill-strong)]">
        {l.photoUrl ? (
          <LotPhoto src={l.photoUrl} alt={l.commodityName} priority={i < 2} />
        ) : repPhoto ? (
          <LotPhoto src={repPhoto} alt="" priority={i < 2} />
        ) : (
          <div className="hatch flex h-full w-full items-center justify-center" style={{ background: accent.wash, color: accent.ink }}>
            <CropMark code={l.commodityCode} className="h-10 w-10" />
          </div>
        )}
        <div className="absolute bottom-2 left-2 right-2 flex flex-wrap gap-1.5">
          <span className={photoCapsuleCls}>
            {l.listingType === 'FORWARD'
              ? t('web.market.readyOn', 'Ready {date}', { date: shortDate(l.readyDate, code) })
              : t('web.market.readyNow', 'Ready now')}
          </span>
          {l.channel !== 'web' && <span className={photoCapsuleCls}>{t('web.market.byPhone', 'Listed by phone')}</span>}
          {repPhoto && <span className={photoCapsuleCls}>{t('web.market.repPhoto', 'Representative photo')}</span>}
        </div>
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 break-words text-headline text-[var(--label)]">
            {t('web.market.tileTitle', '{kg} kg {crop}', { kg: kgText, crop: cropWord(l.commodityName, code) })}
          </h2>
          {graded ? <GradeBadge grade={l.declaredBand} /> : <NotGradedBadge />}
        </div>
        <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
          {farmer} · {place} · {t('web.market.km', '{km} km', { km: l.distanceKm })}
        </p>
        {((l.farmerVerification && l.farmerVerification.level !== 'unverified') || (l.farmerRating?.count ?? 0) > 0) && (
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <VerificationBadge verification={l.farmerVerification} />
            <RatingLine rating={l.farmerRating} hideNew />
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p>
            {l.pricePerUnit !== null ? (
              <>
                <span className="serial text-title3 text-[var(--label)]">{ghs(l.pricePerUnit, code)}</span>
                <span className="ml-1.5 text-subhead text-[var(--label-secondary)]">{t('web.market.perUnit', 'per {unit}', { unit })}</span>
              </>
            ) : (
              <span className="text-headline text-[var(--label)]">{t('web.market.noPriceYet', 'No price set')}</span>
            )}
          </p>
          {/* A lot priced at the market average is always "at or below" it: say nothing there. */}
          {l.fairPrice && l.pricePerUnit !== null && l.priceSource !== 'market' && (
            <span
              className="stamp inline-flex min-h-6 items-center gap-1 bg-[var(--green-wash)] px-2 py-0.5 text-footnote text-[var(--green)]"
              title={t('web.market.fairHint', 'At or below the average across markets')}
            >
              <Glyph name="check" strokeWidth={2.25} className="h-3.5 w-3.5" />
              {t('web.market.fair', 'Fair price')}
            </span>
          )}
        </div>
        <div className="mt-1 space-y-0.5 text-footnote text-[var(--label-secondary)]">
          {perKg !== null && l.kgPerUnit !== 1 && (
            <p className="serial font-normal">{t('web.market.perKgLine', '≈ GHS {x} per kg', { x: cedis(perKg, code) })}</p>
          )}
          <p>
            {l.unitsRemaining !== null && whole > 0
              ? t('web.market.unitsLeft', '{n} × {unit} · {kg} kg left', { n: whole, unit, kg: kgText })
              : l.unitsRemaining !== null && l.kgPerUnit > 1 && l.remainingKg > 0
                ? t('web.market.lessThanUnit', 'Less than one {unit} left · {kg} kg', { unit, kg: kgText })
                : t('web.market.kgAvailable', '{kg} kg available', { kg: kgText })}
            {l.priceSource === 'market' ? ` · ${t('web.market.atMarket', 'priced at market')}` : ''}
          </p>
          <p>
            {days === 0
              ? t('web.market.listedToday', 'Listed today')
              : tn('web.market.listedDays', days, { one: 'Listed {count} day ago', other: 'Listed {count} days ago' })}
          </p>
        </div>

        <div className="mt-auto flex items-center gap-3 pt-4">
          {myOpen ? (
            <Link to="/orders" viewTransition onClick={pushNav} className={`${btnCls} inline-flex flex-1 items-center justify-center text-center`}>
              {myOpen.turn === 'buyer' ? t('web.market.yourTurn', 'Answer {farmer}', { farmer }) : t('web.market.seeOffer', 'See your offer')}
            </Link>
          ) : (
            <button
              type="button"
              className={`${btnCls} flex-1`}
              onClick={onBid}
              aria-label={t('web.market.makeOfferTo', 'Make an offer to {farmer} on {crop}', { farmer, crop: cropWord(l.commodityName, code) })}
            >
              {t('web.market.makeOffer', 'Make an offer')}
            </button>
          )}
          {l.farmerPhone && (
            <a
              href={`tel:${l.farmerPhone}`}
              className="inline-flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-[var(--tint-wash)] text-[var(--tint-strong)] transition-[background-color,scale] hover:bg-[var(--tint-wash-pressed)] active:bg-[var(--tint-wash-pressed)] motion-safe:active:scale-[0.97]"
              aria-label={t('web.market.callWho', 'Call {name} on {phone}', { name: farmer, phone: formatMsisdn(l.farmerPhone) })}
              title={formatMsisdn(l.farmerPhone)}
            >
              <Glyph name="phone" strokeWidth={2} className="h-5 w-5" />
            </a>
          )}
        </div>
        <Link
          to={`/lots/${l.id}/trace`}
          viewTransition
          onClick={pushNav}
          className="mt-1 inline-flex min-h-11 items-center self-start text-subhead text-[var(--tint)] transition-opacity active:opacity-50"
        >
          {t('web.market.lotHistory', 'Lot {code} · history', { code: l.lotCode.replace('FTM-', '') })}
        </Link>
      </div>
    </article>
  );
}
