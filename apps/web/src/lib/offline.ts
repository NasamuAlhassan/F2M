import { onlineManager, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { ApiError } from '../api';
import { onBeforeSignOut } from './session';
import { storedUserId } from './supabase';

/*
 * What a driver or an inspector needs on the road with no signal: who they are,
 * their jobs, and the sale behind the job in hand. A copy is kept on the phone,
 * shown at the next start and refreshed as soon as the network answers. It is
 * wiped on sign-out. Nothing of a buyer's or a farmer's screens is kept.
 */
const STORE = 'f2m.saved.v1';
const MAX_AGE_MS = 3 * 24 * 60 * 60_000;

interface Entry {
  key: unknown[];
  data: unknown;
  at: number;
  /** Whose login it was; another login never sees it. */
  owner: string | null;
}

type Saved = Record<string, Entry>;

function worthKeeping([a, b, ...rest]: QueryKey, data: unknown): boolean {
  const d = data as { signedIn?: boolean; viewer?: string; account?: { role: string } | null } | undefined;
  // A driver, or a login with no profile (an inspector).
  if (a === 'account') return d?.signedIn === true && (!d.account || d.account.role === 'driver');
  if (a === 'driver-jobs' || a === 'registries') return true;
  if (a === 'deal') return typeof b === 'string' && rest.length === 0 && d?.viewer === 'driver';
  return a === 'inspector' && (b === 'me' || b === 'jobs');
}

function read(): Saved {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Saved;
    const owner = storedUserId();
    return Object.fromEntries(Object.entries(all).filter(([, e]) => owner !== null && e.owner === owner && Date.now() - e.at < MAX_AGE_MS));
  } catch {
    return {};
  }
}

function write(saved: Saved) {
  try {
    localStorage.setItem(STORE, JSON.stringify(saved));
  } catch {
    // A full or private-mode phone: the app works, it just will not remember.
  }
}

let seenAt: number | null = null;

/** When the screens last had something fresh from F2M, if that is known. */
export const lastSeenAt = (): number | null => seenAt;

const accountId = (entry: Entry | undefined) => (entry?.data as { account?: { id: string } | null } | undefined)?.account?.id ?? null;

export function keepScreens(queryClient: QueryClient): void {
  for (const key of ['account', 'driver-jobs', 'deal', 'inspector', 'registries']) {
    queryClient.setQueryDefaults([key], { gcTime: 24 * 60 * 60_000 });
  }

  let saved = read();
  for (const entry of Object.values(saved)) {
    // Dated long ago, so it is fetched again the moment a screen asks for it.
    queryClient.setQueryData(entry.key, entry.data, { updatedAt: 1 });
    seenAt = Math.max(seenAt ?? 0, entry.at);
  }
  // Only with the account in hand: without it, a paused account check would sit on a loading screen for ever.
  if (Object.values(saved).some((e) => e.key[0] === 'account') && !navigator.onLine) onlineManager.setOnline(false);

  const forget = () => {
    saved = {};
    write(saved);
  };
  onBeforeSignOut(async () => {
    forget();
    // Half-typed inspection reports go with the person who typed them.
    Object.keys(localStorage)
      .filter((k) => k.startsWith('f2m.inspect.'))
      .forEach((k) => localStorage.removeItem(k));
  });

  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { queryKey, queryHash, state } = event.query;
    if (event.action.type === 'error') {
      // No longer theirs (a job taken back, an inspector switched off): drop the copy.
      const err = state.error;
      if (saved[queryHash] && err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        delete saved[queryHash];
        write(saved);
      }
      return;
    }
    if (event.action.type !== 'success') return;
    if (!event.action.manual) seenAt = Date.now();
    if (queryKey[0] === 'account') {
      const next = { key: [...queryKey], data: state.data, at: Date.now(), owner: storedUserId() };
      // Signed out, or somebody else signed in: the last person's jobs go.
      if ((state.data as { signedIn?: boolean }).signedIn === false) return forget();
      if (saved[queryHash] && accountId(saved[queryHash]) !== accountId(next)) forget();
    }
    if (!worthKeeping(queryKey, state.data)) return;
    saved[queryHash] = { key: [...queryKey], data: state.data, at: Date.now(), owner: storedUserId() };
    write(saved);
  });
}

/** Registers the app-shell worker and hands it the files this visit already loaded. */
export function registerShell(): void {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/sw.js')
      .then(async () => {
        const { active } = await navigator.serviceWorker.ready;
        const hand = () => active?.postMessage({ type: 'keep', urls: performance.getEntriesByType('resource').map((e) => e.name) });
        hand();
        // Again once the pages this role uses have been fetched in the background.
        window.setTimeout(hand, 15_000);
      })
      .catch(() => undefined);
  });
}
