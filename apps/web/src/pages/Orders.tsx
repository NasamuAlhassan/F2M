import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Link, useBlocker, useLocation, useNavigate, useSearchParams, type Location } from 'react-router-dom';
import { api, cropWord, ghs, intlLocale, sellerName, shortDate, type Demand, type OfferThread, type Registries } from '../api';
import { POLL } from '../poll';
import { NewDemandForm } from '../components/DemandForm';
import { MatchBanner, MatchRow, SimulationDrawer, type Feed } from '../components/engine';
import { CropMark, cropAccent, Glyph } from '../components/engrave';
import { ListRow, ListSection, RowIcon } from '../components/list';
import { OfferThreadCard } from '../components/OfferThread';
import { ConfirmSheet, SheetFrame } from '../components/Sheets';
import {
  btnGhostCls,
  btnTintedCls,
  BusyLabel,
  Card,
  EmptyState,
  errorText,
  ErrorStamp,
  gradeWord,
  moneySmCls,
  numCls,
  PageHeader,
  pushNav,
  quietBtnCls,
  rowLinkCls,
  Skeleton,
  StateBadge,
  tableCls,
  TableScroll,
  tdCls,
  thCls,
} from '../components/ui';
import { useT } from '../lib/i18n';

/** UPPER_EAST → "Upper East", for a region the registry does not name. */
const regionLabel = (code: string): string =>
  code
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');

const BUYER_OFFERS_KEY = ['buyer-offers'] as const;
/** Requests still being filled. Everything else (fulfilled, cancelled, expired) is done. */
const ACTIVE_DEMAND = new Set(['open', 'partially_matched']);

/** True from 640px: the new-order form is a sheet there, and a full screen below it. */
function useWide(): boolean {
  const query = '(min-width: 40rem)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const apply = () => setWide(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
  return wide;
}

/**
 * Orders: what the buyer is waiting on, then what they asked for (Active and
 * Completed), then what we found. Offers where it is the buyer's turn lead
 * the page. ?new=1 opens the request form: a full screen on phones, a form
 * sheet from 640px.
 */
export function OrdersPage() {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const wide = useWide();
  // The registry never polls, so the form waits out the first load and owns
  // a failure, with the retry the buyer needs.
  const {
    data: registries,
    isPending: registriesPending,
    isFetching: registriesFetching,
    refetch: refetchRegistries,
  } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const { data: offerData, isError: offersFailed } = useQuery({
    queryKey: BUYER_OFFERS_KEY,
    queryFn: () => api<{ offers: OfferThread[] }>('/api/offers?status=open'),
    refetchInterval: POLL.active,
  });
  const { data: demandData, isPending: demandsPending, isError: demandsFailed } = useQuery({
    queryKey: ['demands'],
    queryFn: () => api<{ demands: Demand[] }>('/api/demands'),
    refetchInterval: POLL.active,
  });
  const { data: feed, isPending: feedPending, isError: feedFailed } = useQuery({
    queryKey: ['engine-feed'],
    queryFn: () => api<Feed>('/api/engine/feed'),
    refetchInterval: POLL.active,
  });

  const showForm = searchParams.get('new') === '1';
  const openedHere = (location.state as { fromOrders?: boolean } | null)?.fromOrders === true;
  // Set while the form itself closes, so the phone guard lets that navigation through.
  const leavingRef = useRef(false);
  useEffect(() => {
    if (showForm) leavingRef.current = false;
  }, [showForm]);
  const closeForm = () => {
    leavingRef.current = true;
    // Opened from this page: step back, so Back never reopens it. Arrived by link: just drop the flag.
    if (openedHere) navigate(-1);
    else
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('new');
          return next;
        },
        { replace: true },
      );
  };
  const newHref = { pathname: '/orders', search: '?new=1' };

  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const regionName = (rc: string) => registries?.regions.find((r) => r.code === rc)?.name ?? regionLabel(rc);

  const simulate = useMutation({
    mutationFn: (contractId: string) => api('/api/engine/simulate-accept', { method: 'POST', body: JSON.stringify({ contractId }) }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['engine-feed'] });
      void queryClient.invalidateQueries({ queryKey: ['contracts'] });
      void queryClient.invalidateQueries({ queryKey: ['buyer-offers'] });
    },
    onError: (err) => setError(errorText(err, t, t('web.orders.simulateFailed', 'The demo answer did not go through. Try again.'))),
  });

  const openOffers = (offerData?.offers ?? []).filter((o) => o.status === 'open');
  const myTurn = openOffers.filter((o) => o.turn === 'buyer');
  const theirTurn = openOffers.filter((o) => o.turn !== 'buyer');

  const matches = feed?.matches ?? [];
  const newestOffered = matches.find((m) => m.state === 'OFFERED') ?? null;
  // The banner carries the live match, so this list is everything else,
  // capped for the card. The card's title counts `matches`, not the cap.
  const restMatches = matches.filter((m) => m !== newestOffered).slice(0, 5);

  const demands = demandData?.demands ?? [];
  // The empty state offers the form itself, so the header does not repeat it.
  const showEmpty = !demandsPending && !(demandsFailed && !demandData) && demands.length === 0;
  const active = demands.filter((d) => ACTIVE_DEMAND.has(d.status));
  const done = demands.filter((d) => !ACTIVE_DEMAND.has(d.status));

  // ── The request form ──
  const formBody = registries ? null : registriesPending ? (
    <Skeleton lines={6} label={t('web.orders.formLoading', 'Loading the request form')} />
  ) : (
    /* An absent registry after the first load means the fetch failed: say so
       and hand over the one control that fixes it, never an empty form. */
    <div className="py-8 text-center">
      <p className="text-subhead text-[var(--label-secondary)]">
        {t('web.orders.cropsFailed', 'Could not load the crop list. The request form needs it.')}
      </p>
      <button
        type="button"
        className={`${btnGhostCls} mt-3`}
        onClick={() => void refetchRegistries()}
        aria-disabled={registriesFetching || undefined}
        aria-busy={registriesFetching || undefined}
      >
        <BusyLabel busy={registriesFetching} label={t('web.common.retry', 'Retry')} busyLabel={t('web.common.retrying', 'Retrying…')} />
      </button>
    </div>
  );
  const formTitle = t('web.orders.formTitle', 'Post what you need');
  const formHint = t('web.orders.formHint', 'We start looking for it as soon as you post.');

  // Phones: the form is the whole screen, with its button pinned above the keyboard.
  if (showForm && !wide) {
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={t('web.orders.newTitle', 'New order')} summary={formHint} back={{ to: '/orders', label: t('web.orders.title', 'Orders') }} />
        {registries ? (
          <NewDemandForm
            registries={registries}
            onDone={closeForm}
            render={({ body, footer, dirty }) => (
              <>
                <PhoneFormGuard dirty={dirty} openedHere={openedHere} leavingRef={leavingRef} />
                {body}
                <div className="sticky bottom-[calc(var(--tabbar-h,0px)+env(safe-area-inset-bottom))] z-10 -mx-[max(var(--gutter),env(safe-area-inset-left))] mt-6 bg-[var(--bg-grouped)] px-gutter pb-3 pt-3">
                  {footer}
                </div>
              </>
            )}
          />
        ) : (
          formBody
        )}
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={t('web.orders.title', 'Orders')}
        summary={
          <>
            {t('web.orders.subtitle', "What you want to buy. When a farmer's lot fits, we reserve it and tell the farmer straight away.")}
            <span className="mt-1 flex items-center gap-1.5 text-footnote text-[var(--label-secondary)]" title={t('web.orders.matchingHint', 'New listings are checked against your orders as they arrive')}>
              <span aria-hidden className="ember inline-block h-1.5 w-1.5 rounded-full bg-[var(--orange)]" />
              {t('web.orders.matchingLive', 'Matching live')}
            </span>
          </>
        }
        actions={
          // A quiet nav-bar action: the filled button on this screen belongs to the decision (Accept).
          showEmpty ? undefined : (
            <Link
              to={newHref}
              state={{ fromOrders: true }}
              viewTransition
              onClick={pushNav}
              className={`${quietBtnCls} -mr-3 shrink-0 gap-1 text-[var(--tint-strong)]`}
            >
              <Glyph name="plus" strokeWidth={2.25} className="h-[18px] w-[18px]" />
              {t('web.orders.newTitle', 'New order')}
            </Link>
          )
        }
      />
      {error && <ErrorStamp message={error} onDismiss={() => setError(null)} className="mb-4" />}

      {/* A failed inbox must not look like an empty one: a counter may be waiting. */}
      {!offerData && offersFailed && (
        <p role="status" className="mb-4 text-footnote font-medium text-[var(--red)]">
          {t('web.orders.offersFailed', 'Could not check your offers. Trying again.')}
        </p>
      )}

      {/* ── Negotiations: the buyer's turn first ── */}
      {myTurn.length > 0 && (
        <section aria-labelledby="orders-waiting" className="mb-8">
          <h2 id="orders-waiting" className="text-title2 text-[var(--label)]">
            {t('web.orders.waitingOnYou', 'Waiting on you')}
          </h2>
          <p className="mb-2 mt-0.5 text-footnote text-[var(--label-secondary)]">
            {tn('web.orders.waitingOnYouLine', myTurn.length, {
              one: '{count} farmer answered your offer. Accept, counter or decline.',
              other: '{count} farmers answered your offers. Accept, counter or decline.',
            })}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {myTurn.map((o) => (
              <OfferThreadCard key={o.id} offer={o} party="buyer" queryKey={[...BUYER_OFFERS_KEY]} />
            ))}
          </div>
        </section>
      )}
      {theirTurn.length > 0 && (
        <section aria-labelledby="orders-their-turn" className="mb-8">
          <h2 id="orders-their-turn" className="text-title2 text-[var(--label)]">
            {t('web.orders.waitingFarmer', 'Waiting for the farmer')}
          </h2>
          <p className="mb-2 mt-0.5 text-footnote text-[var(--label-secondary)]">
            {tn('web.orders.waitingFarmerLine', theirTurn.length, {
              one: '{count} offer sent. The farmer hears it by text and a call.',
              other: '{count} offers sent. Each farmer hears theirs by text and a call.',
            })}
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {theirTurn.map((o) => (
              <OfferThreadCard key={o.id} offer={o} party="buyer" queryKey={[...BUYER_OFFERS_KEY]} />
            ))}
          </div>
        </section>
      )}

      {newestOffered && (
        <MatchBanner
          match={newestOffered}
          simulateEnabled={feed?.simulateEnabled ?? false}
          onPreview={() => setPreview(newestOffered.contractId)}
          onSimulate={() => simulate.mutate(newestOffered.contractId)}
          simulating={simulate.isPending && simulate.variables === newestOffered.contractId}
        />
      )}

      {/* ── What the buyer asked for ── */}
      {/* A cold load, a dead wire and a genuinely empty order book all look
          like the same missing list, so each says which one it is. */}
      {demandsPending ? (
        <ListSection header={t('web.orders.activeHeader', 'Active')}>
          <div className="p-4">
            <Skeleton lines={4} label={t('web.orders.loading', 'Loading your orders')} />
          </div>
        </ListSection>
      ) : demandsFailed && !demandData ? (
        <ListSection header={t('web.orders.activeHeader', 'Active')}>
          <div className="px-4 py-10 text-center" role="status">
            <p className="text-headline text-[var(--label)]">{t('web.orders.loadFailed', 'We could not load your orders.')}</p>
            <p className="mt-1 text-subhead text-[var(--label-secondary)]">
              {t('web.orders.loadFailedBody', 'We will keep trying; nothing you posted is lost.')}
            </p>
          </div>
        </ListSection>
      ) : showEmpty ? (
        <EmptyState
          icon={<CropMark code="MAIZE" />}
          title={t('web.orders.emptyTitle', 'Tell farmers what you need')}
          body={t(
            'web.orders.emptyBody',
            'Say the crop, how much and your price. We match it against every lot listed now, and every new one as it arrives.',
          )}
          action={
            <Link to={newHref} state={{ fromOrders: true }} viewTransition onClick={pushNav} className={`${btnTintedCls} inline-flex items-center`}>
              {formTitle}
            </Link>
          }
        />
      ) : (
        <>
          {active.length > 0 && <DemandGroup header={t('web.orders.activeHeader', 'Active')} demands={active} />}
          {done.length > 0 && <DemandGroup header={t('web.orders.doneHeader', 'Completed')} demands={done} />}
        </>
      )}

      <div className="grid gap-x-6 lg:grid-cols-2">
        <Card title={`${t('web.orders.matchesTitle', 'Recent matches')}${matches.length ? ` (${matches.length})` : ''}`}>
          {feedPending ? (
            <Skeleton lines={3} />
          ) : feedFailed && !feed ? (
            <p className="text-footnote font-medium text-[var(--red)]" role="status">
              {t('web.orders.matchesFailed', 'Could not check for matches. Trying again.')}
            </p>
          ) : restMatches.length === 0 ? (
            <p className="text-subhead text-[var(--label-secondary)]">
              {newestOffered
                ? t('web.orders.onlyLive', 'The match above is the only one so far. New ones show here as we find them.')
                : t('web.orders.noMatches', 'No matches yet. Post what you need and we will look for it.')}
            </p>
          ) : (
            <div className="-my-2">
              {restMatches.map((m) => (
                <MatchRow
                  key={m.contractId}
                  match={m}
                  simulateEnabled={feed?.simulateEnabled ?? false}
                  onPreview={() => setPreview(m.contractId)}
                  onSimulate={() => simulate.mutate(m.contractId)}
                  simulating={simulate.isPending && simulate.variables === m.contractId}
                />
              ))}
            </div>
          )}
        </Card>

        {/* The same prominent header as the Card beside it, flush with the group edge. */}
        <section aria-labelledby="orders-feed" className="mb-8">
          <div className="mb-2">
            <h2 id="orders-feed" className="text-title2 text-[var(--label)]">
              {t('web.orders.feedTitle', 'Just listed')}
            </h2>
            {/* Only a loaded feed can say how many lots there are; loading or failed is not "0". */}
            {feed && (
              <p className="mt-0.5 text-footnote text-[var(--label-secondary)]">
                {tn('web.orders.feedSub', feed.lots.length, { one: '{count} lot on the market now', other: '{count} lots on the market now' })}
              </p>
            )}
          </div>
          <div className="certificate overflow-hidden">
            {feedPending ? (
              <div className="p-4">
                <Skeleton lines={3} />
              </div>
            ) : feedFailed && !feed ? (
              <p className="px-4 py-3 text-footnote font-medium text-[var(--red)]" role="status">
                {t('web.orders.matchesFailed', 'Could not check for matches. Trying again.')}
              </p>
            ) : !feed?.lots.length ? (
              <p className="px-4 py-3 text-subhead text-[var(--label-secondary)]">{t('web.orders.feedEmpty', 'No produce listed right now.')}</p>
            ) : (
              feed.lots.slice(0, 6).map((l) => {
                const graded = (l as typeof l & { qualityDeclared?: boolean }).qualityDeclared !== false;
                return (
                  <ListRow
                    key={l.lotCode}
                    title={t('web.orders.feedTitleLine', '{kg} kg {crop}', {
                      kg: l.remainingKg.toLocaleString(intlLocale(code)),
                      crop: cropWord(l.commodityName, code),
                    })}
                    subtitle={`${sellerName(l.farmerName, t)} · ${graded ? gradeWord(l.declaredBand, t) : t('web.market.notGraded', 'Not yet graded')} · ${regionName(
                      l.regionCode,
                    )} · ${t('web.orders.readyOn', 'ready {date}', { date: shortDate(l.readyDate, code) })}`}
                  />
                );
              })
            )}
          </div>
        </section>
      </div>

      {showForm && wide && (
        <OrderFormSheet title={formTitle} hint={formHint} registries={registries} fallback={formBody} onClose={closeForm} />
      )}

      {preview && <SimulationDrawer contractId={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

/**
 * The phone full-screen form's guard. Typed text is never lost without a
 * question (in-app navigation and a reload or tab close). The bar's back link
 * pushes /orders; that push becomes a step back (or a replace for a deep
 * link), so the browser's Back never reopens the form.
 */
function PhoneFormGuard({
  dirty,
  openedHere,
  leavingRef,
}: {
  dirty: boolean;
  openedHere: boolean;
  leavingRef: MutableRefObject<boolean>;
}) {
  const { t } = useT();
  const navigate = useNavigate();
  const actionRef = useRef<string>('PUSH');
  const isList = (loc: Location) => loc.pathname === '/orders' && new URLSearchParams(loc.search).get('new') !== '1';
  const blocker = useBlocker(({ nextLocation, historyAction }) => {
    if (leavingRef.current) return false;
    const block = dirty || (historyAction === 'PUSH' && isList(nextLocation));
    if (block) actionRef.current = historyAction;
    return block;
  });

  // Leave the way the blocked navigation meant to, minus the extra history entry.
  const leave = () => {
    if (blocker.state !== 'blocked') return;
    const to = blocker.location;
    leavingRef.current = true;
    if (actionRef.current === 'PUSH' && isList(to)) {
      blocker.reset();
      if (openedHere) navigate(-1);
      else navigate(to, { replace: true });
    } else blocker.proceed();
  };

  const blocked = blocker.state === 'blocked';
  // Nothing typed: no question, just leave.
  useEffect(() => {
    if (blocked && !dirty) leave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked, dirty]);

  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  if (!blocked || !dirty) return null;
  return (
    <ConfirmSheet
      title={t('web.orders.discardTitle', 'Discard this order?')}
      body={t('web.orders.discardBody', 'What you typed has not been posted. It will be lost.')}
      confirm={t('web.orders.discardConfirm', 'Discard')}
      tone="danger"
      busy={false}
      onConfirm={leave}
      onClose={() => blocker.reset?.()}
    />
  );
}

/** From 640px the request form is a form sheet, its button pinned at the bottom. */
function OrderFormSheet({
  title,
  hint,
  registries,
  fallback,
  onClose,
}: {
  title: string;
  hint: string;
  registries: Registries | undefined;
  fallback: ReactNode;
  onClose: () => void;
}) {
  if (!registries) {
    return (
      <SheetFrame title={title} onClose={onClose} surface="grouped">
        {fallback}
      </SheetFrame>
    );
  }
  return (
    <NewDemandForm
      registries={registries}
      onDone={onClose}
      render={({ body, footer, dirty }) => (
        <SheetFrame title={title} onClose={onClose} surface="grouped" dirty={dirty} footer={footer}>
          <p className="mb-4 px-1 text-subhead text-[var(--label-secondary)]">{hint}</p>
          {body}
        </SheetFrame>
      )}
    />
  );
}

/** One group of requests: rows on phones, a table in the group from 640px. */
function DemandGroup({ header, demands }: { header: string; demands: Demand[] }) {
  const { t, code } = useT();
  const { data: registries } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const commodityById = new Map((registries?.commodities ?? []).map((c) => [c.id, c]));
  const priceOf = (d: Demand) => d.priceTerms[d.minBand as 'A' | 'B' | 'C'] ?? 0;
  const between = (d: Demand) => t('web.orders.windowLine', '{from} to {to}', { from: shortDate(d.windowStart, code), to: shortDate(d.windowEnd, code) });
  const kg = (n: number) => n.toLocaleString(intlLocale(code));

  return (
    <ListSection header={header}>
      {/* Phones: one row per order; the whole row opens its matches. */}
      <div className="sm:hidden">
        {demands.map((d) => {
          const commodity = commodityById.get(d.commodityId);
          const accent = cropAccent(commodity?.code ?? '');
          const crop = commodity?.name ?? t('web.orders.crop', 'Produce');
          return (
            <ListRow
              key={d.id}
              to={`/demands/${d.id}`}
              record
              leading={
                <RowIcon wash={accent.wash} ink={accent.ink}>
                  <CropMark code={commodity?.code ?? ''} />
                </RowIcon>
              }
              title={t('web.orders.rowTitle', '{kg} kg {crop}', { kg: kg(d.quantityKg), crop: cropWord(crop, code) })}
              subtitle={
                <>
                  <span className={moneySmCls}>{t('web.orders.perKg', '{price} per kg', { price: ghs(priceOf(d), code) })}</span>
                  {' · '}
                  {d.remainingKg > 0 && d.remainingKg < d.quantityKg
                    ? t('web.orders.stillToFind', '{left} kg still to find', { left: kg(d.remainingKg) })
                    : t('web.orders.gradeOrBetter', 'grade {band} or better', { band: d.minBand })}
                  {' · '}
                  {between(d)}
                </>
              }
              trailing={<StateBadge state={d.status} />}
            />
          );
        })}
      </div>
      <div className="hidden sm:block">
        <TableScroll minWidth={600}>
          <table className={tableCls}>
            <thead>
              <tr>
                <th className={`${thCls} pl-4`}>{t('web.orders.thCrop', 'Crop')}</th>
                <th className={`${thCls} text-right`}>{t('web.orders.thQuantity', 'How much')}</th>
                <th className={`${thCls} text-right`}>{t('web.orders.thRemaining', 'Still to find')}</th>
                <th className={thCls}>{t('web.orders.thGrade', 'Lowest grade')}</th>
                <th className={`${thCls} text-right`}>{t('web.orders.thPrice', 'Your price per kg')}</th>
                <th className={thCls}>{t('web.orders.thWindow', 'Between')}</th>
                <th className={`${thCls} pr-4`}>{t('web.orders.thStatus', 'Status')}</th>
              </tr>
            </thead>
            <tbody>
              {demands.map((d) => {
                const commodity = commodityById.get(d.commodityId);
                const crop = commodity?.name ?? t('web.orders.crop', 'Produce');
                return (
                  <tr key={d.id} className={`${rowLinkCls} last:[&>td]:border-b-0`}>
                    <td className={`${tdCls} pl-4`}>
                      {/* The crop is the row's link: one tab stop per order. */}
                      <Link
                        to={`/demands/${d.id}`}
                        viewTransition
                        onClick={pushNav}
                        className="inline-flex min-h-11 items-center gap-2 font-semibold text-[var(--label)] transition-opacity active:opacity-50"
                      >
                        <CropMark code={commodity?.code ?? ''} className="h-5 w-5 flex-shrink-0 text-[var(--label-secondary)]" />
                        {crop}
                      </Link>
                    </td>
                    <td className={`${tdCls} ${numCls} text-right font-normal`}>{t('web.orders.kg', '{kg} kg', { kg: kg(d.quantityKg) })}</td>
                    <td className={`${tdCls} ${numCls} text-right font-normal`}>{t('web.orders.kg', '{kg} kg', { kg: kg(d.remainingKg) })}</td>
                    <td className={tdCls}>{gradeWord(d.minBand, t)}</td>
                    <td className={`${tdCls} text-right`}>
                      <span className={moneySmCls}>{ghs(priceOf(d), code)}</span>
                    </td>
                    <td className={`${tdCls} text-[var(--label-secondary)]`}>{between(d)}</td>
                    <td className={`${tdCls} pr-4`}>
                      <StateBadge state={d.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </ListSection>
  );
}
