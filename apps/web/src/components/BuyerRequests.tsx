import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { api, cropWord, ghs, intlLocale, shortDate, type FarmerDashboard, type FarmerRequest, type OfferThread, type Registries } from '../api';
import { useT } from '../lib/i18n';
import { POLL } from '../poll';
import { cedis, parseCedis } from './LotBidForm';
import { QuantityField } from './list';
import { SheetFrame } from './Sheets';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  ErrorStamp,
  errorText,
  fieldAria,
  fieldCls,
  FormField,
  gradeWord,
  toast,
} from './ui';

/**
 * "What buyers want" on the Seller desk: the open buyer requests, nearest first, and a way
 * to offer one of the farmer's own listings against one (POST /api/farmer/requests/:id/offers).
 * Offering sells nothing: the buyer answers, and on a combined order nothing is sold until
 * the buyer confirms the whole order.
 */

export const REQUESTS_KEY = ['farmer-requests'] as const;
const DASHBOARD_KEY = ['farmer-dashboard'] as const;
const SHOWN = 3;

type Lot = FarmerDashboard['lots'][number];

export function useBuyerRequests() {
  return useQuery({
    queryKey: REQUESTS_KEY,
    queryFn: () => api<{ requests: FarmerRequest[] }>('/api/farmer/requests'),
    refetchInterval: POLL.ambient,
  });
}

/** A listing of the right crop that has at least one whole unit the request can still take. */
interface Candidate {
  lot: Lot;
  unitCode: string;
  kgPerUnit: number;
  maxUnits: number;
}

const BAND_RANK: Record<string, number> = { A: 0, B: 1, C: 2 };

function candidates(request: FarmerRequest, lots: Lot[], registries: Registries | undefined): Candidate[] {
  const crop = registries?.commodities.find((c) => c.code === request.commodityCode);
  if (!crop) return [];
  return lots
    .filter((l) => l.commodityCode === request.commodityCode && (l.status === 'registered' || l.status === 'matched') && l.remainingKg > 0)
    // A combined order takes nothing below its lowest grade (the server refuses it): do not offer such a lot.
    .filter((l) => !request.combined || !(l.declaredBand in BAND_RANK) || !(request.minBand in BAND_RANK) || BAND_RANK[l.declaredBand]! <= BAND_RANK[request.minBand]!)
    .flatMap((lot) => {
      const unit = crop.units.find((u) => u.name === lot.unitName);
      if (!unit || unit.kgPerUnit <= 0) return [];
      const maxUnits = Math.min(Math.floor(lot.remainingKg / unit.kgPerUnit + 1e-9), Math.floor(request.remainingKg / unit.kgPerUnit + 1e-9));
      return maxUnits >= 1 ? [{ lot, unitCode: unit.code, kgPerUnit: unit.kgPerUnit, maxUnits }] : [];
    });
}

export function BuyerRequests({ lots, registries, answered }: { lots: Lot[]; registries: Registries | undefined; answered: ReadonlySet<string> }) {
  const { t, tn, code } = useT();
  const requests = useBuyerRequests().data?.requests;
  const [all, setAll] = useState(false);
  const [offering, setOffering] = useState<{ request: FarmerRequest; options: Candidate[] } | null>(null);
  if (!requests || requests.length === 0) return null;
  const shown = all ? requests : requests.slice(0, SHOWN);

  return (
    <section aria-labelledby="buyer-requests" className="mb-8">
      <h2 id="buyer-requests" className="mb-1 text-title2 text-[var(--label)]">
        {t('web.requests.title', 'What buyers want')}
      </h2>
      <p className="mb-3 text-subhead text-[var(--label-secondary)]">{t('web.requests.intro', 'Open requests from buyers, nearest first. Offering sells nothing until the buyer says yes.')}</p>
      <div className="flex flex-col gap-3">
        {shown.map((r) => {
          const crop = cropWord(r.commodityName, code);
          const options = candidates(r, lots, registries);
          return (
            <article key={r.id} className="certificate p-4">
              <h3 className="text-headline text-[var(--label)]">{t('web.requests.wants', '{buyer} wants {crop}', { buyer: r.buyerName, crop })}</h3>
              <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
                {r.targetPricePerKg !== null
                  ? t('web.requests.line', '{kg} kg · from {price} per kg · by {date}', {
                      kg: Math.floor(r.remainingKg).toLocaleString(intlLocale(code)),
                      price: ghs(r.targetPricePerKg, code),
                      date: shortDate(r.windowEnd, code),
                    })
                  : t('web.requests.lineNoPrice', '{kg} kg · by {date}', { kg: Math.floor(r.remainingKg).toLocaleString(intlLocale(code)), date: shortDate(r.windowEnd, code) })}
              </p>
              <p className="text-subhead text-[var(--label-secondary)]">
                {t('web.requests.where', '{place} · {km} km away', { place: r.regionName, km: r.distanceKm.toLocaleString(intlLocale(code)) })}
              </p>
              <p className="text-subhead text-[var(--label-secondary)]">
                {t('web.requests.minGrade', 'Lowest grade taken: {grade}', { grade: gradeWord(r.minBand, t) })}
              </p>
              {r.combined && (
                <p className="mt-2 rounded-notice bg-[var(--orange-wash)] px-3 py-2 text-subhead text-[var(--label)]">
                  {t('web.requests.combined', 'This buyer is filling one order from several farmers. Nothing is sold unless the buyer confirms the whole order.')}
                </p>
              )}
              {answered.has(r.id) ? (
                <p className="mt-2 text-subhead text-[var(--label-secondary)]">
                  {t('web.requests.already', 'You already have an offer with this buyer. It is under your offers.')}
                </p>
              ) : options.length > 0 ? (
                <button type="button" className={`${btnTintedCls} mt-3`} onClick={() => setOffering({ request: r, options })}>
                  {t('web.requests.offer', 'Offer my {crop}', { crop })}
                </button>
              ) : (
                <p className="mt-2 text-subhead text-[var(--label-secondary)]">
                  {t('web.requests.noLot', 'You have no {crop} on the market that fits. List some to offer on this.', { crop })}
                </p>
              )}
            </article>
          );
        })}
      </div>
      {requests.length > SHOWN && (
        <button type="button" className={`${btnTintedCls} mt-3`} aria-expanded={all} onClick={() => setAll(!all)}>
          {all
            ? t('web.requests.fewer', 'Show fewer')
            : tn('web.requests.more', requests.length - SHOWN, { one: 'Show {count} more request', other: 'Show {count} more requests' })}
        </button>
      )}
      {offering && <OfferSheet request={offering.request} options={offering.options} onClose={() => setOffering(null)} />}
    </section>
  );
}

type Field = 'qty' | 'price';

function OfferSheet({ request, options, onClose }: { request: FarmerRequest; options: Candidate[]; onClose: () => void }) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const uid = useId();
  const ids = { lot: `${uid}-lot`, qty: `${uid}-qty`, price: `${uid}-price` };
  const formId = `${uid}-form`;
  const crop = cropWord(request.commodityName, code);

  const [lotId, setLotId] = useState(options[0]!.lot.id);
  const pick = options.find((o) => o.lot.id === lotId) ?? options[0]!;
  const unit = cropWord(pick.lot.unitName, code);
  const buyerPerUnit = request.targetPricePerKg !== null ? Math.round(request.targetPricePerKg * pick.kgPerUnit) : null;
  const startPrice = (c: Candidate): string => {
    const own = c.lot.askingPricePerUnit ?? (c.lot.askingPricePerKg !== null ? Math.round(c.lot.askingPricePerKg * c.kgPerUnit) : null);
    const basis = own ?? (request.targetPricePerKg !== null ? Math.round(request.targetPricePerKg * c.kgPerUnit) : null);
    return basis !== null ? (basis / 100).toFixed(2) : '';
  };
  const [qty, setQty] = useState(String(pick.maxUnits));
  const [price, setPrice] = useState(startPrice(pick));
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);

  const units = /^\d+$/.test(qty.trim()) ? Number(qty.trim()) : NaN;
  const pricePesewas = parseCedis(price);
  const validUnits = Number.isInteger(units) && units > 0 && units <= pick.maxUnits;
  const total = validUnits && pricePesewas !== null ? units * pricePesewas : null;

  function problem(field: Field, v: { qty: string; price: string }): string | undefined {
    if (field === 'qty') {
      const raw = v.qty.trim();
      if (!raw) return t('web.requests.qtyMissing', 'Enter how many you can offer, like {n}.', { n: pick.maxUnits });
      if (!/^\d+$/.test(raw) || Number(raw) <= 0) return t('web.requests.qtyWhole', 'Enter a whole number above 0.');
      if (Number(raw) > pick.maxUnits)
        return tn('web.requests.qtyTooMany', pick.maxUnits, { one: 'You can offer {count} {unit} at most here.', other: 'You can offer {count} {unit} at most here.' }, { unit });
      return undefined;
    }
    if (!v.price.trim()) return t('web.requests.priceMissing', 'Enter your price per {unit}, like 250.', { unit });
    return parseCedis(v.price) !== null ? undefined : t('web.requests.priceInvalid', 'Enter a price above 0 in numbers only, like 250.');
  }

  const send = useMutation({
    mutationFn: () =>
      api<{ offer: OfferThread }>(`/api/farmer/requests/${request.id}/offers`, {
        method: 'POST',
        body: JSON.stringify({ lotId: pick.lot.id, units, pricePerUnit: pricePesewas }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: REQUESTS_KEY });
      void queryClient.invalidateQueries({ queryKey: DASHBOARD_KEY });
      toast(t('web.requests.sent', 'Offer sent to {buyer}. They answer next.', { buyer: request.buyerName }));
      onClose();
    },
    onError: (err) => setError(errorText(err, t, t('web.requests.failed', 'Your offer did not go through. Try again.'))),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (send.isPending || sending.current) return;
    const found: Partial<Record<Field, string>> = {};
    for (const f of ['qty', 'price'] as Field[]) {
      const m = problem(f, { qty, price });
      if (m) found[f] = m;
    }
    setErrors(found);
    const first = (['qty', 'price'] as Field[]).find((f) => found[f]);
    if (first) {
      document.getElementById(ids[first])?.focus();
      return;
    }
    setError(null);
    sending.current = true;
    send.mutate(undefined, {
      onSettled: () => {
        sending.current = false;
      },
    });
  }

  const dirty = qty !== String(pick.maxUnits) || price !== startPrice(pick);
  return (
    <SheetFrame
      title={t('web.requests.sheetTitle', 'Offer on this request')}
      onClose={() => !send.isPending && onClose()}
      surface="grouped"
      dirty={dirty && !send.isPending}
      footer={
        <>
          {error && <ErrorStamp message={error} onDismiss={() => setError(null)} className="mb-3" />}
          <button type="submit" form={formId} className={btnLargeCls} aria-disabled={send.isPending || undefined} aria-busy={send.isPending || undefined}>
            <BusyLabel
              busy={send.isPending}
              label={total !== null ? t('web.requests.submitAmt', 'Send offer · GHS {total}', { total: cedis(total, code) }) : t('web.requests.submit', 'Send offer')}
              busyLabel={t('web.requests.sending', 'Sending your offer…')}
            />
          </button>
        </>
      }
    >
      <div className="certificate p-4">
        <p className="text-headline text-[var(--label)]">{t('web.requests.wants', '{buyer} wants {crop}', { buyer: request.buyerName, crop })}</p>
        <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
          {t('web.requests.needs', 'Still needs {kg} kg · {grade}', { kg: Math.floor(request.remainingKg).toLocaleString(intlLocale(code)), grade: gradeWord(request.minBand, t) })}
        </p>
      </div>

      <form id={formId} noValidate onSubmit={submit} aria-busy={send.isPending || undefined} className="mt-5 flex flex-col gap-5">
        {options.length > 1 && (
          <FormField id={ids.lot} label={t('web.requests.whichLot', 'Which listing')}>
            <select
              id={ids.lot}
              className={fieldCls}
              value={lotId}
              onChange={(e) => {
                const next = options.find((o) => o.lot.id === e.target.value);
                if (!next) return;
                setLotId(next.lot.id);
                setQty(String(next.maxUnits));
                setPrice(startPrice(next));
                setErrors({});
              }}
            >
              {options.map((o) => (
                <option key={o.lot.id} value={o.lot.id}>
                  {t('web.requests.lotOption', '{code} · {kg} kg left', { code: o.lot.lotCode, kg: Math.floor(o.lot.remainingKg).toLocaleString(intlLocale(code)) })}
                </option>
              ))}
            </select>
          </FormField>
        )}

        <QuantityField
          id={ids.qty}
          label={t('web.requests.qtyLabel', 'How many')}
          unit={unit}
          value={qty}
          min={1}
          max={pick.maxUnits}
          error={errors.qty}
          hint={tn('web.requests.qtyHint', pick.maxUnits, { one: 'Up to {count} {unit}', other: 'Up to {count} {unit}' }, { unit })}
          onChange={(raw) => setQty(raw.replace(/\s+/g, ''))}
        />

        <FormField
          id={ids.price}
          label={t('web.requests.priceLabel', 'Your price per {unit}', { unit })}
          error={errors.price}
          hint={
            buyerPerUnit !== null
              ? t('web.requests.priceHint', 'The buyer pays from {price} per {unit}. You can ask for more.', { price: ghs(buyerPerUnit, code), unit })
              : t('web.requests.priceHintNone', 'Ask for what you would be happy to get.')
          }
        >
          <div className={affixWrapCls}>
            <span id={`${ids.price}-pre`} className={`${affixTextCls} pl-3`}>
              GHS
            </span>
            <input
              {...fieldAria(ids.price, errors.price, `${ids.price}-pre`, `${ids.price}-per`, `${ids.price}-hint`)}
              className={affixInputCls}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="send"
              value={price}
              onChange={(e) => setPrice(e.target.value.replace(/\s+/g, ''))}
              onBlur={() => price && setErrors((cur) => ({ ...cur, price: problem('price', { qty, price }) }))}
            />
            <span id={`${ids.price}-per`} className={`${affixTextCls} pr-3`}>
              {t('web.requests.perUnit', 'per {unit}', { unit })}
            </span>
          </div>
        </FormField>

        <div className="certificate px-4 py-3">
          <p aria-live="polite" className={total !== null ? 'serial text-title3 text-[var(--label)]' : 'text-body text-[var(--label-secondary)]'}>
            {total !== null
              ? t('web.requests.total', 'Your offer: GHS {total} for {qty} {unit}', { total: cedis(total, code), qty: units, unit })
              : t('web.requests.totalEmpty', 'Enter how many and your price to see your total.')}
          </p>
          <p className="mt-1 text-footnote text-[var(--label-secondary)]">
            {request.combined
              ? t('web.requests.noteCombined', 'Part of a combined order. Nothing is sold unless the buyer confirms the whole order.')
              : t('web.requests.note', 'Nothing is sold yet. The buyer can accept, answer with another price or say no.')}
          </p>
        </div>
      </form>
    </SheetFrame>
  );
}
