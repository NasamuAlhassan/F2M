import { useEffect, useState } from 'react';
import { intlLocale } from '../api';

/**
 * The deadline grammar (DESIGN.md, Trust details): the time first, then how
 * long is left, then (said by the caller) what happens if nobody acts.
 * "By tomorrow 15:00 · in 18 hours". Never "by … · by …".
 */

type T = (key: string, english: string, params?: Record<string, string | number>) => string;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Deadline {
  /** "today 15:00", "tomorrow 09:30" or "Thu 3 Dec, 15:00". */
  when: string;
  /** "in 40 minutes", "in 18 hours", "in 3 days"; for a past deadline, "" (use `line`). */
  left: string;
  /** Under an hour to go (and not yet past): the one moment a deadline may turn red. */
  soon: boolean;
  past: boolean;
  /** "By today 15:00 · in 40 minutes", or "Was due tomorrow 15:00" once past. */
  line: string;
}

const toMs = (at: number | string): number => (typeof at === 'number' ? at : new Date(at).getTime());

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * Describe a due time. `t` is useT().t; `locale` (optional) is useT().code, for
 * the weekday and month names.
 */
export function deadline(at: number | string, t: T, now: number = Date.now(), locale?: string | null): Deadline {
  const ms = toMs(at);
  const due = new Date(ms);
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const loc = intlLocale(locale);
  const time = due.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit', hour12: false });

  let when: string;
  if (sameDay(due, today)) when = t('web.time.today', 'today {time}', { time });
  else if (sameDay(due, tomorrow)) when = t('web.time.tomorrow', 'tomorrow {time}', { time });
  else when = `${due.toLocaleDateString(loc, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;

  const diff = ms - now;
  const past = diff <= 0;
  let left = '';
  if (!past) {
    if (diff < HOUR) {
      const n = Math.max(1, Math.ceil(diff / MINUTE));
      left = n === 1 ? t('web.time.inMinute', 'in 1 minute') : t('web.time.inMinutes', 'in {n} minutes', { n });
    } else if (diff < 36 * HOUR) {
      const n = Math.round(diff / HOUR);
      left = n === 1 ? t('web.time.inHour', 'in 1 hour') : t('web.time.inHours', 'in {n} hours', { n });
    } else {
      const n = Math.round(diff / DAY);
      left = n === 1 ? t('web.time.inDay', 'in 1 day') : t('web.time.inDays', 'in {n} days', { n });
    }
  }
  const line = past ? t('web.time.wasDue', 'Was due {when}', { when }) : t('web.time.line', 'By {when} · {left}', { when, left });
  return { when, left, soon: !past && diff < HOUR, past, line };
}

/**
 * The current time, re-read every minute so deadline() lines stay true while a
 * page is open. Pass the deadline you show: inside its last five minutes the
 * clock ticks every second. Called with no argument it ticks every minute;
 * with null (no deadline on screen, a closed offer) it does not tick at all.
 */
export function useNowClock(target?: number | string | null): number {
  const [now, setNow] = useState(() => Date.now());
  const targetMs = target == null ? null : toMs(target);
  const close = targetMs !== null && targetMs - now < 5 * MINUTE && targetMs - now > -MINUTE;
  // null means "no deadline on screen"; omitted means "just the time".
  const none = target === null;
  useEffect(() => {
    // No deadline shown (a closed offer): no clock, no re-render each minute.
    if (none) return;
    const id = window.setInterval(() => setNow(Date.now()), close ? 1000 : MINUTE);
    return () => window.clearInterval(id);
  }, [close, none]);
  return now;
}
