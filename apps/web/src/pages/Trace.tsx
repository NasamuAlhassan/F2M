import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useParams } from 'react-router-dom';
import { api, cropWord, ApiError, dateTime, ghs, intlLocale, placeName, sellerName, type PublicTrace, type TraceEvent } from '../api';
import { POLL } from '../poll';
import { CropMark, cropAccent, Glyph, RouteSpine } from '../components/engrave';
import { ListRow, ListSection, ListValueRow, RowIcon } from '../components/list';
import { btnLargeCls, Card, EmptyState, GradeBadge, gradeWord, LoadGate, PageHeader, pushNav, StateBadge } from '../components/ui';
import { useT, type UiLanguage } from '../lib/i18n';

type T = UiLanguage['t'];

// Tones: done = a step that happened (green circle, white check); refused =
// refusals and failures (red circle, cross); quiet = the clerical entries
// (gray dot). The mark is decoration only: the words beside it always say
// what happened.
type Tone = 'done' | 'refused' | 'quiet';
const EVENT_TONE: Record<string, Tone> = {
  LOT_REGISTERED: 'done',
  LOT_UPDATED: 'quiet',
  LOT_WITHDRAWN: 'quiet',
  LOT_SOLD: 'quiet',
  LOT_EXPIRED: 'quiet',
  MATCHED: 'done',
  CONTRACT_OFFERED: 'done',
  CONTRACT_ACCEPTED: 'done',
  CONTRACT_DECLINED: 'quiet',
  OFFER_EXPIRED: 'quiet',
  FUNDING_FAILED: 'refused',
  FUNDS_HELD: 'done',
  PICKUP_CONFIRMED: 'done',
  PHOTO_ADDED: 'quiet',
  GRADED: 'done',
  DISPUTE_OPENED: 'refused',
  DISPUTE_RESOLVED: 'done',
  INSPECTION_REQUESTED: 'quiet',
  INSPECTED: 'done',
  PAYMENT_RELEASED: 'done',
  REFUNDED: 'refused',
  CANCELLED: 'refused',
  SETTLED: 'done',
  TRANSPORT_SUGGESTED: 'done',
  TRANSPORT_REQUESTED: 'done',
  DRIVER_ASSIGNED: 'done',
  TRANSPORT_FUNDED: 'done',
  DRIVER_RELEASED: 'refused',
  IN_TRANSIT: 'done',
  TRANSPORT_DELIVERED: 'done',
  DRIVER_PAID: 'done',
  TRANSPORT_CANCELLED: 'refused',
  VOICE_CALL: 'quiet',
};

/**
 * A late extra payment that arrived after the order closed (REFUNDED with
 * reason 'hold_after_close'): F2M owes it back to the buyer. It is a ledger
 * credit, not money on anyone's phone, so it is never called "returned".
 */
const isLateOwed = (e: Pick<TraceEvent, 'type' | 'payload'>): boolean => e.type === 'REFUNDED' && e.payload?.reason === 'hold_after_close';

/** "no_available_driver" / "vehicleClassCode" → "no available driver" / "vehicle class code". */
const words = (raw: string): string =>
  raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase()
    .trim();
const sentence = (raw: string): string => {
  const w = words(raw);
  return w ? w[0]!.toUpperCase() + w.slice(1) : w;
};

/** What happened, in plain words. A switch so every key stays a static string for i18n:extract. */
function eventLabel(e: Pick<TraceEvent, 'type' | 'payload'>, t: T): string {
  if (isLateOwed(e)) return t('web.trace.ev.lateOwed', 'A late payment is owed back to the buyer');
  const type = e.type;
  if (type === 'DRIVER_RELEASED') {
    return e.payload?.reason === 'no_show'
      ? t('web.trace.ev.driverNoShow', 'Driver did not come: looking for another')
      : t('web.trace.ev.driverDropped', 'Driver could not make it: looking for another');
  }
  switch (type) {
    case 'LOT_REGISTERED': return t('web.trace.ev.listed', 'Listed for sale');
    case 'LOT_UPDATED': return t('web.trace.ev.updated', 'Listing changed');
    case 'LOT_WITHDRAWN': return t('web.trace.ev.withdrawn', 'Farmer took the listing down');
    case 'LOT_SOLD': return t('web.trace.ev.soldElsewhere', 'Farmer sold it elsewhere');
    case 'LOT_EXPIRED': return t('web.trace.ev.listingExpired', 'Listing ran out of time');
    case 'MATCHED': return t('web.trace.ev.matched', 'Matched to a buyer’s order');
    case 'CONTRACT_OFFERED': return t('web.trace.ev.offered', 'Offer sent to the farmer');
    case 'CONTRACT_ACCEPTED': return t('web.trace.ev.accepted', 'Farmer accepted the offer');
    case 'CONTRACT_DECLINED': return t('web.trace.ev.declined', 'Farmer said no to the offer');
    case 'OFFER_EXPIRED': return t('web.trace.ev.offerExpired', 'Offer ran out of time');
    case 'FUNDING_FAILED': return t('web.trace.ev.fundingFailed', 'Buyer’s payment did not go through');
    case 'FUNDS_HELD': return t('web.trace.ev.fundsHeld', 'Buyer’s payment held for the farmer');
    case 'PICKUP_CONFIRMED': return t('web.trace.ev.collected', 'Pickup confirmed');
    case 'PHOTO_ADDED': return t('web.trace.ev.photo', 'Photo added');
    case 'GRADED':
      // The stand-in's band comes from the photo bytes, not from looking: it is never "checked".
      if (e.payload?.provider === 'mock') return t('web.common.standinGrade', 'Stand-in grade · not read from the photo');
      return e.payload?.provider === 'inspector' ? t('web.trace.ev.gradedInspector', 'Grade given by the inspector') : t('web.trace.ev.graded', 'Quality checked');
    case 'INSPECTION_REQUESTED': return t('web.trace.ev.inspectionAsked', 'Independent inspection asked for');
    case 'INSPECTED': return t('web.trace.ev.inspected', 'Checked by an independent inspector');
    case 'DISPUTE_OPENED': return t('web.trace.ev.disputed', 'Farmer questioned the grade');
    case 'DISPUTE_RESOLVED': return t('web.trace.ev.disputeResolved', 'Grade checked again');
    case 'PAYMENT_RELEASED': return t('web.trace.ev.paid', 'Payment sent to the farmer');
    case 'REFUNDED': return t('web.trace.ev.refundDue', 'Refund to the buyer');
    case 'CANCELLED': return t('web.trace.ev.cancelled', 'Cancelled');
    case 'SETTLED': return t('web.trace.ev.settled', 'Complete: farmer paid');
    case 'TRANSPORT_SUGGESTED': return t('web.trace.ev.driverAsked', 'Farmer asked for a driver');
    case 'TRANSPORT_REQUESTED': return t('web.trace.ev.driverRequested', 'Driver requested');
    case 'DRIVER_ASSIGNED': return t('web.trace.ev.driverAssigned', 'Driver assigned');
    case 'TRANSPORT_FUNDED': return t('web.trace.ev.feeHeld', 'Driver’s fee held until delivery');
    case 'IN_TRANSIT': return t('web.trace.ev.onTheWay', 'Driver collected the goods');
    case 'TRANSPORT_DELIVERED': return t('web.trace.ev.delivered', 'Delivered: buyer confirmed');
    case 'DRIVER_PAID': return t('web.trace.ev.driverPaid', 'Driver paid');
    case 'TRANSPORT_CANCELLED': return t('web.trace.ev.transportCancelled', 'Transport cancelled');
    case 'VOICE_CALL': return t('web.trace.ev.call', 'Phone call');
    default: return sentence(type);
  }
}

function actorLabel(actor: string, t: T): string {
  if (actor === 'farmer') return t('web.trace.actor.farmer', 'Farmer');
  if (actor === 'buyer') return t('web.trace.actor.buyer', 'Buyer');
  if (actor === 'system') return t('web.trace.actor.system', 'F2M');
  if (actor === 'inspector') return t('web.trace.actor.inspector', 'Inspector');
  return sentence(actor);
}

const gradeText = (g: string, t: T): string =>
  g === 'REJECT' ? t('web.trace.p.rejected', 'rejected') : t('web.trace.p.grade', 'grade {g}', { g });

/**
 * The event's details in plain words. Ids, file sizes and internal codes stay
 * off the screen; anything not listed here reads as "name: value" in words.
 */
function detailParts(payload: Record<string, unknown>, t: T, lateOwed = false, gradeDeclared = true): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(payload)) {
    if (v === null || v === undefined || typeof v === 'object') continue;
    if (/Id$/.test(k) || ['bytes', 'provider', 'stage', 'commodity', 'unit', 'unitQty', 'units', 'lotCode'].includes(k)) continue;
    if (lateOwed && (k === 'reason' || k === 'transportFee')) continue;
    const n = typeof v === 'number' ? v : Number(v);
    const s = String(v);
    switch (k) {
      case 'quantityKg': out.push(t('web.trace.p.kg', '{kg} kg', { kg: n })); break;
      case 'allocatedKg': out.push(t('web.trace.p.allocated', '{kg} kg for this order', { kg: n })); break;
      case 'remainingKg': out.push(t('web.trace.p.remaining', '{kg} kg left', { kg: n })); break;
      case 'withdrawnKg': out.push(t('web.trace.p.withdrawn', '{kg} kg taken off the market', { kg: n })); break;
      case 'soldElsewhereKg': out.push(t('web.trace.p.soldElsewhere', '{kg} kg sold elsewhere', { kg: n })); break;
      case 'declaredBand':
        // A short voice listing stores a placeholder band; the farmer gave no grade.
        out.push(gradeDeclared ? t('web.trace.p.declared', 'farmer said grade {g}', { g: s }) : t('web.trace.p.noGrade', 'no grade given yet'));
        break;
      case 'gradeBand':
      case 'finalGrade': out.push(gradeText(s, t)); break;
      case 'confidence':
        if (payload.provider === 'mock') break; // a stand-in is not sure of anything
        if (Number.isFinite(n)) out.push(t('web.trace.p.confidence', '{pct}% sure', { pct: Math.round(n * 100) }));
        break;
      case 'attempt': out.push(t('web.trace.p.attempt', 'check {n}', { n: s })); break;
      case 'topReason': out.push(s); break;
      case 'measuredKg': out.push(t('web.trace.p.weighed', 'weighed {kg} kg', { kg: n })); break;
      case 'distanceKm': out.push(t('web.trace.p.km', '{km} km', { km: n })); break;
      case 'vehicleClassCode': out.push(words(s)); break;
      case 'jobCode': out.push(s); break; // a reference: its capitals stay
      case 'amount':
      case 'finalAmount': if (Number.isFinite(n)) out.push(ghs(n)); break;
      case 'refunded':
        if (Number.isFinite(n))
          out.push(
            lateOwed
              ? t('web.trace.p.owed', '{amount} owed back to the buyer', { amount: ghs(n) })
              : t('web.trace.p.refundDue', '{amount} refund to the buyer', { amount: ghs(n) }),
          );
        break;
      default: out.push(`${words(k)}: ${words(s)}`);
    }
  }
  return out;
}

/** The six-station route, shared by the portal and public trace pages. */
export function SpineStepper({ events }: { events: TraceEvent[] }) {
  return <RouteSpine eventTypes={events.map((e) => e.type)} />;
}

/** The mark that leads a timeline entry (22px): decoration; the words carry the meaning. */
function StepMark({ tone }: { tone: Tone }) {
  if (tone === 'done')
    return (
      <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-[var(--tint-fill)] text-[var(--on-tint)]">
        <Glyph name="check" strokeWidth={2.75} className="h-3 w-3" />
      </span>
    );
  if (tone === 'refused')
    return (
      <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-[var(--red)] text-[var(--on-hue)]">
        <Glyph name="cross" strokeWidth={2.75} className="h-2.5 w-2.5" />
      </span>
    );
  return (
    <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-[var(--fill-strong)]">
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--label-secondary-strong)]" />
    </span>
  );
}

/**
 * The append-only entry list, shared by the portal and public trace pages.
 * A Timeline: each entry a 22px mark on a 2px rail, the step in Headline, the
 * entry number, who and when in Footnote, the details in Subhead. It sits
 * inside a white group; the caller gives the padding.
 * gradeDeclared=false (the lot's qualityDeclared is false) hides the placeholder
 * band the server writes for a listing made without a grade.
 */
export function TraceEventLog({ events, gradeDeclared = true }: { events: TraceEvent[]; gradeDeclared?: boolean }) {
  const { t, code } = useT();
  if (events.length === 0) {
    return (
      <EmptyState
        compact
        icon={<Glyph name="route" />}
        title={t('web.trace.emptyTitle', 'Nothing written down yet')}
        body={t('web.trace.emptyBody', 'Each step is added here the moment it happens.')}
      />
    );
  }
  return (
    <ol>
      {events.map((e, i) => {
        const late = isLateOwed(e);
        const tone: Tone = late ? 'quiet' : (EVENT_TONE[e.type] ?? 'quiet');
        // The label already says why a driver left.
        const payload = e.type === 'DRIVER_RELEASED' && e.payload ? { ...e.payload, reason: null } : e.payload;
        const details = payload ? detailParts(payload, t, late, gradeDeclared) : [];
        const last = i === events.length - 1;
        return (
          <li key={e.id} className="relative flex gap-3 pb-4 last:pb-0">
            {/* The rail between marks. */}
            {!last && <span aria-hidden="true" className="absolute bottom-0 left-[10px] top-[26px] w-0.5 rounded-full bg-[var(--fill-strong)]" />}
            <span aria-hidden="true" className="relative mt-px shrink-0">
              <StepMark tone={tone} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-headline text-[var(--label)]">{eventLabel(e, t)}</p>
              <p className="text-footnote text-[var(--label-secondary)]">
                <span className="serial font-normal">{t('web.trace.entryNo', 'Entry {n}', { n: e.seq })}</span> · {actorLabel(e.actorType, t)} ·{' '}
                <span className="serial font-normal">{dateTime(e.createdAt, code)}</span>
              </p>
              {details.length > 0 && <p className="mt-0.5 max-w-2xl text-subhead text-[var(--label)]">{details.join(' · ')}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function TracePage() {
  const { t, tn, code } = useT();
  const { id } = useParams<{ id: string }>();
  const priv = useQuery({
    queryKey: ['trace', id],
    queryFn: () => api<{ events: TraceEvent[] }>(`/api/lots/${id}/trace`),
    refetchInterval: POLL.active,
  });
  // The lot itself (crop, farmer, place, grade, status) comes from its public record,
  // which is also the whole history for a lot this buyer has no deal on yet.
  const pub = useQuery({
    queryKey: ['public-trace', id],
    queryFn: () => api<PublicTrace>(`/api/public/trace/${id}`),
    // Once the private history is in, this only feeds the header, so it can poll slowly.
    refetchInterval: priv.data ? POLL.slow : POLL.active,
  });
  const forbidden = priv.error instanceof ApiError && priv.error.status === 403;
  const events = priv.data?.events ?? (forbidden ? pub.data?.events : undefined);

  const title = t('web.trace.pageTitle', 'Lot history');
  const came = useLocation().state as { fromListing?: boolean; from?: string } | null;
  const back = came?.fromListing
    ? { to: `/lots/${id}`, label: t('web.tab.lot', 'Listing'), state: { from: came.from } }
    : { to: '/market', label: t('web.market.title', 'Marketplace') };
  const subtitle = t('web.trace.subtitle', 'Every step from farm to buyer, written down as it happened. No one can change or delete an entry.');

  if (!events) {
    const q = forbidden ? pub : priv;
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={title} back={back} />
        <LoadGate
          isError={q.isError}
          error={q.error}
          retrying={q.isFetching}
          onRetry={() => void q.refetch()}
          label={t('web.trace.loadLabel', 'this lot’s history')}
        />
      </div>
    );
  }
  const n = events.length;
  const lot = (pub.data?.lot ?? null) as (PublicTrace['lot'] & { qualityDeclared?: boolean }) | null;
  const farmer = pub.data?.farmer ?? null;
  const listed = lot ? lot.status === 'registered' || lot.status === 'matched' : false;
  const accent = cropAccent(lot?.commodityCode ?? '');
  const place = lot ? (placeName(farmer?.district ?? null) ?? farmer?.regionName ?? lot.regionName) : null;

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader title={title} back={back} summary={subtitle} />

      {lot && (
        <ListSection>
          <ListRow
            record
            leading={
              <RowIcon wash={accent.wash} ink={accent.ink}>
                <CropMark code={lot.commodityCode} />
              </RowIcon>
            }
            title={t('web.trace.lotTitle', '{kg} kg {crop}', { kg: lot.quantityKg.toLocaleString(intlLocale(code)), crop: cropWord(lot.commodityName, code) })}
            subtitle={t('web.trace.fromWhere', 'From {farmer}, {place}', { farmer: sellerName(farmer?.name ?? null, t), place: place ?? '' })}
            trailing={<StateBadge state={lot.status} />}
          />
          <ListValueRow
            label={t('web.trace.rowGrade', 'Grade the farmer gave')}
            value={
              lot.qualityDeclared === false ? (
                t('web.market.notGraded', 'Not yet graded')
              ) : (
                <span className="inline-flex items-center gap-2">
                  <span aria-hidden="true">
                    <GradeBadge grade={lot.declaredBand} />
                  </span>
                  {gradeWord(lot.declaredBand, t)}
                </span>
              )
            }
          />
          <ListValueRow label={t('web.trace.rowLot', 'Lot')} value={<span className="serial font-normal">{lot.lotCode}</span>} />
          <ListRow
            to={`/t/${encodeURIComponent(lot.id)}`}
            title={<span className="text-[var(--tint)]">{t('web.trace.publicPage', 'Open the public page for this lot')}</span>}
          />
        </ListSection>
      )}

      {listed && lot && (
        <div className="mb-8">
          <Link to={`/market?bid=${encodeURIComponent(lot.id)}`} viewTransition onClick={pushNav} className={btnLargeCls}>
            {t('web.trace.makeOffer', 'Make an offer')}
          </Link>
        </div>
      )}

      {forbidden && (
        <p className="mb-8 flex items-start gap-2.5 rounded-notice bg-[var(--fill)] px-4 py-3 text-subhead text-[var(--label)]">
          <Glyph name="lock" className="mt-0.5 h-4 w-4 shrink-0 text-[var(--label-secondary-strong)]" />
          {t('web.trace.publicOnly', 'This is the public record of this lot. The full record opens once you have a deal on it.')}
        </p>
      )}

      <Card title={`${t('web.trace.progressTitle', 'Progress')} — ${t('web.trace.progressSub', 'from listing to payment')}`}>
        <SpineStepper events={events} />
      </Card>

      <Card title={`${t('web.trace.stepsTitle', 'Every step')} — ${tn('web.trace.entries', n, { one: '{count} entry', other: '{count} entries' })}`}>
        <TraceEventLog events={events} gradeDeclared={lot?.qualityDeclared !== false} />
      </Card>
    </div>
  );
}
