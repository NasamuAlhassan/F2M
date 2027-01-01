import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, cropWord, dateTime, ghs, sellerName, type Verification } from '../api';
import { useT, type Translate } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { Glyph } from './engrave';
import { MatchWhyCard, type MatchWhyData } from './MatchWhy';
import { MoneyState, type MoneyStateKind } from './MoneyState';
import { SheetFrame } from './Sheets';
import { btnGhostCls, btnTintedCls, BusyLabel, pillCls, pushNav, Skeleton, StateBadge } from './ui';
import { VerificationBadge } from './VerificationBadge';

// The matching pieces on the buyer's Orders page: a match arrives as a status
// card, and a sheet shows what the farmer's phone gets.

export interface FeedLot {
  lotCode: string;
  commodityName: string;
  remainingKg: number;
  declaredBand: string;
  regionCode: string;
  readyDate: number;
  farmerName: string | null;
  createdAt: number;
  /** False for a lot listed without a grade (a short voice listing): show "Not yet graded". */
  qualityDeclared?: boolean;
}
export interface FeedDemand {
  commodityName: string;
  remainingKg: number;
  minBand: string;
  minPricePerKg: number;
  windowStart: number;
  windowEnd: number;
  regionCode: string;
  mine: boolean;
  createdAt: number;
}
export interface FeedMatch {
  contractId: string;
  state: string;
  scorePct: number | null;
  /** The server's word for the match and what the lot does not meet. Older servers leave these out. */
  fit?: 'exact' | 'partial' | null;
  gaps?: Array<{ kind: string; sentence: string }>;
  commodityName: string;
  quantityKg: number;
  bestPricePerKg: number;
  holdAmount: number;
  farmerName: string | null;
  farmerVerification?: Verification | null;
  lotCode: string | null;
  distanceKm: number | null;
  logisticsEstimate: number | null;
  createdAt: number;
  /** The five factors the engine scored and the price gap. Older servers leave it out. */
  why?: MatchWhyData | null;
}
export interface Feed {
  lots: FeedLot[];
  demands: FeedDemand[];
  matches: FeedMatch[];
  simulateEnabled: boolean;
}
export interface AlertPreview {
  locales: Array<{ code: string; label: string }>;
  locale: string;
  reviewNote: boolean;
  farmerName: string | null;
  farmerPhone: string | null;
  sms: string;
  voice: string[];
  smsStatus: string | null;
  callStatus: string | null;
}

/**
 * Where a match's money is, by the deal's state. Nothing is taken while the
 * farmer has not answered, so an offered match shows no money state at all.
 */
function moneyOf(state: string): MoneyStateKind | null {
  switch (state) {
    case 'FUNDS_HELD':
    case 'PICKUP_CONFIRMED':
    case 'GRADED':
    case 'CLAIMED':
    case 'RECEIVED':
    case 'DISPUTED':
      return 'held';
    case 'SETTLED':
      return 'paid';
    case 'CANCELLED_REFUNDED':
      return 'refunded';
    case 'DECLINED':
    case 'EXPIRED':
    case 'CANCELLED':
    case 'FUNDING_FAILED':
      return 'cancelled';
    default:
      return null;
  }
}

function TermLine({ label, value, money }: { label: string; value: string; money?: boolean }) {
  return (
    <span className="text-subhead">
      <span className="mr-1.5 text-[var(--label-secondary)]">{label}</span>
      <span className={`serial text-[var(--label)] ${money ? '' : 'font-normal'}`}>{value}</span>
    </span>
  );
}

/** "Held only if they accept: GHS 900", or the money's real state once the deal moves. */
function HoldLine({ match, t, code }: { match: FeedMatch; t: Translate; code: string }) {
  const kind = moneyOf(match.state);
  if (kind) {
    return (
      <MoneyState
        state={kind}
        amount={match.holdAmount}
        label={kind === 'held' ? t('web.engine.heldForFarmer', 'Held for the farmer') : undefined}
      />
    );
  }
  return <TermLine label={t('web.engine.heldIf', 'held only if they accept')} value={ghs(match.holdAmount, code)} money />;
}

/** The fit gauge: a neutral ring with the figure in the middle (the words carry it; the ring only shows it). */
export function ScoreRing({ pct }: { pct: number }) {
  const { t } = useT();
  const r = 30;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-[72px] w-[72px] flex-shrink-0">
      <svg viewBox="0 0 72 72" className="h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="36" cy="36" r={r} fill="none" stroke="var(--fill-strong)" strokeWidth="5" />
        <circle
          cx="36"
          cy="36"
          r={r}
          fill="none"
          stroke="var(--label)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct / 100)}
          className="transition-[stroke-dashoffset] duration-[var(--dur-slow)] motion-reduce:transition-none"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="serial text-headline leading-none text-[var(--label)]">{pct}%</span>
        <span className="text-caption1 text-[var(--label-secondary)]">{t('web.engine.fit', 'fit')}</span>
      </div>
    </div>
  );
}

/** A match on one of the buyer's orders: a status card near the top of Orders. */
export function MatchBanner({
  match,
  simulateEnabled,
  onPreview,
  onSimulate,
  simulating,
}: {
  match: FeedMatch;
  simulateEnabled: boolean;
  onPreview: () => void;
  onSimulate: () => void;
  simulating: boolean;
}) {
  const { t, code } = useT();
  const farmer = sellerName(match.farmerName, t);
  const headingId = `match-${match.contractId}`;
  return (
    <section aria-labelledby={headingId} className="certificate mb-8 p-4 sm:p-5">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-footnote text-[var(--label-secondary)]">
        <span aria-hidden className="ember inline-block h-1.5 w-1.5 rounded-full bg-[var(--orange)]" />
        <span className="font-semibold text-[var(--label)]">{t('web.engine.bannerTitle', 'A farmer’s lot fits your order')}</span>
        <span className="serial ml-auto font-normal">{dateTime(match.createdAt, code)}</span>
      </p>
      <div className="mt-3 flex flex-wrap items-start gap-4">
        {match.scorePct !== null && <ScoreRing pct={match.scorePct} />}
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 id={headingId} className="text-title2 text-[var(--label)]">
                {t('web.engine.qtyCrop', '{kg} kg {crop}', { kg: match.quantityKg, crop: cropWord(match.commodityName, code) })}
              </h2>
              <p className="text-subhead text-[var(--label-secondary)]">{t('web.engine.from', 'from {farmer}', { farmer })}</p>
              {match.fit && (
                <p className="text-subhead text-[var(--label-secondary)]">
                  <span className="font-semibold text-[var(--label)]">
                    {match.fit === 'exact' ? t('web.demand.fitExact', 'Exact match') : t('web.demand.fitPartial', 'Partial match')}
                  </span>
                  {match.gaps?.[0] ? ` · ${match.gaps[0].sentence}` : ''}
                </p>
              )}
              <VerificationBadge verification={match.farmerVerification} showUnverified className="mt-1" />
            </div>
            <StateBadge state={match.state} />
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5">
            <TermLine
              label={t('web.engine.upTo', 'up to')}
              value={t('web.engine.perKg', '{price} per kg', { price: ghs(match.bestPricePerKg, code) })}
              money
            />
            <HoldLine match={match} t={t} code={code} />
            {match.distanceKm !== null && (
              <TermLine label={t('web.engine.distance', 'distance')} value={t('web.engine.km', 'about {km} km', { km: match.distanceKm })} />
            )}
            {match.logisticsEstimate !== null && (
              <TermLine label={t('web.engine.transport', 'transport, about')} value={ghs(match.logisticsEstimate, code)} money />
            )}
          </div>
        </div>
      </div>
      {match.why && <MatchWhyCard why={match.why} className="mt-4 rounded-notice bg-[var(--bg-cell-nested)] px-4 py-3" />}
      {match.state === 'OFFERED' && (
        <p className="mt-3 text-body leading-relaxed text-[var(--label)]">
          {simulateEnabled
            ? t('web.engine.demoNote', 'Demo: plays the farmer pressing 1 on the call.')
            : t('web.engine.waitingNote', 'Waiting for the farmer. They got a text and a call.')}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {match.state === 'OFFERED' && simulateEnabled && (
          <button
            type="button"
            className={btnTintedCls}
            onClick={() => {
              if (!simulating) onSimulate();
            }}
            aria-disabled={simulating || undefined}
            aria-busy={simulating || undefined}
          >
            <BusyLabel busy={simulating} label={t('web.engine.demoYes', 'Play the farmer’s yes')} busyLabel={t('web.engine.demoYesBusy', 'Answering…')} />
          </button>
        )}
        <button type="button" className={btnGhostCls} onClick={onPreview} aria-haspopup="dialog">
          {t('web.engine.whatTheyGet', 'What the farmer hears')}
        </button>
        <Link
          viewTransition
          onClick={pushNav}
          to={`/deals/${match.contractId}`}
          className="inline-flex min-h-11 items-center gap-0.5 px-1 text-body text-[var(--tint)] transition-opacity active:opacity-50"
        >
          {t('web.engine.openSale', 'Open the sale')}
          <Glyph name="chevronRight" strokeWidth={2} className="h-3.5 w-3.5" />
        </Link>
      </div>
    </section>
  );
}

/** Quieter row for earlier matches below the card. */
export function MatchRow({
  match,
  simulateEnabled,
  onPreview,
  onSimulate,
  simulating,
}: {
  match: FeedMatch;
  simulateEnabled: boolean;
  onPreview: () => void;
  onSimulate: () => void;
  simulating: boolean;
}) {
  const { t, code } = useT();
  const farmer = sellerName(match.farmerName, t);
  return (
    <div className="relative py-3 after:absolute after:bottom-0 after:left-0 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <p className="text-headline text-[var(--label)]">
            {t('web.engine.qtyCrop', '{kg} kg {crop}', { kg: match.quantityKg, crop: cropWord(match.commodityName, code) })}
            {(match.fit || match.scorePct !== null) && (
              <span className="ml-2 text-subhead font-normal text-[var(--label-secondary)]">
                {match.fit === 'exact'
                  ? t('web.demand.fitExact', 'Exact match')
                  : match.fit === 'partial'
                    ? t('web.demand.fitPartial', 'Partial match')
                    : t('web.engine.fitPct', '{pct}% fit', { pct: match.scorePct ?? 0 })}
              </span>
            )}
          </p>
          <p className="text-subhead text-[var(--label-secondary)]">
            {farmer} · {t('web.engine.upToLine', 'up to {price} per kg', { price: ghs(match.bestPricePerKg, code) })}
            {match.distanceKm !== null && <> · {t('web.engine.km', 'about {km} km', { km: match.distanceKm })}</>}
            {match.logisticsEstimate !== null && (
              <> · {t('web.engine.transportLine', 'transport about {price}', { price: ghs(match.logisticsEstimate, code) })}</>
            )}
          </p>
          <VerificationBadge verification={match.farmerVerification} showUnverified className="mt-1" />
        </div>
        <StateBadge state={match.state} />
      </div>
      <div className="mt-1.5">
        <HoldLine match={match} t={t} code={code} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {match.state === 'OFFERED' && simulateEnabled && (
          <button
            type="button"
            className={pillCls}
            onClick={() => {
              if (!simulating) onSimulate();
            }}
            aria-disabled={simulating || undefined}
            aria-busy={simulating || undefined}
          >
            <BusyLabel busy={simulating} label={t('web.engine.demoYes', 'Play the farmer’s yes')} busyLabel={t('web.engine.demoYesBusy', 'Answering…')} />
          </button>
        )}
        <button type="button" className={pillCls} onClick={onPreview} aria-haspopup="dialog">
          {t('web.engine.whatTheyGet', 'What the farmer hears')}
        </button>
        <Link
          viewTransition
          onClick={pushNav}
          to={`/deals/${match.contractId}`}
          className="inline-flex min-h-11 items-center gap-0.5 px-1 text-subhead text-[var(--tint)] transition-opacity active:opacity-50"
        >
          {t('web.engine.openSaleShort', 'Open the sale')}
          <Glyph name="chevronRight" strokeWidth={2} className="h-3 w-3" />
        </Link>
      </div>
    </div>
  );
}

const langChipCls =
  'inline-flex min-h-11 items-center rounded-full bg-[var(--fill)] px-3.5 text-subhead font-medium text-[var(--label)] transition-[background-color,scale] hover:bg-[var(--fill-strong)] active:bg-[var(--fill-strong)] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-[34px]';
const langChipOnCls =
  'inline-flex min-h-11 items-center rounded-full bg-[var(--tint-wash)] px-3.5 text-subhead font-semibold text-[var(--tint-strong)] transition-[background-color,scale] motion-safe:active:scale-[0.97] lg:pointer-fine:min-h-[34px]';
const keyCapCls = 'stamp inline-flex min-w-6 items-center justify-center bg-[var(--fill)] px-2 py-0.5 text-[var(--label)]';

/** What the farmer's phone gets for a match: the text message and the call, in their language (simulated). */
export function SimulationDrawer({ contractId, onClose }: { contractId: string; onClose: () => void }) {
  const { t } = useT();
  const [locale, setLocale] = useState('tw');
  const { data, isError } = useQuery({
    queryKey: ['alert-preview', contractId, locale],
    queryFn: () => api<AlertPreview>(`/api/engine/alert-preview?contractId=${contractId}&locale=${locale}`),
  });
  const farmer = data ? sellerName(data.farmerName, t) : t('web.engine.theFarmer', 'The farmer');

  return (
    <SheetFrame title={t('web.engine.drawerTitle', 'What the farmer’s phone gets')} onClose={onClose} surface="grouped" swipeToDismiss>
      <p className="mb-1 px-1 text-footnote text-[var(--label-secondary)]">{t('web.engine.drawerSub', 'Calls and text messages, simulated')}</p>
      <p className="mb-4 px-1 text-body leading-relaxed text-[var(--label)]">
        {data?.farmerPhone
          ? t('web.engine.drawerLead', 'When we find this match, {farmer} on {phone} hears about it at once:', {
              farmer,
              phone: formatMsisdn(data.farmerPhone),
            })
          : t('web.engine.drawerLeadNoPhone', 'When we find this match, {farmer} hears about it at once:', { farmer })}
      </p>

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t('web.engine.language', 'Language')}>
        {(data?.locales ?? [{ code: 'tw', label: 'Twi' }]).map((l) => (
          <button
            key={l.code}
            type="button"
            aria-pressed={locale === l.code}
            className={locale === l.code ? langChipOnCls : langChipCls}
            onClick={() => setLocale(l.code)}
          >
            {l.label}
          </button>
        ))}
      </div>

      {data?.reviewNote && (
        <p className="mb-4 flex items-start gap-2.5 rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead text-[var(--label)]">
          <span
            aria-hidden
            className="mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--orange)] text-[12px] font-bold leading-none text-[var(--on-hue)]"
          >
            !
          </span>
          {t('web.engine.machineNote', 'Machine translation. Native speakers are still checking it.')}
        </p>
      )}

      {!data && !isError ? (
        <div className="certificate p-4">
          <Skeleton lines={4} label={t('web.engine.loadingPreview', 'Loading what the farmer gets')} />
        </div>
      ) : !data ? (
        <p role="status" className="px-1 text-subhead text-[var(--label)]">
          {t('web.engine.previewFailed', 'We could not load the messages. Close this and try again.')}
        </p>
      ) : (
        <>
          <section className="mb-6">
            <h3 className="flex flex-wrap items-center gap-2 px-4 pb-2 text-footnote text-[var(--label-secondary)]">
              <Glyph name="sms" className="h-4 w-4" /> {t('web.engine.sms', 'Text message')}
              {data.smsStatus && <StateBadge state={data.smsStatus} />}
            </h3>
            <div className="certificate p-4 text-callout leading-relaxed text-[var(--label)]">{data.sms}</div>
          </section>

          <section>
            <h3 className="flex flex-wrap items-center gap-2 px-4 pb-2 text-footnote text-[var(--label-secondary)]">
              <Glyph name="phone" className="h-4 w-4" /> {t('web.engine.call', 'Automatic phone call')}
              {data.callStatus && <StateBadge state={data.callStatus} />}
            </h3>
            <ol className="certificate overflow-hidden">
              {data.voice.map((line, i) => (
                <li
                  key={i}
                  className="relative flex items-start gap-3 px-4 py-3 text-callout text-[var(--label)] after:absolute after:bottom-0 after:left-[52px] after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden"
                >
                  <Glyph name="speak" className="mt-0.5 h-5 w-5 flex-shrink-0 text-[var(--label-secondary)]" />
                  {line}
                </li>
              ))}
            </ol>
            <p className="flex flex-wrap items-center gap-2 px-4 pt-2 text-footnote text-[var(--label-secondary)]">
              <span className={keyCapCls}>1</span>
              {t('web.engine.press1', 'accept')}
              <span className={`${keyCapCls} ml-2`}>2</span>
              {t('web.engine.press2', 'decline')}
            </p>
          </section>
        </>
      )}
    </SheetFrame>
  );
}
