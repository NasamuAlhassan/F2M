import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, dateTime, ghs, intlLocale, type Rating, type Registries, type Verification } from '../api';
import { Glyph } from '../components/engrave';
import { ListCell, ListRow, ListSection, ListValueRow, RowIcon } from '../components/list';
import { MoneyState, type MoneyStateKind } from '../components/MoneyState';
import { PayInstructions } from '../components/PayInstructions';
import { RateCard, RatingLine } from '../components/Ratings';
import { ReleaseJob } from '../components/ReleaseJob';
import { VerificationBadge } from '../components/VerificationBadge';
import { ActionSheet, ConfirmSheet, SheetFrame, SuccessSheet } from '../components/Sheets';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  btnGhostCls,
  btnLargeCls,
  BusyLabel,
  ErrorStamp,
  errorText,
  FieldSet,
  FormField,
  fieldAria,
  fieldCls,
  GradeBadge,
  LoadGate,
  PageHeader,
  pillCls,
  pushNav,
  quietBtnCls,
  RadioCard,
  StateBadge,
  stateLabel,
  toast,
} from '../components/ui';
import { haptic } from '../lib/haptics';
import {
  CALL_CIRCLE_CLS,
  cropWord,
  currentJobKinds,
  DEAL_PATH,
  dealTone,
  DRIVER_PATH,
  driverFeeState,
  feeHeldForNextDriver,
  driverNext,
  driverStepLabel,
  FEE_MONEY_STATE,
  firstName,
  LANGUAGE_NAME,
  owedToBuyer,
  TONE_TEXT,
  TONE_TILE,
  useReceiptWindowHours,
  vehicleName,
  type ClaimReason,
  type DealActor,
  type DealEvent,
  type DealEventKind,
  type DealRole,
  type DealTone,
  type DealView,
  type DriverStep,
} from '../lib/deal';
import { CancelSearch } from '../components/CancelSearch';
import { NeedsSignal, sendDriverStep, useOutbox, withPending } from '../lib/outbox';
import { DriverWhereabouts, SaveSpot, ShareLocation } from '../components/Tracking';
import { InspectionCard } from '../components/InspectionCard';
import { AiTrail } from '../components/AiTrail';
import { useT } from '../lib/i18n';
import { deadline, useNowClock, type Deadline } from '../lib/time';
import { stagePace } from '../lib/stage';
import { ON_STAGE } from '../poll';

type T = ReturnType<typeof useT>['t'];

// The QR code library is loaded only when the record group scrolls into view:
// most visits never reach it, and a farmer's data bundle is not spent on it.
const QrTile = lazy(() => import('../components/QrImage').then((m) => ({ default: m.QrTile })));

/**
 * One sale, the same page for the buyer, the farmer and the driver: whose turn
 * it is, where the money is, and every step so far and still to come. The
 * same events reach a farmer on a basic phone by SMS and voice.
 *
 * D-060 layout (after Wallet order tracking), in the --measure column:
 * PageHeader "Sale", the status card, the money group, the timeline, the
 * people in the sale with a Contact menu, then the public record and its QR.
 */
export function DealPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const sample = import.meta.env.DEV ? params.get('sample') : null;
  const { t, code } = useT();
  // The driver board reads the same ['deal', id] entry for its active job, so
  // a step taken on either screen shows on both.
  const queryKey: QueryKey = sample ? ['deal', id, sample] : ['deal', id];

  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<DealView> => {
      if (sample) {
        const { DEAL_SAMPLES } = await import('../lib/dealFixtures');
        const found = DEAL_SAMPLES[sample];
        if (!found) throw new Error(`No sample called "${sample}". Try: ${Object.keys(DEAL_SAMPLES).join(', ')}.`);
        return found;
      }
      const view = await api<DealView>(`/api/deals/${id}`);
      // The server can answer without a farmer or a buyer (an account that was removed): the page reads their names everywhere.
      const people = view.people as { farmer: DealView['people']['farmer'] | null; buyer: DealView['people']['buyer'] | null; driver: DealView['people']['driver'] };
      return {
        ...view,
        people: {
          farmer: people.farmer ?? { name: '', district: null, region: null },
          buyer: people.buyer ?? { name: '', company: null },
          driver: people.driver,
        },
      };
    },
    refetchInterval: sample ? false : stagePace(15_000, ON_STAGE),
  });

  const pending = useOutbox();

  useEffect(() => {
    if (!query.data) return;
    const d = query.data.deal;
    document.title = `${d.quantityKg.toLocaleString(intlLocale(code))} kg ${cropWord(d.crop.name, code)} · Farm to Market`;
  }, [query.data, code]);

  // A saved copy must not outlive the person's right to see the sale (a job taken back).
  const gone = query.error instanceof ApiError && (query.error.status === 403 || query.error.status === 404);
  if (!query.data || gone) {
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={t('web.deal.pageTitle', 'Sale')} />
        <LoadGate
          isError={query.isError}
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
          label={t('web.deal.loadLabel', 'this sale')}
        />
      </div>
    );
  }
  return <DealBody view={withPending(query.data, pending)} sample={Boolean(sample)} queryKey={queryKey} />;
}

/** The registries (vehicle names), shared and cached with every other page. */
function useRegistries() {
  return useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries'), staleTime: 5 * 60_000 }).data;
}

/**
 * The header chip. The contract's state lags the road (a graded sale may be
 * parked or moving), so once the driver has set off or arrived, the latest of
 * those steps speaks; otherwise the contract's own state.
 */
function headerBadge(view: DealView, t: T): { state: string; label?: string } {
  const roadStates = ['FUNDS_HELD', 'PICKUP_CONFIRMED', 'GRADED', 'DISPUTED'];
  if (roadStates.includes(view.deal.state)) {
    // Only the job in hand: a cancelled earlier job's steps do not count.
    const last = currentJobKinds(view.timeline)
      .filter((k) => k === 'departed' || k === 'arrived')
      .at(-1);
    if (last === 'arrived') return { state: 'ARRIVED', label: t('web.deal.badgeArrived', 'Arrived') };
    if (last === 'departed') return { state: 'PICKED_UP', label: t('web.deal.badgeRoad', 'On the road') };
  }
  // The farmer is not told whether it has gone yet, so by hand it only reads "Cancelled" to them.
  const unsent = (view.money?.refundOwed ?? 0) > 0 || (view.viewer !== 'buyer' && view.money?.manualRail);
  if (view.deal.state === 'CANCELLED_REFUNDED' && unsent) return { state: 'CANCELLED' };
  return { state: view.deal.state };
}

function DealBody({ view, sample, queryKey }: { view: DealView; sample: boolean; queryKey: QueryKey }) {
  const { t, code } = useT();
  const { deal, people, viewer } = view;
  const back =
    viewer === 'buyer'
      ? { to: '/contracts', label: t('web.deal.backBuyer', 'All purchases') }
      : viewer === 'farmer'
        ? { to: '/farmer/dashboard', label: t('web.deal.backFarmer', 'Seller desk') }
        : { to: '/driver/jobs', label: t('web.deal.backDriver', 'Dispatch board') };
  const buyerName = people.buyer.company ?? people.buyer.name;
  const from = [firstName(people.farmer.name), people.farmer.district].filter(Boolean).join(', ');
  const badge = headerBadge(view, t);

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader
        title={t('web.deal.pageTitle', 'Sale')}
        back={back}
        summary={
          <>
            <p className="text-pretty">
              {t('web.deal.summaryLine', '{kg} kg {crop} from {from} to {to}', {
                kg: deal.quantityKg.toLocaleString(intlLocale(code)),
                crop: cropWord(deal.crop.name, code),
                from,
                to: buyerName,
              })}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <StateBadge state={badge.state} label={badge.label} />
              {deal.finalGrade && <GradeBadge grade={deal.finalGrade} />}
              <span className="serial whitespace-nowrap text-footnote text-[var(--label-secondary)]">{deal.lotCode}</span>
            </div>
          </>
        }
      />

      {sample && (
        <p className="mb-6 rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead text-[var(--label)]">
          {t('web.deal.sampleNote', 'Sample data for design. Buttons here do not send anything.')}
        </p>
      )}

      <NextStep view={view} sample={sample} queryKey={queryKey} />
      {!sample && view.viewer === 'buyer' && view.transport && (view.transport.state === 'REQUESTED' || view.transport.state === 'NO_DRIVER') && (
        <CancelSearch
          jobId={view.transport.jobId}
          contractId={view.deal.id}
          heldFee={feeHeldForNextDriver(view.transport.state, view.timeline) ? (view.transport.fee ?? null) : null}
          className="-mt-4 mb-4"
        />
      )}
      <DriverWhereabouts view={view} />
      {!sample && <SaveSpot view={view} queryKey={queryKey} />}
      {view.viewer === 'buyer' && <PayInstructions items={view.payInstructions} />}
      <MoneyCard view={view} />
      <InspectionCard view={view} sample={sample} queryKey={queryKey} />
      <AiTrail view={view} sample={sample} />
      <Timeline view={view} />
      <RateCard dealId={view.deal.id} ratings={view.ratings} queryKey={queryKey} sample={sample} />
      <PeopleCard view={view} />
      <RecordCard view={view} />
      {!sample && (
        <ListSection footer={t('web.deal.helpFooter', 'Something wrong with this sale? Tell F2M. A report does not move any money.')}>
          <ListRow to={`/help?contract=${view.deal.id}`} title={t('web.deal.getHelp', 'Get help')} />
        </ListSection>
      )}
    </div>
  );
}

/* ── The status card ───────────────────────────────────────────────────
   One white group (it replaces the D-048 dark fields): a 44px tile in the
   state's wash, a kicker, the status in Title 2, one Body sentence saying
   whose turn it is, the deadline in Subhead 600, then one 50px filled action,
   a gray second action, and a tinted call circle. */

function StatusCard({
  tone,
  glyph,
  kicker,
  live = false,
  title,
  children,
}: {
  tone: DealTone;
  glyph: string;
  kicker?: ReactNode;
  /** Someone is moving now: the kicker leads with the live dot in the state's hue. */
  live?: boolean;
  title: ReactNode;
  children?: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="certificate mb-8 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span aria-hidden className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-field ${TONE_TILE[tone]}`}>
          <Glyph name={glyph} strokeWidth={2} className="h-6 w-6" />
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          {kicker && (
            <p className="flex items-center gap-2 text-subhead font-semibold text-[var(--label-secondary)]">
              {live && <span aria-hidden className={`ember inline-block h-2 w-2 shrink-0 rounded-full bg-current ${TONE_TEXT[tone]}`} />}
              {kicker}
            </p>
          )}
          <h2 id={titleId} className="text-balance text-title2 text-[var(--label)]">
            {title}
          </h2>
        </div>
      </div>
      {children}
    </section>
  );
}

const statusBodyCls = 'mt-3 text-pretty text-body leading-relaxed text-[var(--label)]';
const statusNoteCls = 'mt-1 text-subhead leading-relaxed text-[var(--label-secondary)]';

/**
 * "By today 15:00 · in 40 minutes": time first, then how long. Red only in
 * the last hour of the viewer's own deadline; someone else's stays in the
 * label colour, because the viewer cannot act on it.
 */
function DueLine({ due, own }: { due: Deadline; own: boolean }) {
  return (
    <p className={`mt-3 flex items-start gap-1.5 text-subhead font-semibold ${own && due.soon ? 'text-[var(--red)]' : 'text-[var(--label)]'}`}>
      <Glyph name="clock" strokeWidth={2} className="mt-0.5 h-4 w-4 shrink-0" />
      {due.line}
    </p>
  );
}

/** Calling the other party: a 50px tinted circle beside the main action. */
function CallCircle({ name, phone }: { name: string; phone: string }) {
  const { t } = useT();
  return (
    <a
      href={`tel:${phone}`}
      aria-label={t('web.deal.callWho', 'Call {name}', { name })}
      className={CALL_CIRCLE_CLS}
    >
      <Glyph name="phone" strokeWidth={2} className="h-[22px] w-[22px]" />
    </a>
  );
}

/** The 50px gray second action, full width under the main one. */
const secondLargeCls = `${btnGhostCls} min-h-[50px] w-full px-6`;

/** A 409: the sale moved on while the person looked at it. */
const isConflict = (err: unknown): boolean => err instanceof ApiError && err.status === 409;

/* ── Who is who, from where the viewer stands ─────────────────────────── */

function useNames(view: DealView) {
  const { t } = useT();
  const { people, viewer } = view;
  const name = (role: DealActor): string => {
    if (role === viewer) return t('web.deal.you', 'You');
    if (role === 'buyer') return people.buyer.company ?? firstName(people.buyer.name);
    if (role === 'farmer') return firstName(people.farmer.name);
    if (role === 'driver') return people.driver ? firstName(people.driver.name) : t('web.deal.theDriver', 'The driver');
    if (role === 'f2m') return 'F2M';
    return '';
  };
  return { name, isYou: (role: DealActor) => role === viewer };
}

const buyerWord = (p: DealView['people']): string => p.buyer.company ?? firstName(p.buyer.name);

/** The glyph for the status tile, by what the step is about. */
const ACTION_GLYPH: Partial<Record<string, string>> = {
  answer_offer: 'speak',
  secure_payment: 'lock',
  arrange_pickup: 'route',
  finding_driver: 'driver',
  retry_transport: 'driver',
  securing_transport: 'lock',
  go_to_pickup: 'route',
  grade: 'camera',
  regrade: 'camera',
  review_grade: 'scale',
  deliver: 'route',
  confirm_receipt: 'basket',
  answer_claim: 'scale',
  review_claim: 'scale',
  await_inspection: 'scale',
  paying_balance: 'clock',
};

/* ── The next step: whose turn it is, and the buttons when it is yours ── */

function NextStep({ view, sample, queryKey }: { view: DealView; sample: boolean; queryKey: QueryKey }) {
  const { t, code } = useT();
  const cedi = (p: number) => ghs(p, code);
  const { name } = useNames(view);
  const hours = useReceiptWindowHours();
  const { next, viewer, deal, money, claims, people, transport } = view;
  const [sheet, setSheet] = useState<null | 'receive' | 'report' | 'accept' | 'refuse'>(null);
  const [done, setDone] = useState<null | { title: string; body: string }>(null);
  const act = useDealAction(view, sample, queryKey);
  const now = useNowClock(next?.dueAt ?? null);
  const finish = (title: string, body: string) => {
    setSheet(null);
    setDone({ title, body });
    haptic('success');
  };
  const closeSheet = () => {
    act.reset();
    setSheet(null);
  };
  // A 409 means the sale moved on under the sheet (the deal is being
  // refetched): close it so the card says what changed. Never retried. A
  // problem report closed this way says it was not sent, so the buyer knows
  // why what they typed is gone.
  const [reportLost, setReportLost] = useState(false);
  const sheetRef = useRef(sheet);
  useEffect(() => {
    sheetRef.current = sheet;
  });
  useEffect(() => {
    if (!act.error) {
      setReportLost(false);
      return;
    }
    if (isConflict(act.error)) {
      if (sheetRef.current === 'report') setReportLost(true);
      setSheet(null);
    }
  }, [act.error]);
  // The driver's own next tap comes from the job and their own steps, not
  // from whose turn the sale says it is: grading runs beside the trip.
  const drv = viewer === 'driver' && transport ? driverNext(transport.state, currentJobKinds(view.timeline)) : null;
  const actError = act.error ? act.say(act.error) : null;
  const cardError =
    actError && reportLost ? t('web.deal.reportNotSent', 'Your report was not sent. {why}', { why: actError }) : actError;
  const errorNode = cardError && !sheet ? <ErrorStamp message={cardError} onDismiss={() => act.reset()} className="mt-4" /> : null;
  const due = next?.dueAt ? deadline(next.dueAt, t, now, code) : null;
  const claim = next?.ref ? claims.find((c) => c.id === next.ref) : claims.find((c) => c.status === 'awaiting_farmer');
  const crop = cropWord(deal.crop.name, code);
  const mine = next?.actor === viewer;
  const badge = headerBadge(view, t);
  const tone = dealTone(badge.state);
  const statusWord = badge.label ?? stateLabel(badge.state, t);

  // The sheets live outside every branch below. Confirming moves the turn on
  // (to the farmer, to F2M, or to a closed sale), and the success sheet that
  // says where the money went must outlive that move.
  const sheets = (
    <>
      {mine && sheet === 'receive' && money && (
        <ConfirmSheet
          title={t('web.deal.receiveTitle', 'Confirm the {crop} arrived?', { crop })}
          body={t(
            'web.deal.receiveBody',
            'The balance of {amount} goes to {farmer}, and the driver is paid. You cannot report a problem after this.',
            { amount: cedi(money.stillHeld), farmer: firstName(people.farmer.name) },
          )}
          summary={[
            { label: t('web.deal.sumTo', 'To'), value: people.farmer.name },
            { label: t('web.deal.sumFor', 'For'), value: t('web.deal.title', '{kg} kg {crop}', { kg: deal.quantityKg.toLocaleString(intlLocale(code)), crop }) },
            { label: t('web.deal.sumBalance', 'Balance released'), value: cedi(money.stillHeld), money: true, total: true },
          ]}
          confirm={t('web.deal.receiveConfirm2', 'Confirm and release {amount}', { amount: cedi(money.stillHeld) })}
          busy={act.isPending}
          error={actError}
          onConfirm={() =>
            act.run({ kind: 'receive' }, () =>
              finish(
                t('web.deal.doneReceived', 'Confirmed. Thank you.'),
                t('web.deal.doneReceivedBody', '{farmer} is being paid the balance of {amount}, and the driver their fee. You will find the receipt under Payments.', {
                  farmer: firstName(people.farmer.name),
                  amount: cedi(money.stillHeld),
                }),
              ),
            )
          }
          onClose={closeSheet}
        />
      )}
      {mine && sheet === 'report' && money && (
        <ReportSheet
          view={view}
          busy={act.isPending}
          error={actError}
          onClose={closeSheet}
          onSend={(c) =>
            act.run({ kind: 'claim', ...c }, () =>
              finish(
                t('web.deal.doneClaim', 'Your report is sent'),
                t('web.deal.doneClaimBody', '{farmer} is called and asked to accept or refuse {amount} off. The rest of the money stays held until then.', {
                  farmer: firstName(people.farmer.name),
                  amount: cedi(c.deduction),
                }),
              ),
            )
          }
        />
      )}
      {mine && (sheet === 'accept' || sheet === 'refuse') && claim && (
        <ConfirmSheet
          title={
            sheet === 'accept'
              ? t('web.deal.acceptTitle', 'Accept {amount} off?', { amount: cedi(claim.proposedDeduction) })
              : t('web.deal.refuseTitle', 'Refuse the deduction?')
          }
          body={
            sheet === 'accept'
              ? t('web.deal.acceptBody', 'Your balance becomes {left}. It is sent to your mobile money straight away.', {
                  left: cedi(Math.max(0, (money?.stillHeld ?? 0) - claim.proposedDeduction)),
                })
              : t(
                  'web.deal.refuseBody',
                  'F2M will look at the photos from pickup and what both of you said, then decide. Your balance waits until then.',
                )
          }
          summary={
            sheet === 'accept'
              ? [
                  { label: t('web.deal.sumFrom', 'From'), value: name('buyer') },
                  { label: t('web.deal.sumOff', 'Taken off'), value: cedi(claim.proposedDeduction), money: true },
                  { label: t('web.deal.sumYouGet', 'Your balance'), value: cedi(Math.max(0, (money?.stillHeld ?? 0) - claim.proposedDeduction)), money: true, total: true },
                ]
              : undefined
          }
          tone={sheet === 'refuse' ? 'danger' : 'default'}
          confirm={
            sheet === 'accept'
              ? t('web.deal.acceptConfirm2', 'Accept {amount} off', { amount: cedi(claim.proposedDeduction) })
              : t('web.deal.refuseConfirm2', 'Refuse the deduction')
          }
          busy={act.isPending}
          error={actError}
          onConfirm={() => {
            const accept = sheet === 'accept';
            const left = cedi(Math.max(0, (money?.stillHeld ?? 0) - claim.proposedDeduction));
            act.run({ kind: 'answer', claimId: claim.id, accept }, () =>
              accept
                ? finish(t('web.deal.doneAccepted', 'Accepted'), t('web.deal.doneAcceptedBody', 'Your balance of {left} is on its way to your mobile money.', { left }))
                : finish(
                    t('web.deal.doneRefused', 'Refused'),
                    t('web.deal.doneRefusedBody', 'F2M will look at the photos from pickup and what both of you said, then decide. We will text you.'),
                  ),
            );
          }}
          onClose={closeSheet}
        />
      )}
      {done && <SuccessSheet title={done.title} body={done.body} reference={deal.lotCode} onClose={() => setDone(null)} />}
    </>
  );
  const withSheets = (node: ReactNode) => (
    <>
      {node}
      {sheets}
    </>
  );

  if (!next && !drv) {
    const settled = deal.state === 'SETTLED';
    // A payment that reached F2M after the order closed is owed back to the
    // buyer: until it goes back, "everyone has been paid" is not true for them.
    const owed = owedToBuyer(view);
    if (owed.owed) {
      return withSheets(
        <StatusCard
          tone="orange"
          glyph="clock"
          title={settled ? t('web.deal.doneTitle2', 'Sale complete') : t('web.deal.closedTitle2', 'This sale is closed')}
        >
          <p className={statusBodyCls}>
            {settled &&
              (people.driver
                ? t('web.deal.donePaidBoth', 'The farmer and the driver are paid.')
                : t('web.deal.donePaidFarmer', 'The farmer is paid.')) + ' '}
            {owed.amount <= 0
              ? t('web.deal.owedBodyPlain', 'F2M still owes you a late payment.')
              : owed.lateOnly
                ? t('web.deal.owedBody', 'F2M still owes you {amount} from a late payment.', { amount: cedi(owed.amount) })
                : t('web.deal.owedRefund', 'F2M owes you {amount} and will send it to your mobile money.', { amount: cedi(owed.amount) })}
          </p>
          {errorNode}
        </StatusCard>,
      );
    }
    return withSheets(
      <StatusCard
        tone={settled ? 'green' : 'gray'}
        glyph={settled ? 'check' : 'cross'}
        title={settled ? t('web.deal.doneTitle2', 'Sale complete') : t('web.deal.closedTitle2', 'This sale is closed')}
      >
        {settled && <p className={statusBodyCls}>{t('web.deal.doneBody', 'Everyone has been paid.')}</p>}
        {errorNode}
      </StatusCard>,
    );
  }

  const autoConfirmLine =
    next?.action === 'confirm_receipt' && due && !due.past
      ? viewer === 'farmer'
        ? t('web.deal.autoConfirmFarmerBy', 'If they do nothing, it confirms itself by {when} and your balance is sent.', { when: due.when })
        : viewer === 'driver'
          ? t('web.deal.autoConfirmDriverBy', 'If nobody answers, it confirms itself by {when} and your fee is sent.', { when: due.when })
          : t('web.deal.autoConfirmBy', 'If nobody answers, it confirms itself by {when}.', { when: due.when })
      : null;

  // showError is off under the driver's own step card, which already shows
  // the same error: one alert, not two.
  const waitingCard = (showError: boolean) =>
    next ? (
      <StatusCard
        tone={tone}
        glyph={ACTION_GLYPH[next.action] ?? 'clock'}
        live
        kicker={next.actor === 'system' || next.actor === 'f2m' ? t('web.deal.f2mLabel', 'F2M is on it') : t('web.deal.waitingLabel', 'Waiting')}
        title={statusWord}
      >
        <p className={statusBodyCls}>{WAITING_TEXT(t, view, name(next.actor), hours)}</p>
        {due && <DueLine due={due} own={mine} />}
        {autoConfirmLine && <p className={statusNoteCls}>{autoConfirmLine}</p>}
        {showError && errorNode}
      </StatusCard>
    ) : null;
  const waiting = waitingCard(true);

  // The driver: their own tap first, and whose turn the sale is on under it.
  if (viewer === 'driver' && (drv || next?.actor === 'driver')) {
    const gradingRuns = next && next.actor !== 'driver' && ['grade', 'regrade', 'review_grade'].includes(next.action);
    return withSheets(
      <>
        {drv ? (
          <DriverStepCard
            view={view}
            step={drv}
            act={act}
            note={gradingRuns ? t('web.deal.canSetOff', 'Grading is still running. You can set off.') : null}
          />
        ) : (
          <StatusCard tone={tone} glyph="route" kicker={t('web.deal.yourTurn', 'Your next step')} title={statusWord}>
            <p className={statusBodyCls}>{t('web.deal.drvBoardOnly', 'Your next step for this job is on the dispatch board.')}</p>
            {errorNode}
            <div className="mt-5">
              <Link to="/driver/jobs" viewTransition onClick={pushNav} className={btnLargeCls}>
                {t('web.deal.openBoard', 'Open the dispatch board')}
              </Link>
            </div>
          </StatusCard>
        )}
        {next && next.actor !== 'driver' && waitingCard(!drv)}
      </>,
    );
  }

  // Someone else's move: say whose, and by when.
  if (!next || !mine) return withSheets(waiting);

  // The viewer's move.
  let title: ReactNode = null;
  let body: ReactNode = null;
  let main: ReactNode = null;
  let second: ReactNode = null;
  let extra: ReactNode = null;
  let callee: { name: string; phone: string } | null = null;
  let cardTone: DealTone = tone;
  if (next.action === 'confirm_receipt' && money) {
    title = t('web.deal.arrivedTitle', 'Your {crop} has arrived', { crop });
    body = t(
      'web.deal.arrivedBody',
      'Check it, then confirm. If something is wrong, report it. Confirming sends {farmer} the balance of {amount}.',
      { farmer: firstName(people.farmer.name), amount: cedi(money.stillHeld) },
    );
    main = (
      <button type="button" className={`${btnLargeCls} min-w-0 flex-1`} onClick={() => setSheet('receive')}>
        {t('web.deal.confirmBtn', 'Confirm it arrived')}
      </button>
    );
    second = (
      <button type="button" className={secondLargeCls} onClick={() => setSheet('report')}>
        {t('web.deal.reportBtn', 'Report a problem')}
      </button>
    );
    if (people.driver?.phone) callee = { name: firstName(people.driver.name), phone: people.driver.phone };
  } else if (next.action === 'answer_claim' && claim) {
    cardTone = 'red';
    title = t('web.deal.claimTitle', '{buyer} reports a problem', { buyer: name('buyer') });
    body = t('web.deal.claimBody', '{reason}. They ask for {amount} off.', {
      reason: REASON_LABEL(t, claim.reason),
      amount: cedi(claim.proposedDeduction),
    });
    if (claim.note) {
      extra = (
        <blockquote className="mt-3 rounded-field bg-[var(--bg-cell-nested)] px-4 py-3 text-callout leading-relaxed text-[var(--label)]">“{claim.note}”</blockquote>
      );
    }
    main = (
      <button type="button" className={`${btnLargeCls} min-w-0 flex-1`} onClick={() => setSheet('accept')}>
        {t('web.deal.acceptClaimBtn', 'Accept {amount} off', { amount: cedi(claim.proposedDeduction) })}
      </button>
    );
    second = (
      <button type="button" className={secondLargeCls} onClick={() => setSheet('refuse')}>
        {t('web.deal.refuseClaimBtn', 'Refuse')}
      </button>
    );
    if (people.buyer.phone) callee = { name: buyerWord(people), phone: people.buyer.phone };
  } else if (next.action === 'secure_payment' && viewer === 'buyer') {
    // There is no "pay" button. F2M either asks the buyer's mobile money (retries
    // once, then cancels) or, on the manual rail, the buyer sends it themselves
    // and "How to pay" says where. The amount includes F2M's fee.
    const due2pay = money?.buyerPays ?? money?.total ?? deal.total ?? 0;
    const hold = cedi(due2pay);
    const manual = !!view.payInstructions?.length;
    const failed = deal.state === 'FUNDING_FAILED';
    if (failed) cardTone = 'red';
    title = failed
      ? t('web.deal.payFailedTitle', 'The payment did not go through')
      : manual
        ? t('web.deal.sendTitle', 'Send your payment by mobile money')
        : t('web.deal.approveTitle', 'Approve the payment on your phone');
    body = manual
      ? failed
        ? t('web.deal.sendAgain', 'F2M did not receive it. Check "How to pay" and send it again.')
        : t('web.deal.sendPay', 'Send {amount} to F2M with the reference shown under "How to pay".', { amount: hold })
      : failed
      ? t('web.deal.payFailedBody2', 'F2M asks your MoMo once more automatically. If that fails too, the sale is cancelled and nothing is charged.')
      : t('web.deal.approvePay', 'F2M has asked your mobile money for GHS {hold}. Approve it when your phone asks for your PIN.', {
          hold: hold.replace(/^GHS\s*/, ''),
        });
    extra = (
      <MoneyState
        className="mt-3"
        state="moving"
        amount={due2pay || null}
        label={
          failed
            ? t('web.deal.mNotTaken', 'Not taken yet')
            : manual
              ? t('web.deal.mWaitingYou', 'Waiting for your payment')
              : t('web.deal.mToF2m', 'On its way to F2M')
        }
      />
    );
  } else if (OLDER_PAGE_STEPS[next.action]) {
    const step = OLDER_PAGE_STEPS[next.action]!;
    // A model's REJECT waits for the farmer: nothing paid yet, and the inspector is asked for on this page.
    const rejectWaits = next.action === 'review_grade' && deal.finalGrade === 'REJECT';
    title = rejectWaits ? t('web.deal.rejectPendingTitle', 'AI marked your produce Reject') : step.title(t, deal.finalGrade);
    body =
      next.action === 'retry_transport' && feeHeldForNextDriver(view.transport?.state, view.timeline)
        ? t('web.deal.retryHeldBody', 'Your driver fee is still held, so there is nothing more to pay. Try again, or collect it yourself and the fee is refunded.')
        : rejectWaits
          ? t(
              'web.deal.rejectPendingBody',
              'Nothing is paid yet. If you disagree, ask for an inspector on this page before the time runs out. If not, the buyer is refunded and your produce is listed again.',
            )
          : step.body(t);
    main = (
      <Link to={viewer === 'farmer' ? '/farmer/dashboard' : `/contracts/${deal.id}`} viewTransition onClick={pushNav} className={`${btnLargeCls} min-w-0 flex-1`}>
        {step.button(t)}
      </Link>
    );
  } else if (next.action === 'answer_offer') {
    title = t('web.deal.offerTitle', '{buyer} made you an offer', { buyer: name('buyer') });
    body = t('web.deal.offerBody', 'Answer it on your desk, or by phone.');
    main = (
      <Link to="/farmer/dashboard" viewTransition onClick={pushNav} className={`${btnLargeCls} min-w-0 flex-1`}>
        {t('web.deal.offerBtn', 'Open my offers')}
      </Link>
    );
  } else {
    return withSheets(waiting);
  }

  return withSheets(
    <StatusCard tone={cardTone} glyph={ACTION_GLYPH[next.action] ?? 'clock'} kicker={t('web.deal.yourTurn', 'Your next step')} title={title}>
      {body && <p className={statusBodyCls}>{body}</p>}
      {extra}
      {due && <DueLine due={due} own />}
      {next.action === 'confirm_receipt' && due && !due.past && money && (
        <p className={statusNoteCls}>
          {t('web.deal.autoConfirmYouBy', 'If you do nothing, it confirms itself by {when} and {farmer} is paid.', {
            when: due.when,
            farmer: firstName(people.farmer.name),
          })}
        </p>
      )}
      {errorNode}
      {(main || callee) && (
        <div className="mt-5 flex flex-col gap-3">
          <div className="flex items-center gap-3">
            {main}
            {callee && <CallCircle name={callee.name} phone={callee.phone} />}
          </div>
          {second}
        </div>
      )}
    </StatusCard>,
  );
}

const DRIVER_STEPS: Record<
  DriverStep,
  {
    title: (t: T, p: DealView['people'], crop: string) => string;
    body: (t: T, p: DealView['people'], hours: number | null) => string;
    glyph: string;
  }
> = {
  at_pickup: {
    title: (t, p) => {
      const place = p.farmer.district ?? p.farmer.region;
      return place
        ? t('web.deal.drvPickupTitle', 'Go to {farmer} in {place}', { farmer: firstName(p.farmer.name), place })
        : t('web.deal.drvPickupTitleNoPlace', 'Go to {farmer}', { farmer: firstName(p.farmer.name) });
    },
    body: (t, p) => t('web.deal.drvPickupBody2', 'Tap when you reach the farm. {farmer} gets a text that you are there.', { farmer: firstName(p.farmer.name) }),
    glyph: 'route',
  },
  loaded: {
    title: (t, _p, crop) => t('web.deal.drvLoadTitle', 'Load the {crop}', { crop }),
    body: (t) => t('web.deal.drvLoadBody', 'Count the bags as they go on. Tap when everything is loaded.'),
    glyph: 'basket',
  },
  departed: {
    title: (t, p) => t('web.deal.drvDepartTitle', 'Set off for {buyer}', { buyer: buyerWord(p) }),
    body: (t) => t('web.deal.drvDepartBody', 'The buyer is told you are on the way.'),
    glyph: 'route',
  },
  arrived: {
    title: (t, p) => t('web.deal.drvArriveTitle', 'Deliver to {buyer}', { buyer: buyerWord(p) }),
    body: (t, _p, hours) =>
      hours
        ? t('web.deal.drvArriveBody2', 'Tap when you arrive. You are paid when they confirm, or after {hours} hours.', { hours })
        : t('web.deal.drvArriveBodyNoHours', 'Tap when you arrive. You are paid when they confirm, or automatically if they do not answer in time.'),
    glyph: 'route',
  },
};

/** The driver's one next tap, with a call button for the person at this stage and directions to the farm. */
function DriverStepCard({ view, step, act, note }: { view: DealView; step: DriverStep; act: DealActionApi; note: string | null }) {
  const { t, code } = useT();
  const hours = useReceiptWindowHours();
  const navigate = useNavigate();
  const { people, deal } = view;
  const [confirmArrive, setConfirmArrive] = useState(false);
  const crop = cropWord(deal.crop.name, code);
  const s = DRIVER_STEPS[step];
  const atFarm = step === 'at_pickup' || step === 'loaded';
  const buyer = buyerWord(people);
  const callee = atFarm ? { name: firstName(people.farmer.name), phone: people.farmer.phone } : { name: buyer, phone: people.buyer.phone };
  const place = atFarm ? [people.farmer.district, people.farmer.region].filter(Boolean).join(', ') : '';
  const busy = act.isPending && act.variables?.kind === 'driver';
  const errorMsg = act.error ? act.say(act.error) : null;
  // A 409: the job moved on under the sheet; the card says what changed.
  useEffect(() => {
    if (isConflict(act.error)) setConfirmArrive(false);
  }, [act.error]);

  return (
    <StatusCard tone={dealTone(view.transport?.state ?? deal.state)} glyph={s.glyph} kicker={t('web.deal.yourTurn', 'Your next step')} title={s.title(t, people, crop)}>
      <p className={statusBodyCls}>{s.body(t, people, hours)}</p>
      {note && <p className="mt-2 text-subhead font-semibold text-[var(--label)]">{note}</p>}
      {errorMsg && !confirmArrive && <ErrorStamp message={errorMsg} onDismiss={() => act.reset()} className="mt-4" />}
      <div className="mt-5 flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            className={`${btnLargeCls} min-w-0 flex-1`}
            disabled={act.isPending}
            aria-busy={busy || undefined}
            onClick={() => (step === 'arrived' ? setConfirmArrive(true) : act.run({ kind: 'driver', step }))}
          >
            <BusyLabel busy={busy && !confirmArrive} label={driverStepLabel(t, step)} />
          </button>
          {callee.phone && <CallCircle name={callee.name} phone={callee.phone} />}
        </div>
        {place && (
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${place}, Ghana`)}`}
            target="_blank"
            rel="noopener noreferrer"
            className={`${quietBtnCls} gap-1.5 self-start`}
          >
            <Glyph name="route" strokeWidth={2} className="h-[1.1em] w-[1.1em]" />
            {t('web.deal.directions', 'Directions')}
          </a>
        )}
        {(view.transport?.state === 'FUNDS_HELD' || view.transport?.state === 'PICKED_UP') && <ShareLocation jobId={view.transport.jobId} />}
        {view.transport?.state === 'FUNDS_HELD' && atFarm && (
          <ReleaseJob
            jobId={view.transport.jobId}
            contractId={view.deal.id}
            load={t('web.deal.title', '{kg} kg {crop}', { kg: deal.quantityKg.toLocaleString(intlLocale(code)), crop })}
            fee={view.transport.fee ?? null}
            onReleased={() => navigate('/driver/jobs')}
          />
        )}
      </div>
      {confirmArrive && (
        <ConfirmSheet
          title={t('web.deal.arriveSheetTitle', 'Tell {buyer} you have arrived?', { buyer })}
          body={t('web.deal.arriveSheetBody', "This starts {buyer}'s check. You are paid when they confirm.", { buyer })}
          summary={[
            { label: t('web.deal.sumLoad', 'Load'), value: t('web.deal.title', '{kg} kg {crop}', { kg: deal.quantityKg.toLocaleString(intlLocale(code)), crop }) },
            { label: t('web.deal.sumTo', 'To'), value: buyer },
            ...(view.transport?.fee != null ? [{ label: t('web.deal.yourFee', 'Your fee'), value: ghs(view.transport.fee, code), money: true }] : []),
          ]}
          confirm={driverStepLabel(t, 'arrived')}
          busy={busy}
          error={errorMsg}
          onConfirm={() => act.run({ kind: 'driver', step: 'arrived' }, () => setConfirmArrive(false))}
          onClose={() => {
            act.reset();
            setConfirmArrive(false);
          }}
        />
      )}
    </StatusCard>
  );
}

/** Steps whose controls still live on the contract page or the seller desk. */
const OLDER_PAGE_STEPS: Partial<Record<string, { title: (t: T, grade: string | null) => string; body: (t: T) => string; button: (t: T) => string }>> = {
  arrange_pickup: {
    title: (t) => t('web.deal.pickupTitle', 'Arrange the pickup'),
    body: (t) => t('web.deal.pickupBody', 'Ask F2M to find a driver on this road, or collect it yourself.'),
    button: (t) => t('web.deal.openRecord', 'Open the full record'),
  },
  retry_transport: {
    title: (t) => t('web.deal.retryTitle', 'No driver took the job yet'),
    body: (t) => t('web.deal.retryBody', 'Try again, or collect it yourself.'),
    button: (t) => t('web.deal.openRecord', 'Open the full record'),
  },
  grade: {
    title: (t) => t('web.deal.gradeTitle', 'Grade the produce'),
    body: (t) => t('web.deal.gradeBody', 'Add the photos from pickup. The grade sets the final price.'),
    button: (t) => t('web.deal.openRecord', 'Open the full record'),
  },
  regrade: {
    title: (t) => t('web.deal.regradeTitle', 'The farmer questioned the grade'),
    body: (t) => t('web.deal.regradeBody', 'Add clearer photos so the produce can be graded again.'),
    button: (t) => t('web.deal.openRecord', 'Open the full record'),
  },
  review_grade: {
    title: (t, grade) => t('web.deal.reviewGradeTitle', 'Your produce was graded {grade}', { grade: grade ?? '' }),
    body: (t) => t('web.deal.reviewGradeBody', 'If you think the grade is wrong, you can question it before the time runs out.'),
    button: (t) => t('web.deal.openDesk', 'Open my desk'),
  },
};

/** Someone else's turn, said from where the viewer stands. */
function WAITING_TEXT(t: T, view: DealView, who: string, hours: number | null): string {
  const { viewer, people, deal } = view;
  const action = view.next?.action ?? '';
  const farmerName = people.farmer.name;
  const buyerName = buyerWord(people);
  const done = new Set(currentJobKinds(view.timeline));
  switch (action) {
    case 'secure_payment':
      if (deal.state === 'FUNDING_FAILED') {
        return viewer === 'farmer'
          ? t(
              'web.deal.waitPayFailedFarmer',
              "{buyer}'s payment did not go through. F2M asks once more. If that fails too, the sale is cancelled and your produce stays yours.",
              { buyer: buyerName },
            )
          : t('web.deal.waitPayFailed', "{buyer}'s payment did not go through. F2M asks once more automatically.", { buyer: buyerName });
      }
      return viewer === 'farmer'
        ? t('web.deal.waitPayFarmer', 'Waiting for {buyer} to approve the payment on their phone. Keep the produce until F2M holds the money.', {
            buyer: buyerName,
          })
        : t('web.deal.waitPay2', 'Waiting for {buyer} to approve the payment on their phone', { buyer: buyerName });
    case 'arrange_pickup':
      return t('web.deal.waitArrange', 'Waiting for {who} to arrange the pickup', { who: buyerName });
    case 'retry_transport':
      return t('web.deal.waitRetry', 'No driver yet. Waiting for {who} to try again', { who: buyerName });
    case 'finding_driver':
      if (feeHeldForNextDriver(view.transport?.state, view.timeline))
        return viewer === 'buyer'
          ? t('web.deal.waitAnotherYou', 'Finding another driver. Your fee is still held, so there is nothing more to pay.')
          : t('web.deal.waitAnother', 'Finding another driver');
      return t('web.deal.waitFinding', 'Finding a driver who works this road');
    case 'securing_transport':
      return viewer === 'driver'
        ? t('web.deal.waitSecuringYou', 'You took the job. We are holding your fee before you load.')
        : t('web.deal.waitSecuring', 'A driver took the job. Their fee is being held');
    case 'go_to_pickup':
      return done.has('at_pickup')
        ? t('web.deal.waitAtFarm', '{who} is at the farm', { who })
        : t('web.deal.waitGoPickup', '{who} is on the way to the farm', { who });
    case 'grade':
    case 'regrade':
      return t('web.deal.waitGrade', 'Waiting for the produce to be graded');
    case 'review_grade':
      if (deal.finalGrade === 'REJECT')
        return t('web.deal.waitRejectPending', 'AI marked it Reject. The money stays held while {who} may ask for an inspector', { who: firstName(farmerName) });
      return t('web.deal.waitReviewGrade', '{who} can question the grade until the time runs out', { who: firstName(farmerName) });
    case 'deliver':
      return t('web.deal.waitDeliver', 'On the road to {buyer}', { buyer: buyerName });
    case 'paying_balance':
      return t('web.deal.waitPaying', 'The balance is being sent to {farmer}', { farmer: firstName(farmerName) });
    case 'confirm_receipt':
      if (viewer !== 'driver') return t('web.deal.waitReceipt', 'Waiting for {who} to confirm it arrived', { who });
      // With a due time on screen, the lines under this one say when; the
      // hours clause would only repeat it. Without the configured hours, say
      // it without a number rather than guess.
      return view.next?.dueAt || !hours
        ? t('web.deal.waitReceiptDriverDue', 'Arrived. Waiting for {buyer} to confirm. You are paid when they do.', { buyer: buyerName })
        : t('web.deal.waitReceiptDriver', 'Arrived. Waiting for {buyer} to confirm. You are paid when they do, or after {hours} hours.', {
            buyer: buyerName,
            hours,
          });
    case 'answer_claim':
      return t('web.deal.waitClaim', 'Waiting for {who} to answer the problem report', { who });
    case 'review_claim':
      return t('web.deal.waitReview', 'F2M is looking at the problem report and will decide');
    case 'await_inspection':
      return t('web.deal.waitInspection', 'An independent inspector will grade the produce');
    case 'answer_offer':
      return t('web.deal.waitOffer', 'Waiting for {who} to answer your offer', { who: firstName(farmerName) });
    default:
      return t('web.deal.waitOther', 'Waiting for {who}', { who });
  }
}

/* ── Money: line items, each with where it is ──────────────────────────── */

/** An amount with its state chip, for a row's trailing edge. The figure counts up when it changes while open. */
function MoneyTrail({ amount, state, label, struck = false }: { amount: number; state: MoneyStateKind; label?: string; struck?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      <Amount
        value={amount}
        className={
          struck
            ? 'serial text-body font-semibold text-[var(--label-secondary)] line-through decoration-1'
            : 'serial text-body font-semibold text-[var(--label)]'
        }
      />
      <MoneyState state={state} amount={null} label={label} />
    </span>
  );
}

function MoneyCard({ view }: { view: DealView }) {
  const { t, code } = useT();
  const cedi = (p: number) => ghs(p, code);
  const hours = useReceiptWindowHours();
  const { money, viewer, people, deal } = view;
  const crop = cropWord(deal.crop.name, code);
  const kg = deal.quantityKg.toLocaleString(intlLocale(code));

  if (!money) {
    // The driver sees their own fee, not the price of the produce, and where
    // it is: being held, held, on its way, paid, or not owed.
    const fee = view.transport?.fee;
    if (viewer !== 'driver' || fee == null || !view.transport) return null;
    const buyer = buyerWord(people);
    const where = driverFeeState(view.transport.state, currentJobKinds(view.timeline));
    const note =
      where === 'securing'
        ? t('web.deal.feeSecuring', 'Being held now. Do not load until this says held.')
        : where === 'held'
          ? hours
            ? t('web.deal.feeHeldNote', 'Paid to you when {buyer} confirms it arrived, or {hours} hours after delivery if they do not answer.', {
                buyer,
                hours,
              })
            : t('web.deal.feeHeldNoteNoHours', 'Paid to you when {buyer} confirms it arrived, or automatically if they do not answer in time.', { buyer })
          : where === 'sending'
            ? t('web.deal.feeSending', 'Released. On its way to your mobile money.')
            : where === 'paid'
              ? t('web.deal.feePaid', 'Paid to your mobile money.')
              : t('web.deal.feeCancelled', 'This job was cancelled. Nothing is owed.');
    const label =
      where === 'securing'
        ? t('web.deal.feeNotHeld', 'Not held yet')
        : where === 'held'
          ? t('web.deal.feeHeld', 'Fee held')
          : where === 'cancelled'
            ? t('web.deal.feeNotOwed', 'Not paid: job cancelled')
            : undefined;
    return (
      <ListSection header={t('web.deal.yourFee', 'Your fee')}>
        <ListRow
          record
          title={t('web.deal.feeRow', 'Delivery of {kg} kg {crop}', { kg, crop })}
          subtitle={note}
          trailing={<MoneyTrail amount={fee} state={FEE_MONEY_STATE[where]} label={label} struck={where === 'cancelled'} />}
        />
        {view.transport.jobCode && <ListRow title={t('web.deal.jobRef', 'Job reference')} trailing={<span className="serial text-body text-[var(--label-secondary)]">{view.transport.jobCode}</span>} />}
      </ListSection>
    );
  }

  const lineItem = (
    <ListRow
      record
      title={t('web.deal.lineItem', '{crop}, {kg} kg', { crop: deal.crop.name, kg })}
      subtitle={
        ['OFFERED', 'ACCEPTED', 'FUNDING_FAILED'].includes(deal.state)
          ? t('web.deal.moneyPrice', '{price}/kg', { price: cedi(deal.pricePerKg ?? 0) })
          : t('web.deal.moneySub', '{price}/kg · advance {advance} at pickup, the rest on arrival', {
              price: cedi(deal.pricePerKg ?? 0),
              advance: cedi(money.advance),
            })
      }
    />
  );
  // The receipt ends on its total (Title 3 over a hairline), as Wallet does.
  // Only the buyer pays F2M's service fee, and only when the pilot charges one: the farmer keeps her
  // full price and never sees it. With a fee the receipt is produce + fee = what the buyer pays.
  const fee = viewer === 'buyer' ? (money.platformFee ?? 0) : 0;
  const totalRow =
    fee > 0 ? (
      <>
        <ListValueRow label={t('web.deal.goodsRow', 'Produce')} value={cedi(money.total)} money />
        <ListValueRow label={t('web.deal.serviceFee', 'F2M service fee')} value={cedi(fee)} money />
        <ListValueRow label={t('web.deal.youPay', 'You pay')} value={cedi(money.buyerPays ?? money.total + fee)} money total />
      </>
    ) : (
      <ListValueRow label={t('web.deal.total', 'Total')} value={cedi(money.total)} money total />
    );

  // Before F2M holds anything: the money is asked for, not held, and says so.
  if (['OFFERED', 'ACCEPTED', 'FUNDING_FAILED'].includes(deal.state)) {
    const failed = deal.state === 'FUNDING_FAILED';
    const asked = deal.state === 'ACCEPTED';
    const buyer = buyerWord(people);
    return (
      <ListSection header={t('web.deal.moneyTitle', 'The money')}>
        {lineItem}
        <ListRow
          title={t('web.deal.paymentRow', 'Payment')}
          subtitle={
            failed
              ? viewer === 'buyer'
                ? t('web.deal.mFailedNoteBuyer', 'Nothing was charged. F2M asks your MoMo once more.')
                : t('web.deal.mFailedNote', 'Nothing is held yet. F2M asks {buyer} once more.', { buyer })
              : asked
                ? viewer === 'buyer'
                  ? view.payInstructions?.length
                    ? t('web.deal.mSendNoteBuyer', 'Send it by mobile money. F2M then holds it until the produce arrives.')
                    : t('web.deal.mAskedNoteBuyer', 'Approve it on your phone. F2M then holds it until the produce arrives.')
                  : t('web.deal.mAskedNoteFarmer', 'Not held yet. Keep the produce until this says held.')
                : undefined
          }
          trailing={
            <MoneyState
              state="moving"
              amount={null}
              label={
                failed
                  ? t('web.deal.mNotTaken', 'Not taken yet')
                  : asked
                    ? viewer === 'buyer'
                      ? view.payInstructions?.length
                        ? t('web.deal.mWaitingYou', 'Waiting for your payment')
                        : t('web.deal.mToF2m', 'On its way to F2M')
                      : t('web.deal.mFromBuyer', 'Being collected from {buyer}', { buyer })
                    : t('web.deal.mNotAsked', 'Not asked for yet')
              }
            />
          }
        />
        {totalRow}
      </ListSection>
    );
  }

  const farmer = firstName(people.farmer.name);
  const buyer = buyerWord(people);
  // A late payment F2M owes back to the buyer sits outside the order's total.
  const owed = owedToBuyer(view);
  // Settled money reads solid; money on its way and money held say so, and
  // held money says what releases it. Held is never counted as paid.
  const parts: Array<{ key: string; amount: number; bar: string; state: MoneyStateKind; chip?: string; label: string; note: string | null }> = [
    {
      key: 'paid',
      amount: money.paidToFarmer,
      bar: 'bg-[var(--green)]',
      state: 'paid' as const,
      label: viewer === 'farmer' ? t('web.deal.mPaidYou', 'Paid to you') : t('web.deal.mPaid', 'Paid to {farmer}', { farmer }),
      note: null,
    },
    {
      key: 'way',
      amount: money.onTheWay,
      bar: 'bg-[var(--blue)]',
      state: 'moving' as const,
      label: viewer === 'farmer' ? t('web.deal.mWayYou', 'On its way to you') : t('web.deal.mWay', 'On its way to {farmer}', { farmer }),
      note: t('web.deal.mWayNote', 'Usually within minutes'),
    },
    {
      key: 'held',
      // An agreed deduction is still held until the order settles, but it is not the farmer's: it shows as "Taken off" below.
      amount: Math.max(0, money.stillHeld - money.deduction),
      bar: 'bg-[var(--orange)]',
      state: 'held' as const,
      chip: viewer === 'farmer' ? undefined : t('web.deal.chipHeld', 'Held'),
      label: viewer === 'farmer' ? t('web.deal.mHeldYou', 'Held for you by F2M') : t('web.deal.mHeld', 'Held by F2M'),
      note:
        viewer === 'farmer'
          ? t('web.deal.mHeldNoteFarmer', 'Sent to you when {buyer} confirms it arrived', { buyer })
          : t('web.deal.mHeldNote', 'Released to {farmer} when you confirm it arrived', { farmer }),
    },
    {
      key: 'off',
      amount: money.deduction,
      bar: 'bg-[var(--red)]',
      state: 'cancelled' as const,
      chip: t('web.deal.chipOff', 'Taken off'),
      label: t('web.deal.mOff', 'Taken off for a problem'),
      note: null,
    },
  ].filter((p) => p.amount > 0);

  return (
    <ListSection header={t('web.deal.moneyTitle', 'The money')}>
      {lineItem}
      {parts.length > 1 && (
        <ListCell>
          <div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-[var(--fill-strong)]" aria-hidden>
            {parts.map((p) => (
              <span
                key={p.key}
                className={`${p.bar} h-full transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]`}
                style={{ width: `${(p.amount / Math.max(1, money.total)) * 100}%` }}
              />
            ))}
          </div>
        </ListCell>
      )}
      {parts.map((p) => (
        <ListRow
          key={p.key}
          title={p.label}
          subtitle={p.note ?? undefined}
          trailing={<MoneyTrail amount={p.amount} state={p.state} label={p.chip} struck={p.key === 'off'} />}
        />
      ))}
      {totalRow}
      {owed.owed && (
        <ListRow
          title={t('web.deal.mOwedYou', 'Owed back to you')}
          subtitle={
            owed.lateOnly
              ? t('web.deal.mOwedNote', 'A payment that arrived after this order closed. Not part of the total.')
              : t('web.deal.mOwedRefundNote', 'F2M will send it to your mobile money.')
          }
          trailing={
            owed.amount > 0 ? (
              <MoneyTrail amount={owed.amount} state="held" label={t('web.deal.chipOwed', 'Held by F2M')} />
            ) : (
              <MoneyState state="held" amount={null} label={t('web.deal.chipOwed', 'Held by F2M')} />
            )
          }
        />
      )}
    </ListSection>
  );
}

/* ── The story so far, and the steps still ahead ───────────────────────── */

function Timeline({ view }: { view: DealView }) {
  const { t, tn, code } = useT();
  const words = useEventWords(view);
  const { viewer } = view;

  // Notices (an SMS, a call) belong under the step that caused them.
  // Paired records (loaded + collected, arrived + delivered) show once, and a
  // run of pickup photos reads as one line.
  const kinds = new Set(view.timeline.map((e) => e.kind));
  const steps: Array<{ event: DealEvent; notices: DealEvent[]; photos: number }> = [];
  for (const e of [...view.timeline].sort((a, b) => a.at - b.at)) {
    // The server already keeps money and the haggle from the driver; this is a second guard.
    if (viewer === 'driver' && ((MONEY_KINDS.has(e.kind) && e.kind !== 'driver_paid') || DRIVER_HIDDEN.has(e.kind))) continue;
    // A late payment owed back is the buyer's business only (the server hides it too).
    if (e.kind === 'late_payment_owed' && viewer !== 'buyer') continue;
    if (e.kind === 'collected' && kinds.has('loaded')) continue;
    if (e.kind === 'delivered' && kinds.has('arrived')) continue;
    const prev = steps[steps.length - 1];
    if (e.kind === 'notice_sent' && prev) prev.notices.push(e);
    else if (e.kind === 'photo_added' && prev?.event.kind === 'photo_added') prev.photos += 1;
    else steps.push({ event: e, notices: [], photos: e.kind === 'photo_added' ? 1 : 0 });
  }
  // Steps present on first paint are the story so far; steps that arrive
  // while the page is open draw in, and a screen reader hears them.
  const seen = useRef<Map<string, number> | null>(null);
  const nowMs = Date.now();
  const isNew = (id: string) => {
    if (!seen.current) return false;
    const at = seen.current.get(id);
    return at === undefined || nowMs - at < 900;
  };
  const arrived = steps.filter((s) => isNew(s.event.id)).at(-1);
  useEffect(() => {
    const first = !seen.current;
    seen.current ??= new Map();
    for (const s of steps) if (!seen.current.has(s.event.id)) seen.current.set(s.event.id, first ? 0 : Date.now());
  });
  const [showAll, setShowAll] = useState(false);
  const KEEP = 4;
  const hidden = showAll ? 0 : Math.max(0, steps.length - KEEP);
  const shown = steps.slice(hidden);

  const reached = new Set(view.timeline.map((e) => e.kind));
  // Back in the search (a driver left): taking the job is still ahead, whoever did it before.
  if (view.transport && ['REQUESTED', 'NO_DRIVER'].includes(view.transport.state)) {
    reached.delete('driver_assigned');
    reached.delete('at_pickup');
  }
  const lastIdx = Math.max(-1, ...DEAL_PATH.map((k, i) => (reached.has(k) ? i : -1)));
  const closed = ['SETTLED', 'CANCELLED', 'CANCELLED_REFUNDED'].includes(view.deal.state);
  // The driver's Next is always their own tap, the one NextStep shows: grading
  // runs beside the trip, so a loaded driver's Next is "You set off", not "Graded".
  const jobKinds = new Set(currentJobKinds(view.timeline));
  const drv = viewer === 'driver' && view.transport ? driverNext(view.transport.state, jobKinds) : null;
  const isDone = (k: DealEventKind) => (DRIVER_STEP_KINDS.has(k) ? jobKinds.has(k) : reached.has(k));
  const ahead = closed
    ? []
    : drv
      ? DEAL_PATH.slice(DEAL_PATH.indexOf(drv))
          .filter((k) => !MONEY_KINDS.has(k) && !isDone(k))
          .slice(0, 4)
      : DEAL_PATH.slice(lastIdx + 1)
          .filter((k) => !(viewer === 'driver' && MONEY_KINDS.has(k)))
          .slice(0, 4);
  // The current step breathes in the state's hue (waiting reads orange).
  const tone = dealTone(headerBadge(view, t).state);
  const currentHue = TONE_TEXT[tone === 'gray' || tone === 'green' ? 'orange' : tone];

  return (
    <ListSection header={t('web.deal.timelineTitle', 'What has happened')}>
      <ListCell className="pt-4">
        {hidden > 0 && (
          <button type="button" onClick={() => setShowAll(true)} className={`${quietBtnCls} -ml-3 -mt-2 mb-2`}>
            {tn('web.deal.showEarlierN', hidden, { one: 'Show {count} earlier step', other: 'Show {count} earlier steps' })}
          </button>
        )}
        <p aria-live="polite" className="sr-only">
          {arrived && arrived.event.kind !== 'photo_added' ? words(arrived.event).title : ''}
        </p>
        <ol>
          {shown.map(({ event, notices, photos }, i) => {
            const w =
              event.kind === 'photo_added'
                ? {
                    title:
                      photos === 1
                        ? t('web.deal.evPhoto', 'A photo was taken at pickup')
                        : tn('web.deal.evPhotosN', photos, { one: '{count} photo was taken at pickup', other: '{count} photos were taken at pickup' }),
                  }
                : words(event);
            const lastShown = i === shown.length - 1;
            const last = lastShown && ahead.length === 0;
            const problem = event.kind === 'claim_opened';
            const owed = event.kind === 'late_payment_owed';
            return (
              <li key={event.id} className={`relative flex gap-3 pb-5 ${isNew(event.id) ? 'step-new' : ''}`}>
                {!last && (
                  <span
                    aria-hidden
                    className={`step-rail absolute bottom-0 left-[10px] top-[26px] w-0.5 rounded-full ${lastShown ? 'bg-[var(--fill-strong)]' : 'bg-[var(--tint-fill)]'}`}
                  />
                )}
                <span
                  aria-hidden
                  className={`step-dot relative mt-px flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full ${
                    problem
                      ? 'bg-[var(--red)] text-[var(--on-hue)]'
                      : owed
                        ? 'bg-[var(--orange)] text-[var(--on-hue)]'
                        : 'bg-[var(--tint-fill)] text-[var(--on-tint)]'
                  }`}
                >
                  <Glyph name={problem ? 'cross' : owed ? 'clock' : 'check'} strokeWidth={2.5} className="h-3 w-3" />
                </span>
                <div className="step-text min-w-0 flex-1">
                  <p className="text-pretty text-headline text-[var(--label)]">{w.title}</p>
                  {w.detail && <p className="mt-0.5 text-pretty text-subhead leading-relaxed text-[var(--label-secondary)]">{w.detail}</p>}
                  {notices.map((n) => (
                    <p key={n.id} className="mt-1 flex items-center gap-1.5 text-footnote text-[var(--label-secondary)]">
                      <Glyph name={n.channel === 'voice' ? 'phone' : 'sms'} className="h-3.5 w-3.5 shrink-0" />
                      {words(n).title}
                    </p>
                  ))}
                  <p className="mt-1 text-footnote tabular-nums text-[var(--label-secondary)]">
                    {dateTime(event.at, code)}
                    {CHANNEL_WORD(t, event.channel) && ` · ${CHANNEL_WORD(t, event.channel)}`}
                  </p>
                </div>
              </li>
            );
          })}
          {ahead.map((k, i) => (
            <li key={k} className="relative flex gap-3 pb-4 last:pb-1">
              {i < ahead.length - 1 && <span aria-hidden className="absolute bottom-0 left-[10px] top-[26px] w-0.5 rounded-full bg-[var(--fill-strong)]" />}
              {i === 0 ? (
                // The step everyone is waiting on: a ring in the state's hue that breathes.
                <span
                  aria-hidden
                  className={`step-current relative mt-px h-[22px] w-[22px] shrink-0 rounded-full border-[2.5px] border-current bg-[var(--bg-cell)] ${currentHue}`}
                />
              ) : (
                <span aria-hidden className="relative mt-px h-[22px] w-[22px] shrink-0 rounded-full border-2 border-[var(--label-tertiary)] bg-[var(--bg-cell)]" />
              )}
              <p className={`text-pretty ${i === 0 ? 'text-headline text-[var(--label)]' : 'text-body text-[var(--label-secondary)]'}`}>
                {i === 0 && <span className="mr-1.5 text-footnote font-semibold text-[var(--label-secondary)]">{t('web.deal.nextLabel', 'Next')}</span>}
                {AHEAD_WORD(t, k, view)}
              </p>
            </li>
          ))}
        </ol>
      </ListCell>
    </ListSection>
  );
}

const DRIVER_STEP_KINDS = new Set<string>(['at_pickup', 'loaded', 'departed', 'arrived'] satisfies DriverStep[]);
const MONEY_KINDS = new Set<string>(['funds_held', 'advance_paid', 'balance_paid', 'refunded', 'claim_resolved', 'late_payment_owed']);
const DRIVER_HIDDEN = new Set(['offer_made', 'countered', 'offer_reject', 'offer_withdraw', 'offer_expire', 'notice_sent', 'claim_opened', 'claim_answered', 'inspection_requested', 'inspected']);

function CHANNEL_WORD(t: T, c: DealEvent['channel']): string | null {
  if (c === 'ussd') return t('web.deal.chUssd', 'on the phone menu');
  if (c === 'voice') return t('web.deal.chVoice', 'by phone call');
  if (c === 'sms') return t('web.deal.chSms', 'by text message');
  return null;
}

function AHEAD_WORD(t: T, k: string, view: DealView): string {
  const farmer = firstName(view.people.farmer.name);
  const buyer = view.people.buyer.company ?? firstName(view.people.buyer.name);
  const v = view.viewer;
  switch (k) {
    case 'accepted':
      return t('web.deal.aAccepted', 'The offer is accepted');
    case 'funds_held':
      return t('web.deal.aHeld', 'The money is held by F2M');
    case 'driver_assigned':
      return v === 'driver' ? t('web.deal.aJobYou', 'You take the job') : t('web.deal.aJob', 'A driver takes the job');
    case 'at_pickup':
      return v === 'driver' ? t('web.deal.aFarmYou', 'You reach the farm') : t('web.deal.aFarm', 'The driver reaches the farm');
    case 'loaded':
      return v === 'driver' ? t('web.deal.aLoadYou', 'You load the produce') : t('web.deal.aLoad', 'The driver loads the produce');
    case 'graded':
      return t('web.deal.aGraded', 'Graded at pickup');
    case 'advance_paid':
      return v === 'farmer' ? t('web.deal.aAdvanceYou', 'Your advance is paid') : t('web.deal.aAdvance', '{farmer} is paid the advance', { farmer });
    case 'departed':
      return v === 'driver' ? t('web.deal.aRoadYou', 'You set off') : t('web.deal.aRoad', 'On the road');
    case 'arrived':
      return v === 'buyer' ? t('web.deal.aArriveYou', 'It arrives at your door') : t('web.deal.aArrive', 'It arrives at {buyer}', { buyer });
    case 'received':
      return v === 'buyer' ? t('web.deal.aReceiveYou', 'You confirm it arrived') : t('web.deal.aReceive', '{buyer} confirms it arrived', { buyer });
    case 'balance_paid':
      return v === 'farmer' ? t('web.deal.aBalanceYou', 'Your balance is paid') : t('web.deal.aBalance', '{farmer} is paid the balance', { farmer });
    default:
      // Never a raw code on screen.
      return t('web.deal.aOther', 'The next step of the sale');
  }
}

function REASON_LABEL(t: T, r: ClaimReason): string {
  switch (r) {
    case 'short_weight':
      return t('web.deal.rShort', 'Less than agreed');
    case 'quality':
      return t('web.deal.rQuality', 'Quality not as agreed');
    case 'damaged':
      return t('web.deal.rDamaged', 'Damaged on the way');
    case 'late':
      return t('web.deal.rLate', 'Arrived late');
    case 'not_delivered':
      return t('web.deal.rMissing', 'Did not arrive');
    default:
      return t('web.deal.rOther', 'Something else');
  }
}

/** Each event in words, from where the viewer stands ("You…" or a name). */
function useEventWords(view: DealView) {
  const { t, code } = useT();
  const cedi = (p: number) => ghs(p, code);
  const registries = useRegistries();
  const hours = useReceiptWindowHours();
  const { name, isYou } = useNames(view);
  const v = view.viewer;
  const farmer = firstName(view.people.farmer.name);
  // An inspector's grade lands as an ordinary "graded" step: say who gave it.
  const byInspector = view.inspections?.find((i) => i.appliedAsGrade && i.completedAt);
  const fromInspector = (at: number) => !!byInspector && at >= byInspector.completedAt!;
  return (e: DealEvent): { title: string; detail?: string } => {
    const who = name(e.actor);
    const you = isYou(e.actor);
    const d = e.data;
    switch (e.kind) {
      case 'offer_made':
        return {
          title: you
            ? t('web.deal.evOfferYou', 'You offered {price}/kg', { price: cedi(d.pricePerKg ?? 0) })
            : t('web.deal.evOffer', '{who} offered {price}/kg', { who, price: cedi(d.pricePerKg ?? 0) }),
          detail: d.kg ? t('web.deal.evOfferKg', 'For {kg} kg', { kg: d.kg }) : undefined,
        };
      case 'countered':
        return {
          title: you
            ? t('web.deal.evCounterYou', 'You asked for {price}/kg', { price: cedi(d.pricePerKg ?? 0) })
            : t('web.deal.evCounter', '{who} asked for {price}/kg', { who, price: cedi(d.pricePerKg ?? 0) }),
        };
      case 'accepted':
        return { title: you ? t('web.deal.evAcceptYou', 'You accepted the offer') : t('web.deal.evAccept', '{who} accepted the offer', { who }) };
      case 'funds_held': {
        // The server's event carries no figure yet: take it from the sale's money.
        const held = d.amount ?? (v === 'buyer' ? (view.money?.buyerPays ?? view.money?.total) : view.money?.total);
        return {
          title: !held
            ? t('web.deal.evHeldPlain', "The buyer's money is held safely by F2M")
            : v === 'buyer'
              ? t('web.deal.evHeldYou', 'Your {amount} is held safely by F2M', { amount: cedi(held) })
              : t('web.deal.evHeld', "The buyer's {amount} is held safely by F2M", { amount: cedi(held) }),
          detail: t('web.deal.evHeldWhy', 'Nobody can spend it until the produce is collected and graded.'),
        };
      }
      case 'driver_assigned':
        return {
          title: you ? t('web.deal.evDriverYou', 'You took the job') : t('web.deal.evDriver', '{who} will collect it', { who }),
          detail: vehicleName(view.people.driver?.vehicle, registries?.vehicleClasses) ?? undefined,
        };
      case 'at_pickup':
        return { title: you ? t('web.deal.evFarmYou', 'You reached the farm') : t('web.deal.evFarm', '{who} reached the farm', { who }) };
      case 'graded':
        return {
          title: t('web.deal.evGraded', 'Graded {grade} at pickup', { grade: d.grade ?? '' }),
          // A driver is not told about inspections, so is not told how it was graded either.
          detail:
            v === 'driver'
              ? undefined
              : fromInspector(e.at)
                ? t('web.deal.evGradedInspector', 'Graded by an independent inspector. This grade is final.')
                : d.standin
                  ? t('web.common.standinGrade', 'Stand-in grade · not read from the photo')
                  : t('web.deal.evGradedHow', 'Checked from photos taken at the farm.'),
        };
      case 'advance_paid':
        return {
          title:
            v === 'farmer'
              ? t('web.deal.evAdvanceYou', 'Your advance of {amount} was sent to your mobile money', { amount: cedi(d.amount ?? 0) })
              : t('web.deal.evAdvance', '{farmer} was paid an advance of {amount}', { farmer, amount: cedi(d.amount ?? 0) }),
        };
      case 'loaded':
        return { title: you ? t('web.deal.evLoadYou', 'You loaded the produce') : t('web.deal.evLoad', '{who} loaded the produce', { who }) };
      case 'departed':
        return { title: you ? t('web.deal.evDepartYou', 'You set off') : t('web.deal.evDepart', '{who} set off', { who }) };
      case 'arrived':
        return { title: you ? t('web.deal.evArriveYou', 'You arrived with the produce') : t('web.deal.evArrive', '{who} arrived with the produce', { who }) };
      case 'received':
        return { title: you ? t('web.deal.evReceivedYou', 'You confirmed it arrived') : t('web.deal.evReceived', '{who} confirmed it arrived', { who }) };
      case 'auto_received':
        return {
          title: hours
            ? t('web.deal.evAuto2', 'Confirmed automatically after {hours} hours', { hours })
            : t('web.deal.evAutoNoHours', 'Confirmed automatically when nobody answered in time'),
        };
      case 'claim_opened':
        return {
          title: you
            ? t('web.deal.evClaimYou', 'You reported a problem: {reason}', { reason: cropWord(REASON_LABEL(t, d.reason ?? 'other'), code) })
            : t('web.deal.evClaim', '{who} reported a problem: {reason}', { who, reason: cropWord(REASON_LABEL(t, d.reason ?? 'other'), code) }),
          detail: [d.deduction ? t('web.deal.evClaimAsk', 'Asked for {amount} off.', { amount: cedi(d.deduction) }) : '', d.note ? `“${d.note}”` : '']
            .filter(Boolean)
            .join(' '),
        };
      case 'claim_answered':
        return {
          title:
            d.answer === 'accepted'
              ? you
                ? t('web.deal.evAnsweredYesYou', 'You accepted the deduction')
                : t('web.deal.evAnsweredYes', '{who} accepted the deduction', { who })
              : you
                ? t('web.deal.evAnsweredNoYou', 'You refused the deduction')
                : t('web.deal.evAnsweredNo', '{who} refused the deduction', { who }),
          detail: d.answer === 'accepted' ? undefined : t('web.deal.evAnsweredNoWhy', 'F2M will look at it and decide.'),
        };
      case 'claim_resolved':
        return {
          title: d.finalDeduction
            ? t('web.deal.evResolved', 'F2M decided: {amount} off', { amount: cedi(d.finalDeduction) })
            : t('web.deal.evResolvedNone', 'F2M decided: nothing taken off'),
          detail: d.note,
        };
      case 'balance_paid':
        return {
          title:
            v === 'farmer'
              ? t('web.deal.evBalanceYou', 'Your balance of {amount} was sent to your mobile money', { amount: cedi(d.amount ?? 0) })
              : t('web.deal.evBalance', '{farmer} was paid the balance of {amount}', { farmer, amount: cedi(d.amount ?? 0) }),
        };
      case 'driver_paid':
        return {
          title:
            v === 'driver'
              ? d.amount
                ? t('web.deal.evFeeYou', 'Your fee of {amount} was paid', { amount: cedi(d.amount) })
                : t('web.deal.evFeeYouPlain', 'Your fee was paid to your mobile money')
              : t('web.deal.evFee', 'The driver was paid'),
        };
      case 'offer_reject':
        return { title: you ? t('web.deal.evRejectYou', 'You turned the offer down') : t('web.deal.evReject', '{who} turned the offer down', { who }) };
      case 'offer_withdraw':
        return { title: you ? t('web.deal.evWithdrawYou', 'You withdrew the offer') : t('web.deal.evWithdraw', '{who} withdrew the offer', { who }) };
      case 'offer_expire':
        return { title: t('web.deal.evExpire', 'The offer ran out of time') };
      case 'funding_failed':
        return { title: t('web.deal.evFundFail', 'The payment did not go through') };
      case 'transport_suggested':
        return { title: you ? t('web.deal.evSuggestYou', 'You asked for a driver') : t('web.deal.evSuggest', '{who} asked for a driver', { who }) };
      case 'transport_requested':
        return { title: t('web.deal.evRequested', 'F2M is looking for a driver on this road') };
      case 'transport_funded':
        return { title: v === 'driver' ? t('web.deal.evFundedYou', 'Your fee is held for you') : t('web.deal.evFunded', "The driver's fee is held") };
      case 'transport_cancelled':
        return { title: t('web.deal.evTransportCancelled', 'The pickup was cancelled') };
      case 'driver_released':
        return {
          title:
            (d.reason as string) === 'no_show'
              ? t('web.deal.evNoShow', 'The driver did not come. F2M is looking for another')
              : t('web.deal.evReleased', 'The driver could not make it. F2M is looking for another'),
        };
      case 'collected':
        return { title: t('web.deal.evCollected', 'Collected from the farm') };
      case 'grade_disputed':
        return { title: you ? t('web.deal.evDisputeYou', 'You questioned the grade') : t('web.deal.evDispute', '{who} questioned the grade', { who }) };
      case 'regraded':
        return {
          title: t('web.deal.evRegraded', 'Graded again: {grade}', { grade: d.grade ?? '' }),
          detail: fromInspector(e.at) ? t('web.deal.evGradedInspector', 'Graded by an independent inspector. This grade is final.') : undefined,
        };
      case 'inspection_requested':
        return {
          title: you
            ? t('web.deal.evInspectAskYou', 'You asked for an independent inspection')
            : t('web.deal.evInspectAsk', '{who} asked for an independent inspection', { who }),
        };
      case 'inspected':
        return {
          title: d.grade
            ? t('web.deal.evInspectedGrade', 'An independent inspector reported grade {grade}', { grade: d.grade })
            : t('web.deal.evInspected', 'An independent inspector reported'),
        };
      case 'delivered':
        return { title: t('web.deal.evDelivered', 'Delivered') };
      case 'settled':
        return { title: t('web.deal.evSettled', 'Sale complete') };
      case 'cancelled':
        return { title: t('web.deal.evCancelled', 'The sale was cancelled') };
      case 'refunded':
        // By hand, "returned" is only true once F2M has sent it.
        if (v === 'buyer' && (view.money?.refundOwed ?? 0) > 0) return { title: t('web.deal.evRefundDueYou', 'Your money is to be sent back to you') };
        if (v === 'farmer' && view.money?.manualRail) return { title: t('web.deal.evRefundGoes', "The buyer's money goes back to them") };
        return { title: v === 'buyer' ? t('web.deal.evRefundYou', 'Your money was returned') : t('web.deal.evRefund', "The buyer's money was returned") };
      case 'late_payment_owed': {
        // A payment that reached F2M after the order closed. It is owed back,
        // not returned: no refund call to the buyer's phone has been made.
        const amount = d.amount ? cedi(d.amount) : null;
        const title =
          v === 'buyer'
            ? amount
              ? t('web.deal.evLateOwedYou', 'A late extra payment of {amount} is owed back to you', { amount })
              : t('web.deal.evLateOwedYouPlain', 'A late extra payment is owed back to you')
            : amount
              ? t('web.deal.evLateOwed', 'A late extra payment of {amount} is owed back to the buyer', { amount })
              : t('web.deal.evLateOwedPlain', 'A late extra payment is owed back to the buyer');
        const detail = [
          v === 'buyer'
            ? t('web.deal.evLateOwedWhyYou', 'A payment arrived after this order closed. F2M owes it back to you.')
            : t('web.deal.evLateOwedWhy', 'A payment arrived after this order closed. F2M owes it back to the buyer.'),
          d.transportFee ? t('web.deal.evLateOwedTransport', 'It was for the transport fee.') : '',
        ]
          .filter(Boolean)
          .join(' ');
        return { title, detail };
      }
      case 'notice_sent': {
        const to = d.to ?? 'farmer';
        const langName = d.locale ? LANGUAGE_NAME[d.locale] : null;
        const lang = langName && d.locale !== 'en' ? t('web.deal.inLanguage', ' in {language}', { language: langName }) : '';
        if (to === v) return { title: e.channel === 'voice' ? t('web.deal.ntCalledYou', 'We called you{lang}', { lang }) : t('web.deal.ntTextedYou', 'We sent you a text{lang}', { lang }) };
        const whom = name(to);
        return {
          title: e.channel === 'voice' ? t('web.deal.ntCalled', '{who} was called{lang}', { who: whom, lang }) : t('web.deal.ntTexted', '{who} was sent a text{lang}', { who: whom, lang }),
        };
      }
      default:
        // Never a raw code on screen.
        return { title: t('web.deal.evOther', 'The sale moved on a step') };
    }
  };
}

/* ── People, and how to reach them ─────────────────────────────────────── */

function PeopleCard({ view }: { view: DealView }) {
  const { t } = useT();
  const registries = useRegistries();
  const { people, viewer } = view;
  const [menu, setMenu] = useState<null | { name: string; phone: string }>(null);
  const rows: Array<{ role: DealRole; name: string; line: string | null; phone?: string | null; verification?: Verification | null; rating?: Rating | null }> = [
    {
      role: 'farmer',
      name: people.farmer.name,
      line: [t('web.deal.pFarmer', 'Farmer'), [people.farmer.district, people.farmer.region].filter(Boolean).join(', ')].filter(Boolean).join(' · '),
      phone: people.farmer.phone,
      verification: people.farmer.verification,
      rating: people.farmer.rating,
    },
    {
      role: 'buyer',
      name: people.buyer.company ?? people.buyer.name,
      line: [t('web.deal.pBuyer', 'Buyer'), people.buyer.company ? people.buyer.name : null].filter(Boolean).join(' · '),
      phone: people.buyer.phone,
      verification: people.buyer.verification,
      rating: people.buyer.rating,
    },
  ];
  if (people.driver)
    rows.push({
      role: 'driver',
      name: people.driver.name,
      line: [t('web.deal.pDriver', 'Driver'), vehicleName(people.driver.vehicle, registries?.vehicleClasses)].filter(Boolean).join(' · '),
      phone: people.driver.phone,
      verification: people.driver.verification,
      rating: people.driver.rating,
    });

  return (
    <ListSection header={t('web.deal.peopleTitle', 'Who is in this sale')}>
      {rows.map((r) => (
        <ListRow
          key={r.role}
          leading={
            <RowIcon>
              <Glyph name={r.role === 'driver' ? 'driver' : r.role === 'farmer' ? 'farmer' : 'buyer'} />
            </RowIcon>
          }
          title={
            <>
              {r.name}
              {r.role === viewer && <span className="ml-1.5 text-subhead text-[var(--label-secondary)]">{t('web.deal.youTag', '(you)')}</span>}
            </>
          }
          subtitle={
            <>
              {r.line}
              {r.rating && (
                <span className="mt-0.5 block">
                  <RatingLine rating={r.rating} />
                </span>
              )}
              {r.verification && r.verification.level !== 'unverified' && (
                <span className="mt-1 block">
                  <VerificationBadge verification={r.verification} />
                </span>
              )}
            </>
          }
          accessory={
            r.phone && r.role !== viewer ? (
              <button
                type="button"
                className={pillCls}
                aria-label={t('web.deal.contactWho', 'Contact {name}', { name: r.name })}
                onClick={() => setMenu({ name: r.name, phone: r.phone! })}
              >
                {t('web.deal.contact', 'Contact')}
              </button>
            ) : undefined
          }
        />
      ))}
      {menu && (
        <ActionSheet
          title={menu.name}
          actions={[
            {
              label: t('web.deal.callWho', 'Call {name}', { name: firstName(menu.name) }),
              onSelect: () => {
                const phone = menu.phone;
                setMenu(null);
                window.location.href = `tel:${phone}`;
              },
            },
            {
              label: t('web.deal.textWho', 'Send {name} a text', { name: firstName(menu.name) }),
              onSelect: () => {
                const phone = menu.phone;
                setMenu(null);
                window.location.href = `sms:${phone}`;
              },
            },
          ]}
          onCancel={() => setMenu(null)}
        />
      )}
    </ListSection>
  );
}

/* ── The record of the lot, and its QR ─────────────────────────────────── */

/** True once the element has come near the viewport (and stays true). */
function useNearView<E extends HTMLElement>(): [React.RefObject<E | null>, boolean] {
  const ref = useRef<E | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near];
}

function RecordCard({ view }: { view: DealView }) {
  const { t } = useT();
  const { deal, viewer } = view;
  const [qrRef, near] = useNearView<HTMLDivElement>();
  const traceUrl = `${window.location.origin}/t/${deal.lotId}`;
  return (
    <ListSection
      header={t('web.deal.recordTitle', 'Record of this lot')}
      footer={t('web.deal.qrExplain', 'Anyone who scans the code sees where this lot came from and every step since. No login, and no money details.')}
    >
      {viewer === 'buyer' && (
        <ListRow
          to={`/contracts/${deal.id}`}
          leading={
            <RowIcon>
              <Glyph name="document" />
            </RowIcon>
          }
          title={t('web.deal.fullContract2', 'Payments and grading')}
        />
      )}
      <ListRow
        to={`/t/${deal.lotId}`}
        leading={
          <RowIcon>
            <Glyph name="list" />
          </RowIcon>
        }
        title={t('web.deal.publicRecord', 'Public record of this lot')}
      />
      <ListCell className="flex justify-center py-5">
        {/* 220px of code plus the tile's 16px quiet zone: 254px, inside the group even at 320px. */}
        <div ref={qrRef} className="h-[254px] w-[254px]">
          {near ? (
            <Suspense fallback={<div aria-hidden className="skeleton h-full w-full rounded-field" />}>
              <QrTile url={traceUrl} size={220} alt={t('web.deal.qrAlt', 'QR code for the public record of lot {code}', { code: deal.lotCode })} />
            </Suspense>
          ) : null}
        </div>
      </ListCell>
    </ListSection>
  );
}

/** An amount that counts to its new value when it changes while you watch
 *  (never on first paint, never with reduced motion). */
function Amount({ value, className }: { value: number; className?: string }) {
  const { code } = useT();
  const [shown, setShown] = useState(value);
  const prev = useRef(value);
  useEffect(() => {
    const from = prev.current;
    prev.current = value;
    if (from === value) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 700);
      setShown(Math.round(from + (value - from) * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span className={className}>{ghs(shown, code)}</span>;
}

/* ── Sheets ─────────────────────────────────────────────────────────────── */

const REASONS: ClaimReason[] = ['short_weight', 'quality', 'damaged', 'late', 'not_delivered', 'other'];

function ReportSheet({
  view,
  busy,
  error,
  onClose,
  onSend,
}: {
  view: DealView;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSend: (c: { reason: ClaimReason; note: string; deduction: number }) => void;
}) {
  const { t, code } = useT();
  const cedi = (p: number) => ghs(p, code);
  const ids = { form: useId(), reason: useId(), kg: useId(), amount: useId(), note: useId() };
  const max = view.money?.stillHeld ?? 0;
  const farmer = firstName(view.people.farmer.name);
  const [reason, setReason] = useState<ClaimReason | null>(null);
  const [kgArrived, setKgArrived] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ reason?: string; amount?: string }>({});
  const dirty = Boolean(reason || kgArrived || amount || note.trim());

  // Short weight: the buyer says how much came, and the deduction follows from the price.
  const onKg = (v: string) => {
    setKgArrived(v);
    const kg = Number(v);
    if (v && Number.isFinite(kg) && kg >= 0 && kg < view.deal.quantityKg) {
      const off = Math.min(max, Math.round((view.deal.quantityKg - kg) * (view.deal.pricePerKg ?? 0)));
      setAmount((off / 100).toFixed(2));
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const pesewas = Math.round(Number(amount) * 100);
    const found: typeof errors = {};
    if (!reason) found.reason = t('web.deal.errReason', 'Choose what went wrong.');
    if (!amount || !Number.isFinite(pesewas) || pesewas <= 0) found.amount = t('web.deal.errAmount', 'Enter how much to take off.');
    else if (pesewas > max) found.amount = t('web.deal.errTooMuch', 'You can ask for at most {max}, the balance still held.', { max: cedi(max) });
    setErrors(found);
    if (Object.keys(found).length || !reason) return;
    onSend({ reason, note: note.trim(), deduction: pesewas });
  };

  return (
    <SheetFrame
      title={t('web.deal.reportTitle', 'Report a problem')}
      onClose={onClose}
      surface="grouped"
      dirty={dirty && !busy}
      footer={
        <>
          {error && <ErrorStamp message={error} className="mb-3" />}
          <button
            type="submit"
            form={ids.form}
            className={btnLargeCls}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onClick={(e) => {
              if (busy) e.preventDefault();
            }}
          >
            <BusyLabel busy={busy} label={t('web.deal.sendReport', 'Send to {farmer}', { farmer })} />
          </button>
        </>
      }
    >
      <form id={ids.form} noValidate onSubmit={submit} className="flex flex-col gap-6">
        <FieldSet id={ids.reason} legend={t('web.deal.reasonLegend', 'What went wrong?')} error={errors.reason}>
          <div className="certificate overflow-hidden">
            {REASONS.map((r) => (
              <RadioCard key={r} name={ids.reason} value={r} checked={reason === r} onChange={() => setReason(r)} title={REASON_LABEL(t, r)} />
            ))}
          </div>
        </FieldSet>

        {reason === 'short_weight' && (
          <FormField id={ids.kg} label={t('web.deal.kgLabel', 'How much arrived?')} hint={t('web.deal.kgHint', 'You agreed on {kg} kg.', { kg: view.deal.quantityKg.toLocaleString(intlLocale(code)) })}>
            <div className={affixWrapCls}>
              <input
                {...fieldAria(ids.kg, null, `${ids.kg}-hint`)}
                className={affixInputCls}
                inputMode="decimal"
                enterKeyHint="next"
                autoComplete="off"
                value={kgArrived}
                onChange={(e) => onKg(e.target.value)}
              />
              <span className={`${affixTextCls} pr-3`}>kg</span>
            </div>
          </FormField>
        )}

        <FormField
          id={ids.amount}
          label={t('web.deal.amountLabel', 'Take off')}
          error={errors.amount}
          hint={t('web.deal.amountHint', 'Up to {max}, the balance still held for {farmer}.', { max: cedi(max), farmer })}
        >
          <div className={affixWrapCls}>
            <span className={`${affixTextCls} pl-3`}>GHS</span>
            <input
              {...fieldAria(ids.amount, errors.amount, `${ids.amount}-hint`)}
              className={affixInputCls}
              inputMode="decimal"
              enterKeyHint="next"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
        </FormField>

        <FormField id={ids.note} label={t('web.deal.noteLabel', 'What happened')} optional={t('web.common.optional', 'Optional')}>
          <textarea
            {...fieldAria(ids.note)}
            className={`${fieldCls} min-h-20`}
            rows={3}
            enterKeyHint="send"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('web.deal.notePh', 'Two bags were light. We weighed 460 kg.')}
          />
        </FormField>

        <p className="px-4 text-footnote leading-relaxed text-[var(--label-secondary)]">
          {t(
            'web.deal.reportHow',
            '{farmer} is told by phone and can accept or refuse. If they refuse, F2M looks at the photos from pickup and decides. The rest of the money stays held until then.',
            { farmer },
          )}
        </p>
      </form>
    </SheetFrame>
  );
}

/* ── Actions ────────────────────────────────────────────────────────────── */

type DealAction =
  | { kind: 'receive' }
  | { kind: 'claim'; reason: ClaimReason; note: string; deduction: number }
  | { kind: 'answer'; claimId: string; accept: boolean }
  | { kind: 'driver'; step: DriverStep };

/** A driver step with no job of theirs behind it: said as it is, never as "Done". */
class NoJobError extends Error {}

/** The timeline event each action leaves, appended to the cache at once. */
const ACTION_EVENT: Record<Exclude<DealAction['kind'], 'driver'>, DealEventKind> = {
  receive: 'received',
  claim: 'claim_opened',
  answer: 'claim_answered',
};

type DealActionApi = ReturnType<typeof useDealAction>;

function useDealAction(view: DealView, sample: boolean, queryKey: QueryKey) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const contractId = view.deal.id;
  const viewer = view.viewer;
  // One post per tap: a second tap that lands before React re-renders the
  // button as busy is dropped here.
  const inFlight = useRef(false);
  // What the caller does once the server says yes (close a sheet, show where
  // the money went). It runs before the refetch is awaited: the fresh deal
  // moves the turn on, and the caller's UI must answer before that.
  const onDone = useRef<((a: DealAction) => void) | null>(null);
  const mutation = useMutation({
    mutationFn: async (a: DealAction) => {
      if (a.kind === 'driver' && (!view.transport || !DRIVER_PATH[a.step])) {
        throw new NoJobError(t('web.deal.errNoJob', 'This job is no longer yours. Open the dispatch board.'));
      }
      if (sample) return a;
      if (a.kind === 'receive') await api(`/api/contracts/${contractId}/receive`, { method: 'POST' });
      else if (a.kind === 'claim')
        await api(`/api/contracts/${contractId}/claims`, {
          method: 'POST',
          body: JSON.stringify({ reason: a.reason, note: a.note || undefined, deduction: a.deduction }),
        });
      else if (a.kind === 'answer') await api(`/api/farmer/claims/${a.claimId}/answer`, { method: 'POST', body: JSON.stringify({ accept: a.accept }) });
      else if ((await sendDriverStep(view.transport!.jobId, contractId, a.step)) === 'queued') return { ...a, queued: true };
      return a;
    },
    onSuccess: (a) => {
      // Saved for later: the outbox shows the step until it is sent.
      if ('queued' in a) {
        haptic('success');
        toast(t('web.offline.stepSaved', 'No signal. Saved on this phone, and sent when you have one.'), 'info');
        const then = onDone.current;
        onDone.current = null;
        then?.(a);
        return;
      }
      // The step shows at once; the fresh deal replaces it when it lands.
      const kind: DealEventKind = a.kind === 'driver' ? a.step : ACTION_EVENT[a.kind];
      queryClient.setQueryData<DealView>(queryKey, (old) =>
        old
          ? {
              ...old,
              timeline: [
                ...old.timeline,
                {
                  id: `local-${kind}-${Date.now()}`,
                  at: Date.now(),
                  kind,
                  actor: viewer,
                  channel: 'web',
                  data: a.kind === 'answer' ? { answer: a.accept ? 'accepted' : 'refused' } : a.kind === 'claim' ? { reason: a.reason, deduction: a.deduction, note: a.note || undefined } : {},
                },
              ],
            }
          : old,
      );
      // Money moments get their own success sheet; driver steps are quick, so a toast.
      if (a.kind === 'driver') {
        const msg = t('web.deal.tStep', 'Done. Everyone in the sale can see it.');
        haptic('success');
        toast(sample ? t('web.deal.tSample', 'Sample only: {msg}', { msg }) : msg);
      }
      const done = onDone.current;
      onDone.current = null;
      done?.(a);
      if (sample) return;
      // Stay busy until the fresh deal (and, for the driver, the board) lands,
      // so the button cannot be pressed again on stale data.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['deal', contractId] }),
        viewer === 'driver' ? queryClient.invalidateQueries({ queryKey: ['driver-jobs'] }) : Promise.resolve(),
      ]);
    },
    onError: (err) => {
      onDone.current = null;
      // The sale moved on while the person looked at it (409 STATE_CHANGED and
      // friends): fetch it fresh so the card shows where it is now. The error
      // stays on screen; nothing is retried on its own.
      if (isConflict(err) && !sample) {
        void queryClient.invalidateQueries({ queryKey: ['deal', contractId] });
        if (viewer === 'driver') void queryClient.invalidateQueries({ queryKey: ['driver-jobs'] });
      }
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });
  const run = (a: DealAction, then?: (a: DealAction) => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    onDone.current = then ?? null;
    mutation.mutate(a);
  };
  const say = (err: unknown): string => {
    if (err instanceof NoJobError) return err.message;
    if (err instanceof NeedsSignal) return t('web.offline.needsSignal', 'This step pays the farmer, so it needs a signal. Try again when you have one.');
    if (err instanceof ApiError && err.status === 409 && err.code === 'STATE_CHANGED')
      return t('web.deal.stateChanged', 'This sale has just changed. Look at it again before you answer.');
    return errorText(err, t, t('web.deal.errAction', 'That did not go through. Try again.'));
  };
  return { ...mutation, run, say };
}
