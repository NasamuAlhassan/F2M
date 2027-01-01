import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, useParams } from 'react-router-dom';
import { api, cropWord, dateTime, ghs, intlLocale, sellerName, type AvailableDriver, type ContractDetail, type JobView, type TransportQuoteView } from '../api';
import { POLL } from '../poll';
import { CancelSearch } from '../components/CancelSearch';
import { Glyph, VehicleMark } from '../components/engrave';
import { ListCell, ListRow, ListSection, ListValueRow, PageHeader } from '../components/list';
import { PayInstructions } from '../components/PayInstructions';
import { PhotoCredits } from '../components/PhotoCredit';
import { usePublicConfig } from '../components/publicConfig';
import { SamplePhotoButton } from '../components/SamplePhotos';
import { RatingLine } from '../components/Ratings';
import { VerificationBadge } from '../components/VerificationBadge';
import { MoneyState, type MoneyStateKind } from '../components/MoneyState';
import { QrTile, useQrDataUrl } from '../components/QrImage';
import { ConfirmSheet } from '../components/Sheets';
import {
  btnGhostCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  Card,
  EmptyState,
  errorText,
  ErrorStamp,
  GradeBadge,
  gradeNote,
  gradeWord,
  LoadGate,
  pillCls,
  popNav,
  Skeleton,
  Spinner,
  StateBadge,
  stateLabel,
  tableCls,
  TableScroll,
  tdCls,
  thCls,
  toast,
} from '../components/ui';
import { gradingGrader, photosReadCount } from '../lib/grader';
import { haptic } from '../lib/haptics';
import { useT, type Translate } from '../lib/i18n';
import { formatMsisdn, maskMsisdn } from '../lib/phone';
import { deadline, useNowClock } from '../lib/time';

/*
 * The full record of one purchase (D-060): a PageHeader, then one --measure
 * column of a status card, the deal, the money, the progress timeline, the
 * payouts, the quality check, transport, photos, payments and the QR record.
 * One filled button per view, in the status card: the buyer's next step
 * (collect, add a photo, grade, "I have received the goods", or go to the sale
 * to confirm receipt), with one sentence naming it. Everything else is
 * tinted, gray or plain.
 *
 * Dark-mode audit (S6): the QR tile is white on purpose (components/QrImage);
 * the printed label is black on white on purpose; GradeBadge fills are fixed.
 * Nothing else here is a literal colour.
 */

type T = Translate;

type Payment = ContractDetail['payments'][number];

const DONE_STATES = ['SETTLED', 'CANCELLED_REFUNDED', 'CANCELLED', 'DECLINED', 'EXPIRED'];
/** The states with a transport card (and a transport job worth asking about). */
const TRANSPORT_STATES = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DISPUTED', 'DELIVERED', 'SETTLED'];

/** The buyer's own next move on this page, if any: the status card holds its one filled button. */
type BuyerStep = 'pickup' | 'photo' | 'grade' | 'deliver' | 'receipt';

/** UPPER_EAST → "Upper East": region codes never reach the screen raw. */
const regionLabel = (code: string): string =>
  code
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');

/** Ledger account ids ("escrow:contract:…") in words; the raw id stays in the tooltip for audits. */
function accountLabel(account: string, t: T): string {
  if (account === 'external:momo') return t('web.contract.acctMomo', 'Mobile money');
  if (account.startsWith('escrow:contract:')) return t('web.contract.acctEscrow', 'Held for this deal');
  if (account.startsWith('escrow:job:')) return t('web.contract.acctEscrowJob', 'Held for the driver');
  if (account.startsWith('farmer:') && account.endsWith(':payable')) return t('web.contract.acctFarmer', 'Owed to the farmer');
  if (account.startsWith('driver:') && account.endsWith(':payable')) return t('web.contract.acctDriver', 'Owed to the driver');
  if (account.startsWith('fee:contract:')) return t('web.contract.acctFeeHeld', 'F2M fee, held');
  if (account === 'f2m:revenue:fees') return t('web.contract.acctFeeEarned', 'F2M fee');
  if (account.startsWith('buyer:') && account.endsWith(':refunds')) return t('web.contract.acctRefund', 'Returned to you');
  return account;
}

/**
 * The network a payout went over, only when the record names a real one. The
 * practice provider is never dressed up as a brand.
 */
const NETWORKS: Record<string, string> = {
  mtn: 'MTN MoMo',
  mtn_momo: 'MTN MoMo',
  telecel: 'Telecel Cash',
  telecel_cash: 'Telecel Cash',
  vodafone: 'Telecel Cash',
  airteltigo: 'AT Money',
  at_money: 'AT Money',
};
function networkLabel(p: Payment, t: T): string {
  if (p.provider === 'mock') return t('web.contract.practice', 'Practice payment (no real money)');
  const key = (p.network ?? p.provider ?? '').toLowerCase();
  return NETWORKS[key] ?? t('web.contract.mobileMoney', 'Mobile money');
}

/** Copy to the clipboard; falls back to a hidden textarea where the Clipboard API is missing (plain http). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the old way
  }
  const active = document.activeElement as HTMLElement | null;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  } finally {
    active?.focus();
  }
}

/**
 * The farmer's share of this sale's money, the way packages/core counts it:
 * paid (landed), on its way (pending), what is left of the hold, and what went
 * back to the buyer once the sale closed (settle: hold − landed; refundHold:
 * hold − landed − pending, so an advance the farmer kept is never counted twice).
 */
interface MoneyFacts {
  farmerPayouts: Payment[];
  paid: number;
  onTheWay: number;
  /** What is still in the hold for this sale (driver fees are held apart). */
  inHold: number;
  /** What came back to the buyer; null while the sale is open. */
  refund: number | null;
  /** Manual rail only: money booked back to the buyer that nobody has sent yet. */
  owedBack: number;
}
function moneyFacts(data: ContractDetail): MoneyFacts {
  const { contract, settlement } = data;
  const farmerPayouts = data.payments.filter((p) => p.direction === 'disbursement' && p.jobId === null);
  const sum = (status: string) => farmerPayouts.filter((p) => p.status === status).reduce((s, p) => s + p.amount, 0);
  const paid = settlement?.paidToFarmer ?? sum('successful');
  const onTheWay = settlement?.onTheWay ?? sum('pending');
  // A cancelled sale returns F2M's fee too; a settled one has earned it.
  const feeBack = contract.state === 'CANCELLED_REFUNDED' ? (settlement?.platformFee ?? 0) : 0;
  const refund =
    contract.state === 'SETTLED' || contract.state === 'CANCELLED_REFUNDED' ? Math.max(0, contract.holdAmount - paid - onTheWay) + feeBack : null;
  const manual = data.payments.some((p) => p.provider === 'manual' && p.direction === 'collection');
  const owedBack = manual
    ? Math.max(0, data.ledger.filter((e) => e.account.startsWith('buyer:') && e.account.endsWith(':refunds')).reduce((s, e) => s + e.credit - e.debit, 0))
    : 0;
  return { farmerPayouts, paid, onTheWay, inHold: Math.max(0, contract.holdAmount - paid - onTheWay), refund, owedBack };
}

interface MoneyLine {
  key: string;
  state: MoneyStateKind;
  amount: number | null;
  label?: string;
  note?: string;
}

/**
 * Where the buyer's money is now, one line per place it sits. The advance paid
 * at grading is shown as paid, never still held, and a closed sale names what
 * went to the farmer and what came back.
 */
function railMoney(data: ContractDetail, f: MoneyFacts, farmerName: string, t: T): MoneyLine[] {
  const { contract } = data;
  const name = { name: farmerName };
  const paidLine = (label: string): MoneyLine[] => (f.paid > 0 ? [{ key: 'paid', state: 'paid', amount: f.paid, label }] : []);
  // "Returned" only once it has been: until then the buyer is still owed it.
  const back: Pick<MoneyLine, 'state' | 'label'> =
    f.owedBack > 0
      ? { state: 'held', label: t('web.contract.moneyOwedYou', 'Owed back to you') }
      : { state: 'refunded', label: t('web.contract.moneyReturned', 'Returned to you') };
  const movingLine: MoneyLine[] =
    f.onTheWay > 0 ? [{ key: 'moving', state: 'moving', amount: f.onTheWay, label: t('web.contract.moneyOnWayTo', 'On its way to {name}', name) }] : [];
  switch (contract.state) {
    case 'SETTLED':
      return [
        { key: 'paid', state: 'paid', amount: f.paid, label: t('web.contract.moneyPaidTo', 'Paid to {name}', name) },
        ...(f.refund ? [{ key: 'refund', amount: f.refund, ...back }] : []),
      ];
    case 'CANCELLED_REFUNDED':
      return [
        { key: 'refund', amount: f.refund ?? contract.holdAmount, ...back },
        ...paidLine(t('web.contract.moneyAdvanceKept', 'Advance kept by {name}', name)),
        ...movingLine,
      ];
    case 'CANCELLED':
    case 'DECLINED':
    case 'EXPIRED':
      return [{ key: 'none', state: 'cancelled', amount: contract.holdAmount }];
    case 'OFFERED':
    case 'ACCEPTED':
      return [{ key: 'none', state: 'moving', amount: contract.holdAmount, label: t('web.contract.moneyNotHeld', 'Not held yet') }];
    case 'FUNDING_FAILED':
      return [{ key: 'none', state: 'cancelled', amount: contract.holdAmount, label: t('web.contract.moneyNotTaken', 'Not taken') }];
    case 'RECEIVED':
      return [
        { key: 'out', state: 'moving', amount: f.inHold + f.onTheWay, label: t('web.contract.moneyPayingOut', 'Being paid out') },
        ...paidLine(t('web.contract.moneyPaidTo', 'Paid to {name}', name)),
      ];
    default:
      return [
        {
          key: 'held',
          state: 'held',
          amount: f.inHold,
          label:
            contract.state === 'CLAIMED'
              ? t('web.contract.moneyHeldReview', 'Held while F2M reviews')
              : t('web.contract.moneyHeld', 'Held until you confirm'),
          note: contract.state === 'CLAIMED' ? undefined : t('web.contract.heldNote', 'Released to {name} when you confirm the goods arrived.', name),
        },
        ...movingLine,
        ...paidLine(t('web.contract.moneyAdvancePaid', 'Advance paid to {name}', name)),
      ];
  }
}

/** One payment row's money state: a hold taken, a payout landed, or one still on its way. */
function paymentMoney(p: Payment, contractState: string, t: T): { state: MoneyStateKind; label?: string } {
  if (p.direction === 'collection') {
    if (p.status === 'successful')
      return DONE_STATES.includes(contractState)
        ? { state: 'paid', label: t('web.contract.moneyTaken', 'Taken from you') }
        : { state: 'held', label: t('web.contract.moneyTakenHeld', 'Taken and held') };
    if (p.status === 'failed') return { state: 'cancelled', label: t('web.contract.moneyNotTaken', 'Not taken') };
    return { state: 'moving', label: t('web.contract.moneyBeingTaken', 'Being taken') };
  }
  if (p.status === 'successful') return { state: 'paid' };
  if (p.status === 'failed') return { state: 'cancelled', label: t('web.contract.moneyFailed', 'Did not go through') };
  return { state: 'moving' };
}

/** A payout's reference in full, selectable, with a Copy button. */
function ReferenceLine({ value }: { value: string }) {
  const { t } = useT();
  return (
    <div className="mt-2 flex items-center gap-3">
      <p className="min-w-0 flex-1">
        <span className="block text-footnote font-semibold text-[var(--label-secondary)]">{t('web.contract.recRef', 'Reference')}</span>
        <span className="serial block select-all break-all text-footnote font-normal text-[var(--label)]">{value}</span>
      </p>
      <button
        type="button"
        className={`${pillCls} flex-shrink-0`}
        aria-label={t('web.contract.copyRefLabel', 'Copy reference {ref}', { ref: value })}
        onClick={() =>
          void copyText(value).then((ok) =>
            ok
              ? toast(t('web.contract.refCopied', 'Reference copied'))
              : toast(t('web.contract.refCopyFailed', 'This page cannot copy for you. Select the reference and copy it.'), 'error'),
          )
        }
      >
        {t('web.contract.copyRef', 'Copy')}
      </button>
    </div>
  );
}

/* ── Hues: the status card's icon tile and the timeline's current step ── */

type Hue = 'orange' | 'blue' | 'indigo' | 'green' | 'red' | 'gray';
const HUE_OF: Record<string, Hue> = {
  OFFERED: 'orange',
  ACCEPTED: 'blue',
  FUNDING_FAILED: 'red',
  FUNDS_HELD: 'orange',
  PICKUP_CONFIRMED: 'indigo',
  GRADED: 'indigo',
  DELIVERED: 'green',
  CLAIMED: 'red',
  DISPUTED: 'red',
  RECEIVED: 'green',
  SETTLED: 'green',
  CANCELLED: 'red',
  CANCELLED_REFUNDED: 'gray',
  DECLINED: 'gray',
  EXPIRED: 'gray',
};
// Each hue's ink on its own wash (4.94 to 5.49); gray is --label-secondary-strong on --fill.
const HUE: Record<Hue, { wash: string; ink: string }> = {
  orange: { wash: 'var(--orange-wash)', ink: 'var(--orange)' },
  blue: { wash: 'var(--blue-wash)', ink: 'var(--blue)' },
  indigo: { wash: 'var(--indigo-wash)', ink: 'var(--indigo)' },
  green: { wash: 'var(--green-wash)', ink: 'var(--green)' },
  red: { wash: 'var(--red-wash)', ink: 'var(--red)' },
  gray: { wash: 'var(--fill)', ink: 'var(--label-secondary-strong)' },
};
const GLYPH_OF: Record<string, string> = {
  OFFERED: 'clock',
  ACCEPTED: 'clock',
  FUNDING_FAILED: 'cross',
  FUNDS_HELD: 'lock',
  PICKUP_CONFIRMED: 'route',
  GRADED: 'route',
  DELIVERED: 'basket',
  CLAIMED: 'scale',
  DISPUTED: 'scale',
  RECEIVED: 'check',
  SETTLED: 'check',
  CANCELLED: 'cross',
  CANCELLED_REFUNDED: 'return',
  DECLINED: 'cross',
  EXPIRED: 'clock',
};

/** One sentence: where the sale and the buyer's money stand. */
function flowSentence(data: ContractDetail, farmerName: string, t: T): string {
  const { contract } = data;
  const closed = DONE_STATES.includes(contract.state);
  if (contract.state === 'SETTLED') return t('web.contract.flowSubSettled', 'everyone is paid and the sale is closed');
  if (contract.state === 'CANCELLED_REFUNDED')
    return moneyFacts(data).owedBack > 0
      ? t('web.contract.flowSubOwed', 'cancelled, and your money is still to be sent back')
      : t('web.contract.flowSubRefunded', 'cancelled, and your money was returned');
  if (closed) return t('web.contract.flowSubClosed', 'closed before any money was held');
  if (contract.state === 'RECEIVED')
    return t('web.contract.flowSubPaying', 'you confirmed the goods, and {name} is being paid', { name: farmerName });
  if (['OFFERED', 'ACCEPTED', 'FUNDING_FAILED'].includes(contract.state))
    return t('web.contract.flowSubFunding', 'your money is held once your payment goes through');
  return t('web.contract.flowSubHeld', 'your money is held until you confirm the goods arrived');
}

/** "your money is held…" → "Your money is held…." for a sentence on its own. */
const asSentence = (s: string): string => {
  const head = s.charAt(0).toUpperCase() + s.slice(1);
  return /[.!?]$/.test(head) ? head : `${head}.`;
};

/** What a sale that ended without settling did with the money; null otherwise. */
function endedNote(data: ContractDetail, f: MoneyFacts, farmerName: string, t: T, code: string): string | null {
  const { contract } = data;
  if (!DONE_STATES.includes(contract.state) || contract.state === 'SETTLED') return null;
  if (contract.state === 'CANCELLED_REFUNDED')
    return [
      f.owedBack > 0
        ? t('web.contract.endedOwed', 'This sale was cancelled. F2M owes you {amount} and will send it to your mobile money.', {
            amount: ghs(f.refund ?? contract.holdAmount, code),
          })
        : t('web.contract.endedRefunded', 'This sale was cancelled. {amount} came back to you.', { amount: ghs(f.refund ?? contract.holdAmount, code) }),
      f.paid > 0 ? t('web.contract.endedAdvanceKept', 'The advance of {amount} stayed with {name}.', { amount: ghs(f.paid, code), name: farmerName }) : '',
    ]
      .filter(Boolean)
      .join(' ');
  return t('web.contract.endedNoMoney', 'This sale closed before any money was held. Nothing was taken from you.');
}

/**
 * The escrow lifecycle as a timeline (D-060 Timeline): a done step is a 22px
 * tint circle with a white check, the current one a ring in the sale's hue
 * with a halo, a step ahead a --label-tertiary ring (decorative: the words
 * carry the meaning). The rail is tint between done steps, --fill-strong ahead.
 */
function ProgressCard({ data }: { data: ContractDetail }) {
  const { t, code } = useT();
  const { contract } = data;
  const closed = DONE_STATES.includes(contract.state);
  // A sale that ended without settling has no next step: nothing glows.
  const ended = closed && contract.state !== 'SETTLED';
  const claim = [...(data.claims ?? [])].sort((a, b) => a.createdAt - b.createdAt)[0];
  const landed = moneyFacts(data).farmerPayouts.filter((p) => p.status === 'successful');
  const lastLanded = landed.length ? landed.reduce((a, b) => (b.createdAt > a.createdAt ? b : a)) : null;

  // Each step has a past sublabel (it happened, but the record has no time
  // for it) and a forward one (still to come): the ring ahead is decorative,
  // so the words alone must say the step has not happened.
  const steps: Array<{ key: string; label: string; sublabel: string; ahead: string; at: number | null }> = [
    {
      key: 'accepted',
      label: t('web.contract.stepAccepted', 'Accepted'),
      sublabel: t('web.contract.stepAcceptedSub', 'farmer said yes'),
      ahead: t('web.contract.stepAcceptedAhead', 'the farmer says yes'),
      at: contract.acceptedAt,
    },
    {
      key: 'held',
      label: t('web.contract.stepHeld', 'Money held'),
      sublabel: t('web.contract.stepHeldSub', 'your payment is safe'),
      ahead: t('web.contract.stepHeldAhead', 'your payment is held safely'),
      at: contract.fundedAt,
    },
    {
      key: 'collected',
      label: t('web.contract.stepCollected', 'Collected'),
      sublabel: t('web.contract.stepCollectedSub', 'goods picked up'),
      ahead: t('web.contract.stepCollectedAhead', 'the goods are picked up'),
      at: contract.pickupConfirmedAt,
    },
    {
      key: 'graded',
      label: t('web.contract.stepGraded', 'Graded'),
      sublabel: contract.finalGrade
        ? t('web.contract.stepGradedSubDone', 'grade {g}', { g: contract.finalGrade })
        : t('web.contract.stepGradedSub', 'quality checked'),
      ahead: t('web.contract.stepGradedAhead', 'the quality is checked'),
      at: contract.gradedAt,
    },
    ...(claim
      ? [
          {
            key: 'claimed',
            label: stateLabel('CLAIMED', t),
            sublabel: t('web.contract.stepClaimedSub', 'F2M reviews it'),
            ahead: t('web.contract.stepClaimedSub', 'F2M reviews it'),
            at: claim.createdAt,
          },
        ]
      : []),
    {
      key: 'received',
      label: stateLabel('RECEIVED', t),
      sublabel: t('web.contract.stepReceivedSub', 'you confirmed it arrived'),
      ahead: t('web.contract.stepReceivedAhead', 'you confirm it arrived'),
      at: contract.receivedAt ?? data.settlement?.receivedAt ?? null,
    },
    {
      key: 'paid',
      label: t('web.contract.stepPaid', 'Farmer paid'),
      sublabel: t('web.contract.stepPaidSub', 'money sent'),
      ahead: t('web.contract.stepPaidAhead', 'the money is sent'),
      at: contract.settledAt ? (lastLanded?.createdAt ?? contract.settledAt) : null,
    },
    {
      key: 'done',
      label: t('web.contract.stepDone', 'Done'),
      sublabel: t('web.contract.stepDoneSub', 'all accounts closed'),
      ahead: t('web.contract.stepDoneAhead', 'all accounts close'),
      at: contract.settledAt,
    },
  ];
  // A step counts as passed when it has a time, or when a later one does
  // (an older sale closed without a receipt step). The rail stops at the
  // first one not passed.
  const passed = steps.map((_, i) => steps.slice(i).some((s) => s.at !== null));
  const firstOpen = passed.indexOf(false);
  const activeIdx = ended ? -1 : firstOpen;
  const hue = HUE[HUE_OF[contract.state] ?? 'orange'];

  return (
    <Card title={t('web.contract.flowTitle', 'Progress')}>
      <ol>
        {steps.map((step, i) => {
          const done = passed[i]!;
          const active = i === activeIdx;
          const nextDone = passed[i + 1] ?? false;
          const last = i === steps.length - 1;
          return (
            <li key={step.key} aria-current={active ? 'step' : undefined} className="relative flex gap-3 pb-5 last:pb-0">
              {!last && (
                <span
                  aria-hidden="true"
                  className={`absolute bottom-0 left-[10px] top-[22px] w-[2px] ${nextDone ? 'bg-[var(--tint-fill)]' : 'bg-[var(--fill-strong)]'}`}
                />
              )}
              <span
                aria-hidden="true"
                className={`relative mt-px flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full ${
                  done
                    ? 'bg-[var(--tint-fill)] text-[var(--on-tint)]'
                    : active
                      ? 'step-current border-[2.5px] border-current bg-[var(--bg-cell)]'
                      : 'border-2 border-[var(--label-tertiary)] bg-[var(--bg-cell)]'
                }`}
                style={active && !done ? { color: hue.ink } : undefined}
              >
                {done && <Glyph name="check" strokeWidth={2.5} className="h-3 w-3" />}
              </span>
              <div className="min-w-0">
                <p className={`text-headline ${done || active ? 'text-[var(--label)]' : 'text-[var(--label-secondary)]'}`}>
                  {step.label}
                  {/* A skipped step says so in sight below, so it needs no hidden suffix. */}
                  {!(ended && !done) && (
                    <span className="sr-only">
                      {done
                        ? `, ${t('web.contract.stepStateDone', 'done')}`
                        : active
                          ? `, ${t('web.contract.stepStateNow', 'next')}`
                          : `, ${t('web.contract.stepStateLater', 'still to come')}`}
                    </span>
                  )}
                </p>
                {step.at ? (
                  <p className="serial text-footnote font-normal text-[var(--label-secondary)]">{dateTime(step.at, code)}</p>
                ) : (
                  <p className="text-subhead text-[var(--label-secondary)]">
                    {asSentence(
                      done ? step.sublabel : ended ? t('web.contract.stepStateSkipped', 'did not happen') : step.ahead,
                    ).replace(/\.$/, '')}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/** The mobile money payouts to the farmer, each with its reference. */
function PayoutSection({ data, farmerName }: { data: ContractDetail; farmerName: string }) {
  const { t, tn, code } = useT();
  const { contract } = data;
  const { farmerPayouts } = moneyFacts(data);
  if (farmerPayouts.length === 0) return null;
  const allLanded = farmerPayouts.every((p) => p.status === 'successful');
  const latest = farmerPayouts.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  return (
    <ListSection header={tn('web.contract.payoutTitleN', farmerPayouts.length, { one: 'Mobile money payment', other: 'Mobile money payments' })}>
      <ListRow
        title={t('web.contract.payoutSentTo', 'Sent to {name}', { name: farmerName })}
        trailing={
          allLanded ? <StateBadge state="successful" label={t('web.contract.confirmed', 'Confirmed')} /> : <StateBadge state={latest.status} />
        }
      />
      {farmerPayouts.map((p) => {
        const m = paymentMoney(p, contract.state, t);
        return (
          <ListCell key={p.id}>
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <div className="min-w-0">
                {p.kind && (
                  <p className="text-headline text-[var(--label)]">
                    {p.kind === 'advance' ? t('web.contract.kindAdvance', 'Advance') : t('web.contract.kindBalance', 'Balance')}
                  </p>
                )}
                <p className="text-subhead text-[var(--label-secondary)]">{networkLabel(p, t)}</p>
                <p className="serial text-footnote font-normal text-[var(--label-secondary)]">
                  {p.counterpartyMsisdn ? `${maskMsisdn(p.counterpartyMsisdn)} · ` : ''}
                  {dateTime(p.createdAt, code)}
                </p>
              </div>
              <MoneyState state={m.state} amount={p.amount} label={m.label} />
            </div>
            <ReferenceLine value={p.providerRef} />
          </ListCell>
        );
      })}
    </ListSection>
  );
}

/** "broken_kernels" → "Broken kernels". */
function criterionLabel(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A plain action row in a group (Settings style): Body in --tint, the whole
 * row one button or link, a hairline under it. No hover fill: --tint on a
 * fill is under 4.5:1.
 */
const actionRowCls =
  'relative flex min-h-[var(--row-min)] w-full items-center gap-3 px-4 py-3 text-left text-body text-[var(--tint)] transition-colors duration-[var(--dur-highlight)] active:bg-[var(--highlight)] active:duration-0 focus-visible:-outline-offset-2 disabled:opacity-40 after:pointer-events-none after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden';

/** A notice inside a group or card: a wash, 14px corners, --label text (red or orange paragraphs are hard to read in sun). */
function Notice({ tone, icon, children, className = '' }: { tone: 'orange' | 'red' | 'gray'; icon?: ReactNode; children: ReactNode; className?: string }) {
  const wash = tone === 'orange' ? 'bg-[var(--orange-wash)]' : tone === 'red' ? 'bg-[var(--red-wash)]' : 'bg-[var(--bg-cell-nested)]';
  return (
    <div className={`flex items-start gap-3 rounded-notice px-4 py-3 ${wash} ${className}`}>
      {icon && <span className="mt-0.5 flex shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1 text-subhead text-[var(--label)]">{children}</div>
    </div>
  );
}

export function ContractDetailPage() {
  const { t, tn, code } = useT();
  const { id } = useParams<{ id: string }>();
  // Who will grade the photos: AI is promised only when a vision model does it; unknown while the config loads.
  const grader = usePublicConfig()?.grader;
  const queryClient = useQueryClient();
  const { data, isError, error: loadError, isFetching, refetch } = useQuery({
    queryKey: ['contract', id],
    queryFn: () => api<ContractDetail>(`/api/contracts/${id}`),
    refetchInterval: POLL.live, // payments + grading move live during a demo
  });
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'pickup' | 'grade' | 'deliver' | null>(null);
  // The job "I have received the goods" confirms; the status card or the transport card opens it.
  const [deliverJob, setDeliverJob] = useState<JobView | null>(null);
  // The same query (and cache entry) TransportSection reads: the status card
  // needs to know when the goods are on the road to offer "I have received them".
  const transportOn = !!data && TRANSPORT_STATES.includes(data.contract.state);
  const { data: jobData } = useQuery({
    queryKey: ['transport', id],
    queryFn: () => api<{ job: JobView | null }>(`/api/contracts/${id}/transport`),
    refetchInterval: POLL.live,
    enabled: transportOn,
  });
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  // "Print label" prints the label alone; Ctrl+P still prints the whole record.
  const [labelMode, setLabelMode] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // One timer, replaced not stacked: two copies inside 2s used to let the
  // first timer wipe the second's "Copied", and it fired after unmount too.
  const copiedTimer = useRef<number | null>(null);
  const flashCopied = () => {
    if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
  };
  useEffect(() => () => void (copiedTimer.current && window.clearTimeout(copiedTimer.current)), []);
  useEffect(() => {
    const off = () => setLabelMode(false);
    window.addEventListener('afterprint', off);
    return () => window.removeEventListener('afterprint', off);
  }, []);

  const publicUrl = data ? `${window.location.origin}/t/${data.lot.id}` : null;
  // The download and the printed label leave the page: they carry their own quiet zone.
  const qr = useQrDataUrl(publicUrl);
  // The receipt clock ticks only while the sale waits on the buyer's receipt.
  const now = useNowClock(
    data?.contract.state === 'DELIVERED' && typeof data.settlement?.receiptDueAt === 'number' ? data.settlement.receiptDueAt : null,
  );
  // A request that fails after its sheet was closed must still be seen: the
  // page-top stamp takes it then.
  const sheetRef = useRef(sheet);
  useEffect(() => {
    sheetRef.current = sheet;
  }, [sheet]);

  const titleKg = data?.contract.quantityKg;
  const titleCrop = data?.commodity.name;
  useEffect(() => {
    if (titleKg === undefined || !titleCrop) return;
    document.title = `${t('web.contract.recordTitle', 'Full record')} · ${titleKg.toLocaleString(intlLocale(code))} kg ${cropWord(titleCrop, code)} · Farm to Market`;
  }, [titleKg, titleCrop, t]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['contract', id] });
  const onError = (err: unknown) => setError(errorText(err, t, t('web.contract.actionFailed', 'That did not work. Please try again.')));

  const confirmPickup = useMutation({
    mutationFn: () => api(`/api/contracts/${id}/confirm-pickup`, { method: 'POST' }),
    onSuccess: () => {
      setSheet(null);
      haptic('success');
      toast(t('web.contract.pickupDone', 'Marked as collected. Add a photo to check the grade.'));
      return invalidate();
    },
    onError: (err) => {
      if (sheetRef.current !== 'pickup') onError(err);
    },
  });
  const runGrading = useMutation({
    mutationFn: () => api<{ grading: { gradeBand: string | null } }>(`/api/contracts/${id}/grade`, { method: 'POST' }),
    onSuccess: (res) => {
      setSheet(null);
      haptic('success');
      const band = res?.grading?.gradeBand;
      toast(
        band
          ? t('web.contract.gradedToast', 'The grade is in: {grade}', { grade: gradeWord(band, t) })
          : t('web.contract.gradedToastPlain', 'The quality check is done.'),
      );
      return invalidate();
    },
    onError: (err) => {
      if (sheetRef.current !== 'grade') onError(err);
    },
  });
  const uploadPhoto = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('photo', file);
      return api(`/api/contracts/${id}/photos`, { method: 'POST', body: form });
    },
    onSuccess: () => {
      toast(t('web.contract.photoAdded', 'Photo added'));
      return invalidate();
    },
    onError,
  });
  const callFarmer = useMutation({
    mutationFn: () => api(`/api/contracts/${id}/call-farmer`, { method: 'POST' }),
    onError,
  });
  // Receipt after the grade runs confirmReceipt: the farmer's balance goes too.
  const gradedNow = data?.contract.state === 'GRADED' || data?.contract.state === 'DELIVERED';
  const deliver = useMutation({
    mutationFn: (jobId: string) => api(`/api/jobs/${jobId}/deliver`, { method: 'POST' }),
    onSuccess: () => {
      setSheet(null);
      haptic('success');
      const name = sellerName(data?.farmer?.name ?? null, t);
      toast(
        gradedNow
          ? t('web.contract.deliveredToastGraded', 'Goods received. {farmer} is being paid the rest, and the driver their fee.', { farmer: name })
          : t('web.contract.deliveredToast', 'Delivery confirmed. The driver is being paid.'),
      );
      return Promise.all([invalidate(), queryClient.invalidateQueries({ queryKey: ['transport', id] })]);
    },
    onError: (err) => {
      if (sheetRef.current !== 'deliver') onError(err);
    },
  });

  const back = { to: `/deals/${id ?? ''}`, label: t('web.contract.backLabel', 'Sale') };
  const header = (summary?: ReactNode) => <PageHeader title={t('web.contract.recordTitle', 'Full record')} back={back} summary={summary} />;

  if (!data)
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        {header()}
        <LoadGate
          isError={isError}
          error={loadError}
          retrying={isFetching}
          onRetry={() => void refetch()}
          label={t('web.contract.loadLabel', 'this contract')}
        />
      </div>
    );
  const { contract, lot, farmer, commodity, payments, ledger, photos, gradings, match, settlement } = data;
  // The photos the newest grade's model read, marked on the grid (a stand-in read none).
  const latestGrader = gradings.map(gradingGrader).find((w) => w !== null);
  const readByAi = new Set(latestGrader?.kind === 'ai' ? latestGrader.photoIds : []);
  // Older servers send no qualityDeclared: the band they send was declared.
  const qualityDeclared = (lot as ContractDetail['lot'] & { qualityDeclared?: boolean }).qualityDeclared !== false;
  const canPhoto = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'DISPUTED'].includes(contract.state);
  // A photo from the camera or, in demo mode, a sample photo: both go up the same way.
  const sendPhoto = (file: File) => {
    if (!uploadPhoto.isPending) uploadPhoto.mutate(file);
  };
  const job = transportOn ? (jobData?.job ?? null) : null;
  const deliverable = job && (job.state === 'PICKED_UP' || job.state === 'ARRIVED') ? job : null;
  // One next step, worked out once: collecting, then a photo, then the grade,
  // then the goods reaching the buyer. The status card holds its filled button.
  const step: BuyerStep | null =
    contract.state === 'FUNDS_HELD'
      ? 'pickup'
      : contract.state === 'PICKUP_CONFIRMED' || contract.state === 'DISPUTED'
        ? photos.length > 0
          ? 'grade'
          : 'photo'
        : deliverable
          ? 'deliver'
          : contract.state === 'DELIVERED'
            ? 'receipt'
            : null;
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const traceUrl = publicUrl!;
  const farmerName = sellerName(farmer?.name ?? null, t);
  const kgLine = t('web.contract.kgCrop', '{kg} kg {crop}', { kg: contract.quantityKg.toLocaleString(intlLocale(code)), crop: cropWord(commodity.name, code) });
  const facts = moneyFacts(data);
  const moneyLines = railMoney(data, facts, farmerName, t);
  const receiptDue = contract.state === 'DELIVERED' && typeof settlement?.receiptDueAt === 'number' ? settlement.receiptDueAt : null;
  const due = receiptDue !== null ? deadline(receiptDue, t, now, code) : null;
  // What the buyer's receipt releases to the farmer now: what is still held,
  // less any agreed deduction. Null when the server did not say.
  const releaseAmount = settlement ? Math.max(0, settlement.stillHeld - settlement.deduction) : null;
  const advanceAmount =
    settlement && contract.state === 'PICKUP_CONFIRMED' && settlement.advance > 0 ? settlement.advance : null;
  const hue = HUE[HUE_OF[contract.state] ?? 'gray'];
  const ended = endedNote(data, facts, farmerName, t, code);

  const openSheet = (which: 'pickup' | 'grade') => {
    if (which === 'pickup') confirmPickup.reset();
    else runGrading.reset();
    setSheet(which);
  };
  const openDeliver = (j: JobView) => {
    deliver.reset();
    setDeliverJob(j);
    setSheet('deliver');
  };

  /** The one sentence naming the buyer's step; null when the receipt clock line says it already. */
  const stepText: string | null =
    step === 'pickup'
      ? job && !['CANCELLED', 'CANCELLED_REFUNDED'].includes(job.state)
        ? t('web.contract.stepNowPickupDriver', 'When the goods leave the farm with the driver, confirm they are collected.')
        : t('web.contract.stepNowPickup', 'Book a driver under Transport, or collect it yourself. When it leaves the farm, confirm it is collected.')
      : step === 'photo'
        ? t('web.contract.stepNowPhoto', 'Add a photo of the produce. Then check the quality: the grade fixes the price.')
        : step === 'grade'
          ? contract.state === 'DISPUTED'
            ? t('web.contract.stepNowRegrade', '{name} questioned the grade. Check it again: the second grade is final.', { name: farmerName })
            : t('web.contract.stepNowGrade', 'Check the quality from your photos. Then the price is fixed.')
          : step === 'deliver'
            ? gradedNow
              ? t('web.contract.stepNowDeliverGraded', 'When the goods reach you, confirm you have them. That pays the driver and releases the rest to {name}.', {
                  name: farmerName,
                })
              : t('web.contract.stepNowDeliver', 'When the goods reach you, confirm you have them. That pays the driver.')
            : step === 'receipt' && !due
              ? t('web.contract.stepNowReceipt', 'Confirm you received the goods, or report a problem, on the sale page.')
              : null;

  const gradeLabel =
    contract.state === 'DISPUTED'
      ? t('web.contract.regrade', 'Check the grade again')
      : grader === 'ai'
        ? t('web.contract.grade', 'Check quality with AI')
        : grader === 'standin'
          ? t('web.contract.gradeStandin', 'Check quality (stand-in grader)')
          : t('web.contract.gradePlain', 'Check quality');

  const stepButton: ReactNode =
    step === 'pickup' ? (
      <button type="button" className={btnLargeCls} onClick={() => openSheet('pickup')} disabled={confirmPickup.isPending}>
        {t('web.contract.confirmPickup', 'Confirm goods collected')}
      </button>
    ) : step === 'photo' ? (
      <>
        <button
          type="button"
          className={btnLargeCls}
          onClick={() => fileRef.current?.click()}
          disabled={uploadPhoto.isPending}
          aria-busy={uploadPhoto.isPending || undefined}
        >
          {!uploadPhoto.isPending && <Glyph name="camera" strokeWidth={2} className="h-5 w-5" />}
          <BusyLabel busy={uploadPhoto.isPending} label={t('web.contract.upload', 'Add a photo')} busyLabel={t('web.contract.uploading', 'Uploading…')} />
        </button>
        <SamplePhotoButton
          crop={commodity.code}
          busy={uploadPhoto.isPending}
          onFile={sendPhoto}
          className={`${btnGhostCls} inline-flex w-full items-center justify-center gap-2`}
        />
      </>
    ) : step === 'grade' ? (
      <button type="button" className={btnLargeCls} onClick={() => openSheet('grade')} disabled={runGrading.isPending}>
        {gradeLabel}
      </button>
    ) : step === 'deliver' && deliverable ? (
      <button type="button" className={btnLargeCls} onClick={() => openDeliver(deliverable)} disabled={deliver.isPending}>
        {t('web.contract.confirmDelivery', 'I have received the goods')}
      </button>
    ) : step === 'receipt' ? (
      <Link to={`/deals/${contract.id}`} viewTransition onClick={popNav} className={btnLargeCls}>
        {t('web.contract.receiptOpenSale', 'Go to the sale')}
      </Link>
    ) : null;
  const printLabel = () => {
    flushSync(() => setLabelMode(true));
    window.print();
  };
  const shareLink = () => {
    void (async () => {
      // Phones hand the link to their own share sheet (WhatsApp, SMS), which
      // is how a link gets passed on.
      if (canShare) {
        try {
          await navigator.share({ title: document.title, url: traceUrl });
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
        }
      }
      if (await copyText(traceUrl)) {
        setCopied(true);
        setCopyFailed(false);
        flashCopied();
      } else {
        setCopyFailed(true);
      }
    })();
  };

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <div className={labelMode ? 'print:hidden' : ''}>
        {header(
          <>
            {kgLine} · {farmerName} ·{' '}
            <span className="serial font-normal">{t('web.contract.lotCode', 'Lot {code}', { code: lot.lotCode })}</span>
          </>,
        )}
        {error && <ErrorStamp message={error} onDismiss={() => setError(null)} className="mb-6" />}

        {/* ── Status card: where the sale stands, whose move it is ── */}
        <section aria-labelledby="contract-status" className="certificate mb-8 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-field"
              style={{ background: hue.wash, color: hue.ink }}
            >
              <Glyph name={GLYPH_OF[contract.state] ?? 'document'} strokeWidth={2} className="h-6 w-6" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id="contract-status" className="text-title2 text-[var(--label)]">
                {stateLabel(contract.state === 'CANCELLED_REFUNDED' && moneyFacts(data).owedBack > 0 ? 'CANCELLED' : contract.state, t)}
              </h2>
              <p className="mt-1 text-body leading-relaxed text-[var(--label)]">{asSentence(flowSentence(data, farmerName, t))}</p>
            </div>
          </div>
          {(due || stepText || stepButton) && (
            <div className="mt-4 flex flex-col gap-3">
              {due && (
                <p className={`flex items-start gap-2 text-subhead font-semibold ${due.soon ? 'text-[var(--red)]' : 'text-[var(--label)]'}`}>
                  <Glyph name="clock" strokeWidth={2} className={`mt-0.5 h-4 w-4 shrink-0 ${due.soon ? '' : 'text-[var(--orange)]'}`} />
                  <span>
                    {due.past
                      ? t('web.contract.receiptPast', 'Confirm you received the goods, or report a problem. {line}.', { line: due.line })
                      : t(
                          'web.contract.receiptDue',
                          'Confirm you received the goods, or report a problem. {line}. If you say nothing, it confirms itself and {farmer} is paid.',
                          { line: due.line, farmer: farmerName },
                        )}
                  </span>
                </p>
              )}
              {/* Whose turn it is, in one sentence, then the page's one filled button. */}
              {stepText && <p className="text-body font-semibold text-[var(--label)]">{stepText}</p>}
              {stepButton}
              {/* Reporting a problem lives on the sale page: a second way there while the clock runs. */}
              {due && step !== 'receipt' && (
                <Link
                  to={`/deals/${contract.id}`}
                  viewTransition
                  onClick={popNav}
                  className={`${btnTintedCls} inline-flex w-full items-center justify-center`}
                >
                  {t('web.contract.receiptOpenSale', 'Go to the sale')}
                </Link>
              )}
            </div>
          )}
          {ended && <p className="mt-4 text-subhead text-[var(--label-secondary)]">{ended}</p>}
        </section>

        {/* ── The deal ── */}
        <ListSection header={t('web.contract.dealTitle', 'The deal')}>
          <ListRow
            title={farmerName}
            subtitle={
              farmer?.phone || farmer?.regionCode ? (
                <>
                  {farmer?.phone ? <span className="serial font-normal">{formatMsisdn(farmer.phone)}</span> : null}
                  {farmer?.phone && farmer?.regionCode ? ' · ' : ''}
                  {farmer?.regionCode ? (farmer.regionName ?? regionLabel(farmer.regionCode)) : ''}
                </>
              ) : undefined
            }
            accessory={
              <button
                type="button"
                className={pillCls}
                onClick={() => callFarmer.mutate()}
                disabled={callFarmer.isPending}
                aria-busy={callFarmer.isPending || undefined}
                aria-label={
                  callFarmer.isSuccess
                    ? t('web.contract.callBookedLabel', 'Call to {name} booked', { name: farmerName })
                    : t('web.contract.callLabel', 'Call {name} through F2M', { name: farmerName })
                }
              >
                {callFarmer.isPending ? <Spinner className="h-3.5 w-3.5" /> : <Glyph name="phone" strokeWidth={2} className="h-3.5 w-3.5" />}
                {callFarmer.isSuccess ? t('web.contract.callBooked', 'Call booked') : t('web.contract.call', 'Call')}
              </button>
            }
          />
          <ListValueRow label={t('web.contract.recLot', 'Lot')} value={<span className="serial font-normal">{lot.lotCode}</span>} />
          <ListValueRow
            label={t('web.contract.declaredLabel', 'Grade the farmer gave')}
            value={
              qualityDeclared
                ? t('web.contract.declaredValue', 'Grade {g}', { g: lot.declaredBand })
                : t('web.contract.notYetGraded', 'Not yet graded')
            }
          />
          <ListValueRow
            label={t('web.contract.fitLabel', 'How well it fits your order')}
            value={
              // The server's word when it gives one, the same as on the order page; else a percentage.
              match.fit === 'exact' ? (
                t('web.demand.fitExact', 'Exact match')
              ) : match.fit === 'partial' ? (
                <>
                  {t('web.demand.fitPartial', 'Partial match')}
                  {/* What the lot did not meet, in the server's own sentences. */}
                  {(match.gaps ?? []).map((g, i) => (
                    <span key={`${g.kind}-${i}`} className="mt-0.5 block text-footnote">
                      {g.sentence}
                    </span>
                  ))}
                </>
              ) : (
                <span className="serial font-normal" title={match.score.toFixed(2)}>
                  {new Intl.NumberFormat(intlLocale(code), { style: 'percent', maximumFractionDigits: 0 }).format(
                    Math.min(1, Math.max(0, match.score)),
                  )}
                </span>
              )
            }
          />
        </ListSection>

        {/* ── How to pay, on the pilot's manual rail, until the hold clears ── */}
        <PayInstructions items={data.payInstructions} />

        {/* ── Your money ── */}
        <ListSection
          header={t('web.contract.yourMoney', 'Your money')}
          footer={t('web.contract.priceGridNote', 'Prices per kg were fixed when the farmer accepted. The grade picks which one applies.')}
        >
          {moneyLines.map((m) => (
            <ListCell key={m.key}>
              <MoneyState state={m.state} amount={m.amount} label={m.label} note={m.note} />
            </ListCell>
          ))}
          {contract.fundedAt !== null && (
            <ListValueRow label={t('web.contract.recHeld', 'Held from you')} value={ghs(contract.holdAmount, code)} money />
          )}
          {/* F2M's service fee, only when the pilot charges one. The farmer's price is untouched. */}
          {(settlement?.platformFee ?? 0) > 0 && (
            <>
              <ListValueRow label={t('web.contract.serviceFee', 'F2M service fee')} value={ghs(settlement!.platformFee!, code)} money />
              <ListValueRow
                label={t('web.contract.youPay', 'You pay in all')}
                value={ghs(settlement!.buyerPays ?? contract.holdAmount + settlement!.platformFee!, code)}
                money
                total
              />
            </>
          )}
          <ListValueRow
            label={
              contract.finalGrade
                ? t('web.contract.finalAtLabel', 'Final amount, grade {g}', { g: contract.finalGrade })
                : t('web.contract.finalLabel', 'Final amount')
            }
            value={contract.finalAmount !== null ? ghs(contract.finalAmount, code) : t('web.contract.awaitingGradeValue', 'After grading')}
            money={contract.finalAmount !== null}
          />
          {facts.farmerPayouts.length > 0 && (
            <>
              <ListValueRow label={t('web.contract.recFarmer', 'Paid to farmer')} value={ghs(facts.paid, code)} money />
              <ListValueRow
                label={facts.owedBack > 0 ? t('web.contract.moneyOwedYou', 'Owed back to you') : t('web.contract.recRefund', 'Returned to you')}
                value={facts.refund !== null ? ghs(facts.refund, code) : t('web.contract.notYet', 'Not yet')}
                money={facts.refund !== null}
              />
            </>
          )}
          <ListCell>
            <p className="mb-2 text-footnote font-semibold text-[var(--label-secondary)]">
              {t('web.contract.priceGrid', 'GHS per kg, by grade (fixed at the offer)')}
            </p>
            <ul className="grid grid-cols-4 gap-2">
              {(['A', 'B', 'C', 'REJECT'] as const).map((band) => {
                const final = contract.finalGrade === band;
                return (
                  <li
                    key={band}
                    className={`flex flex-col items-center gap-1 rounded-field py-2 ${final ? 'bg-[var(--fill)]' : ''}`}
                  >
                    <GradeBadge grade={band} />
                    <span className="serial text-subhead text-[var(--label)]">{(contract.priceTerms[band] / 100).toFixed(2)}</span>
                    {final && (
                      <span className="text-caption1 font-semibold text-[var(--label-secondary-strong)]">{t('web.contract.finalWord', 'Final')}</span>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 text-footnote text-[var(--label-secondary)]">{gradeNote(t)}</p>
          </ListCell>
        </ListSection>

        <ProgressCard data={data} />

        <PayoutSection data={data} farmerName={farmerName} />

        {gradings.length > 0 && (
          <Card title={t('web.contract.gradeTitle', 'Quality check')}>
            {gradings.map((g) => {
              const who = gradingGrader(g);
              const standIn = who?.kind === 'standin';
              const read = who ? photosReadCount(who, photos.map((p) => p.id)) : null;
              return (
                <div key={g.id} className="mb-5 border-b border-[var(--separator)] pb-5 last-of-type:mb-0 last-of-type:border-b-0 last-of-type:pb-0">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                    <span className="flex min-w-0 items-center gap-3">
                      <GradeBadge grade={g.gradeBand ?? '…'} decorative />
                      <span className="text-headline text-[var(--label)]">
                        {g.gradeBand ? gradeWord(g.gradeBand, t) : t('web.contract.gradePending', 'Grade not given yet')}
                      </span>
                    </span>
                    <span className="ml-auto">
                      <StateBadge state={g.status} />
                    </span>
                  </div>
                  {standIn && (
                    // Its band comes from the photo bytes, not from looking at them: no "how sure", no reasons.
                    <Notice tone="orange" className="mt-3" icon={<span aria-hidden="true" className="mt-1.5 inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />}>
                      <p className="font-semibold">{t('web.common.standinGrade', 'Stand-in grade · not read from the photo')}</p>
                    </Notice>
                  )}
                  {g.confidence !== null && !standIn && (
                    <div className="mt-3">
                      <div className="mb-1 flex items-baseline justify-between text-footnote">
                        <span className="text-[var(--label-secondary)]">{t('web.contract.howSure', 'How sure')}</span>
                        <span className="serial text-[var(--label)]">{(g.confidence * 100).toFixed(0)}%</span>
                      </div>
                      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-[var(--fill-strong)]">
                        <div className="h-full rounded-full bg-[var(--tint-fill)]" style={{ width: `${Math.round(g.confidence * 100)}%` }} />
                      </div>
                    </div>
                  )}
                  <p className="serial mt-2 text-footnote font-normal text-[var(--label-secondary)]">
                    {t('web.contract.checkNo', 'Check {n}', { n: g.attempt })} · {dateTime(g.createdAt, code)}
                  </p>
                  {who?.kind === 'ai' && (
                    // The model by name, and how many of the photos it read.
                    <p className="mt-1 text-footnote text-[var(--label-secondary)]">
                      <span className="font-semibold text-[var(--tint-strong)]">{t('web.contract.gradeByAi', 'AI')}</span>
                      {who.model && <span className="serial font-normal"> · {who.model}</span>}
                      {/* A reused reading was made earlier, from the same photos: say when. */}
                      {who.reused && who.readAt !== null && <> · {t('web.contract.gradeReusedFrom', 'same photos, read {when}', { when: dateTime(who.readAt, code) })}</>}
                      {read && (
                        <>
                          {' · '}
                          {read.read < read.total
                            ? t('web.contract.photosReadOf', '{read} of {total} photos', { read: read.read, total: read.total })
                            : tn('web.contract.photosRead', read.read, { one: '{count} photo', other: '{count} photos' })}
                        </>
                      )}
                    </p>
                  )}
                  {g.reasons.length > 0 && !standIn && (
                    // A list, not a table: each check reads as a line on a phone,
                    // and the grader's codes are written as words.
                    <ul className="mt-3 divide-y divide-[var(--separator)]">
                      {g.reasons.map((r, i) => (
                        <li key={i} className="py-3 first:pt-1 last:pb-0">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-body text-[var(--label)]">{criterionLabel(r.criterion)}</span>
                            <GradeBadge grade={r.bandForCriterion} />
                          </div>
                          <p className="mt-0.5 text-subhead leading-relaxed text-[var(--label-secondary)]">{r.observation}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                  {contract.disputeNote && g.status === 'resolved' && (
                    <Notice tone="red" className="mt-3">
                      {t('web.contract.disputeNote', 'The farmer questioned the grade: “{note}”', { note: contract.disputeNote })}
                    </Notice>
                  )}
                </div>
              );
            })}
            <p className="mt-4 text-footnote text-[var(--label-secondary)]">
              {t(
                'web.contract.gradeExplain',
                'The farmer gets this grade, the amount and the main reason on their phone. They have a set time to question it.',
              )}
            </p>
          </Card>
        )}

        {transportOn && (
          <TransportSection
            fundedJobIds={data.trace.filter((e) => e.type === 'TRANSPORT_FUNDED').map((e) => String(e.payload?.jobId ?? ''))}
            contractId={contract.id}
            contractState={contract.state}
            farmerSuggested={(() => {
              // A lot can be sold in parts: a request the farmer made on another buyer's order is not this one's.
              const suggest = [...data.trace].reverse().find((e) => e.type === 'TRANSPORT_SUGGESTED' && (e.payload?.contractId ?? contract.id) === contract.id);
              const request = [...data.trace].reverse().find((e) => e.type === 'TRANSPORT_REQUESTED');
              return !!suggest && (!request || suggest.seq > request.seq);
            })()}
            farmerName={farmerName}
            // The status card holds "I have received the goods" when it is the next step;
            // otherwise this card offers it, tinted.
            onDeliver={step === 'deliver' ? null : openDeliver}
            deliverBusy={deliver.isPending}
            onError={onError}
          />
        )}

        <Card
          title={`${t('web.contract.photosTitle', 'Pickup photos')}${
            photos.length ? ` — ${tn('web.contract.photoCount', photos.length, { one: '{count} photo', other: '{count} photos' })}` : ''
          }`}
        >
          {photos.length === 0 ? (
            <EmptyState
              compact
              icon={<Glyph name="camera" />}
              title={t('web.contract.noPhotosTitle', 'No photos yet')}
              body={
                canPhoto
                  ? grader === 'ai'
                    ? t('web.contract.noPhotosBody', 'Add a photo of the produce at pickup. The AI needs at least one to grade it.')
                    : t('web.contract.noPhotosBodyPlain', 'Add a photo of the produce at pickup. Grading needs at least one.')
                  : t('web.contract.noPhotosLater', 'Photos taken at pickup show here.')
              }
            />
          ) : (
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {photos.map((p, i) => (
                <li key={p.id} className="relative">
                  <a
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="block overflow-hidden rounded-field transition-opacity active:opacity-80"
                  >
                    <img
                      src={p.url}
                      alt={
                        readByAi.has(p.id)
                          ? t('web.contract.photoReadAlt', 'Pickup photo {n}, read by the AI, opens in a new tab', { n: i + 1 })
                          : t('web.contract.photoAlt', 'Pickup photo {n}, opens in a new tab', { n: i + 1 })
                      }
                      loading="lazy"
                      decoding="async"
                      className="aspect-square w-full object-cover"
                    />
                  </a>
                  {readByAi.has(p.id) && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--tint-fill)] text-[var(--on-tint)] shadow-[var(--shadow-thumb)]"
                    >
                      <Glyph name="check" strokeWidth={2.5} className="h-3 w-3" />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <PhotoCredits srcs={photos.map((p) => p.url)} className="mt-2" />
          {canPhoto && (
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) sendPhoto(file);
                  e.target.value = '';
                }}
              />
              {/* Collecting and grading are the status card's filled button now; this card only adds photos. */}
              <button
                type="button"
                className={`${btnTintedCls} inline-flex w-full items-center justify-center gap-2 sm:w-auto`}
                onClick={() => fileRef.current?.click()}
                disabled={uploadPhoto.isPending}
                aria-busy={uploadPhoto.isPending || undefined}
              >
                {!uploadPhoto.isPending && <Glyph name="camera" strokeWidth={2} className="h-5 w-5" />}
                <BusyLabel busy={uploadPhoto.isPending} label={t('web.contract.upload', 'Add a photo')} busyLabel={t('web.contract.uploading', 'Uploading…')} />
              </button>
              <SamplePhotoButton crop={commodity.code} busy={uploadPhoto.isPending} onFile={sendPhoto} />
            </div>
          )}
        </Card>

        {/* ── Payments and the accounts ── */}
        <ListSection
          header={`${t('web.contract.paymentsTitle', 'Payments')}${
            payments.length ? ` · ${tn('web.contract.paymentCount', payments.length, { one: '{count} payment', other: '{count} payments' })}` : ''
          }`}
        >
          {payments.length === 0 ? (
            <ListCell>
              <EmptyState
                compact
                icon={<Glyph name="lock" />}
                title={t('web.contract.noPaymentsTitle', 'No payments yet')}
                body={t('web.contract.noPaymentsBody', 'Your money is taken and held as soon as the farmer accepts.')}
              />
            </ListCell>
          ) : (
            payments.map((p) => {
              const m = paymentMoney(p, contract.state, t);
              return (
                <ListRow
                  key={p.id}
                  title={
                    p.direction === 'collection'
                      ? p.jobId
                        ? t('web.contract.payHeldDriver', 'Driver fee from you')
                        : t('web.contract.payHeld', 'Held from you')
                      : p.jobId
                        ? t('web.contract.payDriver', 'Paid to driver')
                        : t('web.contract.payFarmer', 'Paid to farmer')
                  }
                  subtitle={<span className="serial font-normal">{dateTime(p.createdAt, code)}</span>}
                  trailing={<MoneyState state={m.state} amount={p.amount} label={m.label} />}
                />
              );
            })
          )}
          {ledger.length > 0 && (
            <ListCell className="py-0">
              <details className="group">
                <summary className="-mx-4 flex min-h-[var(--row-min)] cursor-pointer list-none items-center justify-between gap-3 px-4 text-body text-[var(--label)] transition-colors duration-[var(--dur-highlight)] active:bg-[var(--highlight)] active:duration-0 focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
                  {t('web.contract.ledger', 'Accounts: money in always equals money out')}
                  <Glyph
                    name="chevron"
                    strokeWidth={2}
                    className="h-4 w-4 shrink-0 text-[var(--label-tertiary)] transition-[rotate] duration-[var(--dur-base)] group-open:rotate-180 motion-reduce:transition-none"
                  />
                </summary>
                {/* Rows, not a table: the account in words, then what went in (+) or out (−). */}
                <ul className="mb-3 divide-y divide-[var(--separator)] rounded-field bg-[var(--bg-cell-nested)] px-3">
                  {ledger.map((l) => {
                    const out = l.debit > 0;
                    return (
                      <li key={l.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 text-subhead">
                        <span className="min-w-0 text-[var(--label)]" title={l.account}>
                          {accountLabel(l.account, t)}
                        </span>
                        <span className="serial shrink-0 text-[var(--label)]">
                          {out ? '−' : '+'}
                          {ghs(out ? l.debit : l.credit, code)}
                          <span className="sr-only"> {out ? t('web.contract.ledgerOut', 'out') : t('web.contract.ledgerIn', 'in')}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            </ListCell>
          )}
        </ListSection>

        {/* ── Documents: the QR record of this lot ── */}
        <ListSection
          header={t('web.contract.qrTitle', 'QR code')}
          footer={t('web.contract.qrExplain', 'Anyone who scans it sees where this lot came from and every step since. No login, and no money details.')}
        >
          <ListCell className="flex justify-center py-5">
            <QrTile url={traceUrl} alt={t('web.contract.qrAlt', 'QR code for lot {code}', { code: lot.lotCode })} />
          </ListCell>
          {qr.src ? (
            <a href={qr.src} download={`lot-${lot.lotCode}-qr.png`} className={actionRowCls}>
              {t('web.contract.downloadQr', 'Download QR')}
            </a>
          ) : (
            <button type="button" className={actionRowCls} disabled>
              {t('web.contract.downloadQr', 'Download QR')}
            </button>
          )}
          <button type="button" className={actionRowCls} onClick={printLabel} disabled={!qr.src}>
            {t('web.contract.printLabel', 'Print label')}
          </button>
          <button type="button" className={actionRowCls} onClick={shareLink}>
            {copied ? t('web.contract.copied', 'Copied') : canShare ? t('web.contract.share', 'Share link') : t('web.contract.copy', 'Copy link')}
          </button>
          <Link to={`/t/${lot.id}`} target="_blank" className={actionRowCls}>
            <span className="flex-1">{t('web.contract.publicPage', 'Public page')}</span>
            <span className="sr-only">{t('web.contract.newTab', ' (opens in a new tab)')}</span>
            <Glyph name="share" strokeWidth={2} className="h-4 w-4 shrink-0" />
          </Link>
          <ListRow to={`/lots/${lot.id}/trace`} title={t('web.contract.fullTrace', 'Full history')} />
          {copyFailed && (
            <ListCell>
              <div role="status" className="text-footnote text-[var(--label)]">
                <p className="font-semibold text-[var(--red)]">{t('web.contract.copyFailed', 'This page cannot copy for you. Select the link and copy it:')}</p>
                <p className="serial mt-0.5 select-all break-all font-normal">{traceUrl}</p>
              </div>
            </ListCell>
          )}
        </ListSection>
        <span className="sr-only" aria-live="polite">
          {copied ? t('web.contract.copiedSr', 'Link copied') : ''}
        </span>
      </div>

      {/* The printed label: only "Print label" shows it, and then it is all that prints. */}
      <div id="f2m-print-label" className={labelMode ? 'hidden print:block' : 'hidden'}>
        {/* Label mode: nothing else on the page prints, not the shell's offline
            bar or skip link either, and the label sits at the top of the sheet. */}
        {labelMode && (
          <style>{`@media print{body *{visibility:hidden!important}#f2m-print-label,#f2m-print-label *{visibility:visible!important}#f2m-print-label{position:fixed;top:0;left:0;right:0}}`}</style>
        )}
        <div className="mx-auto max-w-[90mm] border border-black bg-white p-4 text-center text-black">
          {qr.src && <img src={qr.src} alt="" className="mx-auto h-[60mm] w-[60mm]" />}
          <p className="mt-2 text-lg font-bold">{kgLine}</p>
          <p className="serial text-base">{t('web.contract.lotCode', 'Lot {code}', { code: lot.lotCode })}</p>
          <p className="mt-1 text-xs">{t('web.contract.labelScan', 'Scan to see where this lot came from')}</p>
          <p className="serial mt-1 break-all text-[11px]">{traceUrl}</p>
        </div>
      </div>

      {sheet === 'pickup' && (
        <ConfirmSheet
          title={t('web.contract.pickupSheetTitle', 'Confirm the goods are collected?')}
          body={
            grader === 'ai'
              ? t(
                  'web.contract.pickupSheetBody',
                  'Confirm only when the produce has left the farm with you or your driver. You cannot undo this. Next, add a photo and the AI grades it.',
                )
              : t(
                  'web.contract.pickupSheetBodyPlain',
                  'Confirm only when the produce has left the farm with you or your driver. You cannot undo this. Next, add a photo for the grade.',
                )
          }
          summary={[
            { label: t('web.contract.sumFarmer', 'Farmer'), value: farmerName },
            { label: t('web.contract.sumProduce', 'Produce'), value: `${kgLine} · ${lot.lotCode}` },
            { label: t('web.contract.sumStillHeld', 'Still held from you'), value: ghs(contract.holdAmount, code), money: true },
          ]}
          confirm={t('web.contract.pickupConfirm', 'Yes, it is collected')}
          busy={confirmPickup.isPending}
          onConfirm={() => {
            if (!confirmPickup.isPending) confirmPickup.mutate();
          }}
          onClose={() => setSheet(null)}
          error={confirmPickup.error ? errorText(confirmPickup.error, t, t('web.contract.actionFailed', 'That did not work. Please try again.')) : null}
        />
      )}

      {sheet === 'grade' && (
        <ConfirmSheet
          title={
            contract.state === 'DISPUTED'
              ? t('web.contract.regradeSheetTitle', 'Check the grade again?')
              : t('web.contract.gradeSheetTitle', 'Check the quality now?')
          }
          body={
            contract.state === 'DISPUTED'
              ? grader === 'ai'
                ? t('web.contract.regradeSheetBody', 'The AI grades the produce again from your photos. This second grade is final, and it fixes the price.')
                : grader === 'standin'
                  ? t('web.contract.regradeSheetBodyStandin', 'The stand-in grader grades it again. It does not read your photos. This second grade is final, and it fixes the price.')
                  : t('web.contract.regradeSheetBodyPlain', 'This second grade is final, and it fixes the price.')
              : grader === 'ai'
                ? t(
                    'web.contract.gradeSheetBody',
                    'The AI grades the produce from your photos, and the grade fixes the price. If it passes, {name} is paid an advance straight away. If it is rejected, your money comes back to you.',
                    { name: farmerName },
                  )
                : grader === 'standin'
                  ? t(
                      'web.contract.gradeSheetBodyStandin',
                      'A stand-in grader sets the grade. It does not read your photos. The grade fixes the price. If it passes, {name} is paid an advance straight away. If it is rejected, your money comes back to you.',
                      { name: farmerName },
                    )
                  : t(
                      'web.contract.gradeSheetBodyPlain',
                      'The grade fixes the price. If it passes, {name} is paid an advance straight away. If it is rejected, your money comes back to you.',
                      { name: farmerName },
                    )
          }
          summary={[
            { label: t('web.contract.sumFarmer', 'Farmer'), value: farmerName },
            {
              label: t('web.contract.sumPhotos', 'Photos'),
              value: tn('web.contract.photoCount', photos.length, { one: '{count} photo', other: '{count} photos' }),
            },
            ...(advanceAmount !== null
              ? [{ label: t('web.contract.sumAdvance', 'Advance to {name} if it passes', { name: farmerName }), value: ghs(advanceAmount, code), money: true }]
              : []),
            { label: t('web.contract.sumHeld', 'Held from you'), value: ghs(contract.holdAmount, code), money: true },
          ]}
          confirm={gradeLabel}
          busy={runGrading.isPending}
          onConfirm={() => {
            if (!runGrading.isPending) runGrading.mutate();
          }}
          onClose={() => setSheet(null)}
          error={runGrading.error ? errorText(runGrading.error, t, t('web.contract.gradeFailed', 'The quality check did not finish. Try again.')) : null}
        />
      )}

      {sheet === 'deliver' && deliverJob && (
        <ConfirmSheet
          title={t('web.contract.deliverSheetTitle', 'Have you received the goods?')}
          body={
            gradedNow
              ? releaseAmount !== null
                ? t(
                    'web.contract.deliverBodyRelease',
                    'This releases {amount} to {farmer} and pays the driver. You cannot report a problem after this.',
                    { amount: ghs(releaseAmount, code), farmer: farmerName },
                  )
                : t(
                    'web.contract.deliverBodyReleaseRest',
                    'This releases the rest of the money to {farmer} and pays the driver. You cannot report a problem after this.',
                    { farmer: farmerName },
                  )
              : t(
                  'web.contract.deliverBodyEarly',
                  'This pays the driver. If the grade passes, {farmer} is then paid the rest straight away, so you cannot report a problem after this.',
                  { farmer: farmerName },
                )
          }
          summary={[
            ...(deliverJob.driver
              ? [{ label: t('web.contract.sumDriverPaid', 'To {name}, the driver', { name: deliverJob.driver.name }), value: ghs(deliverJob.quoteAmount, code), money: true }]
              : [{ label: t('web.contract.sumDriverFee', 'Driver fee'), value: ghs(deliverJob.quoteAmount, code), money: true }]),
            ...(gradedNow && releaseAmount !== null
              ? [{ label: t('web.contract.sumToFarmer', 'To {name}', { name: farmerName }), value: ghs(releaseAmount, code), money: true }]
              : []),
          ]}
          confirm={t('web.contract.deliverConfirm', 'Yes, I have them')}
          busy={deliver.isPending}
          onConfirm={() => {
            if (!deliver.isPending) deliver.mutate(deliverJob.id);
          }}
          onClose={() => setSheet(null)}
          error={deliver.error ? errorText(deliver.error, t, t('web.contract.actionFailed', 'That did not work. Please try again.')) : null}
        />
      )}
    </div>
  );
}

// "I have received the goods" (the deliver sheet) lives in the page, so the
// status card can open it too.
type TransportSheet = { kind: 'request'; quote: TransportQuoteView } | { kind: 'hire'; driver: AvailableDriver };

/** Where the driver's fee is now. */
function jobMoney(state: string, t: T, heldForNext = false): { state: MoneyStateKind; label?: string } {
  if (heldForNext) return { state: 'held', label: t('web.contract.feeHeldNext', 'Still held, for the next driver') };
  if (state === 'PAID') return { state: 'paid', label: t('web.contract.driverPaid', 'Driver paid') };
  if (state === 'DELIVERED') return { state: 'moving', label: t('web.contract.payingDriverShort', 'Paying the driver') };
  if (state === 'FUNDS_HELD' || state === 'PICKED_UP' || state === 'ARRIVED')
    return { state: 'held', label: t('web.contract.feeHeld', 'Held for the driver') };
  if (state === 'FUNDING_FAILED') return { state: 'cancelled', label: t('web.contract.moneyNotTaken', 'Not taken') };
  return { state: 'moving', label: t('web.contract.feeNotHeld', 'Held when a driver accepts') };
}


/** A small gray capsule beside a name ("Cheapest", "on a job"): --label-secondary-strong on --fill. */
const tagCls = 'stamp inline-flex min-h-6 items-center bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]';

/** The middle-mile bridge: quote → request or direct-hire → live job → confirm delivery. */
function TransportSection({
  fundedJobIds,
  contractId,
  contractState,
  farmerSuggested,
  farmerName,
  onDeliver,
  deliverBusy,
  onError,
}: {
  /** Jobs whose fee was taken: one back in the search still holds it. */
  fundedJobIds: string[];
  contractId: string;
  contractState: string;
  farmerSuggested: boolean;
  farmerName: string;
  /** Opens the page's "I have received the goods" sheet; null while the status card offers it. */
  onDeliver: ((job: JobView) => void) | null;
  deliverBusy: boolean;
  onError: (err: unknown) => void;
}) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const [showDrivers, setShowDrivers] = useState(false);
  const [sheet, setSheet] = useState<TransportSheet | null>(null);
  // Which sheet is open now, for a failure that lands after its sheet closed.
  const sheetKind = useRef<TransportSheet['kind'] | null>(null);
  useEffect(() => {
    sheetKind.current = sheet?.kind ?? null;
  }, [sheet]);
  const { data: jobData } = useQuery({
    queryKey: ['transport', contractId],
    queryFn: () => api<{ job: JobView | null }>(`/api/contracts/${contractId}/transport`),
    refetchInterval: POLL.live,
  });
  const job = jobData?.job ?? null;
  const canRequest = contractState === 'FUNDS_HELD' && (!job || ['CANCELLED', 'CANCELLED_REFUNDED'].includes(job.state));
  // isLoading/isError are read below: this query always starts cold when the
  // card mounts, and rendering the "no transport requested" copy in that gap
  // told the buyer the opposite of the truth on a contract ready to quote.
  const {
    data: quoteData,
    isLoading: quoteLoading,
    isError: quoteError,
    isFetching: quoteFetching,
    refetch: refetchQuote,
  } = useQuery({
    queryKey: ['transport-quote', contractId],
    queryFn: () => api<{ quotes: TransportQuoteView[] }>(`/api/contracts/${contractId}/transport-quote`),
    enabled: canRequest,
  });
  const { data: driverData } = useQuery({
    queryKey: ['drivers-available'],
    queryFn: () => api<{ drivers: AvailableDriver[] }>('/api/drivers/available'),
    enabled: canRequest && showDrivers,
    refetchInterval: POLL.ambient,
  });

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['transport', contractId] }),
      queryClient.invalidateQueries({ queryKey: ['contract', contractId] }),
    ]);
  const request = useMutation({
    mutationFn: (body: { vehicleClassCode?: string; preferredDriverId?: string }) =>
      api(`/api/contracts/${contractId}/transport`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (_res, body) => {
      setSheet(null);
      haptic('success');
      toast(
        body.preferredDriverId
          ? t('web.contract.hiredToast', 'Job offered to your driver. The fee is held only when they accept.')
          : t('web.contract.requestedToast', 'Looking for a driver. The fee is held only when one accepts.'),
      );
      return invalidate();
    },
    onError: (err) => {
      if (sheetKind.current !== 'request' && sheetKind.current !== 'hire') onError(err);
    },
  });
  const retry = useMutation({
    mutationFn: (jobId: string) => api(`/api/jobs/${jobId}/retry-dispatch`, { method: 'POST' }),
    onSuccess: invalidate,
    onError,
  });
  const quotes = [...(quoteData?.quotes ?? [])].sort((a, b) => a.quoteAmount - b.quoteAmount);
  const openSheet = (s: TransportSheet) => {
    request.reset();
    setSheet(s);
  };
  const failText = (err: unknown) => (err ? errorText(err, t, t('web.contract.actionFailed', 'That did not work. Please try again.')) : null);
  const liveJob = job && !['CANCELLED', 'CANCELLED_REFUNDED'].includes(job.state) ? job : null;
  const heldForNext = Boolean(liveJob && (liveJob.state === 'REQUESTED' || liveJob.state === 'NO_DRIVER') && fundedJobIds.includes(liveJob.id));

  return (
    <Card title={`${t('web.contract.transportTitle', 'Transport')} — ${t('web.contract.transportSub', 'a driver brings it from the farm to you')}`}>
      {liveJob ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <span className="serial text-headline text-[var(--label)]">{liveJob.jobCode}</span>
            <StateBadge state={liveJob.state} />
          </div>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-subhead text-[var(--label-secondary)]">
            <VehicleMark code={liveJob.vehicleClassCode} className="h-6 w-6 text-[var(--label)]" />
            <span className="text-[var(--label)]">{liveJob.vehicleClassName}</span>
            <span aria-hidden="true">·</span>
            <span className="serial font-normal">{t('web.contract.km', '{km} km', { km: liveJob.distanceKm })}</span>
          </p>
          <MoneyState
            state={jobMoney(liveJob.state, t, heldForNext).state}
            amount={liveJob.quoteAmount}
            label={jobMoney(liveJob.state, t, heldForNext).label}
          />
          {heldForNext && (
            <p className="text-subhead text-[var(--label)]">
              {liveJob.state === 'NO_DRIVER'
                ? t('web.contract.noOtherDriver', 'No other driver yet. There is nothing more to pay: look again, or the fee is refunded if none is found.')
                : t('web.contract.findingAnother', 'Your driver could not come. We are finding another, and there is nothing more to pay.')}
            </p>
          )}
          {liveJob.driver && (
            <p className="text-body text-[var(--label)]">
              <span className="font-semibold">{liveJob.driver.name}</span>{' '}
              <span className="serial text-subhead font-normal text-[var(--label-secondary)]">{formatMsisdn(liveJob.driver.phone)}</span>
            </p>
          )}
          {liveJob.state === 'NO_DRIVER' && (
            <button
              type="button"
              className={`${btnGhostCls} w-full sm:w-auto sm:self-start`}
              onClick={() => {
                if (!retry.isPending) retry.mutate(liveJob.id);
              }}
              disabled={retry.isPending}
              aria-busy={retry.isPending || undefined}
            >
              <BusyLabel busy={retry.isPending} label={t('web.contract.retryDispatch', 'Look for a driver again')} />
            </button>
          )}
          {(liveJob.state === 'REQUESTED' || liveJob.state === 'NO_DRIVER') && (
            <CancelSearch jobId={liveJob.id} contractId={contractId} heldFee={heldForNext ? liveJob.quoteAmount : null} className="-ml-3 self-start" />
          )}
          {/* ARRIVED too: the driver says they are here, the receipt clock runs, and the buyer can still confirm. */}
          {onDeliver && (liveJob.state === 'PICKED_UP' || liveJob.state === 'ARRIVED') && (
            <button
              type="button"
              className={`${btnTintedCls} w-full sm:w-auto sm:self-start`}
              onClick={() => onDeliver(liveJob)}
              disabled={deliverBusy}
            >
              {t('web.contract.confirmDelivery', 'I have received the goods')}
            </button>
          )}
          {liveJob.state === 'DELIVERED' && (
            <p className="text-subhead font-semibold text-[var(--label-secondary)]">{t('web.contract.payingDriver', 'Paying the driver…')}</p>
          )}
        </div>
      ) : canRequest && quoteData ? (
        <div>
          {farmerSuggested && (
            <Notice tone="orange" className="mb-4" icon={<span aria-hidden="true" className="ember mt-1.5 inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />}>
              <p className="font-semibold">
                {t('web.contract.farmerAskedShort', '{name} has asked for a driver. To agree, request one below. You pay the fee.', { name: farmerName })}
              </p>
            </Notice>
          )}
          <p className="text-subhead leading-relaxed text-[var(--label-secondary)]">
            {t('web.contract.quotesShort', 'The fee is held when a driver accepts, and paid when you confirm delivery.')}
          </p>
          <button
            type="button"
            className={`${pillCls} mt-3`}
            aria-expanded={showDrivers}
            aria-controls="contract-drivers"
            onClick={() => setShowDrivers((v) => !v)}
          >
            {showDrivers ? t('web.contract.hideDrivers', 'Hide drivers') : t('web.contract.chooseDriver', 'Choose a driver')}
            <Glyph
              name="chevron"
              strokeWidth={2}
              className={`h-3.5 w-3.5 transition-[rotate] duration-[var(--dur-base)] motion-reduce:transition-none ${showDrivers ? 'rotate-180' : ''}`}
            />
          </button>
          {showDrivers && (
            <div id="contract-drivers" className="mt-3 rounded-field bg-[var(--bg-cell-nested)] px-3 py-1">
              {!driverData ? (
                <div className="py-2">
                  <Skeleton lines={2} label={t('web.contract.loadingDrivers', 'Loading drivers')} />
                </div>
              ) : driverData.drivers.length === 0 ? (
                <p className="py-3 text-subhead text-[var(--label-secondary)]">
                  {t('web.contract.noDrivers', 'No drivers are online right now. You can still request a vehicle below and we will find the nearest driver.')}
                </p>
              ) : (
                <ul className="divide-y divide-[var(--separator)]">
                  {driverData.drivers.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
                      <VehicleMark code={d.vehicleClassCode} className="h-7 w-7 text-[var(--label)]" />
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-headline text-[var(--label)]">
                          {d.name}
                          {d.busy && <span className={tagCls}>{t('web.contract.onAJob', 'on a job')}</span>}
                          <VerificationBadge verification={d.verification} />
                        </p>
                        {d.rating && (
                          <p>
                            <RatingLine rating={d.rating} />
                          </p>
                        )}
                        <p className="text-footnote text-[var(--label-secondary)]">
                          {d.vehicleClassName} · {t('web.contract.upTo', 'up to {kg} kg', { kg: d.capacityKg.toLocaleString(intlLocale(code)) })} ·{' '}
                          {d.routeRegions.length === 0
                            ? t('web.contract.drivesAnywhere', 'drives anywhere')
                            : tn('web.contract.regionCount', d.routeRegions.length, { one: 'drives in {count} region', other: 'drives in {count} regions' })}
                        </p>
                      </div>
                      <span className="flex gap-2">
                        <a href={`tel:${d.phone}`} className={pillCls} aria-label={t('web.contract.callDriver', 'Call {name}', { name: d.name })}>
                          <Glyph name="phone" strokeWidth={2} className="h-3.5 w-3.5" /> {t('web.contract.call', 'Call')}
                        </a>
                        <button
                          type="button"
                          className={btnTintedCls}
                          disabled={d.busy || request.isPending}
                          onClick={() => openSheet({ kind: 'hire', driver: d })}
                          aria-label={t('web.contract.hireLabel', 'Hire {name}', { name: d.name })}
                        >
                          {t('web.contract.hire', 'Hire')}
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="border-t border-[var(--separator)] py-3 text-footnote text-[var(--label-secondary)]">
                {t('web.contract.hireShort', 'They get the job first. If they say no, the nearest driver is asked.')}
              </p>
            </div>
          )}
          {quotes.length === 0 ? (
            <EmptyState
              compact
              icon={<VehicleMark code="light_truck" />}
              title={t('web.contract.noQuotesTitle', 'No vehicle fits this load')}
              body={t('web.contract.noQuotesBody', 'None of our vehicles can carry this much in one trip.')}
            />
          ) : (
            <>
              {/* Phones: one block per vehicle, cheapest first. */}
              <ul className="mt-4 divide-y divide-[var(--separator)] border-t border-[var(--separator)] sm:hidden">
                {quotes.map((q, i) => (
                  <li key={q.vehicleClassCode} className="py-4 last:pb-0">
                    <div className="flex items-start gap-3">
                      <VehicleMark code={q.vehicleClassCode} className="h-8 w-8 flex-shrink-0 text-[var(--label)]" />
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-headline text-[var(--label)]">
                          {q.vehicleClassName}
                          {i === 0 && <span className={tagCls}>{t('web.contract.cheapestTag', 'Cheapest')}</span>}
                        </p>
                        <p className="text-subhead text-[var(--label-secondary)]">
                          {t('web.contract.carriesUpTo', 'Carries up to {kg} kg', { kg: q.capacityKg.toLocaleString(intlLocale(code)) })} ·{' '}
                          {t('web.contract.km', '{km} km', { km: q.distanceKm })}
                        </p>
                      </div>
                    </div>
                    <p id={`quote-total-${q.vehicleClassCode}`} className="serial mt-2 text-title3 text-[var(--label)]">
                      {ghs(q.quoteAmount, code)}
                    </p>
                    <p className="serial text-footnote font-normal text-[var(--label-secondary)]">
                      {t('web.contract.rate', '{base} + {perKm} per km', { base: ghs(q.baseFee, code), perKm: ghs(q.perKmRate, code) })}
                    </p>
                    <button
                      type="button"
                      className={`${btnTintedCls} mt-3 w-full`}
                      onClick={() => openSheet({ kind: 'request', quote: q })}
                      disabled={request.isPending}
                      aria-describedby={`quote-total-${q.vehicleClassCode}`}
                      aria-label={t('web.contract.requestLabel', 'Request a driver with a {vehicle}', { vehicle: q.vehicleClassName })}
                    >
                      {t('web.contract.requestThis', 'Request this vehicle')}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-4 hidden sm:block">
                <TableScroll minWidth={520}>
                  <table className={tableCls}>
                    <caption className="sr-only">{t('web.contract.quotesCaption', 'Transport prices by vehicle')}</caption>
                    <thead>
                      <tr>
                        <th scope="col" className={`${thCls} pl-0`}>{t('web.contract.colVehicle', 'Vehicle')}</th>
                        <th scope="col" className={thCls}>{t('web.contract.colCarries', 'Carries')}</th>
                        <th scope="col" className={thCls}>{t('web.contract.colDistance', 'Distance')}</th>
                        <th scope="col" className={`${thCls} text-right`}>{t('web.contract.colTotal', 'Total')}</th>
                        <th scope="col" className={thCls}>
                          <span className="sr-only">{t('web.contract.colAction', 'Request')}</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {quotes.map((q, i) => (
                        <tr key={q.vehicleClassCode} className="[&:last-child>*]:border-b-0">
                          <th scope="row" className={`${tdCls} pl-0 text-left font-normal`}>
                            <span className="flex items-center gap-2">
                              <VehicleMark code={q.vehicleClassCode} className="h-6 w-6 flex-shrink-0 text-[var(--label)]" />
                              <span className="text-headline">{q.vehicleClassName}</span>
                              {i === 0 && <span className={tagCls}>{t('web.contract.cheapestTag', 'Cheapest')}</span>}
                            </span>
                          </th>
                          <td className={`${tdCls} serial font-normal`}>{t('web.contract.kg', '{kg} kg', { kg: q.capacityKg.toLocaleString(intlLocale(code)) })}</td>
                          <td className={`${tdCls} serial font-normal`}>{t('web.contract.km', '{km} km', { km: q.distanceKm })}</td>
                          <td className={`${tdCls} text-right`}>
                            <span className="serial block text-[var(--label)]">{ghs(q.quoteAmount, code)}</span>
                            <span className="serial block text-footnote font-normal text-[var(--label-secondary)]">
                              {t('web.contract.rate', '{base} + {perKm} per km', { base: ghs(q.baseFee, code), perKm: ghs(q.perKmRate, code) })}
                            </span>
                          </td>
                          <td className={`${tdCls} pr-0 text-right`}>
                            <button
                              type="button"
                              className={`${btnTintedCls} whitespace-nowrap`}
                              onClick={() => openSheet({ kind: 'request', quote: q })}
                              disabled={request.isPending}
                              aria-label={t('web.contract.requestLabel', 'Request a driver with a {vehicle}', { vehicle: q.vehicleClassName })}
                            >
                              {t('web.contract.request', 'Request driver')}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </div>
            </>
          )}
        </div>
      ) : canRequest && quoteLoading ? (
        <Skeleton lines={3} label={t('web.contract.loadingQuotes', 'Loading transport prices')} />
      ) : canRequest && quoteError ? (
        <div className="flex flex-col gap-3">
          <p className="text-subhead text-[var(--label-secondary)]">
            {t('web.contract.quotesFailed', 'We could not load transport prices. Check your connection and try again.')}
          </p>
          <button
            type="button"
            className={`${btnGhostCls} self-start`}
            onClick={() => void refetchQuote()}
            disabled={quoteFetching}
            aria-busy={quoteFetching || undefined}
          >
            <BusyLabel busy={quoteFetching} label={t('web.contract.tryAgain', 'Try again')} />
          </button>
        </div>
      ) : (
        <p className="text-subhead text-[var(--label-secondary)]">
          {job ? t('web.contract.transportCancelled', 'The last driver booking was cancelled.') : t('web.contract.noTransport', 'No driver booked for this contract.')}
        </p>
      )}

      {sheet?.kind === 'request' && (
        <ConfirmSheet
          title={t('web.contract.requestSheetTitle', 'Request a {vehicle}?', { vehicle: cropWord(sheet.quote.vehicleClassName, code) })}
          body={t(
            'web.contract.requestSheetBody',
            'We offer the job to the nearest driver with this vehicle. When one accepts, {fee} is held from your mobile money for them. It is paid to the driver when you confirm delivery.',
            { fee: ghs(sheet.quote.quoteAmount, code) },
          )}
          summary={[
            { label: t('web.contract.sumVehicle', 'Vehicle'), value: sheet.quote.vehicleClassName },
            { label: t('web.contract.sumDistance', 'Distance'), value: t('web.contract.km', '{km} km', { km: sheet.quote.distanceKm }) },
            { label: t('web.contract.sumFee', 'Driver fee, held from you'), value: ghs(sheet.quote.quoteAmount, code), money: true },
          ]}
          confirm={t('web.contract.requestConfirm', 'Request the driver')}
          busy={request.isPending}
          onConfirm={() => {
            if (!request.isPending) request.mutate({ vehicleClassCode: sheet.quote.vehicleClassCode });
          }}
          onClose={() => setSheet(null)}
          error={failText(request.error)}
        />
      )}

      {sheet?.kind === 'hire' &&
        (() => {
          const d = sheet.driver;
          // Hiring prices the driver's own vehicle; the quote list has that price when the vehicle fits.
          const fee = quotes.find((q) => q.vehicleClassCode === d.vehicleClassCode)?.quoteAmount ?? null;
          return (
            <ConfirmSheet
              title={t('web.contract.hireSheetTitle', 'Hire {name}?', { name: d.name })}
              body={
                fee !== null
                  ? t(
                      'web.contract.hireSheetBody',
                      '{name} is offered the job first. If they accept, {fee} is held from your mobile money for them. It is paid when you confirm delivery. If they say no, we offer it to the nearest driver.',
                      { name: d.name, fee: ghs(fee, code) },
                    )
                  : t(
                      'web.contract.hireSheetBodyNoFee',
                      '{name} is offered the job first, at their vehicle’s price. If they accept, that fee is held from your mobile money for them. It is paid when you confirm delivery. If they say no, we offer it to the nearest driver.',
                      { name: d.name },
                    )
              }
              summary={[
                { label: t('web.contract.sumDriver', 'Driver'), value: d.name },
                { label: t('web.contract.sumVehicle', 'Vehicle'), value: d.vehicleClassName },
                ...(fee !== null ? [{ label: t('web.contract.sumFee', 'Driver fee, held from you'), value: ghs(fee, code), money: true }] : []),
              ]}
              confirm={t('web.contract.hireConfirm', 'Hire {name}', { name: d.name })}
              busy={request.isPending}
              onConfirm={() => {
                if (!request.isPending) request.mutate({ preferredDriverId: d.id });
              }}
              onClose={() => setSheet(null)}
              error={failText(request.error)}
            />
          );
        })()}
    </Card>
  );
}
