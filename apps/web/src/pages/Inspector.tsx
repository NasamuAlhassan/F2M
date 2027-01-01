import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { api, ApiError, cropWord, dateTime, type InspectionBand, type InspectorJob, type InspectorSelf, type Registries } from '../api';
import { AppIcon, Glyph } from '../components/engrave';
import { LangSwitch } from '../components/LangSwitch';
import { ListCell, ListRow, ListSection, ListValueRow } from '../components/list';
import { OfflineBar } from '../components/OfflineBar';
import { ConfirmSheet } from '../components/Sheets';
import { SkipLink } from '../components/SkipLink';
import { ThemeToggle } from '../components/ThemeSwitch';
import { PhotoCredits } from '../components/PhotoCredit';
import {
  backLinkCls,
  btnLargeCls,
  btnTintedCls,
  BusyLabel,
  EmptyState,
  ErrorStamp,
  fieldAria,
  FieldSet,
  fieldCls,
  FormField,
  GradeBadge,
  gradeNote,
  gradeWord,
  LoadGate,
  PageHeader,
  pillCls,
  RadioCard,
  Skeleton,
  toast,
  useErrorText,
} from '../components/ui';
import { useT, type Translate } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { HOME_FOR, signOut, useAccount } from '../lib/session';
import { useScrolled } from '../lib/useScrolled';

/**
 * The independent inspector's screens: the jobs F2M sent this person on, and the report.
 *
 * Open to a login a reviewer appointed (the server answers 403 to anyone else). It stands
 * outside the buyer/farmer/driver shell, because an inspector may have no such profile.
 * Built for a phone in a field: one job on screen at a time (`?job=` so Back works), and
 * the half-written report survives a reload (opening the camera can cause one).
 *
 * Two kinds of fact are never mixed: what was judged by eye (grade, observations) and what
 * was measured (weight, moisture). Measured boxes are never filled in for anyone.
 */

const POLL_MS = 30_000;
const BANDS: InspectionBand[] = ['A', 'B', 'C', 'REJECT'];

const words = (code: string): string => {
  const s = code.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return s ? s[0]!.toUpperCase() + s.slice(1) : '';
};

export function InspectorPage() {
  const { t } = useT();
  const { loading, signedIn, account, error, refetch, fetching } = useAccount();
  const scrolled = useScrolled();
  const { search } = useLocation();
  const title = t('web.inspector.title', 'Inspector');
  useEffect(() => {
    document.title = `${title} · Farm to Market`;
  }, [title]);
  if (!loading && !error && !signedIn) return <Navigate to={`/login?next=${encodeURIComponent(`/inspector${search}`)}`} replace />;
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      <SkipLink />
      <header className={`vt-header bar-material bar-clear sticky top-0 z-20 pt-[env(safe-area-inset-top)] ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="mx-auto flex h-12 max-w-[640px] items-center gap-2 px-gutter lg:h-[52px]">
          <Link
            to={account ? HOME_FOR[account.role] : '/'}
            className="flex min-h-11 min-w-0 items-center gap-2 rounded-full pr-1 transition-opacity active:opacity-50"
            aria-label={t('web.inspector.home', 'Farm to Market, home')}
          >
            <AppIcon size={28} />
            <span className="whitespace-nowrap text-headline text-[var(--label)]">{title}</span>
          </Link>
          <span className="ml-auto flex shrink-0 items-center gap-2">
            <ThemeToggle />
            <button type="button" className={`${pillCls} px-4`} onClick={() => void signOut().then(() => window.location.assign('/'))}>
              {t('web.inspector.signOut', 'Sign out')}
            </button>
          </span>
        </div>
      </header>
      <OfflineBar className="top-[calc(48px+env(safe-area-inset-top)+8px)] lg:top-[60px]" />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[640px] flex-1 px-gutter pb-12 pt-2 outline-none">
        {loading ? (
          <Skeleton lines={4} label={t('web.inspector.loading', 'Loading')} />
        ) : error ? (
          <LoadGate isError error={error} onRetry={refetch} retrying={fetching} label={t('web.inspector.yourAccount', 'your account')} />
        ) : (
          <InspectorDesk />
        )}
      </main>
    </div>
  );
}

function InspectorDesk() {
  const { t, code } = useT();
  const [params] = useSearchParams();
  const me = useQuery({
    queryKey: ['inspector', 'me'],
    queryFn: () => api<{ inspector: InspectorSelf }>('/api/inspector/me'),
    retry: (n, e) => !(e instanceof ApiError && e.status === 403) && n < 2,
  });
  const jobs = useQuery({
    queryKey: ['inspector', 'jobs'],
    queryFn: () => api<{ jobs: InspectorJob[] }>('/api/inspector/jobs'),
    enabled: !!me.data,
    refetchInterval: POLL_MS,
  });
  const registries = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries'), staleTime: 5 * 60_000 }).data;

  // Switched off while the page is open: the jobs list is refused, and nothing cached may stay up.
  if ([me.error, jobs.error].some((err) => err instanceof ApiError && err.status === 403)) {
    return (
      <div className="pt-8">
        <EmptyState
          icon={<Glyph name="scale" />}
          title={t('web.inspector.notOne', 'This account is not an inspector')}
          body={t('web.inspector.notOneBody', 'F2M appoints inspectors one by one. Ask whoever runs the pilot to add your account.')}
          action={
            <Link to="/" className={`${btnTintedCls} inline-flex items-center`}>
              {t('web.inspector.back', 'Back to Farm to Market')}
            </Link>
          }
        />
      </div>
    );
  }
  if (!me.data || !jobs.data) {
    const failed = me.isError ? me : jobs;
    return (
      <LoadGate
        isError={failed.isError}
        error={failed.error ?? undefined}
        onRetry={() => void failed.refetch()}
        retrying={failed.isFetching}
        label={t('web.inspector.yourJobs', 'your jobs')}
      />
    );
  }

  const cropOf = (c: string) => cropWord(registries?.commodities.find((x) => x.code === c)?.name ?? words(c), code);
  const regionOf = (r: string) => registries?.regions.find((x) => x.code === r)?.name ?? words(r);
  const jobName = (j: InspectorJob) => t('web.inspector.jobName', '{kg} kg {crop}', { kg: j.order.quantityKg, crop: cropOf(j.order.commodity) });
  const all = jobs.data.jobs;
  const wanted = params.get('job');

  if (wanted) {
    const job = all.find((j) => j.id === wanted);
    return (
      <>
        <Link to="/inspector" className={backLinkCls}>
          <Glyph name="chevronLeft" strokeWidth={2} className="h-5 w-5" />
          {t('web.inspector.allJobs', 'All jobs')}
        </Link>
        {!job ? (
          <EmptyState
            compact
            icon={<Glyph name="document" />}
            title={t('web.inspector.gone', 'This inspection is no longer on your list')}
            body={t('web.inspector.goneBody', 'F2M may have cancelled it or sent someone else.')}
          />
        ) : job.status === 'assigned' ? (
          <OpenJob key={job.id} job={job} name={jobName(job)} regionOf={regionOf} />
        ) : (
          <DoneJob job={job} name={jobName(job)} />
        )}
      </>
    );
  }

  const open = all.filter((j) => j.status === 'assigned').sort((a, b) => a.dueAt - b.dueAt);
  const done = all.filter((j) => j.status === 'done');
  return (
    <>
      <PageHeader title={t('web.inspector.jobsTitle', 'Your inspections')} summary={me.data.inspector.name} />
      {open.length === 0 ? (
        <div className="mb-8">
          <EmptyState
            compact
            icon={<Glyph name="scale" />}
            title={t('web.inspector.none', 'No inspection is waiting for you')}
            body={t('web.inspector.noneBody', 'When F2M sends you to one, it appears here and you get a text message.')}
          />
        </div>
      ) : (
        <ListSection header={t('web.inspector.toDo', 'To do')}>
          {open.map((j) => (
            <ListRow
              key={j.id}
              record
              to={`/inspector?job=${j.id}`}
              title={jobName(j)}
              subtitle={
                <>
                  {j.place ? [j.place.community, regionOf(j.place.region)].filter(Boolean).join(', ') : ''}
                  <span className={`block ${j.dueAt < Date.now() ? 'font-semibold text-[var(--red)]' : ''}`}>{dueText(t, j.dueAt, code)}</span>
                </>
              }
            />
          ))}
        </ListSection>
      )}
      {done.length > 0 && (
        <ListSection header={t('web.inspector.sent', 'Reports you sent')}>
          {done.map((j) => (
            <ListRow
              key={j.id}
              to={`/inspector?job=${j.id}`}
              title={jobName(j)}
              subtitle={dateTime(j.completedAt, code)}
              trailing={j.finding ? <GradeBadge grade={j.finding.gradeBand} /> : undefined}
            />
          ))}
        </ListSection>
      )}
      <ListSection header={t('web.language.switch', 'Language')}>
        <LangSwitch variant="rows" />
      </ListSection>
    </>
  );
}

const dueText = (t: Translate, dueAt: number, code: string): string =>
  dueAt < Date.now()
    ? t('web.inspector.overdue', 'Overdue since {when}', { when: dateTime(dueAt, code) })
    : t('web.inspector.dueBy', 'Due by {when}', { when: dateTime(dueAt, code) });

function Notice({ children, tone = 'wash' }: { children: React.ReactNode; tone?: 'wash' | 'warn' }) {
  return (
    <p
      className={`mb-6 rounded-notice px-4 py-3 text-subhead leading-relaxed text-[var(--label)] ${
        tone === 'warn' ? 'bg-[var(--orange-wash)]' : 'bg-[var(--tint-wash)]'
      }`}
    >
      {children}
    </p>
  );
}

function Person({ role, person }: { role: string; person: { name: string; phone: string | null } | null }) {
  const { t } = useT();
  if (!person) return null;
  return (
    <ListRow
      title={person.name}
      subtitle={person.phone ? `${role} · ${formatMsisdn(person.phone)}` : role}
      accessory={
        person.phone ? (
          <a href={`tel:${person.phone}`} className={`${pillCls} px-4`} aria-label={t('web.inspector.callName', 'Call {name}', { name: person.name })}>
            <Glyph name="phone" strokeWidth={2} className="h-4 w-4" />
            {t('web.inspector.call', 'Call')}
          </a>
        ) : undefined
      }
    />
  );
}

// ── an open job ──────────────────────────────────────────────────────────

function OpenJob({ job, name, regionOf }: { job: InspectorJob; name: string; regionOf: (code: string) => string }) {
  const { t, code } = useT();
  const awaitingPickup = job.order.state === 'FUNDS_HELD';
  const place = job.place;
  const where = place ? [place.landmark, place.community, regionOf(place.region)].filter(Boolean).join(', ') : '';
  const mapQuery = place?.lat != null && place.lng != null ? `${place.lat},${place.lng}` : `${where}, Ghana`;
  const buyerWord = t('web.inspector.buyer', 'Buyer');
  const farmerWord = t('web.inspector.farmer', 'Farmer');
  return (
    <>
      <PageHeader title={name} summary={dueText(t, job.dueAt, code)} />

      {awaitingPickup ? (
        <Notice tone="warn">
          {t(
            'web.inspector.noPickup',
            'Pickup is not confirmed yet. You can look and take photos now, but ask the farmer or buyer to confirm pickup before you send your report.',
          )}
        </Notice>
      ) : job.findingBecomesGrade ? (
        <Notice tone="warn">
          {t('web.inspector.isGrade', 'Your grade will be the grade of this order. It affects what the farmer is paid and cannot be disputed.')}
        </Notice>
      ) : (
        <Notice>{t('web.inspector.isEvidence', 'Your report will not change this order’s grade. F2M keeps it as evidence if there is a claim.')}</Notice>
      )}

      <ListSection header={t('web.inspector.theOrder', 'The order')}>
        <ListValueRow
          label={t('web.inspector.askedBy', 'Asked for by')}
          value={job.requestedBy === 'buyer' ? buyerWord : farmerWord}
        />
        {job.reason && (
          <ListCell>
            <p className="text-body text-[var(--label)]">“{job.reason}”</p>
          </ListCell>
        )}
        <ListValueRow label={t('web.inspector.agreedKg', 'Quantity agreed')} value={t('web.inspector.kg', '{kg} kg', { kg: job.order.quantityKg })} />
        {job.order.declaredBand && (
          <ListValueRow label={t('web.inspector.declared', 'Grade the farmer gave')} value={gradeWord(job.order.declaredBand, t)} />
        )}
      </ListSection>

      <ListSection header={t('web.inspector.where', 'Where and who')}>
        {place && (
          <ListRow
            title={where}
            accessory={
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}`}
                target="_blank"
                rel="noreferrer"
                className={`${pillCls} px-4`}
              >
                <Glyph name="route" strokeWidth={2} className="h-4 w-4" />
                {t('web.deal.directions', 'Directions')}
              </a>
            }
          />
        )}
        <Person role={farmerWord} person={job.farmer} />
        <Person role={buyerWord} person={job.buyer} />
      </ListSection>

      <Photos job={job} />
      <Rubric job={job} />
      <ReportForm job={job} name={name} awaitingPickup={awaitingPickup} />
    </>
  );
}

function Photos({ job }: { job: InspectorJob }) {
  const { t, tn } = useT();
  const say = useErrorText();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement | null>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('photo', file);
      return api(`/api/inspector/jobs/${job.id}/photos`, { method: 'POST', body: form });
    },
    onSuccess: () => toast(t('web.inspector.photoAdded', 'Photo added')),
    onSettled: () => qc.invalidateQueries({ queryKey: ['inspector', 'jobs'] }),
  });
  return (
    <ListSection
      header={
        job.photos.length
          ? tn('web.inspector.photoCount', job.photos.length, { one: '{count} photo on this order', other: '{count} photos on this order' })
          : t('web.inspector.photos', 'Photos')
      }
      footer={t('web.inspector.photoHintAll', 'The farmer, the buyer, the driver and F2M can see photos on an order.')}
    >
      <ListCell>
        {job.photos.length > 0 && (
          <ul className="mb-3 grid grid-cols-3 gap-2">
            {job.photos.map((p, i) => (
              <li key={p.id}>
                <a href={p.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-tile">
                  <img src={p.url} alt={t('web.inspector.photoN', 'Photo {n}', { n: i + 1 })} loading="lazy" className="aspect-square w-full object-cover" />
                </a>
              </li>
            ))}
          </ul>
        )}
        <PhotoCredits srcs={job.photos.map((p) => p.url)} className="mb-3" />
        <input
          ref={input}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && !upload.isPending) upload.mutate(file);
            e.target.value = '';
          }}
        />
        {upload.isError && <ErrorStamp className="mb-3" message={say(upload.error, t('web.inspector.photoFailed', 'The photo did not upload. Try again.'))} />}
        <button
          type="button"
          className={`${btnTintedCls} inline-flex w-full items-center justify-center gap-2`}
          onClick={() => input.current?.click()}
          disabled={upload.isPending}
          aria-busy={upload.isPending || undefined}
        >
          {!upload.isPending && <Glyph name="camera" strokeWidth={2} className="h-5 w-5" />}
          <BusyLabel busy={upload.isPending} label={t('web.inspector.addPhoto', 'Add a photo')} busyLabel={t('web.inspector.uploading', 'Uploading…')} />
        </button>
      </ListCell>
    </ListSection>
  );
}

/** The grading guide for this crop, one criterion per fold. The words come from the server, in English. */
function Rubric({ job }: { job: InspectorJob }) {
  const { t } = useT();
  return (
    <ListSection header={t('web.inspector.guide', 'What to look for')} footer={t('web.inspector.worst', 'The order takes the lowest grade any one check gets.')}>
      {job.rubric.criteria.map((c, i) => (
        <details key={c.key} className={`group px-4 ${i ? 'border-t border-[var(--separator)]' : ''}`}>
          <summary className="flex min-h-[var(--row-min)] cursor-pointer list-none items-center justify-between gap-3 py-2 text-body text-[var(--label)] [&::-webkit-details-marker]:hidden">
            {words(c.key)}
            <Glyph name="chevron" strokeWidth={2} className="h-4 w-4 shrink-0 text-[var(--label-tertiary)] transition-transform group-open:rotate-180" />
          </summary>
          <div className="pb-3 text-subhead text-[var(--label-secondary)]" lang="en">
            <p>{c.visualCues}</p>
            <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              {Object.entries(c.bandDescriptors).map(([band, text]) => (
                <div key={band} className="contents">
                  <dt className="font-semibold text-[var(--label)]">{band === 'REJECT' ? 'Reject' : band}</dt>
                  <dd className="m-0">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </details>
      ))}
    </ListSection>
  );
}

// ── the report ───────────────────────────────────────────────────────────

interface Draft {
  band: InspectionBand | '';
  observations: string;
  sample: string;
  kg: string;
  moisture: string;
}
const EMPTY: Draft = { band: '', observations: '', sample: '', kg: '', moisture: '' };
const draftKey = (id: string) => `f2m.inspect.${id}`;

function readDraft(id: string): Draft {
  try {
    return { ...EMPTY, ...(JSON.parse(localStorage.getItem(draftKey(id)) ?? '{}') as Partial<Draft>) };
  } catch {
    return EMPTY;
  }
}

/**
 * A typed number, or null when it is not plainly one. A comma counts only as a
 * thousands mark ("1,250"): "12,5" is refused rather than read as 125.
 */
function measured(text: string): number | null {
  const s = text.trim();
  const plain = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s;
  return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : null;
}

interface Report {
  gradeBand: InspectionBand;
  observations: string;
  measuredKg?: number;
  moisturePercent?: number;
  sampleNote?: string;
}
type Problems = Partial<Record<keyof Draft, string>>;

function ReportForm({ job, name, awaitingPickup }: { job: InspectorJob; name: string; awaitingPickup: boolean }) {
  const { t } = useT();
  const say = useErrorText();
  const qc = useQueryClient();
  const [, setParams] = useSearchParams();
  const [draft, setDraft] = useState<Draft>(() => readDraft(job.id));
  const [problems, setProblems] = useState<Problems>({});
  const [ready, setReady] = useState<Report | null>(null);

  const set = (part: Partial<Draft>) => {
    const next = { ...draft, ...part };
    setDraft(next);
    setProblems((p) => ({ ...p, ...Object.fromEntries(Object.keys(part).map((k) => [k, undefined])) }));
    try {
      localStorage.setItem(draftKey(job.id), JSON.stringify(next));
    } catch {
      // Private browsing or a full phone: the form still works, it just is not kept.
    }
  };

  const send = useMutation({
    mutationFn: (report: Report) =>
      api<{ ok: true; appliedAsGrade: boolean }>(`/api/inspector/jobs/${job.id}/report`, { method: 'POST', body: JSON.stringify(report) }),
    onSuccess: async (res) => {
      try {
        localStorage.removeItem(draftKey(job.id));
      } catch {
        // Nothing kept, nothing to remove.
      }
      toast(
        res.appliedAsGrade
          ? t('web.inspector.sentGrade', 'Report sent. Your grade is now the order’s grade.')
          : t('web.inspector.sentEvidence', 'Report sent to F2M.'),
      );
      await qc.invalidateQueries({ queryKey: ['inspector', 'jobs'] });
      setParams({});
    },
    onError: () => void qc.invalidateQueries({ queryKey: ['inspector', 'jobs'] }),
  });

  const problemText = (err: unknown): string => {
    // Never sent later: a report can set the grade, and the grade moves money.
    if (err instanceof ApiError && err.status === 0)
      return t('web.inspector.errSignal', 'Not sent: no signal. What you typed is kept on this phone. Send it again when you have one.');
    if (err instanceof ApiError && err.code === 'PICKUP_NOT_CONFIRMED')
      return t('web.inspector.errPickup', 'Not sent: pickup is not confirmed yet. Ask the farmer or buyer to confirm it, then send again.');
    if (err instanceof ApiError && err.code === 'INSPECTION_CLOSED')
      return t('web.inspector.errClosed', 'Not sent: this inspection is closed. F2M may have cancelled it.');
    return say(err, t('web.inspector.errSend', 'The report was not sent. Try again.'));
  };

  const check = (e: React.FormEvent) => {
    e.preventDefault();
    const found: Problems = {};
    const observations = draft.observations.trim();
    const kg = draft.kg.trim() ? measured(draft.kg) : undefined;
    const moisture = draft.moisture.trim() ? measured(draft.moisture) : undefined;
    if (!draft.band) found.band = t('web.inspector.needGrade', 'Choose a grade.');
    if (observations.length < 3) found.observations = t('web.inspector.needSeen', 'Say what you saw.');
    if (kg === null || (kg !== undefined && (kg <= 0 || kg > 1_000_000)))
      found.kg = t('web.inspector.badKg', 'Enter the weight in kg, like 480 or 480.5, or leave it empty.');
    if (moisture === null || (moisture !== undefined && moisture > 100))
      found.moisture = t('web.inspector.badMoisture', 'Enter a percentage from 0 to 100, like 13.5, or leave it empty.');
    setProblems(found);
    const first = (['band', 'observations', 'kg', 'moisture'] as const).find((k) => found[k]);
    if (first) {
      const el = document.getElementById(`inspect-${first}`);
      (first === 'band' ? el?.querySelector('input') : el)?.focus();
      return;
    }
    send.reset();
    setReady({
      gradeBand: draft.band as InspectionBand,
      observations,
      ...(kg ? { measuredKg: kg } : {}),
      ...(moisture != null ? { moisturePercent: moisture } : {}),
      ...(draft.sample.trim() ? { sampleNote: draft.sample.trim() } : {}),
    });
  };

  const optional = t('web.inspector.optional', 'Optional');
  const notMeasured = t('web.inspector.notMeasured', 'Not measured');
  return (
    <form onSubmit={check} noValidate className="mt-2">
      <h2 className="mb-1 text-title2 text-[var(--label)]">{t('web.inspector.report', 'Your report')}</h2>
      <p className="mb-5 text-subhead text-[var(--label-secondary)]">{t('web.inspector.reportHint', 'Both sides read this. Write only what you saw and measured yourself.')}</p>

      <h3 className="mb-3 text-headline text-[var(--label)]">{t('web.inspector.byEye', 'What you judged by eye')}</h3>
      <FieldSet id="inspect-band" legend={t('web.inspector.grade', 'Grade')} error={problems.band} className="mb-5">
        <div className="certificate overflow-hidden">
          {BANDS.map((b) => (
            <RadioCard key={b} name="inspect-band" value={b} checked={draft.band === b} onChange={() => set({ band: b })} title={gradeWord(b, t)} />
          ))}
        </div>
        <p className="mt-2 px-4 text-footnote text-[var(--label-secondary)]">{gradeNote(t)}</p>
      </FieldSet>
      <FormField id="inspect-observations" label={t('web.inspector.seen', 'What you saw')} error={problems.observations} className="mb-5">
        <textarea
          className={`${fieldCls} min-h-28 py-3 leading-snug`}
          maxLength={500}
          value={draft.observations}
          onChange={(e) => set({ observations: e.target.value })}
          {...fieldAria('inspect-observations', problems.observations)}
        />
      </FormField>
      <FormField id="inspect-sample"
        label={t('web.inspector.sample', 'How you took the sample')}
        optional={optional}
        hint={t('web.inspector.sampleHint', 'For example: 3 of 10 bags, top and middle.')}
        className="mb-8"
      >
        <input
          className={fieldCls}
          maxLength={200}
          value={draft.sample}
          onChange={(e) => set({ sample: e.target.value })}
          {...fieldAria('inspect-sample', null, 'inspect-sample-hint')}
        />
      </FormField>

      <h3 className="mb-1 text-headline text-[var(--label)]">{t('web.inspector.measured', 'What you measured')}</h3>
      <p className="mb-3 text-subhead text-[var(--label-secondary)]">
        {t('web.inspector.measuredHint', 'Only a reading from a scale or a moisture meter. Do not estimate: leave it empty instead.')}
      </p>
      <FormField id="inspect-kg" label={t('web.inspector.weight', 'Weight on a scale, in kg')} optional={optional} error={problems.kg} className="mb-5">
        <input
          className={fieldCls}
          inputMode="decimal"
          autoComplete="off"
          value={draft.kg}
          onChange={(e) => set({ kg: e.target.value })}
          {...fieldAria('inspect-kg', problems.kg)}
        />
      </FormField>
      <FormField id="inspect-moisture"
        label={t('web.inspector.moisture', 'Moisture from a meter, in %')}
        optional={optional}
        error={problems.moisture}
        className="mb-6"
      >
        <input
          className={fieldCls}
          inputMode="decimal"
          autoComplete="off"
          value={draft.moisture}
          onChange={(e) => set({ moisture: e.target.value })}
          {...fieldAria('inspect-moisture', problems.moisture)}
        />
      </FormField>

      {awaitingPickup && (
        <p id="inspect-wait" className="mb-3 text-subhead text-[var(--label-secondary)]">
          {t('web.inspector.waitPickup', 'You can send this after pickup is confirmed. What you typed is kept on this phone until then.')}
        </p>
      )}
      <button type="submit" className={btnLargeCls} disabled={awaitingPickup} aria-describedby={awaitingPickup ? 'inspect-wait' : undefined}>
        {t('web.inspector.checkReport', 'Check and send')}
      </button>

      {ready && (
        <ConfirmSheet
          title={t('web.inspector.confirmTitle', 'Send this report?')}
          body={
            job.findingBecomesGrade
              ? t('web.inspector.confirmGrade', 'This grade becomes the order’s grade. You cannot change or take back the report.')
              : t('web.inspector.confirmEvidence', 'F2M keeps this as evidence for the order. You cannot change or take back the report.')
          }
          confirm={t('web.inspector.confirmSend', 'Send: {grade}', { grade: gradeWord(ready.gradeBand, t) })}
          busy={send.isPending}
          error={send.isError ? problemText(send.error) : null}
          onConfirm={() => send.mutate(ready)}
          onClose={() => setReady(null)}
          summary={[
            { label: t('web.inspector.theOrder', 'The order'), value: name },
            { label: t('web.inspector.gradeByEye', 'Grade, by eye'), value: gradeWord(ready.gradeBand, t) },
            {
              label: t('web.inspector.sumWeight', 'Weight, measured'),
              value: ready.measuredKg != null ? t('web.inspector.kg', '{kg} kg', { kg: ready.measuredKg }) : notMeasured,
            },
            { label: t('web.inspector.sumMoisture', 'Moisture, measured'), value: ready.moisturePercent != null ? `${ready.moisturePercent}%` : notMeasured },
          ]}
        />
      )}
    </form>
  );
}

// ── a report already sent ────────────────────────────────────────────────

function DoneJob({ job, name }: { job: InspectorJob; name: string }) {
  const { t, code } = useT();
  const f = job.finding;
  const notMeasured = t('web.inspector.notMeasured', 'Not measured');
  return (
    <>
      <PageHeader title={name} summary={t('web.inspector.sentOn', 'Report sent {when}', { when: dateTime(job.completedAt, code) })} />
      {f && (
        <>
          <ListSection header={t('web.inspector.judged', 'Judged by eye')} footer={gradeNote(t)}>
            <ListRow title={gradeWord(f.gradeBand, t)} leading={<GradeBadge grade={f.gradeBand} decorative />} />
            <ListCell>
              <p className="whitespace-pre-wrap break-words text-body text-[var(--label)]">{f.observations}</p>
              {f.sampleNote && <p className="mt-1 text-subhead text-[var(--label-secondary)]">{f.sampleNote}</p>}
            </ListCell>
          </ListSection>
          <ListSection header={t('web.inspector.measuredHeader', 'Measured')}>
            <ListValueRow label={t('web.inspector.sumWeightShort', 'Weight')} value={f.measuredKg != null ? t('web.inspector.kg', '{kg} kg', { kg: f.measuredKg }) : notMeasured} />
            <ListValueRow label={t('web.inspector.sumMoistureShort', 'Moisture')} value={f.moisturePercent != null ? `${f.moisturePercent}%` : notMeasured} />
          </ListSection>
        </>
      )}
    </>
  );
}
