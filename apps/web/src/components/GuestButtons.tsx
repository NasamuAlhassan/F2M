import { useState } from 'react';
import type { Role } from '../api';
import { GuestError, startGuest, type GuestRole } from '../lib/guest';
import { useT, type Translate } from '../lib/i18n';
import { HOME_FOR, signOut } from '../lib/session';
import { Glyph, VehicleMark } from './engrave';
import { usePublicConfig } from './publicConfig';
import { BusyLabel, ErrorStamp } from './ui';

/**
 * "Look around as a buyer / farmer / driver" (DEMO_MODE only, lib/guest.ts): three big buttons,
 * each making a private made-up person for two hours and going straight to their desk. Shown
 * only when the server says demo mode is on; nothing at all otherwise.
 */

const ROLES: GuestRole[] = ['buyer', 'farmer', 'driver'];

function label(role: GuestRole, t: Translate): string {
  if (role === 'buyer') return t('web.guest.asBuyer', 'Look around as a buyer');
  if (role === 'farmer') return t('web.guest.asFarmer', 'Look around as a farmer');
  return t('web.guest.asDriver', 'Look around as a driver');
}

function failure(err: unknown, t: Translate): string {
  const code = err instanceof GuestError ? err.code : 'UNAVAILABLE';
  if (code === 'RATE_LIMITED') return t('web.guest.errTooMany', 'Many visits have started from this network. Try again in a few minutes.');
  if (code === 'DEMO_FULL') return t('web.guest.errFull', 'The demo is full right now. Try again in a few minutes.');
  if (code === 'OFF') return t('web.guest.errOff', 'Looking around is not open on this copy of F2M.');
  return t('web.guest.errGeneric', 'That did not work. Check your connection and try again.');
}

function RoleMark({ role }: { role: GuestRole }) {
  if (role === 'driver') return <VehicleMark code="van" className="h-7 w-7" />;
  return <Glyph name={role} className="h-7 w-7" />;
}

export function GuestButtons({ className = '' }: { className?: string }) {
  const { t } = useT();
  const demo = usePublicConfig()?.demo === true;
  const [busy, setBusy] = useState<GuestRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!demo) return null;

  const go = async (role: GuestRole) => {
    if (busy) return;
    setBusy(role);
    setError(null);
    try {
      // Whoever this browser was before signs out properly first (a driver's sharing stops).
      await signOut().catch(() => undefined);
      await startGuest(role);
      // A full load: nothing cached for the last person may carry over.
      window.location.assign(HOME_FOR[role as Role]);
    } catch (err) {
      setError(failure(err, t));
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="guest-title" className={`certificate flex flex-col gap-3 p-4 sm:p-5 ${className}`}>
      <div>
        <h2 id="guest-title" className="text-title3 text-[var(--label)]">
          {t('web.guest.title', 'Look around first')}
        </h2>
        <p className="mt-1 text-subhead leading-relaxed text-[var(--label-secondary)]">
          {t('web.guest.note', 'Be a made-up person for two hours. No phone number, no real money.')}
        </p>
      </div>
      {ROLES.map((role) => (
        <button
          key={role}
          type="button"
          onClick={() => void go(role)}
          aria-busy={busy === role || undefined}
          aria-disabled={(busy !== null && busy !== role) || undefined}
          className="flex min-h-[64px] w-full items-center gap-4 rounded-notice bg-[var(--tint-wash)] px-4 py-3 text-left text-headline text-[var(--tint-strong)] transition-[background-color,transform] not-aria-disabled:hover:bg-[var(--tint-wash-pressed)] not-aria-disabled:active:scale-[0.98] aria-disabled:opacity-50"
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--bg-cell)]">
            <RoleMark role={role} />
          </span>
          <span className="min-w-0 flex-1">
            <BusyLabel busy={busy === role} label={label(role, t)} busyLabel={t('web.guest.starting', 'Setting up your visit…')} />
          </span>
          <Glyph name="chevronRight" strokeWidth={2} className="h-5 w-5 shrink-0 opacity-70" />
        </button>
      ))}
      {error && <ErrorStamp message={error} />}
    </section>
  );
}
