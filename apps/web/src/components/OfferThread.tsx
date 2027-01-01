import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useId, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, cropWord, dateTime, ghs, sellerName, type OfferParty, type OfferThread } from '../api';
import { haptic } from '../lib/haptics';
import { useT, type Translate } from '../lib/i18n';
import { deadline, useNowClock } from '../lib/time';
import { cropAccent, CropMark } from './engrave';
import { FeeNote } from './FeeNote';
import { OfferWhy } from './MatchWhy';
import { parseCedis } from './LotBidForm';
import { ConfirmSheet, SheetFrame, SuccessSheet, SummaryRows } from './Sheets';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  btnCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  destructiveTextCls,
  ErrorStamp,
  errorText,
  fieldAria,
  fieldCls,
  FormField,
  moneySmCls,
  StateBadge,
  textLinkCls,
  toast,
} from './ui';

/**
 * One negotiation thread as a card, for the buyer (Orders, Marketplace) and
 * the farmer (Seller desk). It shows the crop and weight, the other side, the
 * price on the table, whose turn it is, when it ends, and every move so far.
 * When it is the viewer's turn: Accept (a ConfirmSheet naming who, how much
 * and the total), Counter (a sheet with a live total) and Decline (a danger
 * ConfirmSheet). A buyer waiting on the farmer may Withdraw their own bid.
 * A part of a combined order (docs/specs/groups.md) is different: the farmer's
 * yes sells nothing and can be taken back, and the buyer confirms all the parts
 * together on the order's own page, never one here.
 * Counter, decline and withdraw invalidate `queryKey` on success. Accept
 * invalidates it only when the person closes the "You have a deal" sheet: the
 * lists that feed this card hold open offers only, so a refetch would remove
 * the card, and the sheet with it.
 */

/* ── The "You have a deal" sheet, held above the card ─────────────
   The sheet lives in a module-level store rendered by <OfferAgreedHost/>
   (Layout mounts one), so a poll that drops the accepted offer from the list
   cannot take the one link to the sale away with it. With no host mounted,
   the card shows the sheet itself. */
interface Agreed {
  title: string;
  body: string;
  contractId: string | null;
  nextLabel: string;
  queryKey: QueryKey;
}
let agreedNow: Agreed | null = null;
let hostCount = 0;
const agreedListeners = new Set<() => void>();
function setAgreedNow(a: Agreed | null): void {
  agreedNow = a;
  agreedListeners.forEach((fn) => fn());
}
const subscribeAgreed = (fn: () => void) => {
  agreedListeners.add(fn);
  return () => {
    agreedListeners.delete(fn);
  };
};

function AgreedSheet({ agreed, onClose }: { agreed: Agreed; onClose: () => void }) {
  return (
    <SuccessSheet
      title={agreed.title}
      body={agreed.body}
      next={
        agreed.contractId ? (
          <Link to={`/deals/${agreed.contractId}`} viewTransition onClick={onClose} className={`${textLinkCls} font-semibold text-[var(--tint)]`}>
            {agreed.nextLabel}
          </Link>
        ) : undefined
      }
      onClose={onClose}
    />
  );
}

/** Mount once inside the router (Layout does). Shows the deal sheet after an accept, whatever happens to the card. */
export function OfferAgreedHost() {
  const agreed = useSyncExternalStore(subscribeAgreed, () => agreedNow);
  const queryClient = useQueryClient();
  useEffect(() => {
    hostCount += 1;
    return () => {
      hostCount -= 1;
    };
  }, []);
  if (!agreed) return null;
  return (
    <AgreedSheet
      agreed={agreed}
      onClose={() => {
        setAgreedNow(null);
        void queryClient.invalidateQueries({ queryKey: agreed.queryKey });
      }}
    />
  );
}

type Sheet = 'accept' | 'counter' | 'decline' | 'withdraw' | null;
type Move = 'accept' | 'counter' | 'reject' | 'withdraw';

const kgOf = (offer: OfferThread, units: number): number | null =>
  offer.lot.kgPerUnit > 0 ? Math.round(units * offer.lot.kgPerUnit * 10) / 10 : null;

function historyLine(h: OfferThread['history'][number], offer: OfferThread, party: OfferParty, them: string, t: Translate, code: string): string {
  const price = h.pricePerUnit !== null ? ghs(h.pricePerUnit, code) : '';
  const unit = offer.lot.unitName;
  const you = h.by === party;
  switch (h.action) {
    case 'bid':
      if (h.by === 'system') return t('web.offer.h.systemBid', 'F2M matched an offer at {price} per {unit}', { price, unit });
      return you
        ? t('web.offer.h.youBid', 'You offered {price} per {unit}', { price, unit })
        : t('web.offer.h.theyBid', '{name} offered {price} per {unit}', { name: them, price, unit });
    case 'counter':
      return you
        ? t('web.offer.h.youCounter', 'You asked {price} per {unit}', { price, unit })
        : t('web.offer.h.theyCounter', '{name} asked {price} per {unit}', { name: them, price, unit });
    case 'agree':
      return you ? t('web.offer.h.youAgree', 'You said yes') : t('web.offer.h.theyAgree', '{name} said yes', { name: them });
    case 'accept':
      return you ? t('web.offer.h.youAccept', 'You accepted') : t('web.offer.h.theyAccept', '{name} accepted', { name: them });
    case 'reject':
      return you ? t('web.offer.h.youReject', 'You declined') : t('web.offer.h.theyReject', '{name} declined', { name: them });
    case 'withdraw':
      return you ? t('web.offer.h.youWithdraw', 'You withdrew the offer') : t('web.offer.h.theyWithdraw', '{name} withdrew the offer', { name: them });
    case 'expire':
      return t('web.offer.h.expire', 'Nobody answered in time, so the offer ended');
    default:
      return '';
  }
}

export function OfferThreadCard({ offer, party, queryKey }: { offer: OfferThread; party: OfferParty; queryKey: QueryKey }) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState<Agreed | null>(null);
  // A move the server refused because the thread changed under it (409
  // STATE_CHANGED): shown on the card after a refetch, never retried.
  const [notice, setNotice] = useState<string | null>(null);
  const now = useNowClock(offer.status === 'open' ? offer.expiresAt : null);

  const base = party === 'buyer' ? '/api/offers' : '/api/farmer/offers';
  const them =
    party === 'buyer'
      ? sellerName(offer.farmer.name, t)
      : offer.buyer.company || offer.buyer.name || t('web.offer.aBuyer', 'The buyer');
  const { current, lot } = offer;
  const kg = kgOf(offer, current.units);
  const perKg = lot.kgPerUnit > 0 ? Math.round(current.pricePerUnit / lot.kgPerUnit) : null;
  const open = offer.status === 'open';
  const myTurn = open && offer.turn === party;
  // One part of a combined order that the buyer has not confirmed yet.
  const part = offer.combined && !offer.combined.confirmed ? offer.combined : null;
  const farmerPart = part !== null && party === 'farmer';
  const noted = () => t('web.offer.yesNoted', 'Your yes is noted. Nothing is sold yet.');
  const due = open && offer.expiresAt ? deadline(offer.expiresAt, t, now, code) : null;

  const move = useMutation({
    mutationFn: ({ action, body }: { action: Move; body?: Record<string, number> }) =>
      api<{ offer: OfferThread; contract?: { id: string; state: string } | null }>(`${base}/${offer.id}/${action}`, {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      }),
    onSuccess: (res, { action }) => {
      setSheet(null);
      setSheetError(null);
      setNotice(null);
      if (action === 'accept') {
        haptic('success');
        // A yes to a part of a combined order makes no sale: say exactly that.
        if (res.contract === null) {
          void queryClient.invalidateQueries({ queryKey });
          toast(noted());
          return;
        }
        // No invalidation yet: see the note above. The sheet's close does it.
        const done: Agreed = {
          title: t('web.offer.agreedTitle', 'You have a deal'),
          body: t('web.offer.agreedBody', '{qty} at {price} per {unit}, {total} in all.', {
            qty: kg !== null ? `${kg} kg` : `${current.units} ${lot.unitName}`,
            price: ghs(current.pricePerUnit, code),
            unit: lot.unitName,
            total: ghs(current.total, code),
          }),
          contractId: res.contract?.id ?? res.offer.contractId ?? null,
          nextLabel: t('web.offer.nextSale', 'Open the sale to see the next step'),
          queryKey,
        };
        if (hostCount > 0) setAgreedNow(done);
        else setAgreed(done);
        return;
      }
      void queryClient.invalidateQueries({ queryKey });
      if (action === 'counter') toast(farmerPart ? noted() : t('web.offer.counterSent', 'Your price is sent to {name}', { name: them }));
      else if (action === 'withdraw' && farmerPart) toast(t('web.offer.yesTakenBack', 'You took back your yes'), 'info');
      else if (action === 'reject') toast(t('web.offer.declinedToast', 'Offer declined'), 'info');
      else toast(t('web.offer.withdrawnToast', 'Offer withdrawn'), 'info');
    },
    onError: (err) => {
      // 409 STATE_CHANGED: the other side moved first ("This offer has just
      // changed. Look again before answering."). Close the sheet, refetch the
      // thread and say so on the card; the person decides again. 409
      // REQUEST_CLOSED: the buyer closed the request, so the offer leaves the
      // list after the refetch; say so in a toast, as the card may go with
      // it. Neither is retried automatically.
      if (err instanceof ApiError && err.status === 409 && (err.code === 'STATE_CHANGED' || err.code === 'REQUEST_CLOSED')) {
        const said =
          err.code === 'STATE_CHANGED'
            ? errorText(err, t, t('web.offer.stateChanged', 'This offer has just changed. Look again before answering.'))
            : errorText(err, t, t('web.offer.requestClosed', 'The buyer has closed this request.'));
        setSheet(null);
        setSheetError(null);
        if (err.code === 'STATE_CHANGED') setNotice(said);
        else toast(said, 'error');
        void queryClient.invalidateQueries({ queryKey });
        return;
      }
      setSheetError(errorText(err, t, t('web.offer.moveFailed', 'That did not go through. Try again.')));
    },
  });

  const openSheet = (s: Sheet) => {
    setSheetError(null);
    setNotice(null);
    move.reset();
    setSheet(s);
  };
  const close = () => {
    if (!move.isPending) setSheet(null);
  };

  const summary = [
    { label: party === 'buyer' ? t('web.offer.farmer', 'Farmer') : t('web.offer.buyer', 'Buyer'), value: them },
    {
      label: t('web.offer.quantity', 'Quantity'),
      value: kg !== null ? t('web.offer.kgUnits', '{kg} kg ({units} {unit})', { kg, units: current.units, unit: lot.unitName }) : `${current.units} ${lot.unitName}`,
    },
    { label: t('web.offer.price', 'Price'), value: t('web.offer.perUnit', '{price} per {unit}', { price: ghs(current.pricePerUnit, code), unit: lot.unitName }), money: true },
    { label: t('web.offer.total', 'Total'), value: ghs(current.total, code), money: true },
  ];

  const accent = cropAccent(lot.commodityCode);
  return (
    <article className="certificate p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-field"
          style={{ background: accent.wash, color: accent.ink }}
        >
          <CropMark code={lot.commodityCode} className="h-7 w-7" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-headline text-[var(--label)]">
              {kg !== null
                ? t('web.offer.title', '{kg} kg {crop}', { kg, crop: cropWord(lot.commodityName, code) })
                : tn(
                    'web.offer.titleUnits',
                    current.units,
                    { one: '{count} {unit} of {crop}', other: '{count} × {unit} of {crop}' },
                    { unit: cropWord(lot.unitName, code), crop: cropWord(lot.commodityName, code) },
                  )}
            </h3>
            {!open && <StateBadge state={offer.status} />}
          </div>
          <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
            {party === 'buyer'
              ? t('web.offer.fromFarmer', 'From {name}, {region}', { name: them, region: offer.farmer.regionName || lot.regionName })
              : t('web.offer.fromBuyer', 'With {name}', { name: them })}
          </p>
          {offer.group && (
            <p className="mt-0.5 text-footnote text-[var(--label-secondary)]">
              {t('web.offer.throughGroup', 'Through the group {group}', { group: offer.group.name })}
            </p>
          )}
        </div>
      </div>

      <p className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-subhead text-[var(--label-secondary)]">
        <span>
          <span className={`${moneySmCls} text-body`}>{ghs(current.pricePerUnit, code)}</span>{' '}
          {t('web.offer.perUnitShort', 'per {unit}', { unit: lot.unitName })}
        </span>
        {perKg !== null && (
          <span>
            <span className={`${moneySmCls} text-body`}>{ghs(perKg, code)}</span> {t('web.offer.perKg', 'per kg')}
          </span>
        )}
        <span>
          {t('web.offer.totalIs', 'Total')} <span className={`${moneySmCls} text-body`}>{ghs(current.total, code)}</span>
        </span>
      </p>

      {open && (
        <p className="mt-3 flex items-center gap-2 text-subhead font-semibold text-[var(--label)]">
          {myTurn && <span aria-hidden className="ember inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--orange)]" />}
          {myTurn ? t('web.offer.yourTurn', 'Waiting for you') : t('web.offer.theirTurn', 'Waiting for {name}', { name: them })}
        </p>
      )}
      {due && (
        <p className={`mt-1 text-footnote ${due.soon ? 'font-semibold text-[var(--red)]' : 'text-[var(--label-secondary)]'}`}>
          {due.past
            ? due.line
            : farmerPart && !myTurn
              ? t('web.offer.yesDeadline', '{line}. If the order is not confirmed by then, your yes ends.', { line: due.line })
              : t('web.offer.deadline', '{line}. If nobody answers, the offer ends. Nothing is charged.', { line: due.line })}
        </p>
      )}

      {open && part && (
        // Above the history and the buttons: it changes what a yes means.
        <p className="mt-3 rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead leading-relaxed text-[var(--label)]">
          {party === 'farmer'
            ? myTurn
              ? t('web.offer.partAsk', 'This is one part of a larger order. It is sold only if the buyer confirms the whole order.')
              : t('web.offer.partNoted', 'Your yes is noted. Nothing is sold unless the buyer confirms the whole order.')
            : myTurn
              ? t('web.offer.partAgreedBuyer', 'Part of your combined order. {name} said yes. You confirm all the parts together.', { name: them })
              : t('web.offer.partAskedBuyer', 'Part of your combined order. Nothing is charged until you confirm all the parts together.')}
          {party === 'buyer' && offer.requestId && (
            <>
              {' '}
              <Link to={`/demands/${offer.requestId}`} viewTransition className={`${textLinkCls} font-semibold text-[var(--tint)]`}>
                {t('web.offer.openOrder', 'Open the order')}
              </Link>
            </>
          )}
        </p>
      )}

      {offer.history.length > 0 && (
        // The thread as bubbles in Callout: theirs on --bg-cell-nested, yours
        // on --tint-wash, both in --label; F2M's own moves centred as a note.
        // Timestamps on the wash are --label-secondary-strong (6.43):
        // #6C6C70 fails there at 4.46.
        <ol className="mt-4 flex flex-col gap-1.5" aria-label={t('web.offer.historyLabel', 'What has happened so far')}>
          {offer.history.map((h, i) => {
            const line = historyLine(h, offer, party, them, t, code);
            const when = dateTime(h.at, code);
            if (h.by === 'system') {
              return (
                <li key={i} className="px-6 py-1 text-center text-footnote text-[var(--label-secondary)]">
                  {line} <span className="serial font-normal">{when}</span>
                </li>
              );
            }
            const mine = h.by === party;
            return (
              <li key={i} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                <span
                  className={`max-w-[85%] rounded-[18px] px-3.5 py-2 text-callout text-[var(--label)] ${
                    mine ? 'rounded-br-md bg-[var(--tint-wash)]' : 'rounded-bl-md bg-[var(--bg-cell-nested)]'
                  }`}
                >
                  <span className="block">{line}</span>
                  <span
                    className={`serial mt-0.5 block text-footnote font-normal ${
                      mine ? 'text-right text-[var(--label-secondary-strong)]' : 'text-[var(--label-secondary)]'
                    }`}
                  >
                    {when}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {/* Why the engine matched this listing to the buyer's request: F2M's rules, loaded when opened. */}
      {party === 'farmer' && offer.requestId && <OfferWhy offerId={offer.id} party="farmer" />}

      {notice && <ErrorStamp className="mt-3" message={notice} onDismiss={() => setNotice(null)} />}

      {offer.contractId && !open && (
        <Link
          to={`/deals/${offer.contractId}`}
          viewTransition
          className={`${textLinkCls} mt-3 inline-flex min-h-11 items-center text-body font-semibold text-[var(--tint)]`}
        >
          {t('web.offer.openSale', 'Open the sale')}
        </Link>
      )}

      {myTurn && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {!(part && party === 'buyer') && (
            <button type="button" className={btnCls} onClick={() => openSheet('accept')}>
              {farmerPart ? t('web.offer.yesPart', 'Yes, count me in') : t('web.offer.accept', 'Accept')}
            </button>
          )}
          <button type="button" className={btnTintedCls} onClick={() => openSheet('counter')}>
            {t('web.offer.counter', 'Ask another price')}
          </button>
          <button type="button" className={destructiveTextCls} onClick={() => openSheet('decline')}>
            {t('web.offer.decline', 'Decline')}
          </button>
        </div>
      )}
      {open && !myTurn && farmerPart && (
        <div className="mt-4">
          <button type="button" className={`${destructiveTextCls} -ml-3`} onClick={() => openSheet('withdraw')}>
            {t('web.offer.takeBack', 'Take back my yes')}
          </button>
        </div>
      )}
      {open && !myTurn && party === 'buyer' && offer.turn === 'farmer' && (
        <div className="mt-4">
          <button type="button" className={`${destructiveTextCls} -ml-3`} onClick={() => openSheet('withdraw')}>
            {t('web.offer.withdraw', 'Withdraw my offer')}
          </button>
        </div>
      )}

      {sheet === 'accept' && (
        <ConfirmSheet
          title={farmerPart ? t('web.offer.yesTitle', 'Say yes to this part?') : t('web.offer.acceptTitle', 'Accept this offer?')}
          body={
            farmerPart
              ? t('web.offer.yesBody', 'Nothing is sold yet. It is sold only if the buyer confirms the whole order. You can take your yes back before then.')
              : party === 'buyer'
              ? t('web.offer.holdNoteBuyer', 'When you accept, F2M asks your mobile money for {total} and holds it. The farmer is paid after delivery.', {
                  total: ghs(current.total, code),
                })
              : t('web.offer.holdNoteFarmer', 'When you accept, F2M asks the buyer to pay {total} and holds it. You are paid after delivery.', {
                  total: ghs(current.total, code),
                })
          }
          summary={summary}
          confirm={
            farmerPart ? t('web.offer.yesPart', 'Yes, count me in') : t('web.offer.acceptBtn', 'Accept {total}', { total: ghs(current.total, code) })
          }
          busy={move.isPending}
          error={sheetError}
          onConfirm={() => move.mutate({ action: 'accept' })}
          onClose={close}
        >
          {party === 'buyer' && <FeeNote total={current.total} />}
        </ConfirmSheet>
      )}
      {sheet === 'decline' && (
        <ConfirmSheet
          tone="danger"
          title={t('web.offer.declineTitle', 'Decline this offer?')}
          body={t('web.offer.declineBody', '{name} is told you said no. The offer ends and nothing is charged.', { name: them })}
          confirm={t('web.offer.declineBtn', 'Decline the offer')}
          busy={move.isPending}
          error={sheetError}
          onConfirm={() => move.mutate({ action: 'reject' })}
          onClose={close}
        />
      )}
      {sheet === 'withdraw' && (
        <ConfirmSheet
          tone="danger"
          title={farmerPart ? t('web.offer.takeBackTitle', 'Take back your yes?') : t('web.offer.withdrawTitle', 'Withdraw your offer?')}
          body={
            farmerPart
              ? t('web.offer.takeBackBody', 'Your produce leaves this order and stays on the market. Nothing is charged.')
              : t('web.offer.withdrawBody', '{name} can no longer accept it. Nothing is charged.', { name: them })
          }
          confirm={farmerPart ? t('web.offer.takeBack', 'Take back my yes') : t('web.offer.withdrawBtn', 'Withdraw the offer')}
          busy={move.isPending}
          error={sheetError}
          onConfirm={() => move.mutate({ action: 'withdraw' })}
          onClose={close}
        />
      )}
      {sheet === 'counter' && (
        <CounterSheet
          buyer={party === 'buyer'}
          part={part !== null}
          offer={offer}
          them={them}
          busy={move.isPending}
          error={sheetError}
          onClose={close}
          onSend={(body) => move.mutate({ action: 'counter', body })}
        />
      )}
      {agreed && (
        <AgreedSheet
          agreed={agreed}
          onClose={() => {
            setAgreed(null);
            void queryClient.invalidateQueries({ queryKey });
          }}
        />
      )}
    </article>
  );
}

/** A new price per unit (and optionally a new quantity) with the total worked out as you type. */
function CounterSheet({
  buyer,
  part,
  offer,
  them,
  busy,
  error,
  onClose,
  onSend,
}: {
  /** The viewer is the buyer, who also pays F2M's service fee when one is charged. */
  buyer: boolean;
  /** One part of a combined order: a farmer's price is also their yes at that price. */
  part: boolean;
  offer: OfferThread;
  them: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSend: (body: { pricePerUnit: number; units?: number }) => void;
}) {
  const { t, code } = useT();
  const ids = { price: useId(), units: useId(), form: useId() };
  const { current, lot } = offer;
  const [price, setPrice] = useState((current.pricePerUnit / 100).toFixed(2));
  const [units, setUnits] = useState(String(current.units));
  const [errors, setErrors] = useState<{ price?: string; units?: string }>({});

  const pesewas = parseCedis(price) ?? 0;
  // The units field is optional: left empty, the quantity stays as it is.
  const unitCount = units.trim() === '' ? current.units : Number(units);
  const valid = Number.isFinite(pesewas) && pesewas > 0 && Number.isInteger(unitCount) && unitCount > 0;
  const total = valid ? Math.round(pesewas * unitCount) : null;
  // Edited fields ask before a swipe, Escape or the scrim throws them away.
  const dirty = price !== (current.pricePerUnit / 100).toFixed(2) || units !== String(current.units);
  const max = lot.unitsAvailable > 0 ? Math.max(lot.unitsAvailable, current.units) : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    // Enter in a field submits too: never send a second counter while one is on its way.
    if (busy) return;
    const found: typeof errors = {};
    if (!Number.isFinite(pesewas) || pesewas <= 0) found.price = t('web.offer.errPrice', 'Enter a price, like 450.');
    if (!Number.isInteger(unitCount) || unitCount <= 0) found.units = t('web.offer.errUnits', 'Enter a whole number, at least 1.');
    else if (max !== null && unitCount > max) found.units = t('web.offer.errTooMany', 'Only {max} are left on this listing.', { max });
    setErrors(found);
    if (Object.keys(found).length) return;
    onSend(unitCount !== current.units ? { pricePerUnit: pesewas, units: unitCount } : { pricePerUnit: pesewas });
  };

  return (
    <SheetFrame
      title={t('web.offer.counterTitle', 'Ask another price')}
      onClose={onClose}
      dirty={dirty && !busy}
      // The primary action is pinned at the foot of the sheet, in thumb reach.
      footer={
        <button
          type="submit"
          form={ids.form}
          className={btnLargeCls}
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onClick={(e) => busy && e.preventDefault()}
        >
          <BusyLabel busy={busy} label={part && !buyer ? t('web.offer.yesAtPrice', 'Say yes at my price') : t('web.offer.sendCounter', 'Send my price')} />
        </button>
      }
    >
      <form id={ids.form} noValidate onSubmit={submit} className="flex flex-col gap-4">
        <SummaryRows
          rows={[
            { label: t('web.offer.onTable', 'On the table now'), value: t('web.offer.perUnit', '{price} per {unit}', { price: ghs(current.pricePerUnit, code), unit: lot.unitName }), money: true },
          ]}
        />
        <FormField id={ids.price} label={t('web.offer.yourPrice', 'Your price per {unit}', { unit: lot.unitName })} error={errors.price}>
          <div className={affixWrapCls}>
            <span className={`${affixTextCls} pl-3`}>GHS</span>
            <input
              {...fieldAria(ids.price, errors.price)}
              className={affixInputCls}
              inputMode="decimal"
              enterKeyHint="next"
              autoComplete="off"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </div>
        </FormField>
        <FormField
          id={ids.units}
          label={t('web.offer.howMany', 'How many {unit}', { unit: lot.unitName })}
          optional={t('web.common.optional', 'Optional')}
          error={errors.units}
          hint={max !== null ? t('web.offer.unitsHint', 'Up to {max} on this listing.', { max }) : undefined}
        >
          <input
            {...fieldAria(ids.units, errors.units, max !== null && `${ids.units}-hint`)}
            className={`${fieldCls} serial`}
            inputMode="numeric"
            enterKeyHint="send"
            autoComplete="off"
            value={units}
            onChange={(e) => setUnits(e.target.value)}
          />
        </FormField>
        <p className="rounded-notice bg-[var(--bg-cell-nested)] px-4 py-3 text-subhead leading-relaxed text-[var(--label)]" aria-live="polite">
          {total !== null
            ? part
              ? buyer
                ? t('web.offer.partTotalBuyer', 'Total {total}. {name} can say yes, no, or ask again. Nothing is charged until you confirm all the parts.', {
                    total: ghs(total, code),
                    name: them,
                  })
                : t('web.offer.partTotalFarmer', 'Total {total}. Sending this is your yes at this price. Nothing is sold unless {name} confirms the whole order.', {
                    total: ghs(total, code),
                    name: them,
                  })
              : t('web.offer.liveTotal', 'Total {total}. {name} can accept, decline or ask again. Nothing is charged until you both agree.', {
                total: ghs(total, code),
                name: them,
              })
            : t('web.offer.liveTotalEmpty', 'Enter a price to see the total.')}
        </p>
        {buyer && <FeeNote total={total} />}
        {error && <ErrorStamp message={error} />}
      </form>
    </SheetFrame>
  );
}
