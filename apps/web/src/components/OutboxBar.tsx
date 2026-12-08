import { useState } from 'react';
import { useT } from '../lib/i18n';
import { dismissPending, flushOutbox, useOutbox } from '../lib/outbox';
import { BusyLabel, ErrorStamp, quietBtnCls } from './ui';

/** What is saved on this phone and not yet at F2M, and what F2M would not take. */
export function OutboxBar() {
  const { t, tn } = useT();
  const items = useOutbox();
  const [busy, setBusy] = useState(false);
  const waiting = items.filter((p) => !p.refused);
  const refused = items.filter((p) => p.refused);
  if (items.length === 0) return null;
  return (
    <div className="mx-auto mt-2 flex w-full max-w-[640px] flex-col gap-2 px-gutter">
      {waiting.length > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 rounded-notice bg-[var(--orange-wash)] py-1 pl-4 pr-1">
          <p className="py-2 text-subhead font-semibold text-[var(--label)]">
            {tn('web.offline.waiting', waiting.length, {
              one: '{count} thing saved on this phone, waiting to be sent',
              other: '{count} things saved on this phone, waiting to be sent',
            })}
          </p>
          <button
            type="button"
            className={quietBtnCls}
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void flushOutbox().finally(() => setBusy(false));
            }}
          >
            <BusyLabel busy={busy} label={t('web.offline.sendNow', 'Send now')} />
          </button>
        </div>
      )}
      {refused.map((p) => (
        <ErrorStamp
          key={p.id}
          message={t('web.offline.stepRefused', 'A saved step was not accepted: {why}', { why: p.refused! })}
          onDismiss={() => dismissPending(p.id)}
        />
      ))}
    </div>
  );
}
