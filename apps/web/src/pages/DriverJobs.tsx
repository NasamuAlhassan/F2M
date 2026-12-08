import { useMutation, useQuery, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, dateTime, ghs, intlLocale, shortDate, type JobView, type Registries } from '../api';
import { POLL } from '../poll';
import { cropAccent, CropMark, Glyph, VehicleMark } from '../components/engrave';
import { LanguageSection } from '../components/LanguageSection';
import { ListRow, ListSection, ListValueRow, RowIcon, SectionHeader, Switch } from '../components/list';
import { MoneyState } from '../components/MoneyState';
import { FirstSteps } from '../components/FirstSteps';
import { ReleaseJob } from '../components/ReleaseJob';
import { NeedsSignal, sendDriverStep, useOutbox, withPending } from '../lib/outbox';
import { ShareLocation } from '../components/Tracking';
import { ConfirmSheet, SuccessSheet } from '../components/Sheets';
import {
  btnGhostCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  EmptyState,
  ErrorStamp,
  errorText,
  greetingFor,
  hitAreaCls,
  LoadGate,
  moneySmCls,
  numCls,
  PageHeader,
  pushNav,
  quietBtnCls,
  Skeleton,
  Spinner,
  StateBadge,
  stateLabel,
  tableCls,
  TableScroll,
  tdCls,
  textLinkCls,
  thCls,
  toast,
} from '../components/ui';
import {
  CALL_CIRCLE_CLS,
  cropWord,
  currentJobKinds,
  dealTone,
  DRIVER_LIVE_STATES,
  DRIVER_PATH,
  driverFeeState,
  driverNext,
  driverStepLabel,
  FEE_MONEY_STATE,
  firstName,
  TONE_TILE,
  useReceiptWindowHours,
  type DealView,
  type DriverStep,
} from '../lib/deal';
import { haptic } from '../lib/haptics';
import { useT, type Translate } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { useAccount } from '../lib/session';
import { deadline, useNowClock } from '../lib/time';

/** A job as /api/driver/jobs sends it, with its optional pickup and drop-off places. */
type DriverJob = JobView;

interface Board {
  /** Set when this driver has left jobs too often: no new offers until then. */
  pausedUntil?: number | null;
  offers: OfferView[];
  /** `returnLoad`: it starts near where the current or last trip ends; those come first. */
  openRequests: Array<DriverJob & { returnLoad?: boolean }>;
  jobs: DriverJob[];
}

interface OfferView extends DriverJob {
  jobId: string;
  expiresAt: number;
}

interface DriverProfile {
  name: string;
  phone: string;
  regionCode: string;
  vehicleClassCode: string;
  active: boolean;
  routeRegions: string[];
  locale: string;
}

type ProfileSave = UseMutationResult<unknown, Error, Partial<DriverProfile>, { before?: { profile: DriverProfile } }>;

/**
 * "Sumbrungu, Garu, Upper East": the pickup's community, district and region,
 * as far as the server knows them. Any part may be missing; a missing one is
 * left out, never shown as "unknown".
 */
function pickupPlace(job: DriverJob): string | null {
  const p = job.pickup;
  const parts = [p?.community, p?.district, p?.regionName].filter((x): x is string => Boolean(x && x.trim()));
  return parts.length ? parts.join(', ') : null;
}

function dropPlace(job: DriverJob): string | null {
  return job.dropoff?.regionName?.trim() || null;
}

/** The route in one line: both ends when known, otherwise the one end that is. */
function routeLine(t: Translate, job: DriverJob): string | null {
  const from = pickupPlace(job);
  const to = dropPlace(job);
  if (from && to) return t('web.driver.route', '{from} to {to}', { from, to });
  if (from) return t('web.driver.routeFrom', 'Pickup at {from}', { from });
  if (to) return t('web.driver.routeTo', 'Drop-off in {to}', { to });
  return null;
}

const kgCrop = (t: Translate, kg: number, crop: string, code: string) =>
  t('web.driver.offerTitle', '{kg} kg {crop}', { kg: kg.toLocaleString(intlLocale(code)), crop: cropWord(crop, code) });

const ROUTES_ID = 'driver-routes';

/** A delivered job stays pinned as "Delivered 10:42" for about this long, then joins Past jobs. */
const DELIVERED_PIN_MS = 30 * 60_000;

/**
 * The profile save, one for the whole board: the duty switch, the summary's
 * "Go on duty", and the vehicle and route groups all answer at once and walk
 * back together if the server refuses.
 */
function useProfileSave() {
  const queryClient = useQueryClient();
  const { t } = useT();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    },
    [],
  );
  const save: ProfileSave = useMutation({
    mutationFn: (body: Partial<DriverProfile>) => api('/api/driver/profile', { method: 'PUT', body: JSON.stringify(body) }),
    onMutate: async (body) => {
      await queryClient.cancelQueries({ queryKey: ['driver-profile'] });
      const before = queryClient.getQueryData<{ profile: DriverProfile }>(['driver-profile']);
      if (before) queryClient.setQueryData(['driver-profile'], { profile: { ...before.profile, ...body } });
      return { before };
    },
    onSuccess: () => {
      setError(null);
      setSaved(true);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 2000);
      // Going on or off duty changes which loads are offered.
      void queryClient.invalidateQueries({ queryKey: ['driver-jobs'] });
      return queryClient.invalidateQueries({ queryKey: ['driver-profile'] });
    },
    onError: (err, _body, ctx) => {
      if (ctx?.before) queryClient.setQueryData(['driver-profile'], ctx.before);
      setError(errorText(err, t, t('web.driver.errSave', 'Could not save your profile. Try again.')));
      // Refetch so the switch, the vehicle and the routes all fall back to what the server holds.
      void queryClient.invalidateQueries({ queryKey: ['driver-profile'] });
    },
  });
  return { save, saved, error, clearError: () => setError(null) };
}

/** On or off duty, as one switch row. Its own group, near the top at every width. */
function DutySection({ profile, save }: { profile: DriverProfile; save: ProfileSave }) {
  const { t } = useT();
  return (
    <ListSection footer={t('web.driver.textedTo', 'We text new jobs to {phone}.', { phone: formatMsisdn(profile.phone) })}>
      <Switch
        checked={profile.active}
        onChange={(active) => save.mutate({ active })}
        label={t('web.driver.available', 'Available for jobs')}
        description={profile.active ? t('web.driver.onDuty', 'On duty: you get jobs') : t('web.driver.offDuty', 'Off duty: no new jobs')}
      />
    </ListSection>
  );
}

/** The driver's vehicle and the roads they drive, as two groups (side by side from 640px, never a scroll box). */
function ProfileGroups({
  profile,
  registries,
  save,
  saved,
  error,
  clearError,
}: {
  profile: DriverProfile | undefined;
  registries: Registries | undefined;
  save: ProfileSave;
  saved: boolean;
  error: string | null;
  clearError: () => void;
}) {
  const { t, tn, code } = useT();
  const queryClient = useQueryClient();
  const [routes, setRoutes] = useState<string[] | null>(null);
  // Ticks answer at once and save once, 600ms after the last one; the list is
  // never disabled. While ticks are waiting to be sent, a refetch must not
  // walk them back.
  const dirty = useRef(false);
  const pending = useRef<string[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serverRoutes = profile?.routeRegions;
  useEffect(() => {
    if (serverRoutes && !dirty.current) setRoutes(serverRoutes);
  }, [serverRoutes]);

  const flush = () => {
    timer.current = null;
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    dirty.current = false;
    save.mutate({ routeRegions: next });
  };
  const changeRoutes = (next: string[]) => {
    setRoutes(next);
    dirty.current = true;
    pending.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 600);
  };
  // Leaving the page inside the 600ms still saves the last ticks.
  useEffect(
    () => () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      const next = pending.current;
      if (next) {
        void api('/api/driver/profile', { method: 'PUT', body: JSON.stringify({ routeRegions: next }) })
          .catch(() => undefined)
          .finally(() => void queryClient.invalidateQueries({ queryKey: ['driver-profile'] }));
      }
    },
    [queryClient],
  );

  if (!profile || routes === null) {
    return (
      <div className="certificate mb-8 p-4 sm:p-5">
        <Skeleton lines={4} label={t('web.driver.profileLoading', 'Loading your vehicle and routes')} />
      </div>
    );
  }
  const vehicleClasses = registries?.vehicleClasses ?? [];
  const regions = registries?.regions ?? [];
  const all = routes.length === 0;

  return (
    <section aria-label={t('web.driver.settings', 'Your vehicle and routes')}>
      <div className="grid items-start gap-x-5 sm:grid-cols-2">
        <ListSection header={t('web.driver.vehicleTitle', 'Your vehicle')}>
          {vehicleClasses.map((v) => {
            const on = profile.vehicleClassCode === v.code;
            const busy = save.isPending && save.variables?.vehicleClassCode === v.code;
            return (
              <ListRow
                key={v.code}
                pressed={on}
                onClick={() => {
                  if (!on && !busy) save.mutate({ vehicleClassCode: v.code });
                }}
                leading={
                  <RowIcon>
                    <VehicleMark code={v.code} />
                  </RowIcon>
                }
                title={v.name}
                subtitle={
                  <span className="tabular-nums">
                    {t('web.driver.vehicleLine', 'Up to {kg} kg · {base} plus {rate} a km', {
                      kg: v.capacityKg.toLocaleString(intlLocale(code)),
                      base: ghs(v.baseFee, code),
                      rate: ghs(v.perKmRate, code),
                    })}
                  </span>
                }
                accessory={busy ? <Spinner className="h-4 w-4 text-[var(--label-secondary)]" /> : on ? 'check' : undefined}
              />
            );
          })}
        </ListSection>

        <div id={ROUTES_ID} tabIndex={-1} className="outline-none">
          <ListSection
            header={
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>{t('web.driver.routesTitle', 'Roads you drive')}</span>
                <span className="tabular-nums">
                  {all ? t('web.driver.allRegions', 'All regions') : tn('web.driver.regionCount', routes.length, { one: '{count} region', other: '{count} regions' })}
                </span>
              </span>
            }
            footer={t('web.driver.routesHint2', 'Pick none to get loads anywhere.')}
          >
            <ListRow
              pressed={all}
              onClick={() => {
                if (!all) changeRoutes([]);
              }}
              title={t('web.driver.allRegions', 'All regions')}
              accessory={all ? 'check' : undefined}
            />
            {regions.map((r) => {
              const on = routes.includes(r.code);
              return (
                <ListRow
                  key={r.code}
                  pressed={on}
                  onClick={() => changeRoutes(on ? routes.filter((c) => c !== r.code) : [...routes, r.code])}
                  title={r.name}
                  accessory={on ? 'check' : undefined}
                />
              );
            })}
          </ListSection>
        </div>
      </div>

      <LanguageSection current={profile.locale} saving={save.isPending} onPick={(locale) => save.mutate({ locale })} />

      {error && <ErrorStamp message={error} onDismiss={clearError} className="mb-4" />}
      <p role="status" className="min-h-5 px-4 text-footnote font-semibold text-[var(--label)]">
        {saved && (
          <span className="inline-flex items-center gap-1">
            <Glyph name="check" strokeWidth={2.25} className="h-3.5 w-3.5 text-[var(--green)]" />
            {t('web.driver.saved', 'Saved')}
          </span>
        )}
      </p>
    </section>
  );
}

/** Words for a crop code from the registry: "MAIZE" becomes "Maize". */
function useCropName(registries: Registries | undefined) {
  return (code: string): string =>
    registries?.commodities.find((c) => c.code === code)?.name ?? code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ');
}

/** A 44px crop tile in the crop's own wash (DESIGN.md: crop accents colour only these tiles). */
function CropTile({ code }: { code: string }) {
  const accent = cropAccent(code);
  return (
    <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-field" style={{ background: accent.wash, color: accent.ink }}>
      <CropMark code={code} className="h-7 w-7" />
    </span>
  );
}

/**
 * A pickup offered to this driver, read top to bottom at any width: what, from
 * where to where, the fee, how long to answer, the two answers, the reference.
 */
function OfferCard({
  offer,
  crop,
  primary,
  accepting,
  locked,
  error,
  onDismissError,
  onAccept,
  onDecline,
}: {
  offer: OfferView;
  crop: string;
  /** The one filled button on the board; other offers get a tinted Accept. */
  primary: boolean;
  accepting: boolean;
  locked: boolean;
  /** Why the accept did not go through, said on the card the driver tapped. */
  error: string | null;
  onDismissError: () => void;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const { t, code } = useT();
  const titleId = useId();
  const now = useNowClock(offer.expiresAt);
  const due = deadline(offer.expiresAt, t, now, code);
  const lastMinutes = !due.past && offer.expiresAt - now < 5 * 60_000;
  const route = routeLine(t, offer);
  return (
    <article aria-labelledby={titleId} className="certificate seal-land flex flex-col gap-3 p-4 sm:p-5">
      <div className="flex items-center gap-3">
        <CropTile code={offer.commodityCode} />
        <h3 id={titleId} className="min-w-0 text-headline text-[var(--label)]">
          {kgCrop(t, offer.quantityKg, crop, code)}
        </h3>
      </div>
      {route && (
        <p className="flex items-start gap-1.5 text-subhead text-[var(--label-secondary)]">
          <Glyph name="route" className="mt-0.5 h-4 w-4 shrink-0" />
          {route}
        </p>
      )}
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        <div>
          <p className="text-footnote text-[var(--label-secondary)]">{t('web.driver.yourFee', 'Your fee')}</p>
          <p className="serial text-title2 text-[var(--label)]">{ghs(offer.quoteAmount, code)}</p>
        </div>
        <p className="pb-1 text-subhead tabular-nums text-[var(--label-secondary)]">{t('web.driver.km', '{km} km', { km: offer.distanceKm })}</p>
      </div>
      {due.past ? (
        <p className="text-subhead font-semibold text-[var(--label)]">{t('web.driver.offerPassed', 'Offer passed to the next driver')}</p>
      ) : (
        <>
          <p className={`flex items-center gap-1.5 text-subhead font-semibold ${lastMinutes ? 'text-[var(--red)]' : 'text-[var(--label)]'}`}>
            <Glyph name="clock" strokeWidth={2} className="h-4 w-4 shrink-0" />
            {t('web.driver.answerIn', 'Answer {left} · by {time}', { left: due.left, time: due.when })}
          </p>
          {error && <ErrorStamp message={error} onDismiss={onDismissError} />}
          <div className="mt-1 flex flex-col gap-3">
            <button
              type="button"
              className={primary ? btnLargeCls : `${btnTintedCls} min-h-[50px] w-full px-6`}
              onClick={onAccept}
              disabled={locked}
              aria-busy={accepting || undefined}
            >
              <BusyLabel busy={accepting} label={t('web.driver.accept', 'Accept pickup')} />
            </button>
            <button type="button" className={`${btnGhostCls} min-h-[50px] w-full px-6`} onClick={onDecline} disabled={locked}>
              {t('web.driver.decline', 'Decline')}
            </button>
          </div>
        </>
      )}
      <p className="serial text-footnote text-[var(--label-secondary)]">{t('web.driver.ref', 'Ref {code}', { code: offer.jobCode })}</p>
    </article>
  );
}

/** The fee of one job, in words that say where it is. */
function feeWords(t: Translate, state: string, kinds: string[] = []) {
  const where = driverFeeState(state, kinds);
  const label =
    where === 'securing'
      ? t('web.deal.feeNotHeld', 'Not held yet')
      : where === 'held'
        ? t('web.deal.feeHeld', 'Fee held')
        : where === 'cancelled'
          ? t('web.deal.feeNotOwed', 'Not paid: job cancelled')
          : undefined;
  return { where, state: FEE_MONEY_STATE[where], label };
}

/** "10:42", in the driver's own clock and language. */
const clockTime = (ms: number, code: string) => new Date(ms).toLocaleTimeString(intlLocale(code), { hour: '2-digit', minute: '2-digit' });

/**
 * The job in hand, pinned first as the live status card: the status in Title
 * 3, the place in Body, one 50px action with the same words and endpoints as
 * the deal page, and a tinted call circle. The board has no timeline, so it
 * reads the deal (['deal', contractId], shared with the deal page) for this
 * job only. Once delivered it collapses to "Delivered 10:42".
 */
function ActiveJobCard({ job, crop }: { job: DriverJob; crop: string }) {
  const { t, code } = useT();
  const queryClient = useQueryClient();
  const hours = useReceiptWindowHours();
  const titleId = useId();
  const [confirmArrive, setConfirmArrive] = useState(false);
  const inFlight = useRef(false);
  const dealQ = useQuery({
    queryKey: ['deal', job.contractId],
    queryFn: () => api<DealView>(`/api/deals/${job.contractId}`),
    refetchInterval: POLL.active,
  });
  const pending = useOutbox();
  const deal = dealQ.data && withPending(dealQ.data, pending);
  // Only this job's own steps: an earlier, cancelled job on the sale leaves its steps behind.
  const kinds = deal ? currentJobKinds(deal.timeline) : [];
  // The deal's copy of the job is refreshed with the deal, so prefer it.
  const state = deal?.transport?.jobId === job.id ? deal.transport.state : job.state;
  const step = deal ? driverNext(state, kinds) : null;
  const buyer = deal ? (deal.people.buyer.company ?? firstName(deal.people.buyer.name)) : t('web.driver.theBuyer', 'the buyer');
  const fee = feeWords(t, state, kinds);

  const act = useMutation({
    mutationFn: (s: DriverStep) => sendDriverStep(job.id, job.contractId, s),
    onSuccess: (outcome, s) => {
      if (outcome === 'queued') {
        haptic('success');
        toast(t('web.offline.stepSaved', 'No signal. Saved on this phone, and sent when you have one.'), 'info');
        setConfirmArrive(false);
        return;
      }
      queryClient.setQueryData<DealView>(['deal', job.contractId], (old) =>
        old
          ? { ...old, timeline: [...old.timeline, { id: `local-${s}-${Date.now()}`, at: Date.now(), kind: s, actor: 'driver', channel: 'web', data: {} }] }
          : old,
      );
      haptic('success');
      toast(t('web.deal.tStep', 'Done. Everyone in the sale can see it.'));
      setConfirmArrive(false);
      // Busy until the fresh deal and board land, so a second tap meets the next step.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ['deal', job.contractId] }),
        queryClient.invalidateQueries({ queryKey: ['driver-jobs'] }),
      ]);
    },
    onError: () => {
      // The job may have moved on (a 409, or the phone menu got there first):
      // look again so the card shows where it is. Never retried on its own.
      setConfirmArrive(false);
      void queryClient.invalidateQueries({ queryKey: ['deal', job.contractId] });
      void queryClient.invalidateQueries({ queryKey: ['driver-jobs'] });
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });
  const run = (s: DriverStep) => {
    if (inFlight.current) return;
    inFlight.current = true;
    act.mutate(s);
  };
  const errorMsg = !act.error
    ? null
    : act.error instanceof NeedsSignal
      ? t('web.offline.needsSignal', 'This step pays the farmer, so it needs a signal. Try again when you have one.')
      : errorText(act.error, t, t('web.deal.errAction', 'That did not go through. Try again.'));
  // The next step needs the deal; without it, say so and offer a retry.
  const needsDeal = ['FUNDS_HELD', 'PICKED_UP'].includes(state);
  const dealError = !deal && dealQ.isError && needsDeal ? errorText(dealQ.error, t, t('web.driver.errStep', 'Could not check your next step.')) : null;
  // The buyer's real receipt deadline, when the deal gives one.
  const receiptDue = state === 'ARRIVED' && deal?.next?.action === 'confirm_receipt' ? deal.next.dueAt : null;
  const now = useNowClock(receiptDue);
  const due = receiptDue ? deadline(receiptDue, t, now, code) : null;

  let line: string | null = null;
  if (state === 'ASSIGNED') line = t('web.driver.lineAssigned', 'We are holding your fee. Wait for "Fee held" before you load.');
  else if (state === 'FUNDING_FAILED')
    line = t('web.driver.lineFundingFailed', "The buyer's payment for your fee did not go through. Do not set off yet; we will text you.");
  else if (state === 'ARRIVED')
    line =
      due?.past || (!due && !hours)
        ? t('web.deal.waitReceiptDriverDue', 'Arrived. Waiting for {buyer} to confirm. You are paid when they do.', { buyer })
        : due
          ? t('web.driver.lineArrivedDue', 'Arrived. Waiting for {buyer} to confirm. You are paid when they do, or by {when} if they do not answer.', {
              buyer,
              when: due.when,
            })
          : t('web.driver.lineArrived', 'Arrived. Waiting for {buyer} to confirm. You are paid when they do, or after {hours} hours.', {
              buyer,
              hours: hours ?? 0,
            });
  else if (state === 'DELIVERED') line = t('web.driver.payoutComing', 'Delivered. Your fee is on its way.');
  else if (step === 'at_pickup') line = t('web.driver.lineGoFarm', 'Your fee is held. Go to the farm and tap when you get there.');
  else if (step === 'loaded') line = t('web.deal.drvLoadBody', 'Count the bags as they go on. Tap when everything is loaded.');
  else if (step === 'departed') line = t('web.driver.lineDepart', 'Loaded. Tap when you set off. You do not need to wait for grading.');
  else if (step === 'arrived') line = t('web.driver.lineArrive', 'On the road. Tap when you reach {buyer}.', { buyer });

  // The status word, from where the driver stands.
  const status =
    state === 'DELIVERED'
      ? job.deliveredAt
        ? t('web.driver.stDeliveredAt', 'Delivered {time}', { time: clockTime(job.deliveredAt, code) })
        : stateLabel('DELIVERED', t)
      : state === 'ASSIGNED'
        ? t('web.driver.stHolding', 'Holding your fee')
        : step === 'at_pickup'
          ? t('web.driver.stGoFarm', 'Go to the farm')
          : step === 'loaded'
            ? t('web.driver.stAtFarm', 'At the farm')
            : step === 'departed'
              ? t('web.driver.stLoaded', 'Loaded')
              : step === 'arrived'
                ? t('web.driver.stOnRoad', 'On the road')
                : stateLabel(state, t);

  const route = routeLine(t, job);
  const from = pickupPlace(job);
  const landmark = job.pickup?.landmark?.trim() || null;
  const atFarm = state === 'ASSIGNED' || step === 'at_pickup' || step === 'loaded';
  const callee = deal
    ? atFarm
      ? deal.people.farmer.phone
        ? { name: firstName(deal.people.farmer.name), phone: deal.people.farmer.phone }
        : null
      : deal.people.buyer.phone
        ? { name: buyer, phone: deal.people.buyer.phone }
        : null
    : null;
  const tone = dealTone(state);
  const details = (
    <Link to={`/deals/${job.contractId}`} viewTransition onClick={pushNav} className={`${quietBtnCls} -ml-3 gap-1 self-start`}>
      {t('web.driver.fullDetails', 'Full details')}
      <Glyph name="chevronRight" strokeWidth={2} className="h-3.5 w-3.5" />
    </Link>
  );

  // Delivered: the card collapses to one line and the fee on its way.
  if (state === 'DELIVERED') {
    return (
      <article aria-labelledby={titleId} className="certificate flex flex-col gap-2 p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <span aria-hidden className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-field ${TONE_TILE.green}`}>
            <Glyph name="check" strokeWidth={2.25} className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-subhead font-semibold text-[var(--label-secondary)]">{kgCrop(t, job.quantityKg, crop, code)}</p>
            <h3 id={titleId} className="serial text-title3 text-[var(--label)]">
              {status}
            </h3>
          </div>
        </div>
        <MoneyState state={fee.state} amount={job.quoteAmount} label={fee.label} note={line} />
        {details}
      </article>
    );
  }

  return (
    <article aria-labelledby={titleId} className="certificate flex flex-col p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span aria-hidden className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-field ${TONE_TILE[tone]}`}>
          <CropMark code={job.commodityCode} className="h-7 w-7" />
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="text-subhead font-semibold text-[var(--label-secondary)]">{kgCrop(t, job.quantityKg, crop, code)}</p>
          <h3 id={titleId} className="text-balance text-title3 text-[var(--label)]">
            {status}
          </h3>
        </div>
      </div>
      {route && <p className="mt-3 text-body text-[var(--label)]">{route}</p>}
      {landmark && (
        <p className="mt-1 text-body text-[var(--label)]">
          <span className="font-semibold">{t('web.driver.meetAt', 'Meet at')}</span> {landmark}
        </p>
      )}
      {line && <p className="mt-3 text-pretty text-body leading-relaxed text-[var(--label)]">{line}</p>}
      <MoneyState state={fee.state} amount={job.quoteAmount} label={fee.label} className="mt-3" />
      {errorMsg && !confirmArrive && <ErrorStamp message={errorMsg} onDismiss={() => act.reset()} className="mt-4" />}
      {dealError && <ErrorStamp message={dealError} className="mt-4" />}
      <div className="mt-5 flex flex-col gap-3">
        {(step || callee) && (
          <div className="flex items-center gap-3">
            {step && (
              <button
                type="button"
                className={`${btnLargeCls} min-w-0 flex-1`}
                disabled={act.isPending}
                aria-busy={(act.isPending && !confirmArrive) || undefined}
                onClick={() => (step === 'arrived' ? setConfirmArrive(true) : run(step))}
              >
                <BusyLabel busy={act.isPending && !confirmArrive} label={driverStepLabel(t, step)} />
              </button>
            )}
            {callee && (
              <a
                href={`tel:${callee.phone}`}
                aria-label={t('web.deal.callWho', 'Call {name}', { name: callee.name })}
                className={CALL_CIRCLE_CLS}
              >
                <Glyph name="phone" strokeWidth={2} className="h-[22px] w-[22px]" />
              </a>
            )}
          </div>
        )}
        {!deal && dealQ.isPending && needsDeal && (
          <span className="inline-flex items-center gap-2 text-subhead text-[var(--label-secondary)]">
            <Spinner className="h-4 w-4" />
            {t('web.driver.loadingStep', 'Checking your next step')}
          </span>
        )}
        {dealError && (
          <button type="button" className={`${btnGhostCls} min-h-[50px] w-full px-6`} onClick={() => void dealQ.refetch()} aria-busy={dealQ.isFetching || undefined}>
            <BusyLabel busy={dealQ.isFetching} label={t('web.common.retry', 'Retry')} busyLabel={t('web.common.retrying', 'Retrying…')} />
          </button>
        )}
        {(state === 'FUNDS_HELD' || state === 'PICKED_UP') && <ShareLocation jobId={job.id} />}
        {state === 'FUNDS_HELD' && (step === 'at_pickup' || step === 'loaded') && (
          <ReleaseJob
            jobId={job.id}
            contractId={job.contractId}
            load={kgCrop(t, job.quantityKg, crop, code)}
            fee={job.quoteAmount}
          />
        )}
        <div className="flex flex-wrap items-center gap-x-2">
          {details}
          {from && (step === 'at_pickup' || step === 'loaded') && (
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${from}, Ghana`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className={`${quietBtnCls} gap-1.5`}
            >
              <Glyph name="route" strokeWidth={2} className="h-[1.1em] w-[1.1em]" />
              {t('web.deal.directions', 'Directions')}
            </a>
          )}
        </div>
      </div>
      {confirmArrive && (
        <ConfirmSheet
          title={t('web.deal.arriveSheetTitle', 'Tell {buyer} you have arrived?', { buyer })}
          body={t('web.deal.arriveSheetBody', "This starts {buyer}'s check. You are paid when they confirm.", { buyer })}
          summary={[
            { label: t('web.deal.sumLoad', 'Load'), value: kgCrop(t, job.quantityKg, crop, code) },
            { label: t('web.deal.sumTo', 'To'), value: buyer },
            { label: t('web.driver.yourFee', 'Your fee'), value: ghs(job.quoteAmount, code), money: true },
          ]}
          confirm={driverStepLabel(t, 'arrived')}
          busy={act.isPending}
          error={errorMsg}
          onConfirm={() => run('arrived')}
          onClose={() => {
            act.reset();
            setConfirmArrive(false);
          }}
        />
      )}
    </article>
  );
}

/** Monday 00:00 this week, by the driver's own clock. */
function startOfWeek(now = new Date()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export function DriverJobsPage() {
  const queryClient = useQueryClient();
  const { t, tn, code } = useT();
  const { account } = useAccount();
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['driver-jobs'],
    queryFn: () => api<Board>('/api/driver/jobs'),
    refetchInterval: POLL.active,
  });
  const { data: registries } = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const { data: profileData } = useQuery({
    queryKey: ['driver-profile'],
    queryFn: () => api<{ profile: DriverProfile }>('/api/driver/profile'),
  });
  const profile = profileData?.profile;
  const { save, saved, error: saveError, clearError } = useProfileSave();
  const cropName = useCropName(registries);
  // An accept that failed, kept with the offer it was for so the card says it.
  const [acceptError, setAcceptError] = useState<{ jobId: string; message: string } | null>(null);
  const [declineFor, setDeclineFor] = useState<OfferView | null>(null);
  // A money moment: taking a job starts holding the fee, so it ends on a success sheet.
  const [accepted, setAccepted] = useState<null | { jobCode: string; fee: number; load: string }>(null);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['driver-jobs'] });
  const showAccepted = (offer: OfferView | undefined) => {
    setAcceptError(null);
    haptic('success');
    if (offer) setAccepted({ jobCode: offer.jobCode, fee: offer.quoteAmount, load: kgCrop(t, offer.quantityKg, cropName(offer.commodityCode), code) });
    else toast(t('web.driver.acceptedToast2', 'Job accepted. We are holding your fee now. Wait for "Fee held" before you load.'));
  };
  const offerById = (id: string) => queryClient.getQueryData<{ offers: OfferView[] }>(['driver-jobs'])?.offers.find((o) => o.jobId === id);

  // One post per tap: a second tap before React re-renders the button as busy is dropped.
  const accepting = useRef(false);
  const accept = useMutation({
    mutationFn: (id: string) => api(`/api/jobs/${id}/accept`, { method: 'POST' }),
    onSuccess: (_d, id) => {
      showAccepted(offerById(id));
      return invalidate();
    },
    onError: async (err, id) => {
      // A refusal can mean the job is already ours (a repeat tap, or the
      // phone menu got there first). Look before saying it failed.
      const offer = offerById(id);
      await invalidate();
      const fresh = queryClient.getQueryData<{ jobs: DriverJob[] }>(['driver-jobs']);
      if (fresh?.jobs.some((j) => j.id === id && DRIVER_LIVE_STATES.includes(j.state))) {
        showAccepted(offer);
        return;
      }
      setAcceptError({ jobId: id, message: errorText(err, t, t('web.driver.errAction', 'That did not go through. Try again.')) });
    },
    onSettled: () => {
      accepting.current = false;
    },
  });
  const acceptJob = (id: string) => {
    if (accepting.current) return;
    accepting.current = true;
    setAcceptError(null);
    accept.mutate(id);
  };
  const decline = useMutation({
    mutationFn: (id: string) => api(`/api/jobs/${id}/decline`, { method: 'POST' }),
    onSuccess: () => {
      setDeclineFor(null);
      toast(t('web.driver.declinedToast', 'Declined. The job goes to the next driver.'), 'info');
      return invalidate();
    },
    // A job that moved on (taken, expired) is refetched so the board shows it.
    onError: () => void invalidate(),
  });

  const header = (summary?: ReactNode) => (
    <PageHeader
      title={t('web.driver.pageTitle', 'Dispatch board')}
      kicker={account?.name ? `${greetingFor(t)}, ${firstName(account.name)}` : greetingFor(t)}
      summary={summary}
    />
  );

  // Gated on !data, not isError: once offers are on screen a failed poll must
  // not blank the board; the next tick retries on its own.
  if (!data) {
    return (
      <div className="mx-auto max-w-4xl">
        {header()}
        <LoadGate isError={isError} error={error} retrying={isFetching} onRetry={() => void refetch()} label={t('web.driver.loadLabel', 'the dispatch board')} />
      </div>
    );
  }
  const nowMs = Date.now();
  const pinned = (j: DriverJob) =>
    DRIVER_LIVE_STATES.includes(j.state) && !(j.state === 'DELIVERED' && j.deliveredAt && nowMs - j.deliveredAt > DELIVERED_PIN_MS);
  const active = data.jobs.filter(pinned);
  const history = data.jobs.filter((j) => !pinned(j));
  const onDuty = profile?.active ?? true;
  const pausedDate = data.pausedUntil && data.pausedUntil > nowMs ? shortDate(data.pausedUntil, code) : null;
  const pausedNote = pausedDate
    ? t('web.driver.paused', 'No new jobs until {date}, because you gave back or missed jobs. Jobs you already have are still yours.', {
        date: pausedDate,
      })
    : null;
  const boardEmpty = data.offers.length === 0 && active.length === 0 && data.openRequests.length === 0 && history.length === 0;
  const goOnDuty = () => save.mutate({ active: true });
  const toRoutes = () => {
    const el = document.getElementById(ROUTES_ID);
    el?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    el?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  };
  // A step in hand is the board's one filled button; with none, the first offer's Accept is.
  const stepInHand = active.some((j) => ['FUNDS_HELD', 'PICKED_UP'].includes(j.state));

  const weekStart = startOfWeek();
  const paidWeek = data.jobs.filter((j) => j.paidAt && j.paidAt >= weekStart).reduce((sum, j) => sum + j.quoteAmount, 0);
  const waiting = data.jobs.filter((j) => ['FUNDS_HELD', 'PICKED_UP', 'ARRIVED', 'DELIVERED'].includes(j.state)).reduce((sum, j) => sum + j.quoteAmount, 0);

  const summary = pausedNote ? (
    pausedNote
  ) : !onDuty ? (
    <>
      {t('web.driver.offDutyNote', 'You are off duty. Loads will not be offered to you.')}{' '}
      <button
        type="button"
        className={`${textLinkCls} ${hitAreaCls} font-semibold text-[var(--tint)]`}
        onClick={goOnDuty}
        aria-busy={(save.isPending && save.variables?.active === true) || undefined}
      >
        {t('web.driver.goOnDuty', 'Go on duty')}
      </button>
    </>
  ) : data.offers.length > 0 ? (
    tn('web.driver.summaryOffersN', data.offers.length, {
      one: 'A pickup on your routes is waiting for your answer.',
      other: '{count} pickups on your routes are waiting for your answer.',
    })
  ) : active.length > 0 ? (
    t('web.driver.summaryActive2', 'You have a job in progress. Your next step is below.')
  ) : (
    t('web.driver.summaryQuiet', 'No pickups waiting right now. We will text you when a load comes up on your routes.')
  );

  return (
    <div className="mx-auto max-w-4xl">
      {header(summary)}
      <FirstSteps role="driver" />
      {/* An accept error whose offer has left the board (it expired or went to someone else) has no card to sit on. */}
      {acceptError && !data.offers.some((o) => o.jobId === acceptError.jobId) && (
        <ErrorStamp message={acceptError.message} onDismiss={() => setAcceptError(null)} className="mb-6" />
      )}

      {/* The live status card, pinned first while a job is in hand. */}
      {active.length > 0 && (
        <section aria-labelledby="driver-active" className="mb-8">
          <SectionHeader id="driver-active">{t('web.driver.activeTitle', 'Your job now')}</SectionHeader>
          <div className="flex flex-col gap-3">
            {active.map((j) => (
              <ActiveJobCard key={j.id} job={j} crop={cropName(j.commodityCode)} />
            ))}
          </div>
        </section>
      )}

      {profile && <DutySection profile={profile} save={save} />}

      {boardEmpty ? (
        <EmptyState
          icon={<Glyph name="route" />}
          title={t('web.driver.emptyTitle', 'No jobs yet')}
          body={
            pausedNote ??
            (onDuty
              ? t('web.driver.emptyBody', 'When a load on the roads you drive needs a driver, it appears here and we send you a text.')
              : t('web.driver.emptyBodyOff', 'You are off duty, so no loads are offered to you.'))
          }
          action={
            pausedDate ? undefined : onDuty ? (
              <button type="button" className={btnTintedCls} onClick={toRoutes}>
                {t('web.driver.addRoads', 'Add the roads you drive')}
              </button>
            ) : (
              <button type="button" className={btnTintedCls} onClick={goOnDuty} aria-busy={(save.isPending && save.variables?.active === true) || undefined}>
                <BusyLabel busy={save.isPending && save.variables?.active === true} label={t('web.driver.goOnDuty', 'Go on duty')} />
              </button>
            )
          }
        />
      ) : (
        <>
          <section aria-labelledby="driver-offers" className="mb-8">
            <SectionHeader id="driver-offers">{t('web.driver.offersTitle', 'Pickups offered to you')}</SectionHeader>
            {data.offers.length === 0 ? (
              <div className="certificate">
                <EmptyState
                  compact
                  icon={<Glyph name={onDuty && !pausedDate ? 'route' : 'pause'} />}
                  title={
                    pausedDate
                      ? t('web.driver.pausedTitle', 'New jobs are paused')
                      : onDuty
                        ? t('web.driver.noOffersTitle', 'No pickups offered yet')
                        : t('web.driver.offDutyTitle', 'You are off duty')
                  }
                  body={
                    pausedNote ? (
                      pausedNote
                    ) : onDuty
                      ? t('web.driver.noOffersBody', 'When a load on your routes needs a driver, it appears here and we send you an SMS.')
                      : t('web.driver.offDutyNote', 'You are off duty. Loads will not be offered to you.')
                  }
                />
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
                {data.offers.map((o, i) => (
                  <OfferCard
                    key={o.jobId}
                    offer={o}
                    crop={cropName(o.commodityCode)}
                    primary={!stepInHand && i === 0}
                    accepting={accept.isPending && accept.variables === o.jobId}
                    locked={accept.isPending || decline.isPending}
                    error={acceptError?.jobId === o.jobId ? acceptError.message : null}
                    onDismissError={() => setAcceptError(null)}
                    onAccept={() => acceptJob(o.jobId)}
                    onDecline={() => {
                      decline.reset();
                      setDeclineFor(o);
                    }}
                  />
                ))}
              </div>
            )}
          </section>

          {/* A paused driver is offered nothing, so there is no queue to promise. */}
          {data.openRequests.length > 0 && !pausedDate && (
            <ListSection
              header={t('web.driver.queueTitle2', 'Coming up')}
              footer={t('web.driver.queueExplain', 'Each load goes to the nearest driver first. If they pass, it comes to you automatically.')}
            >
              {data.openRequests.map((j) => {
                const accent = cropAccent(j.commodityCode);
                return (
                  <ListRow
                    key={j.id}
                    record
                    leading={
                      <RowIcon wash={accent.wash} ink={accent.ink}>
                        <CropMark code={j.commodityCode} />
                      </RowIcon>
                    }
                    title={kgCrop(t, j.quantityKg, cropName(j.commodityCode), code)}
                    subtitle={[routeLine(t, j), t('web.driver.km', '{km} km', { km: j.distanceKm })].filter(Boolean).join(' · ')}
                    trailing={
                      <span className="flex flex-col items-end gap-1">
                        <span className={`${moneySmCls} text-body`}>{ghs(j.quoteAmount, code)}</span>
                        {j.returnLoad && (
                          <span className="stamp inline-flex min-h-6 items-center whitespace-nowrap bg-[var(--green-wash)] px-2 py-0.5 text-footnote text-[var(--green)]">
                            {t('web.driver.returnLoad', 'On your way back')}
                          </span>
                        )}
                        <span className="stamp inline-flex min-h-6 items-center whitespace-nowrap bg-[var(--fill)] px-2 py-0.5 text-footnote text-[var(--label-secondary-strong)]">
                          {t('web.driver.notYours', 'Not yours yet')}
                        </span>
                      </span>
                    }
                  />
                );
              })}
            </ListSection>
          )}

          {data.jobs.length > 0 && (
            <ListSection header={t('web.driver.feesTitle', 'Your fees')}>
              <ListValueRow label={t('web.driver.paidWeek', 'Paid this week')} value={ghs(paidWeek, code)} money />
              <ListValueRow label={t('web.driver.waitingFees2', 'Waiting to be paid')} value={ghs(waiting, code)} money />
            </ListSection>
          )}

          {history.length > 0 && (
            <section aria-labelledby="driver-history" className="mb-8">
              <SectionHeader id="driver-history">{t('web.driver.historyTitle', 'Past jobs')}</SectionHeader>
              {/* Phones: grouped rows. A table only from 640px. */}
              <div className="certificate overflow-hidden sm:hidden">
                {history.map((j) => {
                  const accent = cropAccent(j.commodityCode);
                  return (
                    <ListRow
                      key={j.id}
                      leading={
                        <RowIcon wash={accent.wash} ink={accent.ink}>
                          <CropMark code={j.commodityCode} />
                        </RowIcon>
                      }
                      title={kgCrop(t, j.quantityKg, cropName(j.commodityCode), code)}
                      subtitle={
                        <span className="tabular-nums">
                          {j.jobCode}
                          {j.paidAt ? ` · ${dateTime(j.paidAt, code)}` : ''}
                        </span>
                      }
                      trailing={
                        <span className="flex flex-col items-end gap-1">
                          <HistoryFee job={j} />
                          <StateBadge state={j.state} />
                        </span>
                      }
                    />
                  );
                })}
              </div>
              <div className="certificate hidden overflow-hidden sm:block">
                <TableScroll minWidth={560}>
                  <table className={tableCls}>
                    <thead>
                      <tr>
                        <th className={`${thCls} pl-4`}>{t('web.driver.thJob', 'Job')}</th>
                        <th className={thCls}>{t('web.driver.thLoad', 'Load')}</th>
                        <th className={`${thCls} text-right`}>{t('web.driver.thFee', 'Fee')}</th>
                        <th className={thCls}>{t('web.driver.thStatus', 'Status')}</th>
                        <th className={`${thCls} pr-4`}>{t('web.driver.thPaid', 'Paid')}</th>
                      </tr>
                    </thead>
                    <tbody className="[&_tr:last-child_td]:border-b-0">
                      {history.map((j) => (
                        <tr key={j.id}>
                          <td className={`${tdCls} serial pl-4 text-footnote`}>{j.jobCode}</td>
                          <td className={tdCls}>
                            <span className="flex items-center gap-2">
                              <CropMark code={j.commodityCode} className="h-5 w-5 shrink-0 text-[var(--label-secondary)]" />
                              {kgCrop(t, j.quantityKg, cropName(j.commodityCode), code)}
                            </span>
                          </td>
                          <td className={`${tdCls} ${numCls} text-right`}>
                            <HistoryFee job={j} />
                          </td>
                          <td className={tdCls}>
                            <StateBadge state={j.state} />
                          </td>
                          <td className={`${tdCls} pr-4 text-footnote tabular-nums text-[var(--label-secondary)]`}>
                            {j.paidAt ? dateTime(j.paidAt, code) : t('web.driver.notPaid', 'Not paid')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </div>
            </section>
          )}
        </>
      )}

      <ProfileGroups profile={profile} registries={registries} save={save} saved={saved} error={saveError} clearError={clearError} />

      {declineFor && (
        <ConfirmSheet
          title={t('web.driver.declineTitle', 'Decline this pickup?')}
          body={t('web.driver.declineBody', 'The job goes to the next driver. You cannot take it back.')}
          summary={[
            { label: t('web.deal.sumLoad', 'Load'), value: kgCrop(t, declineFor.quantityKg, cropName(declineFor.commodityCode), code) },
            { label: t('web.driver.yourFee', 'Your fee'), value: ghs(declineFor.quoteAmount, code), money: true },
          ]}
          tone="danger"
          confirm={t('web.driver.declineConfirm', 'Decline the job')}
          busy={decline.isPending}
          error={decline.error ? errorText(decline.error, t, t('web.driver.errAction', 'That did not go through. Try again.')) : null}
          onConfirm={() => decline.mutate(declineFor.jobId)}
          onClose={() => setDeclineFor(null)}
        />
      )}

      {accepted && (
        <SuccessSheet
          title={t('web.driver.acceptedTitle', 'Job accepted')}
          body={t('web.driver.acceptedBody', 'We are holding your fee of {fee} for {load} now. Wait for "Fee held" before you load.', {
            fee: ghs(accepted.fee, code),
            load: accepted.load,
          })}
          reference={accepted.jobCode}
          onClose={() => setAccepted(null)}
        />
      )}
    </div>
  );
}

/** A past job's fee: paid, or struck through when the job ended unpaid. */
function HistoryFee({ job }: { job: DriverJob }) {
  const { t, code } = useT();
  const fee = feeWords(t, job.state);
  if (fee.where === 'paid' || job.paidAt) return <span className={`${moneySmCls} text-body`}>{ghs(job.quoteAmount, code)}</span>;
  if (fee.where === 'cancelled') return <MoneyState state="cancelled" amount={job.quoteAmount} label={t('web.deal.feeNotOwed', 'Not paid: job cancelled')} />;
  return <MoneyState state={fee.state} amount={job.quoteAmount} label={fee.label} />;
}
