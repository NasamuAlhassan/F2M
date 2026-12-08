import { finishSharing, startSharing } from './locationShare';
import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api, ApiError } from '../api';
import { currentJobKinds, DRIVER_PATH, type DealEventKind, type DealView, type DriverStep } from './deal';
import { drain, type Outcome, type Pending } from './outboxCore';
import { onBeforeSignOut } from './session';
import { onAuthChange, storedUserId } from './supabase';

export type { Pending } from './outboxCore';

/*
 * A driver's "at the farm", "set off" and "arrived" with no signal, kept on the
 * phone and sent when it returns. Nothing that pays anyone is ever queued, so
 * "Goods loaded" (it releases the farmer's advance), an inspector's report (it
 * can set the grade that pays), accepting a job and every buyer action need a
 * signal.
 */
const STORE = 'f2m.outbox.v1';
const TRY_EVERY_MS = 30_000;
const SIGN_OUT_WAIT_MS = 5_000;

const read = (): Pending[] => {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '[]') as Pending[];
  } catch {
    return [];
  }
};

// Everything on this phone, whoever's login made it; screens only see their own.
let items: Pending[] = typeof localStorage === 'undefined' ? [] : read();
const listeners = new Set<() => void>();
let queryClient: QueryClient | null = null;

const mine = (): Pending[] => {
  const owner = storedUserId() ?? '';
  return items.filter((p) => p.owner === owner);
};

let view: Pending[] = [];
let viewOf: { items: Pending[]; owner: string } | null = null;
/** The same array until something changes, as React needs. */
function snapshot(): Pending[] {
  const owner = storedUserId() ?? '';
  if (viewOf?.items !== items || viewOf.owner !== owner) {
    viewOf = { items, owner };
    view = mine();
  }
  return view;
}

const emit = () => listeners.forEach((l) => l());

function save(next: Pending[]) {
  items = next;
  try {
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch {
    // Full or private-mode phone: it stays for as long as the app is open.
  }
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const stopAuth = onAuthChange(emit);
  return () => {
    listeners.delete(listener);
    stopAuth();
  };
};

export const useOutbox = (): Pending[] => useSyncExternalStore(subscribe, snapshot);

export const dismissPending = (id: string) => save(items.filter((p) => p.id !== id));

function enqueue(item: Omit<Pending, 'id' | 'owner' | 'at'>): void {
  const owner = storedUserId() ?? '';
  save([
    ...items.filter((p) => !(p.path === item.path && p.owner === owner)),
    { ...item, owner, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, at: Date.now() },
  ]);
}

/** No answer at all: the phone has no signal, or it gave up waiting. */
export const noSignal = (err: unknown): boolean => err instanceof ApiError && err.status === 0;

const tryLater = (status: number) => status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;

/**
 * An answer lost on a weak signal looks the same as a request that never
 * arrived, so look first: a step already on the sale is not sent twice (it
 * texts the farmer) and not reported as refused.
 */
async function send(item: Pending): Promise<Outcome> {
  try {
    const sale = await api<DealView>(`/api/deals/${item.ref}`);
    if (!currentJobKinds(sale.timeline).includes(item.step!)) await api(item.path, { method: 'POST' });
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    return tryLater(status) ? { later: true } : { refused: (err as Error).message };
  }
  // The screens catch up before the item leaves, so an old button does not flash back.
  await Promise.all([['deal', item.ref], ['driver-jobs']].map((queryKey) => queryClient?.invalidateQueries({ queryKey })));
  return { sent: true };
}

let flushing: Promise<void> | null = null;

export function flushOutbox(): Promise<void> {
  flushing ??= (async () => {
    const batch = mine();
    if (batch.length === 0) return;
    const left = await drain(batch, send);
    // Anything added while sending stays, and anything dismissed meanwhile stays gone.
    const tried = new Set(batch.map((p) => p.id));
    const still = new Set(items.map((p) => p.id));
    save([...left.filter((p) => still.has(p.id)), ...items.filter((p) => !tried.has(p.id))]);
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

export function startOutbox(client: QueryClient): void {
  queryClient = client;
  const go = () => void flushOutbox();
  window.addEventListener('online', go);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') go();
  });
  window.setInterval(go, TRY_EVERY_MS);
  go();
}

// One last try while the login is still there. What cannot go stays on the
// phone under that login, and is sent when the same person signs in again.
onBeforeSignOut(() => Promise.race([flushOutbox(), new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS))]));

/** "Goods loaded" with no signal: it pays the farmer, so it is not saved for later. */
export class NeedsSignal extends Error {}

export async function sendDriverStep(jobId: string, contractId: string, step: DriverStep): Promise<'sent' | 'queued'> {
  const outcome = await deliver(jobId, contractId, step);
  // The trip is shared from loading to arrival; the driver can switch it off in between.
  if (step === 'loaded') startSharing(jobId);
  else if (step === 'arrived') finishSharing(jobId);
  return outcome;
}

async function deliver(jobId: string, contractId: string, step: DriverStep): Promise<'sent' | 'queued'> {
  const path = `/api/jobs/${jobId}/${DRIVER_PATH[step]}`;
  const later = () => {
    if (step === 'loaded') throw new NeedsSignal();
    enqueue({ ref: contractId, step, path });
    return 'queued' as const;
  };
  // Earlier steps go first; while any is still waiting, this one waits behind it.
  await flushOutbox();
  if (mine().some((p) => p.ref === contractId && !p.refused)) return later();
  try {
    await api(path, { method: 'POST' });
    // A fresh go at a step the server once refused clears that note.
    const cleared = new Set(mine().filter((p) => p.ref === contractId).map((p) => p.id));
    if (cleared.size > 0) save(items.filter((p) => !cleared.has(p.id)));
    return 'sent';
  } catch (err) {
    if (noSignal(err)) return later();
    throw err;
  }
}

/** The sale as the driver left it, counting the steps still waiting to be sent. */
export function withPending(view: DealView, pending: Pending[]): DealView {
  const waiting = pending.filter((p) => p.ref === view.deal.id && !p.refused);
  if (waiting.length === 0) return view;
  return {
    ...view,
    timeline: [
      ...view.timeline,
      ...waiting.map((p) => ({ id: `queued-${p.id}`, at: p.at, kind: p.step as DealEventKind, actor: 'driver' as const, channel: 'web' as const, data: {} })),
    ],
  };
}
