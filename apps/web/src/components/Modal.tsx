import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../lib/i18n';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * The open dialogs, oldest first. Escape closes only the topmost one (a
 * ConfirmSheet over a sheet closes alone), and the page wakes only when the
 * last one closes.
 */
const dialogStack: symbol[] = [];

/**
 * Dialog behavior for modal surfaces (D-040 hardening): Escape closes, focus
 * moves into the panel and returns to the opener on close, Tab cycles inside,
 * and the page behind stops scrolling. While open, the app root is `inert`, so
 * a screen reader cannot wander behind the dialog (aria-modal alone does not
 * stop it). That is why both surfaces render through a portal into
 * document.body: a dialog inside #root would go inert with the page. One hook
 * so the centered Modal and the simulation drawer behave identically.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>(
  onClose: () => void,
): {
  panelRef: RefObject<T | null>;
  trapTab: (e: ReactKeyboardEvent) => void;
} {
  const panelRef = useRef<T | null>(null);
  // The latest onClose, read at Escape time: a closure captured on mount
  // would call a stale handler that still sees the first render's state.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const me = Symbol('dialog');
    const opener = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const root = document.getElementById('root');
    dialogStack.push(me);
    if (root) root.inert = true;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (dialogStack[dialogStack.length - 1] !== me) return;
      e.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      const at = dialogStack.indexOf(me);
      if (at >= 0) dialogStack.splice(at, 1);
      // Wake the page before refocusing: an inert opener cannot take focus.
      if (root && dialogStack.length === 0) root.inert = false;
      // The opener may be gone (an accepted offer's card left its list):
      // land on the page's main region, not on <body>.
      if (opener?.isConnected && opener !== document.body) opener.focus();
      else document.getElementById('main')?.focus({ preventScroll: true });
    };
  }, []);

  const trapTab = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Tab' || !panelRef.current) return;
    const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => el.getClientRects().length > 0,
    );
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return { panelRef, trapTab };
}

/* ── The sheet context ──────────────────────────────────────────── */

/** Pointer handlers that let a finger drag the sheet down. */
export type SheetDragProps = Pick<
  HTMLAttributes<HTMLElement>,
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
>;

export interface SheetContextValue {
  /**
   * Close the sheet the way a person would: the dirty guard first, then the
   * 250ms exit with the panel still mounted, then the owner's onClose. Wire
   * every Close, Cancel and Done inside a sheet to this, not to onClose.
   */
  dismiss: () => void;
  /**
   * Spread on the sheet's header (with `touch-none`) when swipe-down is on;
   * undefined otherwise. Touch and pen only; mouse input is ignored.
   */
  dragProps: SheetDragProps | undefined;
}

const SheetContext = createContext<SheetContextValue | null>(null);

/** The enclosing Modal's dismiss and drag handles; null outside a Modal. */
export function useSheet(): SheetContextValue | null {
  return useContext(SheetContext);
}

/** The 250ms exit (DESIGN.md Motion: "dismiss downward in 250ms"). */
const EXIT_MS = 250;
/** A drag past this share of the sheet's height dismisses it. */
const DISMISS_SHARE = 0.3;
/** ...and so does a downward fling faster than this, in px/ms. */
const FLING_PX_PER_MS = 0.5;

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** True when the app shell runs at xLarge type (farmer, driver): the sheet,
 *  portaled outside the shell, must carry the attribute itself. */
function shellIsXl(): boolean {
  if (typeof document === 'undefined') return false;
  return !!document.getElementById('root')?.querySelector('[data-type-size="xl"]');
}

/**
 * The sheet shell: scrim, panel geometry, dialog semantics and the exit.
 *
 * - Phones (below 640px): a floating bottom sheet inset 8px from the sides and
 *   the bottom (max(8px, safe area)), all corners --radius-sheet,
 *   --shadow-sheet, at most the viewport less 48px and the top safe area, with
 *   its own scroll.
 * - 640px and up: a centred 540px form sheet (`size="compact"`: 384px), scaled
 *   and faded in.
 * - The scrim is --scrim: no blur, no tint. A click closes only when the press
 *   STARTED on the scrim.
 * - Closing keeps the panel mounted for 250ms while it leaves; under reduced
 *   motion it closes at once.
 * - `swipeToDismiss` (opt-in): a grabber, and a finger on the grabber or the
 *   header (see useSheet().dragProps) drags the sheet down. Past 30% of its
 *   height, or on a fling, it closes; otherwise it springs back.
 * - `dirty`: any dismissal (swipe, scrim, Escape, Close) first asks in an
 *   ActionSheet: "Discard changes" or "Keep editing".
 *
 * Pass `labelledBy` (the id of a visible title inside `children`) to name the
 * dialog by that title; `label` is the fallback name.
 */
export function Modal({
  label,
  labelledBy,
  onClose,
  children,
  swipeToDismiss = false,
  dirty = false,
  surface = 'elevated',
  size = 'form',
}: {
  label: string;
  labelledBy?: string;
  onClose: () => void;
  children: ReactNode;
  /** Opt-in: drag down on the grabber or header to close (touch and pen only). */
  swipeToDismiss?: boolean;
  /** Unsaved input: dismissing asks first ("Discard changes" / "Keep editing"). */
  dirty?: boolean;
  /** 'grouped' when the sheet holds groups (#F2F2F7 behind white groups);
   *  'elevated' otherwise; 'none' draws no panel (ActionSheet). */
  surface?: 'elevated' | 'grouped' | 'none';
  /** 'form' is the 540px form sheet on desk; 'compact' is 384px. */
  size?: 'form' | 'compact';
}) {
  const { t } = useT();
  const [closing, setClosing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [xl] = useState(shellIsXl);
  const closingRef = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const close = useCallback((force = false) => {
    if (closingRef.current) return;
    if (!force && dirtyRef.current) {
      setAsking(true);
      return;
    }
    if (prefersReducedMotion()) {
      onCloseRef.current();
      return;
    }
    closingRef.current = true;
    setClosing(true);
    timer.current = window.setTimeout(() => {
      onCloseRef.current();
      // The owner may keep the sheet open (it is busy, say): bring it back.
      // When the owner did close it, the unmount clears this timer first.
      timer.current = window.setTimeout(() => {
        closingRef.current = false;
        const panel = panelRef.current;
        if (panel) {
          panel.style.transform = '';
          panel.style.transition = '';
        }
        setClosing(false);
      }, 0);
    }, EXIT_MS);
    // panelRef is stable (a ref from useDialog).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const dismiss = useCallback(() => close(false), [close]);

  const { panelRef, trapTab } = useDialog<HTMLDivElement>(dismiss);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // A drag sets `animation: none` inline so its transform is not overridden;
  // the exit animation needs it back.
  useLayoutEffect(() => {
    if (closing && panelRef.current) panelRef.current.style.animation = '';
  }, [closing, panelRef]);

  // While "Discard changes / Keep editing" is open, the sheet behind it is
  // inert too: #root already is, but this panel lives in <body>, so a screen
  // reader's virtual cursor could otherwise reach the form under the question.
  // A layout effect, so the panel wakes (and takes focus back) before the
  // question's own focus restore runs.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!asking || !panel) return;
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.inert = true;
    return () => {
      panel.inert = false;
      if (back && back.isConnected && panel.contains(back)) back.focus();
    };
  }, [asking, panelRef]);

  /* ── Swipe down ── */
  const drag = useRef<{
    id: number;
    y0: number;
    lastY: number;
    lastT: number;
    vy: number;
    active: boolean;
  } | null>(null);

  const springBack = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    panel.style.transition = prefersReducedMotion() ? '' : 'transform var(--dur-slow) var(--spring-snappy)';
    panel.style.transform = '';
    const done = () => {
      panel.style.transition = '';
      panel.removeEventListener('transitionend', done);
    };
    panel.addEventListener('transitionend', done);
  }, [panelRef]);

  const dragProps: SheetDragProps | undefined = swipeToDismiss
    ? {
        onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
          if (e.pointerType === 'mouse' || closingRef.current || !e.isPrimary) return;
          // A tap on the Close button (or any control in the header) stays a tap.
          if ((e.target as HTMLElement).closest('button, a, input, select, textarea, label')) return;
          drag.current = { id: e.pointerId, y0: e.clientY, lastY: e.clientY, lastT: e.timeStamp, vy: 0, active: false };
        },
        onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
          const d = drag.current;
          const panel = panelRef.current;
          if (!d || d.id !== e.pointerId || !panel) return;
          const dy = e.clientY - d.y0;
          if (!d.active) {
            if (dy < -6) drag.current = null; // an upward move is not a dismissal
            if (dy < 6) return;
            d.active = true;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* the pointer already ended */
            }
            panel.style.animation = 'none';
            panel.style.transition = 'none';
          }
          const dt = e.timeStamp - d.lastT;
          if (dt > 0) d.vy = (e.clientY - d.lastY) / dt;
          d.lastY = e.clientY;
          d.lastT = e.timeStamp;
          panel.style.transform = `translateY(${Math.max(0, dy)}px)`;
        },
        onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
          const d = drag.current;
          drag.current = null;
          const panel = panelRef.current;
          if (!d || d.id !== e.pointerId || !d.active || !panel) return;
          const dy = Math.max(0, e.clientY - d.y0);
          // A finger that stopped before lifting is not a fling.
          const vy = e.timeStamp - d.lastT > 100 ? 0 : d.vy;
          if (dy > panel.offsetHeight * DISMISS_SHARE || vy > FLING_PX_PER_MS) {
            if (dirtyRef.current) {
              springBack();
              setAsking(true);
            } else {
              panel.style.transition = '';
              close(true);
            }
          } else {
            springBack();
          }
        },
        onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => {
          const d = drag.current;
          drag.current = null;
          if (d?.active && d.id === e.pointerId) springBack();
        },
      }
    : undefined;

  // Close only when the press STARTED on the backdrop. Selecting text inside a
  // field and releasing past the panel edge still dispatches click on this
  // container — which silently threw away a fully filled demand form.
  const pressedBackdrop = useRef(false);

  const panelSurface =
    surface === 'none'
      ? 'overflow-visible'
      : `sheet overflow-y-auto overscroll-contain shadow-[var(--shadow-sheet)] not-supports-[corner-shape:squircle]:rounded-[var(--radius-sheet)] ${
          surface === 'grouped' ? 'bg-[var(--bg-grouped)]' : 'bg-[var(--bg-elevated)]'
        }`;

  return createPortal(
    <div
      data-type-size={xl ? 'xl' : undefined}
      // A full-screen layer: in demo mode it opens below the Simulation bar, which stays above it (index.css).
      data-overlay
      // Phones: the sheet floats 8px in from the sides and the bottom, and
      // keeps 48px (plus the notch) clear above. Desk: centred, 32px clear.
      className="fixed inset-0 z-40 flex items-end justify-center px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[calc(3rem+env(safe-area-inset-top))] text-[var(--label)] sm:items-center sm:p-8"
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedBackdrop.current) dismiss();
        pressedBackdrop.current = false;
      }}
    >
      {/* The scrim is fixed and lets clicks fall through to the container, so
          a click outside the panel really closes it. Never blurred. */}
      <div
        aria-hidden
        className={`${closing ? 'scrim-out' : 'scrim-in'} pointer-events-none fixed inset-0 bg-[var(--scrim)]`}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        tabIndex={-1}
        className={`${closing ? 'dialog-out' : 'dialog-in'} relative max-h-full w-full outline-none ${
          size === 'compact' ? 'sm:max-w-sm' : 'sm:max-w-[540px]'
        } ${panelSurface}`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={trapTab}
      >
        {swipeToDismiss && surface !== 'none' && (
          // The grabber: 36×5, 6px from the top, phones only. A zero-height
          // sticky strip keeps it at the top while the sheet scrolls.
          <div aria-hidden className="sticky top-0 z-20 h-0 sm:hidden">
            <div {...dragProps} className="absolute left-1/2 top-0 flex h-5 w-24 -translate-x-1/2 touch-none justify-center pt-1.5">
              <span className="block h-[5px] w-9 rounded-full bg-[var(--label-quaternary)]" />
            </div>
          </div>
        )}
        <SheetContext.Provider value={{ dismiss, dragProps }}>{children}</SheetContext.Provider>
      </div>
      {asking && (
        <ActionSheet
          actions={[
            {
              label: t('web.common.discardChanges', 'Discard changes'),
              destructive: true,
              onSelect: () => {
                setAsking(false);
                close(true);
              },
            },
          ]}
          cancelLabel={t('web.common.keepEditing', 'Keep editing')}
          onCancel={() => setAsking(false)}
        />
      )}
    </div>,
    document.body,
  );
}

/* ── ActionSheet ────────────────────────────────────────────────── */

export interface SheetAction {
  label: string;
  onSelect: () => void;
  /** Red, and listed first. */
  destructive?: boolean;
}

/**
 * A short menu of choices for one moment (also exported from Sheets.tsx):
 * up to three 50px choices in one group, destructive ones first in red, then
 * "Cancel" (or `cancelLabel`) at 600 in its own group. It never scrolls.
 * Picking a choice calls its onSelect at once (the owner unmounts the sheet);
 * Cancel, Escape and the scrim leave over 250ms, then call onCancel.
 */
export function ActionSheet({
  title,
  actions,
  onCancel,
  cancelLabel,
}: {
  /** Optional: one line saying what the choices are about. */
  title?: string;
  actions: SheetAction[];
  onCancel: () => void;
  cancelLabel?: string;
}) {
  const { t } = useT();
  const titleId = useId();
  return (
    <Modal
      label={title ?? t('web.common.options', 'Options')}
      labelledBy={title ? titleId : undefined}
      onClose={onCancel}
      surface="none"
      size="compact"
    >
      <ActionSheetBody title={title} titleId={titleId} actions={actions} cancelLabel={cancelLabel ?? t('web.common.cancel', 'Cancel')} />
    </Modal>
  );
}

const actionRowCls =
  'flex min-h-[50px] w-full items-center justify-center px-4 py-3 text-center transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0';
const actionGroupCls =
  'overflow-hidden rounded-[var(--radius-group)] border border-[var(--group-border,transparent)] bg-[var(--bg-elevated)] shadow-[var(--shadow-sheet)]';

function ActionSheetBody({
  title,
  titleId,
  actions,
  cancelLabel,
}: {
  title?: string;
  titleId: string;
  actions: SheetAction[];
  cancelLabel: string;
}) {
  const sheet = useSheet();
  const ordered = [...actions.filter((a) => a.destructive), ...actions.filter((a) => !a.destructive)];
  return (
    <div className="flex flex-col gap-2">
      <div className={actionGroupCls}>
        {title && (
          <p id={titleId} className="border-b border-[var(--separator)] px-4 py-3 text-center text-footnote text-[var(--label-secondary)]">
            {title}
          </p>
        )}
        {ordered.map((a, i) => (
          <button
            key={i}
            type="button"
            className={`${actionRowCls} ${i > 0 ? 'border-t border-[var(--separator)]' : ''} ${
              a.destructive ? 'text-[var(--red)]' : 'text-[var(--tint)]'
            }`}
            onClick={a.onSelect}
          >
            {a.label}
          </button>
        ))}
      </div>
      <div className={actionGroupCls}>
        <button type="button" className={`${actionRowCls} font-semibold text-[var(--tint)]`} onClick={() => sheet?.dismiss()}>
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
