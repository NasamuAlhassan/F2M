import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, dateTime, type CaseCategory, type CaseStatus, type SupportCase, type SupportCaseEvent } from '../api';
import { ListCell, ListRow, ListSection } from '../components/list';
import { ConfirmSheet } from '../components/Sheets';
import {
  btnCls,
  btnLargeCls,
  BusyLabel,
  EmptyState,
  FormField,
  inputCls,
  LoadGate,
  PageHeader,
  Skeleton,
  StateBadge,
  toast,
  useErrorText,
} from '../components/ui';
import { useT, type Translate } from '../lib/i18n';

/**
 * Getting help: report a problem, see your reports, and follow what F2M says back. For every
 * role. A report never moves money, and the page says so where it matters.
 */

const CATEGORIES: CaseCategory[] = ['payment', 'delivery', 'quality', 'cancellation', 'fraud', 'other'];

export function categoryWord(c: CaseCategory, t: Translate): string {
  switch (c) {
    case 'payment':
      return t('web.help.catPayment', 'Money or payment');
    case 'delivery':
      return t('web.help.catDelivery', 'Delivery or driver');
    case 'quality':
      return t('web.help.catQuality', 'Quality of the produce');
    case 'cancellation':
      return t('web.help.catCancellation', 'Cancel or change an order');
    case 'fraud':
      return t('web.help.catFraud', 'Someone may be cheating');
    default:
      return t('web.help.catOther', 'Something else');
  }
}

export function caseStatusWord(s: CaseStatus, t: Translate): string {
  switch (s) {
    case 'open':
      return t('web.help.statusOpen', 'Received');
    case 'in_review':
      return t('web.help.statusInReview', 'Being looked at');
    case 'escalated':
      return t('web.help.statusEscalated', 'With a senior reviewer');
    default:
      return t('web.help.statusResolved', 'Solved');
  }
}

/** The StateBadge colour for a case status, borrowed from the order states. */
const BADGE: Record<CaseStatus, string> = { open: 'ACCEPTED', in_review: 'ACCEPTED', escalated: 'DISPUTED', resolved: 'SETTLED' };
export function CaseBadge({ status }: { status: CaseStatus }) {
  const { t } = useT();
  return <StateBadge state={BADGE[status]} label={caseStatusWord(status, t)} />;
}

const CASES_KEY = ['cases'] as const;

export function HelpPage() {
  const { t, code } = useT();
  const [params, setParams] = useSearchParams();
  const contractId = params.get('contract');
  // A sale page links here with ?contract=…: the form opens already about that sale.
  const [reporting, setReporting] = useState(Boolean(contractId));
  const query = useQuery({ queryKey: CASES_KEY, queryFn: () => api<{ cases: SupportCase[] }>('/api/cases') });
  useEffect(() => {
    document.title = `${t('web.help.title', 'Help')} · Farm to Market`;
  }, [t]);

  const close = () => {
    setReporting(false);
    if (contractId) setParams({}, { replace: true });
  };

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader title={t('web.help.title', 'Help')} summary={t('web.help.summary', 'Tell us what went wrong. A person at F2M reads every report.')} />
      <button type="button" className={`${btnLargeCls} mb-8`} onClick={() => setReporting(true)}>
        {t('web.help.report', 'Report a problem')}
      </button>

      {!query.data ? (
        query.isError ? (
          <LoadGate isError error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label={t('web.help.loadLabel', 'your reports')} />
        ) : (
          <Skeleton lines={3} label={t('web.common.loading', 'Loading')} />
        )
      ) : query.data.cases.length === 0 ? (
        <EmptyState compact title={t('web.help.none', 'You have not reported anything')} body={t('web.help.noneBody', 'Your reports and our answers will be listed here.')} />
      ) : (
        <ListSection header={t('web.help.mine', 'My reports')}>
          {query.data.cases.map((c) => (
            <ListRow
              key={c.id}
              record
              to={`/help/${c.id}`}
              title={categoryWord(c.category, t)}
              subtitle={
                <>
                  <span className="serial">{c.reference}</span> · {dateTime(c.createdAt, code)}
                </>
              }
              trailing={<CaseBadge status={c.status} />}
            />
          ))}
        </ListSection>
      )}
      {reporting && <ReportSheet contractId={contractId} onClose={close} />}
    </div>
  );
}

function ReportSheet({ contractId, onClose }: { contractId: string | null; onClose: () => void }) {
  const { t } = useT();
  const say = useErrorText();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [category, setCategory] = useState<CaseCategory | null>(null);
  const [description, setDescription] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: (body: { category: CaseCategory; contractId?: string; description?: string }) =>
      api<{ case: { id: string; reference: string; status: CaseStatus }; duplicate: boolean }>('/api/cases', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: ({ case: made, duplicate }) => {
      void qc.invalidateQueries({ queryKey: CASES_KEY });
      toast(
        duplicate
          ? t('web.help.duplicate', 'You already reported this. Your reference is {ref}.', { ref: made.reference })
          : t('web.help.sent', 'Report sent. Your reference is {ref}.', { ref: made.reference }),
      );
      navigate(`/help/${made.id}`);
    },
    onError: (err) => setProblem(say(err, t('web.help.failed', 'Could not send your report. Nothing was saved.'))),
  });

  const submit = () => {
    if (!category) return setProblem(t('web.help.pickOne', 'Choose what the problem is about.'));
    setProblem(null);
    send.mutate({
      category,
      ...(contractId ? { contractId } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
    });
  };

  return (
    <ConfirmSheet
      title={t('web.help.report', 'Report a problem')}
      confirm={t('web.help.send', 'Send report')}
      busy={send.isPending}
      onConfirm={submit}
      onClose={onClose}
      error={problem}
    >
      <div className="flex flex-col gap-4">
        <fieldset className="overflow-hidden rounded-group border border-[var(--separator)]">
          <legend className="sr-only">{t('web.help.about', 'What is it about?')}</legend>
          {CATEGORIES.map((c) => (
            <label key={c} className="flex min-h-11 cursor-pointer items-center gap-3 border-t border-[var(--separator)] px-4 py-3 first:border-t-0">
              <input type="radio" name="case-category" className="h-5 w-5 accent-[var(--tint)]" checked={category === c} onChange={() => setCategory(c)} />
              <span className="text-body text-[var(--label)]">{categoryWord(c, t)}</span>
            </label>
          ))}
        </fieldset>
        <FormField id="case-description" label={t('web.help.what', 'What happened?')} optional={t('web.common.optional', 'Optional')}>
          <textarea
            id="case-description"
            className={`${inputCls} min-h-24 py-3 leading-snug`}
            maxLength={1000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </FormField>
        {contractId && <p className="text-footnote text-[var(--label-secondary)]">{t('web.help.aboutSale', 'This report is about the sale you came from.')}</p>}
        <p className="text-footnote text-[var(--label-secondary)]">
          {t('web.help.noMoney', 'A report does not move any money. If a delivery was wrong and you want money back, use “Report a problem” on the sale itself.')}
        </p>
      </div>
    </ConfirmSheet>
  );
}

export function HelpCasePage() {
  const { id = '' } = useParams();
  const { t, code } = useT();
  const say = useErrorText();
  const qc = useQueryClient();
  const key = ['cases', id] as const;
  const query = useQuery({
    queryKey: key,
    queryFn: () => api<{ case: SupportCase; events: SupportCaseEvent[] }>(`/api/cases/${id}`),
    refetchInterval: 30_000,
  });
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (note: string) =>
      api<{ case: SupportCase; events: SupportCaseEvent[] }>(`/api/cases/${id}/notes`, { method: 'POST', body: JSON.stringify({ text: note }) }),
    onSuccess: (next) => {
      qc.setQueryData(key, next);
      void qc.invalidateQueries({ queryKey: CASES_KEY, exact: true });
      setText('');
    },
    onError: (err) => setProblem(say(err, t('web.help.noteFailed', 'Could not send that. Nothing was saved.'))),
  });

  const back = { to: '/help', label: t('web.help.title', 'Help') };
  if (!query.data) {
    return (
      <div className="mx-auto max-w-[var(--measure)]">
        <PageHeader title={t('web.help.reportTitle', 'Report')} back={back} />
        <LoadGate isError={query.isError} error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} label={t('web.help.loadOne', 'this report')} />
      </div>
    );
  }
  const { case: c, events } = query.data;
  const resolved = c.status === 'resolved';

  const submit = () => {
    const note = text.trim();
    if (note.length < 3) return setProblem(t('web.help.noteShort', 'Write at least a few words.'));
    setProblem(null);
    add.mutate(note);
  };

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader title={categoryWord(c.category, t)} back={back} summary={<span className="serial">{c.reference}</span>} />
      <ListSection>
        <ListRow title={t('web.help.status', 'Status')} trailing={<CaseBadge status={c.status} />} />
        {c.contractId && <ListRow to={`/deals/${c.contractId}`} title={t('web.help.theSale', 'The sale this is about')} />}
      </ListSection>

      <ListSection header={t('web.help.history', 'What has happened')}>
        {events.map((e, i) => (
          <ListCell key={`${e.at}-${i}`}>
            <p className="text-footnote text-[var(--label-secondary)]">
              {e.from === 'you' ? t('web.help.you', 'You') : 'F2M'} · {dateTime(e.at, code)}
            </p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-body text-[var(--label)]">
              {e.text ??
                (e.kind === 'opened'
                  ? t('web.help.evOpened', 'Sent the report.')
                  : e.status
                    ? t('web.help.evStatus', 'Status: {status}', { status: caseStatusWord(e.status, t) })
                    : t('web.help.evUpdated', 'Updated the report.'))}
            </p>
          </ListCell>
        ))}
      </ListSection>

      <FormField
        id="case-note"
        label={resolved ? t('web.help.notSolved', 'Not solved? Tell us') : t('web.help.addMore', 'Add something')}
        hint={resolved ? t('web.help.reopens', 'Sending this opens the report again.') : undefined}
        error={problem}
      >
        <textarea id="case-note" className={`${inputCls} min-h-24 py-3 leading-snug`} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
      </FormField>
      <button type="button" className={`${btnCls} mt-3`} disabled={add.isPending || text.trim() === ''} aria-busy={add.isPending || undefined} onClick={submit}>
        <BusyLabel busy={add.isPending} label={t('web.help.sendNote', 'Send')} busyLabel={t('web.help.sending', 'Sending…')} />
      </button>
      <p className="mt-6 text-footnote text-[var(--label-secondary)]">
        <Link to="/help" className="text-[var(--tint)]">
          {t('web.help.allReports', 'All my reports')}
        </Link>
      </p>
    </div>
  );
}
