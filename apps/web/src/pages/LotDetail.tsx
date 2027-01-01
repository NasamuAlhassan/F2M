import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api, ApiError, cropWord, ghs, intlLocale, placeName, sellerName, shortDate, type MarketLot, type MarketLotDetail } from '../api';
import { CropMark, cropAccent, cropPhoto, Glyph } from '../components/engrave';
import { ListCell, ListRow, ListSection, ListValueRow, QuantityField, SectionHeader } from '../components/list';
import { PhotoCredit } from '../components/PhotoCredit';
import { cedis, LotBidSheet, wholeUnitsLeft } from '../components/LotBidForm';
import { CallFarmer, FairPrice, hasDeclaredGrade, LotPhoto, LotTile, NotGradedBadge, OfferAction, perKgOf, photoCapsuleCls } from '../components/LotTile';
import { PriceHint } from '../components/PriceHint';
import { RatingLine } from '../components/Ratings';
import { btnTintedCls, EmptyState, GradeBadge, gradeNote, gradeWord, LoadGate, PageHeader, pushNav } from '../components/ui';
import { VerificationBadge } from '../components/VerificationBadge';
import { commonsPhotoOf } from '../lib/commonsPhotos';
import { useT } from '../lib/i18n';
import { useDebounced } from '../lib/useDebounced';
import { POLL } from '../poll';

/** The listing's photos, newest first; without one, a labelled representative photo of the crop. */
function Gallery({ lot, photos }: { lot: MarketLot; photos: string[] }) {
  const { t, code } = useT();
  const [picked, setPicked] = useState(0);
  const accent = cropAccent(lot.commodityCode);
  const shown = photos[picked] ?? photos[0] ?? null;
  const rep = shown ? null : cropPhoto(lot.commodityCode);
  const crop = cropWord(lot.commodityName, code);

  return (
    <div className="mb-8">
      <div className="certificate relative aspect-[4/3] overflow-hidden bg-[var(--fill-strong)]">
        {shown ? (
          <LotPhoto
            key={shown}
            src={shown}
            alt={
              commonsPhotoOf(shown)
                ? t('web.lot.commonsPhotoAlt', 'A photo of {crop} from Wikimedia Commons', { crop })
                : t('web.lot.photoAlt', 'The farmer’s photo of this {crop}', { crop })
            }
            priority
          />
        ) : rep ? (
          <LotPhoto src={rep} alt="" priority />
        ) : (
          <div className="hatch flex h-full w-full items-center justify-center" style={{ background: accent.wash, color: accent.ink }}>
            <CropMark code={lot.commodityCode} className="h-12 w-12" />
          </div>
        )}
        {rep && <span className={`${photoCapsuleCls} absolute bottom-2 left-2`}>{t('web.market.repPhoto', 'Representative photo')}</span>}
        <PhotoCredit src={shown} overlay className="absolute right-2 top-2 max-w-[calc(100%-1rem)]" />
      </div>
      {photos.length > 1 && (
        <ul className="mt-2 flex flex-wrap gap-2">
          {photos.map((src, i) => (
            <li key={src}>
              <button
                type="button"
                aria-pressed={i === picked}
                aria-label={t('web.lot.showPhoto', 'Show photo {n} of {total}', { n: i + 1, total: photos.length })}
                onClick={() => setPicked(i)}
                className={`block h-16 w-16 overflow-hidden rounded-tile border-2 ${i === picked ? 'border-[var(--tint)]' : 'border-transparent'}`}
              >
                <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The price, how it compares with recent sales, and the way to make an offer. */
function PriceCard({ lot, onBid }: { lot: MarketLot; onBid: () => void }) {
  const { t, tn, code } = useT();
  const unit = cropWord(lot.unitName, code);
  const farmer = sellerName(lot.farmerName, t);
  const perKg = perKgOf(lot);
  const kgText = lot.remainingKg.toLocaleString(intlLocale(code));
  const whole = lot.unitsRemaining === 0 ? 0 : wholeUnitsLeft(lot);
  const openBids = lot.openBids ?? 0;

  return (
    <ListSection header={t('web.lot.price', 'Price')}>
      <ListCell>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p>
            {lot.pricePerUnit !== null ? (
              <>
                <span className="serial text-title1 text-[var(--label)]">{ghs(lot.pricePerUnit, code)}</span>
                <span className="ml-1.5 text-subhead text-[var(--label-secondary)]">{t('web.market.perUnit', 'per {unit}', { unit })}</span>
              </>
            ) : (
              <span className="text-title3 text-[var(--label)]">{t('web.market.noPriceOffer', 'No price yet. Make an offer.')}</span>
            )}
          </p>
          {lot.fairPrice && lot.pricePerUnit !== null && lot.priceSource !== 'market' && <FairPrice />}
        </div>
        <p className="mt-1 text-footnote text-[var(--label-secondary)]">
          {perKg !== null && lot.kgPerUnit !== 1 && (
            <span className="serial font-normal">{t('web.market.perKgLine', '≈ GHS {x} per kg', { x: cedis(perKg, code) })}</span>
          )}
          {lot.priceSource === 'market' && (
            <span>
              {perKg !== null && lot.kgPerUnit !== 1 ? ' · ' : ''}
              {t('web.lot.atMarket', 'The farmer set no price; this is the market average.')}
            </span>
          )}
        </p>
        {/* The sentence is the server's, in the buyer's language: the same one USSD and calls use. */}
        <PriceHint
          commodityCode={lot.commodityCode}
          unitCode={lot.unitCode}
          regionCode={lot.regionCode}
          price={lot.askingPricePerUnit ?? null}
          side="buy"
        />
      </ListCell>
      <ListValueRow
        label={t('web.lot.available', 'Available')}
        value={
          lot.unitsRemaining !== null && whole > 0
            ? t('web.market.unitsLeft', '{n} × {unit} · {kg} kg left', { n: whole, unit, kg: kgText })
            : t('web.market.kgAvailable', '{kg} kg available', { kg: kgText })
        }
      />
      <ListCell>
        <div className="flex items-center gap-3">
          <OfferAction lot={lot} onBid={onBid} />
          {lot.farmerPhone && <CallFarmer phone={lot.farmerPhone} name={farmer} />}
        </div>
        {openBids > 0 && (
          <p className="mt-2 text-footnote text-[var(--label-secondary)]">
            {tn('web.lot.openBids', openBids, { one: '{count} offer is open on this lot.', other: '{count} offers are open on this lot.' })}
          </p>
        )}
      </ListCell>
    </ListSection>
  );
}

function Seller({ lot, seller }: { lot: MarketLot; seller: MarketLotDetail['seller'] }) {
  const { t, code } = useT();
  return (
    <ListSection header={t('web.lot.seller', 'The seller')}>
      <ListCell>
        <p className="text-headline text-[var(--label)]">{sellerName(lot.farmerName, t)}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <VerificationBadge verification={lot.farmerVerification} showUnverified />
          <RatingLine rating={lot.farmerRating} />
        </p>
      </ListCell>
      <ListValueRow label={t('web.lot.completed', 'Completed sales')} value={seller.completedOrders.toLocaleString(intlLocale(code))} />
      {seller.memberSince !== null && (
        <ListValueRow
          label={t('web.lot.joined', 'Joined')}
          value={new Date(seller.memberSince).toLocaleDateString(intlLocale(code), { month: 'long', year: 'numeric' })}
        />
      )}
      <ListValueRow label={t('web.lot.otherLots', 'Other lots on the market')} value={seller.otherOpenLots.toLocaleString(intlLocale(code))} />
    </ListSection>
  );
}

function Produce({ lot, from }: { lot: MarketLot; from: string }) {
  const { t, code } = useT();
  const place = [placeName(lot.community ?? null), placeName(lot.district), lot.regionName].filter(Boolean).join(', ');
  return (
    <ListSection header={t('web.lot.produce', 'The produce')} footer={gradeNote(t)}>
      <ListValueRow
        label={t('web.lot.grade', 'Grade the farmer gave')}
        value={
          hasDeclaredGrade(lot) ? (
            <span className="inline-flex items-center gap-2">
              <GradeBadge grade={lot.declaredBand} decorative />
              {gradeWord(lot.declaredBand, t)}
            </span>
          ) : (
            <NotGradedBadge />
          )
        }
      />
      <ListValueRow
        label={t('web.lot.ready', 'Ready')}
        value={lot.listingType === 'FORWARD' ? shortDate(lot.readyDate, code) : t('web.market.readyNow', 'Ready now')}
      />
      {lot.harvestedAt ? <ListValueRow label={t('web.lot.harvested', 'Harvested')} value={shortDate(lot.harvestedAt, code)} /> : null}
      <ListValueRow label={t('web.lot.where', 'Where it is')} value={place} />
      <ListValueRow label={t('web.lot.listed', 'Listed')} value={shortDate(lot.createdAt, code)} />
      <ListRow
        title={t('web.market.lotHistory', 'Lot {code} · history', { code: lot.lotCode.replace('FTM-', '') })}
        to={`/lots/${lot.id}/trace`}
        state={{ fromListing: true, from }}
      />
    </ListSection>
  );
}

/** What one trip would roughly cost, for all of the lot or part of it. */
function Transport({
  lot,
  transport,
  amount,
  onAmount,
  stale,
  failed,
}: {
  lot: MarketLot;
  transport: MarketLotDetail['transport'];
  amount: string;
  onAmount: (next: string) => void;
  stale: boolean;
  /** The estimate for the typed amount did not load: say so rather than show another amount's. */
  failed: boolean;
}) {
  const { t, code } = useT();
  const n = (v: number) => v.toLocaleString(intlLocale(code));
  return (
    <ListSection
      header={t('web.lot.transport', 'Transport to you (estimate)')}
      footer={t(
        'web.lot.transportNote',
        'A guide for one trip from the farm to the location on your account. The price on your order uses its delivery address.',
      )}
    >
      <ListCell>
        <QuantityField
          label={t('web.lot.carry', 'How much to carry')}
          unit="kg"
          value={amount}
          onChange={onAmount}
          step={lot.kgPerUnit > 1 ? lot.kgPerUnit : 10}
          min={1}
          max={lot.remainingKg}
          hint={t('web.lot.carryHint', 'Leave it empty for all {kg} kg.', { kg: n(lot.remainingKg) })}
        />
      </ListCell>
      <div aria-busy={stale || undefined} className={`transition-opacity ${stale ? 'opacity-50' : ''}`}>
        <ListValueRow
          label={t('web.lot.distance', 'Distance')}
          value={t('web.market.km', '{km} km', { km: transport.distanceKm })}
        />
        {failed ? (
          <ListCell>
            <p role="alert" className="text-subhead text-[var(--label)]">
              {t('web.lot.haulFailed', 'Could not work out that amount. Check your connection and change it to try again.')}
            </p>
          </ListCell>
        ) : transport.options.length === 0 ? (
          <ListCell>
            <p className="text-subhead text-[var(--label)]">
              {t('web.lot.manyTrips', '{kg} kg is more than one vehicle carries, so it would take more than one trip.', {
                kg: n(transport.forKg),
              })}
            </p>
          </ListCell>
        ) : (
          transport.options.map((o) => (
            <ListRow
              key={o.vehicleClassCode}
              title={o.name}
              subtitle={t('web.lot.carries', 'Carries up to {kg} kg', { kg: n(o.capacityKg) })}
              trailing={<span className="serial text-body font-semibold text-[var(--label)]">{ghs(o.fee, code)}</span>}
            />
          ))
        )}
      </div>
    </ListSection>
  );
}

export function LotDetailPage() {
  const { id = '' } = useParams();
  // A new lot (a "similar lot" tap) starts clean: its own amount, photo and sheet.
  return <Listing key={id} id={id} />;
}

function Listing({ id }: { id: string }) {
  const { t, code } = useT();
  const location = useLocation();
  // The search the buyer came from, so Back returns to the same results.
  const from = (location.state as { from?: string } | null)?.from ?? '';
  const back = { to: from ? `/market?${from}` : '/market', label: t('web.market.title', 'Marketplace') };

  const [amount, setAmount] = useState('');
  const typed = Number(useDebounced(amount, 350).replace(/,/g, ''));
  const kg = Number.isFinite(typed) && typed > 0 ? typed : null;
  const url = `/api/market/lots/${encodeURIComponent(id)}`;
  type Listed = { lot: MarketLot; detail: MarketLotDetail };
  const { data, error, isError, isFetching, refetch } = useQuery({
    queryKey: ['market-lot', id],
    queryFn: () => api<Listed>(url),
    refetchInterval: POLL.ambient,
    retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 2,
  });
  // A part load is asked for on its own: if that fails, the listing stays on screen.
  const haul = useQuery({
    queryKey: ['market-lot', id, 'haul', kg],
    queryFn: () => api<Listed>(`${url}?kg=${kg}`),
    enabled: kg !== null,
    placeholderData: keepPreviousData,
    retry: 1,
  });
  const [bidding, setBidding] = useState(false);
  const [bidFor, setBidFor] = useState<MarketLot | null>(null);
  const now = useRef(Date.now()).current;
  const gone = error instanceof ApiError && error.status === 404;

  // A lot that sells while the offer sheet is open keeps the sheet; the server answers honestly.
  const live = bidFor && data?.lot.id === bidFor.id ? data.lot : bidFor;
  const sheet = bidding && live ? <LotBidSheet key={live.id} lot={live} onClose={() => setBidding(false)} /> : null;
  const openBid = (lot: MarketLot) => {
    setBidFor(lot);
    setBidding(true);
  };

  if (gone) {
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={t('web.tab.lot', 'Listing')} back={back} />
        <EmptyState
          icon={<Glyph name="search" />}
          title={t('web.lot.goneTitle', 'This lot is no longer on the market')}
          body={t('web.lot.goneBody', 'It may have sold, or the farmer took it down.')}
          action={
            <Link to={back.to} viewTransition onClick={pushNav} className={`${btnTintedCls} inline-flex items-center`}>
              {t('web.lot.goneAction', 'See what is on the market')}
            </Link>
          }
        />
        {sheet}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={t('web.tab.lot', 'Listing')} back={back} />
        {isError ? (
          <LoadGate
            isError
            error={error}
            retrying={isFetching}
            onRetry={() => void refetch()}
            label={t('web.lot.loadLabel', 'this lot')}
          />
        ) : (
          <div role="status" aria-label={t('web.lot.loading', 'Loading the lot')} className="space-y-4">
            <div className="skeleton aspect-[4/3] w-full rounded-field" />
            <div className="skeleton h-32 w-full rounded-field" />
          </div>
        )}
      </div>
    );
  }

  const { lot, detail } = data;
  const title = t('web.market.tileTitle', '{kg} kg {crop}', {
    kg: lot.remainingKg.toLocaleString(intlLocale(code)),
    crop: cropWord(lot.commodityName, code),
  });
  const place = [placeName(lot.district), lot.regionName].filter(Boolean).join(', ');

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title={title}
        back={back}
        summary={`${sellerName(lot.farmerName, t)} · ${place} · ${t('web.market.km', '{km} km', { km: lot.distanceKm })}`}
      />

      {/* Phones read photos, price, seller, then the detail; a desk puts price and seller beside the photos. */}
      <div className="grid grid-cols-1 gap-x-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:grid-rows-[auto_1fr]">
        <div className="min-w-0">
          <Gallery lot={lot} photos={detail.photos} />
        </div>
        <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <PriceCard lot={lot} onBid={() => openBid(lot)} />
          <Seller lot={lot} seller={detail.seller} />
        </div>
        <div className="min-w-0">
          <Produce lot={lot} from={from} />
          <Transport
            lot={lot}
            transport={(kg !== null && haul.data?.detail.transport) || detail.transport}
            amount={amount}
            onAmount={setAmount}
            stale={kg !== null && (haul.isPlaceholderData || haul.isPending) && !haul.isError}
            failed={kg !== null && haul.isError}
          />
        </div>
      </div>

      {detail.similar.length > 0 && (
        <section aria-labelledby="similar-lots">
          <SectionHeader id="similar-lots">{t('web.lot.similar', 'Similar lots, nearest first')}</SectionHeader>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
            {detail.similar.map((l, i) => (
              <LotTile key={l.id} lot={l} index={i} rise={false} now={now} onBid={() => openBid(l)} from={from} heading="h3" />
            ))}
          </div>
        </section>
      )}
      {sheet}
    </div>
  );
}
