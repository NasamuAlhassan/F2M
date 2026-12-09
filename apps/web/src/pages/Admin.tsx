import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  api,
  ApiError,
  dateTime,
  ghs,
  type AdminCase,
  type AdminCaseEvent,
  type AdminClaimCase,
  type AdminDeletion,
  type AdminInspection,
  type AdminInspector,
  type AdminRefund,
  type DriverStrike,
  type AdminPaymentTask,
  type AdminPerson,
  type AdminPersonKind,
  type Inspection,
  type Registries,
  type Verification,
  type VerificationCheck,
  type VerificationLevel,
} from '../api';
import { VerificationBadge } from '../components/VerificationBadge';
import { LazyMap, type MapPoint } from '../components/LazyMap';
import { AppIcon, Glyph } from '../components/engrave';
import { ListCell, ListRow, ListSection, ListValueRow } from '../components/list';
import { OfflineBar } from '../components/OfflineBar';
import { SegmentedControl, pillItemCls } from '../components/SlidingPill';
import { SkipLink } from '../components/SkipLink';
import { ConfirmSheet } from '../components/Sheets';
import {
  EmptyState,
  FormField,
  inputCls,
  LoadGate,
  PageHeader,
  pillCls,
  Skeleton,
  StateBadge,
  useErrorText,
} from '../components/ui';
import { signOut, useAccount } from '../lib/session';
import { useNowClock } from '../lib/time';
import { useScrolled } from '../lib/useScrolled';

/**
 * The reviewer's desk: claims a buyer raised against a delivery, (on the pilot's manual
 * money rail) the MoMo payments and refunds someone at F2M makes or collects by hand,
 * who has been checked, independent inspections and the people sent to do them, reported
 * problems, and requests to delete an account.
 *
 * Open to a login whose user id is in ADMIN_USER_IDS; the server answers 403 to anyone else.
 * It is a working tool for the few people who run the pilot, so it is plain English and
 * stands outside the buyer/farmer/driver shell: a reviewer has no profile in any of them.
 */

const POLL_MS = 30_000;

const words = (code: string | null | undefined): string => {
  const s = (code ?? '').replace(/[_-]+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1).toLowerCase() : '';
};
/**
 * GHS typed by a reviewer, as pesewas. A comma is only ever a thousands mark
 * ("1,250.50"); anything else, an empty box included, is refused rather than
 * guessed at, because the decision cannot be taken back.
 */
const pesewas = (ghsText: string): number | null => {
  const text = ghsText.trim();
  const plain = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(text) ? text.replace(/,/g, '') : text;
  return /^\d+(\.\d{1,2})?$/.test(plain) ? Math.round(Number(plain) * 100) : null;
};
const asGhs = (p: number): string => (p / 100).toFixed(2);
const TEXTAREA = `${inputCls} min-h-24 py-3 leading-snug`;

export function AdminPage() {
  const { loading, signedIn, error, refetch, fetching } = useAccount();
  const scrolled = useScrolled();
  useEffect(() => {
    document.title = 'Reviewer · Farm to Market';
  }, []);
  if (!loading && !error && !signedIn) return <Navigate to="/login?next=%2Fadmin" replace />;
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      <SkipLink />
      <header className={`vt-header bar-material bar-clear sticky top-0 z-20 pt-[env(safe-area-inset-top)] ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="mx-auto flex h-12 max-w-[980px] items-center gap-3 px-gutter lg:h-[52px]">
          <Link to="/" className="flex min-h-11 items-center gap-2 rounded-full pr-1 transition-opacity active:opacity-50" aria-label="Farm to Market, home">
            <AppIcon size={28} />
            <span className="whitespace-nowrap text-headline text-[var(--label)]">Reviewer</span>
          </Link>
          <button
            type="button"
            className={`${pillCls} ml-auto shrink-0 px-4`}
            onClick={() => void signOut().then(() => window.location.assign('/'))}
          >
            Sign out
          </button>
        </div>
      </header>
      <OfflineBar className="top-[calc(48px+env(safe-area-inset-top)+8px)] lg:top-[60px]" />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[980px] flex-1 px-gutter pb-12 pt-2 outline-none">
        {loading ? (
          <Skeleton lines={4} label="Loading" />
        ) : error ? (
          <LoadGate isError error={error} onRetry={refetch} retrying={fetching} label="your account" />
        ) : (
          <AdminDesk />
        )}
      </main>
    </div>
  );
}

type Tab = 'claims' | 'payments' | 'people' | 'inspections' | 'reports' | 'trips' | 'numbers';

function AdminDesk() {
  const [tab, setTab] = useState<Tab>('claims');
  // Accepted claims too: reviewing a transport one is what pays the driver.
  const [all, setAll] = useState(true);
  const claims = useQuery({
    queryKey: ['admin', 'claims', all],
    queryFn: () => api<{ claims: AdminClaimCase[] }>(`/api/admin/claims${all ? '?all=1' : ''}`),
    refetchInterval: POLL_MS,
  });
  const payments = useQuery({
    queryKey: ['admin', 'payments'],
    queryFn: () => api<{ tasks: AdminPaymentTask[] }>('/api/admin/payments'),
    refetchInterval: POLL_MS,
    // Only a refusal stops it: a claims request that merely failed must not hide payments.
    enabled: !(claims.error instanceof ApiError && claims.error.status === 403),
  });

  const refunds = useQuery({
    queryKey: ['admin', 'refunds'],
    queryFn: () => api<{ refunds: AdminRefund[] }>('/api/admin/refunds'),
    refetchInterval: POLL_MS,
    enabled: !(claims.error instanceof ApiError && claims.error.status === 403),
  });
  const deletions = useQuery({
    queryKey: ['admin', 'deletions'],
    queryFn: () => api<{ requests: AdminDeletion[] }>('/api/admin/deletions'),
    refetchInterval: POLL_MS,
    enabled: !(claims.error instanceof ApiError && claims.error.status === 403),
  });
  const inspections = useQuery({
    queryKey: ['admin', 'inspections'],
    queryFn: () => api<{ inspections: AdminInspection[] }>('/api/admin/inspections'),
    refetchInterval: POLL_MS,
    enabled: !(claims.error instanceof ApiError && claims.error.status === 403),
  });

  // A signed-in person who is not a reviewer: say so plainly, never show an empty desk.
  if (claims.error instanceof ApiError && claims.error.status === 403) {
    return (
      <div className="pt-8">
        <EmptyState
          title="This account is not a reviewer"
          body="Reviewer access is given to a short list of accounts. Ask whoever runs the pilot to add yours."
          action={
            <Link to="/" className={pillCls}>
              Back to Farm to Market
            </Link>
          }
        />
      </div>
    );
  }

  const nClaims = claims.data?.claims.length;
  const nTasks = (payments.data?.tasks.length ?? 0) + (refunds.data?.refunds.length ?? 0);
  const nDeletions = deletions.data?.requests.length;
  const nInspections = inspections.data?.inspections.length;
  return (
    <>
      <PageHeader title="Reviewer" summary="Claims, manual MoMo payments, who is verified, inspections, and reported problems." />
      {/* Six labels with counts do not share a phone's width: there they stand in two rows, all in sight. */}
      <div className="mb-6">
        <SegmentedControl watch={tab} className="max-md:grid-flow-row max-md:grid-cols-3 max-md:rounded-[26px] max-md:[&>button]:px-1" role="tablist" aria-label="Reviewer sections">
          <button type="button" role="tab" aria-selected={tab === 'claims'} className={pillItemCls(tab === 'claims')} onClick={() => setTab('claims')}>
            Claims{nClaims ? ` (${nClaims})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'payments'} className={pillItemCls(tab === 'payments')} onClick={() => setTab('payments')}>
            Payments{nTasks ? ` (${nTasks})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'people'} className={pillItemCls(tab === 'people')} onClick={() => setTab('people')}>
            People{nDeletions ? ` (${nDeletions})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'inspections'} className={pillItemCls(tab === 'inspections')} onClick={() => setTab('inspections')}>
            Inspections{nInspections ? ` (${nInspections})` : ''}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'reports'} className={pillItemCls(tab === 'reports')} onClick={() => setTab('reports')}>
            Reports
          </button>
          <button type="button" role="tab" aria-selected={tab === 'trips'} className={pillItemCls(tab === 'trips')} onClick={() => setTab('trips')}>
            Trips
          </button>
          <button type="button" role="tab" aria-selected={tab === 'numbers'} className={`${pillItemCls(tab === 'numbers')} max-md:col-span-full`} onClick={() => setTab('numbers')}>
            Numbers
          </button>
        </SegmentedControl>
      </div>
      {tab === 'claims' ? (
        <ClaimsTab query={claims} all={all} setAll={setAll} />
      ) : tab === 'payments' ? (
        <PaymentsTab query={payments} refunds={refunds} />
      ) : tab === 'people' ? (
        <>
          <Deletions requests={deletions.data?.requests ?? []} />
          <PeopleTab />
        </>
      ) : tab === 'inspections' ? (
        <InspectionsTab query={inspections} />
      ) : tab === 'trips' ? (
        <TripsTab />
      ) : tab === 'numbers' ? (
        <NumbersTab />
      ) : (
        <ReportsTab />
      )}
    </>
  );
}

/* ── Trips ──────────────────────────────────────────────────────────────── */

interface LiveTrip {
  jobId: string;
  jobCode: string;
  contractId: string;
  state: string;
  towards: 'pickup' | 'dropoff';
  crop: string;
  quantityKg: number;
  driver: { name: string; phone: string } | null;
  position: { lat: number; lng: number; at: number } | null;
  sharingStoppedAt: number | null;
  distanceKm: number | null;
}

/** Past this with no new position, say so: the phone may be off, out of signal, or worse. */
const QUIET_MIN = 5;

/** Every delivery under way, and where each driver last was. */
function TripsTab() {
  const query = useQuery({ queryKey: ['admin', 'trips'], queryFn: () => api<{ trips: LiveTrip[] }>('/api/admin/trips'), refetchInterval: 15_000 });
  const now = useNowClock();
  const trips = query.data?.trips;
  const points = useMemo<MapPoint[]>(
    () => (trips ?? []).flatMap((x) => (x.position ? [{ id: x.jobId, kind: 'driver' as const, lat: x.position.lat, lng: x.position.lng, label: x.driver?.name ?? x.jobCode }] : [])),
    [trips],
  );
  if (!trips) {
    return <LoadGate isError={query.isError} error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} label="the trips" />;
  }
  if (trips.length === 0) return <EmptyState icon={<Glyph name="route" />} title="No deliveries under way" body="A trip shows here once a driver has taken it." />;

  const where = (x: LiveTrip) => {
    if (!x.position) return x.sharingStoppedAt ? 'The driver switched location sharing off' : 'No position shared yet';
    const mins = Math.max(0, Math.floor((now - x.position.at) / 60_000));
    const far = x.distanceKm === null ? '' : `about ${Math.round(x.distanceKm)} km from the ${x.towards === 'pickup' ? 'farm' : 'buyer'}, `;
    const age = mins < 1 ? 'just now' : `${mins} min ago`;
    return `${far}seen ${age}${mins >= QUIET_MIN ? ' (gone quiet)' : ''}`;
  };

  return (
    <>
      {points.length > 0 && (
        <div className="certificate mb-4 overflow-hidden p-2">
          <LazyMap points={points} loading="Loading the map" label="Map of drivers on the road" failed="The map could not be drawn just now." twoFingers="Use two fingers to move the map" />
        </div>
      )}
      <ListSection header="Deliveries under way">
        {trips.map((x) => (
          <ListCell key={x.jobId}>
            <p className="text-body font-semibold text-[var(--label)]">
              {x.driver?.name ?? 'No driver named'} · {x.quantityKg.toLocaleString('en-GH')} kg {x.crop.toLowerCase().replace(/_/g, ' ')}
            </p>
            <p className="text-footnote text-[var(--label-secondary)]">
              {x.jobCode} · {x.towards === 'pickup' ? 'going to collect' : 'delivering'} · {where(x)}
            </p>
            {x.driver && (
              <a className="inline-flex min-h-11 items-center text-subhead font-semibold text-[var(--tint)] underline underline-offset-4" href={`tel:${x.driver.phone}`}>
                Call {x.driver.phone}
              </a>
            )}
          </ListCell>
        ))}
      </ListSection>
    </>
  );
}

/* ── Numbers ────────────────────────────────────────────────────────────── */

interface PilotSummary {
  asOf: number;
  people: { farmers: number; buyers: number; drivers: number; driversAvailable: number };
  listings: { open: number; openKg: number };
  orders: { total: number; last30Days: number; open: number; completed: number; dropped: number; completedValue: number };
  problems: { claims: number; claimsOpen: number };
  deliveries: { paid: number; searching: number; noDriver: number };
  feesEarned: number;
}

/** The pilot at a glance, counted from F2M's own records. */
function NumbersTab() {
  const summary = useQuery({ queryKey: ['admin', 'summary'], queryFn: () => api<PilotSummary>('/api/admin/summary'), refetchInterval: POLL_MS });
  const s = summary.data;
  if (!s) {
    return <LoadGate isError={summary.isError} error={summary.error} retrying={summary.isFetching} onRetry={() => void summary.refetch()} label="the numbers" />;
  }
  const n = (value: number) => value.toLocaleString('en-GH');
  const groups: { header: string; rows: [string, string][] }[] = [
    {
      header: 'Orders',
      rows: [
        ['All orders', n(s.orders.total)],
        ['Made in the last 30 days', n(s.orders.last30Days)],
        ['Still open', n(s.orders.open)],
        ['Completed', n(s.orders.completed)],
        ['Declined, expired or cancelled', n(s.orders.dropped)],
        ['Value of completed orders', ghs(s.orders.completedValue)],
        ['F2M fees earned', ghs(s.feesEarned)],
      ],
    },
    {
      header: 'Problems and delivery',
      rows: [
        ['Claims raised', n(s.problems.claims)],
        ['Claims still open', n(s.problems.claimsOpen)],
        ['Deliveries paid', n(s.deliveries.paid)],
        ['Looking for a driver', n(s.deliveries.searching)],
        ['No driver found', n(s.deliveries.noDriver)],
      ],
    },
    {
      header: 'People and produce',
      rows: [
        ['Farmers', n(s.people.farmers)],
        ['Buyers', n(s.people.buyers)],
        ['Drivers', n(s.people.drivers)],
        ['Drivers on duty', n(s.people.driversAvailable)],
        ['Open listings', n(s.listings.open)],
        ['Produce listed, kg', n(s.listings.openKg)],
      ],
    },
  ];
  return (
    <>
      {groups.map((g, i) => (
        <ListSection key={g.header} header={g.header} footer={i === groups.length - 1 ? `Counted ${dateTime(s.asOf)}.` : undefined}>
          {g.rows.map(([label, value]) => (
            <ListValueRow key={label} label={label} value={value} />
          ))}
        </ListSection>
      ))}
    </>
  );
}

/* ── Claims ─────────────────────────────────────────────────────────────── */

function ClaimsTab({
  query,
  all,
  setAll,
}: {
  query: ReturnType<typeof useQuery<{ claims: AdminClaimCase[] }>>;
  all: boolean;
  setAll: (v: boolean) => void;
}) {
  const [open, setOpen] = useState<AdminClaimCase | null>(null);
  const cases = query.data?.claims;
  if (!cases) {
    return query.isError ? (
      <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the claims" />
    ) : (
      <Skeleton lines={4} label="Loading claims" />
    );
  }
  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3 px-1">
        <p className="text-subhead text-[var(--label-secondary)]">
          {all ? 'Open claims and accepted ones awaiting review, oldest first.' : 'Open claims, oldest first.'}
        </p>
        <button type="button" className={`${pillCls} shrink-0 px-4`} aria-pressed={all} onClick={() => setAll(!all)}>
          {all ? 'Open only' : 'Include accepted'}
        </button>
      </div>
      {cases.length === 0 ? (
        <EmptyState title="No claims waiting" body="When a buyer reports a problem with a delivery it will appear here." />
      ) : (
        <ListSection>
          {cases.map((c) => (
            <ListRow
              key={c.claim.id}
              record
              title={`${words(c.order.commodity)} · ${c.order.quantityKg} kg`}
              subtitle={
                <>
                  {words(c.claim.reason)} · raised {dateTime(c.claim.createdAt)}
                  {c.claim.status === 'accepted' ? ' · accepted, to review' : ''}
                  <br />
                  {c.buyer?.name ?? 'Unknown buyer'} → {c.farmer?.name ?? 'Unknown farmer'}
                </>
              }
              trailing={<span className="serial text-body font-semibold text-[var(--label)]">{ghs(c.claim.proposedDeduction)}</span>}
              accessory="chevron"
              onClick={() => setOpen(c)}
            />
          ))}
        </ListSection>
      )}
      {open && <ClaimSheet c={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function ClaimSheet({ c, onClose }: { c: AdminClaimCase; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const { claim, order } = c;
  const [deduction, setDeduction] = useState(asGhs(claim.finalDeduction ?? claim.proposedDeduction));
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  // An accepted or resolved claim is already settled: the server only marks it reviewed.
  const reviewOnly = claim.status === 'accepted' || claim.status === 'resolved';
  const typed = pesewas(deduction);

  const decide = useMutation({
    mutationFn: (body: { deduction?: number; note: string }) =>
      api(`/api/admin/claims/${claim.id}/resolve`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'claims'] });
      onClose();
    },
    onError: (err) => {
      setProblem(say(err, 'Could not record that. Nothing was changed.'));
      // Already decided by someone else: show the list as it now stands.
      if (err instanceof ApiError && err.code === 'CLAIM_RESOLVED') void qc.invalidateQueries({ queryKey: ['admin', 'claims'] });
    },
  });

  const submit = () => {
    if (!reviewOnly) {
      if (typed === null) return setProblem('Enter the deduction as an amount in GHS, like 12.50. Use 0 to allow nothing.');
      if (typed > claim.proposedDeduction) return setProblem(`The deduction cannot be more than the ${ghs(claim.proposedDeduction)} the buyer asked for.`);
    }
    const trimmed = note.trim();
    if (trimmed.length < 3) return setProblem('Write the reason (at least 3 characters).');
    if (trimmed.length > 500) return setProblem('Keep the reason to 500 characters.');
    setProblem(null);
    decide.mutate(reviewOnly || typed === null ? { note: trimmed } : { deduction: typed, note: trimmed });
  };

  return (
    <ConfirmSheet
      title={reviewOnly ? 'Mark as reviewed' : 'Decide this claim'}
      // The amount is on the button, so a mistyped figure is seen before it is recorded.
      confirm={reviewOnly ? 'Mark as reviewed' : typed === null ? 'Record decision' : `Allow ${ghs(typed)}`}
      busy={decide.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'Order', value: `${words(order.commodity)}, ${order.quantityKg} kg` },
        { label: 'Order total', value: ghs(order.total), money: true },
        { label: 'Paid to the farmer so far', value: ghs(order.paidToFarmer), money: true },
        { label: 'Still held', value: ghs(order.stillHeld), money: true },
        { label: 'Buyer asked to deduct', value: ghs(claim.proposedDeduction), money: true, total: true },
      ]}
    >
      <div className="flex flex-col gap-4">
        <div className="certificate px-4 py-3 text-subhead">
          <p className="font-semibold text-[var(--label)]">{words(claim.reason)}</p>
          {claim.note && <p className="mt-1 text-[var(--label-secondary)]">“{claim.note}”</p>}
          <p className="mt-2 text-[var(--label-secondary)]">
            Buyer: {c.buyer ? `${c.buyer.name}, ${c.buyer.phone ?? 'no phone'}` : 'unknown'}
            <br />
            Farmer: {c.farmer ? `${c.farmer.name}, ${c.farmer.phone ?? 'no phone'}` : 'unknown'}
          </p>
          <p className="mt-2">
            <StateBadge state={claim.status} label={words(claim.status)} />
            {claim.reviewStatus && <span className="ml-2 text-[var(--label-secondary)]">Review: {words(claim.reviewStatus)}</span>}
          </p>
          <p className="mt-2 text-[var(--label-secondary)]">
            {claim.farmerAnswer ? `The farmer answered: “${claim.farmerAnswer}”` : 'The farmer has not answered yet.'}
            {claim.answerDueAt ? ` (answer due ${dateTime(claim.answerDueAt)})` : ''}
          </p>
        </div>
        {c.inspections?.map((i) => <ClaimInspection key={i.id} i={i} />)}
        {!reviewOnly && (
          <FormField id="admin-deduction" label="Deduction to allow (GHS)" hint={`Between 0 and ${asGhs(claim.proposedDeduction)}.`}>
            <input
              id="admin-deduction"
              className={inputCls}
              inputMode="decimal"
              value={deduction}
              onChange={(e) => setDeduction(e.target.value)}
            />
          </FormField>
        )}
        <FormField
          id="admin-claim-note"
          label={reviewOnly ? 'Review note' : 'Reason for your decision'}
          hint={
            !reviewOnly
              ? 'Both sides see this. 3 to 500 characters.'
              : claim.status === 'accepted' && (claim.reason === 'not_delivered' || claim.reason === 'damaged')
                ? "Marking this reviewed releases the driver's fee. 3 to 500 characters."
                : 'Kept in the record. No money changes. 3 to 500 characters.'
          }
        >
          <textarea
            id="admin-claim-note"
            className={TEXTAREA}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

/* ── Payments ───────────────────────────────────────────────────────────── */

const partyWord = (t: AdminPaymentTask): string => (t.party === 'buyer' ? 'the buyer' : t.party === 'farmer' ? 'the farmer' : 'the driver');

function PaymentsTab({
  query,
  refunds,
}: {
  query: ReturnType<typeof useQuery<{ tasks: AdminPaymentTask[] }>>;
  refunds: ReturnType<typeof useQuery<{ refunds: AdminRefund[] }>>;
}) {
  const [open, setOpen] = useState<AdminPaymentTask | null>(null);
  // The sheet keeps the figure it opened with: a reviewer sends that sum by hand.
  const [refund, setRefund] = useState<AdminRefund | null>(null);
  const owed = refunds.data?.refunds ?? [];
  const tasks = query.data?.tasks;
  if (!tasks) {
    return query.isError ? (
      <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the payments" />
    ) : (
      <Skeleton lines={4} label="Loading payments" />
    );
  }
  if (tasks.length === 0 && owed.length === 0 && !refunds.isError && !refund) {
    return (
      <EmptyState
        title="No payments waiting"
        body="On the manual rail, every payment F2M has to collect or send by MoMo appears here. With simulated payments this list stays empty."
      />
    );
  }
  const collect = tasks.filter((t) => t.task === 'collect');
  const send = tasks.filter((t) => t.task === 'send');
  return (
    <>
      {collect.length > 0 && (
        <ListSection header="To collect" footer="Money a buyer should have sent to F2M. Match the reference on your MoMo statement.">
          {collect.map((t) => (
            <PaymentRow key={t.id} t={t} onOpen={setOpen} />
          ))}
        </ListSection>
      )}
      {send.length > 0 && (
        <ListSection header="To send" footer="Money F2M owes a farmer or a driver. Send it, then record the MoMo transaction id.">
          {send.map((t) => (
            <PaymentRow key={t.id} t={t} onOpen={setOpen} />
          ))}
        </ListSection>
      )}
      {refunds.isError && !refunds.data && (
        <LoadGate isError error={refunds.error} onRetry={() => void refunds.refetch()} retrying={refunds.isFetching} label="the refunds" />
      )}
      {owed.length > 0 && (
        <ListSection header="Refunds to send" footer="Money F2M owes back to a buyer. Send it, then record the MoMo transaction id.">
          {owed.map((r) => (
            <ListRow
              key={r.contractId}
              record
              title={`Refund ${r.name}`}
              subtitle={
                <>
                  {r.msisdn} · order <span className="serial">{r.contractId.slice(0, 8)}</span>
                </>
              }
              trailing={<span className="serial text-body font-semibold text-[var(--label)]">{ghs(r.amount)}</span>}
              accessory="chevron"
              onClick={() => setRefund(r)}
            />
          ))}
        </ListSection>
      )}
      {open && <PaymentSheet t={open} onClose={() => setOpen(null)} />}
      {refund && (
        <RefundSheet
          key={refund.contractId}
          r={refund}
          owedNow={owed.find((r) => r.contractId === refund.contractId)?.amount ?? null}
          onClose={() => setRefund(null)}
        />
      )}
    </>
  );
}

function PaymentRow({ t, onOpen }: { t: AdminPaymentTask; onOpen: (t: AdminPaymentTask) => void }) {
  return (
    <ListRow
      record
      title={`${t.task === 'collect' ? 'Collect from' : 'Send to'} ${partyWord(t)}`}
      subtitle={
        <>
          {t.msisdn} · <span className="serial">{t.reference}</span>
          {t.kind ? ` · ${t.kind}` : ''}
          <br />
          {dateTime(t.createdAt)} ·{' '}
          <span className={t.overdue ? 'font-semibold text-[var(--orange)]' : undefined}>
            {t.overdue ? 'overdue, was to be checked by' : 'check by'} {dateTime(t.dueBy)}
          </span>
        </>
      }
      trailing={<span className="serial text-body font-semibold text-[var(--label)]">{ghs(t.amount)}</span>}
      accessory="chevron"
      onClick={() => onOpen(t)}
    />
  );
}

function PaymentSheet({ t, onClose }: { t: AdminPaymentTask; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const [outcome, setOutcome] = useState<'successful' | 'failed'>('successful');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [repeat, setRepeat] = useState(false);

  const settle = useMutation({
    mutationFn: (body: { outcome: string; reference?: string; note?: string; allowRepeat?: boolean }) =>
      api(`/api/admin/payments/${t.id}/settle`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'payments'] });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'DUPLICATE_REFERENCE') setRepeat(true);
      setProblem(say(err, 'Could not record that. Nothing was changed.'));
      // Someone else settled it first: refresh so it leaves the list.
      if (err instanceof ApiError && err.code === 'PAYMENT_TAKEN') void qc.invalidateQueries({ queryKey: ['admin', 'payments'] });
    },
  });

  const submit = () => {
    const ref = reference.trim();
    if (outcome === 'successful' && ref.length < 3) return setProblem('Enter the MoMo transaction id (at least 3 characters).');
    setProblem(null);
    settle.mutate({
      outcome,
      ...(outcome === 'successful' ? { reference: ref, ...(repeat ? { allowRepeat: true } : {}) } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  };

  const done = t.task === 'collect' ? 'Money received' : 'Money sent';
  return (
    <ConfirmSheet
      title={t.task === 'collect' ? 'Collect a payment' : 'Send a payment'}
      confirm={outcome !== 'successful' ? 'Record: it failed' : repeat ? 'One transfer covered both: record it' : `Record: ${done.toLowerCase()}`}
      tone={outcome === 'failed' ? 'danger' : 'default'}
      busy={settle.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: t.task === 'collect' ? 'From' : 'To', value: `${words(t.party)}, ${t.msisdn}` },
        { label: 'Reference', value: <span className="serial">{t.reference}</span> },
        { label: 'Amount', value: ghs(t.amount), money: true, total: true },
      ]}
    >
      <div className="flex flex-col gap-4">
        <SegmentedControl watch={outcome} role="radiogroup" aria-label="What happened">
          <button type="button" role="radio" aria-checked={outcome === 'successful'} aria-selected={outcome === 'successful'} className={pillItemCls(outcome === 'successful')} onClick={() => setOutcome('successful')}>
            {done}
          </button>
          <button type="button" role="radio" aria-checked={outcome === 'failed'} aria-selected={outcome === 'failed'} className={pillItemCls(outcome === 'failed')} onClick={() => setOutcome('failed')}>
            It failed
          </button>
        </SegmentedControl>
        {outcome === 'successful' && (
          <FormField id="admin-pay-ref" label="MoMo transaction id" hint="From the MoMo confirmation or statement. Required.">
            <input id="admin-pay-ref" className={inputCls} value={reference} maxLength={80} autoCapitalize="characters" autoComplete="off" onChange={(e) => {
              setReference(e.target.value);
              setRepeat(false);
            }} />
          </FormField>
        )}
        <FormField id="admin-pay-note" label="Note" optional="Optional" hint={outcome === 'failed' ? 'Why it failed, for the record.' : undefined}>
          <input id="admin-pay-note" className={inputCls} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </FormField>
        <ListSection className="mb-0">
          <ListValueRow label="Order" value={<span className="serial">{t.contractId.slice(0, 8)}</span>} />
          {t.jobId && <ListValueRow label="Transport job" value={<span className="serial">{t.jobId.slice(0, 8)}</span>} />}
          <ListCell>
            <span className="text-footnote text-[var(--label-secondary)]">
              Recording this is final: the order moves on as soon as you save.
            </span>
          </ListCell>
        </ListSection>
      </div>
    </ConfirmSheet>
  );
}

/* ── People: who F2M has checked ────────────────────────────────────────── */

const KINDS: Array<{ kind: AdminPersonKind; label: string }> = [
  { kind: 'farmer', label: 'Farmers' },
  { kind: 'buyer', label: 'Buyers' },
  { kind: 'driver', label: 'Drivers' },
];
const LEVELS: Array<{ level: VerificationLevel; label: string }> = [
  { level: 'unverified', label: 'Not verified' },
  { level: 'partly', label: 'Partly verified' },
  { level: 'verified', label: 'Verified' },
];
const CHECKS: Array<{ check: VerificationCheck; label: string; hint: string }> = [
  { check: 'phone', label: 'Phone', hint: 'They answered a call or message on this number.' },
  { check: 'identity', label: 'Identity', hint: 'You saw their ID and it matches the name.' },
  { check: 'momo_name', label: 'MoMo name', hint: 'The name on their mobile money matches.' },
  { check: 'location', label: 'Location', hint: 'You confirmed where they farm or drive.' },
  { check: 'references', label: 'References', hint: 'Someone who knows them vouched for them.' },
];

function PeopleTab() {
  const [kind, setKind] = useState<AdminPersonKind>('farmer');
  const [q, setQ] = useState('');
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState<AdminPerson | null>(null);
  // Search as they type, but not on every keystroke.
  useEffect(() => {
    const id = window.setTimeout(() => setQ(typed.trim()), 300);
    return () => window.clearTimeout(id);
  }, [typed]);
  const people = useQuery({
    queryKey: ['admin', 'people', kind, q],
    queryFn: () => api<{ people: AdminPerson[] }>(`/api/admin/people?kind=${kind}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });
  return (
    <>
      <SegmentedControl watch={kind} className="mb-3" role="tablist" aria-label="Kind of person">
        {KINDS.map((k) => (
          <button key={k.kind} type="button" role="tab" aria-selected={kind === k.kind} className={pillItemCls(kind === k.kind)} onClick={() => setKind(k.kind)}>
            {k.label}
          </button>
        ))}
      </SegmentedControl>
      {kind === 'driver' && <DriverStrikes />}
      <label className="sr-only" htmlFor="admin-people-q">
        Search by name or phone
      </label>
      <input
        id="admin-people-q"
        className={`${inputCls} mb-4`}
        type="search"
        placeholder="Search by name or phone"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
      />
      {!people.data ? (
        people.isError ? (
          <LoadGate isError error={people.error} onRetry={() => void people.refetch()} retrying={people.isFetching} label="the people" />
        ) : (
          <Skeleton lines={4} label="Loading people" />
        )
      ) : people.data.people.length === 0 ? (
        <EmptyState compact title="Nobody found" body={q ? 'Try part of the name, or the last digits of the phone.' : 'Nobody has registered yet.'} />
      ) : (
        <ListSection footer={people.data.people.length === 50 ? 'Showing the first 50. Search to narrow it down.' : undefined}>
          {people.data.people.map((p) => (
            <ListRow
              key={p.id}
              record
              title={p.name}
              subtitle={`${p.phone ?? 'no phone'} · joined ${dateTime(p.createdAt)}`}
              trailing={
                p.verification.level === 'unverified' ? (
                  <span className="text-subhead text-[var(--label-secondary)]">Not verified</span>
                ) : (
                  <VerificationBadge verification={p.verification} />
                )
              }
              accessory="chevron"
              onClick={() => setOpen(p)}
            />
          ))}
        </ListSection>
      )}
      {open && <VerificationSheet kind={kind} person={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Jobs drivers gave back or missed. Two points in 30 days pause new jobs; a reviewer may forgive one. */
function DriverStrikes() {
  const say = useErrorText();
  const qc = useQueryClient();
  const [forgive, setForgive] = useState<DriverStrike | null>(null);
  const strikes = useQuery({
    queryKey: ['admin', 'driver-strikes'],
    queryFn: () => api<{ strikes: DriverStrike[] }>('/api/admin/driver-strikes'),
  });
  const waive = useMutation({
    mutationFn: (id: string) => api(`/api/admin/driver-strikes/${id}/waive`, { method: 'POST' }),
    onSuccess: () => {
      setForgive(null);
      return qc.invalidateQueries({ queryKey: ['admin', 'driver-strikes'] });
    },
    // Already forgiven by someone else: show it as it now is.
    onError: () => void qc.invalidateQueries({ queryKey: ['admin', 'driver-strikes'] }),
  });
  const why = (s: DriverStrike) => (s.kind === 'no_show' ? 'did not come (2 points)' : 'gave it back (1 point)');

  if (!strikes.data) {
    return strikes.isError ? (
      <LoadGate isError error={strikes.error} onRetry={() => void strikes.refetch()} retrying={strikes.isFetching} label="the missed jobs" />
    ) : null;
  }
  if (strikes.data.strikes.length === 0) return null;
  return (
    <>
      <ListSection header="Jobs given back or missed" footer="2 points within 30 days: no new jobs for 7 days. Forgive one when it was not the driver's fault.">
        {strikes.data.strikes.map((s) => (
          <ListRow
            key={s.id}
            record
            title={s.driverName}
            subtitle={`${s.jobCode} · ${why(s)} · ${dateTime(s.createdAt)} · ${s.driverPhone}`}
            trailing={<span className="text-subhead text-[var(--label-secondary)]">{s.waivedAt ? 'Forgiven' : 'Forgive'}</span>}
            accessory={s.waivedAt ? undefined : 'chevron'}
            onClick={
              s.waivedAt
                ? undefined
                : () => {
                    waive.reset();
                    setForgive(s);
                  }
            }
          />
        ))}
      </ListSection>
      {forgive && (
        <ConfirmSheet
          title={`Forgive ${forgive.driverName}?`}
          body="It stops counting against them. This cannot be undone."
          summary={[
            { label: 'Job', value: forgive.jobCode },
            { label: 'What happened', value: why(forgive) },
          ]}
          confirm="Forgive it"
          busy={waive.isPending}
          error={waive.error ? say(waive.error, 'Could not forgive that. Try again.') : null}
          onConfirm={() => {
            if (!waive.isPending) waive.mutate(forgive.id);
          }}
          onClose={() => setForgive(null)}
        />
      )}
    </>
  );
}

function VerificationSheet({ kind, person, onClose }: { kind: AdminPersonKind; person: AdminPerson; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const [level, setLevel] = useState<VerificationLevel>(person.verification.level);
  const [checks, setChecks] = useState<VerificationCheck[]>(person.verification.checks);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: { kind: AdminPersonKind; id: string; level: VerificationLevel; checks: VerificationCheck[]; note?: string }) =>
      api<{ verification: Verification }>('/api/admin/verification', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'people'] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });

  const toggle = (c: VerificationCheck) => setChecks((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  const submit = () => {
    // Mirrors the server, so the reviewer hears it before sending.
    const used = level === 'unverified' ? [] : checks;
    if (level !== 'unverified' && used.length === 0) return setProblem('Tick at least one check that you actually made.');
    if (level === 'verified' && !(used.includes('identity') && used.includes('momo_name')))
      return setProblem('Verified needs both the Identity and the MoMo name checks.');
    setProblem(null);
    save.mutate({ kind, id: person.id, level, checks: used, ...(note.trim() ? { note: note.trim() } : {}) });
  };

  return (
    <ConfirmSheet
      title={person.name}
      confirm="Save standing"
      busy={save.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'Phone', value: person.phone ?? 'no phone' },
        { label: 'Now', value: LEVELS.find((l) => l.level === person.verification.level)?.label ?? '' },
        ...(person.verification.at ? [{ label: 'Last changed', value: dateTime(person.verification.at) }] : []),
      ]}
    >
      <div className="flex flex-col gap-4">
        <SegmentedControl watch={level} role="radiogroup" aria-label="Standing">
          {LEVELS.map((l) => (
            <button key={l.level} type="button" role="radio" aria-checked={level === l.level} aria-selected={level === l.level} className={pillItemCls(level === l.level)} onClick={() => setLevel(l.level)}>
              {l.label}
            </button>
          ))}
        </SegmentedControl>
        {level !== 'unverified' && (
          <fieldset className="certificate overflow-hidden">
            <legend className="sr-only">Checks you made</legend>
            {CHECKS.map((c) => (
              <label key={c.check} className="flex min-h-11 cursor-pointer items-start gap-3 border-t border-[var(--separator)] px-4 py-3 first:border-t-0">
                <input type="checkbox" className="mt-1 h-5 w-5 accent-[var(--tint)]" checked={checks.includes(c.check)} onChange={() => toggle(c.check)} />
                <span>
                  <span className="block text-body text-[var(--label)]">{c.label}</span>
                  <span className="block text-footnote text-[var(--label-secondary)]">{c.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <p className="text-footnote text-[var(--label-secondary)]">
          Verified means identity and MoMo name were both checked. It says nothing about the quality of the produce or how good a trader someone is, and people are told so.
        </p>
        <FormField id="admin-verify-note" label="Note" optional="Optional" hint="Kept in the record. The person does not see it.">
          <input id="admin-verify-note" className={inputCls} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

/* ── Reports: what people have told F2M went wrong ──────────────────────── */

const CASE_WORD: Record<AdminCase['category'], string> = {
  payment: 'Money or payment',
  delivery: 'Delivery or driver',
  quality: 'Quality of the produce',
  cancellation: 'Cancel or change an order',
  fraud: 'Someone may be cheating',
  other: 'Something else',
};

function ReportsTab() {
  const [resolved, setResolved] = useState(false);
  const [open, setOpen] = useState<AdminCase | null>(null);
  const query = useQuery({
    queryKey: ['admin', 'cases', resolved],
    queryFn: () => api<{ cases: AdminCase[] }>(`/api/admin/cases${resolved ? '?status=resolved' : ''}`),
    refetchInterval: POLL_MS,
  });
  const cases = query.data?.cases;
  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3 px-1">
        <p className="text-subhead text-[var(--label-secondary)]">{resolved ? 'Solved reports.' : 'Escalated first, then the oldest.'}</p>
        <button type="button" className={`${pillCls} shrink-0 px-4`} aria-pressed={resolved} onClick={() => setResolved(!resolved)}>
          {resolved ? 'Show unsolved' : 'Show solved'}
        </button>
      </div>
      {!cases ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the reports" />
        ) : (
          <Skeleton lines={4} label="Loading reports" />
        )
      ) : cases.length === 0 ? (
        <EmptyState compact title={resolved ? 'Nothing solved yet' : 'No reports waiting'} />
      ) : (
        <ListSection>
          {cases.map((c) => (
            <ListRow
              key={c.id}
              record
              title={CASE_WORD[c.category]}
              subtitle={
                <>
                  {c.reporter?.name ?? 'Unknown'} ({c.reporterKind}) · <span className="serial">{c.reference}</span>
                  <br />
                  {dateTime(c.createdAt)}
                  {c.channel === 'ussd' ? ' · from a basic phone' : ''}
                  {c.overdue && <span className="font-semibold text-[var(--red)]"> · Overdue</span>}
                  {c.callbackRequested && (
                    <span className="mt-1 block w-fit rounded-full bg-[var(--orange-wash)] px-2.5 py-0.5 font-semibold text-[var(--label)]">Asked for a call back</span>
                  )}
                </>
              }
              trailing={<StateBadge state={c.status === 'escalated' ? 'DISPUTED' : c.status === 'resolved' ? 'SETTLED' : 'ACCEPTED'} label={words(c.status)} />}
              accessory="chevron"
              onClick={() => setOpen(c)}
            />
          ))}
        </ListSection>
      )}
      {open && <ReportCaseSheet c={open} onClose={() => setOpen(null)} />}
    </>
  );
}

type CaseMove = '' | 'in_review' | 'escalated' | 'resolved';

function ReportCaseSheet({ c, onClose }: { c: AdminCase; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ['admin', 'case', c.id],
    queryFn: () => api<{ case: AdminCase; events: AdminCaseEvent[] }>(`/api/admin/cases/${c.id}`),
  });
  const [status, setStatus] = useState<CaseMove>('');
  const [note, setNote] = useState('');
  const [answer, setAnswer] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: { status?: CaseMove; note?: string; answer?: string }) =>
      api(`/api/admin/cases/${c.id}`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'cases'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'case', c.id] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });

  const submit = () => {
    const body = {
      ...(status ? { status } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(answer.trim() ? { answer: answer.trim() } : {}),
    };
    if (status === 'resolved' && !answer.trim()) return setProblem('To mark it solved, write the answer the person will get.');
    if (Object.keys(body).length === 0) return setProblem('Change the status, add a note or write an answer first.');
    setProblem(null);
    save.mutate(body);
  };

  return (
    <ConfirmSheet
      title={c.reference}
      confirm={status === 'resolved' ? 'Send answer and mark solved' : answer.trim() ? 'Send answer' : 'Save'}
      busy={save.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'About', value: CASE_WORD[c.category] },
        { label: 'From', value: c.reporter ? `${c.reporter.name}, ${c.reporter.phone ?? 'no phone'}` : 'Unknown' },
        ...(c.callbackRequested ? [{ label: 'Call back', value: 'They asked for a call' }] : []),
        ...(c.order ? [{ label: 'Order', value: `${words(c.order.commodity)}, ${c.order.quantityKg} kg, ${words(c.order.state)}` }] : []),
        { label: 'Status', value: words(c.status) },
      ]}
    >
      <div className="flex flex-col gap-4">
        <div className="certificate px-4 py-3">
          {!detail.data ? (
            detail.isError ? (
              <p className="text-subhead text-[var(--red)]">{say(detail.error, 'Could not load the history.')}</p>
            ) : (
              <Skeleton lines={2} label="Loading history" />
            )
          ) : (
            <ul className="flex flex-col gap-3">
              {detail.data.events.map((e) => (
                <li key={e.id}>
                  <p className="text-footnote text-[var(--label-secondary)]">
                    {e.actor === 'reporter' ? 'Reporter' : 'Reviewer'} · {dateTime(e.createdAt)}
                    {!e.visibleToReporter && ' · private'}
                  </p>
                  <p className="whitespace-pre-wrap break-words text-subhead text-[var(--label)]">
                    {e.text ?? (e.toStatus ? `Status: ${words(e.toStatus)}` : words(e.kind))}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
        <FormField id="case-status" label="Move to">
          <select id="case-status" className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as CaseMove)}>
            <option value="">Leave as it is</option>
            <option value="in_review">Being looked at</option>
            <option value="escalated">Escalated</option>
            <option value="resolved">Solved</option>
          </select>
        </FormField>
        <FormField id="case-answer" label="Answer to the person" hint="Sent to them by text or in the app. Up to 300 characters.">
          <textarea id="case-answer" className={TEXTAREA} maxLength={300} value={answer} onChange={(e) => setAnswer(e.target.value)} />
        </FormField>
        <FormField id="case-note" label="Private note" optional="Optional" hint="Only reviewers see this.">
          <textarea id="case-note" className={TEXTAREA} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

/* ── Refunds ────────────────────────────────────────────────────────────── */

function RefundSheet({ r, owedNow, onClose }: { r: AdminRefund; owedNow: number | null; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  // Starts at what was owed when the sheet opened; only the reviewer changes it.
  const [sentText, setSentText] = useState(asGhs(r.amount));
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [repeat, setRepeat] = useState(false);
  const amount = pesewas(sentText);

  const sent = useMutation({
    mutationFn: (body: { amount: number; reference: string; note?: string; allowRepeat?: boolean }) =>
      api(`/api/admin/refunds/${r.contractId}/sent`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'refunds'] });
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'DUPLICATE_REFERENCE') setRepeat(true);
      // Either way the list may be out of date: a lost reply can mean it was already recorded.
      if (err instanceof ApiError && (err.code === 'REFUND_CHANGED' || err.code === 'DUPLICATE_REFERENCE'))
        void qc.invalidateQueries({ queryKey: ['admin', 'refunds'] });
      setProblem(say(err, 'Could not record that. Nothing was changed.'));
    },
  });

  // The server takes less than is owed (the rest stays listed), never more.
  const notice =
    owedNow === null
      ? 'This refund is no longer on the list. Check whether someone else recorded it before you send anything.'
      : amount !== null && amount > owedNow
        ? `Only ${ghs(owedNow)} is owed now. Check whether someone else recorded part of it before you send anything.`
        : amount !== null && amount > 0 && amount < owedNow
          ? `${ghs(owedNow - amount)} will stay on the list to send.`
          : null;

  const submit = () => {
    if (amount === null || amount <= 0) return setProblem('Enter the amount you sent, like 1250.50.');
    if (owedNow === null || amount > owedNow) return setProblem('This is more than is owed now. Check above before you record anything.');
    const ref = reference.trim();
    if (ref.length < 3) return setProblem('Enter the MoMo transaction id (at least 3 characters).');
    setProblem(null);
    sent.mutate({ amount, reference: ref, ...(note.trim() ? { note: note.trim() } : {}), ...(repeat ? { allowRepeat: true } : {}) });
  };

  return (
    <ConfirmSheet
      title="Send a refund"
      confirm={repeat ? 'One transfer covered both: record it' : amount ? `Record: ${ghs(amount)} sent` : 'Record the refund'}
      busy={sent.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'To', value: `${r.name}, ${r.msisdn}` },
        { label: 'Order', value: <span className="serial">{r.contractId.slice(0, 8)}</span> },
        { label: 'Owed', value: ghs(owedNow ?? 0), money: true, total: true },
      ]}
    >
      <div className="flex flex-col gap-4">
        {notice && (
          <p role="alert" className="rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead text-[var(--label)]">
            {notice}
          </p>
        )}
        <FormField id="admin-refund-amount" label="Amount you sent (GHS)" hint="Change it if you sent only part.">
          <input
            id="admin-refund-amount"
            className={inputCls}
            value={sentText}
            inputMode="decimal"
            autoComplete="off"
            onChange={(e) => {
              setSentText(e.target.value);
              setRepeat(false);
              setProblem(null);
            }}
          />
        </FormField>
        <FormField id="admin-refund-ref" label="MoMo transaction id" hint="Send the money first, then copy the id from the confirmation. Required.">
          <input
            id="admin-refund-ref"
            className={inputCls}
            value={reference}
            maxLength={80}
            autoCapitalize="characters"
            autoComplete="off"
            onChange={(e) => {
              setReference(e.target.value);
              setRepeat(false);
            }}
          />
        </FormField>
        <FormField id="admin-refund-note" label="Note" optional="Optional">
          <input id="admin-refund-note" className={inputCls} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

/* ── Inspections ────────────────────────────────────────────────────────── */

const bandWord = (band: string): string => (band === 'REJECT' ? 'Rejected' : `Grade ${band}`);

/** One inspection inside a claim: what the scale and meter said is never mixed with what the eye said. */
function ClaimInspection({ i }: { i: Inspection }) {
  const f = i.finding;
  const status = { requested: 'asked for, nobody sent yet', assigned: 'inspector sent, no finding yet', done: 'done', cancelled: 'cancelled' }[i.status];
  return (
    <section aria-label="Independent inspection" className="certificate px-4 py-3 text-subhead">
      <p className="font-semibold text-[var(--label)]">Independent inspection: {status}</p>
      <p className="mt-1 text-[var(--label-secondary)]">
        Asked by the {i.requestedBy}, {dateTime(i.requestedAt)}
        {i.completedAt ? ` · reported ${dateTime(i.completedAt)}` : ''}
        {i.inspector && (
          <>
            <br />
            {i.inspector.name}, {i.inspector.credentials}
          </>
        )}
      </p>
      {i.status === 'cancelled' && i.cancelReason && <p className="mt-2 text-[var(--label-secondary)]">“{i.cancelReason}”</p>}
      {f && (
        <>
          <h3 className="mt-3 text-footnote font-semibold text-[var(--label)]">Measured</h3>
          {f.measuredKg == null && f.moisturePercent == null ? (
            <p className="text-[var(--label-secondary)]">Nothing was measured.</p>
          ) : (
            <p className="serial text-[var(--label)]">
              Weight: {f.measuredKg == null ? 'not measured' : `${f.measuredKg} kg`}
              <br />
              Moisture: {f.moisturePercent == null ? 'not measured' : `${f.moisturePercent}%`}
            </p>
          )}
          <h3 className="mt-3 border-t border-[var(--separator)] pt-3 text-footnote font-semibold text-[var(--label)]">Judged by eye</h3>
          <p className="text-[var(--label)]">{bandWord(f.gradeBand)}</p>
          <p className="whitespace-pre-wrap break-words text-[var(--label-secondary)]">“{f.observations}”</p>
          {f.sampleNote && <p className="mt-2 text-[var(--label-secondary)]">Sample: {f.sampleNote}</p>}
          <p className="mt-2 text-footnote text-[var(--label-secondary)]">
            {i.appliedAsGrade ? 'This finding became the order’s grade.' : 'Evidence only: it did not change the order’s grade.'}
          </p>
        </>
      )}
    </section>
  );
}

function useRegions() {
  const regions = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries'), staleTime: 5 * 60_000 }).data?.regions ?? [];
  return { regions, regionName: (code: string) => regions.find((r) => r.code === code)?.name ?? words(code) };
}

const placeWords = (o: AdminInspection['order'], regionName: (code: string) => string): string =>
  [o.community, regionName(o.region)].filter(Boolean).join(', ');

function InspectionsTab({ query }: { query: ReturnType<typeof useQuery<{ inspections: AdminInspection[] }>> }) {
  const { regionName } = useRegions();
  const inspectors = useQuery({
    queryKey: ['admin', 'inspectors'],
    queryFn: () => api<{ inspectors: AdminInspector[] }>('/api/admin/inspectors'),
    refetchInterval: POLL_MS,
  });
  const [open, setOpen] = useState<AdminInspection | null>(null);
  // 'new' appoints someone; an inspector edits them.
  const [editing, setEditing] = useState<AdminInspector | 'new' | null>(null);
  const list = query.data?.inspections;
  const people = inspectors.data?.inspectors;
  const nameOf = (id: string | null) => people?.find((p) => p.id === id)?.name ?? 'an inspector';

  return (
    <>
      {!list ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the inspections" />
        ) : (
          <Skeleton lines={4} label="Loading inspections" />
        )
      ) : list.length === 0 ? (
        <EmptyState compact title="No inspections waiting" body="When a buyer or a farmer asks for an inspector, the request appears here." />
      ) : (
        <ListSection header="Open requests" footer="Oldest first. Send someone who is neither side of the order nor its driver.">
          {list.map((i) => (
            <ListRow
              key={i.id}
              record
              title={`${words(i.order.commodity)} · ${i.order.quantityKg} kg`}
              subtitle={
                <>
                  {placeWords(i.order, regionName)} · asked by the {i.requestedBy}
                  {i.channel === 'ussd' ? ' from a basic phone' : ''}
                  <br />
                  {i.status === 'assigned' ? `Sent: ${nameOf(i.inspectorId)}` : <span className="font-semibold text-[var(--label)]">Nobody sent yet</span>}
                  {' · '}
                  <span className={i.overdue ? 'font-semibold text-[var(--red)]' : undefined}>
                    {i.overdue ? 'Overdue, was due' : 'due'} {dateTime(i.dueAt)}
                  </span>
                </>
              }
              accessory="chevron"
              onClick={() => setOpen(i)}
            />
          ))}
        </ListSection>
      )}

      <div className="mb-2 mt-6 flex items-center justify-between gap-3 px-1">
        <h2 className="text-headline text-[var(--label)]">Inspectors</h2>
        <button type="button" className={`${pillCls} shrink-0 px-4`} onClick={() => setEditing('new')}>
          Add an inspector
        </button>
      </div>
      {!people ? (
        inspectors.isError ? (
          <LoadGate isError error={inspectors.error} onRetry={() => void inspectors.refetch()} retrying={inspectors.isFetching} label="the inspectors" />
        ) : (
          <Skeleton lines={2} label="Loading inspectors" />
        )
      ) : people.length === 0 ? (
        <EmptyState compact title="No inspectors yet" body="Add someone who can go to a farm and judge the produce." />
      ) : (
        <ListSection>
          {people.map((p) => (
            <ListRow
              key={p.id}
              record
              title={p.name}
              subtitle={
                <>
                  {regionName(p.regionCode)} · {p.phone}
                  <br />
                  {p.inspectionsDone} done · {p.credentials}
                </>
              }
              trailing={p.active ? undefined : <span className="text-subhead text-[var(--label-secondary)]">Switched off</span>}
              accessory="chevron"
              onClick={() => setEditing(p)}
            />
          ))}
        </ListSection>
      )}
      {open && <InspectionSheet i={open} inspectors={people ?? []} onClose={() => setOpen(null)} />}
      {editing && (
        <InspectorSheet
          who={editing === 'new' ? null : editing}
          openJobs={editing === 'new' ? 0 : (list ?? []).filter((i) => i.status === 'assigned' && i.inspectorId === editing.id).length}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function InspectionSheet({ i, inspectors, onClose }: { i: AdminInspection; inspectors: AdminInspector[]; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const { regionName } = useRegions();
  const active = inspectors.filter((p) => p.active);
  const near = active.filter((p) => p.regionCode === i.order.region);
  const far = active.filter((p) => p.regionCode !== i.order.region);
  const [move, setMove] = useState<'assign' | 'cancel'>('assign');
  // Empty even when someone is already sent: sending again restarts their time and texts everyone.
  const [inspectorId, setInspectorId] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = active.find((p) => p.id === inspectorId);

  const save = useMutation({
    mutationFn: (v: { path: 'assign' | 'cancel'; body: object }) =>
      api(`/api/admin/inspections/${i.id}/${v.path}`, { method: 'POST', body: JSON.stringify(v.body) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'inspections'] });
      onClose();
    },
    onError: (err) => {
      // NOT_INDEPENDENT and the rest carry the server's own sentence.
      setProblem(say(err, 'Could not do that. Nothing was changed.'));
      if (err instanceof ApiError && (err.code === 'INSPECTION_CLOSED' || err.code === 'INVALID_STATE'))
        void qc.invalidateQueries({ queryKey: ['admin', 'inspections'] });
    },
  });

  const submit = () => {
    if (move === 'assign') {
      if (!chosen) return setProblem('Choose who to send.');
      setProblem(null);
      return save.mutate({ path: 'assign', body: { inspectorId: chosen.id } });
    }
    const text = reason.trim();
    if (text.length < 3 || text.length > 200) return setProblem('Write the reason, 3 to 200 characters.');
    setProblem(null);
    save.mutate({ path: 'cancel', body: { reason: text } });
  };

  const option = (p: AdminInspector) => (
    <option key={p.id} value={p.id}>
      {p.name} · {regionName(p.regionCode)}
      {p.id === i.inspectorId ? ' (already sent)' : ''}
    </option>
  );
  const phoneOf = (x: { name: string; phone: string | null } | null) => (x ? `${x.name}, ${x.phone ?? 'no phone'}` : 'unknown');

  return (
    <ConfirmSheet
      title="Inspection request"
      confirm={move === 'cancel' ? 'Cancel this inspection' : !chosen ? 'Send an inspector' : chosen.id === i.inspectorId ? `Send ${chosen.name} again` : `Send ${chosen.name}`}
      tone={move === 'cancel' ? 'danger' : 'default'}
      busy={save.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'Order', value: `${words(i.order.commodity)}, ${i.order.quantityKg} kg, ${words(i.order.state)}` },
        { label: 'Where', value: placeWords(i.order, regionName) },
        { label: 'Asked by', value: `The ${i.requestedBy}, ${dateTime(i.requestedAt)}` },
        { label: i.overdue ? 'Overdue since' : 'Due', value: dateTime(i.dueAt) },
      ]}
    >
      <div className="flex flex-col gap-4">
        <div className="certificate px-4 py-3 text-subhead">
          {i.reason && <p className="mb-2 text-[var(--label)]">“{i.reason}”</p>}
          <p className="text-[var(--label-secondary)]">
            Buyer: {phoneOf(i.buyer)}
            <br />
            Farmer: {phoneOf(i.farmer)}
          </p>
        </div>
        <SegmentedControl watch={move} role="radiogroup" aria-label="What to do">
          <button type="button" role="radio" aria-checked={move === 'assign'} aria-selected={move === 'assign'} className={pillItemCls(move === 'assign')} onClick={() => { setMove('assign'); setProblem(null); }}>
            Send someone
          </button>
          <button type="button" role="radio" aria-checked={move === 'cancel'} aria-selected={move === 'cancel'} className={pillItemCls(move === 'cancel')} onClick={() => { setMove('cancel'); setProblem(null); }}>
            Cancel it
          </button>
        </SegmentedControl>
        {move === 'cancel' ? (
          <FormField id="admin-inspection-reason" label="Why is it cancelled?" hint="The buyer and the farmer are both told this. 3 to 200 characters.">
            <textarea id="admin-inspection-reason" className={TEXTAREA} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
          </FormField>
        ) : active.length === 0 ? (
          <p className="text-subhead text-[var(--label-secondary)]">No inspector is switched on. Add one first.</p>
        ) : (
          <FormField
            id="admin-inspection-who"
            label="Inspector"
            hint={
              i.order.state === 'FUNDS_HELD'
                ? 'Pickup is not confirmed yet: the finding can only be sent after it is.'
                : 'Both sides get the inspector’s name and phone number.'
            }
          >
            <select
              id="admin-inspection-who"
              className={inputCls}
              value={inspectorId}
              onChange={(e) => {
                setInspectorId(e.target.value);
                setProblem(null);
              }}
            >
              <option value="">Choose…</option>
              {near.length > 0 && <optgroup label={`In ${regionName(i.order.region)}`}>{near.map(option)}</optgroup>}
              {far.length > 0 && <optgroup label="Other regions">{far.map(option)}</optgroup>}
            </select>
          </FormField>
        )}
      </div>
    </ConfirmSheet>
  );
}

/** Appoint an inspector, change their details, or switch them off and on. */
function InspectorSheet({ who, openJobs, onClose }: { who: AdminInspector | null; openJobs: number; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const { regions } = useRegions();
  const [form, setForm] = useState({
    userId: who?.authUserId ?? '',
    name: who?.name ?? '',
    phone: who?.phone ?? '',
    regionCode: who?.regionCode ?? '',
    credentials: who?.credentials ?? '',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setProblem(null);
  };
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'inspectors'] });
    void qc.invalidateQueries({ queryKey: ['admin', 'inspections'] });
    onClose();
  };
  const save = useMutation({
    mutationFn: (body: typeof form) => api('/api/admin/inspectors', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: done,
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });
  const toggle = useMutation({
    mutationFn: (active: boolean) => api(`/api/admin/inspectors/${who!.id}`, { method: 'POST', body: JSON.stringify({ active }) }),
    onSuccess: done,
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });

  const submit = () => {
    const body = {
      userId: form.userId.trim(),
      name: form.name.trim(),
      phone: form.phone.trim(),
      regionCode: form.regionCode,
      credentials: form.credentials.trim(),
    };
    if (!body.userId) return setProblem('Paste the Supabase user id of their login.');
    if (body.name.length < 2) return setProblem('Enter their name.');
    if (body.phone.length < 9) return setProblem('Enter their phone number, like 024 123 4567.');
    if (!body.regionCode) return setProblem('Choose their region.');
    if (body.credentials.length < 3) return setProblem('Say what qualifies them.');
    setProblem(null);
    save.mutate(body);
  };

  return (
    <ConfirmSheet
      title={who ? who.name : 'Add an inspector'}
      // Saving details also switches an inspector back on (the server's rule), so the button says so.
      confirm={!who ? 'Add inspector' : who.active ? 'Save changes' : 'Save and switch on'}
      busy={save.isPending || toggle.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
    >
      <div className="flex flex-col gap-4">
        <FormField id="admin-inspector-user" label="Supabase user id" hint={who ? 'Their login. Add a new inspector to use a different one.' : 'From the Supabase dashboard, under Authentication, Users.'}>
          <input id="admin-inspector-user" className={inputCls} value={form.userId} maxLength={80} readOnly={!!who} autoComplete="off" spellCheck={false} onChange={set('userId')} />
        </FormField>
        <FormField id="admin-inspector-name" label="Name" hint="Both sides of an order see it.">
          <input id="admin-inspector-name" className={inputCls} value={form.name} maxLength={80} autoComplete="off" onChange={set('name')} />
        </FormField>
        <FormField id="admin-inspector-phone" label="Phone">
          <input id="admin-inspector-phone" className={inputCls} type="tel" value={form.phone} maxLength={20} autoComplete="off" onChange={set('phone')} />
        </FormField>
        <FormField id="admin-inspector-region" label="Region">
          <select id="admin-inspector-region" className={inputCls} value={form.regionCode} onChange={set('regionCode')}>
            <option value="">Choose…</option>
            {regions.map((r) => (
              <option key={r.code} value={r.code}>
                {r.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="admin-inspector-creds" label="What qualifies them" hint="Both sides of an order see this.">
          <textarea id="admin-inspector-creds" className={TEXTAREA} value={form.credentials} maxLength={300} onChange={set('credentials')} />
        </FormField>
        {who?.active && openJobs > 0 && (
          <p className="rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead text-[var(--label)]">
            {who.name} has {openJobs} open inspection{openJobs === 1 ? '' : 's'}. Switching off puts {openJobs === 1 ? 'it' : 'them'} back on the waiting list, so send someone else.
          </p>
        )}
        {who && (
          <button
            type="button"
            className={`${pillCls} self-start px-4`}
            disabled={save.isPending || toggle.isPending}
            onClick={() => toggle.mutate(!who.active)}
          >
            {who.active ? 'Switch off: no new jobs, no inspector screens' : 'Switch back on'}
          </button>
        )}
      </div>
    </ConfirmSheet>
  );
}

/* ── Requests to delete an account ──────────────────────────────────────── */

function Deletions({ requests }: { requests: AdminDeletion[] }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const [open, setOpen] = useState<AdminDeletion | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'deletions'] });
    void qc.invalidateQueries({ queryKey: ['admin', 'people'] });
    setOpen(null);
  };
  const complete = useMutation({
    mutationFn: (id: string) => api(`/api/admin/deletions/${id}/complete`, { method: 'POST' }),
    onSuccess: done,
    onError: (err) => {
      setProblem(say(err, 'Could not delete. Nothing was changed.'));
      void qc.invalidateQueries({ queryKey: ['admin', 'deletions'] });
    },
  });
  if (requests.length === 0) return null;
  return (
    <>
      <ListSection header="Asked to be deleted" footer="A request with something still open cannot be done yet.">
        {requests.map((r) => {
          const ready = r.blockers.length === 0;
          return (
            <ListRow
              key={r.id}
              record
              title={`${r.name} (${r.kind})`}
              subtitle={
                <>
                  {r.phone ?? 'no phone'} · asked {dateTime(r.requestedAt)} {r.channel === 'ussd' ? 'from a basic phone' : 'on the web'}
                  {!ready && (
                    <>
                      <br />
                      <span className="text-[var(--orange)]">Waiting: {r.blockers.join('; ')}</span>
                    </>
                  )}
                </>
              }
              {...(ready
                ? {
                    accessory: 'chevron' as const,
                    onClick: () => {
                      setProblem(null);
                      setOpen(r);
                    },
                  }
                : {})}
            />
          );
        })}
      </ListSection>
      {open && (
        <ConfirmSheet
          title="Delete this account?"
          body={`This removes ${open.name}'s name, phone and other details, and takes their listings and requests off the market. It cannot be undone. Records of sales and money are kept.`}
          confirm="Delete permanently"
          tone="danger"
          busy={complete.isPending}
          onConfirm={() => complete.mutate(open.id)}
          onClose={() => setOpen(null)}
          error={problem}
        />
      )}
    </>
  );
}
