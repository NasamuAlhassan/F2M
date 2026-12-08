import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api } from '../api';
import { useT } from '../lib/i18n';
import { BusyLabel, btnTintedCls, errorText, fieldCls } from './ui';

export interface RequestFields {
  commodityCode?: string;
  unitCode?: string;
  unitQty?: number;
  quantityKg?: number;
  pricePerKgGhs?: number;
  minBand?: 'A' | 'B' | 'C';
  regionCode?: string;
  windowDays?: number;
}

/**
 * "Describe what you need" (D-056): the buyer types it the way they would say
 * it and the form below fills in. It only suggests — every field stays theirs to
 * check and change before they post. It is not shown at all unless the
 * owner has switched the assist on.
 */
export function AiRequestBox({ onFields }: { onFields: (fields: RequestFields) => void }) {
  const { t } = useT();
  // Two forms can be on one page (a sheet over the orders list): ids are per instance.
  const textId = useId();
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const { data: status } = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => api<{ enabled: boolean }>('/api/ai/status'),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const read = useMutation({
    mutationFn: () => api<{ fields: RequestFields | null }>('/api/ai/parse-request', { method: 'POST', body: JSON.stringify({ text }) }),
    onSuccess: ({ fields }) => {
      if (!fields) {
        setNote(t('web.ai.nothing', 'We could not pick out the details. Please fill the form in by hand.'));
        return;
      }
      onFields(fields);
      setNote(t('web.ai.filled', 'We filled in what we could. Please check every field before you post.'));
    },
    onError: (e) => setNote(errorText(e, t, t('web.ai.failed', 'That did not work. Please fill the form in by hand.'))),
  });

  if (!status?.enabled) return null;

  return (
    <div>
      <div className="certificate p-4">
        <label htmlFor={textId} className="mb-1.5 block text-subhead font-semibold text-[var(--label)]">
          {t('web.ai.label', 'Describe what you need')}
        </label>
        <textarea
          id={textId}
          className={`${fieldCls} min-h-24 py-3 leading-relaxed`}
          value={text}
          maxLength={600}
          aria-describedby={`${textId}-note`}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('web.ai.placeholder', 'For example: 5 tonnes of grade A tomatoes to Kumasi within 2 days, up to GHS 6 a kilo')}
        />
        <button
          type="button"
          className={`${btnTintedCls} mt-3 w-full sm:w-auto`}
          aria-disabled={text.trim().length < 3 || read.isPending || undefined}
          aria-busy={read.isPending || undefined}
          onClick={() => {
            if (text.trim().length < 3 || read.isPending) return;
            setNote(null);
            read.mutate();
          }}
        >
          <BusyLabel busy={read.isPending} label={t('web.ai.fill', 'Fill the form for me')} busyLabel={t('web.ai.reading', 'Reading…')} />
        </button>
      </div>
      {/* It only suggests: the note under the group says so, and what happened. */}
      <p id={`${textId}-note`} role="status" aria-live="polite" className="px-4 pt-2 text-footnote text-[var(--label-secondary)]">
        {note ?? t('web.ai.hint', 'A suggestion only. You check and post it.')}
      </p>
    </div>
  );
}
