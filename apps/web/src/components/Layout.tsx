import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate, useNavigation, useSearchParams } from 'react-router-dom';
import { api, dateTime, type MarketPage, type PrivacyStatus, type Role } from '../api';
import { useT, type Translate } from '../lib/i18n';
import { useLiveUpdates } from '../lib/live';
import { searchKey } from '../lib/marketSearch';
import { popNav, pushNav } from '../lib/nav';
import { formatMsisdn } from '../lib/phone';
import { signOut, useAccount, type AccountView } from '../lib/session';
import { useScrolled } from '../lib/useScrolled';
import { useUrlText } from '../lib/useUrlText';
import { POLL } from '../poll';
import { AppIcon, Glyph } from './engrave';
import { LangSwitch } from './LangSwitch';
import { ListCell, ListRow, ListSection, ListValueRow, PageChromeContext, Switch, type PageChrome } from './list';
import { OfferAgreedHost } from './OfferThread';
import { OfflineBar } from './OfflineBar';
import { OutboxBar } from './OutboxBar';
import { SheetFrame } from './Sheets';
import { SkipLink } from './SkipLink';
import { pillItemCls, SlidingPillGroup } from './SlidingPill';
import { ThemeChooser } from './ThemeSwitch';
import { SharingBar } from './Tracking';
import { BusyLabel, btnGhostCls, EmptyState, iconBtnCls, quietBtnCls, searchInputCls, Skeleton } from './ui';

/* ── The app chrome (D-060, DESIGN.md "App chrome") ─────────────
   Phones and tablets (below 1024px): a 44px nav bar (back link, the inline
   title once the large title has scrolled away, then the bell and the avatar)
   and, for buyers and farmers, a floating 64px tab bar.
   Desk (1024px and up): a 260px sidebar (280px from xl) and a 52px toolbar
   in the content column.
   Pages render a PageHeader; it hands its title and back target up through
   PageChromeContext, provided here around <Outlet />. */

/* ── The inbox: buyers' alerts, farmers' and drivers' texts ───── */

/** GET /api/notifications (buyers). `templateKey` is read when the server sends it. */
interface NotificationRow {
  id: string;
  message: string;
  contractId: string | null;
  templateKey?: string | null;
  readAt: number | null;
  createdAt: number;
}
type NotificationFeed = { unread: number; notifications: NotificationRow[] };

/** GET /api/messages (farmers and drivers): the SMS F2M sent this person, newest first, at most 30. */
interface MessageRow {
  id: string;
  message: string;
  templateKey: string | null;
  contractId: string | null;
  lotId: string | null;
  createdAt: number;
  unread: boolean;
}
type MessageFeed = { unread: number; messages: MessageRow[] };

interface InboxItem {
  id: string;
  message: string;
  contractId: string | null;
  templateKey: string | null;
  createdAt: number;
  unread: boolean;
}

interface Inbox {
  /** 'alerts' for buyers (the engine's notices), 'messages' for farmers and drivers (their texts). */
  kind: 'alerts' | 'messages';
  unread: number;
  items: InboxItem[] | undefined;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  retrying: boolean;
  markAll: () => void;
  /** Buyers can mark one alert read; the texts inbox only marks "everything up to now". */
  markOne: ((id: string) => void) | null;
  marking: boolean;
}

/**
 * Late money owed back (notif.lateHoldRefunded / notif.lateFeeRefunded): a
 * payment that arrived after the order or job no longer needed it. The ledger
 * owes it back; no provider refund has been made, so the screen says "owed
 * back", never "returned" (server-followups, PRODUCT.md honesty).
 */
const OWED_BACK = new Set(['notif.lateHoldRefunded', 'notif.lateFeeRefunded']);

/**
 * One inbox per role. Buyers read /api/notifications; farmers and drivers read
 * /api/messages (the texts F2M sent them). Query keys sit under
 * 'notifications' so the live stream's "notifications" topic refreshes both.
 */
function useInbox(role: Role, signedIn: boolean): Inbox {
  const queryClient = useQueryClient();
  const buyer = role === 'buyer';
  const alerts = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<NotificationFeed>('/api/notifications'),
    enabled: buyer && signedIn,
    refetchInterval: POLL.ambient,
  });
  const texts = useQuery({
    queryKey: ['notifications', 'messages'],
    queryFn: () => api<MessageFeed>('/api/messages'),
    enabled: !buyer && signedIn,
    refetchInterval: POLL.ambient,
  });

  const markAlerts = useMutation({
    mutationFn: (ids?: string[]) => api('/api/notifications/read', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'], exact: true }),
  });
  const markTexts = useMutation({
    // upTo: the newest message on screen, so a text that lands while the
    // person reads stays unread.
    mutationFn: (upTo: number | undefined) =>
      api<{ ok: true; readUpTo: number }>('/api/messages/read', {
        method: 'POST',
        body: JSON.stringify(upTo ? { upTo } : {}),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications', 'messages'] }),
  });

  if (buyer) {
    return {
      kind: 'alerts',
      unread: alerts.data?.unread ?? 0,
      items: alerts.data?.notifications.map((n) => ({
        id: n.id,
        message: n.message,
        contractId: n.contractId,
        templateKey: n.templateKey ?? null,
        createdAt: n.createdAt,
        unread: !n.readAt,
      })),
      loading: alerts.isPending && alerts.fetchStatus !== 'idle',
      failed: alerts.isError && !alerts.data,
      retry: () => void alerts.refetch(),
      retrying: alerts.isFetching,
      markAll: () => markAlerts.mutate(undefined),
      markOne: (id) => markAlerts.mutate([id]),
      marking: markAlerts.isPending,
    };
  }
  const messages = texts.data?.messages;
  return {
    kind: 'messages',
    unread: texts.data?.unread ?? 0,
    items: messages,
    loading: texts.isPending && texts.fetchStatus !== 'idle',
    failed: texts.isError && !texts.data,
    retry: () => void texts.refetch(),
    retrying: texts.isFetching,
    markAll: () => markTexts.mutate(messages?.length ? Math.max(...messages.map((m) => m.createdAt)) : undefined),
    markOne: null,
    marking: markTexts.isPending,
  };
}

/** True while the viewport matches `query` (one listener per caller). */
function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      const mq = window.matchMedia(query);
      mq.addEventListener('change', cb);
      return () => mq.removeEventListener('change', cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The inbox rows: an unread 10px blue dot (plus a spoken "New:"), the text, the time; a sale opens on tap. */
function InboxRows({ inbox, onFollow }: { inbox: Inbox; onFollow: () => void }) {
  const { t, code } = useT();
  if (inbox.loading) {
    return (
      <div className="px-4 py-4">
        <Skeleton
          lines={4}
          label={inbox.kind === 'alerts' ? t('web.alerts.loading', 'Loading your alerts') : t('web.inbox.loading', 'Loading your messages')}
        />
      </div>
    );
  }
  if (inbox.failed) {
    return (
      <div className="flex flex-col items-start gap-3 px-4 py-4">
        <p className="text-footnote text-[var(--label-secondary)]">
          {inbox.kind === 'alerts'
            ? t('web.alerts.loadError', "Couldn't load your alerts.")
            : t('web.inbox.loadError', "Couldn't load your messages.")}
        </p>
        <button type="button" className={btnGhostCls} onClick={inbox.retry} disabled={inbox.retrying} aria-busy={inbox.retrying || undefined}>
          <BusyLabel busy={inbox.retrying} label={t('web.common.retry', 'Retry')} busyLabel={t('web.common.retrying', 'Retrying…')} />
        </button>
      </div>
    );
  }
  if (!inbox.items?.length) {
    return (
      <div className="px-4 py-6">
        <EmptyState
          compact
          icon={<Glyph name={inbox.kind === 'alerts' ? 'bell' : 'sms'} />}
          title={
            inbox.kind === 'alerts'
              ? t('web.alerts.empty', 'No alerts yet. Offers and deliveries will show here.')
              : t('web.inbox.empty', 'No messages yet. The texts F2M sends to your phone will show here.')
          }
        />
      </div>
    );
  }
  return (
    <ul>
      {inbox.items.map((n) => {
        const owedBack = n.templateKey != null && OWED_BACK.has(n.templateKey);
        const inner = (
          <>
            <span aria-hidden className={`mt-[7px] h-2.5 w-2.5 flex-shrink-0 rounded-full ${n.unread ? 'bg-[var(--blue)]' : ''}`} />
            <span className="min-w-0 flex-1">
              <span className={`block break-words text-subhead ${n.unread ? 'text-[var(--label)]' : 'text-[var(--label-secondary)]'}`}>
                {n.unread && <span className="sr-only">{t('web.alerts.new', 'New:')} </span>}
                {n.message}
              </span>
              {owedBack && (
                <span className="mt-1.5 inline-flex min-h-6 items-center gap-1 rounded-full bg-[var(--fill)] px-2 py-0.5 text-footnote font-semibold text-[var(--label-secondary-strong)]">
                  <Glyph name="return" strokeWidth={2} className="h-3.5 w-3.5" />
                  {t('web.alerts.owedBack', 'Owed back to you')}
                </span>
              )}
              <span className="serial mt-1 block text-footnote font-normal text-[var(--label-secondary)]">{dateTime(n.createdAt, code)}</span>
            </span>
            {n.contractId && (
              <>
                <span className="sr-only">{t('web.alerts.viewSale', 'See the sale')}</span>
                <Glyph name="chevronRight" strokeWidth={2} className="h-3.5 w-3.5 flex-shrink-0 self-center text-[var(--label-tertiary)]" />
              </>
            )}
          </>
        );
        const rowCls = 'flex w-full items-start gap-3 px-4 py-3 text-left';
        return (
          <li
            key={n.id}
            // The hairline starts at the text (16px + the 10px dot + 12px).
            className="relative after:pointer-events-none after:absolute after:bottom-0 after:left-[38px] after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden"
          >
            {n.contractId ? (
              <Link
                to={`/deals/${n.contractId}`}
                viewTransition
                className={`${rowCls} min-h-[var(--row-min)] transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0 focus-visible:-outline-offset-2`}
                onClick={() => {
                  pushNav();
                  if (n.unread) inbox.markOne?.(n.id);
                  onFollow();
                }}
              >
                {inner}
              </Link>
            ) : (
              <div className={rowCls}>{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The bell. Buyers get the engine's alerts; farmers and drivers get the texts
 * F2M sent their phone. Phones (below 640px): a SheetFrame of grouped rows.
 * From 640px: a non-modal popover hung from the bell (--bg-elevated,
 * --radius-popover, --shadow-raised, 384px wide). Opening the popover moves
 * focus to its heading; Escape or a click outside closes it and focus returns
 * to the bell. The popover is absolutely positioned under the bell, so it no
 * longer depends on the bar's backdrop-filter being its containing block.
 */
function InboxButton({ inbox }: { inbox: Inbox }) {
  const { t } = useT();
  const wide = useMedia('(min-width: 40rem)');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const trayId = useId();
  const headingId = useId();
  const popover = open && wide;

  useEffect(() => {
    if (!popover) return;
    headingRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        setOpen(false);
        bellRef.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [popover]);

  const alerts = inbox.kind === 'alerts';
  const title = alerts ? t('web.alerts.title', 'Alerts') : t('web.inbox.title', 'Messages');
  const note = alerts ? null : t('web.inbox.note', 'The texts F2M sent to your phone.');
  const { unread } = inbox;
  const markAll =
    unread > 0 ? (
      <button type="button" className={quietBtnCls} onClick={inbox.markAll} disabled={inbox.marking} aria-busy={inbox.marking || undefined}>
        <BusyLabel busy={inbox.marking} label={t('web.alerts.markRead', 'Mark all read')} />
      </button>
    ) : null;
  const close = () => setOpen(false);

  return (
    <div className="relative" ref={rootRef}>
      <button
        ref={bellRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={popover ? trayId : undefined}
        aria-label={
          alerts
            ? unread > 0
              ? t('web.alerts.labelUnread', 'Alerts, {n} unread', { n: unread })
              : t('web.alerts.label', 'Alerts')
            : unread > 0
              ? t('web.inbox.labelUnread', 'Messages, {n} unread', { n: unread })
              : t('web.inbox.label', 'Messages')
        }
        className={`${iconBtnCls} relative text-[var(--label)] aria-expanded:bg-[var(--fill)]`}
        onClick={() => setOpen((v) => !v)}
      >
        <Glyph name={alerts ? 'bell' : 'sms'} className="h-[22px] w-[22px]" />
        {unread > 0 && (
          <span
            aria-hidden
            // --red with white 11/600 (6.25): badges only for what needs action.
            className="absolute right-0.5 top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--red-fill)] px-1 text-[11px] font-semibold leading-none text-white"
          >
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {popover && (
        <div
          id={trayId}
          role="dialog"
          aria-labelledby={headingId}
          className="absolute right-0 top-full z-40 mt-2 w-96 max-w-[calc(100vw-2rem)] overflow-hidden rounded-popover bg-[var(--bg-elevated)] text-[var(--label)] shadow-[var(--shadow-raised)]"
        >
          <div className="flex items-center justify-between gap-3 py-2 pl-4 pr-1">
            <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-headline outline-none">
              {title}
            </h2>
            {markAll}
          </div>
          {note && <p className="-mt-1 px-4 pb-2 text-footnote text-[var(--label-secondary)]">{note}</p>}
          <div className="max-h-[min(28rem,calc(100dvh-8rem))] overflow-y-auto overscroll-contain border-t border-[var(--separator)]">
            <InboxRows inbox={inbox} onFollow={close} />
          </div>
        </div>
      )}

      {open && !wide && (
        <SheetFrame title={title} onClose={close} surface="grouped" swipeToDismiss>
          {(note || markAll) && (
            <div className="mb-2 flex min-h-11 items-center justify-between gap-3 pl-4">
              <p className="text-footnote text-[var(--label-secondary)]">{note}</p>
              {markAll}
            </div>
          )}
          <div className="certificate overflow-hidden">
            <InboxRows inbox={inbox} onFollow={close} />
          </div>
        </SheetFrame>
      )}
    </div>
  );
}

/* ── People ──────────────────────────────────────────────────── */

const roleWord = (role: Role, t: Translate): string =>
  role === 'driver' ? t('web.role.driver', 'Driver') : role === 'farmer' ? t('web.role.farmer', 'Farmer') : t('web.role.buyer', 'Buyer');

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

// filter(Boolean) before the map: a doubled or trailing underscore yields an
// empty segment, and w[0]! on that is a TypeError that takes the whole header
// down — the one place a malformed registry code could blank the app.
const prettyRegion = (code: string | null): string =>
  code
    ? code
        .toLowerCase()
        .split('_')
        .filter(Boolean)
        .map((w) => w[0]!.toUpperCase() + w.slice(1))
        .join(' ')
    : '';

/** A circle with the --avatar gradient and white initials (5.23–7.54). Decorative: its control is labelled. */
function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="flex flex-shrink-0 items-center justify-center rounded-full font-semibold text-white [background:var(--avatar)]"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.41) }}
    >
      {initials(name)}
    </span>
  );
}

/** True while a text field has focus, which on a phone means the keyboard is
 *  up. The tab bar steps aside then, so it never rides on top of the keyboard
 *  or covers the field being typed in. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const isTextEntry = (el: EventTarget | null) =>
      el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(el.type)) ||
      (el instanceof HTMLElement && el.isContentEditable);
    const onIn = (e: FocusEvent) => setTyping(isTextEntry(e.target));
    const onOut = () => setTyping(false);
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, []);
  return typing;
}

/** Sign out, forget everything cached for this person, and go to the login screen. */
function useSignOut(): { signingOut: boolean; run: () => Promise<void> } {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  return {
    signingOut,
    run: async () => {
      setSigningOut(true);
      try {
        await signOut();
      } finally {
        setSigningOut(false);
      }
      // navigate() is a client-side transition, so without this the
      // signed-out person's name, alerts and contracts stay on screen
      // for the next person to sign in until each query refetches.
      queryClient.clear();
      navigate('/login');
    },
  };
}

const CONTRAST_KEY = 'f2m.contrast';

/**
 * Outdoor contrast (D-060): darker secondary text, stronger edges and opaque
 * bars, for strong sun. Stored per device; main.tsx copies it onto
 * html[data-contrast] at boot. Android Chrome rarely reports prefers-contrast,
 * hence an in-app switch.
 */
function useOutdoorContrast(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => typeof document !== 'undefined' && document.documentElement.dataset.contrast === 'more');
  const set = (next: boolean) => {
    setOn(next);
    const html = document.documentElement;
    if (next) html.dataset.contrast = 'more';
    else delete html.dataset.contrast;
    try {
      if (next) window.localStorage.setItem(CONTRAST_KEY, 'more');
      else window.localStorage.removeItem(CONTRAST_KEY);
    } catch {
      // No storage: the switch still holds for this visit.
    }
  };
  return [on, set];
}

/**
 * Who is signed in, the screen language (two taps to Twi from any page), the
 * Outdoor contrast switch, and the way out, at every width.
 */
function AccountSheet({ account, role, onClose }: { account: AccountView | null; role: Role; onClose: () => void }) {
  const { t } = useT();
  const { signingOut, run } = useSignOut();
  const [outdoor, setOutdoor] = useOutdoorContrast();
  // Asked only when the sheet opens. 200 = on the reviewers' list; 403 (nearly everyone) = no link.
  const reviewer = useQuery({
    queryKey: ['admin', 'me'],
    queryFn: () => api<{ reviewer: boolean }>('/api/admin/me'),
    retry: false,
    staleTime: 10 * 60_000,
  });
  // The same for an appointed inspector.
  const inspector = useQuery({
    queryKey: ['inspector', 'me'],
    queryFn: () => api<{ inspector: { id: string } }>('/api/inspector/me'),
    retry: false,
    staleTime: 10 * 60_000,
  });
  const name = account?.name || roleWord(role, t);
  const rows: Array<[string, string]> = [[t('web.account.role', 'Signed in as'), roleWord(role, t)]];
  if (account?.company) rows.push([t('web.account.company', 'Business'), account.company]);
  if (account?.regionCode) rows.push([t('web.account.region', 'Region'), prettyRegion(account.regionCode)]);
  if (account?.phone) rows.push([t('web.account.phone', 'Phone'), formatMsisdn(account.phone)]);
  return (
    <SheetFrame title={t('web.account.title', 'Account')} onClose={onClose} surface="grouped" swipeToDismiss>
      <ListSection>
        <ListCell className="flex items-center gap-3">
          <Avatar name={name} size={44} />
          {/* Names wrap; they are never truncated. */}
          <span className="min-w-0 break-words text-title3 text-[var(--label)]">{name}</span>
        </ListCell>
        {rows.map(([k, v]) => (
          <ListValueRow key={k} label={k} value={v} />
        ))}
      </ListSection>
      {reviewer.data?.reviewer && (
        <ListSection>
          <ListRow to="/admin" title={t('web.account.reviewer', 'Reviewer desk')} subtitle={t('web.account.reviewerHint2', 'Claims, payments, inspections and who is verified')} onClick={onClose} />
        </ListSection>
      )}
      {inspector.data && (
        <ListSection>
          <ListRow to="/inspector" title={t('web.account.inspector', 'My inspections')} subtitle={t('web.account.inspectorHint', 'Jobs F2M sent you, and your reports')} onClick={onClose} />
        </ListSection>
      )}
      <ListSection>
        <ListRow to="/help" title={t('web.account.help', 'Help and my reports')} onClick={onClose} />
        <ListRow to="/privacy" title={t('web.account.privacy', 'Privacy and my data')} onClick={onClose} />
        <ListRow to="/terms" title={t('web.terms.title', 'Terms of use')} onClick={onClose} />
      </ListSection>
      <ListSection header={t('web.language.switch', 'Language')}>
        <LangSwitch variant="rows" />
      </ListSection>
      <ListSection header={t('web.theme.label', 'Appearance')}>
        <ListCell>
          <ThemeChooser className="w-full" />
        </ListCell>
      </ListSection>
      <ListSection
        header={t('web.account.display', 'Display')}
        footer={t('web.account.outdoorHint', 'Darker text and stronger edges, for reading in strong sun. Saved on this phone.')}
      >
        <Switch checked={outdoor} onChange={setOutdoor} label={t('web.account.outdoor', 'Outdoor contrast')} />
      </ListSection>
      <ListSection className="mb-2">
        <button
          type="button"
          // The destructive plain style (destructiveTextCls) as a full group row.
          className="flex min-h-[var(--row-min)] w-full items-center justify-center px-4 text-body text-[var(--red)] transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0 focus-visible:-outline-offset-2 disabled:opacity-40"
          disabled={signingOut}
          aria-busy={signingOut || undefined}
          onClick={() => void run()}
        >
          <BusyLabel busy={signingOut} label={t('web.nav.logout', 'Log out')} busyLabel={t('web.nav.loggingOut', 'Logging out…')} />
        </button>
      </ListSection>
    </SheetFrame>
  );
}

/**
 * Until the person has agreed to the current privacy notice, one quiet line
 * above the page. It blocks nothing, and a failed check shows nothing.
 */
function PrivacyReminder() {
  const { t } = useT();
  const { pathname } = useLocation();
  const { data } = useQuery({
    queryKey: ['privacy', 'status'],
    queryFn: () => api<PrivacyStatus>('/api/privacy'),
    staleTime: 10 * 60_000,
    retry: false,
  });
  if (!data || data.acceptedVersion === data.version || pathname === '/privacy') return null;
  return (
    <p className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-notice bg-[var(--bg-cell)] px-4 py-2 text-subhead text-[var(--label)]">
      {t('web.privacy.reminder', 'Please read how F2M uses your information.')}
      <Link to="/privacy" viewTransition onClick={pushNav} className="inline-flex min-h-11 items-center font-semibold text-[var(--tint-strong)] underline underline-offset-4">
        {t('web.privacy.readAgree', 'Read and agree')}
      </Link>
    </p>
  );
}

/**
 * Which tab a page belongs to. Detail pages keep their parent tab lit: an
 * order under Orders, a lot and its history under Marketplace, a sale under
 * Contracts for a buyer and under the home tab for a farmer or driver.
 */
function activeTab(pathname: string, role: Role, tabs: string[]): string | null {
  if (/^\/demands(\/|$)/.test(pathname)) return '/orders';
  if (/^\/lots\//.test(pathname)) return '/market';
  if (/^\/deals\//.test(pathname)) return role === 'buyer' ? '/contracts' : role === 'farmer' ? '/farmer/dashboard' : '/driver/jobs';
  return tabs.find((to) => pathname === to || pathname.startsWith(`${to}/`)) ?? null;
}

/** The honest notes: lots live (buyers), the live dot, and "payments are simulated". */
function ShellNotes({
  role,
  live,
  lotCount,
  center = false,
  className = '',
}: {
  role: Role;
  live: boolean;
  lotCount: number | undefined;
  center?: boolean;
  className?: string;
}) {
  const { t, tn } = useT();
  const bits: ReactNode[] = [];
  if (live)
    bits.push(
      <span key="live" className="inline-flex items-center gap-1.5" title={t('web.footer.liveHint', 'This screen updates as things happen')}>
        <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--green)]" />
        {t('web.footer.live', 'Live')}
      </span>,
    );
  if (role === 'buyer' && lotCount !== undefined)
    bits.push(<span key="lots">{tn('web.footer.lotsLive', lotCount, { one: '{count} lot live', other: '{count} lots live' })}</span>);
  return (
    <div className={`text-footnote text-[var(--label-secondary)] ${center ? 'text-center' : ''} ${className}`}>
      {bits.length > 0 && <p className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${center ? 'justify-center' : ''}`}>{bits}</p>}
      <p className="mt-1">{t('web.footer.prototype', 'Prototype · all payments are simulated')}</p>
    </div>
  );
}

export function Layout({ role: routeRole }: { role?: Role }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // One signed-in person per browser (D-047); the route's role is only a
  // fallback while the account loads (RequireAuth has already checked it).
  const { account } = useAccount();
  const role: Role = account?.role ?? routeRole ?? 'buyer';
  const { t } = useT();
  // Screens refresh the moment the market changes, not on the next poll (D-054).
  const live = useLiveUpdates(Boolean(account));
  // The lot count reads whatever the Marketplace last fetched; it never
  // downloads the whole lot list just to count it. It reads the cache rather
  // than observing the query: an observer with no queryFn would hijack the
  // Marketplace's refetch when live.ts invalidates it.
  const qc = useQueryClient();
  const subscribeCache = useCallback((cb: () => void) => qc.getQueryCache().subscribe(cb), [qc]);
  const lotCount = useSyncExternalStore(
    subscribeCache,
    // The unfiltered search's total: a filtered one would not be the market's size.
    () => qc.getQueryData<{ pages: MarketPage[] }>(searchKey(''))?.pages[0]?.total,
  );
  const inbox = useInbox(role, Boolean(account));
  const unread = inbox.unread;

  const displayName = account?.name || roleWord(role, t);

  const { pathname } = useLocation();
  // A page whose code is still arriving: show a hairline, not a blank page.
  const navigating = useNavigation().state !== 'idle';
  const scrolled = useScrolled();
  const [accountOpen, setAccountOpen] = useState(false);
  // What the page's PageHeader handed up: its title (for the bar once the
  // large title scrolls away) and its back target.
  const [chrome, setChrome] = useState<PageChrome | null>(null);
  // Farmers and drivers read at Apple's xLarge step (body 19px). Set on the
  // shell root, and on <body> too so sheets and toasts (portalled to body)
  // match. Never on <html>: that would change the rem and every spacing.
  const xl = role === 'farmer' || role === 'driver';
  useEffect(() => {
    if (!xl) return;
    document.body.dataset.typeSize = 'xl';
    return () => {
      delete document.body.dataset.typeSize;
    };
  }, [xl]);

  // The browser tab names the page, so a buyer with three tabs open can tell
  // Orders from Contracts at a glance; unread alerts lead the title.
  useEffect(() => {
    const titles: Array<[RegExp, string]> = [
      [/^\/market/, t('web.tab.market', 'Marketplace')],
      [/^\/orders/, t('web.tab.orders', 'Orders')],
      [/^\/contracts\/./, t('web.tab.contract', 'Contract')],
      [/^\/contracts/, t('web.tab.contracts', 'Contracts')],
      [/^\/demands\//, t('web.tab.order', 'Order')],
      [/^\/lots\/.+\/trace/, t('web.tab.lotHistory', 'Lot history')],
      [/^\/lots\//, t('web.tab.lot', 'Listing')],
      [/^\/deals\//, t('web.tab.sale', 'Sale')],
      [/^\/prices/, t('web.tab.prices', 'Prices')],
      [/^\/farmer/, t('web.tab.sellerDesk', 'Seller desk')],
      [/^\/driver/, t('web.tab.dispatch', 'Dispatch board')],
      [/^\/privacy/, t('web.privacy.title', 'Privacy')],
      [/^\/terms/, t('web.terms.title', 'Terms of use')],
      [/^\/help/, t('web.help.title', 'Help')],
    ];
    // A desk that is not this person's is about to redirect: do not name it.
    const foreign = (role !== 'farmer' && /^\/farmer/.test(pathname)) || (role !== 'driver' && /^\/driver/.test(pathname));
    const name = foreign ? undefined : titles.find(([re]) => re.test(pathname))?.[1];
    const base = name ? `${name} · Farm to Market` : 'Farm to Market';
    document.title = unread > 0 ? `(${unread > 9 ? '9+' : unread}) ${base}` : base;
  }, [pathname, role, t, unread]);
  const homePath = role === 'driver' ? '/driver/jobs' : role === 'farmer' ? '/farmer/dashboard' : '/market';

  const sections: Array<{ to: string; label: string; icon: string }> =
    role === 'driver'
      ? [{ to: '/driver/jobs', label: t('web.tab.dispatch', 'Dispatch board'), icon: 'route' }]
      : role === 'farmer'
        ? [
            { to: '/farmer/dashboard', label: t('web.tab.sellerDesk', 'Seller desk'), icon: 'home' },
            { to: '/prices', label: t('web.tab.prices', 'Prices'), icon: 'chart' },
          ]
        : [
            { to: '/market', label: t('web.tab.market', 'Marketplace'), icon: 'basket' },
            { to: '/orders', label: t('web.tab.orders', 'Orders'), icon: 'list' },
            { to: '/contracts', label: t('web.tab.contracts', 'Contracts'), icon: 'document' },
            { to: '/prices', label: t('web.tab.prices', 'Prices'), icon: 'chart' },
          ];
  const current = activeTab(
    pathname,
    role,
    sections.map((s) => s.to),
  );
  // Phones get the bottom tab bar when there is more than one place to go
  // (buyers and farmers). Drivers have one place: no tab bar.
  const tabBar = sections.length > 1;
  const typing = useTyping();
  const tabBarShown = tabBar && !typing;
  // Toasts sit above the tab bar instead of on it (ui.tsx reads --tabbar-h).
  useEffect(() => {
    const root = document.documentElement;
    if (!tabBarShown) {
      root.style.removeProperty('--tabbar-h');
      return;
    }
    const mq = window.matchMedia('(min-width: 64rem)');
    const apply = () => root.style.setProperty('--tabbar-h', mq.matches ? '0px' : '64px');
    apply();
    mq.addEventListener('change', apply);
    return () => {
      mq.removeEventListener('change', apply);
      root.style.removeProperty('--tabbar-h');
    };
  }, [tabBarShown]);

  const setQuery = (q: string) => {
    // Carry the other params through on the market: rebuilding the URL from
    // scratch dropped ?mode=pool, so typing one character threw the buyer out
    // of the Pool Builder.
    const next = new URLSearchParams(pathname === '/market' ? searchParams : undefined);
    if (q) next.set('q', q);
    else next.delete('q');
    // On the market each keystroke replaces the entry. From any other page the
    // first keystroke is a real move, so Back returns to that page; the next
    // ones replace, because by then the page is the market.
    navigate({ pathname: '/market', search: next.toString() }, { replace: pathname === '/market' });
  };
  const [query, typeQuery] = useUrlText(pathname === '/market' ? (searchParams.get('q') ?? '') : '', (q) => {
    setQuery(q);
    return q;
  });

  const openAccount = () => setAccountOpen(true);
  const accountLabel = t('web.account.open', 'Your account: {name}', { name: displayName });
  const subline = `${roleWord(role, t)}${account?.regionCode ? ` · ${prettyRegion(account.regionCode)}` : ''}`;
  const back = chrome?.back ?? null;

  return (
    <div data-type-size={xl ? 'xl' : undefined} className="flex min-h-dvh flex-col bg-[var(--bg-grouped)]">
      <SkipLink />
      {navigating && <span aria-hidden className="nav-progress" />}

      <header
        // Held still while the page changes (index.css, view transitions).
        className={`vt-header bar-material sticky top-0 z-20 pt-[env(safe-area-inset-top)] ${scrolled ? 'is-scrolled' : ''}`}
      >
        <div className="mx-auto flex h-[var(--navbar-h)] max-w-[1400px] items-center gap-2 px-gutter lg:h-[var(--toolbar-h)] lg:gap-4">
          {/* Phones and tablets: back on a detail page, the seal otherwise. */}
          <div className="flex min-w-0 flex-1 basis-0 items-center lg:flex-none lg:basis-auto">
            {back && (
              <Link
                to={back.to}
                state={back.state}
                viewTransition
                onClick={popNav}
                aria-label={t('web.common.backTo', 'Back to {place}', { place: back.label })}
                className="-ml-2 inline-flex min-h-11 min-w-0 items-center gap-0.5 rounded-full pl-0.5 pr-2 text-body font-semibold text-[var(--tint-strong)] transition-opacity active:opacity-50 lg:hidden"
              >
                <Glyph name="chevronLeft" strokeWidth={2} className="h-[22px] w-[22px] flex-shrink-0" />
                {/* With the title in the bar there is no room for both: the chevron alone (the label stays in aria-label). */}
                <span className={chrome?.titleInBar ? 'sr-only' : 'truncate'}>{back.label}</span>
              </Link>
            )}
            <Link
              to={homePath}
              viewTransition
              className={`min-h-11 flex-shrink-0 items-center gap-2.5 rounded-full transition-opacity active:opacity-50 ${back ? 'hidden lg:flex' : 'flex'}`}
              aria-label={t('web.nav.homeLabel', 'Farm to Market, home')}
            >
              <AppIcon size={40} />
              <span
                className={`whitespace-nowrap text-lg font-extrabold uppercase leading-none tracking-[0.04em] text-[var(--tint-strong)] lg:hidden xl:inline ${
                  chrome?.titleInBar ? 'hidden' : 'hidden min-[460px]:inline'
                }`}
              >
                Farm to Market
              </span>
            </Link>
          </div>

          {/* The large title's twin: fades in once the PageHeader has
              scrolled under the bar. The h1 stays the page's heading. */}
          <span
            aria-hidden
            className={`headline min-w-0 max-w-[50%] truncate text-center text-title3 text-[var(--label)] transition-opacity duration-150 lg:hidden ${
              // Unseen, it takes no width, so it cannot squeeze the back label into "M…".
              chrome?.titleInBar ? 'opacity-100' : 'w-0 opacity-0'
            }`}
          >
            {chrome?.title}
          </span>

          {/* Desk: the nav floats in its own pill. */}
          <SlidingPillGroup
            as="nav"
            watch={current}
            aria-label={t('web.nav.main', 'Main')}
            className="mx-auto hidden gap-1 rounded-full border border-[var(--separator)] bg-[var(--bg-cell)] p-1 lg:flex"
            indicatorClassName="bg-[var(--tint-wash)]"
          >
            {sections.map((s) => (
              <Link key={s.to} to={s.to} viewTransition aria-current={current === s.to ? 'page' : undefined} className={pillItemCls(current === s.to)}>
                {s.label}
              </Link>
            ))}
          </SlidingPillGroup>

          <div className="-mr-1.5 flex flex-1 basis-0 items-center justify-end gap-1 lg:mr-0 lg:flex-none lg:basis-auto lg:gap-2">
            {role === 'buyer' && (
              <div className="relative hidden w-48 lg:block xl:w-60">
                <Glyph
                  name="search"
                  className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-[var(--label-secondary-strong)]"
                />
                <input
                  type="search"
                  aria-label={t('web.nav.search', 'Search crops and regions')}
                  enterKeyHint="search"
                  className={`${searchInputCls} pl-10`}
                  placeholder={t('web.nav.searchShort', 'Search crops…')}
                  value={query}
                  onChange={(e) => typeQuery(e.target.value)}
                />
              </div>
            )}
            <InboxButton inbox={inbox} />
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={accountOpen}
              aria-label={accountLabel}
              onClick={openAccount}
              className="flex min-h-11 min-w-11 items-center justify-center gap-2.5 rounded-full text-left transition-[background-color,opacity] active:opacity-60 lg:border lg:border-[var(--border-control)] lg:bg-[var(--bg-cell)] lg:p-1 lg:hover:bg-[var(--bg-cell-nested)] xl:pr-3.5"
            >
              <Avatar name={displayName} />
              <span aria-hidden className="hidden leading-tight xl:block">
                <span className="block max-w-[10rem] truncate text-sm font-semibold text-[var(--label)]">{displayName}</span>
                {/* No verification exists yet (D-047): say the role, not a claim. */}
                <span className="block text-caption2 font-normal text-[var(--label-secondary)]">{subline}</span>
              </span>
            </button>
          </div>
        </div>
      </header>

      <OfflineBar />
      <SharingBar />
      <OutboxBar />

      <main
        id="main"
        tabIndex={-1}
        className={`vt-page mx-auto w-full max-w-[1400px] flex-1 px-gutter pt-2 lg:pt-4 ${
          tabBar ? 'pb-[calc(88px+env(safe-area-inset-bottom))] lg:pb-12' : 'pb-[max(2rem,env(safe-area-inset-bottom))] lg:pb-12'
        }`}
      >
        {back && (
          <Link
            to={back.to}
            state={back.state}
            viewTransition
            onClick={popNav}
            aria-label={t('web.common.backTo', 'Back to {place}', { place: back.label })}
            className="-ml-1 mb-1 hidden min-h-9 w-fit items-center gap-0.5 rounded-full pr-2 text-subhead font-semibold text-[var(--tint-strong)] transition-opacity hover:underline active:opacity-50 lg:inline-flex"
          >
            <Glyph name="chevronLeft" strokeWidth={2} className="h-[18px] w-[18px] flex-shrink-0" />
            {back.label}
          </Link>
        )}
        <PrivacyReminder />
        <PageChromeContext.Provider value={setChrome}>
          <Outlet />
        </PageChromeContext.Provider>
        {/* No footer bar: the honest notes end the page. */}
        <footer>
          <ShellNotes role={role} live={live} lotCount={lotCount} center className="mt-8" />
        </footer>
      </main>

      {/* ── Bottom tab bar (phones and tablets) ── */}
      {tabBar && (
        <nav
          aria-label={t('web.nav.main', 'Main')}
          className={`vt-tabbar fixed inset-x-0 bottom-0 z-30 border-t border-[var(--separator)] bg-[var(--bg-cell)] pb-[env(safe-area-inset-bottom)] lg:hidden ${
            typing ? 'hidden' : ''
          }`}
        >
          <ul className="mx-auto flex max-w-lg">
            {sections.map((s) => {
              const on = current === s.to;
              return (
                <li key={s.to} className="min-w-0 flex-1">
                  <Link
                    to={s.to}
                    viewTransition
                    aria-current={on ? 'page' : undefined}
                    className={`flex h-16 flex-col items-center justify-center gap-0.5 px-1 text-center text-[12px] font-semibold leading-tight transition-colors active:bg-[var(--fill)] focus-visible:-outline-offset-2 ${
                      on ? 'text-[var(--tint-strong)]' : 'text-[var(--label-secondary-strong)]'
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`flex h-7 w-14 items-center justify-center rounded-full transition-colors duration-[var(--dur-base)] ${on ? 'bg-[var(--tint-wash)]' : ''}`}
                    >
                      <Glyph name={s.icon} filled={on} className="h-6 w-6 flex-shrink-0" />
                    </span>
                    <span className="line-clamp-2 break-words">{s.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      {accountOpen && <AccountSheet account={account} role={role} onClose={() => setAccountOpen(false)} />}
      {/* The "You have a deal" sheet outlives the offer card that opened it. */}
      <OfferAgreedHost />
    </div>
  );
}
