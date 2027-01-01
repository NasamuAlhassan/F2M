import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { api, ApiError, ghs, type OfferThread } from '../api';
import { AppIcon, Glyph } from '../components/engrave';
import { usePublicConfig } from '../components/publicConfig';
import { ThemeToggle } from '../components/ThemeSwitch';
import { pillCls, Skeleton, StateBadge, toast } from '../components/ui';
import { useT, type Translate } from '../lib/i18n';
import { STAGE_POLL_MS, STAGE_STEPS, stageOrdersQuery, stageSim, stepFrom, type StageStep } from '../lib/stage';
import { hasStoredSession } from '../lib/supabase';
import { useThemeChoice, type ThemeChoice } from '../lib/theme';
import { call, keepKey, KeyForm, PanelError, readKey, type OpenOrder } from './DemoPanel';
import { NotFoundPage } from './NotFound';

/**
 * The stage view (/demo/stage): one screen for a projector. On the left the farmer's Demo phone,
 * on the right the buyer's own pages (market, offer, deal), each the real page of this site in a
 * frame, drawn larger so the back of the hall can read it. Pages in these frames refresh every two
 * seconds (poll.ts), and the "Simulation" bar runs once across the top.
 *
 * Above them, the caption the presenter talks to: "1 · Farmer lists by phone" and so on. It moves on
 * by itself from what it can see (the buyer's page, the state of the newest order between the Demo
 * phone's farmer and the buyer beside it) and by hand with the arrow or page keys, or a clicker,
 * wherever the focus is.
 *
 * Demo mode and the presenter key only, like the presenter panel: anywhere else it does not exist.
 * The buyer frame shows whoever is signed in on this browser; in demo mode a signed-out frame
 * offers "Look around as a buyer".
 */

const PHONE_SRC = '/phone?as=farmer';
const BUYER_SRC = '/market';
/** The size the pages are laid out at before being drawn larger: a phone, and a small laptop. */
const PHONE_BOX = { w: 440, h: 900 };
const BUYER_WIDTH = 1000;

function caption(step: StageStep, t: Translate): string {
  switch (step) {
    case 'list':
      return t('web.stage.stepList', 'Farmer lists by phone');
    case 'find':
      return t('web.stage.stepFind', 'Buyer finds it in the market');
    case 'offer':
      return t('web.stage.stepOffer', 'Buyer makes an offer');
    case 'accept':
      return t('web.stage.stepAccept', 'Farmer accepts on the phone');
    case 'collect':
      return t('web.stage.stepCollect', 'Driver collects, farmer gets the advance');
    case 'paid':
      return t('web.stage.stepPaid', 'Delivered and paid: every step on the deal page');
  }
}

export function DemoStagePage() {
  const config = usePublicConfig();
  const [key, setKey] = useState(readKey);
  useEffect(() => {
    document.title = 'Stage · Farm to Market';
  }, []);
  if (config && !config.demo) return <NotFoundPage />;
  if (!config) {
    return (
      <div className="mx-auto max-w-sm px-gutter pt-16">
        <Skeleton lines={3} label="Loading" />
      </div>
    );
  }
  if (!key) {
    return (
      <main id="main" className="min-h-dvh bg-[var(--bg-grouped)] px-gutter">
        <KeyForm
          onKey={(k) => {
            keepKey(k);
            setKey(k);
          }}
        />
      </main>
    );
  }
  return (
    <Stage
      presenterKey={key}
      onLock={() => {
        keepKey(null);
        setKey('');
      }}
      onWrongKey={() => {
        keepKey(null);
        setKey('');
        toast('That key was not accepted', 'error');
      }}
    />
  );
}

/** Set a framed page's theme to the stage's, so light or dark is one choice for the whole screen. */
function applyTheme(frame: HTMLIFrameElement | null, theme: ThemeChoice): void {
  try {
    const html = frame?.contentDocument?.documentElement;
    if (!html) return;
    if (theme === 'auto') delete html.dataset.theme;
    else html.dataset.theme = theme;
  } catch {
    // not loaded yet
  }
}

function Stage({ presenterKey, onLock, onWrongKey }: { presenterKey: string; onLock: () => void; onWrongKey: () => void }) {
  const { t } = useT();
  const theme = useThemeChoice();
  const phoneRef = useRef<HTMLIFrameElement>(null);
  const buyerRef = useRef<HTMLIFrameElement>(null);
  const [since, setSince] = useState(() => Date.now());
  const [frames, setFrames] = useState(0);
  const [step, setStep] = useState(0);
  const seen = useRef(0);
  const [buyerPath, setBuyerPath] = useState<string | null>(null);
  const cols = usePhoneColumn();

  // Whose story this is: the farmer whose number the Demo phone holds (it notes it, lib/stage.ts),
  // and the buyer signed in on this browser, the buyer frame's person.
  const [farmerPhone, setFarmerPhone] = useState<string | null>(stageSim);
  const stageBuyer = useQuery({
    queryKey: ['demo', 'stage', 'buyer'],
    queryFn: async () => {
      if (!hasStoredSession()) return null;
      try {
        const { account } = await api<{ account: { id: string; role: string } | null }>('/api/account/me');
        return account?.role === 'buyer' ? account.id : null;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return null;
        throw err;
      }
    },
    refetchInterval: STAGE_POLL_MS * 3,
    retry: false,
  });
  const ordersPath = stageOrdersQuery(farmerPhone, stageBuyer.data ?? null);

  // The key is checked here too, and the newest order of the stage's own story, made since it opened,
  // moves the caption: never a booth visitor's order, or the demo world's. Knowing neither side yet,
  // it follows none (the plain list still checks the key).
  const orders = useQuery({
    queryKey: ['demo', 'orders', presenterKey, 'stage', ordersPath],
    queryFn: () => call<{ orders: OpenOrder[] }>(presenterKey, ordersPath ?? '/api/demo/orders'),
    refetchInterval: STAGE_POLL_MS,
    retry: false,
  });
  useEffect(() => {
    const err = orders.error;
    if (err instanceof PanelError && (err.status === 401 || err.status === 403)) onWrongKey();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per new error
  }, [orders.error]);
  const newest = ordersPath ? (orders.data?.orders.find((o) => o.createdAt >= since) ?? null) : null;

  // An offer is not an order until the farmer says yes, so the offers of whoever is signed in on
  // this browser (the buyer frame's person) show the offer step. Nobody signed in: nothing to read.
  const offers = useQuery({
    queryKey: ['demo', 'stage', 'offers'],
    queryFn: async () => {
      if (!hasStoredSession()) return [];
      try {
        return (await api<{ offers: OfferThread[] }>('/api/offers?status=open')).offers;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return [];
        throw err;
      }
    },
    refetchInterval: STAGE_POLL_MS,
    retry: false,
  });
  const offered = (offers.data ?? []).some((o) => o.current.at >= since);

  // Which page the buyer frame shows (same site, so it can be read), and the number in the Demo phone.
  useEffect(() => {
    const id = window.setInterval(() => {
      setFarmerPhone(stageSim());
      try {
        setBuyerPath(buyerRef.current?.contentWindow?.location.pathname ?? null);
      } catch {
        setBuyerPath(null);
      }
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  // What the stage can see only ever moves the caption forward; the presenter moves it either way.
  const detected = stepFrom(buyerPath, newest?.state ?? (offered ? 'OFFERED' : null));
  useEffect(() => {
    if (detected > seen.current) {
      seen.current = detected;
      setStep((s) => Math.max(s, detected));
    }
  }, [detected]);

  const last = STAGE_STEPS.length - 1;
  const move = useCallback((by: number) => setStep((s) => Math.min(last, Math.max(0, s + by))), [last]);
  const startOver = () => {
    seen.current = 0;
    setStep(0);
    setSince(Date.now());
    setFrames((n) => n + 1);
  };
  // Left and right arrows, and the page keys a presenter's clicker sends, move the caption: here,
  // and inside either frame too, where the focus is after the presenter has used a page. Never
  // while typing in a field.
  const moveRef = useRef(move);
  moveRef.current = move;
  const onKey = useCallback((e: KeyboardEvent) => {
    const el = e.target as HTMLElement | null;
    if (el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable)) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') moveRef.current(1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') moveRef.current(-1);
    else return;
    e.preventDefault();
  }, []);
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onKey]);
  const framed = (frame: HTMLIFrameElement | null) => {
    applyTheme(frame, theme);
    try {
      frame?.contentWindow?.addEventListener('keydown', onKey); // the same listener twice is one
    } catch {
      // not loaded yet
    }
  };

  useEffect(() => {
    applyTheme(phoneRef.current, theme);
    applyTheme(buyerRef.current, theme);
  }, [theme]);

  const current = STAGE_STEPS[step]!;
  return (
    <div className="flex h-[calc(100dvh-var(--demo-bar-h,0px))] flex-col overflow-hidden bg-[var(--bg-grouped)]">
      <header className="flex shrink-0 items-center gap-4 px-6 pb-3 pt-4">
        <AppIcon size={44} />
        <div className="min-w-0 flex-1" aria-live="polite">
          <p className="truncate text-[clamp(1.5rem,2.5vw,2.75rem)] font-semibold leading-tight text-[var(--label)] [font-family:var(--font-serif)]">
            <span className="serial text-[var(--tint)]">{step + 1}</span> · {caption(current, t)}
          </p>
          <ol className="mt-2 flex gap-1.5" aria-label={t('web.stage.progress', 'Step {n} of {total}', { n: step + 1, total: STAGE_STEPS.length })}>
            {STAGE_STEPS.map((s, i) => (
              <li key={s} aria-hidden className={`h-1.5 w-10 rounded-full ${i <= step ? 'bg-[var(--tint-strong)]' : 'bg-[var(--fill-strong)]'}`} />
            ))}
          </ol>
        </div>
        {newest && (
          <div className="hidden min-w-0 max-w-[28rem] shrink items-center gap-3 rounded-notice bg-[var(--bg-cell)] px-4 py-2 xl:flex">
            <span className="min-w-0">
              <span className="block truncate text-headline text-[var(--label)]">
                {newest.crop} · {Math.round(newest.quantityKg).toLocaleString('en-GH')} kg · <span className="serial">{ghs(newest.amount)}</span>
              </span>
              <span className="block truncate text-footnote text-[var(--label-secondary)]">
                {newest.farmer} → {newest.buyer}
              </span>
            </span>
            <StateBadge state={newest.state} />
          </div>
        )}
        <nav aria-label={t('web.stage.controls', 'Stage controls')} className="flex shrink-0 items-center gap-2">
          <button type="button" className={pillCls} onClick={() => move(-1)} disabled={step === 0} aria-label={t('web.stage.back', 'Previous step')}>
            <Glyph name="chevronLeft" strokeWidth={2} className="h-5 w-5" />
          </button>
          <button type="button" className={pillCls} onClick={() => move(1)} disabled={step === last} aria-label={t('web.stage.next', 'Next step')}>
            <Glyph name="chevronRight" strokeWidth={2} className="h-5 w-5" />
          </button>
          <button type="button" className={`${pillCls} px-4`} onClick={startOver}>
            <Glyph name="return" className="h-[1.1em] w-[1.1em]" /> {t('web.stage.startOver', 'Start over')}
          </button>
          <ThemeToggle />
          <button type="button" className={pillCls} onClick={onLock} aria-label="Lock">
            <Glyph name="lock" className="h-[1.1em] w-[1.1em]" />
          </button>
        </nav>
      </header>
      <main ref={cols.ref} id="main" className="grid min-h-0 flex-1 gap-6 px-6 pb-6" style={{ gridTemplateColumns: `${cols.phone}px minmax(0,1fr)` }}>
        <Pane
          key={`phone-${frames}`}
          label={t('web.stage.farmerPane', 'Farmer · basic phone')}
          icon={<Glyph name="phone" className="h-6 w-6" />}
          src={PHONE_SRC}
          box={PHONE_BOX}
          frameRef={phoneRef}
          onLoad={() => framed(phoneRef.current)}
        />
        <Pane
          key={`buyer-${frames}`}
          label={t('web.stage.buyerPane', 'Buyer · on the web')}
          icon={<Glyph name="buyer" className="h-6 w-6" />}
          src={BUYER_SRC}
          box={{ w: BUYER_WIDTH }}
          frameRef={buyerRef}
          onLoad={() => framed(buyerRef.current)}
        />
      </main>
    </div>
  );
}

/**
 * The phone's column: as wide as the phone drawn to the full height, so every spare pixel goes to
 * the buyer's pages. At most two fifths of the screen, at least a readable phone.
 */
function usePhoneColumn() {
  const ref = useRef<HTMLElement>(null);
  const [phone, setPhone] = useState(360);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const tall = el.clientHeight - 24 - 44; // less the bottom padding and the pane's title
      const fit = (tall * PHONE_BOX.w) / PHONE_BOX.h;
      setPhone(Math.round(Math.max(260, Math.min(el.clientWidth * 0.4, fit))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, phone };
}

/**
 * One real page of this site in a frame, laid out at `box` and drawn larger to fill the pane: a
 * phone kept whole (`h` given), or a page as wide as the pane and as tall as it is.
 */
function Pane({
  label,
  icon,
  src,
  box,
  frameRef,
  onLoad,
}: {
  label: string;
  icon: ReactNode;
  src: string;
  box: { w: number; h?: number };
  frameRef: RefObject<HTMLIFrameElement | null>;
  onLoad: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const whole = box.h !== undefined;
  const raw = whole ? Math.min(size.w / box.w, size.h / box.h!) : size.w / box.w;
  const scale = Math.min(2.5, Math.max(0.5, raw || 1));
  const width = box.w;
  const height = whole ? box.h! : size.h / scale;
  return (
    <section aria-label={label} className="flex min-h-0 min-w-0 flex-col">
      <h2 className="mb-2 flex min-w-0 items-center gap-2 whitespace-nowrap text-[clamp(1.1rem,1.4vw,1.6rem)] font-semibold text-[var(--label-secondary-strong)]">
        <span className="shrink-0">{icon}</span>
        <span className="truncate">{label}</span>
      </h2>
      <div ref={area} className="relative min-h-0 flex-1 overflow-hidden rounded-group bg-[var(--bg-cell)] shadow-[var(--shadow-card)]">
        {size.w > 0 && size.h > 0 && (
          <iframe
            ref={frameRef}
            src={src}
            title={label}
            allow="microphone; camera; autoplay"
            onLoad={onLoad}
            className="absolute top-0 border-0 bg-[var(--bg)]"
            style={{
              width,
              height,
              left: whole ? Math.max(0, (size.w - width * scale) / 2) : 0,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          />
        )}
      </div>
    </section>
  );
}
