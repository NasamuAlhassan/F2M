import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, cropWord, ApiError, ghs, intlLocale, placeName, sellerName, type MarketLot, type OfferThread } from '../api';
import { useT } from '../lib/i18n';
import { deadline } from '../lib/time';
import { CropMark, cropAccent } from './engrave';
import { QuantityField, RowIcon } from './list';
import { PriceHint, usePriceCheck } from './PriceHint';
import { FeeNote } from './FeeNote';
import { ConfirmSheet, SheetFrame } from './Sheets';
import { VerificationBadge } from './VerificationBadge';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  btnLargeCls,
  BusyLabel,
  errorText,
  ErrorStamp,
  fieldAria,
  FormField,
  GradeBadge,
  moneySmCls,
  pushNav,
  toast,
} from './ui';


/** Whole units still on the lot, the way the server counts them (a part-unit never sells alone). */
export function wholeUnitsLeft(lot: Pick<MarketLot, 'remainingKg' | 'kgPerUnit'>): number {
  return lot.kgPerUnit > 0 ? Math.floor(lot.remainingKg / lot.kgPerUnit + 1e-9) : 0;
}

/** The farmer's own asking price per unit, never a market average dressed up as theirs. */
export function askOf(lot: MarketLot): number | null {
  if (lot.askingPricePerUnit != null) return lot.askingPricePerUnit;
  return lot.priceSource === 'asking' ? lot.pricePerUnit : null;
}

/** Above this, or far above the asking or market price, the offer is reviewed once before it goes. */
const REVIEW_ABOVE = 500_000; // GHS 5,000 in pesewas

/** "1,234.50": a figure for a sentence that already says GHS. */
export function cedis(pesewas: number, code: string): string {
  return (pesewas / 100).toLocaleString(intlLocale(code), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * GHS as typed, in pesewas, or null. "2,50" (one or two digits after a comma)
 * is a decimal comma; "1,250" is a thousands comma.
 */
export function parseCedis(raw: string | undefined): number | null {
  let s = (raw ?? '').trim().replace(/\s+/g, '');
  if (!s) return null;
  if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
}

/** The server's word for "you already have an open offer on this lot". */
export const isOfferExists = (err: unknown): boolean => err instanceof ApiError && err.code === 'OFFER_EXISTS';

type Field = 'qty' | 'price';

/**
 * "Make an offer" on one farmer's lot: POST /api/lots/:lotId/bids with whole
 * units and a price per unit in pesewas. The crop and unit are the lot's own;
 * the buyer picks how many and what to pay. Nothing is taken now: the money is
 * held only if the farmer accepts.
 */
export function LotBidSheet({ lot, onClose }: { lot: MarketLot; onClose: () => void }) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const uid = useId();
  const ids = { qty: `${uid}-qty`, price: `${uid}-price` };
  const formId = `${uid}-form`;
  const accent = cropAccent(lot.commodityCode);
  const farmer = sellerName(lot.farmerName, t);
  const crop = cropWord(lot.commodityName, code);
  const unit = cropWord(lot.unitName, code);
  const maxUnits = wholeUnitsLeft(lot);
  const ask = askOf(lot);
  const place = placeName(lot.district);

  const [qty, setQty] = useState(maxUnits > 0 ? String(maxUnits) : '');
  const [price, setPrice] = useState(ask !== null ? (ask / 100).toFixed(2) : '');
  const initialQty = useRef(qty);
  const initialPrice = useRef(price);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const sending = useRef(false);

  const units = /^\d+$/.test(qty.trim()) ? Number(qty.trim()) : NaN;
  const pricePesewas = parseCedis(price);
  const validUnits = Number.isInteger(units) && units > 0 && units <= maxUnits;
  const total = validUnits && pricePesewas !== null ? units * pricePesewas : null;
  const kgFor = (n: number) => Math.round(n * lot.kgPerUnit * 10) / 10;
  const showKg = lot.kgPerUnit > 0 && lot.kgPerUnit !== 1;

  const check = usePriceCheck({ commodityCode: lot.commodityCode, unitCode: lot.unitCode, regionCode: lot.regionCode, price: pricePesewas, side: 'buy' });
  const marketMid = check?.suggested?.perUnit?.mid ?? null;

  function problem(field: Field, v: { qty: string; price: string }): string | undefined {
    if (field === 'qty') {
      const raw = v.qty.trim();
      if (!raw) return t('web.bid.qtyMissing', 'Enter how many you want, like {n}.', { n: maxUnits });
      if (!/^\d+$/.test(raw) || Number(raw) <= 0) return t('web.bid.qtyWhole', 'Enter a whole number above 0.');
      if (Number(raw) > maxUnits)
        return tn('web.bid.qtyTooMany', maxUnits, { one: 'Only {count} {unit} is left on this lot.', other: 'Only {count} {unit} are left on this lot.' }, { unit });
      return undefined;
    }
    if (!v.price.trim()) return t('web.bid.priceMissing', 'Enter your price per {unit}, like 250.', { unit });
    return parseCedis(v.price) !== null ? undefined : t('web.bid.priceInvalid', 'Enter a price above 0 in numbers only, like 250.');
  }

  // While typing: only take an error away once it is fixed, never add one.
  function clearFixed(next: { qty: string; price: string }) {
    setErrors((cur) => {
      const out = { ...cur };
      for (const f of Object.keys(cur) as Field[]) if (cur[f] && !problem(f, next)) delete out[f];
      return out;
    });
  }

  const send = useMutation({
    mutationFn: () =>
      api<{ offer: OfferThread }>(`/api/lots/${lot.id}/bids`, {
        method: 'POST',
        body: JSON.stringify({ units, pricePerUnit: pricePesewas }),
      }),
    onSuccess: ({ offer }) => {
      void queryClient.invalidateQueries({ queryKey: ['buyer-offers'] });
      void queryClient.invalidateQueries({ queryKey: ['market-lots'] });
      void queryClient.invalidateQueries({ queryKey: ['market-lot'] });
      const due = offer?.expiresAt ? deadline(offer.expiresAt, t, Date.now(), code) : null;
      toast(
        due && !due.past
          ? t('web.bid.sent', 'Offer sent to {farmer}. They answer {left}.', { farmer, left: due.left })
          : t('web.bid.sentNoTime', 'Offer sent to {farmer}.', { farmer }),
      );
      setReviewing(false);
      onClose();
    },
    onError: (err) =>
      setError(
        isOfferExists(err)
          ? t('web.bid.alreadyOpen', 'You already have an open offer on this lot. Change or withdraw it from your orders.')
          : errorText(err, t, t('web.bid.failed', 'Your offer did not go through. Try again.')),
      ),
  });

  function go() {
    if (sending.current || send.isPending) return;
    setError(null);
    sending.current = true;
    send.mutate(undefined, {
      onSettled: () => {
        sending.current = false;
      },
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (send.isPending) return;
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
    if (pricePesewas === null || total === null) return;
    // A slip of the thumb (an extra zero) is caught here, before a farmer hears it.
    const far = (ask !== null && pricePesewas > ask * 1.5) || (marketMid !== null && pricePesewas > marketMid * 1.5);
    if (total > REVIEW_ABOVE || far) {
      setError(null);
      setReviewing(true);
      return;
    }
    go();
  }

  const close = () => {
    if (!send.isPending) onClose();
  };
  // One short Headline line in the sheet bar; the crop is in the summary group below it.
  const title = t('web.bid.titleShort', 'Make an offer');
  const dirty = qty !== initialQty.current || price !== initialPrice.current;
  const graded = (lot as MarketLot & { qualityDeclared?: boolean }).qualityDeclared !== false;
  const totalLine =
    total !== null
      ? t('web.bid.total', 'Your offer: GHS {total} for {qty} {unit}', { total: cedis(total, code), qty: units, unit })
      : null;

  // An offer already open on this lot: the server allows one per buyer, so say where it is.
  if (lot.myOffer && lot.myOffer.status === 'open') {
    return (
      <SheetFrame
        title={title}
        onClose={close}
        footer={
          <Link
            to="/orders"
            viewTransition
            onClick={() => {
              pushNav();
              close();
            }}
            className={btnLargeCls}
          >
            {t('web.bid.openOrders', 'See your offer')}
          </Link>
        }
      >
        <p className="leading-relaxed text-[var(--label)]">
          {lot.myOffer.turn === 'buyer'
            ? t('web.bid.existsYourTurn', '{farmer} answered your offer on this lot. It is your turn to reply.', { farmer })
            : t('web.bid.exists', 'You already have an offer with {farmer} on this lot. You can change or withdraw it from your orders.', { farmer })}
        </p>
      </SheetFrame>
    );
  }

  return (
    <>
      <SheetFrame
        title={title}
        onClose={close}
        surface="grouped"
        dirty={dirty && !send.isPending}
        footer={
          maxUnits === 0 ? undefined : (
            <>
              {error && !reviewing && <ErrorStamp message={error} onDismiss={() => setError(null)} className="mb-3" />}
              <button
                type="submit"
                form={formId}
                className={btnLargeCls}
                aria-disabled={send.isPending || undefined}
                aria-busy={(send.isPending && !reviewing) || undefined}
              >
                <BusyLabel
                  busy={send.isPending && !reviewing}
                  label={
                    total !== null
                      ? t('web.bid.submitAmt', 'Send offer · GHS {total}', { total: cedis(total, code) })
                      : t('web.bid.submit', 'Send offer')
                  }
                  busyLabel={t('web.bid.sending', 'Sending your offer…')}
                />
              </button>
            </>
          )
        }
      >
        {/* The crop and unit are the farmer's: shown, not chosen. */}
        <div className="certificate flex items-start gap-3 p-4">
          <RowIcon wash={accent.wash} ink={accent.ink}>
            <CropMark code={lot.commodityCode} />
          </RowIcon>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-headline text-[var(--label)]">
              {crop}
              {graded ? (
                <GradeBadge grade={lot.declaredBand} />
              ) : (
                <span className="stamp inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
                  {t('web.market.notGraded', 'Not yet graded')}
                </span>
              )}
            </p>
            <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
              {place
                ? t('web.bid.fromPlace', '{farmer}, {place}, {region}', { farmer, place, region: lot.regionName })
                : t('web.bid.fromRegion', '{farmer}, {region}', { farmer, region: lot.regionName })}
            </p>
            <VerificationBadge verification={lot.farmerVerification} showUnverified className="mt-1" />
            <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
              {showKg
                ? t('web.bid.soldBy', 'Sold by the {unit} ({kg} kg each)', { unit, kg: lot.kgPerUnit })
                : t('web.bid.soldByPlain', 'Sold by the {unit}', { unit })}
              {' · '}
              {ask !== null ? (
                <span className={moneySmCls}>{t('web.bid.asks', 'asks {price} per {unit}', { price: ghs(ask, code), unit })}</span>
              ) : (
                t('web.bid.noAsk', 'no price set')
              )}
            </p>
          </div>
        </div>

        {maxUnits === 0 ? (
          <p className="mt-4 px-1 leading-relaxed text-[var(--label)]">
            {lot.remainingKg > 0 && lot.kgPerUnit > 1
              ? t('web.bid.lessThanUnit', 'Less than one {unit} is left on this lot ({kg} kg), so it cannot take an offer by the {unit}.', {
                  unit,
                  kg: lot.remainingKg.toLocaleString(intlLocale(code)),
                })
              : t('web.bid.nothingLeft', 'Nothing is left on this lot to make an offer on.')}
          </p>
        ) : (
          <form id={formId} noValidate onSubmit={submit} aria-busy={send.isPending || undefined} className="mt-5 flex flex-col gap-5">
            <QuantityField
              id={ids.qty}
              label={t('web.bid.qtyLabel', 'How many')}
              unit={unit}
              value={qty}
              min={1}
              max={maxUnits}
              error={errors.qty}
              hint={
                showKg
                  ? tn(
                      'web.bid.qtyHintKg',
                      maxUnits,
                      { one: 'Up to {count} {unit} ({kg} kg)', other: 'Up to {count} {unit} ({kg} kg)' },
                      { unit, kg: kgFor(maxUnits).toLocaleString(intlLocale(code)) },
                    )
                  : tn('web.bid.qtyHint', maxUnits, { one: 'Up to {count} {unit}', other: 'Up to {count} {unit}' }, { unit })
              }
              onChange={(raw) => {
                const v = raw.replace(/\s+/g, '');
                setQty(v);
                clearFixed({ qty: v, price });
              }}
            />

            <FormField
              id={ids.price}
              label={t('web.bid.priceLabel', 'Your price per {unit}', { unit })}
              error={errors.price}
              hint={
                ask !== null
                  ? t('web.bid.priceHintAsk', 'Filled in with what {farmer} asks. You can offer less or more.', { farmer })
                  : t('web.bid.priceHintNone', '{farmer} has not set a price. Offer what you would pay.', { farmer })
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
                  onChange={(e) => {
                    const v = e.target.value.replace(/\s+/g, '');
                    setPrice(v);
                    clearFixed({ qty, price: v });
                  }}
                  onBlur={() => price && setErrors((cur) => ({ ...cur, price: problem('price', { qty, price }) }))}
                />
                <span id={`${ids.price}-per`} className={`${affixTextCls} pr-3`}>
                  {t('web.bid.perUnit', 'per {unit}', { unit })}
                </span>
              </div>
              <PriceHint commodityCode={lot.commodityCode} unitCode={lot.unitCode} regionCode={lot.regionCode} price={pricePesewas} side="buy" />
            </FormField>

            {/* The money, live, before the yes. */}
            <div>
              <div className="certificate px-4 py-3">
                {/* Only the total is announced as it changes; the held note below is read once. */}
                <p aria-live="polite" className={totalLine ? 'serial text-title3 text-[var(--label)]' : 'text-body text-[var(--label-secondary)]'}>
                  {totalLine ?? t('web.bid.totalEmpty', 'Enter how many and your price to see your total.')}
                </p>
                {totalLine && showKg && (
                  <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
                    {t('web.bid.totalKg', 'That is {kg} kg', { kg: kgFor(units).toLocaleString(intlLocale(code)) })}
                  </p>
                )}
              </div>
              <p className="px-4 pt-2 text-footnote text-[var(--label-secondary)]">
                {t('web.bid.held', 'Nothing is taken now. If {farmer} accepts, this amount is held from your MoMo.', { farmer })}
              </p>
              <FeeNote total={total} className="px-4 pt-1" />
            </div>
          </form>
        )}
      </SheetFrame>

      {reviewing && total !== null && pricePesewas !== null && (
        <ConfirmSheet
          title={t('web.bid.reviewTitle', 'Check your offer')}
          body={
            ask !== null && pricePesewas > ask * 1.5
              ? t('web.bid.reviewAboveAsk', 'This is well above what {farmer} asks. Check the price before it goes.', { farmer })
              : marketMid !== null && pricePesewas > marketMid * 1.5
                ? check?.estimate?.confidence === 'reference'
                  ? t('web.bid.reviewHigh', 'This price looks very high. Check it before it goes.')
                  : t('web.bid.reviewAboveMarket', 'This is well above what the market has been paying. Check the price before it goes.')
                : t('web.bid.reviewLarge', 'This is a large offer. Check it before it goes.')
          }
          summary={[
            { label: t('web.bid.rowFarmer', 'Farmer'), value: farmer },
            { label: t('web.bid.rowCrop', 'Crop'), value: lot.commodityName },
            {
              label: t('web.bid.rowQty', 'Quantity'),
              value: showKg
                ? t('web.bid.qtyKg', '{qty} {unit} ({kg} kg)', { qty: units, unit, kg: kgFor(units).toLocaleString(intlLocale(code)) })
                : t('web.bid.qtyPlain', '{qty} {unit}', { qty: units, unit }),
            },
            { label: t('web.bid.rowPrice', 'Price per {unit}', { unit }), value: ghs(pricePesewas, code), money: true },
            { label: t('web.bid.rowTotal', 'Held if they accept'), value: ghs(total, code), money: true, total: true },
          ]}
          confirm={t('web.bid.submitAmt', 'Send offer · GHS {total}', { total: cedis(total, code) })}
          busy={send.isPending}
          onConfirm={go}
          onClose={() => {
            if (!send.isPending) setReviewing(false);
          }}
          error={error}
        >
          <p className="text-footnote text-[var(--label-secondary)]">
            {t('web.bid.held', 'Nothing is taken now. If {farmer} accepts, this amount is held from your MoMo.', { farmer })}
          </p>
          <FeeNote total={total} className="mt-1" />
        </ConfirmSheet>
      )}
    </>
  );
}
