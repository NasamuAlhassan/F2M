import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { timeoutSignal, type Role } from '../api';
import { normalizeGh } from './phone';
import { guestSession, keepGuestSession } from './guest';
import { keepSimSession, simSession } from './sim';
import { getSupabase, hasStoredSession, onAuthChange, requireSupabase } from './supabase';

/**
 * The signed-in person (D-047). Supabase holds the login (phone + password);
 * F2M's server holds the profile. `account` is null while signed in but not
 * yet registered — the login screen then asks for the profile.
 */
export interface AccountView {
  role: Role;
  id: string;
  phone: string;
  name: string;
  regionCode: string | null;
  company: string | null;
  vehicleClassCode: string | null;
}

export const HOME_FOR: Record<Role, string> = {
  buyer: '/market',
  farmer: '/farmer/dashboard',
  driver: '/driver/jobs',
};

/** The first path segments each role may be sent back to after signing in. */
const NEXT_ALLOWED: Record<Role, string[]> = {
  buyer: ['market', 'orders', 'contracts', 'demands', 'lots', 'prices', 'deals', 'admin', 'inspector', 'report-price', 'help', 'privacy', 'terms'],
  farmer: ['farmer', 'prices', 'deals', 'admin', 'inspector', 'report-price', 'help', 'privacy', 'terms'],
  driver: ['driver', 'prices', 'deals', 'admin', 'inspector', 'report-price', 'help', 'privacy', 'terms'],
};

/** Whether a `?next=` is the reviewer's desk, which a login with no profile may open (the server checks). */
export function isAdminNext(next: string | null | undefined): boolean {
  return !!next && /^\/admin(?:[/?#]|$)/.test(next);
}

/** The same for the inspector's jobs: an inspector may have no buyer, farmer or driver profile. */
export function isInspectorNext(next: string | null | undefined): boolean {
  return !!next && /^\/inspector(?:[/?#]|$)/.test(next);
}

/** The same for the price reporter's form: a reporter is appointed by staff and may have no profile (the server checks). */
export function isReporterNext(next: string | null | undefined): boolean {
  return !!next && /^\/report-price(?:[/?#]|$)/.test(next);
}

/**
 * The `?next=` destination after signing in, when it is safe to follow: a path
 * on this site (not "//elsewhere"), not the login page itself, and one this
 * role can open. Otherwise null, and the caller goes to HOME_FOR[role].
 */
export function safeNext(next: string | null | undefined, role: Role): string | null {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return null;
  const pathname = next.split(/[?#]/, 1)[0] ?? '';
  if (pathname === '/login' || pathname.startsWith('/login/')) return null;
  const first = pathname.split('/')[1] ?? '';
  return NEXT_ALLOWED[role].includes(first) ? next : null;
}

/** Ghana numbers as people write them (024…, 233…, +233…, 24 123 4567) → the E.164 form Supabase stores. */
export function toE164(raw: string): string {
  const n = normalizeGh(raw);
  if (!n) throw new AuthError('INVALID_PHONE', 'Enter a Ghana phone number, like 024 123 4567.');
  return n;
}

export async function accessToken(): Promise<string | null> {
  const sim = simSession();
  if (sim) return sim.token;
  // A demo guest (lib/guest.ts): their own short session, never Supabase's.
  const guest = guestSession();
  if (guest) return guest.token;
  // No saved login: nothing to load, and the visitor never downloads the library.
  if (!hasStoredSession()) return null;
  const supabase = await getSupabase();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * The account could not be checked (no connection, a timeout, a server
 * error). Not the same as signed out: the person keeps their place and gets a
 * retry, never the login form.
 */
export class AccountUnavailable extends Error {
  constructor() {
    super('We could not check your account. Your connection may be weak.');
    this.name = 'AccountUnavailable';
  }
}

type AccountState = { signedIn: boolean; account: AccountView | null };

async function fetchAccount(): Promise<AccountState> {
  const token = await accessToken();
  if (!token) {
    // A login still on the phone but no token: it could not be renewed (no signal), which is not signed out.
    if (hasStoredSession()) throw new AccountUnavailable();
    return { signedIn: false, account: null };
  }
  let res: Response;
  try {
    res = await fetch('/api/account/me', { headers: { Authorization: `Bearer ${token}` }, signal: timeoutSignal(15_000) });
  } catch {
    throw new AccountUnavailable();
  }
  if (res.status === 401) {
    // A guest whose visit ended (two hours, or the presenter started the scene again) is signed out here.
    if (guestSession()?.token === token) keepGuestSession(null);
    return { signedIn: false, account: null };
  }
  if (!res.ok) throw new AccountUnavailable();
  try {
    const body = (await res.json()) as { account: AccountView | null };
    return { signedIn: true, account: body.account };
  } catch {
    throw new AccountUnavailable();
  }
}

const ACCOUNT_KEY = ['account'] as const;

/**
 * The current session + profile, kept in step with Supabase's sign-in/sign-out
 * events. `error` is set only when the account could not be checked AND
 * nothing is known yet (an AccountUnavailable): show a retry, never /login.
 */
export function useAccount() {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      onAuthChange(() => {
        void queryClient.invalidateQueries({ queryKey: ACCOUNT_KEY });
      }),
    [queryClient],
  );

  const query = useQuery({
    queryKey: ACCOUNT_KEY,
    queryFn: fetchAccount,
    staleTime: 5 * 60 * 1000,
    retry: (count, err) => err instanceof AccountUnavailable && count < 2,
  });
  return {
    loading: query.isPending,
    error: query.data ? null : query.error,
    /** A check is in flight (a Retry, a refetch): show it on the Retry button. */
    fetching: query.isFetching,
    refetch: () => void query.refetch(),
    signedIn: query.data?.signedIn ?? false,
    account: query.data?.account ?? null,
  };
}

/** The account if there is one, or null. Never redirects; for pages open to everyone (/prices). */
export function useOptionalAccount(): AccountView | null {
  return useAccount().account;
}

/**
 * The role from the account already in the cache, without fetching. For
 * error pages and dead ends that only need "where is home".
 */
export function useCachedRole(): Role | null {
  const queryClient = useQueryClient();
  return queryClient.getQueryData<AccountState>(ACCOUNT_KEY)?.account?.role ?? null;
}

/**
 * Why signing in or up did not work, as a code a page can word in the
 * person's language, plus a plain English message. Developer detail goes to
 * the console only: no message names a provider, a README or a status code.
 */
export type AuthErrorCode =
  | 'MISMATCH'
  | 'ALREADY_REGISTERED'
  | 'NOT_INVITED'
  | 'RATE_LIMITED'
  | 'SIGNUP_OFF'
  | 'UNAVAILABLE'
  | 'WEAK_PASSWORD'
  | 'INVALID_PHONE'
  | 'UNKNOWN';

const AUTH_MESSAGES: Record<AuthErrorCode, string> = {
  MISMATCH: 'That phone number and password do not match.',
  ALREADY_REGISTERED: 'This phone number already has an account. Sign in instead.',
  NOT_INVITED: 'This number is not on the pilot list yet.',
  RATE_LIMITED: 'Too many tries. Wait a minute, then try again.',
  SIGNUP_OFF: 'New accounts are not open on this copy of F2M yet.',
  UNAVAILABLE: 'Signing in is not working right now. Try again in a minute.',
  WEAK_PASSWORD: 'Use a password of at least 6 characters.',
  INVALID_PHONE: 'Enter a Ghana phone number, like 024 123 4567.',
  UNKNOWN: 'Something went wrong. Check your connection and try again.',
};

export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string = AUTH_MESSAGES[code],
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

/** Map the sign-in provider's own messages to a code. */
function authCode(message: string, status?: number): AuthErrorCode {
  if (/invalid login credentials/i.test(message)) return 'MISMATCH';
  if (/already registered|already exists/i.test(message)) return 'ALREADY_REGISTERED';
  if (/signups? not allowed|not invited|not allowed for this/i.test(message)) return 'NOT_INVITED';
  if (/phone signups are disabled|signups are disabled|provider is disabled/i.test(message)) return 'SIGNUP_OFF';
  if (status === 429 || /rate limit|too many/i.test(message)) return 'RATE_LIMITED';
  if (/password should be at least|weak password/i.test(message)) return 'WEAK_PASSWORD';
  if (/fetch|network|timeout/i.test(message) || (status !== undefined && status >= 500)) return 'UNAVAILABLE';
  return 'UNKNOWN';
}

function authFailure(error: { message: string; status?: number }): AuthError {
  console.warn('[auth]', error.status ?? '', error.message);
  return new AuthError(authCode(error.message, error.status));
}

async function client() {
  try {
    return await requireSupabase();
  } catch (err) {
    console.warn('[auth]', err instanceof Error ? err.message : err);
    throw new AuthError('UNAVAILABLE');
  }
}

export async function signIn(phone: string, password: string): Promise<void> {
  const supabase = await client();
  let error: { message: string; status?: number } | null;
  try {
    ({ error } = await supabase.auth.signInWithPassword({ phone: toE164(phone), password }));
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw authFailure({ message: err instanceof Error ? err.message : String(err) });
  }
  if (error) throw authFailure(error);
}

export async function signUp(phone: string, password: string): Promise<void> {
  const supabase = await client();
  let result: Awaited<ReturnType<typeof supabase.auth.signUp>>;
  try {
    result = await supabase.auth.signUp({ phone: toE164(phone), password });
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw authFailure({ message: err instanceof Error ? err.message : String(err) });
  }
  if (result.error) throw authFailure(result.error);
  if (!result.data.session) {
    // The provider is waiting for an SMS code: phone confirmation is still switched on.
    console.warn('[auth] sign-up needs an SMS confirmation code; turn phone confirmation off (see supabase/README.md).');
    throw new AuthError('SIGNUP_OFF');
  }
}

const beforeSignOut = new Set<() => Promise<unknown>>();

/** Work that needs the login still in place, such as asking the server to forget a position. */
export function onBeforeSignOut(task: () => Promise<unknown>): void {
  beforeSignOut.add(task);
}

export async function signOut(): Promise<void> {
  if (!hasStoredSession()) return;
  // A task that fails (no signal) must not keep the person signed in.
  await Promise.allSettled([...beforeSignOut].map((task) => task()));
  if (simSession()) return keepSimSession(null);
  if (guestSession()) {
    keepGuestSession(null);
    // A guest never touched Supabase, unless a real login was saved here before: that one stays put.
    return;
  }
  await (await getSupabase())?.auth.signOut();
}
