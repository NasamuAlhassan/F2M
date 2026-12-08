import { useSyncExternalStore } from 'react';
import { api, ApiError, AUTH_LOST_EVENT } from '../api';
import { onBeforeSignOut } from './session';
import { storedUserId } from './supabase';

/*
 * The driver's "share my location". It lives outside the screens so that moving
 * around F2M does not silently end it. While it is on, the phone remembers
 * which job it is for, so a reload mid-trip carries on; switching it off
 * forgets. Each send is a fresh position read.
 */

export type ShareProblem = 'unsupported' | 'denied' | 'nosignal' | 'unsent' | 'ended';

export interface ShareState {
  on: boolean;
  /** The job being shared, or the one the last problem was about. */
  jobId: string | null;
  sentAt: number | null;
  problem: ShareProblem | null;
}

export const SEND_EVERY_MS = 30_000;

const OFF: ShareState = { on: false, jobId: null, sentAt: null, problem: null };
let state: ShareState = OFF;
// Bumped on every start and stop, so late answers from an earlier run are ignored.
let run = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let sending: Promise<unknown> = Promise.resolve();
// True until a send lands after the driver themselves switched it on. The server
// then knows a fresh choice from an old tab still sending after "off".
let chosen = false;
const listeners = new Set<() => void>();

function set(next: ShareState) {
  state = next;
  listeners.forEach((l) => l());
}

const path = (jobId: string) => `/api/jobs/${jobId}/location`;

// Per login: two drivers on one phone (or two simulation tabs) never carry on each other's trip.
const kept = () => `f2m.sharing.${storedUserId() ?? ''}`;
// The key this page last wrote: still right after the login has gone.
let written: string | null = null;
function remember(jobId: string | null) {
  try {
    if (jobId) localStorage.setItem((written = kept()), jobId);
    else localStorage.removeItem(written ?? kept());
  } catch {
    // No storage: sharing then ends with the page.
  }
}

/** The server refused for good: the job is finished, given back or not theirs. */
const refused = (err: unknown) => err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;

function halt() {
  run += 1;
  clearTimeout(timer);
}

function tick(mine: number, jobId: string) {
  const again = () => {
    timer = setTimeout(() => tick(mine, jobId), SEND_EVERY_MS);
  };
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      if (mine !== run) return;
      const post = api(path(jobId), { method: 'POST', body: JSON.stringify({ lat: coords.latitude, lng: coords.longitude, ...(chosen && { start: true }) }) });
      sending = post.catch(() => undefined);
      post.then(
        () => {
          if (mine !== run) return;
          chosen = false;
          set({ on: true, jobId, sentAt: Date.now(), problem: null });
          again();
        },
        (err) => {
          if (mine !== run) return;
          if (refused(err)) {
            halt();
            remember(null);
            set({ on: false, jobId, sentAt: null, problem: 'ended' });
          } else {
            set({ ...state, problem: 'unsent' });
            again();
          }
        },
      );
    },
    (err) => {
      if (mine !== run) return;
      if (err.code === err.PERMISSION_DENIED) void stopSharing('denied').catch(() => undefined);
      else {
        set({ ...state, problem: 'nosignal' });
        again();
      }
    },
    { enableHighAccuracy: true, maximumAge: 15_000, timeout: 20_000 },
  );
}

export function startSharing(jobId: string, { resumed = false } = {}) {
  if (state.on && state.jobId === jobId) return;
  if (state.on) void stopSharing().catch(() => undefined);
  halt();
  if (!('geolocation' in navigator)) return set({ on: false, jobId, sentAt: null, problem: 'unsupported' });
  chosen = !resumed;
  set({ on: true, jobId, sentAt: null, problem: null });
  remember(jobId);
  tick(run, jobId);
}

/** After a reload: carry on with the trip this person was sharing. */
export function resumeSharing() {
  if (state.on) return;
  let jobId: string | null = null;
  try {
    jobId = localStorage.getItem(kept());
  } catch {
    return;
  }
  if (!jobId) return;
  written = kept();
  startSharing(jobId, { resumed: true });
}

/** The trip is over: stop quietly. The server forgets the position itself. */
export function finishSharing(jobId: string) {
  if (state.jobId !== jobId) return;
  halt();
  remember(null);
  set(OFF);
}

/** Turns it off and asks the server to forget the position. Rejects when that request fails. */
export async function stopSharing(problem: ShareProblem | null = null): Promise<void> {
  const { jobId, on } = state;
  halt();
  remember(null);
  set({ on: false, jobId, sentAt: null, problem });
  if (!on || !jobId) return;
  // A send still on its way must land first, or it would put the position back.
  await sending;
  await api(path(jobId), { method: 'DELETE' });
}

onBeforeSignOut(() => stopSharing());
window.addEventListener(AUTH_LOST_EVENT, () => {
  halt();
  // Forgotten too: it must not start again by itself at the next sign-in.
  remember(null);
  set(OFF);
});
// Switched off in another tab (or the installed app): off here too.
window.addEventListener('storage', (e) => {
  if (!state.on || e.key !== written || e.newValue === state.jobId) return;
  halt();
  set(OFF);
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useLocationShare = (): ShareState => useSyncExternalStore(subscribe, () => state);
