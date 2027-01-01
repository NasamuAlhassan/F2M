import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, dateTime, type Inspection } from '../api';
import type { DealView } from '../lib/deal';
import { useT } from '../lib/i18n';
import { ListCell, ListRow, ListSection, ListValueRow } from './list';
import { ConfirmSheet } from './Sheets';
import { errorText, FormField, GradeBadge, gradeWord, inputCls, pillCls, toast } from './ui';

/*
 * An independent inspection on the sale page: asking for one, who is coming,
 * and what they found. What the inspector judged by eye and what they measured
 * are two separate blocks, so an opinion never reads like a weighing.
 */

export function InspectionCard({ view, sample, queryKey }: { view: DealView; sample: boolean; queryKey: QueryKey }) {
  const { t } = useT();
  const [asking, setAsking] = useState(false);
  const list = view.inspections ?? [];
  if (view.viewer === 'driver' || (list.length === 0 && !view.canRequestInspection)) return null;
  // The farmer may ask while the buyer's request is open: asking disputes the grade (D-070).
  const disputes = !!view.canRequestInspection && view.viewer === 'farmer' && view.deal.state === 'GRADED' && view.next?.action === 'review_grade';

  return (
    <>
      <ListSection
        header={t('web.inspect.title', 'Independent inspection')}
        footer={view.canRequestInspection ? t('web.inspect.footer', 'F2M sends someone who is neither the buyer nor the farmer to look at the produce.') : undefined}
      >
        {list.map((i) => (
          <InspectionRows key={i.id} inspection={i} view={view} />
        ))}
        {view.canRequestInspection && (
          <ListRow
            title={disputes ? t('web.inspect.askDisputeRow', 'Dispute the grade: ask for an inspector') : t('web.inspect.ask', 'Ask for an inspector')}
            onClick={() => setAsking(true)}
          />
        )}
      </ListSection>
      {asking && <AskSheet view={view} disputes={disputes} sample={sample} queryKey={queryKey} onClose={() => setAsking(false)} />}
    </>
  );
}

function InspectionRows({ inspection: i, view }: { inspection: Inspection; view: DealView }) {
  const { t, code } = useT();
  const mine = i.requestedBy === view.viewer;
  const asked = mine ? t('web.inspect.askedYou', 'You asked for it') : t('web.inspect.askedOther', 'Asked for by the other side');

  if (i.status === 'requested') {
    return (
      <ListRow
        title={t('web.inspect.choosing', 'F2M is choosing an inspector')}
        subtitle={`${asked} · ${t('web.inspect.due', 'Expected by {when}', { when: dateTime(i.dueAt, code) })}`}
      />
    );
  }
  if (i.status === 'cancelled') {
    return (
      <ListRow
        title={t('web.inspect.cancelled', 'Inspection cancelled')}
        subtitle={i.cancelReason ? t('web.inspect.cancelledWhy', 'F2M said: {reason}', { reason: i.cancelReason }) : asked}
      />
    );
  }

  const who = i.inspector;
  const name = who?.name ?? t('web.inspect.theInspector', 'The inspector');
  if (i.status === 'assigned') {
    return (
      <ListRow
        title={t('web.inspect.coming', '{name} will inspect the produce', { name })}
        subtitle={[who?.credentials, t('web.inspect.due', 'Expected by {when}', { when: dateTime(i.dueAt, code) })].filter(Boolean).join(' · ')}
        trailing={
          who?.phone ? (
            <a href={`tel:${who.phone}`} className={`${pillCls} px-4`} aria-label={t('web.inspect.callName', 'Call {name}', { name })}>
              {t('web.inspect.call', 'Call')}
            </a>
          ) : undefined
        }
      />
    );
  }

  const f = i.finding;
  if (!f) return null;
  const measured = f.measuredKg != null || f.moisturePercent != null;
  return (
    <>
      <ListRow
        title={t('web.inspect.reported', '{name} inspected the produce', { name })}
        subtitle={[who?.credentials, i.completedAt ? dateTime(i.completedAt, code) : null].filter(Boolean).join(' · ')}
      />
      <ListCell>
        <p className="text-footnote font-semibold text-[var(--label-secondary)]">{t('web.inspect.byEye', "Inspector's judgement")}</p>
        <div className="mt-2 flex items-center gap-2">
          <GradeBadge grade={f.gradeBand} decorative />
          <span className="text-body text-[var(--label)]">{gradeWord(f.gradeBand, t)}</span>
        </div>
        <p className="mt-2 text-pretty text-callout leading-relaxed text-[var(--label)]">“{f.observations}”</p>
      </ListCell>
      <ListCell>
        <p className="text-footnote font-semibold text-[var(--label-secondary)]">{t('web.inspect.measured', 'Measured')}</p>
        {!measured && <p className="mt-1 text-subhead text-[var(--label-secondary)]">{t('web.inspect.nothingMeasured', 'Nothing was weighed or measured.')}</p>}
      </ListCell>
      {f.measuredKg != null && <ListValueRow label={t('web.inspect.weight', 'Weight')} value={`${f.measuredKg.toLocaleString()} kg`} />}
      {f.moisturePercent != null && <ListValueRow label={t('web.inspect.moisture', 'Moisture')} value={`${f.moisturePercent}%`} />}
      {f.sampleNote && <ListRow title={t('web.inspect.sample', 'How it was sampled')} subtitle={f.sampleNote} />}
      <ListCell>
        <p className="text-pretty text-subhead leading-relaxed text-[var(--label-secondary)]">
          {i.appliedAsGrade
            ? t('web.inspect.isGradeFinal', "This is the sale's grade and it cannot be questioned. You can still report a problem.")
            : t('web.inspect.isEvidence', 'Kept as evidence for any problem report. It did not change the grade.')}
        </p>
      </ListCell>
    </>
  );
}

function AskSheet({ view, disputes, sample, queryKey, onClose }: { view: DealView; disputes: boolean; sample: boolean; queryKey: QueryKey; onClose: () => void }) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const ask = useMutation({
    mutationFn: async () => {
      if (sample) return;
      await api(`/api/deals/${view.deal.id}/inspection`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() || undefined }) });
    },
    onSuccess: () => {
      toast(t('web.inspect.asked', 'Asked. F2M will choose an inspector.'));
      void queryClient.invalidateQueries({ queryKey });
      onClose();
    },
    // The sale moved on (already inspected, or closed): show it as it is now.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void queryClient.invalidateQueries({ queryKey });
    },
  });
  // What the server does. Before a grade, AI grading waits only once someone has been sent, and
  // only for a limited time: a request alone holds nothing. A disputed grade is always the
  // inspector's to give, and the farmer's asking inside their grade window is that dispute (D-070).
  const state = view.deal.state;
  const promise = disputes
    ? t('web.inspect.askDispute', 'This disputes the grade. An independent inspector grades the produce, and their grade is final.')
    : state === 'DISPUTED'
      ? t('web.inspect.askDisputed', 'The grade is disputed. An independent inspector grades the produce, and their grade is final.')
      : state === 'FUNDS_HELD' || state === 'PICKUP_CONFIRMED'
        ? t('web.inspect.askEarly', "If their report comes before the produce is graded, it is the sale's grade. If the grade comes first, the report is kept as evidence.")
        : state === 'GRADED'
          ? t('web.inspect.askGraded', 'The report is kept as evidence. It becomes the grade only if the grade is being questioned when it arrives.')
          : t('web.inspect.askEvidence', 'The grade stays as it is. What they find is kept as evidence for any problem report.');

  return (
    <ConfirmSheet
      title={disputes ? t('web.inspect.askDisputeTitle', 'Dispute the grade?') : t('web.inspect.askTitle', 'Ask for an inspector?')}
      body={promise}
      confirm={t('web.inspect.askConfirm', 'Ask for an inspector')}
      busy={ask.isPending}
      error={ask.error ? errorText(ask.error, t, t('web.inspect.askFailed', 'That did not go through. Try again.')) : null}
      onConfirm={() => ask.mutate()}
      onClose={onClose}
    >
      <FormField id="inspection-reason" label={t('web.inspect.reason', 'Why? (optional)')}>
        <textarea id="inspection-reason" className={`${inputCls} min-h-24 py-3 leading-snug`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
    </ConfirmSheet>
  );
}
