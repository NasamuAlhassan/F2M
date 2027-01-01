import { useQuery } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, cropWord, ApiError, sellerNameInline, dateTime, intlLocale, shortDate, type PublicTrace, type TraceEvent } from '../api';
import { AppIcon, CropMark, cropAccent, Glyph } from '../components/engrave';
import { LangSwitch } from '../components/LangSwitch';
import { OfflineBar } from '../components/OfflineBar';
import { SkipLink } from '../components/SkipLink';
import { btnGhostCls, btnTintedCls, BusyLabel, Card, EmptyState, errorText, GradeBadge, gradeNote, PageHeader, Skeleton, toast } from '../components/ui';
import { usePublicConfig } from '../components/publicConfig';
import { certificationGrader } from '../lib/grader';
import { useT } from '../lib/i18n';
import { useScrolled } from '../lib/useScrolled';
import { TraceEventLog } from './Trace';

/** The server sends the farmer as first name plus initial ("Ama A."), or a
 *  null name when the recorded one has no letters: never trust it to be set. */
type PublicFarmer = { name: string | null; regionName: string; district: string | null } | null;
/** `qualityDeclared` is false for a short voice listing that named no grade:
 *  the declared band is then a placeholder and must not be shown as a grade.
 *  Missing (an older server) means the farmer did declare one. */
type PublicLot = PublicTrace['lot'] & { qualityDeclared?: boolean };

/** No longer for sale and never sold: the record stops where it is. */
const CLOSED_STATUSES = ['withdrawn', 'expired', 'cancelled'];

/** One translated sentence with a bold span marked <b>…</b>, so translators
 *  can move the name anywhere in it. No markers: plain text. */
function BoldMarked({ text }: { text: string }) {
  const m = /^(.*?)<b>(.*?)<\/b>(.*)$/s.exec(text);
  if (!m) return <>{text}</>;
  return (
    <>
      {m[1]}
      <span className="font-semibold">{m[2]}</span>
      {m[3]}
    </>
  );
}

/** One field of the pass: a Footnote label over its value, as on a Wallet pass. */
function PassField({ label, children, wide, warn }: { label: string; children: ReactNode; wide?: boolean; warn?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? 'col-span-2' : ''}`}>
      <dt className={`text-footnote ${warn ? 'font-semibold text-[var(--orange)]' : 'text-[var(--label-secondary)]'}`}>{label}</dt>
      <dd className="mt-0.5 break-words text-body text-[var(--label)]">{children}</dd>
    </div>
  );
}

/**
 * The QR-code destination (D-033): no login, no money details — a public
 * produce record any consumer or market inspector can read. D-060 draws it as
 * a Wallet pass at xLarge type: a white card with the crop's no-photo panel,
 * the crop and quantity in Title 2, the grade, then the journey as a
 * timeline. Icons only, never a stock crop photo: this page vouches for one
 * real lot, and a picture of someone else's maize would be a claim it cannot
 * make.
 */
export function PublicTracePage() {
  const { t, tn, code } = useT();
  const payments = usePublicConfig()?.payments;
  const { lotId } = useParams<{ lotId: string }>();
  const scrolled = useScrolled();
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['public-trace', lotId],
    queryFn: () => api<PublicTrace>(`/api/public/trace/${lotId}`),
    // A 4xx answer is final; one more try is only for the network or the server.
    retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 1,
  });
  // Only a wrong or cut-off link is "not found". A 429, a 5xx or no answer
  // at all is the network or the server, which a retry can fix.
  const notFound = error instanceof ApiError && (error.status === 404 || error.status === 400);
  const locale = intlLocale(code);

  const kg = data ? data.lot.quantityKg.toLocaleString(locale) : '';
  const crop = data ? cropWord(data.lot.commodityName, code) : '';
  useEffect(() => {
    document.title = data
      ? `${t('web.publicTrace.tabTitle', '{kg} kg {crop} · Lot {code}', { kg, crop, code: data.lot.lotCode })} · Farm to Market`
      : notFound
        ? `${t('web.publicTrace.tabNotFound', 'Lot not found')} · Farm to Market`
        : `${t('web.publicTrace.errorHeading', 'Produce record')} · Farm to Market`;
  }, [data, notFound, kg, crop, t]);

  const share = async () => {
    const url = window.location.href;
    // The share sheet on a touch phone (DESIGN: hand links to the phone);
    // copying the link everywhere else.
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if (coarse && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // The sheet failed to open: fall back to copying.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast(t('web.publicTrace.copied', 'Link copied. Paste it to share this record.'));
    } catch {
      toast(t('web.publicTrace.copyFailed', 'Could not copy the link. Copy it from the address bar.'), 'error');
    }
  };

  const lot = (data?.lot ?? null) as PublicLot | null;
  const farmer = (data?.farmer ?? null) as PublicFarmer;
  const farmerName = farmer?.name && /\p{L}/u.test(farmer.name) ? farmer.name : null;
  const farmerPlace = farmer ? [farmer.district, farmer.regionName].filter(Boolean).join(', ') : (data?.lot.regionName ?? '');

  // "10 × 50kg bag (500 kg)": the count comes from the listing entry, and only
  // while it still matches the lot's weight (a resized lot keeps just the kg).
  const registered = data?.events.find((e) => e.type === 'LOT_REGISTERED');
  const unitQty = typeof registered?.payload?.unitQty === 'number' ? registered.payload.unitQty : null;
  const registeredKg = registered?.payload?.quantityKg;
  const units = data && unitQty !== null && (registeredKg === undefined || registeredKg === data.lot.quantityKg) ? unitQty : null;
  const sold = Boolean(data?.events.some((e) => e.type === 'CONTRACT_ACCEPTED' || e.type === 'LOT_SOLD'));
  const closed = Boolean(data && CLOSED_STATUSES.includes(data.lot.status) && !sold);
  const showReady = Boolean(data?.lot.readyDate) && !sold && !closed;

  // The grade on the pass: the checked one if there is one, else the
  // farmer's own, else (a voice listing that named none) "Not yet graded".
  const declared = lot ? lot.qualityDeclared !== false : false;
  const shownGrade = data ? (data.certification?.gradeBand ?? (declared ? data.lot.declaredBand : null)) : null;
  const accent = data ? cropAccent(data.lot.commodityCode) : null;
  // Who gave the grade: a named model, an inspector, or the stand-in, which is never called AI.
  const grader = data ? certificationGrader(data.certification, gradedByInspector(data)) : null;
  const standIn = grader?.kind === 'standin';

  return (
    <div className="min-h-dvh bg-[var(--bg-grouped)]">
      <SkipLink />
      <header
        className={`vt-header bar-material bar-clear sticky top-0 z-20 pt-[env(safe-area-inset-top)] ${scrolled ? 'is-scrolled' : ''}`}
      >
        <div className="mx-auto flex min-h-12 max-w-[var(--measure)] items-center gap-2 px-gutter lg:min-h-[52px]">
          <Link
            to="/"
            className="flex min-h-11 shrink-0 items-center rounded-full pr-1 text-headline text-[var(--label)] transition-opacity active:opacity-50"
            aria-label={t('web.landing.home', 'Farm to Market, home')}
          >
            Farm to Market
          </Link>
          <span className="stamp hidden min-h-6 shrink-0 items-center gap-1 whitespace-nowrap bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)] min-[400px]:inline-flex">
            {t('web.publicTrace.publicBadge', 'Open to everyone')}
          </span>
          <div className="ml-auto min-w-0">
            <LangSwitch compact />
          </div>
        </div>
      </header>
      <OfflineBar className="top-[calc(48px+env(safe-area-inset-top)+8px)] lg:top-[60px]" />

      {/* The record reads at xLarge (D-060): a shopper glancing at a QR code in a market. */}
      <main
        id="main"
        tabIndex={-1}
        data-type-size="xl"
        className="mx-auto w-full max-w-[var(--measure)] px-gutter pb-[max(2rem,env(safe-area-inset-bottom))] pt-2 outline-none"
      >
        {/* A failed background refetch keeps the record on screen (the
            OfflineBar says it is what you saw); only no record at all errors. */}
        {error && !data ? (
          <>
            <h1 className="sr-only">{t('web.publicTrace.errorHeading', 'Produce record')}</h1>
            {notFound ? (
              <EmptyState
                icon={<Glyph name="search" />}
                title={t('web.publicTrace.notFoundTitle', 'We could not find this lot')}
                body={t(
                  'web.publicTrace.notFoundBody',
                  'Check that the QR code or link is complete and try again. If it still does not work, ask the seller for a new code.',
                )}
                action={
                  <Link to="/" className={`${btnTintedCls} inline-flex items-center justify-center`}>
                    {t('web.publicTrace.home', 'Go to Farm to Market')}
                  </Link>
                }
              />
            ) : (
              <EmptyState
                icon={<Glyph name="route" />}
                title={t('web.publicTrace.offlineTitle', 'We could not load this record')}
                body={errorText(error, t, t('web.publicTrace.offlineBody', 'Check your internet connection, then try again.'))}
                action={
                  <button
                    type="button"
                    className={btnGhostCls}
                    onClick={() => void refetch()}
                    disabled={isFetching}
                    aria-busy={isFetching || undefined}
                  >
                    <BusyLabel
                      busy={isFetching}
                      label={t('web.common.retry', 'Retry')}
                      busyLabel={t('web.common.retrying', 'Retrying…')}
                    />
                  </button>
                }
              />
            )}
          </>
        ) : !data || !lot || !accent ? (
          <>
            <PageHeader title={t('web.publicTrace.errorHeading', 'Produce record')} />
            <div className="certificate p-4 sm:p-5">
              <Skeleton lines={4} label={t('web.publicTrace.loading', 'Loading the produce record')} />
            </div>
          </>
        ) : (
          <>
            <PageHeader
              title={t('web.publicTrace.errorHeading', 'Produce record')}
              summary={t('web.publicTrace.eyebrow', 'Where this food came from')}
            />

            {/* The pass. */}
            <article aria-labelledby="pass-title" className="certificate tile mb-8 overflow-hidden">
              <div className="hatch flex h-28 items-center justify-center" style={{ background: accent.wash, color: accent.ink }}>
                <CropMark code={lot.commodityCode} className="h-14 w-14" />
              </div>
              <div className="p-4 sm:p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 id="pass-title" className="break-words text-title2 text-[var(--label)]">
                      {t('web.publicTrace.heading', '{kg} kg {crop}', { kg, crop })}
                    </h2>
                    <p className="mt-1 text-subhead text-[var(--label-secondary)]">
                      {farmer ? (
                        <BoldMarked
                          text={t('web.publicTrace.grownByIn', 'Grown by <b>{farmer}</b> in {place}', {
                            farmer: sellerNameInline(farmerName, t),
                            place: farmerPlace,
                          })}
                        />
                      ) : (
                        t('web.publicTrace.grownIn', 'Grown in {place}', { place: farmerPlace })
                      )}
                    </p>
                  </div>
                  {shownGrade ? (
                    <span className="flex shrink-0 flex-col items-center gap-1">
                      <GradeBadge grade={shownGrade} />
                      {!data.certification && (
                        <span className="max-w-24 text-center text-footnote text-[var(--label-secondary)]">
                          {t('web.publicTrace.declaredGrade', 'farmer’s own grade')}
                        </span>
                      )}
                      {standIn && (
                        <span className="max-w-24 text-center text-footnote font-semibold text-[var(--orange)]">
                          {t('web.publicTrace.standinShort', 'stand-in grade')}
                        </span>
                      )}
                    </span>
                  ) : (
                    // Owner decision: a lot listed with no grade says so plainly, with no seal and no colour.
                    <span className="stamp inline-flex min-h-6 shrink-0 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
                      {t('web.publicTrace.notGraded', 'Not yet graded')}
                    </span>
                  )}
                </div>
                {shownGrade && <p className="mt-3 text-footnote text-[var(--label-secondary)]">{gradeNote(t)}</p>}

                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[var(--separator)] pt-4">
                  {units !== null && (
                    <PassField label={t('web.publicTrace.fieldQuantity', 'Quantity')}>
                      <span className="serial font-normal">
                        {t('web.publicTrace.units', '{units} × {unit} ({kg} kg)', {
                          units: units.toLocaleString(locale),
                          unit: cropWord(lot.unitName, code),
                          kg,
                        })}
                      </span>
                    </PassField>
                  )}
                  {showReady && (
                    <PassField label={t('web.publicTrace.fieldReady', 'Ready from')}>{shortDate(lot.readyDate, code)}</PassField>
                  )}
                  <PassField label={t('web.publicTrace.fieldLot', 'Lot')}>
                    <span className="serial font-normal">{lot.lotCode}</span>
                  </PassField>
                  <PassField label={t('web.publicTrace.fieldListed', 'Listed')}>{shortDate(lot.createdAt, code)}</PassField>
                  {data.certification && (
                    <PassField
                      label={
                        grader?.kind === 'inspector'
                          ? t('web.publicTrace.checkedByInspector', 'Checked by an independent inspector')
                          : standIn
                            ? t('web.common.standinGrade', 'Stand-in grade · not read from the photo')
                            : t('web.publicTrace.checkedByAi', 'Checked by AI')
                      }
                      warn={standIn}
                      wide
                    >
                      {(data.certification.gradeBand ?? lot.declaredBand) === 'REJECT'
                        ? t('web.publicTrace.rejected', 'Rejected')
                        : t('web.publicTrace.gradeBig', 'Grade {g}', { g: data.certification.gradeBand ?? lot.declaredBand })}
                      <span className="text-[var(--label-secondary)]">
                        {' · '}
                        {data.certification.confidence !== null && !standIn && (
                          <>
                            {t('web.publicTrace.sure', '{pct}% sure', {
                              pct: (data.certification.confidence * 100).toFixed(0),
                            })}
                            {' · '}
                          </>
                        )}
                        {grader?.kind === 'ai' && grader.model && (
                          <>
                            <span className="serial font-normal">{grader.model}</span>
                            {' · '}
                          </>
                        )}
                        {shortDate(grader?.kind === 'ai' && grader.readAt !== null ? grader.readAt : data.certification.gradedAt, code)}
                      </span>
                    </PassField>
                  )}
                </dl>

                <button type="button" className={`${btnTintedCls} mt-5 inline-flex w-full items-center justify-center gap-2`} onClick={() => void share()}>
                  <Glyph name="share" strokeWidth={2} className="h-5 w-5" />
                  {t('web.publicTrace.share', 'Share this record')}
                </button>
              </div>
            </article>

            <Card title={t('web.publicTrace.journeyTitleFull', 'Its journey, from the farm to the market')}>
              <Journey trace={data} farmerName={farmerName} place={farmerPlace} closed={closed} />
            </Card>

            {/* The story first; the full ledger stays one tap away, unchanged. */}
            <details className="group certificate mb-8 overflow-hidden">
              <summary className="flex min-h-[var(--row-min)] cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] focus-visible:-outline-offset-2 active:bg-[var(--highlight)] active:duration-0 [&::-webkit-details-marker]:hidden">
                <span className="min-w-0">
                  <span className="block text-headline text-[var(--label)]">{t('web.publicTrace.fullRecord', 'See the full record')}</span>
                  <span className="block text-subhead text-[var(--label-secondary)]">
                    {tn('web.publicTrace.entries', data.events.length, { one: '{count} entry', other: '{count} entries' })}
                  </span>
                </span>
                <Glyph
                  name="chevron"
                  strokeWidth={2}
                  className="h-4 w-4 shrink-0 text-[var(--label-tertiary)] transition-[rotate] duration-[var(--dur-base)] group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <div className="border-t border-[var(--separator)] px-4 pb-4 pt-3">
                <TraceEventLog events={data.events} />
                <p className="mt-3 border-t border-[var(--separator)] pt-3 text-footnote leading-relaxed text-[var(--label-secondary)]">
                  {t(
                    'web.publicTrace.recordNote',
                    'This record only grows. Each entry was written at the moment it happened, and no one can change or delete it. Personal and payment details are not shown here.',
                  )}
                </p>
              </div>
            </details>
          </>
        )}

        <footer className="mt-4 flex flex-col items-center gap-2 text-center">
          <span className="flex items-center gap-2 text-subhead font-semibold text-[var(--label)]">
            <AppIcon size={24} />
            Farm to Market
          </span>
          <p className="text-footnote text-[var(--label-secondary)]">
            {t('web.publicTrace.taglinePlain', 'Produce record from Ghana')}
            {payments === 'mock' && ` · ${t('web.trace.prototype', 'Prototype. Payments are simulated and no real money moves.')}`}
            {payments === 'manual' && ` · ${t('web.landing.pilot', 'Pilot. Payments are made by mobile money and checked by hand.')}`}
          </p>
        </footer>
      </main>
    </div>
  );
}

/**
 * The record told as a journey: up to seven stops a shopper understands,
 * each with the moment it happened, and the next stop still to come. A lot
 * that closed unsold shows only what happened, with no "next".
 * Built from the same entries as the full record below it.
 *
 * D-060 timeline: a done step is a 22px tint circle with a white check; the
 * next one a 22px orange ring with a soft halo; the rail is tint between done
 * steps and --fill-strong ahead. The step reads in Headline, the time in
 * Footnote, the detail in Subhead.
 */
function gradedByInspector(trace: PublicTrace): boolean {
  const c = trace.certification;
  if (c?.grader) return c.grader.kind === 'inspector';
  return !!c && c.confidence === null && trace.events.some((e) => e.type === 'INSPECTED' && c.gradedAt >= e.createdAt);
}

function Journey({
  trace,
  farmerName,
  place,
  closed,
}: {
  trace: PublicTrace;
  farmerName: string | null;
  place: string;
  closed: boolean;
}) {
  const { t, code } = useT();
  const simulated = usePublicConfig()?.payments === 'mock';
  const first = (types: string[]): TraceEvent | undefined =>
    trace.events.filter((e) => types.includes(e.type)).sort((a, b) => a.createdAt - b.createdAt)[0];
  const grade = trace.certification?.gradeBand;
  const standIn = certificationGrader(trace.certification, gradedByInspector(trace))?.kind === 'standin';
  const stops: Array<{ key: string; title: string; detail?: string; warn?: boolean; at?: number }> = [
    {
      key: 'listed',
      title: farmerName
        ? t('web.publicTrace.jListed', 'Listed by {farmer}', { farmer: farmerName })
        : t('web.publicTrace.jListedAnon', 'Listed by the farmer'),
      detail: place,
      at: first(['LOT_REGISTERED'])?.createdAt ?? trace.lot.createdAt,
    },
    {
      key: 'sold',
      title: t('web.publicTrace.jSold', 'Sold to a buyer'),
      detail: first(['FUNDS_HELD'])
        ? simulated
          ? t('web.publicTrace.jSoldHeldSim', 'The buyer’s payment was held before pickup (simulated).')
          : t('web.publicTrace.jSoldHeld', 'The buyer’s payment was held before pickup.')
        : undefined,
      at: first(['CONTRACT_ACCEPTED', 'LOT_SOLD'])?.createdAt,
    },
    { key: 'collected', title: t('web.publicTrace.jCollected', 'Collected from the farm'), at: first(['PICKUP_CONFIRMED', 'IN_TRANSIT'])?.createdAt },
    {
      key: 'graded',
      // A stand-in grade is not a check: it says what it is, in amber.
      title: standIn
        ? grade === 'REJECT'
          ? t('web.publicTrace.rejected', 'Rejected')
          : t('web.publicTrace.gradeBig', 'Grade {g}', { g: grade ?? '' })
        : grade && grade !== 'REJECT'
          ? t('web.publicTrace.jGraded', 'Checked: grade {g}', { g: grade })
          : t('web.publicTrace.jGradedPlain', 'Quality checked'),
      detail: standIn
        ? t('web.common.standinGrade', 'Stand-in grade · not read from the photo')
        : gradedByInspector(trace)
          ? t('web.publicTrace.jGradedInspector', 'By an independent inspector.')
          : trace.certification?.confidence != null
            ? t('web.publicTrace.jGradedHow', 'From photos taken at pickup, {pct}% sure', { pct: (trace.certification.confidence * 100).toFixed(0) })
            : undefined,
      warn: standIn,
      at: first(['GRADED', 'DISPUTE_RESOLVED'])?.createdAt,
    },
    { key: 'road', title: t('web.publicTrace.jRoad', 'On the road to market'), at: first(['DRIVER_DEPARTED'])?.createdAt },
    { key: 'delivered', title: t('web.publicTrace.jDelivered', 'Delivered'), at: first(['DRIVER_ARRIVED', 'DELIVERED', 'TRANSPORT_DELIVERED', 'RECEIPT_CONFIRMED'])?.createdAt },
    {
      key: 'paid',
      title: simulated ? t('web.publicTrace.jPaidSim', 'Payment released to the farmer (simulated)') : t('web.publicTrace.jPaid', 'Payment released to the farmer'),
      at: first(['SETTLED'])?.createdAt,
    },
  ];
  // Reached stops, plus the one that comes next unless the lot has closed. A
  // stop the sale skipped (the buyer collected it, so no road) is not shown.
  const lastReached = stops.reduce((i, s, idx) => (s.at ? idx : i), -1);
  const shown = closed
    ? stops.filter((s) => s.at)
    : stops.filter((s, idx) => s.at || idx === lastReached + 1).filter((s, idx, arr) => s.at || idx === arr.length - 1);

  return (
    <>
      <ol>
        {shown.map((s, i) => {
          const done = Boolean(s.at);
          const last = i === shown.length - 1;
          return (
            <li key={s.key} className="relative flex gap-3.5 pb-5 last:pb-0">
              {!last && (
                <span
                  aria-hidden
                  className={`absolute bottom-0 left-[10px] top-[26px] w-0.5 rounded-full ${
                    done && shown[i + 1]?.at ? 'bg-[var(--tint-fill)]' : 'bg-[var(--fill-strong)]'
                  }`}
                />
              )}
              {done ? (
                <span
                  aria-hidden
                  className="relative mt-px flex h-[22px] w-[22px] flex-shrink-0 items-center justify-center rounded-full bg-[var(--tint-fill)] text-[var(--on-tint)]"
                >
                  <Glyph name="check" strokeWidth={2.5} className="h-3 w-3" />
                </span>
              ) : (
                <span
                  aria-hidden
                  className="step-current relative mt-px h-[22px] w-[22px] flex-shrink-0 rounded-full border-[2.5px] border-current bg-[var(--bg-cell)] text-[var(--orange)]"
                />
              )}
              <div className="min-w-0 flex-1">
                <p className={`text-headline ${done ? 'text-[var(--label)]' : 'text-[var(--label-secondary)]'}`}>
                  {!done && <span className="mr-2 text-footnote font-semibold text-[var(--orange)]">{t('web.publicTrace.next', 'Next')}</span>}
                  {s.title}
                </p>
                {s.at && <p className="serial text-footnote font-normal text-[var(--label-secondary)]">{dateTime(s.at, code)}</p>}
                {done && s.detail && (
                  <p className={`mt-0.5 text-subhead ${s.warn ? 'font-semibold text-[var(--orange)]' : 'text-[var(--label-secondary)]'}`}>{s.detail}</p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {closed && (
        <p className="mt-4 rounded-notice bg-[var(--bg-cell-nested)] px-4 py-3 text-subhead text-[var(--label)]">
          {t('web.publicTrace.closed', 'This lot is no longer for sale.')}
        </p>
      )}
    </>
  );
}
