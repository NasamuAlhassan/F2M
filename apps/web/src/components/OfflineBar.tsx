import { onlineManager } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { intlLocale } from '../api';
import { useT } from '../lib/i18n';
import { lastSeenAt } from '../lib/offline';

/**
 * When the phone lost its signal, so a page can say how old what is on screen
 * is. Null while online. Follows React Query's onlineManager, the same signal
 * that pauses queries, so the bar and the data agree.
 */
export function useOfflineSince(): number | null {
  const [since, setSince] = useState<number | null>(() => (onlineManager.isOnline() ? null : Date.now()));
  useEffect(
    () =>
      onlineManager.subscribe((online) => {
        setSince((s) => (online ? null : (s ?? Date.now())));
      }),
    [],
  );
  return since;
}

/** "10:42", with the day when it was not today (an app reopened with saved screens). */
function when(at: number, code: string): string {
  const sameDay = new Date(at).toDateString() === new Date().toDateString();
  return new Date(at).toLocaleString(intlLocale(code), { ...(sameDay ? {} : { weekday: 'short' }), hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Under the 44px nav bar (plus the notch) on phones, under the 52px toolbar on desk. */
const UNDER_NAV_BAR = 'top-[calc(var(--navbar-h)+env(safe-area-inset-top)+8px)] lg:top-[60px]';

/**
 * "Offline. Showing what you saw at 10:42." A HUD capsule (--hud, white
 * 15/500 text, an 8px orange dot), centred and sticky under the bar: not an
 * alert and not an error wall, because what is on screen is still true, just
 * not new. Put it once per shell, right under the bar (Layout and PublicShell
 * do; Phone and PublicTrace may too). `className` replaces the sticky offset
 * for a shell with a different bar height.
 */
export function OfflineBar({ className = UNDER_NAV_BAR }: { className?: string }) {
  const { t, code } = useT();
  const since = useOfflineSince();
  // The live region is always in the page, empty while online: a region that
  // appears with its words already inside is often not read out at all.
  return (
    <div
      role="status"
      className={since === null ? 'sr-only' : `pointer-events-none sticky z-10 mx-auto mt-2 flex w-fit max-w-[calc(100%-2rem)] ${className}`}
    >
      {since !== null && (
        <p className="pointer-events-auto flex min-h-11 items-center gap-2.5 rounded-full bg-[var(--hud)] px-4 py-2.5 text-subhead font-medium text-white shadow-[var(--shadow-raised)]">
          {/* #FF9230 on the HUD: 7.62. A fixed hue (DESIGN.md, OfflineBar). */}
          <span aria-hidden className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-[#ff9230]" />
          {t('web.nav.offline', 'Offline. Showing what you saw at {time}.', { time: when(Math.min(since, lastSeenAt() ?? since), code) })}
        </p>
      )}
    </div>
  );
}
