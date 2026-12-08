import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { api, cropWord, ghs } from '../api';
import { useT } from '../lib/i18n';
import { useAccount } from '../lib/session';
import {
  affixInputCls,
  affixTextCls,
  affixWrapCls,
  BusyLabel,
  btnTintedCls,
  destructiveTextCls,
  ErrorStamp,
  errorText,
  Field,
  FieldError,
  inputCls,
  toast,
} from './ui';

type Kind = 'listing' | 'price_above' | 'price_below';
interface Watch {
  id: string;
  commodityCode: string;
  commodityName: string;
  kind: Kind;
  thresholdPerKg: number;
  regionCode: string | null;
}

/**
 * "Tell me when…" for one crop (D-055). A buyer hears in the app; a farmer by SMS
 * in her own language. The same three questions for both, worded for what each
 * side cares about.
 *
 * D-060: it sits inside a white group (the Prices "Alerts" card), so it draws
 * no box of its own: two labelled fields, one tinted "Alert me" (the page's
 * filled button belongs to nobody here; an alert is a secondary action), then
 * the alerts already set as rows in a nested well, each with a red "Remove".
 */
export function WatchBox({ commodityCode, commodityName }: { commodityCode: string; commodityName: string }) {
  const { t, code } = useT();
  const { account } = useAccount();
  const queryClient = useQueryClient();
  const role = account?.role;
  const [kind, setKind] = useState<Kind>('price_above');
  const [price, setPrice] = useState('');
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const priceErrorId = useId();
  const priceId = useId();

  const { data } = useQuery({
    queryKey: ['watches'],
    queryFn: () => api<{ watches: Watch[] }>('/api/watches'),
    enabled: role === 'buyer' || role === 'farmer',
  });

  const save = useMutation({
    mutationFn: () => api('/api/watches', { method: 'POST', body: JSON.stringify({ commodityCode, kind, ghsPerKg: Number(price) }) }),
    onSuccess: () => {
      setPrice('');
      setTried(false);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
      toast(
        role === 'farmer'
          ? t('web.alerts.savedFarmer', 'Saved. We will text you.')
          : t('web.alerts.savedBuyer', 'Saved. You will see it under your alerts.'),
      );
    },
    onError: (e) => setError(errorText(e, t, t('web.alerts.failed', 'Could not save that. Try again.'))),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/watches/${id}`, { method: 'DELETE' }),
    onMutate: () => setRemoveError(null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['watches'] });
      toast(t('web.alerts.removed', 'Alert removed'));
    },
    onError: (e) => setRemoveError(errorText(e, t, t('web.alerts.removeFailed', 'Could not remove that alert. Try again.'))),
  });

  if (role !== 'buyer' && role !== 'farmer') {
    return <p className="text-subhead text-[var(--label-secondary)]">{t('web.alerts.signIn', 'Sign in as a buyer or farmer to set alerts.')}</p>;
  }
  const mine = (data?.watches ?? []).filter((w) => w.commodityCode === commodityCode);
  const kindText: Record<Kind, string> =
    role === 'buyer'
      ? {
          price_above: t('web.alerts.buyAbove', 'The price goes above'),
          price_below: t('web.alerts.buyBelow', 'The price drops below'),
          listing: t('web.alerts.buyListing', 'Someone lists it at or under'),
        }
      : {
          price_above: t('web.alerts.sellAbove', 'The price goes above'),
          price_below: t('web.alerts.sellBelow', 'The price drops below'),
          listing: t('web.alerts.sellRequest', 'A buyer asks for it at or over'),
        };
  const n = Number(price);
  const valid = price.trim() !== '' && Number.isFinite(n) && n >= 0.01 && n <= 1000;
  // Said once the person has typed something or pressed the button, never on a blank first look.
  const priceError =
    (tried || price.trim() !== '') && !valid ? t('web.alerts.priceRange', 'Enter a price per kg between 0.01 and 1,000') : null;

  return (
    <div className="space-y-4">
      <p className="text-subhead text-[var(--label-secondary)]">
        {t('web.alerts.intro', 'Tell me about {crop} when…', { crop: cropWord(commodityName, code) })}
      </p>
      <Field label={t('web.alerts.when', 'When')}>
        <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
          {(['price_above', 'price_below', 'listing'] as const).map((k) => (
            <option key={k} value={k}>
              {kindText[k]}
            </option>
          ))}
        </select>
      </Field>
      <div>
        <label htmlFor={priceId} className="mb-1.5 block text-subhead font-semibold text-[var(--label)]">
          {t('web.alerts.line', 'Price per kg (GHS)')}
        </label>
        {/* The affix wrapper draws the field and its focus ring. */}
        <div className={affixWrapCls}>
          <span className={`${affixTextCls} pl-3`} aria-hidden="true">
            GHS
          </span>
          <input
            id={priceId}
            className={affixInputCls}
            inputMode="decimal"
            autoComplete="off"
            value={price}
            onChange={(e) => setPrice(e.target.value.replace(/\s+/g, ''))}
            onBlur={() => price.trim() && setTried(true)}
            placeholder="0.00"
            aria-invalid={priceError ? true : undefined}
            aria-describedby={priceErrorId}
          />
        </div>
        <FieldError id={priceErrorId} message={priceError} />
      </div>
      {error && <ErrorStamp message={error} onDismiss={() => setError(null)} />}
      <button
        type="button"
        className={`${btnTintedCls} w-full`}
        disabled={save.isPending}
        aria-busy={save.isPending || undefined}
        onClick={() => {
          setTried(true);
          if (valid) save.mutate();
        }}
      >
        <BusyLabel busy={save.isPending} label={t('web.alerts.save', 'Alert me')} busyLabel={t('web.alerts.saving', 'Saving…')} />
      </button>

      {mine.length > 0 && (
        <ul className="m-0 list-none overflow-hidden rounded-field bg-[var(--bg-cell-nested)] p-0">
          {mine.map((w) => {
            const busy = remove.isPending && remove.variables === w.id;
            return (
              <li
                key={w.id}
                className="flex flex-wrap items-center justify-between gap-x-3 border-b border-[var(--separator)] py-1 pl-4 pr-1 last:border-b-0"
              >
                <span className="min-w-0 py-2 text-body text-[var(--label)]">
                  {kindText[w.kind]} <span className="serial">{ghs(w.thresholdPerKg, code)}</span>
                </span>
                <button
                  type="button"
                  className={`${destructiveTextCls} shrink-0`}
                  onClick={() => remove.mutate(w.id)}
                  disabled={remove.isPending}
                  aria-busy={busy || undefined}
                >
                  <BusyLabel busy={busy} label={t('web.alerts.remove', 'Remove')} busyLabel={t('web.alerts.removing', 'Removing…')} />
                  {/* Names which alert, so a list of buttons reads apart. */}
                  <span className="sr-only">
                    {' '}
                    {t('web.alerts.removeWhat', 'alert: {what} {price}', { what: kindText[w.kind], price: ghs(w.thresholdPerKg, code) })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {removeError && <ErrorStamp message={removeError} onDismiss={() => setRemoveError(null)} />}
    </div>
  );
}
