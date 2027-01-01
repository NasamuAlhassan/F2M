import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ghs } from '../api';
import { AppIcon, Glyph } from '../components/engrave';
import { usePublicConfig } from '../components/publicConfig';
import { ConfirmSheet } from '../components/Sheets';
import { SkipLink } from '../components/SkipLink';
import { btnLargeCls, btnTintedCls, ErrorStamp, inputCls, pillCls, Skeleton, StateBadge, toast } from '../components/ui';
import { useScrolled } from '../lib/useScrolled';
import { NotFoundPage } from './NotFound';

/**
 * The presenter's controls for a live demo (docs/DEMO.md): wake the model hosts and see their
 * lights, run the sweep, skip one order ahead, give the simulated inspector's grade on an order
 * that waits for one (a disputed grade), start the scene again. For the one person on
 * stage, so plain English like the reviewer's desk, and as few words as will do.
 *
 * Demo mode only: anywhere else it is a page that does not exist. The key is asked once and
 * kept for this tab alone (sessionStorage), and the server checks it on every call.
 */

const KEY_STORE = 'f2m.presenterKey';
const POLL_MS = 5_000;

type Light = 'ok' | 'slow' | 'down' | 'off';
interface WarmupLight {
  name: string;
  light: Light;
  ms: number;
  detail: string;
}
export interface OpenOrder {
  id: string;
  state: string;
  crop: string;
  quantityKg: number;
  amount: number;
  farmer: string;
  buyer: string;
  clock: { kind: string; at: number } | null;
  /** An inspector was asked for and has not reported (absent from an older server). */
  inspection?: boolean;
  createdAt: number;
}

/** The grades the simulated inspector can give: the presenter chooses, as a person would. */
const INSPECTOR_BANDS = ['A', 'B', 'C', 'REJECT'] as const;
type InspectorBand = (typeof INSPECTOR_BANDS)[number];

export class PanelError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function readKey(): string {
  try {
    return sessionStorage.getItem(KEY_STORE) ?? '';
  } catch {
    return '';
  }
}
export function keepKey(key: string | null): void {
  try {
    if (key) sessionStorage.setItem(KEY_STORE, key);
    else sessionStorage.removeItem(KEY_STORE);
  } catch {
    // Storage blocked (a private window): the key lives until the page is closed.
  }
}

/** A presenter call. Not the shared api(): a 401 here is a wrong key, never a lost login. */
export async function call<T>(key: string, path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { 'x-presenter-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(method === 'GET' ? 15_000 : 60_000),
    });
  } catch {
    throw new PanelError('No answer from the server', 0, 'NETWORK');
  }
  const answer = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
  if (!res.ok) throw new PanelError(answer?.error?.message ?? `The server answered ${res.status}`, res.status, answer?.error?.code);
  return answer as T;
}

const LIGHT: Record<Light, { dot: string; word: string }> = {
  ok: { dot: 'bg-[var(--tint-strong)]', word: 'Ready' },
  slow: { dot: 'bg-[var(--accent)]', word: 'Slow' },
  down: { dot: 'bg-[var(--red-fill)]', word: 'Down' },
  off: { dot: 'bg-[var(--border-control)]', word: 'Off (stand-in)' },
};
const HOST_WORDS: Record<string, string> = { 'language space': 'Voice & languages', 'ai assist': 'AI assist', 'photo grading': 'Photo grading' };

/** "A", "B", "C", "Reject": the grade as the panel says it. */
const bandWord = (band: InspectorBand): string => (band === 'REJECT' ? 'Reject' : band);

/** "23 h", "12 min", "now". */
function timeLeft(at: number, now: number): string {
  const ms = at - now;
  if (ms <= 0) return 'now';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}

export function DemoPanelPage() {
  const config = usePublicConfig();
  const scrolled = useScrolled();
  const [key, setKey] = useState(readKey);
  useEffect(() => {
    document.title = 'Presenter · Farm to Market';
  }, []);
  if (config && !config.demo) return <NotFoundPage />;
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      <SkipLink />
      <header className={`vt-header bar-material bar-clear sticky top-0 z-20 pt-[env(safe-area-inset-top)] ${scrolled ? 'is-scrolled' : ''}`}>
        <div className="mx-auto flex h-12 max-w-[980px] items-center gap-3 px-gutter lg:h-[52px]">
          <Link to="/" className="flex min-h-11 items-center gap-2 rounded-full pr-1 transition-opacity active:opacity-50" aria-label="Farm to Market, home">
            <AppIcon size={28} />
            <span className="whitespace-nowrap text-headline text-[var(--label)]">Presenter</span>
          </Link>
          {key && (
            <button
              type="button"
              className={`${pillCls} ml-auto shrink-0 px-4`}
              onClick={() => {
                keepKey(null);
                setKey('');
              }}
            >
              <Glyph name="lock" className="h-[1.1em] w-[1.1em]" /> Lock
            </button>
          )}
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[980px] flex-1 px-gutter pb-12 pt-3 outline-none">
        {!config ? (
          <Skeleton lines={4} label="Loading" />
        ) : key ? (
          <Controls
            presenterKey={key}
            onWrongKey={() => {
              keepKey(null);
              setKey('');
              toast('That key was not accepted', 'error');
            }}
          />
        ) : (
          <KeyForm
            onKey={(k) => {
              keepKey(k);
              setKey(k);
            }}
          />
        )}
      </main>
    </div>
  );
}

export function KeyForm({ onKey }: { onKey: (key: string) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const k = value.trim();
    if (!k) return;
    setBusy(true);
    setError(null);
    try {
      await call(k, '/api/demo/orders');
      onKey(k);
    } catch (err) {
      const code = err instanceof PanelError ? err.code : undefined;
      setError(code === 'PRESENTER_KEY_UNSET' ? 'No presenter key is set on the server (DEMO_PRESENTER_KEY).' : code === 'PRESENTER_ONLY' ? 'Wrong key.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="mx-auto mt-10 flex max-w-sm flex-col gap-4">
      <div className="flex items-center gap-3">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--tint-wash)] text-[var(--tint-strong)]">
          <Glyph name="lock" className="h-6 w-6" />
        </span>
        <h1 className="text-title2 text-[var(--label)]">Presenter key</h1>
      </div>
      <input
        type="password"
        autoComplete="current-password"
        autoFocus
        aria-label="Presenter key"
        className={inputCls}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {error && <ErrorStamp message={error} />}
      <button type="submit" className={btnLargeCls} disabled={busy || !value.trim()}>
        {busy ? 'Checking…' : 'Open'}
      </button>
    </form>
  );
}

function Controls({ presenterKey, onWrongKey }: { presenterKey: string; onWrongKey: () => void }) {
  const qc = useQueryClient();
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmReject, setConfirmReject] = useState<string | null>(null);
  const guard = (err: unknown) => {
    if (err instanceof PanelError && (err.status === 401 || err.status === 403)) onWrongKey();
  };
  const orders = useQuery({
    queryKey: ['demo', 'orders', presenterKey],
    queryFn: () => call<{ orders: OpenOrder[] }>(presenterKey, '/api/demo/orders'),
    refetchInterval: POLL_MS,
    retry: false,
  });
  useEffect(() => {
    if (orders.error) guard(orders.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per new error
  }, [orders.error]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['demo', 'orders'] });

  const warmup = useMutation({
    mutationFn: () => call<{ at: number; lights: WarmupLight[] }>(presenterKey, '/api/demo/warmup', 'POST'),
    onError: guard,
  });
  const sweep = useMutation({
    mutationFn: () => call<{ ran: boolean }>(presenterKey, '/api/demo/sweep', 'POST'),
    onSuccess: (r) => {
      toast(r.ran ? 'Sweep done' : 'A sweep was already running', r.ran ? 'success' : 'info');
      refresh();
    },
    onError: (err) => {
      guard(err);
      toast((err as Error).message, 'error');
    },
  });
  const reset = useMutation({
    mutationFn: () => call<{ removed: Record<string, number> }>(presenterKey, '/api/demo/reset', 'POST'),
    onSuccess: () => {
      setConfirmReset(false);
      toast('Scene reset');
      void qc.invalidateQueries();
    },
    onError: guard,
  });
  const skip = useMutation({
    mutationFn: (id: string) => call<{ moved: string[]; state: string | null; tick: { ran: boolean } }>(presenterKey, `/api/demo/orders/${id}/skip`, 'POST'),
    onSuccess: (r) => {
      toast(r.moved.length ? `Skipped: ${r.moved.join(', ')}` : 'Nothing to skip: waiting for a person', r.moved.length ? 'success' : 'info');
      refresh();
    },
    onError: (err) => {
      guard(err);
      toast((err as Error).message, 'error');
    },
  });

  // The simulated inspector's report: it grades a disputed order exactly as a real inspector's would.
  const inspect = useMutation({
    mutationFn: (v: { id: string; gradeBand: InspectorBand }) =>
      call<{ state: string; appliedAsGrade: boolean }>(presenterKey, `/api/demo/orders/${v.id}/inspect`, 'POST', { gradeBand: v.gradeBand }),
    onSuccess: (r, v) => {
      setConfirmReject(null);
      toast(r.appliedAsGrade ? `Inspector graded it ${bandWord(v.gradeBand)}` : 'Inspector reported: kept as evidence', 'success');
      refresh();
    },
    onError: (err) => {
      guard(err);
      toast((err as Error).message, 'error');
    },
  });

  // Wake the hosts once when the panel opens.
  useEffect(() => {
    warmup.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on open
  }, []);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="lights">
        <h2 id="lights" className="mb-2 text-title3 text-[var(--label)]">
          AI hosts
        </h2>
        <ul className="grid gap-3 sm:grid-cols-3">
          {(warmup.data?.lights ?? [{ name: 'language space' }, { name: 'ai assist' }, { name: 'photo grading' }]).map((l) => {
            const light = 'light' in l ? LIGHT[l.light] : null;
            return (
              <li key={l.name} className="certificate flex items-center gap-3 p-4" title={'detail' in l ? l.detail : undefined}>
                <span aria-hidden className={`inline-block h-4 w-4 shrink-0 rounded-full ${light ? light.dot : 'skeleton bg-[var(--fill-strong)]'}`} />
                <span className="min-w-0">
                  <span className="block text-headline text-[var(--label)]">{HOST_WORDS[l.name] ?? l.name}</span>
                  <span className="block text-footnote text-[var(--label-secondary)]">
                    {warmup.isPending ? 'Checking…' : light && 'ms' in l ? `${light.word} · ${(l.ms / 1000).toFixed(1)} s` : '—'}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
        {warmup.error ? <ErrorStamp className="mt-3" message={(warmup.error as Error).message} /> : null}
      </section>

      <section aria-label="Controls" className="grid gap-3 sm:grid-cols-3">
        <button type="button" className={btnLargeCls} disabled={warmup.isPending} onClick={() => warmup.mutate()}>
          <Glyph name="speak" className="h-5 w-5" /> {warmup.isPending ? 'Waking…' : 'Warm up'}
        </button>
        <button type="button" className={btnLargeCls} disabled={sweep.isPending} onClick={() => sweep.mutate()}>
          <Glyph name="clock" className="h-5 w-5" /> {sweep.isPending ? 'Running…' : 'Run sweep now'}
        </button>
        <button
          type="button"
          className={`${btnLargeCls} bg-[var(--red-fill)]! not-disabled:hover:bg-[var(--red-pressed)]!`}
          onClick={() => setConfirmReset(true)}
        >
          <Glyph name="return" className="h-5 w-5" /> Reset scene
        </button>
      </section>

      <section aria-labelledby="orders">
        <div className="mb-2 flex items-end justify-between gap-3">
          <h2 id="orders" className="text-title3 text-[var(--label)]">
            Open orders
          </h2>
          {orders.data && <span className="text-footnote text-[var(--label-secondary)]">{orders.data.orders.length}</span>}
        </div>
        {orders.isPending ? (
          <Skeleton lines={3} label="Loading orders" />
        ) : orders.error ? (
          <ErrorStamp message={(orders.error as Error).message} />
        ) : orders.data.orders.length === 0 ? (
          <p className="certificate p-5 text-center text-body text-[var(--label-secondary)]">No open orders</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {orders.data.orders.map((o) => (
              <li key={o.id} className="certificate flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="text-headline text-[var(--label)]">
                    {o.crop} · {Math.round(o.quantityKg).toLocaleString('en-GH')} kg · <span className="serial">{ghs(o.amount)}</span>
                  </p>
                  <p className="truncate text-footnote text-[var(--label-secondary)]">
                    {o.farmer} → {o.buyer}
                  </p>
                </div>
                <StateBadge state={o.state} />
                <span className="flex min-w-[9rem] items-center gap-1.5 text-footnote text-[var(--label-secondary-strong)]">
                  {o.clock ? (
                    <>
                      <Glyph name="clock" className="h-4 w-4 shrink-0" /> {o.clock.kind} · {timeLeft(o.clock.at, now)}
                    </>
                  ) : o.inspection ? (
                    'Waiting for the inspector'
                  ) : (
                    'Waiting for a person'
                  )}
                </span>
                {o.inspection && (
                  <span role="group" aria-label="Simulated inspector's grade" className="flex items-center gap-1.5">
                    <Glyph name="scale" className="h-4 w-4 shrink-0 text-[var(--label-secondary)]" />
                    {INSPECTOR_BANDS.map((band) => (
                      <button
                        key={band}
                        type="button"
                        className={btnTintedCls}
                        aria-label={`Inspector grades it ${bandWord(band)}`}
                        disabled={inspect.isPending && inspect.variables?.id === o.id}
                        onClick={() => (band === 'REJECT' ? setConfirmReject(o.id) : inspect.mutate({ id: o.id, gradeBand: band }))}
                      >
                        {bandWord(band)}
                      </button>
                    ))}
                  </span>
                )}
                <button
                  type="button"
                  className={`${btnTintedCls} inline-flex items-center gap-1.5`}
                  disabled={!o.clock || (skip.isPending && skip.variables === o.id)}
                  onClick={() => skip.mutate(o.id)}
                >
                  {skip.isPending && skip.variables === o.id ? 'Skipping…' : 'Skip ahead'}
                  <Glyph name="chevronRight" strokeWidth={2} className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {confirmReset && (
        <ConfirmSheet
          title="Reset the scene?"
          body="Every made-up person, listing, order, payment and message goes, then the demo starts fresh. Crops, regions and published prices stay."
          confirm="Reset scene"
          tone="danger"
          busy={reset.isPending}
          error={reset.error ? (reset.error as Error).message : null}
          onConfirm={() => reset.mutate()}
          onClose={() => setConfirmReset(false)}
        />
      )}
      {confirmReject && (
        <ConfirmSheet
          title="Inspector rejects it?"
          body="The sale ends. The buyer gets back what is still held, and the farmer keeps any advance already sent."
          confirm="Reject"
          tone="danger"
          busy={inspect.isPending}
          error={inspect.error ? (inspect.error as Error).message : null}
          onConfirm={() => inspect.mutate({ id: confirmReject, gradeBand: 'REJECT' })}
          onClose={() => setConfirmReject(null)}
        />
      )}
    </div>
  );
}
