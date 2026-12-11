import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, cropWord, ghs, intlLocale, placeName, sellerName, type Registries, type MarketLot } from '../api';
import { POLL } from '../poll';
import { CropMark, cropAccent, Glyph, VehicleMark } from '../components/engrave';
import { RowIcon, SectionHeader } from '../components/list';
import { askOf, cedis, isOfferExists, parseCedis, wholeUnitsLeft } from '../components/LotBidForm';
import { FeeNote } from '../components/FeeNote';
import { ConfirmSheet, SheetFrame } from '../components/Sheets';
import { VerificationBadge } from '../components/VerificationBadge';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  btnGhostCls,
  btnLargeCls,
  BusyLabel,
  EmptyState,
  errorText,
  GradeBadge,
  gradeWord,
  LoadGate,
  moneySmCls,
  pillCls,
  pushNav,
  RadioCard,
  StateBadge,
  toast,
} from '../components/ui';
import { useT } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';

/** A lot as the server now sends it: `qualityDeclared` false means no grade was declared. */
type Lot = MarketLot & { qualityDeclared?: boolean };

const BAND_ORDER: Record<string, number> = { A: 3, B: 2, C: 1 };

/** One farmer's part of the load, as it will be offered. */
interface PoolItem {
  lot: MarketLot;
  units: number;
  kg: number;
  /** Pesewas per unit: the farmer's own asking price, or the one the buyer gave it in the review. */
  pricePerUnit: number;
}

// 'exists': the server already holds an open offer from this buyer on the lot
// (often a retry after an answer that never arrived), so it is live, not failed.
type SendState = { state: 'waiting' | 'sending' | 'sent' | 'exists' } | { state: 'failed'; error: string };

/**
 * The Pool Builder: pick small lots of one crop to fill one vehicle. Sending
 * makes one offer per lot (POST /api/lots/:id/bids), one after another, so
 * each farmer says yes or no to their own part, and the buyer sees which
 * offers went and which did not.
 */
export function PoolBuilder() {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const uid = useId();
  const { data: registries } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const { data, isError, error: loadError, isFetching, refetch } = useQuery({
    queryKey: ['market-lots'],
    queryFn: () => api<{ lots: MarketLot[] }>('/api/market/lots'),
    refetchInterval: POLL.ambient,
  });

  const all = data?.lots ?? [];
  const commodityCodes = useMemo(() => [...new Set(all.map((l) => l.commodityCode))], [all]);
  const commodityNames = useMemo(() => new Map(all.map((l) => [l.commodityCode, l.commodityName])), [all]);
  const [commodity, setCommodity] = useState<string | null>(null);
  const activeCommodity = commodity ?? commodityCodes[0] ?? null;
  const lots = all.filter((l) => l.commodityCode === activeCommodity);

  const vehicles = registries?.vehicleClasses ?? [];
  const [truckCode, setTruckCode] = useState<string | null>(null);
  const truck = vehicles.find((v) => v.code === (truckCode ?? 'light_truck')) ?? vehicles[vehicles.length - 1];

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  // Prices the buyer gives, in the review, to lots that have none (GHS per unit, as typed).
  const [given, setGiven] = useState<Record<string, string>>({});
  const [dropped, setDropped] = useState<Set<string>>(new Set());
  const [sentItems, setSentItems] = useState<PoolItem[] | null>(null);
  const [results, setResults] = useState<Record<string, SendState>>({});

  /** Why a lot cannot be offered on from here, or null. */
  const blocked = (l: MarketLot): string | null => {
    if (l.myOffer?.status === 'open') return t('web.pool.hasOffer', 'You already have an offer on this lot');
    if (wholeUnitsLeft(l) === 0) return t('web.pool.tooSmall', 'Less than one {unit} left', { unit: cropWord(l.unitName, code) });
    return null;
  };
  const itemOf = (l: MarketLot, pricePerUnit: number): PoolItem => {
    const units = wholeUnitsLeft(l);
    return { lot: l, units, kg: Math.round(units * l.kgPerUnit * 10) / 10, pricePerUnit };
  };

  const chosen = lots.filter((l) => selected.has(l.id) && !blocked(l));
  const kgOf = (l: MarketLot) => Math.round(wholeUnitsLeft(l) * l.kgPerUnit * 10) / 10;
  const totalKg = Math.round(chosen.reduce((s, l) => s + kgOf(l), 0) * 10) / 10;
  const capacity = truck?.capacityKg ?? 0;
  const pct = capacity ? Math.min(100, Math.round((totalKg / capacity) * 100)) : 0;
  const overload = !!truck && totalKg > capacity;
  const full = pct >= 80 && !overload;
  // Only the farmer's own ask counts as a price. A market average the server
  // fills in is not what the farmer asked, so those lots are priced by the
  // buyer in the review (starting from the market figure) and left out of the average.
  const priced = chosen.filter((l) => askOf(l) !== null);
  const unpriced = chosen.filter((l) => askOf(l) === null);
  const pricedValue = priced.reduce((s, l) => s + (askOf(l) ?? 0) * wholeUnitsLeft(l), 0);
  const pricedKg = priced.reduce((s, l) => s + kgOf(l), 0);
  const avgPerKg = pricedKg > 0 ? Math.round(pricedValue / pricedKg) : null;
  const maxKm = chosen.length ? Math.max(...chosen.map((l) => l.distanceKm)) : 0;
  const logisticsEst = truck && chosen.length ? truck.baseFee + Math.round(truck.perKmRate * maxKm) : null;
  // Only declared grades count: a lot listed without one is "not yet graded", never a band.
  const gradedChosen = chosen.filter((l) => (l as Lot).qualityDeclared !== false);
  const minBand = gradedChosen.length
    ? gradedChosen.reduce((lowest, l) => ((BAND_ORDER[l.declaredBand] ?? 0) < (BAND_ORDER[lowest] ?? 0) ? l.declaredBand : lowest), 'A')
    : null;

  const toggle = (id: string) => {
    setReason(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const parseGiven = parseCedis;
  // What the review would send right now.
  const reviewItems: PoolItem[] = chosen
    .filter((l) => !dropped.has(l.id))
    .flatMap((l) => {
      const p = askOf(l) ?? parseGiven(given[l.id]);
      return p !== null ? [itemOf(l, p)] : [];
    });
  const stillUnpriced = unpriced.filter((l) => !dropped.has(l.id) && parseGiven(given[l.id]) === null);
  const reviewTotal = reviewItems.reduce((s, i) => s + i.units * i.pricePerUnit, 0);
  // Offers the review is about (left-out lots excluded), so the title agrees with the send button.
  const reviewCount = chosen.filter((l) => !dropped.has(l.id)).length;

  const ready = chosen.length > 0 && !overload;
  const startReview = () => {
    if (chosen.length === 0) {
      setReason(t('web.pool.pickFirst', 'Pick at least one lot first.'));
      return;
    }
    if (overload) {
      setReason(t('web.pool.overload', 'Too heavy for this vehicle. Remove a lot.'));
      return;
    }
    setReason(null);
    setReviewError(null);
    setDropped(new Set());
    // A lot the server priced at the market average starts from that figure, shown as such.
    setGiven((g) => {
      const next = { ...g };
      for (const l of unpriced) if (!next[l.id] && l.pricePerUnit !== null) next[l.id] = (l.pricePerUnit / 100).toFixed(2);
      return next;
    });
    setReviewing(true);
  };

  const sending = sentItems !== null && Object.values(results).some((r) => r.state === 'waiting' || r.state === 'sending');

  // Guards against a second tap or Enter before React has re-rendered.
  const running = useRef(false);
  const inFlight = useRef(new Set<string>());

  async function sendOne(item: PoolItem): Promise<void> {
    if (inFlight.current.has(item.lot.id)) return;
    inFlight.current.add(item.lot.id);
    setResults((r) => ({ ...r, [item.lot.id]: { state: 'sending' } }));
    try {
      await api(`/api/lots/${item.lot.id}/bids`, {
        method: 'POST',
        body: JSON.stringify({ units: item.units, pricePerUnit: item.pricePerUnit }),
      });
      setResults((r) => ({ ...r, [item.lot.id]: { state: 'sent' } }));
    } catch (err) {
      setResults((r) => ({
        ...r,
        [item.lot.id]: isOfferExists(err)
          ? { state: 'exists' }
          : { state: 'failed', error: errorText(err, t, t('web.pool.oneFailed', 'This offer did not go through.')) },
      }));
    } finally {
      inFlight.current.delete(item.lot.id);
    }
  }

  async function sendAll() {
    if (running.current) return;
    if (stillUnpriced.length > 0) {
      setReviewError(t('web.pool.needPrice', 'Give a price for each lot without one, or leave it out.'));
      return;
    }
    if (reviewItems.length === 0) {
      setReviewError(t('web.pool.nothingToSend', 'Every lot is left out. Put one back to send an offer.'));
      return;
    }
    running.current = true;
    const items = reviewItems;
    setReviewing(false);
    setSentItems(items);
    setResults(Object.fromEntries(items.map((i) => [i.lot.id, { state: 'waiting' } as SendState])));
    try {
      // One after another, so each answer is clear and the server is never flooded.
      for (const item of items) await sendOne(item);
    } finally {
      running.current = false;
    }
    void queryClient.invalidateQueries({ queryKey: ['buyer-offers'] });
    void queryClient.invalidateQueries({ queryKey: ['market-lots'] });
  }

  async function retryOne(item: PoolItem) {
    await sendOne(item);
    void queryClient.invalidateQueries({ queryKey: ['buyer-offers'] });
    void queryClient.invalidateQueries({ queryKey: ['market-lots'] });
  }

  const isLive = (r: SendState) => r.state === 'sent' || r.state === 'exists';
  const sentCount = Object.values(results).filter(isLive).length;
  const closeResults = () => {
    if (sending) return;
    // Lots whose offer went leave the load; the failed ones stay picked for another try.
    const sentIds = new Set(Object.entries(results).filter(([, r]) => isLive(r)).map(([id]) => id));
    const newIds = Object.values(results).filter((r) => r.state === 'sent').length;
    setSelected((prev) => new Set([...prev].filter((id) => !sentIds.has(id))));
    if (newIds > 0) toast(tn('web.pool.sentToast', newIds, { one: '{count} offer sent', other: '{count} offers sent' }));
    setSentItems(null);
    setResults({});
    setGiven({});
  };

  const unitOf = (l: MarketLot) => cropWord(l.unitName, code);
  const itemLine = (i: PoolItem) =>
    t('web.pool.itemLine', '{units} {unit} ({kg} kg) at {price} per {unit}', {
      units: i.units,
      unit: unitOf(i.lot),
      kg: i.kg.toLocaleString(intlLocale(code)),
      price: ghs(i.pricePerUnit, code),
    });

  const reviewLabel =
    chosen.length > 0
      ? tn('web.pool.reviewN', chosen.length, { one: 'Review {count} offer', other: 'Review {count} offers' })
      : t('web.pool.reviewNone', 'Review offers');
  const reviewButton = (extra = '') => (
    <button
      type="button"
      aria-disabled={!ready || sending || undefined}
      aria-busy={sending || undefined}
      aria-describedby={reason ? `${uid}-reason` : undefined}
      onClick={() => {
        if (!sending) startReview();
      }}
      className={`${btnLargeCls} ${!ready ? 'opacity-60' : ''} ${extra}`}
    >
      <BusyLabel busy={sending} label={reviewLabel} busyLabel={t('web.pool.sending', 'Sending offers…')} />
    </button>
  );

  // Phones: once the card's own button has scrolled away, a copy stays in reach at the bottom.
  const cardButton = useRef<HTMLDivElement | null>(null);
  const [cardButtonSeen, setCardButtonSeen] = useState(true);
  useEffect(() => {
    const el = cardButton.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setCardButtonSeen(Boolean(e?.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const loadLine = t('web.pool.loadKg', '{kg} of {cap} kg', {
    kg: totalKg.toLocaleString(intlLocale(code)),
    cap: capacity.toLocaleString(intlLocale(code)),
  });

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-8">
      {/* ── The load: a status card. First on phones, a side column on desk ── */}
      <aside aria-labelledby={`${uid}-load`} className="mb-8 lg:sticky lg:top-[calc(var(--toolbar-h)+16px)] lg:order-2 lg:mb-0">
        <div className="certificate p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-field bg-[var(--fill)] text-[var(--label-secondary-strong)]"
            >
              {truck ? <VehicleMark code={truck.code} className="h-7 w-7" /> : <Glyph name="scale" className="h-6 w-6" />}
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={`${uid}-load`} className="text-title2 text-[var(--label)]">
                {t('web.pool.loadTitle', 'Your load')}
              </h2>
              <p className="text-body leading-relaxed text-[var(--label)]">
                {chosen.length === 0
                  ? t('web.pool.loadTagline', 'One vehicle, many farmers')
                  : tn('web.pool.loadSentence', chosen.length, { one: '{count} lot picked, {load}', other: '{count} lots picked, {load}' }, { load: loadLine })}
              </p>
            </div>
          </div>

          {/* How full: a 6px capsule meter, red when too heavy; the words say it too. */}
          <div className="mt-4">
            <div className="mb-1.5 flex items-baseline justify-between gap-3 text-footnote">
              <span className="text-[var(--label-secondary)]">{t('web.pool.howFull', 'How full')}</span>
              <span className="serial text-[var(--label)]">
                {pct}% · {loadLine}
              </span>
            </div>
            <div
              role="meter"
              aria-label={t('web.pool.howFull', 'How full')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-valuetext={`${pct}%, ${loadLine}`}
              className="h-1.5 overflow-hidden rounded-full bg-[var(--fill-strong)]"
            >
              <div
                className={`h-full rounded-full transition-[width,background-color] duration-[var(--dur-base)] ${overload ? 'bg-[var(--red)]' : 'bg-[var(--tint-fill)]'}`}
                style={{ width: `${overload ? 100 : pct}%` }}
              />
            </div>
            <div aria-live="polite">
              {overload && (
                <p className="mt-1.5 text-footnote font-medium text-[var(--red)]">{t('web.pool.overload', 'Too heavy for this vehicle. Remove a lot.')}</p>
              )}
              {full && (
                <p className="mt-1.5 text-footnote text-[var(--label)]">{t('web.pool.goodLoadOffers', 'Good load. Ready to send the offers.')}</p>
              )}
            </div>
          </div>

          <dl className="mt-4">
            {(
              [
                [t('web.pool.sumLots', 'Lots picked'), t('web.pool.lotsOf', '{n} of {all}', { n: chosen.length, all: lots.length }), false],
                [t('web.pool.sumWeight', 'Total weight'), t('web.pool.kgValue', '{kg} kg', { kg: totalKg.toLocaleString(intlLocale(code)) }), false],
                [
                  t('web.pool.sumPricedValue', 'Value of priced lots'),
                  priced.length ? ghs(Math.round(pricedValue), code) : t('web.pool.noneYet', 'None yet'),
                  priced.length > 0,
                ],
                [
                  t('web.pool.sumAvg', 'Average per kg'),
                  avgPerKg !== null ? t('web.pool.avgValue', 'GHS {x}', { x: cedis(avgPerKg, code) }) : t('web.pool.noneYet', 'None yet'),
                  avgPerKg !== null,
                ],
                [
                  t('web.pool.sumTransport', 'Transport, about'),
                  logisticsEst !== null ? ghs(logisticsEst, code) : t('web.pool.noneYet', 'None yet'),
                  logisticsEst !== null,
                ],
                [t('web.pool.sumGrade', 'Lowest grade in load'), minBand ? gradeWord(minBand, t) : t('web.pool.noneYet', 'None yet'), false],
              ] as const
            ).map(([k, v, money]) => (
              <div
                key={k}
                className="relative flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-2 after:absolute after:bottom-0 after:left-0 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden"
              >
                <dt className="text-subhead text-[var(--label-secondary)]">{k}</dt>
                <dd className={`text-subhead ${money ? moneySmCls : 'text-[var(--label)]'}`}>{v}</dd>
              </div>
            ))}
          </dl>
          {unpriced.length > 0 && (
            <p className="mt-1 text-footnote text-[var(--label-secondary)]">
              {tn('web.pool.unpricedNote', unpriced.length, {
                one: '{count} lot has no price. It is left out of the average, and you set its price before sending.',
                other: '{count} lots have no price. They are left out of the average, and you set their price before sending.',
              })}
            </p>
          )}

          <div className="mt-4" ref={cardButton}>
            {reviewButton()}
            <p id={`${uid}-reason`} aria-live="polite" className={reason ? 'mt-1.5 text-footnote font-medium text-[var(--red)]' : 'sr-only'}>
              {reason}
            </p>
          </div>
          <p className="mt-3 text-footnote text-[var(--label-secondary)]">
            {t(
              'web.pool.explainOffers',
              'We send each farmer an offer for their part. Each one says yes or no, and a driver is then booked for each deal.',
            )}
          </p>
        </div>

        {/* The vehicle: one choice from a short list, a checkmark on the picked row. */}
        {vehicles.length > 0 && (
          <section className="mt-8">
            <SectionHeader id={`${uid}-vehicle`}>{t('web.pool.vehicle', 'Choose a vehicle')}</SectionHeader>
            <div role="radiogroup" aria-labelledby={`${uid}-vehicle`} className="certificate overflow-hidden">
              {vehicles.map((v) => (
                <RadioCard
                  key={v.code}
                  name={`${uid}-truck`}
                  value={v.code}
                  checked={truck?.code === v.code}
                  onChange={() => setTruckCode(v.code)}
                  icon={
                    <RowIcon>
                      <VehicleMark code={v.code} />
                    </RowIcon>
                  }
                  title={v.name}
                  detail={t('web.pool.upTo', 'up to {kg} kg', { kg: v.capacityKg.toLocaleString(intlLocale(code)) })}
                />
              ))}
            </div>
          </section>
        )}
      </aside>

      {/* ── The board ────────────────────────────────────────── */}
      <div className="min-w-0 lg:order-1">
        {commodityCodes.length > 1 && (
          <div role="group" aria-label={t('web.pool.cropFilter', 'Crop')} className="mb-4 flex flex-wrap gap-2">
            {commodityCodes.map((c) => {
              const on = activeCommodity === c;
              return (
                <button
                  key={c}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setCommodity(c);
                    setSelected(new Set());
                    setReason(null);
                  }}
                  className={on ? cropChipOnCls : cropChipCls}
                >
                  <CropMark code={c} className="h-4 w-4" />
                  {commodityNames.get(c) ?? c}
                </button>
              );
            })}
          </div>
        )}

        {!data ? (
          <div className="certificate p-4 sm:p-5">
            <LoadGate
              isError={isError}
              error={loadError}
              retrying={isFetching}
              onRetry={() => void refetch()}
              label={t('web.pool.loadLabel', 'the lots on the market')}
            />
          </div>
        ) : lots.length === 0 ? (
          <EmptyState
            icon={<Glyph name="scale" />}
            title={t('web.pool.emptyTitle', 'No lots to pool right now')}
            body={t('web.pool.emptyBody', 'When farmers list produce, you can pick small lots of the same crop here to fill one vehicle.')}
          />
        ) : (
          <section aria-labelledby={`${uid}-lots`} className="mb-8">
            <SectionHeader id={`${uid}-lots`}>
              {t('web.pool.lotsHeader', 'Farmers with {crop}', { crop: cropWord(commodityNames.get(activeCommodity ?? '') ?? '', code) })}
            </SectionHeader>
            <ul className="certificate overflow-hidden">
              {lots.map((lot) => {
                const why = blocked(lot);
                const sel = selected.has(lot.id) && !why;
                const wouldOverload = !sel && !why && !!truck && totalKg + kgOf(lot) > capacity;
                const off = Boolean(why) || wouldOverload;
                const place = placeName(lot.district);
                const farmer = sellerName(lot.farmerName, t);
                const accent = cropAccent(lot.commodityCode);
                const graded = (lot as Lot).qualityDeclared !== false;
                return (
                  <li
                    key={lot.id}
                    className="relative after:pointer-events-none after:absolute after:bottom-0 after:left-[58px] after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden"
                  >
                    {/* A real checkbox under the row: Space toggles it, a screen
                        reader hears checked or not, and the phone link inside
                        stays its own target (a label never fires for a link). */}
                    <label
                      className={`flex min-h-[var(--row-min)] items-start gap-3 px-4 py-3 transition-colors duration-[var(--dur-highlight)] has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-2 has-[input:focus-visible]:outline-[var(--tint)] ${
                        off ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={sel}
                        disabled={off}
                        onChange={() => toggle(lot.id)}
                        aria-label={
                          graded
                            ? t('web.pool.lotLabel', '{name}, {kg} kg, grade {g}', {
                                name: farmer,
                                kg: lot.remainingKg.toLocaleString(intlLocale(code)),
                                g: lot.declaredBand,
                              })
                            : t('web.pool.lotLabelNoGrade', '{name}, {kg} kg, not yet graded', {
                                name: farmer,
                                kg: lot.remainingKg.toLocaleString(intlLocale(code)),
                              })
                        }
                      />
                      <span className="mt-0.5">
                        <RowIcon wash={accent.wash} ink={accent.ink}>
                          <CropMark code={lot.commodityCode} />
                        </RowIcon>
                      </span>
                      <span className={`block min-w-0 flex-1 ${off ? 'opacity-60' : ''}`}>
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-headline text-[var(--label)]">{farmer}</span>
                          {graded ? <GradeBadge grade={lot.declaredBand} /> : <NotGraded />}
                          <VerificationBadge verification={lot.farmerVerification} showUnverified />
                        </span>
                        <span className="block text-subhead text-[var(--label-secondary)]">
                          {place ? `${place}, ` : ''}
                          {lot.regionName} · {t('web.pool.km', '{km} km', { km: lot.distanceKm })}
                        </span>
                        <span className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-subhead">
                          <span className="text-[var(--label)]">
                            <span className="serial">{lot.remainingKg.toLocaleString(intlLocale(code))}</span>{' '}
                            {t('web.pool.kgAvailable', 'kg for sale')}
                          </span>
                          {askOf(lot) !== null ? (
                            <span className="text-[var(--label)]">
                              <span className={moneySmCls}>{ghs(askOf(lot) ?? 0, code)}</span>{' '}
                              <span className="text-[var(--label-secondary)]">{t('web.pool.perUnit', 'per {unit}', { unit: unitOf(lot) })}</span>
                            </span>
                          ) : (
                            <span className="text-[var(--label)]">
                              {t('web.pool.noPrice', 'No price set')}
                              {lot.pricePerUnit !== null && (
                                <span className="text-[var(--label-secondary)]">
                                  {' · '}
                                  {t('web.pool.marketAbout', 'market about {price} per {unit}', {
                                    price: ghs(lot.pricePerUnit, code),
                                    unit: unitOf(lot),
                                  })}
                                </span>
                              )}
                            </span>
                          )}
                        </span>
                        {(why || wouldOverload) && (
                          <span className="mt-1 block text-footnote font-medium text-[var(--label-secondary)]">
                            {why ?? t('web.pool.tooHeavy', 'Too heavy to add to this vehicle')}
                          </span>
                        )}
                      </span>
                      {/* The pick: a ring, filled with a check once picked. */}
                      <span
                        aria-hidden="true"
                        className={`mt-1 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full transition-colors ${
                          sel ? 'bg-[var(--tint-fill)] text-[var(--on-tint)]' : 'shadow-[inset_0_0_0_1.5px_var(--border-control)]'
                        } ${off ? 'opacity-40' : ''}`}
                      >
                        {sel && <Glyph name="check" strokeWidth={2.5} className="h-3 w-3" />}
                      </span>
                    </label>
                    {lot.farmerPhone && (
                      <a
                        href={`tel:${lot.farmerPhone}`}
                        className="-mt-2 mb-1 ml-[58px] inline-flex min-h-11 items-center gap-1.5 text-subhead text-[var(--tint)] transition-opacity active:opacity-50"
                        aria-label={t('web.pool.callFarmer', 'Call {name} on {phone}', { name: farmer, phone: formatMsisdn(lot.farmerPhone) })}
                      >
                        <Glyph name="phone" className="h-4 w-4" />
                        <span className="serial font-normal">{formatMsisdn(lot.farmerPhone)}</span>
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      {/* Phones: the review stays in reach while the list scrolls. */}
      {chosen.length > 0 && !cardButtonSeen && !reviewing && !sentItems && (
        <div className="sticky bottom-[calc(var(--tabbar-h,0px)+env(safe-area-inset-bottom)+8px)] z-10 -mx-1 lg:hidden">
          <div className="rounded-full bg-[var(--bg-grouped)] p-1">{reviewButton('shadow-[var(--shadow-raised)]')}</div>
        </div>
      )}

      {/* ── The review: who, what and how much, before anything is sent ── */}
      {reviewing && (
        <ConfirmSheet
          title={tn('web.pool.reviewTitle', reviewCount, { one: 'Check your offer', other: 'Check your {count} offers' })}
          body={t('web.pool.reviewBody', 'We send each farmer an offer for their part. Each one says yes or no.')}
          summary={[
            ...reviewItems.map((i) => ({
              label: sellerName(i.lot.farmerName, t),
              value: (
                <span className="flex flex-col items-end text-right">
                  <span className="text-subhead text-[var(--label)]">{itemLine(i)}</span>
                  <span className={moneySmCls}>{ghs(i.units * i.pricePerUnit, code)}</span>
                </span>
              ),
            })),
            ...(logisticsEst !== null
              ? [{ label: t('web.pool.rowTransport', 'Transport, about (booked after the deals)'), value: ghs(logisticsEst, code), money: true }]
              : []),
            { label: t('web.pool.rowTotal', 'Held if every farmer accepts'), value: ghs(reviewTotal, code), money: true, total: true },
          ]}
          confirm={tn('web.pool.sendN', reviewCount, { one: 'Send {count} offer', other: 'Send {count} offers' })}
          busy={sending}
          onConfirm={() => void sendAll()}
          onClose={() => setReviewing(false)}
          error={reviewError}
        >
          <FeeNote total={reviewTotal} about className="mb-4" />
          {unpriced.length > 0 && (
            <div className="mb-4">
              <div className="certificate p-4">
                <p className="text-headline text-[var(--label)]">
                  {tn('web.pool.unpricedTitle', unpriced.length, {
                    one: 'This farmer has not set a price',
                    other: 'These farmers have not set a price',
                  })}
                </p>
                <p className="mt-0.5 text-subhead text-[var(--label-secondary)]">
                  {avgPerKg !== null
                    ? t('web.pool.unpricedHintAvg', 'Give a price per unit, or leave the lot out. The priced lots average GHS {x} per kg.', {
                        x: cedis(avgPerKg, code),
                      })
                    : t('web.pool.unpricedHint', 'Give a price per unit, or leave the lot out.')}
                </p>
                <ul className="mt-3 flex flex-col gap-4">
                  {unpriced.map((l) => {
                    const name = sellerName(l.farmerName, t);
                    const inputId = `${uid}-price-${l.id}`;
                    if (dropped.has(l.id)) {
                      return (
                        <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 text-subhead text-[var(--label-secondary)]">
                          <span>{t('web.pool.leftOut', '{name} is left out. No offer goes to them.', { name })}</span>
                          <button
                            type="button"
                            className={pillCls}
                            onClick={() => setDropped((d) => new Set([...d].filter((x) => x !== l.id)))}
                          >
                            {t('web.pool.putBack', 'Put back')}
                          </button>
                        </li>
                      );
                    }
                    const raw = given[l.id] ?? '';
                    const bad = reviewError !== null && parseGiven(raw) === null;
                    const hintId = `${inputId}-hint`;
                    const fromMarket = l.pricePerUnit !== null;
                    return (
                      <li key={l.id}>
                        <label htmlFor={inputId} className="mb-1.5 block text-subhead font-semibold text-[var(--label)]">
                          {t('web.pool.priceFor', '{name}: your price per {unit}', { name, unit: unitOf(l) })}
                        </label>
                        <div className="flex flex-wrap items-center gap-3">
                          <div className={`${affixWrapCls} min-w-[12rem] flex-1`}>
                            <span className={`${affixTextCls} pl-3`}>GHS</span>
                            <input
                              id={inputId}
                              className={affixInputCls}
                              type="text"
                              inputMode="decimal"
                              autoComplete="off"
                              spellCheck={false}
                              aria-invalid={bad || undefined}
                              aria-describedby={fromMarket ? hintId : undefined}
                              value={raw}
                              onChange={(e) => {
                                const v = e.target.value.replace(/\s+/g, '');
                                setGiven((g) => ({ ...g, [l.id]: v }));
                              }}
                            />
                            <span className={`${affixTextCls} pr-3`}>{t('web.pool.perUnit', 'per {unit}', { unit: unitOf(l) })}</span>
                          </div>
                          <button type="button" className={pillCls} onClick={() => setDropped((d) => new Set([...d, l.id]))}>
                            {t('web.pool.leaveOut', 'Leave out')}
                          </button>
                        </div>
                        {fromMarket && (
                          <p id={hintId} className="mt-1.5 text-footnote text-[var(--label-secondary)]">
                            {t('web.pool.marketFilled', 'Filled in with the market price. {name} set no price of their own.', { name })}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          )}
          <p className="px-4 text-footnote text-[var(--label-secondary)]">
            {t('web.pool.heldNote', 'Money is held from your MoMo only for the offers farmers accept.')}
          </p>
        </ConfirmSheet>
      )}

      {/* ── What happened to each offer: sent, or why not, with a retry for that one ── */}
      {sentItems && (
        <SheetFrame
          title={t('web.pool.resultsTitle', 'Your offers')}
          onClose={closeResults}
          surface="grouped"
          footer={
            <div className="flex flex-col gap-3 sm:flex-row-reverse">
              <button
                type="button"
                className={btnLargeCls}
                aria-disabled={sending || undefined}
                aria-busy={sending || undefined}
                onClick={closeResults}
              >
                <BusyLabel busy={sending} label={t('web.common.done', 'Done')} busyLabel={t('web.pool.sending', 'Sending offers…')} />
              </button>
              {sentCount > 0 && !sending && (
                <Link to="/orders" viewTransition onClick={pushNav} className={`${btnGhostCls} inline-flex min-h-[50px] w-full items-center justify-center`}>
                  {t('web.pool.seeOrders', 'See them in your orders')}
                </Link>
              )}
            </div>
          }
        >
          <p className="mb-3 px-4 text-subhead text-[var(--label-secondary)]" aria-live="polite">
            {sending
              ? t('web.pool.sendingLine', 'Sending each offer in turn…')
              : tn('web.pool.sentLine', sentItems.length, { one: '{sent} of {count} offer sent.', other: '{sent} of {count} offers sent.' }, { sent: sentCount })}
          </p>
          <ul className="certificate overflow-hidden">
            {sentItems.map((i) => {
              const r = results[i.lot.id] ?? { state: 'waiting' };
              return (
                <li
                  key={i.lot.id}
                  className="relative px-4 py-3 after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-headline text-[var(--label)]">{sellerName(i.lot.farmerName, t)}</p>
                      <p className="text-subhead text-[var(--label-secondary)]">{itemLine(i)}</p>
                    </div>
                    {r.state === 'sent' ? (
                      <StateBadge state="sent" label={t('web.pool.sent', 'Sent')} />
                    ) : r.state === 'exists' ? (
                      <StateBadge state="sent" label={t('web.pool.alreadySent', 'Already sent')} />
                    ) : r.state === 'failed' ? (
                      <StateBadge state="failed" label={t('web.pool.notSent', 'Not sent')} />
                    ) : (
                      <StateBadge state="pending" label={r.state === 'sending' ? t('web.pool.sendingOne', 'Sending') : t('web.pool.waitingOne', 'Waiting')} />
                    )}
                  </div>
                  {r.state === 'exists' && (
                    <p className="mt-2 text-subhead text-[var(--label)]">
                      {t('web.pool.alreadyOpen', 'You already have an open offer with this farmer on this lot. It is in your orders.')}
                    </p>
                  )}
                  {r.state === 'failed' && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-subhead text-[var(--label)]">{r.error}</p>
                      <button type="button" className={pillCls} disabled={sending} onClick={() => void retryOne(i)}>
                        {t('web.common.retry', 'Retry')}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </SheetFrame>
      )}
    </div>
  );
}

/** "Not yet graded": neutral, with no grade seal or colour. */
function NotGraded() {
  const { t } = useT();
  return (
    <span className="stamp inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
      {t('web.market.notGraded', 'Not yet graded')}
    </span>
  );
}

const cropChipCls =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--fill)] px-3.5 text-subhead font-medium text-[var(--label)] transition-[background-color,scale] hover:bg-[var(--fill-strong)] active:bg-[var(--fill-strong)] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-[34px]';
const cropChipOnCls =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--tint-wash)] px-3.5 text-subhead font-medium text-[var(--tint-strong)] transition-[background-color,scale] hover:bg-[var(--tint-wash-pressed)] active:bg-[var(--tint-wash-pressed)] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-[34px]';
