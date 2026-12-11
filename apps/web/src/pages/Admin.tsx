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
  type AdminGroup,
  type AdminPriceReport,
  type AdminPriceSource,
  type AdminAdviceRule,
  type AdminFlag,
  type AdminFlagEvent,
  type AdminFlagList,
  type OutlookSwitch,
  type AdminReporter,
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
  toast,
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

type Tab = 'claims' | 'payments' | 'people' | 'inspections' | 'reports' | 'trips' | 'groups' | 'prices' | 'flags' | 'numbers';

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
      <PageHeader title="Reviewer" summary="Claims, manual MoMo payments, who is verified, inspections, reported problems, and farmer groups." />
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
          <button type="button" role="tab" aria-selected={tab === 'groups'} className={pillItemCls(tab === 'groups')} onClick={() => setTab('groups')}>
            Groups
          </button>
          <button type="button" role="tab" aria-selected={tab === 'prices'} className={pillItemCls(tab === 'prices')} onClick={() => setTab('prices')}>
            Prices
          </button>
          <button type="button" role="tab" aria-selected={tab === 'flags'} className={pillItemCls(tab === 'flags')} onClick={() => setTab('flags')}>
            Flags
          </button>
          <button type="button" role="tab" aria-selected={tab === 'numbers'} className={pillItemCls(tab === 'numbers')} onClick={() => setTab('numbers')}>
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
      ) : tab === 'groups' ? (
        <GroupsTab />
      ) : tab === 'prices' ? (
        <PricesTab />
      ) : tab === 'flags' ? (
        <FlagsTab />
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

/* ── Prices: market reports waiting for a check, and the people who send them ── */

const REPORTER_KIND: Record<AdminReporter['kind'], string> = { agent: 'Field agent', aggregator: 'Aggregator', driver: 'Driver', queen: 'Market queen' };

function PricesTab() {
  const [report, setReport] = useState<AdminPriceReport | null>(null);
  const [reporter, setReporter] = useState<AdminReporter | null>(null);
  const [adding, setAdding] = useState(false);
  const held = useQuery({
    queryKey: ['admin', 'price-reports'],
    queryFn: () => api<{ reports: AdminPriceReport[] }>('/api/admin/price-reports'),
    refetchInterval: POLL_MS,
  });
  const reporters = useQuery({
    queryKey: ['admin', 'reporters'],
    queryFn: () => api<{ reporters: AdminReporter[] }>('/api/admin/reporters'),
    refetchInterval: POLL_MS,
  });
  return (
    <>
      <p className="mb-4 px-1 text-subhead text-[var(--label-secondary)]">
        A report far from the usual price waits here and counts for nothing until a person decides. Nothing on this tab pays anyone.
      </p>

      <SourcesPanel />
      <OutlookSwitchesPanel />
      <AdviceRulesPanel />

      <h2 className="mb-2 mt-8 px-1 text-title3 text-[var(--label)]">Waiting for a check{held.data?.reports.length ? ` (${held.data.reports.length})` : ''}</h2>
      {!held.data ? (
        held.isError ? (
          <LoadGate isError error={held.error} onRetry={() => void held.refetch()} retrying={held.isFetching} label="the price reports" />
        ) : (
          <Skeleton lines={3} label="Loading price reports" />
        )
      ) : held.data.reports.length === 0 ? (
        <EmptyState compact title="No price reports waiting" />
      ) : (
        <ListSection>
          {held.data.reports.map((r) => (
            <ListRow
              key={r.id}
              record
              title={`${words(r.commodityCode)} · ${ghs(r.pricePerKg)} per kg`}
              subtitle={
                <>
                  {[r.market, r.regionCode ? words(r.regionCode) : null].filter(Boolean).join(', ')}
                  <br />
                  {r.reporter ? `${r.reporter.name} (${REPORTER_KIND[r.reporter.kind].toLowerCase()})` : 'Unknown reporter'} · {dateTime(r.createdAt)}
                  <br />
                  {r.usualPerKg !== null && r.ratio !== null
                    ? `Usual ${ghs(r.usualPerKg)} per kg. This is ${r.ratio.toLocaleString('en-GH', { maximumFractionDigits: 1 })} times the usual.`
                    : 'No usual price to compare with yet.'}
                </>
              }
              accessory="chevron"
              onClick={() => setReport(r)}
            />
          ))}
        </ListSection>
      )}

      <div className="mb-2 mt-8 flex items-center justify-between gap-3 px-1">
        <h2 className="text-title3 text-[var(--label)]">Reporters</h2>
        <button type="button" className={`${pillCls} shrink-0 px-4`} onClick={() => setAdding(true)}>
          Add a reporter
        </button>
      </div>
      {!reporters.data ? (
        reporters.isError ? (
          <LoadGate isError error={reporters.error} onRetry={() => void reporters.refetch()} retrying={reporters.isFetching} label="the reporters" />
        ) : (
          <Skeleton lines={3} label="Loading reporters" />
        )
      ) : reporters.data.reporters.length === 0 ? (
        <EmptyState compact title="No reporters yet" body="A reporter is a field agent, aggregator, driver or market queen you appoint to send market prices." />
      ) : (
        <ListSection>
          {reporters.data.reporters.map((r) => (
            <ListRow
              key={r.id}
              record
              title={r.name}
              subtitle={
                <>
                  {REPORTER_KIND[r.kind]} · {words(r.regionCode)} · {r.phone}
                  {r.authUserId ? '' : ' · no web login'}
                  <br />
                  {r.reportsToday} {r.reportsToday === 1 ? 'report' : 'reports'} today · counts for {Math.round(r.weight * 100)}%
                </>
              }
              trailing={<StateBadge state={r.status === 'active' ? 'SETTLED' : 'ACCEPTED'} label={r.status === 'active' ? 'Active' : 'Paused'} />}
              accessory="chevron"
              onClick={() => setReporter(r)}
            />
          ))}
        </ListSection>
      )}
      {report && <DecideReportSheet r={report} onClose={() => setReport(null)} />}
      {reporter && <ReporterSheet r={reporter} onClose={() => setReporter(null)} />}
      {adding && <AddReporterSheet onClose={() => setAdding(false)} />}
    </>
  );
}

/** Advice rules: every rule, its source and expiry, how people rated it, and a switch to pull one at once. */
const RULE_STATE: Record<AdminAdviceRule['state'], string> = { live: 'Showing', draft: 'Draft', retired: 'Retired', expired: 'Expired', suppressed: 'Pulled' };

function AdviceRulesPanel() {
  const [rule, setRule] = useState<AdminAdviceRule | null>(null);
  const query = useQuery({
    queryKey: ['admin', 'advice-rules'],
    queryFn: () => api<{ rules: AdminAdviceRule[] }>('/api/admin/advice-rules'),
    refetchInterval: POLL_MS,
  });
  const rules = query.data?.rules;
  return (
    <>
      <h2 className="mb-1 mt-8 px-1 text-title3 text-[var(--label)]">Advice rules</h2>
      <p className="mb-2 px-1 text-footnote text-[var(--label-secondary)]">
        Every rule comes from published research and has not been reviewed by a Ghanaian agronomist. Pulling a rule stops it showing everywhere at once.
      </p>
      {!rules ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the advice rules" />
        ) : (
          <Skeleton lines={3} label="Loading advice rules" />
        )
      ) : (
        <ListSection>
          {rules.map((r) => (
            <ListRow
              key={r.id}
              record
              title={words(r.id)}
              subtitle={
                <>
                  {r.source.title}
                  <br />
                  Version {r.version} · expires {r.expiresOn} · {r.feedback.helpful} useful, {r.feedback.not_helpful} not useful, {r.feedback.wrong} wrong
                  {r.suppression?.suppressed ? (
                    <>
                      <br />
                      Pulled: {r.suppression.note}
                    </>
                  ) : null}
                </>
              }
              trailing={<StateBadge state={r.state === 'live' ? 'SETTLED' : 'ACCEPTED'} label={RULE_STATE[r.state]} />}
              accessory="chevron"
              onClick={() => setRule(r)}
            />
          ))}
        </ListSection>
      )}
      {rule && <AdviceRuleSheet r={rule} onClose={() => setRule(null)} />}
    </>
  );
}

function AdviceRuleSheet({ r, onClose }: { r: AdminAdviceRule; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const pulled = r.state === 'suppressed';
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api(`/api/admin/advice-rules/${encodeURIComponent(r.id)}/suppress`, { method: 'POST', body: JSON.stringify({ suppressed: !pulled, note: note.trim() }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'advice-rules'] });
      void qc.invalidateQueries({ queryKey: ['advice'] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });
  const submit = () => {
    if (note.trim().length < 3) return setProblem('Say why, in a few words. It is kept in the record.');
    setProblem(null);
    save.mutate();
  };
  return (
    <ConfirmSheet
      title={words(r.id)}
      confirm={pulled ? 'Put this rule back' : 'Pull this rule'}
      busy={save.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'State', value: RULE_STATE[r.state] },
        { label: 'For', value: r.audience },
        { label: 'Source', value: r.source.title },
        { label: 'Evidence', value: r.evidenceGrade },
        { label: 'Expires', value: r.expiresOn },
      ]}
    >
      <div className="flex flex-col gap-4">
        <p className="text-footnote text-[var(--label-secondary)]">
          {pulled ? 'The rule shows again where its conditions are met.' : 'Farmers, buyers and the phone menu stop seeing this rule at once. Use it when the advice looks wrong.'}
        </p>
        <FormField id="rule-note" label="Why" hint="Kept in the record.">
          <input id="rule-note" className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

/** Outlooks (the price, supply and demand estimates on a crop page) a person has switched off for one crop. */
const OUTLOOK_KIND: Record<OutlookSwitch['kind'], string> = { price: 'Price outlook', supply: 'Supply outlook', demand: 'Demand outlook' };

function OutlookSwitchesPanel() {
  const [sheet, setSheet] = useState<{ commodityCode: string; kind: OutlookSwitch['kind']; suppressed: boolean } | 'new' | null>(null);
  const query = useQuery({
    queryKey: ['admin', 'outlook-switches'],
    queryFn: () => api<{ switches: OutlookSwitch[] }>('/api/admin/outlook-switches'),
    refetchInterval: POLL_MS,
  });
  const switches = query.data?.switches;
  return (
    <>
      <div className="mb-1 mt-8 flex items-center justify-between gap-3 px-1">
        <h2 className="text-title3 text-[var(--label)]">Outlook switches</h2>
        <button type="button" className={`${pillCls} shrink-0 px-4`} onClick={() => setSheet('new')}>
          Hide an outlook
        </button>
      </div>
      <p className="mb-2 px-1 text-footnote text-[var(--label-secondary)]">
        Use this when a source looks wrong. A hidden outlook shows nothing to farmers and buyers for that crop until it is switched back on.
      </p>
      {!switches ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the outlook switches" />
        ) : (
          <Skeleton lines={2} label="Loading outlook switches" />
        )
      ) : switches.length === 0 ? (
        <EmptyState compact title="Nothing is hidden" body="Every outlook that has enough data is showing." />
      ) : (
        <ListSection>
          {switches.map((s) => (
            <ListRow
              key={`${s.commodityCode}-${s.kind}`}
              record
              title={`${words(s.commodityCode)} · ${OUTLOOK_KIND[s.kind].toLowerCase()}`}
              subtitle={
                <>
                  {s.note}
                  <br />
                  {s.reviewer ? `${s.reviewer.replace(/^admin:/, '')} · ` : ''}
                  {dateTime(s.updatedAt)}
                </>
              }
              trailing={<StateBadge state={s.suppressed ? 'ACCEPTED' : 'SETTLED'} label={s.suppressed ? 'Hidden' : 'Showing'} />}
              accessory="chevron"
              onClick={() => setSheet({ commodityCode: s.commodityCode, kind: s.kind, suppressed: !s.suppressed })}
            />
          ))}
        </ListSection>
      )}
      {sheet && <OutlookSwitchSheet preset={sheet === 'new' ? null : sheet} onClose={() => setSheet(null)} />}
    </>
  );
}

function OutlookSwitchSheet({ preset, onClose }: { preset: { commodityCode: string; kind: OutlookSwitch['kind']; suppressed: boolean } | null; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const registries = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const [commodityCode, setCommodityCode] = useState(preset?.commodityCode ?? '');
  const [kind, setKind] = useState<OutlookSwitch['kind']>(preset?.kind ?? 'price');
  const suppressed = preset?.suppressed ?? true;
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api('/api/admin/outlook-switches', { method: 'POST', body: JSON.stringify({ commodityCode, kind, suppressed, note: note.trim() }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'outlook-switches'] });
      void qc.invalidateQueries({ queryKey: ['outlook-price'] });
      void qc.invalidateQueries({ queryKey: ['outlook-supply'] });
      void qc.invalidateQueries({ queryKey: ['outlook-demand'] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });
  const submit = () => {
    if (!commodityCode) return setProblem('Choose the crop.');
    if (note.trim().length < 3) return setProblem('Say why, in a few words. It is kept in the record.');
    setProblem(null);
    save.mutate();
  };
  return (
    <ConfirmSheet
      title={preset ? `${words(preset.commodityCode)} · ${OUTLOOK_KIND[preset.kind].toLowerCase()}` : 'Hide an outlook'}
      confirm={suppressed ? 'Hide this outlook' : 'Show this outlook again'}
      busy={save.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
    >
      <div className="flex flex-col gap-4">
        <p className="text-footnote text-[var(--label-secondary)]">
          {suppressed ? 'Farmers and buyers will see no outlook of this kind for this crop. The crop page and the phone menu both stop showing it.' : 'The outlook shows again as soon as it has enough data.'}
        </p>
        {!preset && (
          <>
            <FormField id="os-crop" label="Crop">
              <select id="os-crop" className={inputCls} value={commodityCode} onChange={(e) => setCommodityCode(e.target.value)}>
                <option value="">Choose</option>
                {(registries.data?.commodities ?? []).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="os-kind" label="Which outlook">
              <select id="os-kind" className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as OutlookSwitch['kind'])}>
                {(Object.keys(OUTLOOK_KIND) as Array<OutlookSwitch['kind']>).map((k) => (
                  <option key={k} value={k}>
                    {OUTLOOK_KIND[k]}
                  </option>
                ))}
              </select>
            </FormField>
          </>
        )}
        <FormField id="os-note" label="Why" hint="Kept in the record.">
          <input id="os-note" className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

/** Published sources (the ministry's file, WFP, the World Bank): when each was last fetched, and a way to fetch now. */
function SourcesPanel() {
  const [fetching, setFetching] = useState<AdminPriceSource | null>(null);
  const query = useQuery({
    queryKey: ['admin', 'price-sources'],
    queryFn: () => api<{ fetchEnabled: boolean; sources: AdminPriceSource[] }>('/api/admin/price-sources'),
    refetchInterval: POLL_MS,
  });
  const sources = query.data?.sources;
  return (
    <>
      <h2 className="mb-1 px-1 text-title3 text-[var(--label)]">Published sources</h2>
      <p className="mb-2 px-1 text-footnote text-[var(--label-secondary)]">
        These show on the price board on their own line, with their credit and date. They never set the headline price.
        {query.data && !query.data.fetchEnabled ? ' Automatic fetching is off on this server, so nothing here is fetched.' : ''}
      </p>
      {!sources ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the price sources" />
        ) : (
          <Skeleton lines={3} label="Loading price sources" />
        )
      ) : (
        <ListSection>
          {sources.map((s) => (
            <ListRow
              key={s.source}
              record
              title={s.label}
              subtitle={
                <>
                  {s.manual
                    ? 'Imported by hand. Never fetched automatically.'
                    : s.lastOkAt
                      ? `Fetched ${dateTime(s.lastOkAt)} · ${s.lastRows ?? 0} rows · data to ${s.lastDataDate ?? 'unknown'}`
                      : 'Not fetched yet.'}
                  {s.lastError && (
                    <>
                      <br />
                      <span className="font-semibold text-[var(--red)]">Last try failed{s.lastRunAt ? ` (${dateTime(s.lastRunAt)})` : ''}: {s.lastError}. The old data stays.</span>
                    </>
                  )}
                  <br />
                  {s.note}
                </>
              }
              accessory={!s.manual && query.data?.fetchEnabled ? 'chevron' : undefined}
              onClick={!s.manual && query.data?.fetchEnabled ? () => setFetching(s) : undefined}
            />
          ))}
        </ListSection>
      )}
      {fetching && <FetchSourceSheet s={fetching} onClose={() => setFetching(null)} />}
    </>
  );
}

function FetchSourceSheet({ s, onClose }: { s: AdminPriceSource; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () => api(`/api/admin/price-sources/${s.source}/fetch`, { method: 'POST', body: JSON.stringify({ note: note.trim() }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'price-sources'] });
      void qc.invalidateQueries({ queryKey: ['price-board'] });
      onClose();
    },
    onError: (err) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'price-sources'] });
      setProblem(say(err, 'The fetch did not finish. Nothing was changed.'));
    },
  });
  const submit = () => {
    if (note.trim().length < 3) return setProblem('Say why, in a few words. It is kept in the record.');
    setProblem(null);
    run.mutate();
  };
  return (
    <ConfirmSheet
      title={s.label}
      confirm={run.isPending ? 'Fetching, this can take a minute…' : 'Fetch now'}
      busy={run.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'Last fetched', value: s.lastOkAt ? dateTime(s.lastOkAt) : 'Never' },
        { label: 'Data to', value: s.lastDataDate ?? 'Unknown' },
      ]}
    >
      <div className="flex flex-col gap-4">
        <p className="text-footnote text-[var(--label-secondary)]">
          This asks the source for its file now. If it fails, the old data stays and the reason shows on the list. It can take up to about a minute.
        </p>
        <FormField id="source-note" label="Why" hint="Kept in the record.">
          <input id="source-note" className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

function DecideReportSheet({ r, onClose }: { r: AdminPriceReport; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const [to, setTo] = useState<'accepted' | 'rejected'>('rejected');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api(`/api/admin/price-reports/${r.id}`, { method: 'POST', body: JSON.stringify({ to, note: note.trim() }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'price-reports'] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });
  const submit = () => {
    if (note.trim().length < 3) return setProblem('Say why, in a few words. It is kept in the record.');
    setProblem(null);
    save.mutate();
  };
  return (
    <ConfirmSheet
      title={`${words(r.commodityCode)} · ${ghs(r.pricePerKg)} per kg`}
      confirm={to === 'accepted' ? 'Count this price' : 'Reject this price'}
      busy={save.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'Where', value: [r.market, r.regionCode ? words(r.regionCode) : null].filter(Boolean).join(', ') || 'Not given' },
        { label: 'Reporter', value: r.reporter ? `${r.reporter.name}, ${REPORTER_KIND[r.reporter.kind].toLowerCase()}` : 'Unknown' },
        { label: 'Usual price', value: r.usualPerKg !== null ? `${ghs(r.usualPerKg)} per kg` : 'None yet' },
        { label: 'Seen on', value: dateTime(r.observedAt) },
      ]}
    >
      <div className="flex flex-col gap-4">
        <SegmentedControl watch={to} role="radiogroup" aria-label="Decision">
          {(['rejected', 'accepted'] as const).map((d) => (
            <button key={d} type="button" role="radio" aria-checked={to === d} aria-selected={to === d} className={pillItemCls(to === d)} onClick={() => setTo(d)}>
              {d === 'accepted' ? 'Count it' : 'Reject it'}
            </button>
          ))}
        </SegmentedControl>
        <p className="text-footnote text-[var(--label-secondary)]">
          Counting it puts the price on the board from now on. Rejecting it means it never counts. Neither can be undone here. If you doubt it, call the reporter first.
        </p>
        <FormField id="price-note" label="Why" hint="Kept in the record. The reporter does not see it.">
          <input id="price-note" className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

function ReporterSheet({ r, onClose }: { r: AdminReporter; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const next = r.status === 'active' ? 'paused' : 'active';
  const save = useMutation({
    mutationFn: () => api(`/api/admin/reporters/${r.id}`, { method: 'POST', body: JSON.stringify({ status: next, note: note.trim() }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'reporters'] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });
  const submit = () => {
    if (note.trim().length < 3) return setProblem('Say why, in a few words. It is kept in the record.');
    setProblem(null);
    save.mutate();
  };
  return (
    <ConfirmSheet
      title={r.name}
      confirm={next === 'paused' ? 'Pause this reporter' : 'Let them report again'}
      busy={save.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'Kind', value: REPORTER_KIND[r.kind] },
        { label: 'Area', value: words(r.regionCode) },
        { label: 'Phone', value: r.phone },
        { label: 'Web login', value: r.authUserId ? 'Linked' : 'Not linked yet. Phone menu only.' },
        { label: 'Counts for', value: `${Math.round(r.weight * 100)}% (reliability ${Math.round(r.reliability * 100)}%)` },
        { label: 'Today', value: `${r.reportsToday} ${r.reportsToday === 1 ? 'report' : 'reports'}` },
      ]}
    >
      <div className="flex flex-col gap-4">
        <p className="text-footnote text-[var(--label-secondary)]">
          {r.status === 'active'
            ? 'Pausing stops their new reports and takes their past ones off the board.'
            : 'They are paused. Letting them report again puts their reports back on the board.'}
        </p>
        <FormField id="reporter-note" label="Why" hint="Kept in the record.">
          <input id="reporter-note" className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

function AddReporterSheet({ onClose }: { onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const registries = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [regionCode, setRegionCode] = useState('');
  const [kind, setKind] = useState<AdminReporter['kind']>('agent');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api<{ reporter: AdminReporter }>('/api/admin/reporters', { method: 'POST', body: JSON.stringify({ name: name.trim(), phone: phone.trim(), regionCode, kind, note: note.trim() }) }),
    onSuccess: ({ reporter }) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'reporters'] });
      toast(reporter.authUserId ? `${reporter.name} added and linked to their web login.` : `${reporter.name} added. Not linked to a web login yet: phone menu only.`);
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not add them. Nothing was changed.')),
  });
  const submit = () => {
    if (name.trim().length < 2) return setProblem('Enter their name.');
    if (phone.trim().replace(/\D/g, '').length < 9) return setProblem('Enter their phone number.');
    if (!regionCode) return setProblem('Choose the region they report from.');
    if (note.trim().length < 3) return setProblem('Say why you are adding them, in a few words.');
    setProblem(null);
    save.mutate();
  };
  return (
    <ConfirmSheet title="Add a reporter" confirm="Add reporter" busy={save.isPending} onConfirm={submit} onClose={onClose} error={problem}>
      <div className="flex flex-col gap-4">
        <p className="text-footnote text-[var(--label-secondary)]">
          They send market prices by the phone menu. Their reports count for a little at first and more over two weeks. Adding someone here promises them nothing.
        </p>
        <FormField id="rep-name" label="Name">
          <input id="rep-name" className={inputCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </FormField>
        <FormField id="rep-phone" label="Phone number" hint="If this number has a web login, they can report there too.">
          <input id="rep-phone" className={inputCls} inputMode="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} />
        </FormField>
        <FormField id="rep-region" label="Region they report from">
          <select id="rep-region" className={inputCls} value={regionCode} onChange={(e) => setRegionCode(e.target.value)}>
            <option value="">Choose</option>
            {(registries.data?.regions ?? []).map((r) => (
              <option key={r.code} value={r.code}>
                {r.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="rep-kind" label="Who they are">
          <select id="rep-kind" className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as AdminReporter['kind'])}>
            {(Object.keys(REPORTER_KIND) as Array<AdminReporter['kind']>).map((k) => (
              <option key={k} value={k}>
                {REPORTER_KIND[k]}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="rep-note" label="Why" hint="Kept in the record.">
          <input id="rep-note" className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </FormField>
      </div>
    </ConfirmSheet>
  );
}

/* ── Flags: things worth a look, found by rules. A question for a person, never a finding. ── */

const FLAG_SEVERITY: Record<AdminFlag['severity'], { state: string; label: string }> = {
  urgent: { state: 'FUNDING_FAILED', label: 'Urgent' },
  review: { state: 'FUNDS_HELD', label: 'Worth a look' },
  info: { state: 'ACCEPTED', label: 'For information' },
};
const FLAG_STATUS_WORD: Record<AdminFlag['status'], string> = {
  open: 'Open',
  in_review: 'Being looked at',
  dismissed: 'Not a concern',
  confirmed: 'Confirmed',
  expired: 'Closed itself',
};
const FLAG_SUBJECT: Record<AdminFlag['subject']['kind'], string> = { farmer: 'Farmer', buyer: 'Buyer', lot: 'Listing', contract: 'Order', group: 'Group' };
const FLAG_SECTIONS: Array<{ category: AdminFlag['category']; title: string; hint: string }> = [
  { category: 'system', title: 'Across the platform', hint: 'Something that affects many people at once.' },
  { category: 'help', title: 'Someone may need a hand', hint: 'Not a concern about a person. A reason to reach out.' },
  { category: 'trust', title: 'Worth a look', hint: 'A pattern a person should check. It may have a harmless reason.' },
];
const flagOpen = (f: AdminFlag) => f.status === 'open' || f.status === 'in_review';

/** A flag's own numbers, scalars only: ids and counts. */
function factLines(value: unknown): Array<[string, string]> {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]): Array<[string, string]> => {
    if (v === null || v === undefined) return [];
    if (Array.isArray(v)) return [[words(k), v.length === 1 ? String(v[0]) : `${v.length} items`]];
    if (typeof v === 'object') return factLines(v).map(([k2, v2]) => [`${words(k)} ${k2.toLowerCase()}`, v2]);
    return [[words(k), typeof v === 'number' ? v.toLocaleString('en-GH', { maximumFractionDigits: 2 }) : String(v)]];
  });
}

function FlagsTab() {
  const [open, setOpen] = useState<AdminFlag | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const qc = useQueryClient();
  const say = useErrorText();
  // A trial run's flags are marked shadow and listed only when asked for; once flags go live, both kinds can exist.
  const query = useQuery({
    queryKey: ['admin', 'flags'],
    queryFn: async (): Promise<AdminFlagList> => {
      const [live, trial] = await Promise.all([api<AdminFlagList>('/api/admin/flags?shadow=0&limit=200'), api<AdminFlagList>('/api/admin/flags?shadow=1&limit=200')]);
      return { mode: live.mode, flags: [...live.flags, ...trial.flags].sort((a, b) => b.createdAt - a.createdAt), nextCursor: live.nextCursor ?? trial.nextCursor };
    },
    refetchInterval: POLL_MS,
  });
  const run = useMutation({
    mutationFn: () => api('/api/admin/flags/run', { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => {
      setNote('The check ran. New flags show here.');
      void qc.invalidateQueries({ queryKey: ['admin', 'flags'] });
    },
    onError: (err) => setNote(say(err, 'The check did not run. Nothing was changed.')),
  });
  const data = query.data;
  const flags = data?.flags ?? [];
  const shown = flags.filter((f) => showClosed || flagOpen(f));
  const closed = flags.length - flags.filter(flagOpen).length;
  const order = { urgent: 0, review: 1, info: 2 } as const;
  return (
    <>
      <p className="mb-2 px-1 text-subhead text-[var(--label-secondary)]">
        A flag is a question for a person, not a finding. Nothing here is shown to the people named, and nothing here changes an account, a listing, an order or a payment. A flag closes by itself after 30 days if nobody acts.
      </p>
      {data?.mode === 'shadow' && (
        <p className="mb-3 rounded-notice bg-[var(--orange-wash)] px-3 py-2 text-subhead text-[var(--label)]">
          Trial run. The rules are running to be tested, and only staff see the results. Some of these flags may be wrong.
        </p>
      )}
      {data?.mode === 'off' && (
        <p className="mb-3 rounded-notice bg-[var(--fill)] px-3 py-2 text-subhead text-[var(--label)]">Risk checks are switched off on this server, so nothing new is being found.</p>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2 px-1">
        <button type="button" className={`${pillCls} px-4`} disabled={run.isPending || data?.mode === 'off'} onClick={() => run.mutate()}>
          {run.isPending ? 'Checking…' : 'Check now'}
        </button>
        {closed > 0 && (
          <button type="button" className={`${pillCls} px-4`} aria-pressed={showClosed} onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? 'Hide closed' : `Show ${closed} closed`}
          </button>
        )}
      </div>
      {note && (
        <p role="status" className="mb-3 px-1 text-footnote text-[var(--label-secondary)]">
          {note}
        </p>
      )}
      {!data ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the flags" />
        ) : (
          <Skeleton lines={4} label="Loading flags" />
        )
      ) : shown.length === 0 ? (
        <EmptyState compact title="Nothing to look at" body="No rule has found anything worth a person's time." />
      ) : (
        FLAG_SECTIONS.map((sec) => {
          const rows = shown.filter((f) => f.category === sec.category).sort((a, b) => order[a.severity] - order[b.severity] || b.createdAt - a.createdAt);
          if (rows.length === 0) return null;
          return (
            <section key={sec.category} className="mb-6" aria-label={sec.title}>
              <h2 className="px-1 text-title3 text-[var(--label)]">{sec.title}</h2>
              <p className="mb-2 px-1 text-footnote text-[var(--label-secondary)]">{sec.hint}</p>
              <ListSection>
                {rows.map((f) => (
                  <ListRow
                    key={f.id}
                    record
                    title={f.ruleTitle}
                    subtitle={
                      <>
                        {f.sentence}
                        <br />
                        {FLAG_SUBJECT[f.subject.kind]} · {f.ageDays === 0 ? 'found today' : `found ${f.ageDays} ${f.ageDays === 1 ? 'day' : 'days'} ago`}
                        {f.moneyAtStake ? ` · ${ghs(f.moneyAtStake)} involved` : ''}
                        {f.shadow ? ' · trial' : ''}
                        {!flagOpen(f) ? ` · ${FLAG_STATUS_WORD[f.status].toLowerCase()}` : ''}
                      </>
                    }
                    trailing={flagOpen(f) ? <StateBadge state={FLAG_SEVERITY[f.severity].state} label={FLAG_SEVERITY[f.severity].label} /> : <StateBadge state="ACCEPTED" label={FLAG_STATUS_WORD[f.status]} />}
                    accessory="chevron"
                    onClick={() => setOpen(f)}
                  />
                ))}
              </ListSection>
            </section>
          );
        })
      )}
      {open && <FlagSheet f={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function FlagSheet({ f, onClose }: { f: AdminFlag; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ['admin', 'flag', f.id],
    queryFn: () => api<{ flag: AdminFlag & { events: AdminFlagEvent[] } }>(`/api/admin/flags/${encodeURIComponent(f.id)}?shadow=1`),
  });
  const closedAlready = !flagOpen(f);
  const [to, setTo] = useState<'in_review' | 'dismissed' | 'confirmed'>(f.status === 'in_review' ? 'dismissed' : 'in_review');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api(`/api/admin/flags/${encodeURIComponent(f.id)}`, { method: 'POST', body: JSON.stringify({ to, note: note.trim() }) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'flags'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'flag', f.id] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });
  const submit = () => {
    if (note.trim().length < 3) return setProblem('Say why, in a few words. It is kept in the record.');
    setProblem(null);
    save.mutate();
  };
  const found = factLines(f.found);
  const needs = factLines(f.minimumEvidence);
  const events = detail.data?.flag.events ?? [];
  return (
    <ConfirmSheet
      title={f.ruleTitle}
      confirm={closedAlready ? 'Close' : to === 'in_review' ? 'Mark as being looked at' : to === 'dismissed' ? 'Not a concern' : 'Confirm'}
      busy={save.isPending}
      onConfirm={closedAlready ? onClose : submit}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'About', value: `${FLAG_SUBJECT[f.subject.kind]} ${f.subject.id.slice(0, 8)}` },
        { label: 'How serious', value: FLAG_SEVERITY[f.severity].label },
        { label: 'Where it stands', value: FLAG_STATUS_WORD[f.status] },
        ...(f.moneyAtStake ? [{ label: 'Money involved', value: ghs(f.moneyAtStake) }] : []),
        { label: 'Closes itself', value: f.expiresAt ? dateTime(f.expiresAt) : 'Already closed' },
      ]}
    >
      <div className="flex flex-col gap-4">
        <p className="text-subhead leading-relaxed text-[var(--label)]">{f.sentence}</p>
        {f.shadow && <p className="text-footnote text-[var(--label-secondary)]">This came from a trial run, so it may be wrong. Only staff can see it.</p>}

        {found.length > 0 && (
          <div>
            <h3 className="text-subhead font-semibold text-[var(--label)]">What was found</h3>
            <dl className="mt-1 text-subhead text-[var(--label-secondary)]">
              {found.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt>{k}</dt>
                  <dd className="serial text-[var(--label)]">{v}</dd>
                </div>
              ))}
            </dl>
            {needs.length > 0 && <p className="mt-1 text-footnote text-[var(--label-secondary)]">The rule needs at least: {needs.map(([k, v]) => `${k.toLowerCase()} ${v}`).join(', ')}.</p>}
          </div>
        )}

        {f.harmlessExplanations.length > 0 && (
          <div>
            <h3 className="text-subhead font-semibold text-[var(--label)]">Harmless reasons to rule out first</h3>
            <ul className="mt-1 flex flex-col gap-1 text-subhead text-[var(--label-secondary)]">
              {f.harmlessExplanations.map((h) => (
                <li key={h.key}>
                  {h.label} <span className="font-semibold text-[var(--label)]">({h.state === 'present' ? 'seen' : h.state === 'absent' ? 'not seen' : 'not known'})</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {f.suggestedActions.length > 0 && (
          <div>
            <h3 className="text-subhead font-semibold text-[var(--label)]">Things a person might do</h3>
            <ul className="mt-1 list-disc pl-5 text-subhead text-[var(--label-secondary)]">
              {f.suggestedActions.map((a) => (
                <li key={a.key}>{a.label}</li>
              ))}
            </ul>
          </div>
        )}

        {events.length > 0 && (
          <div>
            <h3 className="text-subhead font-semibold text-[var(--label)]">What has happened</h3>
            <ul className="mt-1 flex flex-col gap-1 text-footnote text-[var(--label-secondary)]">
              {events.map((e) => (
                <li key={e.id}>
                  {dateTime(e.at)} · {e.toStatus ? FLAG_STATUS_WORD[e.toStatus] : e.kind === 'opened' ? (e.note ? '' : 'Found') : 'Note'}
                  {e.reviewer && e.reviewer !== 'system' ? ` · ${e.reviewer.replace(/^admin:/, '')}` : ''}
                  {e.note ? (e.kind === 'opened' && !e.toStatus ? e.note : `: ${e.note}`) : ''}
                </li>
              ))}
            </ul>
          </div>
        )}

        {!closedAlready && (
          <>
            <SegmentedControl watch={to} role="radiogroup" aria-label="Where this flag stands">
              {(['in_review', 'dismissed', 'confirmed'] as const)
                .filter((d) => d !== 'in_review' || f.status !== 'in_review')
                .map((d) => (
                <button key={d} type="button" role="radio" aria-checked={to === d} aria-selected={to === d} className={pillItemCls(to === d)} onClick={() => setTo(d)}>
                  {d === 'in_review' ? 'Looking' : d === 'dismissed' ? 'Not a concern' : 'Confirmed'}
                </button>
              ))}
            </SegmentedControl>
            <p className="text-footnote text-[var(--label-secondary)]">
              {to === 'in_review'
                ? 'Records that someone is checking. Nothing else happens.'
                : to === 'dismissed'
                  ? 'Records that a person looked and it is not a concern. The flag closes.'
                  : 'Records that a person looked and agrees it needs action. It does not change any account, listing, order or payment: any action is yours to take elsewhere.'}
            </p>
            <FormField id="flag-note" label="Why" hint="Kept in the record. The person named never sees it.">
              <input id="flag-note" className={inputCls} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </FormField>
          </>
        )}
      </div>
    </ConfirmSheet>
  );
}

/* ── Groups: farmer groups, cooperatives and agents waiting to be checked ── */

const GROUP_WORD: Record<AdminGroup['kind'], string> = {
  cooperative: 'Cooperative',
  farmer_group: 'Farmer group',
  association: 'Association',
  agent: 'Agent acting for farmers',
};

function GroupsTab() {
  const [open, setOpen] = useState<AdminGroup | null>(null);
  const query = useQuery({
    queryKey: ['admin', 'groups'],
    queryFn: () => api<{ groups: AdminGroup[] }>('/api/admin/groups'),
    refetchInterval: POLL_MS,
  });
  const groups = query.data?.groups;
  // Waiting ones first, then the newest.
  const sorted = useMemo(() => (groups ? [...groups].sort((a, b) => Number(a.verifiedAt !== null) - Number(b.verifiedAt !== null) || b.createdAt - a.createdAt) : null), [groups]);
  return (
    <>
      <p className="mb-4 px-1 text-subhead text-[var(--label-secondary)]">Groups that are not yet verified come first. A group owns no produce and is paid nothing; it only helps its members.</p>
      {!sorted ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label="the groups" />
        ) : (
          <Skeleton lines={4} label="Loading groups" />
        )
      ) : sorted.length === 0 ? (
        <EmptyState compact title="No groups yet" />
      ) : (
        <ListSection>
          {sorted.map((g) => (
            <ListRow
              key={g.id}
              record
              title={g.name}
              subtitle={
                <>
                  {GROUP_WORD[g.kind]} · {[g.community, g.regionName].filter(Boolean).join(', ')}
                  <br />
                  Run by {g.representative.name || 'no name'}
                  {g.representative.phone ? `, ${g.representative.phone}` : ''} · {g.members} {g.members === 1 ? 'member' : 'members'}
                  <br />
                  Started {dateTime(g.createdAt)}
                </>
              }
              trailing={<StateBadge state={g.verifiedAt ? 'SETTLED' : 'ACCEPTED'} label={g.verifiedAt ? 'Verified' : 'Not yet verified'} />}
              accessory="chevron"
              onClick={() => setOpen(g)}
            />
          ))}
        </ListSection>
      )}
      {open && <VerifyGroupSheet g={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function VerifyGroupSheet({ g, onClose }: { g: AdminGroup; onClose: () => void }) {
  const say = useErrorText();
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const done = g.verifiedAt !== null;
  const save = useMutation({
    mutationFn: () => api(`/api/admin/groups/${g.id}/verify`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'groups'] });
      onClose();
    },
    onError: (err) => setProblem(say(err, 'Could not save that. Nothing was changed.')),
  });
  return (
    <ConfirmSheet
      title={g.name}
      confirm={done ? 'Close' : 'Mark as verified'}
      busy={save.isPending}
      onConfirm={() => (done ? onClose() : save.mutate())}
      onClose={onClose}
      error={problem}
      summary={[
        { label: 'Kind', value: GROUP_WORD[g.kind] },
        { label: 'Place', value: [g.community, g.regionName].filter(Boolean).join(', ') || 'Not given' },
        { label: 'Run by', value: g.representative.name ? `${g.representative.name}, ${g.representative.phone ?? 'no phone'}` : g.representative.phone ?? 'Unknown' },
        { label: 'Members', value: String(g.members) },
        { label: 'Standing', value: done ? `Verified ${dateTime(g.verifiedAt!)}` : 'Not yet verified' },
      ]}
    >
      <p className="text-footnote text-[var(--label-secondary)]">
        {done
          ? 'This group is already verified.'
          : 'Verify only after you have spoken to the person who runs it and are satisfied the group is real and they run it. Verified says nothing about any member’s produce. There is no way to undo this here.'}
      </p>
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
