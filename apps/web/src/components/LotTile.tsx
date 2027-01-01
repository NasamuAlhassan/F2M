import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { cropWord, ghs, intlLocale, placeName, sellerName, shortDate, type MarketLot } from '../api';
import { useT } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { cropAccent, cropPhoto, CropMark, Glyph } from './engrave';
import { PhotoCredit } from './PhotoCredit';
import { cedis, wholeUnitsLeft } from './LotBidForm';
import { RatingLine } from './Ratings';
import { btnCls, GradeBadge, pushNav } from './ui';
import { VerificationBadge } from './VerificationBadge';

const DAY = 86_400_000;

/** True only when the farmer actually declared a grade. Older servers leave the flag out. */
export const hasDeclaredGrade = (l: MarketLot): boolean => l.qualityDeclared !== false;

/**
 * The price per kg a buyer would actually pay: the unit price shown on the
 * card divided by the unit's weight.
 */
export function perKgOf(l: MarketLot): number | null {
  if (l.pricePerUnit !== null && l.kgPerUnit > 0) return Math.round(l.pricePerUnit / l.kgPerUnit);
  return l.pricePerKg;
}

/** A lot photo: fades in over the placeholder once loaded, at once if it
 *  was cached. The first cards on screen load first. */
export function LotPhoto({ src, alt, priority }: { src: string; alt: string; priority: boolean }) {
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
export const photoCapsuleCls = 'inline-flex items-center rounded-full bg-black/60 px-2 py-0.5 text-[12px] font-semibold leading-4 text-white';

/** "Not yet graded": neutral, with no grade seal or colour (owner decision, short voice listing). */
export function NotGradedBadge() {
  const { t } = useT();
  return (
    <span className="stamp inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
      {t('web.market.notGraded', 'Not yet graded')}
    </span>
  );
}

export function FairPrice() {
  const { t } = useT();
  return (
    <span
      className="stamp inline-flex min-h-6 items-center gap-1 bg-[var(--green-wash)] px-2 py-0.5 text-footnote text-[var(--green)]"
      title={t('web.market.fairHint', 'At or below the average across markets')}
    >
      <Glyph name="check" strokeWidth={2.25} className="h-3.5 w-3.5" />
      {t('web.market.fair', 'Fair price')}
    </span>
  );
}

/** The tinted round "call the farmer" button beside an offer button. */
export function CallFarmer({ phone, name }: { phone: string; name: string }) {
  const { t } = useT();
  return (
    <a
      href={`tel:${phone}`}
      className="inline-flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-[var(--tint-wash)] text-[var(--tint-strong)] transition-[background-color,scale] hover:bg-[var(--tint-wash-pressed)] active:bg-[var(--tint-wash-pressed)] motion-safe:active:scale-[0.97]"
      aria-label={t('web.market.callWho', 'Call {name} on {phone}', { name, phone: formatMsisdn(phone) })}
      title={formatMsisdn(phone)}
    >
      <Glyph name="phone" strokeWidth={2} className="h-5 w-5" />
    </a>
  );
}

/** "Make an offer", or the way to the offer already open on this lot. */
export function OfferAction({ lot: l, onBid }: { lot: MarketLot; onBid: () => void }) {
  const { t, code } = useT();
  const farmer = sellerName(l.farmerName, t);
  const myOpen = l.myOffer?.status === 'open' ? l.myOffer : null;
  if (myOpen) {
    return (
      <Link to="/orders" viewTransition onClick={pushNav} className={`${btnCls} inline-flex flex-1 items-center justify-center text-center`}>
        {myOpen.turn === 'buyer' ? t('web.market.yourTurn', 'Answer {farmer}', { farmer }) : t('web.market.seeOffer', 'See your offer')}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={`${btnCls} flex-1`}
      onClick={onBid}
      aria-label={t('web.market.makeOfferTo', 'Make an offer to {farmer} on {crop}', { farmer, crop: cropWord(l.commodityName, code) })}
    >
      {t('web.market.makeOffer', 'Make an offer')}
    </button>
  );
}

/**
 * One lot (DESIGN.md "Lot tile"): a 4:3 photo (or the crop's no-photo panel),
 * then the crop and quantity, who and where, the price in Title 3, one filled
 * "Make an offer", a tinted call circle, and a link to the lot's own page.
 * `from` is the marketplace's query string, so the lot page can lead back to
 * the same search.
 */
export function LotTile({
  lot: l,
  index: i,
  rise,
  now,
  onBid,
  from = '',
  heading: Heading = 'h2',
}: {
  lot: MarketLot;
  index: number;
  rise: boolean;
  now: number;
  onBid: () => void;
  from?: string;
  heading?: 'h2' | 'h3';
}) {
  const { t, tn, code } = useT();
  const accent = cropAccent(l.commodityCode);
  const farmer = sellerName(l.farmerName, t);
  const perKg = perKgOf(l);
  const days = Math.max(0, Math.floor((now - l.createdAt) / DAY));
  const unit = cropWord(l.unitName, code);
  const kgText = l.remainingKg.toLocaleString(intlLocale(code));
  // Whole units counted the way an offer counts them (floor). The server may
  // send 0 when less than one unit is left: then the kilograms say it.
  const whole = l.unitsRemaining === 0 ? 0 : wholeUnitsLeft(l);
  const place = [placeName(l.district), l.regionName].filter(Boolean).join(', ');
  const repPhoto = !l.photoUrl ? cropPhoto(l.commodityCode) : null;
  const to = `/lots/${l.id}`;

  return (
    <article
      className={`certificate tile flex flex-col overflow-hidden ${rise ? 'rise-in' : ''}`}
      style={rise ? { animationDelay: `${Math.min(i, 5) * 35}ms` } : undefined}
    >
      {/* A real seller photo where one was uploaded; otherwise a representative
          photo of the crop (D-042), always labelled so it is never taken for this
          farmer's own produce; otherwise the crop's no-photo panel. The photo
          opens the lot too; keyboards and screen readers use the title link.
          A sample photo from Wikimedia Commons carries its credit, a link of its own. */}
      <div className="relative flex-shrink-0">
        <Link
          to={to}
          state={{ from }}
          viewTransition
          onClick={pushNav}
          tabIndex={-1}
          aria-hidden="true"
          className="relative block aspect-[4/3] flex-shrink-0 overflow-hidden bg-[var(--fill-strong)]"
        >
          {l.photoUrl ? (
            <LotPhoto src={l.photoUrl} alt="" priority={i < 2} />
          ) : repPhoto ? (
            <LotPhoto src={repPhoto} alt="" priority={i < 2} />
          ) : (
            <span className="hatch flex h-full w-full items-center justify-center" style={{ background: accent.wash, color: accent.ink }}>
              <CropMark code={l.commodityCode} className="h-10 w-10" />
            </span>
          )}
          <span className="absolute bottom-2 left-2 right-2 flex flex-wrap gap-1.5">
            <span className={photoCapsuleCls}>
              {l.listingType === 'FORWARD'
                ? t('web.market.readyOn', 'Ready {date}', { date: shortDate(l.readyDate, code) })
                : t('web.market.readyNow', 'Ready now')}
            </span>
            {l.channel !== 'web' && <span className={photoCapsuleCls}>{t('web.market.byPhone', 'Listed by phone')}</span>}
            {repPhoto && <span className={photoCapsuleCls}>{t('web.market.repPhoto', 'Representative photo')}</span>}
          </span>
        </Link>
        <PhotoCredit src={l.photoUrl} overlay className="absolute right-2 top-2 max-w-[calc(100%-1rem)]" />
      </div>

      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-3">
          <Heading className="min-w-0 break-words text-headline text-[var(--label)]">
            <Link to={to} state={{ from }} viewTransition onClick={pushNav} className="hover:underline">
              {t('web.market.tileTitle', '{kg} kg {crop}', { kg: kgText, crop: cropWord(l.commodityName, code) })}
            </Link>
          </Heading>
          {hasDeclaredGrade(l) ? <GradeBadge grade={l.declaredBand} /> : <NotGradedBadge />}
        </div>
        <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
          {farmer} · {place} · {t('web.market.km', '{km} km', { km: l.distanceKm })}
        </p>
        {(l.farmerVerification || (l.farmerRating?.count ?? 0) > 0) && (
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <VerificationBadge verification={l.farmerVerification} showUnverified />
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
              <span className="text-headline text-[var(--label)]">{t('web.market.noPriceOffer', 'No price yet. Make an offer.')}</span>
            )}
          </p>
          {/* A lot priced at the market average is always "at or below" it: say nothing there. */}
          {l.fairPrice && l.pricePerUnit !== null && l.priceSource !== 'market' && <FairPrice />}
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
          <OfferAction lot={l} onBid={onBid} />
          {l.farmerPhone && <CallFarmer phone={l.farmerPhone} name={farmer} />}
        </div>
        <Link
          to={to}
          state={{ from }}
          viewTransition
          onClick={pushNav}
          className="mt-1 inline-flex min-h-11 items-center self-start text-subhead text-[var(--tint)] transition-opacity active:opacity-50"
        >
          {t('web.market.seeLot', 'See details · lot {code}', { code: l.lotCode.replace('FTM-', '') })}
        </Link>
      </div>
    </article>
  );
}
