import { useId, type ReactNode } from 'react';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';
import { ActionSheet, Modal, useSheet, type SheetAction } from './Modal';
import { btnCls, btnDangerCls, btnGhostCls, BusyLabel, ErrorStamp } from './ui';

export { ActionSheet, type SheetAction };

/**
 * The shared sheets (D-060, DESIGN.md "Sheets"): a floating bottom sheet on
 * phones and a 540px form sheet from 640px, all on the Modal dialog stack, so
 * Escape closes only the topmost one.
 *
 * - SheetFrame: any form or detail in a sheet. A 52px header (the title in
 *   Headline, centred, with Close trailing), the body, and an optional
 *   `footer` pinned at the bottom for the form's primary action.
 * - ConfirmSheet: the one gate for money, consent and anything that cannot be
 *   undone. Say who, what and how much in `summary`.
 * - SuccessSheet: the end of a money moment, with a drawn tick.
 * - SummaryRows: label/value rows in an inset group, with an optional total.
 * - ActionSheet: a short menu of choices (from Modal.tsx).
 *
 * Every Close, "Not yet" and "Done" here leaves through useSheet().dismiss, so
 * the panel animates out (250ms) and the dirty guard runs before onClose.
 */

/**
 * The large-button modifier, composed on top of btnCls / btnGhostCls /
 * btnDangerCls: 50px tall, full width on phones, side by side on desk.
 * Same geometry as ui.tsx btnLargeCls (btnCls + min-h-[50px] w-full px-6),
 * kept local so it also wins over the small buttons' own min-height.
 */
const largeCls = 'w-full min-h-[50px]! px-6! sm:w-auto';

/** Close: a 30px --fill circle holding a 12px ✕, inside a 44px target. */
function CloseButton({ onClick }: { onClick: () => void }) {
  const { t } = useT();
  return (
    <button
      type="button"
      aria-label={t('web.common.close', 'Close')}
      className="group inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--label-secondary-strong)] transition-opacity active:opacity-50"
      onClick={onClick}
    >
      <span
        aria-hidden
        className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[var(--fill)] transition-colors group-hover:bg-[var(--fill-strong)]"
      >
        <Glyph name="cross" strokeWidth={2.5} className="h-3 w-3" />
      </span>
    </button>
  );
}

/**
 * The inside of a sheet: header, body, pinned footer. The header carries the
 * swipe handles when the Modal has swipe-down on.
 *
 * - `titleStyle="bar"`: the title in Headline, centred, Close trailing.
 * - `titleStyle="content"`: the title in Title 2, left-aligned at the top of
 *   the content, Close trailing (ConfirmSheet).
 */
function SheetLayout({
  titleId,
  title,
  titleStyle,
  onClose,
  footer,
  children,
}: {
  titleId: string;
  title: string;
  titleStyle: 'bar' | 'content';
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const sheet = useSheet();
  const drag = sheet?.dragProps;
  const dismiss = sheet?.dismiss ?? onClose;
  // Room for the grabber above the header row on phones.
  const grab = drag ? 'touch-none pt-3 sm:pt-0' : '';
  return (
    <>
      {titleStyle === 'bar' ? (
        <div {...drag} className={`sticky top-0 z-10 bg-inherit px-2 ${grab}`}>
          <div className="grid min-h-[52px] grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-center gap-2 py-1">
            <span aria-hidden />
            {/* Wraps rather than truncates: titles carry crop and people's names. */}
            <h2 id={titleId} className="text-center text-headline text-[var(--label)]">
              {title}
            </h2>
            <CloseButton onClick={dismiss} />
          </div>
        </div>
      ) : (
        <div {...drag} className={`sticky top-0 z-10 bg-inherit pl-4 pr-2 sm:pl-5 ${grab}`}>
          <div className="flex items-start justify-between gap-2 pt-2">
            <h2 id={titleId} className="min-w-0 flex-1 pt-2 text-left text-title2 text-[var(--label)]">
              {title}
            </h2>
            <CloseButton onClick={dismiss} />
          </div>
        </div>
      )}
      <div className={`px-4 pt-2 sm:px-5 ${footer ? 'pb-2' : 'pb-4 sm:pb-5'}`}>{children}</div>
      {footer && <div className="sticky bottom-0 z-10 bg-inherit px-4 pb-4 pt-3 sm:px-5 sm:pb-5">{footer}</div>}
    </>
  );
}

export function SheetFrame({
  title,
  onClose,
  children,
  footer,
  surface = 'elevated',
  swipeToDismiss,
  dirty,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /**
   * Pinned at the bottom of the sheet, inside the safe area: the form's
   * primary action as a 50px full-width button. It sits outside the body, so
   * a submit button there needs `form="<the form's id>"`.
   */
  footer?: ReactNode;
  /** 'grouped' when the body holds ListSections / SummaryRows (grey behind white groups). */
  surface?: 'elevated' | 'grouped';
  /** Opt-in: drag the grabber or header down to close (touch only). */
  swipeToDismiss?: boolean;
  /** Unsaved input: dismissing asks "Discard changes" / "Keep editing" first. */
  dirty?: boolean;
}) {
  const id = useId();
  return (
    <Modal label={title} labelledBy={id} onClose={onClose} surface={surface} swipeToDismiss={swipeToDismiss} dirty={dirty}>
      <SheetLayout titleId={id} title={title} titleStyle="bar" onClose={onClose} footer={footer}>
        {children}
      </SheetLayout>
    </Modal>
  );
}

export interface SummaryRow {
  label: string;
  value: ReactNode;
  /** Set the value as money: tabular figures at 600 in --label (never coloured). */
  money?: boolean;
  /** The total: Title 3, at the end, under a hairline. */
  total?: boolean;
}

/**
 * Who, what, how much: an inset group of label/value rows (the ListSection /
 * ListValueRow look, kept here so the sheets stand alone). The label leads in
 * --label-secondary; the value trails in --label, tabular. A row that does not
 * fit wraps, value under label; nothing is truncated. Also usable on its own
 * inside a SheetFrame (pass surface="grouped" there).
 */
export function SummaryRows({ rows, className = '' }: { rows: SummaryRow[]; className?: string }) {
  return (
    <dl className={`certificate overflow-hidden ${className}`}>
      {rows.map((r, i) => (
        <div
          key={i}
          className={`relative flex min-h-[52px] flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-3 ${
            i < rows.length - 1 ? 'after:absolute after:bottom-0 after:left-4 after:right-0 after:h-px after:bg-[var(--separator)]' : ''
          } ${r.total ? 'text-title3' : ''}`}
        >
          <dt className={r.total ? 'text-[var(--label)]' : 'text-[var(--label-secondary)]'}>{r.label}</dt>
          <dd className={`m-0 min-w-0 break-words text-[var(--label)] ${r.money || r.total ? 'serial' : ''}`}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ConfirmSheet({
  title,
  body,
  confirm,
  busy,
  onConfirm,
  onClose,
  summary,
  tone = 'default',
  error,
  children,
}: {
  title: string;
  body?: ReactNode;
  /** The confirm button's words: the action itself ("Accept and hold GHS 900"), never "OK". */
  confirm: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
  summary?: SummaryRow[];
  /** 'danger' for refusing or ending something: the confirm button turns red. */
  tone?: 'default' | 'danger';
  /** What went wrong on the last try (errorText), shown above the buttons. */
  error?: string | null;
  children?: ReactNode;
}) {
  const id = useId();
  const hasSummary = !!summary && summary.length > 0;
  return (
    <Modal label={title} labelledBy={id} onClose={onClose} surface={hasSummary ? 'grouped' : 'elevated'}>
      <SheetLayout
        titleId={id}
        title={title}
        titleStyle="content"
        onClose={onClose}
        footer={<ConfirmActions confirm={confirm} busy={busy} onConfirm={onConfirm} onClose={onClose} tone={tone} error={error} />}
      >
        {body && <p className="leading-relaxed text-[var(--label)]">{body}</p>}
        {hasSummary && <SummaryRows rows={summary} className={body ? 'mt-4' : ''} />}
        {children && <div className={body || hasSummary ? 'mt-4' : ''}>{children}</div>}
      </SheetLayout>
    </Modal>
  );
}

function ConfirmActions({
  confirm,
  busy,
  onConfirm,
  onClose,
  tone,
  error,
}: {
  confirm: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
  tone: 'default' | 'danger';
  error?: string | null;
}) {
  const { t } = useT();
  const sheet = useSheet();
  return (
    <>
      {error && <ErrorStamp message={error} className="mb-3" />}
      {/* Phones: the action on top, "Not yet" under it. Desk: side by side,
          right-aligned. DOM order (Not yet, then the action) is unchanged. */}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <button type="button" className={`${btnGhostCls} ${largeCls}`} onClick={sheet?.dismiss ?? onClose}>
          {t('web.common.notYet', 'Not yet')}
        </button>
        <button
          type="button"
          className={`${tone === 'danger' ? btnDangerCls : btnCls} ${largeCls}`}
          // aria-disabled, not disabled: the button keeps focus while it works,
          // and a second tap does nothing.
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onClick={() => {
            if (!busy) onConfirm();
          }}
        >
          <BusyLabel busy={busy} label={confirm} />
        </button>
      </div>
    </>
  );
}

/** After a money moment: a drawn tick, what happens next, and a reference. */
export function SuccessSheet({
  title,
  body,
  reference,
  next,
  onClose,
}: {
  title: string;
  body: ReactNode;
  /** A receipt or contract reference the person can quote. */
  reference?: string;
  /** One line on what comes next; may hold a Link ("Open the sale"). */
  next?: ReactNode;
  onClose: () => void;
}) {
  const id = useId();
  return (
    <Modal label={title} labelledBy={id} onClose={onClose} surface="elevated">
      <SuccessBody id={id} title={title} body={body} reference={reference} next={next} onClose={onClose} />
    </Modal>
  );
}

function SuccessBody({
  id,
  title,
  body,
  reference,
  next,
  onClose,
}: {
  id: string;
  title: string;
  body: ReactNode;
  reference?: string;
  next?: ReactNode;
  onClose: () => void;
}) {
  const { t } = useT();
  const sheet = useSheet();
  return (
    <div className="px-6 pb-6 pt-8 text-center sm:px-8">
      <svg viewBox="0 0 56 56" className="check-draw mx-auto h-16 w-16 text-[var(--green)]" aria-hidden>
        <circle cx="28" cy="28" r="25" fill="none" stroke="currentColor" strokeWidth="3" pathLength={1} />
        <path d="M17 29l7.5 7.5L40 21" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" pathLength={1} />
      </svg>
      <h2 id={id} className="mt-4 text-title1 text-[var(--label)]">
        {title}
      </h2>
      <p className="mx-auto mt-2 max-w-sm leading-relaxed text-[var(--label)]">{body}</p>
      {next && <p className="mx-auto mt-3 max-w-sm text-subhead leading-relaxed text-[var(--label)]">{next}</p>}
      {reference && (
        <p className="serial mt-3 text-footnote text-[var(--label-secondary)]">{t('web.common.reference', 'Reference {ref}', { ref: reference })}</p>
      )}
      <button type="button" className={`${btnCls} mt-6 w-full min-h-[50px]! px-6!`} onClick={sheet?.dismiss ?? onClose}>
        {t('web.common.done', 'Done')}
      </button>
    </div>
  );
}
