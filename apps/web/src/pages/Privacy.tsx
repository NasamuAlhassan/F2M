import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, ApiError, dateTime, type PrivacyNotice, type PrivacyStatus } from '../api';
import { ListCell, ListRow, ListSection } from '../components/list';
import { ConfirmSheet } from '../components/Sheets';
import { btnCls, BusyLabel, LoadGate, PageHeader, Skeleton, toast, useErrorText } from '../components/ui';
import { useT } from '../lib/i18n';
import { useAccount } from '../lib/session';

/**
 * The privacy notice, open to anyone, and for a signed-in person: agreeing to
 * it, taking a copy of their data, and asking for it to be deleted. Deletion is
 * a request that a person at F2M carries out, and the page says so.
 */

export const PRIVACY_KEY = ['privacy', 'status'] as const;

export function PrivacyPage() {
  const { t, code } = useT();
  const { account } = useAccount();
  const notice = useQuery({
    queryKey: ['privacy', 'notice'],
    queryFn: () => api<PrivacyNotice>('/api/public/privacy'),
  });
  useEffect(() => {
    document.title = `${t('web.privacy.title', 'Privacy')} · Farm to Market`;
  }, [t]);

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader title={t('web.privacy.title', 'Privacy')} summary={t('web.privacy.summary', 'What F2M keeps about you, why, and what you can do about it.')} />
      {!notice.data ? (
        notice.isError ? (
          <LoadGate isError error={notice.error} onRetry={() => void notice.refetch()} retrying={notice.isFetching} label={t('web.privacy.loadNotice', 'the notice')} />
        ) : (
          <Skeleton lines={6} label={t('web.common.loading', 'Loading')} />
        )
      ) : (
        <>
          <ListSection footer={code === 'en' ? undefined : t('web.privacy.englishOnly', 'This notice is only in English for now.')}>
            {notice.data.notice.map((line) => (
              <ListCell key={line}>
                <p lang="en" className="text-pretty text-body leading-relaxed text-[var(--label)]">
                  {line}
                </p>
              </ListCell>
            ))}
          </ListSection>
          {account && <YourData version={notice.data.version} onOldNotice={() => void notice.refetch()} />}
        </>
      )}
    </div>
  );
}

function YourData({ version, onOldNotice }: { version: string; onOldNotice: () => void }) {
  const { t, code } = useT();
  const say = useErrorText();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const status = useQuery({ queryKey: PRIVACY_KEY, queryFn: () => api<PrivacyStatus>('/api/privacy') });
  const store = (next: PrivacyStatus) => qc.setQueryData(PRIVACY_KEY, next);

  const agree = useMutation({
    mutationFn: () => api<PrivacyStatus>('/api/privacy/consent', { method: 'POST', body: JSON.stringify({ version }) }),
    onSuccess: store,
    onError: (err) => {
      // The notice changed while they were reading: show the new one.
      if (err instanceof ApiError && err.code === 'OLD_NOTICE') onOldNotice();
      toast(say(err, t('web.privacy.agreeFailed', 'Could not save that. Try again.')), 'error');
    },
  });

  const download = useMutation({
    mutationFn: () => api<unknown>('/api/privacy/export'),
    onSuccess: (data) => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'farm-to-market-my-data.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Some phones start the download a moment after the click.
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    onError: (err) => toast(say(err, t('web.privacy.exportFailed', 'Could not get your data. Try again.')), 'error'),
  });

  const ask = useMutation({
    mutationFn: () => api<PrivacyStatus>('/api/privacy/delete-request', { method: 'POST', body: JSON.stringify({ confirm: 'DELETE' }) }),
    onSuccess: (next) => {
      store(next);
      setAsking(false);
    },
    onError: (err) => setProblem(say(err, t('web.privacy.deleteFailed', 'Could not send your request. Nothing was changed.'))),
  });

  const cancel = useMutation({
    mutationFn: () => api<PrivacyStatus>('/api/privacy/delete-request', { method: 'DELETE' }),
    onSuccess: store,
    onError: (err) => toast(say(err, t('web.privacy.cancelFailed', 'Could not cancel your request. Try again.')), 'error'),
  });

  if (!status.data) {
    return status.isError ? (
      <LoadGate isError error={status.error} onRetry={() => void status.refetch()} retrying={status.isFetching} label={t('web.privacy.loadYours', 'your choices')} />
    ) : (
      <Skeleton lines={3} label={t('web.common.loading', 'Loading')} />
    );
  }
  const { acceptedVersion, deletion } = status.data;
  const agreed = acceptedVersion === version;

  return (
    <>
      {agreed ? (
        <ListSection>
          <ListRow title={t('web.privacy.agreed', 'You agreed to this notice')} accessory="check" />
        </ListSection>
      ) : (
        <button type="button" className={`${btnCls} mb-8 w-full`} disabled={agree.isPending} aria-busy={agree.isPending || undefined} onClick={() => agree.mutate()}>
          <BusyLabel busy={agree.isPending} label={t('web.privacy.agree', 'I agree')} busyLabel={t('web.privacy.saving', 'Saving…')} />
        </button>
      )}

      <ListSection
        header={t('web.privacy.yourData', 'Your data')}
        footer={t('web.privacy.downloadHint', 'A file with your profile, listings, orders, messages and reports.')}
      >
        <ListRow
          title={download.isPending ? t('web.privacy.preparing', 'Preparing your file…') : t('web.privacy.download', 'Download my data')}
          onClick={() => {
            if (!download.isPending) download.mutate();
          }}
        />
      </ListSection>

      {deletion ? (
        <ListSection
          header={t('web.privacy.deletion', 'Deleting your account')}
          footer={
            deletion.blockers.length
              ? t('web.privacy.blockedHint', 'These must finish first. Your request stays open until then.')
              : t('web.privacy.waitingHint', 'A person at F2M will check your request and delete your details.')
          }
        >
          <ListRow title={t('web.privacy.requested', 'You asked on {date}', { date: dateTime(deletion.requestedAt, code) })} />
          {deletion.blockers.map((b) => (
            <ListCell key={b}>
              {/* The server's own words, in English. */}
              <span lang="en" className="text-subhead text-[var(--orange)]">
                {b[0]?.toUpperCase()}
                {b.slice(1)}
              </span>
            </ListCell>
          ))}
          <ListRow
            title={cancel.isPending ? t('web.privacy.cancelling', 'Cancelling…') : t('web.privacy.cancelRequest', 'Cancel my request')}
            onClick={() => {
              if (!cancel.isPending) cancel.mutate();
            }}
          />
        </ListSection>
      ) : (
        <ListSection header={t('web.privacy.deletion', 'Deleting your account')}>
          <ListRow
            title={<span className="text-[var(--red)]">{t('web.privacy.askDelete', 'Ask to delete my account')}</span>}
            onClick={() => {
              setProblem(null);
              setAsking(true);
            }}
          />
        </ListSection>
      )}

      {asking && (
        <ConfirmSheet
          title={t('web.privacy.confirmTitle', 'Delete your account?')}
          body={t(
            'web.privacy.confirmBody',
            'A person at F2M checks your request, and open orders, payments or reports must finish first. Records of sales and money, including the mobile money numbers payments went to, are kept.',
          )}
          confirm={t('web.privacy.confirm', 'Ask for deletion')}
          tone="danger"
          busy={ask.isPending}
          onConfirm={() => ask.mutate()}
          onClose={() => setAsking(false)}
          error={problem}
        />
      )}
    </>
  );
}
