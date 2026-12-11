import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { api, ApiError, cropWord, type Registries } from '../api';
import { AppIcon } from '../components/engrave';
import { cedis, parseCedis } from '../components/LotBidForm';
import { OfflineBar } from '../components/OfflineBar';
import { SkipLink } from '../components/SkipLink';
import { btnLargeCls, BusyLabel, ErrorStamp, errorText, FormField, inputCls, LoadGate, pillCls, Skeleton } from '../components/ui';
import { useT } from '../lib/i18n';
import { signOut, useAccount } from '../lib/session';
import { useScrolled } from '../lib/useScrolled';

/**
 * A price reporter's page: one crop, one market, one price, sent from the phone's browser
 * (POST /api/prices/report). Reporters are people a reviewer appointed: field agents,
 * aggregators, drivers, market queens. A price far from the usual is held for a person and
 * counts for nothing until then. Nothing here pays anyone or promises anything.
 */

const WHERE_KEY = 'f2m.report.where';

function remembered(): { regionCode: string; market: string } {
  try {
    const v = JSON.parse(localStorage.getItem(WHERE_KEY) ?? '{}') as { regionCode?: unknown; market?: unknown };
    return { regionCode: typeof v.regionCode === 'string' ? v.regionCode : '', market: typeof v.market === 'string' ? v.market : '' };
  } catch {
    return { regionCode: '', market: '' };
  }
}

export function ReportPricePage() {
  const { t } = useT();
  const { loading, signedIn, error, refetch, fetching } = useAccount();
  const scrolled = useScrolled();
  const title = t('web.report.title', 'Report a price');
  useEffect(() => {
    document.title = `${title} · Farm to Market`;
  }, [title]);
  if (!loading && !error && !signedIn) return <Navigate to="/login?next=%2Freport-price" replace />;
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      <SkipLink />
      <header className={`vt-header bar-material bar-clear sticky top-0 z-20 pt-[env(safe-area-inset-top)] ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="mx-auto flex h-12 max-w-[640px] items-center gap-2 px-gutter lg:h-[52px]">
          <Link to="/" className="flex min-h-11 min-w-0 items-center gap-2 rounded-full pr-1 transition-opacity active:opacity-50" aria-label={t('web.report.home', 'Farm to Market, home')}>
            <AppIcon size={28} />
            <span className="whitespace-nowrap text-headline text-[var(--label)]">{title}</span>
          </Link>
          <button type="button" className={`${pillCls} ml-auto shrink-0 px-4`} onClick={() => void signOut().then(() => window.location.assign('/'))}>
            {t('web.report.signOut', 'Sign out')}
          </button>
        </div>
      </header>
      <OfflineBar className="top-[calc(48px+env(safe-area-inset-top)+8px)] lg:top-[60px]" />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[640px] flex-1 px-gutter pb-12 pt-4 outline-none">
        {loading ? (
          <Skeleton lines={4} label={t('web.report.loading', 'Loading')} />
        ) : error ? (
          <LoadGate isError error={error} onRetry={refetch} retrying={fetching} label={t('web.report.yourAccount', 'your account')} />
        ) : (
          <ReportForm />
        )}
      </main>
    </div>
  );
}

function ReportForm() {
  const { t, code } = useT();
  const uid = useId();
  const ids = { crop: `${uid}-crop`, unit: `${uid}-unit`, region: `${uid}-region`, market: `${uid}-market`, price: `${uid}-price` };
  const registries = useQuery({ queryKey: ['registries'], queryFn: () => api<Registries>('/api/registries') });
  const start = remembered();
  const [cropCode, setCropCode] = useState('');
  const [unitCode, setUnitCode] = useState('');
  const [regionCode, setRegionCode] = useState(start.regionCode);
  const [market, setMarket] = useState(start.market);
  const [price, setPrice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const crop = registries.data?.commodities.find((c) => c.code === cropCode);
  const units = crop?.units ?? [];
  const pesewas = parseCedis(price);

  const send = useMutation({
    mutationFn: () =>
      api<{ status: 'accepted' | 'held' | 'rejected'; reasonKey: string; message: string }>('/api/prices/report', {
        method: 'POST',
        body: JSON.stringify({ commodityCode: cropCode, regionCode, market: market.trim(), unitCode, price: pesewas, locale: code }),
      }),
    onSuccess: (res) => {
      try {
        localStorage.setItem(WHERE_KEY, JSON.stringify({ regionCode, market: market.trim() }));
      } catch {
        /* a private window keeps nothing: the form simply starts empty next time */
      }
      setSent(res.message);
      setPrice('');
      setError(null);
    },
    onError: (err) =>
      setError(
        err instanceof ApiError && err.status === 403
          ? t('web.report.notReporter', 'This account is not a price reporter. A reviewer at F2M adds reporters.')
          : errorText(err, t, t('web.report.failed', 'That did not go through. Check the details and try again.')),
      ),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (send.isPending) return;
    setSent(null);
    if (!cropCode) return setError(t('web.report.needCrop', 'Choose the crop.'));
    if (!unitCode) return setError(t('web.report.needUnit', 'Choose what it is sold by, like a bag or a crate.'));
    if (!regionCode) return setError(t('web.report.needRegion', 'Choose the region.'));
    if (market.trim().length < 2) return setError(t('web.report.needMarket', 'Write the name of the market.'));
    if (pesewas === null) return setError(t('web.report.needPrice', 'Enter the price in numbers only, like 250.'));
    setError(null);
    send.mutate();
  }

  // Without the crop and region lists the form is two empty boxes: say it did not load, and offer to try again.
  if (!registries.data) {
    return <LoadGate isError={registries.isError} error={registries.error} retrying={registries.isFetching} onRetry={() => void registries.refetch()} label={t('web.report.listsLabel', 'the crop list')} />;
  }

  return (
    <form noValidate onSubmit={submit} aria-busy={send.isPending || undefined} className="flex flex-col gap-5">
      <p className="text-subhead leading-relaxed text-[var(--label-secondary)]">{t('web.report.introShort', 'Send what people paid or asked at one market today. Not a guess.')}</p>

      <FormField id={ids.crop} label={t('web.report.crop', 'Crop')}>
        <select
          id={ids.crop}
          className={inputCls}
          value={cropCode}
          onChange={(e) => {
            setCropCode(e.target.value);
            setUnitCode('');
            setSent(null);
          }}
        >
          <option value="">{t('web.report.choose', 'Choose')}</option>
          {(registries.data?.commodities ?? []).map((c) => (
            <option key={c.code} value={c.code}>
              {cropWord(c.name, code)}
            </option>
          ))}
        </select>
      </FormField>

      <FormField id={ids.unit} label={t('web.report.unit', 'Sold by the')}>
        <select id={ids.unit} className={inputCls} value={unitCode} disabled={!crop} onChange={(e) => setUnitCode(e.target.value)}>
          <option value="">{t('web.report.choose', 'Choose')}</option>
          {units.map((u) => (
            <option key={u.code} value={u.code}>
              {u.name}
            </option>
          ))}
        </select>
      </FormField>

      <FormField id={ids.region} label={t('web.report.region', 'Region')}>
        <select id={ids.region} className={inputCls} value={regionCode} onChange={(e) => setRegionCode(e.target.value)}>
          <option value="">{t('web.report.choose', 'Choose')}</option>
          {(registries.data?.regions ?? []).map((r) => (
            <option key={r.code} value={r.code}>
              {r.name}
            </option>
          ))}
        </select>
      </FormField>

      <FormField id={ids.market} label={t('web.report.market', 'Market')} hint={t('web.report.marketHint', 'The name people use, like Techiman or Kumasi Central.')}>
        <input id={ids.market} className={inputCls} value={market} maxLength={60} autoComplete="off" onChange={(e) => setMarket(e.target.value)} />
      </FormField>

      <FormField
        id={ids.price}
        label={t('web.report.price', 'Price per {unit}', { unit: units.find((u) => u.code === unitCode)?.name ?? t('web.report.unitFallback', 'unit') })}
        hint={t('web.report.priceHint', 'In cedis, for one whole unit. Numbers only.')}
      >
        <input id={ids.price} className={inputCls} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} value={price} onChange={(e) => setPrice(e.target.value.replace(/\s+/g, ''))} />
      </FormField>

      {pesewas !== null && <p className="serial text-title3 text-[var(--label)]">{t('web.report.youSend', 'You are sending GHS {price}', { price: cedis(pesewas, code) })}</p>}

      {error && <ErrorStamp message={error} onDismiss={() => setError(null)} />}
      {sent && (
        <p role="status" className="rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead text-[var(--label)]">
          {sent}
        </p>
      )}
      <button type="submit" className={btnLargeCls} aria-disabled={send.isPending || undefined} aria-busy={send.isPending || undefined}>
        <BusyLabel busy={send.isPending} label={t('web.report.submit', 'Send price')} busyLabel={t('web.report.sending', 'Sending…')} />
      </button>
    </form>
  );
}
