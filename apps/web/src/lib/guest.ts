/*
 * "Look around as a buyer / farmer / driver" on the demo site (DEMO_MODE, docs/DEMO.md): the
 * server makes a private made-up person and hands back a session of at most two hours, which this
 * browser keeps until it runs out or the visitor signs out. The server honours it in demo mode
 * only; anywhere else the token means nothing.
 *
 * Kept in localStorage, not per tab, so a judge who opens a link in a new tab is still the same
 * guest. No imports from the session or api modules: they read this one.
 */

export type GuestRole = 'buyer' | 'farmer' | 'driver';

export interface GuestSession {
  token: string;
  role: GuestRole;
  name: string;
  /** When the session ends, ms epoch (the server's own clock said so). */
  expiresAt: number;
}

export type GuestStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const KEY = 'f2m.guest';
const ROLES: readonly GuestRole[] = ['buyer', 'farmer', 'driver'];

function browserStore(): GuestStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // storage blocked
  }
}

/** The guest session this browser holds, or null. One that has run out (or is not one) is dropped. */
export function guestSession(store: GuestStore | null = browserStore(), now = Date.now()): GuestSession | null {
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<GuestSession>;
    const ok =
      typeof s.token === 'string' &&
      s.token.startsWith('f2mguest.') &&
      ROLES.includes(s.role as GuestRole) &&
      typeof s.name === 'string' &&
      typeof s.expiresAt === 'number' &&
      s.expiresAt > now;
    if (ok) return s as GuestSession;
  } catch {
    // not ours, or damaged: dropped below
  }
  keepGuestSession(null, store);
  return null;
}

export function keepGuestSession(session: GuestSession | null, store: GuestStore | null = browserStore()): void {
  if (!store) return;
  try {
    if (session) store.setItem(KEY, JSON.stringify(session));
    else store.removeItem(KEY);
  } catch {
    // storage full or blocked: the visit simply does not survive a reload
  }
}

/** The login id inside a guest token, for keeping one person's offline data apart from the next. */
export function guestUserId(session: GuestSession): string {
  try {
    const sub = (JSON.parse(atob(session.token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }).sub;
    if (typeof sub === 'string') return sub;
  } catch {
    // fall through
  }
  return `guest:${session.token.slice(-16)}`;
}

/** Why a guest visit could not start, as a code the page words in the visitor's language. */
export class GuestError extends Error {
  constructor(readonly code: 'RATE_LIMITED' | 'DEMO_FULL' | 'OFF' | 'UNAVAILABLE') {
    super(code);
    this.name = 'GuestError';
  }
}

/** Ask the server for a guest. Plain fetch: no login goes with it. */
export async function startGuest(role: GuestRole, store: GuestStore | null = browserStore()): Promise<GuestSession> {
  let res: Response;
  try {
    res = await fetch('/api/demo/guest', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new GuestError('UNAVAILABLE');
  }
  if (res.status === 429) throw new GuestError('RATE_LIMITED');
  if (res.status === 503) throw new GuestError('DEMO_FULL');
  if (res.status === 404) throw new GuestError('OFF');
  if (!res.ok) throw new GuestError('UNAVAILABLE');
  const session = (await res.json().catch(() => null)) as GuestSession | null;
  if (!session || typeof session.token !== 'string') throw new GuestError('UNAVAILABLE');
  keepGuestSession(session, store);
  return session;
}
