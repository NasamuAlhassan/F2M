import { useSyncExternalStore } from 'react';
import { api, ApiError, AUTH_LOST_EVENT } from '../api';
import { onBeforeSignOut } from './session';

/*
 * The driver's "share my location". It lives outside the screens so that moving
 * around F2M does not silently end it, and it ends when the app is closed or
 * reloaded: nothing about it is remembered. Each send is a fresh position read.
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
const listeners = new Set<() => void>();

function set(next: ShareState) {
  state = next;
  listeners.forEach((l) => l());
}

const path = (jobId: string) => `/api/jobs/${jobId}/location`;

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
      const post = api(path(jobId), { method: 'POST', body: JSON.stringify({ lat: coords.latitude, lng: coords.longitude }) });
      sending = post.catch(() => undefined);
      post.then(
        () => {
          if (mine !== run) return;
          set({ on: true, jobId, sentAt: Date.now(), problem: null });
          again();
        },
        (err) => {
          if (mine !== run) return;
          if (refused(err)) {
            halt();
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

export function startSharing(jobId: string) {
  if (state.on && state.jobId === jobId) return;
  if (state.on) void stopSharing().catch(() => undefined);
  halt();
  if (!('geolocation' in navigator)) return set({ on: false, jobId, sentAt: null, problem: 'unsupported' });
  set({ on: true, jobId, sentAt: null, problem: null });
  tick(run, jobId);
}

/** Turns it off and asks the server to forget the position. Rejects when that request fails. */
export async function stopSharing(problem: ShareProblem | null = null): Promise<void> {
  const { jobId, on } = state;
  halt();
  set({ on: false, jobId, sentAt: null, problem });
  if (!on || !jobId) return;
  // A send still on its way must land first, or it would put the position back.
  await sending;
  await api(path(jobId), { method: 'DELETE' });
}

onBeforeSignOut(() => stopSharing());
window.addEventListener(AUTH_LOST_EVENT, () => {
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
