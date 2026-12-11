import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, ApiError, cropWord, ghs, intlLocale, placeName, sellerName, shortDate, type Demand, type MatchRow, type OfferThread, type Registries } from '../api';
import { POLL } from '../poll';
import { Advice } from '../components/Advice';
import { CombinedOrder } from '../components/CombinedOrder';
import { CropMark, cropAccent, Glyph } from '../components/engrave';
import { ListRow, ListSection, ListValueRow, RowIcon } from '../components/list';
import { OfferThreadCard } from '../components/OfferThread';
import { ConfirmSheet } from '../components/Sheets';
import { Bar, EmptyState, errorText, LoadGate, PageHeader, StateBadge, destructiveTextCls, gradeWord, toast } from '../components/ui';
import { useT } from '../lib/i18n';
import { deadline, useNowClock } from '../lib/time';

/** UPPER_EAST → "Upper East": region codes never reach the screen raw. */
const regionLabel = (code: string): string =>
  code
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');

/** A match still waiting on the farmer, with a time it lapses. */
const isOffered = (m: MatchRow): boolean =>
  m.expiresAt !== null && (m.contractState ? m.contractState === 'OFFERED' : m.status === 'offered');

/** A match as the server now sends it: where the farmer and the lot are (either may be null). */
type Match = MatchRow & {
  farmerDistrict?: string | null;
  lotCommunity?: string | null;
  /** Whether the lot meets everything asked for, or only part. Older servers leave these out. */
  fit?: 'exact' | 'partial' | null;
  gaps?: Array<{ kind: string; sentence: string }>;
  missing?: Array<{ kind: string; sentence: string }>;
};

interface DemandDetail {
  demand: Demand;
  matches: Match[];
  /** Negotiations this request started or received. Optional: older servers leave it out. */
  offers?: OfferThread[];
}

export function DemandDetailPage() {
  const { t, tn, code } = useT();
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const queryKey = ['demand', id] as const;
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey,
    queryFn: () => api<DemandDetail>(`/api/demands/${id}`),
    refetchInterval: POLL.active,
  });
  const { data: registries } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  // The soonest live match deadline drives the clock; with none on screen it does not tick.
  const soonest = (data?.matches ?? [])
    .filter(isOffered)
    .map((m) => m.expiresAt!)
    .sort((a, b) => a - b)[0];
  const now = useNowClock(soonest ?? null);

  const [confirming, setConfirming] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const withdraw = useMutation({
    mutationFn: () => api<{ demand: Demand }>(`/api/demands/${id}/withdraw`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['demand', id] });
      void queryClient.invalidateQueries({ queryKey: ['demands'] });
      void queryClient.invalidateQueries({ queryKey: ['buyer-offers'] });
      void queryClient.invalidateQueries({ queryKey: ['engine-feed'] });
      setConfirming(false);
      toast(t('web.demand.withdrawn', 'Order withdrawn. Any farmer with an open offer on it gets a text.'));
    },
    onError: (err) => {
      const codeOf = err instanceof ApiError ? err.code : undefined;
      // The server decides; these say what it decided, and the page looks again.
      if (codeOf === 'REQUEST_CLOSED' || codeOf === 'STATE_CHANGED') void refetch();
      setWithdrawError(
        codeOf === 'REQUEST_IN_USE'
          ? t('web.demand.withdrawInUse', 'A sale from this order is already under way, so the order cannot be withdrawn. Open the sale to see where it is.')
          : codeOf === 'REQUEST_CLOSED'
            ? t('web.demand.withdrawClosed', 'This order is already closed. There is nothing to withdraw.')
            : codeOf === 'STATE_CHANGED'
              ? t('web.demand.withdrawChanged', 'Something on this order just changed. Look again, then try once more.')
              : errorText(err, t, t('web.demand.withdrawFailed', 'Your order was not withdrawn. Try again.')),
      );
    },
  });

  const back = { to: '/orders', label: t('web.orders.title', 'Orders') };
  const title = t('web.demand.pageTitle', 'Order');

  if (!data)
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={title} back={back} />
        <LoadGate isError={isError} error={error} retrying={isFetching} onRetry={() => void refetch()} label={t('web.demand.loadLabel', 'this order')} />
      </div>
    );
  const { demand, matches } = data;
  const offers = data.offers ?? [];
  const n = matches.length;
  const regionName = (rc: string) => registries?.regions.find((r) => r.code === rc)?.name ?? regionLabel(rc);
  const commodity = registries?.commodities.find((c) => c.id === demand.commodityId) ?? null;
  const cropName = commodity?.name ?? null;
  const accent = cropAccent(commodity?.code ?? '');
  const kg = (v: number) => v.toLocaleString(intlLocale(code));
  const topPrice = Math.max(demand.priceTerms.A, demand.priceTerms.B, demand.priceTerms.C);
  const maxHold = Math.round(demand.quantityKg * topPrice);
  const combined = demand.combinedMinKg != null;
  // Once a combined order is confirmed, each part's own sale says what is held; the request's ceiling no longer does.
  const placed = combined && demand.combinedConfirmedAt != null;
  // Withdraw while the order is still looking, or fulfilled with an offer still open. The server has the last word.
  const canWithdraw =
    demand.status === 'open' || demand.status === 'partially_matched' || (demand.status === 'fulfilled' && offers.some((o) => o.status === 'open'));

  const fitWord = (score: number) =>
    score >= 0.75
      ? t('web.demand.fitStrong', 'Strong fit')
      : score >= 0.5
        ? t('web.demand.fitGood', 'Good fit')
        : t('web.demand.fitPossible', 'Possible fit');

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader
        title={title}
        back={back}
        summary={
          cropName
            ? t('web.demand.titleCrop', 'Your order for {kg} kg {crop}', { kg: kg(demand.quantityKg), crop: cropWord(cropName, code) })
            : t('web.demand.title', 'Your order')
        }
      />

      {/* ── Summary ── */}
      <ListSection>
        <ListRow
          record
          leading={
            <RowIcon wash={accent.wash} ink={accent.ink}>
              <CropMark code={commodity?.code ?? ''} />
            </RowIcon>
          }
          title={cropName ?? t('web.orders.crop', 'Produce')}
          subtitle={t('web.demand.postedOn', 'Posted {date}', { date: shortDate(demand.createdAt, code) })}
          trailing={<StateBadge state={demand.status} />}
        />
        <ListValueRow label={t('web.demand.quantity', 'Quantity')} value={<span className="serial font-normal">{t('web.demand.kg', '{kg} kg', { kg: kg(demand.quantityKg) })}</span>} />
        <ListValueRow label={t('web.demand.remaining', 'Still needed')} value={<span className="serial font-normal">{t('web.demand.kg', '{kg} kg', { kg: kg(demand.remainingKg) })}</span>} />
        <ListValueRow label={t('web.demand.minGrade', 'Lowest grade you take')} value={gradeWord(demand.minBand, t)} />
        <ListValueRow
          label={t('web.demand.window', 'Wanted between')}
          value={t('web.demand.windowValue', '{from} and {to}', { from: shortDate(demand.windowStart, code), to: shortDate(demand.windowEnd, code) })}
        />
        <ListValueRow label={t('web.demand.deliverTo', 'Deliver to')} value={regionName(demand.regionCode)} />
      </ListSection>

      {/* ── Money: the price for each grade, then the most the order can hold ── */}
      <ListSection
        header={t('web.demand.prices', 'Your price per kg')}
        footer={
          placed
            ? undefined
            : combined
            ? t('web.demand.moneyNoteCombined', 'Nothing is taken until you confirm the whole order.')
            : t('web.demand.moneyNote', 'Nothing is taken until a farmer accepts. You pay for the grade the produce gets; rejected produce is paid 0.')
        }
      >
        <ListValueRow label={gradeWord('A', t)} value={ghs(demand.priceTerms.A, code)} money />
        <ListValueRow label={gradeWord('B', t)} value={ghs(demand.priceTerms.B, code)} money />
        <ListValueRow label={gradeWord('C', t)} value={ghs(demand.priceTerms.C, code)} money />
        {!placed && maxHold > 0 && <ListValueRow label={t('web.demand.maxHold', 'Held at most')} value={ghs(maxHold, code)} total />}
      </ListSection>

      {combined && <CombinedOrder demand={demand} />}

      <Advice
        path={`/api/demands/${encodeURIComponent(demand.id)}/advice`}
        queryKey={['demand', demand.id]}
        title={t('web.advice.demandTitle', 'Good to know for this order')}
      />

      {offers.length > 0 && (
        <section aria-labelledby="demand-offers" className="mb-8">
          <h2 id="demand-offers" className="mb-2 text-title2 text-[var(--label)]">
            {tn('web.demand.offersTitle', offers.length, { one: '{count} offer on this order', other: '{count} offers on this order' })}
          </h2>
          <div className="grid gap-3">
            {offers.map((o) => (
              <OfferThreadCard key={o.id} offer={o} party="buyer" queryKey={[...queryKey]} />
            ))}
          </div>
        </section>
      )}

      {/* ── The farmers matched, best fit first. A combined order lists its farmers above. ── */}
      {(!combined || n > 0) && (
      <section aria-labelledby="demand-matches" className="mb-8">
        <div className="mb-2">
          <h2 id="demand-matches" className="text-title2 text-[var(--label)]">
            {t('web.demand.matchesTitle', 'Farmers matched')}
          </h2>
          {n > 0 && (
            <p className="mt-0.5 text-footnote text-[var(--label-secondary)]">
              {tn('web.demand.lotCount', n, { one: '{count} lot', other: '{count} lots' })} ·{' '}
              {t('web.demand.bestFitFirst', 'Farmers whose produce fits this order, best fit first.')}
            </p>
          )}
        </div>
        {n === 0 ? (
          <EmptyState
            compact
            icon={<Glyph name="farmer" />}
            title={t('web.demand.emptyTitle', 'No farmers matched yet')}
            body={t('web.demand.emptyBody', 'When a farmer lists produce that fits, it shows here straight away. We also check again every minute.')}
          />
        ) : (
          <ul className="certificate overflow-hidden">
            {matches.map((m) => {
              const state = m.contractState ?? m.status;
              const due = isOffered(m) ? deadline(m.expiresAt!, t, now, code) : null;
              // Where: the lot's community, then the farmer's district, then the region.
              const where = [placeName(m.lotCommunity ?? null), placeName(m.farmerDistrict ?? null), m.farmerRegion ? regionName(m.farmerRegion) : null]
                .filter((x, i, all): x is string => Boolean(x) && all.indexOf(x) === i)
                .join(', ');
              return (
                <li
                  key={m.id}
                  className="relative after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden"
                >
                  <div className="px-4 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <div className="min-w-0">
                        <p className="text-headline text-[var(--label)]">{sellerName(m.farmerName, t)}</p>
                        <p className="text-subhead text-[var(--label-secondary)]">
                          {where
                            ? t('web.demand.placeKm', '{region} · {km} km away', { region: where, km: m.breakdown.distanceKm })
                            : t('web.demand.kmAway', '{km} km away', { km: m.breakdown.distanceKm })}
                        </p>
                      </div>
                      <StateBadge state={state} />
                    </div>
                    <p className="mt-1.5 text-subhead text-[var(--label)]">
                      <span className="serial">{t('web.demand.kgForYou', '{kg} kg for you', { kg: kg(m.allocatedKg) })}</span>
                      {' · '}
                      {m.fit === 'exact' ? t('web.demand.fitExact', 'Exact match') : m.fit === 'partial' ? t('web.demand.fitPartial', 'Partial match') : fitWord(m.score)}
                    </p>
                    {due && (
                      <p className={`mt-1 text-footnote ${due.soon ? 'font-semibold text-[var(--red)]' : 'text-[var(--label-secondary)]'}`}>
                        {t('web.demand.offerDue', '{line}. If the farmer does not answer by then, the offer ends.', { line: due.line })}
                      </p>
                    )}
                    <details className="group mt-1">
                      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-subhead text-[var(--tint)] transition-opacity active:opacity-50 [&::-webkit-details-marker]:hidden">
                        {t('web.demand.why', 'Why this farmer')}
                        <Glyph name="chevronRight" strokeWidth={2} className="h-3 w-3 transition-transform group-open:rotate-90" />
                      </summary>
                      <div className="mb-1 space-y-1.5">
                        {/* What the lot does not meet, or what is not known about it, in the server's own sentences. */}
                        {[...(m.gaps ?? []), ...(m.missing ?? [])].map((g, i) => (
                          <p key={`${g.kind}-${i}`} className="text-subhead text-[var(--label-secondary)]">
                            {g.sentence}
                          </p>
                        ))}
                        <Bar label={t('web.demand.barDistance', 'Nearby')} value={m.breakdown.distance} />
                        <Bar label={t('web.demand.barQuantity', 'Amount fit')} value={m.breakdown.quantityFit} />
                        <Bar label={t('web.demand.barHistory', 'Track record')} value={m.breakdown.farmerHistory} />
                      </div>
                    </details>
                  </div>
                  {m.contractId && (
                    <ListRow
                      to={`/deals/${m.contractId}`}
                      title={<span className="text-[var(--tint)]">{t('web.demand.openSale', 'Open the sale')}</span>}
                      className="min-h-11 py-2"
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      )}


      {canWithdraw && (
        <ListSection footer={t('web.demand.withdrawNote', 'Farmers stop seeing this order. Any offer still open on it ends, and those farmers get a text.')}>
          <button
            type="button"
            className={`${destructiveTextCls} flex min-h-[var(--row-min)] w-full justify-start rounded-none px-4 text-left`}
            aria-haspopup="dialog"
            onClick={() => {
              setWithdrawError(null);
              setConfirming(true);
            }}
          >
            {t('web.demand.withdraw', 'Withdraw this order')}
          </button>
        </ListSection>
      )}

      {confirming && (
        <ConfirmSheet
          tone="danger"
          title={t('web.demand.withdrawTitle', 'Withdraw this order?')}
          body={t('web.demand.withdrawBody', 'Farmers stop seeing it, and any offer still open on it ends. Farmers with an open offer get a text. This cannot be undone.')}
          summary={[
            { label: t('web.demand.rowCrop', 'Crop'), value: cropName ?? t('web.orders.crop', 'Produce') },
            { label: t('web.demand.quantity', 'Quantity'), value: t('web.demand.kg', '{kg} kg', { kg: kg(demand.quantityKg) }) },
            ...(offers.some((o) => o.status === 'open')
              ? [
                  {
                    label: t('web.demand.rowOpenOffers', 'Open offers that end'),
                    value: String(offers.filter((o) => o.status === 'open').length),
                  },
                ]
              : []),
          ]}
          confirm={t('web.demand.withdrawConfirm', 'Withdraw order')}
          busy={withdraw.isPending}
          onConfirm={() => {
            setWithdrawError(null);
            withdraw.mutate();
          }}
          onClose={() => {
            if (!withdraw.isPending) setConfirming(false);
          }}
          error={withdrawError}
        />
      )}
    </div>
  );
}
