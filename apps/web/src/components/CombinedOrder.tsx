import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, ghs, intlLocale, placeName, sellerName, shortDate, type CombinedPart, type CombinedProposal, type Demand } from '../api';
import { useT } from '../lib/i18n';
import { POLL } from '../poll';
import { usePublicConfig } from './publicConfig';
import { ConfirmSheet } from './Sheets';
import { btnLargeCls, errorText, GradeBadge, gradeNote, LoadGate, moneySmCls, pushNav, StateBadge, textLinkCls, toast } from './ui';

/**
 * One order filled by several farmers (docs/specs/groups.md), for the buyer: who has been
 * asked, who has said yes, and the one button that makes it an order. Nothing is charged
 * before that button, and it takes the parts named in the sheet or none of them.
 */
export function CombinedOrder({ demand }: { demand: Demand }) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const queryKey = ['demand', demand.id, 'combined'] as const;
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey,
    queryFn: () => api<{ proposal: CombinedProposal }>(`/api/demands/${demand.id}/combined`),
    refetchInterval: POLL.active,
  });
  const percent = usePublicConfig()?.platformFeePercent ?? 0;
  const [reviewing, setReviewing] = useState(false);
  const [leftOut, setLeftOut] = useState<Set<string>>(new Set());
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['demand', demand.id] });
    void queryClient.invalidateQueries({ queryKey: ['demands'] });
    void queryClient.invalidateQueries({ queryKey: ['buyer-offers'] });
  };

  const confirm = useMutation({
    mutationFn: (body: { offerIds: string[]; total: number }) =>
      api<{ proposal: CombinedProposal }>(`/api/demands/${demand.id}/combined/confirm`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      setReviewing(false);
      refreshAll();
      toast(t('web.combined.confirmedToast', 'Order confirmed. Approve the payment for each farmer’s part.'));
    },
    onError: (err) => {
      const said = errorText(err, t, t('web.combined.confirmFailed', 'The order was not confirmed. Nothing was charged. Try again.'));
      // The proposal moved under the buyer: look again before anything else.
      if (err instanceof ApiError && err.status === 409) {
        refreshAll();
        // Produce that sold elsewhere can be left out right here; anything else starts over.
        if (err.code !== 'NOT_ENOUGH_LEFT' && err.code !== 'LOT_CLOSED') {
          setReviewing(false);
          setNotice(said);
          return;
        }
      }
      setSheetError(said);
    },
  });

  const header = (
    <h2 id="combined-order" className="mb-2 text-title2 text-[var(--label)]">
      {t('web.combined.title', 'Your combined order')}
    </h2>
  );
  if (!data) {
    return (
      <section aria-labelledby="combined-order" className="mb-8">
        {header}
        <LoadGate isError={isError} error={error} retrying={isFetching} onRetry={() => void refetch()} label={t('web.combined.loadLabel', 'the farmers on this order')} />
      </section>
    );
  }

  const p = data.proposal;
  const kg = (v: number) => Math.round(v).toLocaleString(intlLocale(code));
  const confirmed = p.confirmedAt !== null;
  const cancelled = demand.status === 'cancelled';
  const closed = !confirmed && (cancelled || demand.status === 'expired');
  const agreed = p.parts.filter((x) => x.status === 'agreed');
  const chosen = agreed.filter((x) => !leftOut.has(x.offerId));
  const chosenKg = chosen.reduce((sum, x) => sum + x.kg, 0);
  const chosenTotal = chosen.reduce((sum, x) => sum + x.total, 0);
  // Rounded part by part, as the server charges it.
  const chosenFee = chosen.reduce((sum, x) => sum + Math.round((x.total * percent) / 100), 0);
  const enough = chosenKg >= p.minKg - 1e-9;

  const status = cancelled && confirmed
    ? t('web.combined.cancelledShort', 'A payment did not go through, and what was left was below your minimum. The order was cancelled and any money held goes back.')
    : confirmed
      ? t('web.combined.confirmedOn', 'Confirmed {date}. Each farmer’s part is paid for, collected and checked on its own.', { date: shortDate(p.confirmedAt!, code) })
      : closed
        ? t('web.combined.closed', 'This order is closed. Nothing was charged.')
        : p.complete
          ? t('web.combined.ready', 'Enough farmers have said yes. Confirm to place the order.')
          : t('web.combined.waiting', 'Waiting for enough farmers to say yes. Nothing is charged until you confirm.');

  const place = (x: CombinedPart) => [placeName(x.community), x.regionName].filter(Boolean).join(', ');
  const line = (x: CombinedPart) =>
    t('web.combined.partLine', '{units} × {unit} ({kg} kg) at {price} per {unit}', { units: x.units, unit: x.unitName, kg: kg(x.kg), price: ghs(x.pricePerUnit, code) });

  const review = () => {
    setLeftOut(new Set());
    setSheetError(null);
    setNotice(null);
    confirm.reset();
    setReviewing(true);
  };

  return (
    <section aria-labelledby="combined-order" className="mb-8">
      {header}
      <div className="certificate p-4 sm:p-5">
        <p className="text-headline text-[var(--label)]">
          {p.agreedKg > p.minKg
            ? t('web.combined.agreedKg', '{agreed} kg agreed', { agreed: kg(p.agreedKg) })
            : t('web.combined.progress', '{agreed} of {min} kg agreed', { agreed: kg(p.agreedKg), min: kg(p.minKg) })}
        </p>
        <div aria-hidden="true" className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--fill-strong)]">
          <div className="h-full rounded-full bg-[var(--tint-fill)]" style={{ width: `${Math.min(100, Math.round((p.agreedKg / p.minKg) * 100))}%` }} />
        </div>
        {p.minKg < p.quantityKg && (
          <p className="mt-2 text-subhead text-[var(--label-secondary)]">
            {t('web.combined.askedFor', 'You asked for {qty} kg and will take {min} kg or more.', { qty: kg(p.quantityKg), min: kg(p.minKg) })}
          </p>
        )}
        {!confirmed && p.askedKg > 0 && (
          <p className="mt-1 text-subhead text-[var(--label-secondary)]">
            {t('web.combined.stillAsked', '{kg} kg more is waiting for farmers to answer.', { kg: kg(p.askedKg) })}
          </p>
        )}
        <p className="mt-3 text-subhead leading-relaxed text-[var(--label)]" role="status">
          {status}
        </p>
        {notice && (
          <p className="mt-3 rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead text-[var(--label)]" role="alert">
            {notice}
          </p>
        )}
      </div>

      {p.parts.length > 0 && (
        <ul className="certificate mt-3 overflow-hidden">
          {p.parts.map((x) => (
            <li
              key={x.offerId}
              className="relative px-4 py-3 after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden"
            >
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-headline text-[var(--label)]">
                    {sellerName(x.farmerName, t)}
                    {x.qualityDeclared ? (
                      <GradeBadge grade={x.grade} />
                    ) : (
                      <span className="stamp inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
                        {t('web.market.notGraded', 'Not yet graded')}
                      </span>
                    )}
                  </p>
                  <p className="text-subhead text-[var(--label-secondary)]">{place(x)}</p>
                </div>
                {x.status === 'ordered' ? (
                  <StateBadge state={x.contractState ?? 'ACCEPTED'} />
                ) : (
                  <StateBadge
                    state={x.status === 'agreed' ? 'accepted' : 'pending'}
                    label={x.status === 'agreed' ? t('web.combined.saidYes', 'Said yes') : t('web.combined.asked', 'Not answered yet')}
                  />
                )}
              </div>
              <p className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 text-subhead text-[var(--label)]">
                <span>{line(x)}</span>
                <span className={moneySmCls}>{ghs(x.total, code)}</span>
              </p>
              {x.group && (
                <p className="text-footnote text-[var(--label-secondary)]">
                  {t('web.offer.throughGroup', 'Through the group {group}', { group: x.group.name })}
                  {!x.group.verified && ` · ${t('web.verify.notYet', 'Not yet verified')}`}
                </p>
              )}
              {x.contractId && (
                <Link to={`/deals/${x.contractId}`} viewTransition onClick={pushNav} className={`${textLinkCls} inline-flex min-h-11 items-center text-subhead font-semibold text-[var(--tint)]`}>
                  {t('web.demand.openSale', 'Open the sale')}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {p.parts.length > 0 && <p className="px-4 pt-2 text-footnote text-[var(--label-secondary)]">{gradeNote(t)}</p>}

      {!confirmed && !closed && (
        <div className="mt-4">
          <button type="button" className={`${btnLargeCls} ${p.complete ? '' : 'opacity-60'}`} aria-disabled={!p.complete || undefined} onClick={() => p.complete && review()}>
            {t('web.combined.review', 'Check and confirm the order')}
          </button>
          {!p.complete && (
            <p className="mt-2 px-4 text-footnote text-[var(--label-secondary)]">
              {t('web.combined.notYet', 'You can confirm once {min} kg is agreed. To change one farmer’s price, use their offer below.', { min: kg(p.minKg) })}
            </p>
          )}
        </div>
      )}

      {reviewing && (
        <ConfirmSheet
          title={t('web.combined.sheetTitle', 'Confirm this order?')}
          body={t('web.combined.sheetBody', 'All the parts below become orders together, or none does. You approve one payment for each.')}
          summary={[
            { label: t('web.combined.rowKg', 'Produce'), value: t('web.demand.kg', '{kg} kg', { kg: kg(chosenKg) }) },
            { label: t('web.combined.rowGoods', 'Farmers’ prices'), value: ghs(chosenTotal, code), money: true },
            ...(chosenFee > 0 ? [{ label: t('web.combined.rowFee', 'F2M service fee'), value: ghs(chosenFee, code), money: true }] : []),
            { label: t('web.combined.rowPay', 'You pay'), value: ghs(chosenTotal + chosenFee, code), money: true, total: true },
          ]}
          confirm={tn('web.combined.confirmN', chosen.length, { one: 'Confirm {count} part', other: 'Confirm {count} parts' })}
          busy={confirm.isPending}
          error={sheetError}
          onConfirm={() => {
            if (!enough) {
              setSheetError(t('web.combined.tooFew', 'These parts make {kg} kg. This order needs at least {min} kg.', { kg: kg(chosenKg), min: kg(p.minKg) }));
              return;
            }
            setSheetError(null);
            confirm.mutate({ offerIds: chosen.map((x) => x.offerId), total: chosenTotal });
          }}
          onClose={() => {
            if (!confirm.isPending) setReviewing(false);
          }}
        >
          <ul className="certificate overflow-hidden">
            {agreed.map((x) => (
              <li key={x.offerId} className="relative after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden">
                <label className="flex min-h-11 items-start gap-3 px-4 py-3">
                  <input
                    type="checkbox"
                    className="mt-1 h-5 w-5 shrink-0 accent-[var(--tint)]"
                    checked={!leftOut.has(x.offerId)}
                    onChange={() => {
                      setSheetError(null);
                      setLeftOut((cur) => {
                        const next = new Set(cur);
                        if (next.has(x.offerId)) next.delete(x.offerId);
                        else next.add(x.offerId);
                        return next;
                      });
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-body font-semibold text-[var(--label)]">{sellerName(x.farmerName, t)}</span>
                    <span className="block text-subhead text-[var(--label-secondary)]">{line(x)}</span>
                  </span>
                  <span className={moneySmCls}>{ghs(x.total, code)}</span>
                </label>
              </li>
            ))}
          </ul>
        </ConfirmSheet>
      )}
    </section>
  );
}
