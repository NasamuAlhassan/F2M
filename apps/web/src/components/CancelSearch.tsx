import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ghs } from '../api';
import { useT } from '../lib/i18n';
import { ConfirmSheet } from './Sheets';
import { errorText, quietBtnCls, toast } from './ui';

/**
 * The buyer stops looking for a driver, to collect the produce themselves or to
 * ask afresh. Only while no driver has the job; a fee already held goes back.
 */
export function CancelSearch({
  jobId,
  contractId,
  heldFee,
  className = '',
}: {
  jobId: string;
  contractId: string;
  /** The fee still held for this job, if one was taken. */
  heldFee: number | null;
  className?: string;
}) {
  const { t, code } = useT();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const refresh = () =>
    Promise.all(
      [['deal', contractId], ['contract', contractId], ['transport', contractId], ['transport-quote', contractId], ['contracts']].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
  const cancel = useMutation({
    mutationFn: () => api<{ ok: true; state: 'CANCELLED' | 'CANCELLED_REFUNDED' }>(`/api/jobs/${jobId}/cancel`, { method: 'POST' }),
    onSuccess: ({ state }) => {
      setAsking(false);
      toast(
        state === 'CANCELLED_REFUNDED'
          ? t('web.transport.stoppedRefund', 'Stopped. Your driver fee is being refunded.')
          : t('web.transport.stopped', 'Stopped looking for a driver.'),
        'info',
      );
      return refresh();
    },
    // A driver may have just taken it: show the job as it now is.
    onError: () => void refresh(),
  });

  return (
    <>
      <button
        type="button"
        className={`${quietBtnCls} ${className}`}
        onClick={() => {
          cancel.reset();
          setAsking(true);
        }}
      >
        {t('web.transport.stop', 'Stop looking for a driver')}
      </button>
      {asking && (
        <ConfirmSheet
          title={t('web.transport.stopTitle', 'Stop looking for a driver?')}
          body={
            heldFee != null
              ? t('web.transport.stopBodyHeld', 'Your driver fee of {fee} is refunded to you. You can collect the produce yourself, or ask for a driver again.', {
                  fee: ghs(heldFee, code),
                })
              : t('web.transport.stopBody', 'Nothing has been taken for transport. You can collect the produce yourself, or ask for a driver again.')
          }
          confirm={t('web.transport.stopConfirm', 'Stop looking')}
          busy={cancel.isPending}
          error={cancel.error ? errorText(cancel.error, t, t('web.contract.actionFailed', 'That did not work. Please try again.')) : null}
          onConfirm={() => {
            if (!cancel.isPending) cancel.mutate();
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}
