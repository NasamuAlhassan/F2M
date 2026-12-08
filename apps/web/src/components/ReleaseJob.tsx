import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ghs, shortDate } from '../api';
import { useT } from '../lib/i18n';
import { ConfirmSheet } from './Sheets';
import { errorText, quietBtnCls, toast } from './ui';

/**
 * "I cannot make it": a driver gives back a funded job before loading. It goes
 * to another driver and counts against this one (two in 30 days pause new jobs
 * for 7), so it always asks first.
 */
export function ReleaseJob({
  jobId,
  contractId,
  load,
  fee,
  onReleased,
}: {
  jobId: string;
  contractId: string;
  /** "500 kg maize". */
  load: string;
  fee: number | null;
  onReleased?: () => void;
}) {
  const { t, code } = useT();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const release = useMutation({
    mutationFn: () => api<{ ok: true; pausedUntil: number | null }>(`/api/jobs/${jobId}/release`, { method: 'POST' }),
    onSuccess: ({ pausedUntil }) => {
      setAsking(false);
      toast(
        pausedUntil
          ? t('web.driver.releasedPaused', 'Job given back. No new jobs for you until {date}.', { date: shortDate(pausedUntil, code) })
          : t('web.driver.released', 'Job given back. We are finding another driver.'),
        'info',
      );
      onReleased?.();
      void queryClient.invalidateQueries({ queryKey: ['driver-jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['deal', contractId] });
    },
    // The job may have moved on (loaded, or taken off them): look again.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['driver-jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['deal', contractId] });
    },
  });

  return (
    <>
      <button
        type="button"
        className={`${quietBtnCls} -ml-3 self-start`}
        onClick={() => {
          release.reset();
          setAsking(true);
        }}
      >
        {t('web.driver.cannot', 'I cannot make it')}
      </button>
      {asking && (
        <ConfirmSheet
          title={t('web.driver.releaseTitle', 'Give this job back?')}
          body={t(
            'web.driver.releaseBody',
            'It goes to another driver and you lose the fee. It counts against you: give back two jobs within 30 days and you get no new jobs for 7 days. If you are only late, call the farmer instead.',
          )}
          summary={[
            { label: t('web.deal.sumLoad', 'Load'), value: load },
            ...(fee != null ? [{ label: t('web.driver.yourFee', 'Your fee'), value: ghs(fee, code), money: true }] : []),
          ]}
          tone="danger"
          confirm={t('web.driver.releaseConfirm', 'Give the job back')}
          busy={release.isPending}
          error={release.error ? errorText(release.error, t, t('web.driver.errAction', 'That did not go through. Try again.')) : null}
          onConfirm={() => {
            if (!release.isPending) release.mutate();
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}
