import { FirstSteps } from '../components/FirstSteps';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError, intlLocale, type MarketLot, type MarketPage, type Registries } from '../api';
import { POLL } from '../poll';
import { cedis, LotBidSheet } from '../components/LotBidForm';
import { CropMark, cropAccent, cropPhoto, Glyph } from '../components/engrave';
import { ListCell, ListRow, ListSection, RowIcon, SectionHeader, Switch } from '../components/list';
import { LotTile } from '../components/LotTile';
import { SheetFrame } from '../components/Sheets';
import { SegmentedControl, pillItemCls } from '../components/SlidingPill';
import {
  btnGhostCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  EmptyState,
  errorText,
  FormField,
  GradeBadge,
  gradeNote,
  gradeWord,
  greetingFor,
  inputCls,
  LoadGate,
  PageHeader,
  pushNav,
  quietBtnCls,
  RadioCard,
  searchInputCls,
  toast,
} from '../components/ui';
import { useT } from '../lib/i18n';
import {
  ANY_KM,
  countFilters,
  FILTER_KEYS,
  flattenLots,
  readFilters,
  searchKey,
  searchPath,
  searchString,
  type MarketFilters,
  type SortKey,
} from '../lib/marketSearch';
import { useAccount } from '../lib/session';
import { useDebounced } from '../lib/useDebounced';
import { useScrolled } from '../lib/useScrolled';
import { useUrlText } from '../lib/useUrlText';
import { PoolBuilder } from './Consolidate';

/**
 * A number typed into the filter sheet. The URL holds it in the server's own
 * unit (`scale` of them to one typed), but the box keeps exactly what was
 * typed, so a half-written "2." is not rewritten under the buyer's thumb.
 */
function NumberFilter({
  label,
  value,
  scale,
  placeholder,
  onChange,
}: {
  label: string;
  value: number | null;
  scale: number;
  placeholder: string;
  onChange: (next: number | null) => void;
}) {
  const id = useId();
  const parse = (text: string) => {
    const raw = Number(text.replace(/,/g, '').trim()) * scale;
    const n = scale > 1 ? Math.round(raw) : raw; // pesewas are whole; kilograms need not be
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const shown = (v: number | null) => (v === null ? '' : String(v / scale));
  const [text, type] = useUrlText(shown(value), (typed) => {
    const next = parse(typed);
    onChange(next);
    return shown(next);
  });
  return (
    <FormField id={id} label={label}>
      <input
        id={id}
        className={inputCls}
        inputMode={scale > 1 ? 'decimal' : 'numeric'}
        autoComplete="off"
        placeholder={placeholder}
        value={text}
        onChange={(e) => type(e.target.value)}
      />
    </FormField>
  );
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
  toggleRegion,
  setParam,
}: {
  registries: Registries | undefined;
  registriesFailed: boolean;
  registriesFetching: boolean;
  onRetryRegistries: () => void;
  f: MarketFilters;
  toggleCrop: (code: string) => void;
  toggleGrade: (g: string) => void;
  toggleRegion: (code: string) => void;
  setParam: (key: string, value: string | null) => void;
}) {
  const { t } = useT();
  const uid = useId();
  // Sixteen regions would push everything else off the sheet: opened on request.
  const [regionsOpen, setRegionsOpen] = useState(f.regions.size > 0);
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
              onChange={() => setParam('type', value === 'all' ? null : value)}
              title={label}
            />
          ))}
        </div>
      </section>

      <section className="mb-8">
        <SectionHeader id={`${uid}-when`}>{t('web.market.fWhen', 'When it is ready')}</SectionHeader>
        <div role="radiogroup" aria-labelledby={`${uid}-when`} className="certificate overflow-hidden">
          {(
            [
              ['all', t('web.market.fWhenAll', 'Any time')],
              ['now', t('web.market.readyNow', 'Ready now')],
              ['later', t('web.market.fWhenLater', 'Coming later')],
            ] as const
          ).map(([value, label]) => (
            <RadioCard
              key={value}
              name={`${uid}-when-choice`}
              value={value}
              checked={f.when === value}
              onChange={() => setParam('when', value === 'all' ? null : value)}
              title={label}
            />
          ))}
        </div>
      </section>

      <ListSection header={t('web.market.fRegion', 'Region')}>
        {regionsOpen ? (
          (registries?.regions ?? []).map((r) => {
            const on = f.regions.has(r.code);
            return (
              <ListRow
                key={r.code}
                title={r.name}
                pressed={on}
                onClick={() => toggleRegion(r.code)}
                accessory={on ? 'check' : <span aria-hidden className="block h-5 w-5" />}
              />
            );
          })
        ) : (
          <ListRow title={t('web.market.fRegionPick', 'Choose regions')} accessory="chevron" onClick={() => setRegionsOpen(true)} />
        )}
      </ListSection>

      <ListSection header={t('web.market.fDistance', 'Distance from you')}>
        <ListCell>
          <p className="serial text-title3 text-[var(--label)]" aria-hidden="true">
            {f.maxKm >= ANY_KM ? t('web.market.anyDistance', 'Any distance') : t('web.market.km', '{km} km', { km: f.maxKm })}
          </p>
          <input
            type="range"
            aria-label={t('web.market.fDistanceAria', 'Furthest distance in kilometres')}
            aria-valuetext={t('web.market.km', '{km} km', { km: f.maxKm })}
            min={50}
            max={700}
            step={10}
            value={f.maxKm}
            onChange={(e) => setParam('km', Number(e.target.value) >= ANY_KM ? null : e.target.value)}
            className="mt-2 h-11 w-full accent-[var(--tint)]"
          />
          <div className="serial flex justify-between text-caption1 text-[var(--label-secondary)]">
            <span>{t('web.market.km', '{km} km', { km: 50 })}</span>
            <span>{t('web.market.km', '{km} km', { km: 700 })}</span>
          </div>
        </ListCell>
      </ListSection>

      <ListSection
        header={t('web.market.fSizePrice', 'Size and price')}
        footer={t('web.market.fMaxPriceNote', 'A highest price hides lots that have no price yet.')}
      >
        <ListCell>
          <NumberFilter
            label={t('web.market.fMinKg', 'Smallest lot, in kg')}
            value={f.minKg}
            scale={1}
            placeholder={t('web.market.fAny', 'Any')}
            onChange={(n) => setParam('minKg', n === null ? null : String(n))}
          />
        </ListCell>
        <ListCell>
          <NumberFilter
            label={t('web.market.fMaxPrice', 'Highest price per kg, in GHS')}
            value={f.maxPrice}
            scale={100}
            placeholder={t('web.market.fAny', 'Any')}
            onChange={(n) => setParam('maxPrice', n === null ? null : String(n))}
          />
        </ListCell>
        <Switch
          label={t('web.market.fVerified', 'Verified sellers only')}
          checked={f.verified}
          onChange={(on) => setParam('verified', on ? '1' : null)}
        />
      </ListSection>

      <ListSection
        header={t('web.market.fGrade', 'Grade the farmer gave')}
        footer={`${t('web.market.fGradeNote', 'Lots listed by a short phone call have no grade yet. A grade filter hides them.')} ${gradeNote(t)}`}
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
  const mode = searchParams.get('mode') === 'pool' ? 'pool' : 'browse';
  const scrolled = useScrolled(4);
  const [qText, typeQ] = useUrlText(rawQ, (typed) => {
    // setParam is declared below; this runs only from the box, after render.
    setParam('q', typed || null);
    return typed;
  });

  const {
    data: registries,
    isError: registriesFailed,
    isFetching: registriesFetching,
    refetch: refetchRegistries,
  } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });

  // Filters live in the URL (?crop=MAIZE,RICE&grade=A&km=300&sort=nearest), so
  // refresh, Back/Forward and a shared link all keep the buyer's view. The
  // server does the searching, over every open lot.
  const filters = readFilters(searchParams);
  const asked = searchString(filters, rawQ);
  // Typing in the search box or a filter field should not send a request a key.
  const search = useDebounced(asked, 300);
  const {
    data,
    dataUpdatedAt,
    isPending: lotsQueryPending,
    isError: lotsError,
    error: lotsErr,
    isFetching: lotsFetching,
    isPlaceholderData,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    refetch: refetchLots,
  } = useInfiniteQuery({
    queryKey: searchKey(search),
    queryFn: ({ pageParam }) => api<MarketPage>(searchPath(search, pageParam)),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    // The old results stay up, dimmed, while a changed search is on its way.
    placeholderData: keepPreviousData,
    // With more pages loaded a timer would search once per page; market changes still refresh them.
    refetchInterval: (query) => ((query.state.data?.pages.length ?? 0) > 1 ? false : POLL.ambient()),
  });
  // react-query v5 leaves a failed first fetch not pending and without data:
  // that is a failure to say so, never an empty market.
  const lotsFailed = !data && lotsError;
  const lotsPending = lotsQueryPending && !lotsFailed;
  const searching = search !== asked || isPlaceholderData;
  const lots = flattenLots(data?.pages);
  const total = data?.pages[data.pages.length - 1]?.total ?? lots.length;
  // What these results answer: the settled search, not what is being typed.
  const settled = new URLSearchParams(search);
  const words = settled.get('q') ?? '';
  // Whether they are narrowed at all (the sort alone narrows nothing).
  const narrowed = [...settled.keys()].some((k) => k !== 'sort');

  // Each setter edits the latest params (functional update), so several in
  // a row ("Clear all") never overwrite one another.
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
  const setSort = (k: SortKey) => setParam('sort', k === 'newest' ? null : k);
  const noFilters: Record<string, null> = Object.fromEntries(FILTER_KEYS.map((k) => [k, null]));
  const clearFilters = () => setParams(noFilters);
  // From the empty result: the search counts too, since it may be what hides everything.
  const clearAll = () => setParams({ ...noFilters, q: null });

  // Lots already on screen do not animate again when the list refetches.
  // (first-seen time, so a re-render mid-animation keeps the class until it ends).
  const seenLots = useRef(new Map<string, number>());
  useEffect(() => {
    const now = Date.now();
    for (const l of lots) if (!seenLots.current.has(l.id)) seenLots.current.set(l.id, now);
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = countFilters(filters);

  // ?bid=<lotId> opens the offer sheet for that lot (links from a lot's history).
  // A lot not among the results loaded is asked for by id
  // (GET /api/market/lots/:id): a 404 means it is off the market.
  const bidId = mode === 'browse' ? searchParams.get('bid') : null;
  const lastBidLot = useRef<MarketLot | null>(null);
  const foundBid = bidId ? (lots.find((l) => l.id === bidId) ?? null) : null;
  const heldBid = bidId && lastBidLot.current?.id === bidId ? lastBidLot.current : null;
  const lookUp = Boolean(bidId && data && !foundBid && !heldBid);
  const single = useQuery({
    queryKey: ['market-lot', bidId],
    queryFn: () => api<{ lot: MarketLot }>(`/api/market/lots/${encodeURIComponent(bidId ?? '')}`),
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

  const toggle = (key: string, set: Set<string>, value: string) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    setParam(key, [...next].join(',') || null);
  };

  // Mode rides in the URL beside ?q: edit a copy of the live params so
  // switching Browse and Pool never drops an active search term.
  const switchMode = (m: 'browse' | 'pool') => setParams({ mode: m === 'pool' ? 'pool' : null, bid: null });

  const cropName = (c: string) =>
    registries?.commodities.find((x) => x.code === c)?.name ?? lots.find((l) => l.commodityCode === c)?.commodityName ?? c;
  const regionName = (c: string) => registries?.regions.find((x) => x.code === c)?.name ?? lots.find((l) => l.regionCode === c)?.regionName ?? c;
  const chip = (key: string, name: string, remove: () => void) => ({ key, name, remove });
  const { crops, grades, regions, perish, when, maxKm, minKg, maxPrice, verified, sort } = filters;
  const chips = [
    ...[...crops].map((c) => chip(`crop-${c}`, cropName(c), () => toggle('crop', crops, c))),
    ...[...grades].map((g) => chip(`grade-${g}`, gradeWord(g, t), () => toggle('grade', grades, g))),
    ...[...regions].map((r) => chip(`region-${r}`, regionName(r), () => toggle('region', regions, r))),
    ...(perish !== 'all'
      ? [chip('perish', perish === 'perishable' ? t('web.market.fPerishable', 'Spoils fast') : t('web.market.fStorable', 'Keeps well'), () => setParam('type', null))]
      : []),
    ...(when !== 'all'
      ? [chip('when', when === 'now' ? t('web.market.readyNow', 'Ready now') : t('web.market.fWhenLater', 'Coming later'), () => setParam('when', null))]
      : []),
    ...(maxKm < ANY_KM ? [chip('km', t('web.market.chipKm', 'Within {km} km', { km: maxKm }), () => setParam('km', null))] : []),
    ...(minKg !== null
      ? [chip('minKg', t('web.market.chipMinKg', 'At least {kg} kg', { kg: minKg.toLocaleString(intlLocale(code)) }), () => setParam('minKg', null))]
      : []),
    ...(maxPrice !== null
      ? [chip('maxPrice', t('web.market.chipMaxPrice', 'Up to GHS {x} per kg', { x: cedis(maxPrice, code) }), () => setParam('maxPrice', null))]
      : []),
    ...(verified ? [chip('verified', t('web.market.chipVerified', 'Verified sellers'), () => setParam('verified', null))] : []),
  ];

  const panelProps = {
    registries,
    registriesFailed,
    registriesFetching,
    onRetryRegistries: () => void refetchRegistries(),
    f: filters,
    toggleCrop: (c: string) => toggle('crop', crops, c),
    toggleGrade: (g: string) => toggle('grade', grades, g),
    toggleRegion: (r: string) => toggle('region', regions, r),
    setParam,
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
          : searching
            ? t('web.market.loading', 'Looking for produce…')
            : (
              <>
                {narrowed
                  ? tn('web.market.countMatch', total, { one: '{count} lot matches', other: '{count} lots match' })
                  : tn('web.market.countAll', total, { one: '{count} lot listed', other: '{count} lots listed' })}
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
      <FirstSteps role="buyer" />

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
            className={`${searchInputCls} pl-10 ${qText ? 'pr-11' : ''}`}
            placeholder={t('web.nav.searchPlaceholder', 'Search crops or towns')}
            value={qText}
            onChange={(e) => typeQ(e.target.value)}
          />
          {qText && (
            <button
              type="button"
              aria-label={t('web.market.clearSearch', 'Clear the search')}
              onClick={() => typeQ('')}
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
          {lotsPending || (searching && lots.length === 0) ? (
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
            !narrowed ? (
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
                title={words ? t('web.market.noResults', 'No results for “{q}”', { q: words }) : t('web.market.noMatchTitle', 'Nothing matches those filters')}
                body={
                  words
                    ? t('web.market.noResultsBody', 'Check the spelling or try another town.')
                    : t('web.market.noMatchWiden', 'Widen the distance, price or grade, or clear them all.')
                }
                action={
                  <button type="button" className={btnTintedCls} onClick={clearAll}>
                    {words && activeFilters === 0 ? t('web.market.clearSearch', 'Clear the search') : t('web.market.clearFilters', 'Clear all filters')}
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
              <div
                aria-busy={searching || undefined}
                className={`grid grid-cols-1 gap-3 transition-opacity sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-4 ${searching ? 'opacity-50' : ''}`}
              >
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
                      from={searchParams.toString()}
                    />
                  );
                })}
              </div>
              {hasNextPage && !searching && (
                <div className="mt-5 flex flex-col items-center gap-2">
                  {isFetchNextPageError && (
                    <p role="alert" className="text-footnote text-[var(--red)]">
                      {t('web.market.moreFailed', 'Could not load more lots.')}
                    </p>
                  )}
                  <button
                    type="button"
                    className={btnTintedCls}
                    onClick={() => {
                      if (!isFetchingNextPage) void fetchNextPage();
                    }}
                    aria-disabled={isFetchingNextPage || undefined}
                    aria-busy={isFetchingNextPage || undefined}
                  >
                    <BusyLabel busy={isFetchingNextPage} label={t('web.market.more', 'Show more lots')} busyLabel={t('web.market.moreBusy', 'Loading…')} />
                  </button>
                  <p className="text-footnote text-[var(--label-secondary)]">
                    {t('web.market.shownOf', '{shown} of {total} shown', { shown: lots.length, total })}
                  </p>
                </div>
              )}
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
                {searching || lotsPending
                  ? t('web.market.loading', 'Looking for produce…')
                  : tn('web.market.showN', total, { one: 'Show {count} lot', other: 'Show {count} lots' })}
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

