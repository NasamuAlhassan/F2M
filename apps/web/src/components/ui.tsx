import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ApiError, NO_SERVER_MESSAGE } from '../api';
import { useT, type Translate } from '../lib/i18n';
import { popNav } from '../lib/nav';
import { HOME_FOR, useCachedRole } from '../lib/session';
import { Glyph } from './engrave';

// D-060, F2M Apple-style (supersedes D-048). Component APIs stay frozen
// through the change: this file is the skin, pages are the layout. New
// primitives sit beside the old ones (grouped lists in list.tsx). Colours are
// var(--token) only; the few literal hexes here (grade fills, the toast's
// status circles) are fixed by DESIGN.md and hold on any theme.

/* ── Navigation direction ────────────────────────────────────────
   One source of truth in lib/nav.ts (markNav / pushNav / popNav); re-exported
   here so existing imports keep working. */
export { markNav, pushNav, popNav } from '../lib/nav';

/**
 * A titled group. The title is a prominent section header OUTSIDE the group
 * (Title 2, the Health "Highlights" pattern), aligned with the group's edge,
 * 8px above it; `actions` trail it (plain tint buttons, "See all"). Anything
 * after an em dash ("Dispatch queue — open requests on your routes") becomes
 * a Footnote line under the header, so existing titles read as title +
 * subtitle with no call-site edits. The body is a white group (.certificate):
 * 16px padding, 20px from 640px, no border, no shadow.
 */
export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  const [head, sub] = title ? title.split(/\s+—\s+/, 2) : [];
  return (
    <section className="mb-8">
      {(title || actions) && (
        <div className="mb-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
          {title && (
            <div className="min-w-0">
              <h2 className="text-title2 text-[var(--label)]">{head}</h2>
              {sub && (
                <p className="mt-0.5 text-footnote text-[var(--label-secondary)]">{sub.charAt(0).toUpperCase() + sub.slice(1)}</p>
              )}
            </div>
          )}
          {actions && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{actions}</div>}
        </div>
      )}
      <div className="certificate p-4 sm:p-5">{children}</div>
    </section>
  );
}

// The status hues (DESIGN.md, Status hues). Every state also carries a word
// (stateLabel) and, when it is moving now, the live dot, so colour is never
// the only signal.
type Tone = 'orange' | 'blue' | 'indigo' | 'green' | 'red' | 'gray';
const STATE_STYLE: Record<string, { tone: Tone; live?: boolean }> = {
  // contracts
  OFFERED: { tone: 'orange', live: true },
  ACCEPTED: { tone: 'blue' },
  FUNDS_HELD: { tone: 'orange' },
  PICKUP_CONFIRMED: { tone: 'indigo' },
  GRADED: { tone: 'indigo' },
  CLAIMED: { tone: 'red' },
  RECEIVED: { tone: 'green' },
  DISPUTED: { tone: 'red' },
  SETTLED: { tone: 'green' },
  DECLINED: { tone: 'gray' },
  EXPIRED: { tone: 'gray' },
  CANCELLED: { tone: 'red' },
  CANCELLED_REFUNDED: { tone: 'gray' },
  FUNDING_FAILED: { tone: 'red' },
  // delivery jobs
  REQUESTED: { tone: 'orange', live: true },
  NO_DRIVER: { tone: 'orange', live: true },
  ASSIGNED: { tone: 'blue' },
  PICKED_UP: { tone: 'indigo' },
  ARRIVED: { tone: 'indigo' },
  DELIVERED: { tone: 'green' },
  PAID: { tone: 'green' },
  // demands / matches / offers / payments / gradings / notifications
  open: { tone: 'orange', live: true },
  partially_matched: { tone: 'blue' },
  fulfilled: { tone: 'green' },
  proposed: { tone: 'orange' },
  offered: { tone: 'orange' },
  accepted: { tone: 'green' },
  declined: { tone: 'gray' },
  rejected: { tone: 'gray' },
  expired: { tone: 'gray' },
  superseded: { tone: 'gray' },
  withdrawn: { tone: 'gray' },
  pending: { tone: 'orange', live: true },
  sending: { tone: 'orange', live: true },
  successful: { tone: 'green' },
  failed: { tone: 'red' },
  completed: { tone: 'green' },
  resolved: { tone: 'green' },
  disputed: { tone: 'red' },
  sent: { tone: 'green' },
  delivered: { tone: 'green' },
  placing: { tone: 'orange', live: true },
  in_progress: { tone: 'blue' },
  no_answer: { tone: 'gray' },
  cancelled: { tone: 'red' },
  registered: { tone: 'orange', live: true },
  matched: { tone: 'orange' },
};

/**
 * The plain words for every state chip, one static t() call each so the
 * phrase extractor finds them all (keys web.state.<STATE>).
 */
function stateLabels(t: Translate): Record<string, string> {
  return {
    OFFERED: t('web.state.OFFERED', 'Offered'),
    ACCEPTED: t('web.state.ACCEPTED', 'Accepted'),
    FUNDS_HELD: t('web.state.FUNDS_HELD', 'Money held'),
    PICKUP_CONFIRMED: t('web.state.PICKUP_CONFIRMED', 'Collected'),
    GRADED: t('web.state.GRADED', 'Graded'),
    CLAIMED: t('web.state.CLAIMED', 'Problem reported'),
    RECEIVED: t('web.state.RECEIVED', 'Received'),
    DISPUTED: t('web.state.DISPUTED', 'Grade questioned'),
    SETTLED: t('web.state.SETTLED', 'Paid and closed'),
    DECLINED: t('web.state.DECLINED', 'Declined'),
    EXPIRED: t('web.state.EXPIRED', 'Expired'),
    CANCELLED: t('web.state.CANCELLED', 'Cancelled'),
    CANCELLED_REFUNDED: t('web.state.CANCELLED_REFUNDED', 'Refunded'),
    FUNDING_FAILED: t('web.state.FUNDING_FAILED', 'Payment did not go through'),
    REQUESTED: t('web.state.REQUESTED', 'Requested'),
    NO_DRIVER: t('web.state.noDriverYet', 'No driver yet'),
    ASSIGNED: t('web.state.ASSIGNED', 'Driver assigned'),
    PICKED_UP: t('web.state.PICKED_UP', 'On the road'),
    ARRIVED: t('web.state.ARRIVED', 'Arrived'),
    DELIVERED: t('web.state.DELIVERED', 'Delivered'),
    PAID: t('web.state.PAID', 'Paid'),
    open: t('web.state.open', 'Open'),
    partially_matched: t('web.state.partially_matched', 'Partly matched'),
    fulfilled: t('web.state.fulfilled', 'Fulfilled'),
    proposed: t('web.state.proposed', 'Proposed'),
    offered: t('web.state.offered', 'Offered'),
    accepted: t('web.state.accepted', 'Accepted'),
    declined: t('web.state.declined', 'Declined'),
    rejected: t('web.state.rejected', 'Declined'),
    expired: t('web.state.expired', 'Expired'),
    superseded: t('web.state.superseded', 'Replaced'),
    withdrawn: t('web.state.withdrawn', 'Withdrawn'),
    pending: t('web.state.pending', 'Pending'),
    sending: t('web.state.sending', 'Sending'),
    successful: t('web.state.successful', 'Paid'),
    failed: t('web.state.failed', 'Failed'),
    completed: t('web.state.completed', 'Completed'),
    resolved: t('web.state.resolved', 'Resolved'),
    disputed: t('web.state.disputed', 'Disputed'),
    sent: t('web.state.sent', 'Sent'),
    delivered: t('web.state.delivered', 'Delivered'),
    placing: t('web.state.placing', 'Calling'),
    in_progress: t('web.state.in_progress', 'In progress'),
    no_answer: t('web.state.no_answer', 'No answer'),
    cancelled: t('web.state.cancelled', 'Cancelled'),
    registered: t('web.state.registered', 'Listed'),
    matched: t('web.state.matched', 'Buyer found'),
  };
}

/** A state code in the person's words ("Money held"). Unknown codes are sentence-cased. */
export function stateLabel(state: string, t: Translate): string {
  return stateLabels(t)[state] ?? sentenceCase(state.replaceAll('_', ' '));
}

// Each hue's text on its own wash (4.94 to 5.49); gray is
// --label-secondary-strong on --fill (6.56 over white, 5.90 over grey).
const TONE_CLS: Record<Tone, string> = {
  orange: 'text-[var(--orange)] bg-[var(--orange-wash)]',
  blue: 'text-[var(--blue)] bg-[var(--blue-wash)]',
  indigo: 'text-[var(--indigo)] bg-[var(--indigo-wash)]',
  green: 'text-[var(--green)] bg-[var(--green-wash)]',
  red: 'text-[var(--red)] bg-[var(--red-wash)]',
  gray: 'text-[var(--label-secondary-strong)] bg-[var(--fill)]',
};

/** One case for every chip: "Settled", "Fulfilled", never SETTLED beside fulfilled. */
const sentenceCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/**
 * A state capsule in plain, translated words: at least 24px tall, Footnote
 * 600, the tone's colour on the tone's wash. States moving now keep a 6px live
 * dot in currentColor. The chip never wraps; let the cell around it wrap.
 * Pass `label` to override the words for one screen.
 */
// Success green always carries a check and a problem red a cross, beside the
// word (DESIGN.md: colour is never the only signal). Live states carry the dot.
const TONE_MARK: Record<Tone, string | null> = {
  orange: null,
  blue: null,
  indigo: null,
  green: 'check',
  red: 'cross',
  gray: null,
};

export function StateBadge({ state, label }: { state: string; label?: string }) {
  const { t } = useT();
  const style = STATE_STYLE[state] ?? { tone: 'gray' as const };
  return (
    <span
      className={`stamp inline-flex min-h-6 items-center gap-1.5 whitespace-nowrap px-2 py-0.5 text-footnote font-semibold ${TONE_CLS[style.tone]}`}
    >
      {style.live && <span aria-hidden className="ember inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-current" />}
      {!style.live && TONE_MARK[style.tone] && (
        <Glyph name={TONE_MARK[style.tone] as string} strokeWidth={2.25} className="h-3 w-3 shrink-0" />
      )}
      {label ?? stateLabel(state, t)}
    </span>
  );
}

/** A grade in words: "Grade A, best quality", "Rejected". For lines and screen readers. */
export function gradeWord(grade: string, t: Translate): string {
  if (grade === 'A') return t('web.grade.A', 'Grade A, best quality');
  if (grade === 'B') return t('web.grade.B', 'Grade B, good quality');
  if (grade === 'C') return t('web.grade.C', 'Grade C, fair quality');
  if (grade === 'REJECT') return t('web.grade.REJECT', 'Rejected');
  return t('web.grade.other', 'Grade {grade}', { grade });
}

/** Said wherever a grade is given or read: they are F2M's own, not a national standard's. */
export function gradeNote(t: Translate): string {
  return t('web.grade.note', 'These are F2M’s own grades, not Ghana Standards grades.');
}

/**
 * A/B/C/REJECT as a 28px filled circle with white 13/700 text. Every fill
 * holds white text above 5:1 in any theme (they are fixed, not tokens), and C
 * is a neutral grey, so a fair grade never reads as a rejection. The word
 * (gradeWord) goes to screen readers, unless `decorative`: use that where the
 * same words are written beside it, or they are read out twice.
 */
const GRADE_FILL: Record<string, string> = {
  A: 'bg-[#0F6D3A]', // 6.42
  B: 'bg-[#A84700]', // 5.89
  C: 'bg-[#6C6C70]', // 5.23
  REJECT: 'bg-[#C4001A]', // 6.25
};
export function GradeBadge({ grade, decorative = false }: { grade: string; decorative?: boolean }) {
  const { t } = useT();
  return (
    <span
      aria-hidden={decorative || undefined}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold leading-none text-white ${
        GRADE_FILL[grade] ?? GRADE_FILL.REJECT
      }`}
    >
      <span aria-hidden="true">{grade === 'REJECT' ? 'R' : grade}</span>
      {!decorative && <span className="sr-only">{gradeWord(grade, t)}</span>}
    </span>
  );
}

/**
 * A meter: a Footnote label, a 6px capsule track (--fill-strong) with a tint fill, and the value in Footnote 600 tabular.
 * `icon` leads the label; `note` replaces the 0.00 figure with words ("12 km", "80%").
 */
export function Bar({ value, label, icon, note }: { value: number; label: string; icon?: ReactNode; note?: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div className="flex items-center gap-3 text-footnote">
      <span className={`${icon ? 'flex w-28 items-center gap-1.5' : 'w-24'} shrink-0 text-[var(--label-secondary)]`}>
        {icon}
        {label}
      </span>
      <div className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-[var(--fill-strong)]">
        <div className="h-full rounded-full bg-[var(--tint-fill)]" style={{ width: `${pct}%` }} />
      </div>
      <span className="serial text-[var(--label)]">{note ?? value.toFixed(2)}</span>
    </div>
  );
}

/**
 * A labelled control: the label sits above it, always visible, Subhead 600 in
 * --label. Pass `group` when the label covers more than one control (an
 * implicit <label> only binds its FIRST labelable descendant, so a quantity
 * input beside its unit select would leave the select anonymous).
 */
export function Field({ label, children, group = false }: { label: string; children: ReactNode; group?: boolean }) {
  const inner = (
    <>
      <span className="mb-1.5 block text-subhead font-semibold text-[var(--label)]">{label}</span>
      {children}
    </>
  );
  if (group) {
    return (
      <div role="group" aria-label={label} className="block">
        {inner}
      </div>
    );
  }
  return <label className="block">{inner}</label>;
}

/**
 * A text field: 48px tall (44px under a mouse on a desk, via --field-h),
 * --radius-field, white, a 1px --border-control edge (3.44 on white, 3.08 on
 * grey: WCAG 1.4.11). Body text, never below 16px so iOS does not zoom.
 * Hover firms the edge; focus turns it tint and keeps the global ring;
 * aria-invalid turns it red. Placeholders are --label-secondary (index.css).
 */
export const inputCls =
  'min-h-[var(--field-h)] w-full rounded-field border border-[var(--border-control)] bg-[var(--bg-cell)] px-3 py-2 text-body text-[var(--label)] transition-[border-color] hover:border-[var(--label-secondary)] focus:border-[var(--tint)] aria-[invalid=true]:border-[var(--red)]';

/* ── Pressables ──────────────────────────────────────────────────
   Every button is a capsule with a sentence-case verb. One filled button per
   screen, at most two prominent ones.
   - Filled, tinted and gray buttons swap to their pressed colour and sink to
     97% (motion-safe). Plain buttons and links drop to 50% opacity.
   - Transitions name their properties and run on --dur-fast (Tailwind's bare
     transition default). `scale` is listed, not `transform`: Tailwind v4's
     scale-* utilities set the `scale` property.
   - Disabled fades to 40%, but a button waiting on the network sets aria-busy
     and keeps full strength (with a Spinner, see BusyLabel). */
const PRESS = 'transition-[background-color,scale] motion-safe:not-disabled:active:scale-[0.97] disabled:not-aria-busy:opacity-40';
const FILLED =
  'rounded-full bg-[var(--tint-fill)] text-headline text-[var(--on-tint)] not-disabled:hover:bg-[var(--tint-fill-hover)] not-disabled:active:bg-[var(--tint-pressed)]';
const PLAIN = 'transition-opacity hover:opacity-80 active:opacity-50';

/** Filled: --tint-fill, white Headline (17/600; 19 at xl), 44px. The one primary action on a screen. */
export const btnCls = `min-h-11 px-5 py-2 ${FILLED} ${PRESS}`;
/** Filled, large: 50px, full width. Phones, sheets and status cards. */
export const btnLargeCls = `inline-flex min-h-[50px] w-full items-center justify-center gap-2 px-6 py-3 text-center ${FILLED} ${PRESS}`;
/** Tinted: --tint-wash with --tint-strong text (5.48). The secondary emphasis ("Answer", "Message", "Add photo"). */
export const btnTintedCls = `min-h-11 rounded-full bg-[var(--tint-wash)] px-5 py-2 text-headline text-[var(--tint-strong)] not-disabled:hover:bg-[var(--tint-wash-pressed)] not-disabled:active:bg-[var(--tint-wash-pressed)] ${PRESS}`;
/** Gray: --fill with --label text. "Not yet", "Cancel", "Retry" and other neutral second actions. */
export const btnGhostCls = `min-h-11 rounded-full bg-[var(--fill)] px-5 py-2 text-headline text-[var(--label)] not-disabled:hover:bg-[var(--fill-strong)] not-disabled:active:bg-[var(--fill-strong)] ${PRESS}`;
/** The gray button by its D-060 name (same string as btnGhostCls). */
export const btnGrayCls = btnGhostCls;
/**
 * The filled button for a step that cannot be undone or that refuses something
 * (decline an offer, cancel): --red-fill with white text (6.25; 5.38 in dark
 * mode, where --red itself is too light for white). Only as the
 * confirm button inside a ConfirmSheet with tone="danger", never a first tap.
 */
export const btnDangerCls = `min-h-11 rounded-full bg-[var(--red-fill)] px-5 py-2 text-headline text-white not-disabled:hover:bg-[var(--red-pressed)] not-disabled:active:bg-[var(--red-pressed)] ${PRESS}`;
/**
 * Small gray pill (Open, Matches, Copy link, Call): Subhead 600. 44px on
 * touch; 34px under a mouse on a desk, with the target kept at 44px by a
 * pseudo-element.
 */
export const pillCls = `relative inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-[var(--fill)] px-3.5 text-subhead font-semibold text-[var(--label)] not-disabled:hover:bg-[var(--fill-strong)] not-disabled:active:bg-[var(--fill-strong)] lg:pointer-fine:min-h-[34px] lg:pointer-fine:before:absolute lg:pointer-fine:before:inset-x-0 lg:pointer-fine:before:-inset-y-[5px] ${PRESS}`;
/** The filled twin of pillCls, for the one forward action in a row. */
export const pillSolidCls = `relative inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-[var(--tint-fill)] px-3.5 text-subhead font-semibold text-[var(--on-tint)] not-disabled:hover:bg-[var(--tint-fill-hover)] not-disabled:active:bg-[var(--tint-pressed)] lg:pointer-fine:min-h-[34px] lg:pointer-fine:before:absolute lg:pointer-fine:before:inset-x-0 lg:pointer-fine:before:-inset-y-[5px] ${PRESS}`;
/**
 * Close: a 30px --fill circle inside a 44px target (the background is clipped
 * to the padded content box). Put a 12px cross in it and an aria-label:
 * `<button className={closeBtnCls} aria-label={t('web.common.close', 'Close')}><Glyph name="cross" strokeWidth={2.25} className="h-3 w-3" /></button>`.
 */
export const closeBtnCls =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--fill)] bg-clip-content p-[7px] text-[var(--label-secondary-strong)] transition-[background-color,scale] hover:bg-[var(--fill-strong)] active:bg-[var(--fill-strong)] motion-safe:active:scale-[0.97]';
/** Plain: a text button in --tint (Body). On a bar, override the colour with text-[var(--tint-strong)]. */
export const quietBtnCls = `inline-flex min-h-11 items-center justify-center rounded-full px-3 text-body text-[var(--tint)] ${PLAIN}`;
/** Destructive, plain: --red text (5.44 on a fill over white). Menus, action sheets, "Log out". */
export const destructiveTextCls = `inline-flex min-h-11 items-center justify-center rounded-full px-3 text-body text-[var(--red)] ${PLAIN}`;
/**
 * Back: a 22px chevron (2px stroke) plus the parent's short name, in --tint
 * (--tint-strong on a bar), Body, 44px target. Give the link
 * aria-label="Back to Contracts". PageHeader's `back` renders one for you.
 */
export const backLinkCls = `-ml-2 mb-1 inline-flex min-h-11 items-center gap-0.5 rounded-full pl-0.5 pr-2 text-body text-[var(--tint)] ${PLAIN}`;
/**
 * An icon-only round button: 44×44 target, a --highlight circle when pressed.
 * The glyph colour is the call site's: --label in bars, --tint in content.
 * Give it an aria-label.
 */
export const iconBtnCls =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-[background-color] hover:bg-[var(--fill)] active:bg-[var(--highlight)]';
/** Money in running text: --label, 600, tabular. The state's colour belongs to its chip, never the figure. */
export const moneySmCls = 'serial font-semibold text-[var(--label)]';
/**
 * The search field: a 44px --fill capsule, 17px text, 16px padding. Put an
 * 18px search Glyph before it in --label-secondary-strong with pl-10.
 * Placeholder --label-secondary-strong (5.90 on a fill over grey). No border
 * except in more contrast (--search-border).
 */
export const searchInputCls =
  'h-11 w-full rounded-full border border-[var(--search-border)] bg-[var(--fill)] px-4 text-body text-[var(--label)] placeholder:text-[var(--label-secondary-strong)]';
/**
 * An inline link in running text: always underlined (WCAG 1.4.1), 1px at 35%
 * (full in more contrast), solid on hover and focus. Set the colour at the
 * call site (--tint). A standalone link row uses a trailing chevron instead.
 */
export const textLinkCls =
  'underline decoration-[var(--link-underline)] decoration-1 underline-offset-[0.2em] transition-[color,text-decoration-color,opacity] hover:decoration-current focus-visible:decoration-current active:opacity-50';
/**
 * A bigger invisible target for a small inline control (a link in a dense
 * row) without changing the layout: a pseudo-element 14px above and below,
 * 8px to the sides, so a 16px line becomes a 44px target.
 */
export const hitAreaCls = 'relative before:absolute before:-inset-x-2 before:-inset-y-3.5';
/** A whole row that is one link: --highlight at once on press, fading out over 300ms. */
export const rowLinkCls =
  'transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0';
/**
 * One choice in a stacked list (vehicle, language): a plain row; the chosen
 * one gets a trailing --tint check (drawn in CSS, so call sites need no
 * change). No wash and no size change. The button's aria-pressed (or the
 * radio inside it) carries the state to screen readers.
 */
export function choiceCls(on: boolean): string {
  return `relative flex min-h-[var(--row-min)] w-full items-center gap-3 rounded-field px-4 py-3 text-left text-body text-[var(--label)] transition-colors duration-[var(--dur-highlight)] not-disabled:hover:bg-[var(--fill)] not-disabled:active:bg-[var(--highlight)] not-disabled:active:duration-0 disabled:opacity-40 ${
    on
      ? "after:ml-auto after:mr-1.5 after:-mt-1 after:block after:h-3.5 after:w-2 after:shrink-0 after:rotate-45 after:border-b-[2.5px] after:border-r-[2.5px] after:border-[var(--tint)] after:content-['']"
      : ''
  }`;
}

/**
 * An inline error notice: --red-wash, --radius-notice, a 20px AlertMark in
 * --red, the message in Subhead --label (red paragraphs are hard to read in
 * sun). role="alert" announces it the moment it appears; the trailing 44px
 * cross dismisses it, so the message stays selectable and copyable.
 */
export function ErrorStamp({ message, onDismiss, className = '' }: { message: string; onDismiss?: () => void; className?: string }) {
  const { t } = useT();
  return (
    <div
      role="alert"
      className={`flex items-center gap-3 rounded-notice bg-[var(--red-wash)] py-3 pl-4 text-subhead text-[var(--label)] ${
        onDismiss ? 'pr-1' : 'pr-4'
      } ${className}`}
    >
      <AlertMark className="h-5 w-5 self-start text-[var(--red)]" />
      <span className="min-w-0 flex-1">{message}</span>
      {onDismiss && (
        <button
          type="button"
          aria-label={t('web.common.dismissError', 'Dismiss error')}
          className="-my-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--label-secondary-strong)] transition-[background-color] hover:bg-[var(--fill)] active:bg-[var(--highlight)]"
          onClick={onDismiss}
        >
          <Glyph name="cross" strokeWidth={2} className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/* ── Errors in words ────────────────────────────────────────────── */

/** True for a failure that may pass on its own: no answer, a timeout, or a server fault. */
export function isRetryable(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  return err.status === 0 || err.status >= 500 || err.code === 'SERVER';
}

/**
 * Any thrown thing as one plain, translated sentence for an ErrorStamp, a
 * sheet's error line or a toast. Never shows "Failed to fetch" or a status code.
 * - no connection: "Could not reach F2M. Check your connection and try again."
 * - timeout: "The network is slow. Try again."
 * - server fault: "F2M had a problem. Nothing was changed. Try again in a minute."
 * - sign-in ended (401): "Your sign-in has ended. Sign in again to carry on."
 * - a 4xx with the server's own words: those words
 * - anything else: `fallback`
 */
export function errorText(err: unknown, t: Translate, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.code === 'NETWORK') return t('web.common.errNetwork', 'Could not reach F2M. Check your connection and try again.');
    if (err.code === 'TIMEOUT') return t('web.common.errTimeout', 'The network is slow. Try again.');
    if (err.code === 'SERVER' || err.status >= 500)
      return t('web.common.errServer', 'F2M had a problem. Nothing was changed. Try again in a minute.');
    if (err.status === 0) return t('web.common.errNetwork', 'Could not reach F2M. Check your connection and try again.');
    if (err.code === 'AUTH' || err.status === 401) return t('web.common.errAuth', 'Your sign-in has ended. Sign in again to carry on.');
    if (err.status >= 400 && err.message && err.message !== NO_SERVER_MESSAGE) return err.message;
  }
  return fallback;
}

/** errorText bound to the current language: `const say = useErrorText(); say(err, t('…', 'Could not save that.'))`. */
export function useErrorText(): (err: unknown, fallback: string) => string {
  const { t } = useT();
  return (err, fallback) => errorText(err, t, fallback);
}

/**
 * The gap between "still loading" and "gave up". `if (!data) return 'Loading…'`
 * cannot tell them apart, so a 404 from a stale link — or any exhausted retry —
 * used to spin forever with no way back. Pages hand this their query's flags
 * (and its `error`) and get an honest answer:
 * - 403/404: "This is not on your account, or the link is old." and a way home, no retry;
 * - no connection, timeout, 5xx: the errorText wording and a Retry;
 * - another 4xx: the server's words, no retry.
 */
export function LoadGate({
  isError,
  error,
  onRetry,
  label,
  retrying = false,
}: {
  isError: boolean;
  /** The query's error, so a dead link is told apart from a weak signal. */
  error?: unknown;
  onRetry: () => void;
  /** What is loading, translated, as it reads after "Loading": "this contract". */
  label?: string;
  /** The retry is in flight (the query's isFetching): the button says so. */
  retrying?: boolean;
}) {
  const { t } = useT();
  const role = useCachedRole();
  const what = label ?? t('web.loadgate.thisPage', 'this page');
  if (!isError) return <Skeleton lines={4} label={t('web.loadgate.loading', 'Loading {label}', { label: what })} />;
  if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
    return (
      <EmptyState
        compact
        icon={<Glyph name="document" />}
        title={t('web.loadgate.notYours', 'This is not on your account, or the link is old.')}
        action={
          <Link to={role ? HOME_FOR[role] : '/'} className={`${btnTintedCls} inline-flex items-center`}>
            {t('web.loadgate.home', 'Go to your home page')}
          </Link>
        }
      />
    );
  }
  const couldNot = t('web.loadgate.failed', 'Could not load {label}.', { label: what });
  const retry = error === undefined || isRetryable(error);
  const detail = error === undefined ? null : errorText(error, t, '');
  return (
    <div className="flex flex-wrap items-center gap-3" role="status">
      <p className="text-footnote text-[var(--label-secondary)]">
        {couldNot}
        {detail ? ` ${detail}` : ''}
      </p>
      {retry && (
        <button type="button" className={btnGhostCls} onClick={onRetry} disabled={retrying} aria-busy={retrying || undefined}>
          <BusyLabel busy={retrying} label={t('web.common.retry', 'Retry')} busyLabel={t('web.common.retrying', 'Retrying…')} />
        </button>
      )}
    </div>
  );
}

/**
 * Wide ledgers scroll inside their own frame on narrow paper — the page canvas
 * never scrolls sideways. minWidth keeps the columns breathing room instead of
 * letting w-full crush them into the viewport.
 */
export function TableScroll({ children, minWidth }: { children: ReactNode; minWidth: number }) {
  return (
    <div className="overflow-x-auto">
      <div style={{ minWidth }}>{children}</div>
    </div>
  );
}

// Desk ledgers only (640px and up; phones get grouped rows). Put the table in
// a group (.certificate). Heads: Footnote 600 --label-secondary, sentence
// case, over a --separator line. Rows 52px, Callout, hairline separators.
// Money columns: right-aligned and tabular (numCls).
export const tableCls = 'w-full text-left text-callout text-[var(--label)]';
export const thCls = 'border-b border-[var(--separator)] px-3 py-2.5 text-left align-bottom text-footnote font-semibold text-[var(--label-secondary)]';
export const tdCls = 'h-[52px] border-b border-[var(--separator)] px-3 py-2 align-middle';
export const numCls = 'serial';

// Selectable rows (filters, route lists) that carry their own checkbox or
// radio, which shows the state: plain rows, no wash, no weight change.
export const rowOnCls = 'text-[var(--label)] hover:bg-[var(--fill)] active:bg-[var(--highlight)]';
export const rowOffCls = 'text-[var(--label)] hover:bg-[var(--fill)] active:bg-[var(--highlight)]';

/**
 * Loading: row-shaped capsule bars of --fill-strong (a title at 60%, a
 * subtitle at 40%) that appear after 150ms and pulse in opacity (index.css).
 * `label` says what is loading ("Loading your sales").
 */
export function Skeleton({ lines = 3, label }: { lines?: number; label?: string }) {
  const { t } = useT();
  return (
    <div role="status" aria-label={label ?? t('web.common.loading', 'Loading')} className="flex flex-col gap-2">
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          className={`skeleton rounded-full ${i % 2 === 0 ? 'h-4' : 'mb-2 h-3'}`}
          style={{ width: i % 2 === 0 ? '60%' : '40%' }}
        />
      ))}
    </div>
  );
}

/**
 * Nothing here yet (ContentUnavailableView): no box and no frame, centred. A
 * 48px outline glyph in --label-secondary (pass any Glyph; it is sized here),
 * the title in Title 2, the body in Subhead --label-secondary (320px max),
 * and at most one btnTintedCls action. `compact`: a 32px glyph and a Headline
 * title. Search: title 'No results for "yam"', body "Check the spelling or
 * try another town."
 */
export function EmptyState({
  icon,
  title,
  body,
  action,
  compact = false,
}: {
  icon?: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`flex flex-col items-center text-center ${compact ? 'gap-1.5 px-4 py-6' : 'gap-2 px-6 py-12'}`}>
      {icon && (
        <span
          aria-hidden="true"
          className={`mb-1 flex items-center justify-center text-[var(--label-secondary)] [&_svg]:h-full [&_svg]:w-full ${
            compact ? 'h-8 w-8' : 'h-12 w-12'
          }`}
        >
          {icon}
        </span>
      )}
      <p className={`max-w-md text-balance text-[var(--label)] ${compact ? 'text-headline' : 'text-title2'}`}>{title}</p>
      {body && <div className="max-w-[320px] text-subhead text-[var(--label-secondary)]">{body}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** Good morning / afternoon / evening, by the person's own clock. */
export function partOfDay(d = new Date()): 'morning' | 'afternoon' | 'evening' {
  const h = d.getHours();
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
}

/** The greeting in the person's language. Static keys, so i18n:extract finds all three. */
export function greetingFor(t: (key: string, english: string) => string, d = new Date()): string {
  const p = partOfDay(d);
  if (p === 'morning') return t('web.greeting.morning', 'Good morning');
  if (p === 'afternoon') return t('web.greeting.afternoon', 'Good afternoon');
  return t('web.greeting.evening', 'Good evening');
}

/* ── The page header ─────────────────────────────────────────────
   Every page renders one PageHeader. It hands its title and back target to
   the app chrome through PageChromeContext, so the nav bar can show the
   back link and, once the large title has scrolled under the bar, the inline
   title. Layout provides the context:
     const [chrome, setChrome] = useState<PageChrome | null>(null);
     <PageChromeContext.Provider value={setChrome}>…</PageChromeContext.Provider>
   With no provider (public pages, or before Layout reads it), PageHeader
   draws its own back link above the title. */

export interface PageChrome {
  /** Which PageHeader set this (its useId), so a leaving page never clears the next one's title. */
  owner: string;
  title: string;
  back: { to: string; label: string; state?: unknown } | null;
  /** True once the large title has scrolled under the bar: show the inline title. */
  titleInBar: boolean;
}

export const PageChromeContext = createContext<Dispatch<SetStateAction<PageChrome | null>> | null>(null);

/**
 * The top of a page: an optional kicker in Subhead 600 --label-secondary (the
 * home greeting, "Good afternoon, Ama"), the <h1> in Large Title --label
 * (left-aligned, balanced, wrapping and never truncated), the optional actions
 * in the title row (at most one filled), then an optional summary in Body at
 * 1.47 leading that leads with what is waiting. 8px above, 16px below.
 * Titles are section names of 15 characters or fewer in English ("Orders",
 * "Seller desk", "Dispatch board"), never "Farm to Market".
 */
export function PageHeader({
  title,
  kicker,
  summary,
  actions,
  back,
  className = '',
}: {
  title: string;
  kicker?: ReactNode;
  summary?: ReactNode;
  actions?: ReactNode;
  back?: { to: string; label: string; state?: unknown };
  className?: string;
}) {
  const { t } = useT();
  const setChrome = useContext(PageChromeContext);
  const owner = useId();
  const sentinel = useRef<HTMLDivElement | null>(null);
  const [scrolledPast, setScrolledPast] = useState(false);

  // The sentinel sits under the title: once it passes under the bar, the bar
  // shows the title. The bar's real height is measured (the phone nav bar is
  // 44px plus the top safe area, about 91px on a notched iPhone; the desk
  // toolbar is 52px), and re-measured on resize and rotation.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    let io: IntersectionObserver | null = null;
    let lastMargin = -1;
    const build = () => {
      const bar = document.querySelector<HTMLElement>('header.vt-header');
      const h = bar ? Math.round(bar.getBoundingClientRect().height) : 0;
      const margin = h > 0 ? h : 60;
      if (margin === lastMargin && io) return;
      lastMargin = margin;
      io?.disconnect();
      io = new IntersectionObserver(
        ([e]) => {
          if (!e) return;
          const top = e.rootBounds?.top ?? 0;
          setScrolledPast(!e.isIntersecting && e.boundingClientRect.top < top);
        },
        { rootMargin: `-${margin}px 0px 0px 0px` },
      );
      io.observe(el);
    };
    build();
    window.addEventListener('resize', build);
    return () => {
      window.removeEventListener('resize', build);
      io?.disconnect();
    };
  }, []);

  const backTo = back?.to;
  const backLabel = back?.label;
  // A new object each render: compared by what it holds, so the effect does not loop.
  const backState = back?.state === undefined ? undefined : JSON.stringify(back.state);
  useEffect(() => {
    if (!setChrome) return;
    setChrome({
      owner,
      title,
      back: backTo && backLabel ? { to: backTo, label: backLabel, state: backState && JSON.parse(backState) } : null,
      titleInBar: scrolledPast,
    });
  }, [setChrome, owner, title, backTo, backLabel, backState, scrolledPast]);
  useEffect(
    () => () => {
      setChrome?.((cur) => (cur?.owner === owner ? null : cur));
    },
    [setChrome, owner],
  );

  return (
    <header className={`page-header pb-4 pt-2 ${className}`}>
      {back && !setChrome && (
        <Link
          to={back.to}
          state={back.state}
          viewTransition
          onClick={popNav}
          aria-label={t('web.common.backTo', 'Back to {place}', { place: back.label })}
          className={backLinkCls}
        >
          <Glyph name="chevronLeft" strokeWidth={2} className="h-[22px] w-[22px]" />
          {back.label}
        </Link>
      )}
      {kicker && <p className="text-subhead font-semibold text-[var(--label-secondary)]">{kicker}</p>}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <h1 className="min-w-0 break-words text-large-title text-[var(--label)]">{title}</h1>
        {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
      </div>
      <div ref={sentinel} aria-hidden="true" className="h-px" />
      {summary && <div className="mt-2 max-w-2xl text-body leading-relaxed text-[var(--label)]">{summary}</div>}
    </header>
  );
}

/**
 * The top of a home screen, now a PageHeader (props unchanged): the greeting
 * with the first name is the title, then what is waiting, then the action.
 * Page streams move to PageHeader with the greeting as the kicker and the
 * section name ("Seller desk") as the title.
 */
export function Greeting({
  greeting,
  name,
  summary,
  action,
}: {
  greeting: string;
  name: string;
  summary: ReactNode;
  action?: ReactNode;
}) {
  return <PageHeader title={name ? `${greeting}, ${name.split(/\s+/)[0]}` : greeting} summary={summary} actions={action} />;
}

/* ── Toasts: the "it worked" moment ─────────────────────────────
   A tiny module-level queue so any mutation can say what just happened
   (`toast('Your maize is on the market')`) without threading context. */
type ToastItem = { id: number; message: string; tone: 'success' | 'info' | 'error' };
let toastSeq = 0;
const toastListeners = new Set<(t: ToastItem) => void>();
export function toast(message: string, tone: ToastItem['tone'] = 'success'): void {
  const item = { id: ++toastSeq, message, tone };
  toastListeners.forEach((fn) => fn(item));
}

/**
 * Renders into document.body, outside #root, so a toast is still announced
 * while a dialog has made the page inert. A toast stays longer the more it
 * says (4s plus about 1s per 20 characters), waits while the pointer or
 * keyboard focus is on it (WCAG 2.2.1), and fades out instead of vanishing.
 */
export function Toaster() {
  const { t: tr } = useT();
  const [items, setItems] = useState<Array<ToastItem & { leaving?: boolean }>>([]);
  const [paused, setPaused] = useState(false);
  const remaining = useRef(new Map<number, number>());

  useEffect(() => {
    const onToast = (t: ToastItem) => {
      remaining.current.set(t.id, 4000 + Math.ceil(t.message.length / 20) * 1000);
      setItems((cur) => [...cur.slice(-2), t]);
    };
    toastListeners.add(onToast);
    return () => {
      toastListeners.delete(onToast);
    };
  }, []);

  // One clock for all toasts; it simply does not tick while paused.
  useEffect(() => {
    if (paused || items.length === 0) return;
    const step = 250;
    const id = window.setInterval(() => {
      const done: number[] = [];
      remaining.current.forEach((ms, key) => {
        const next = ms - step;
        if (next <= 0) done.push(key);
        remaining.current.set(key, next);
      });
      if (done.length === 0) return;
      done.forEach((key) => remaining.current.delete(key));
      setItems((cur) => cur.map((x) => (done.includes(x.id) ? { ...x, leaving: true } : x)));
      window.setTimeout(() => setItems((cur) => cur.filter((x) => !done.includes(x.id))), 220);
    }, step);
    return () => window.clearInterval(id);
  }, [paused, items.length]);

  const dismiss = (id: number) => {
    remaining.current.delete(id);
    setItems((cur) => cur.filter((x) => x.id !== id));
  };

  return createPortal(
    <div
      // The visible toasts are not a live region: their Close buttons would be
      // read out after every message. The sr-only region below says the
      // words alone, once each.
      // A --hud capsule above the tab bar (8px over it), or 24px from the bottom on a desk.
      className="toaster pointer-events-none fixed inset-x-0 bottom-[max(1rem,calc(var(--tabbar-h,0px)+8px+env(safe-area-inset-bottom)))] z-50 flex flex-col items-center gap-2 px-4 lg:bottom-6"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {items.map((t) => (
        <div
          key={t.id}
          // White 15/500 on --hud (17.01). A leading 28px circle in the
          // journal's own filled colours, which stay mid-tone in light and
          // dark so they show on the dark HUD in both: success --tint-fill
          // with a white check, error --red-fill with a white "!" (each
          // pair in tokens.test.ts), info white with a dark bell. A
          // trailing 44px Close.
          className={`${t.leaving ? 'toast-out' : 'toast-in'} pointer-events-auto flex min-h-[52px] max-w-md items-center gap-3 rounded-[26px] bg-[var(--hud)] py-1 pl-3 pr-1 text-subhead font-medium text-white shadow-[var(--shadow-raised)]`}
        >
          <span
            aria-hidden
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
              t.tone === 'error'
                ? 'bg-[var(--red-fill)] text-white'
                : t.tone === 'success'
                  ? 'bg-[var(--tint-fill)] text-[var(--on-tint)]'
                  : 'bg-white text-black'
            }`}
          >
            {t.tone === 'error' ? (
              <span className="text-[17px] font-bold leading-none">!</span>
            ) : (
              <Glyph name={t.tone === 'success' ? 'check' : 'bell'} strokeWidth={t.tone === 'success' ? 2.5 : 2} className="h-4 w-4" />
            )}
          </span>
          <span className="min-w-0 flex-1 py-1.5">{t.message}</span>
          <button
            type="button"
            aria-label={tr('web.toast.close', 'Close')}
            onClick={() => dismiss(t.id)}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white transition-[background-color] hover:bg-white/15 active:bg-white/25"
          >
            <Glyph name="cross" strokeWidth={2} className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <div aria-live="polite" aria-atomic="false" className="sr-only">
        {items.map((t) => (
          <p key={t.id}>{t.message}</p>
        ))}
      </div>
    </div>,
    document.body,
  );
}

/**
 * A figure and its caption, left-aligned: the value in Title 2 tabular
 * --label, the caption in Footnote --label-secondary, sentence case. `accent`
 * is kept for old call sites and no longer changes the colour.
 */
export function Stat({ value, caption }: { value: ReactNode; caption: string; accent?: boolean }) {
  return (
    <div className="min-w-0 text-left">
      <div className="serial text-title2 text-[var(--label)]">{value}</div>
      <div className="text-footnote text-[var(--label-secondary)]">{caption}</div>
    </div>
  );
}

/* ── Form helpers ────────────────────────────────────────────────
   One way to build a form: a visible label above its control, a hint under
   it, and an error right under the control it belongs to. Errors are shown
   on blur and on submit, never while someone is still typing. */

/** The control skin for form fields: inputCls; a red edge while aria-invalid, even when focused. */
export const fieldCls = `${inputCls} aria-[invalid=true]:focus:border-[var(--red)]`;

/**
 * A field with text before or after the value ("GHS [ 250 ] per 50 kg bag"),
 * inside the same 48px field: put affixInputCls on the input and
 * affixTextCls on the words. The focus ring is drawn on the wrapper.
 */
export const affixWrapCls =
  'flex min-h-[var(--field-h)] w-full items-center rounded-field border border-[var(--border-control)] bg-[var(--bg-cell)] text-[var(--label)] transition-[border-color] hover:border-[var(--label-secondary)] focus-within:border-[var(--tint)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--tint)] has-[[aria-invalid=true]]:border-[var(--red)]';
export const affixInputCls =
  'serial w-full min-w-0 flex-1 self-stretch bg-transparent px-3 py-2 text-body text-[var(--label)] focus:outline-none';
export const affixTextCls = 'shrink-0 whitespace-nowrap text-body text-[var(--label-secondary)]';

/**
 * id, aria-invalid and aria-describedby for a control. Pass the ids of any
 * hint lines; the error line (`${id}-error`, rendered by FormField/FieldError)
 * is added only while there is an error.
 */
export function fieldAria(
  id: string,
  error?: string | null,
  ...describedBy: Array<string | false | null | undefined>
): { id: string; 'aria-invalid': true | undefined; 'aria-describedby': string | undefined } {
  const ids = [error ? `${id}-error` : null, ...describedBy].filter(Boolean).join(' ');
  return { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': ids || undefined };
}

/** A small spinner beside a button's label while a request is in flight. Static when motion is reduced. */
export function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={`shrink-0 motion-safe:animate-spin ${className}`}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * A button label that keeps its words while busy ("Signing in…") with a
 * spinner beside them. Leave out busyLabel to keep the same words. Pair it
 * with aria-busy on the button, which keeps the button at full strength
 * (btnCls only fades a disabled button that is not busy).
 */
export function BusyLabel({ busy, label, busyLabel }: { busy: boolean; label: ReactNode; busyLabel?: ReactNode }) {
  return (
    <span className="inline-flex items-center justify-center gap-2">
      {busy && <Spinner />}
      {busy ? (busyLabel ?? label) : label}
    </span>
  );
}

/** The "!" in a circle that leads every error line. */
export function AlertMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className={`shrink-0 ${className}`}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5" />
      <circle cx="12" cy="16.5" r="0.6" fill="currentColor" />
    </svg>
  );
}

/**
 * The error line under one field. Always in the DOM (empty and hidden when
 * there is no error) so the polite live region announces a message the
 * moment it appears on blur.
 */
export function FieldError({ id, message }: { id: string; message?: string | null }) {
  return (
    <p
      id={id}
      aria-live="polite"
      className={message ? 'mt-1.5 flex items-start gap-1.5 text-footnote font-medium text-[var(--red)]' : 'sr-only'}
    >
      {message && (
        <>
          <AlertMark className="mt-px h-4 w-4" />
          <span>{message}</span>
        </>
      )}
    </p>
  );
}

/**
 * A labelled field with an explicit for/id link, so the hint and the error
 * stay outside the label (and out of the control's name). Give the control
 * `{...fieldAria(id, error, hint && `${id}-hint`)}`.
 */
export function FormField({
  id,
  label,
  hint,
  error,
  optional,
  children,
  className = '',
}: {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  /** Shown at the right of the label, e.g. "Optional". */
  optional?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2 text-subhead font-semibold text-[var(--label)]">
        <span>{label}</span>
        {optional && <span className="font-normal text-[var(--label-secondary)]">{optional}</span>}
      </label>
      {children}
      <FieldError id={`${id}-error`} message={error} />
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-footnote text-[var(--label-secondary)]">
          {hint}
        </p>
      )}
    </div>
  );
}

/** A group of controls under one visible name (radios, a number with its unit). */
export function FieldSet({
  id,
  legend,
  hint,
  error,
  children,
  className = '',
}: {
  id: string;
  legend: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
}) {
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return (
    <fieldset id={id} aria-describedby={describedBy || undefined} className={`m-0 min-w-0 border-0 p-0 ${className}`}>
      <legend className="mb-1.5 p-0 text-subhead font-semibold text-[var(--label)]">{legend}</legend>
      {children}
      <FieldError id={`${id}-error`} message={error} />
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-footnote text-[var(--label-secondary)]">
          {hint}
        </p>
      )}
    </fieldset>
  );
}

/**
 * One choice in a radio group, as a plain row (put the rows in a ListSection
 * or a group): the whole row is the tap target, the native radio stays in the
 * tab order (arrow keys move between choices), and the picked row shows a
 * trailing --tint checkmark, so the choice never rests on colour alone. Rows
 * after the first get an inset hairline above them.
 */
export function RadioCard({
  name,
  value,
  checked,
  onChange,
  title,
  detail,
  icon,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  title: ReactNode;
  detail?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <label
      className={`relative flex min-h-[var(--row-min)] cursor-pointer items-center gap-3 px-4 py-3 transition-colors duration-[var(--dur-highlight)] before:pointer-events-none before:absolute before:right-0 before:top-0 before:h-px before:bg-[var(--separator)] first:before:hidden hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0 has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-[var(--tint)] ${
        icon ? 'before:left-[58px]' : 'before:left-4'
      }`}
    >
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} className="sr-only" />
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block text-body text-[var(--label)]">{title}</span>
        {detail && <span className="block text-subhead text-[var(--label-secondary)]">{detail}</span>}
      </span>
      <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--tint)]">
        {checked && <Glyph name="check" strokeWidth={2.25} className="h-5 w-5" />}
      </span>
    </label>
  );
}

function EyeMark({ crossed }: { crossed: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-5 w-5">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
      {crossed && <path d="M4 4l16 16" />}
    </svg>
  );
}

/**
 * A password box with a show/hide toggle. The toggle is a pressed/unpressed
 * button with one fixed name ("Show password"), the pattern screen readers
 * announce cleanly ("Show password, toggle button, pressed"). The type flips
 * between password and text, so autocomplete (current-password /
 * new-password) and password managers keep working; Edge's own reveal eye is
 * hidden so there are never two.
 */
export function PasswordInput({
  showLabel,
  className = '',
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & { id: string; showLabel: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        {...props}
        type={shown ? 'text' : 'password'}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={`${fieldCls} pr-12 [&::-ms-reveal]:hidden ${className}`}
      />
      <button
        type="button"
        aria-label={showLabel}
        aria-pressed={shown}
        aria-controls={props.id}
        onClick={() => setShown((s) => !s)}
        className={`${iconBtnCls} absolute right-0.5 top-1/2 -translate-y-1/2 text-[var(--label-secondary-strong)]`}
      >
        <EyeMark crossed={shown} />
      </button>
    </div>
  );
}
