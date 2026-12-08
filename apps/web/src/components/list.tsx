import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';
import { pushNav } from '../lib/nav';
import { affixInputCls, affixTextCls, affixWrapCls, FieldError } from './ui';

/**
 * Inset grouped lists (D-060): the Settings / Wallet / Health pattern and the
 * main building block of almost every page. A ListSection is a white group
 * (--bg-cell, --radius-group) inside the page gutters, with an optional
 * Footnote header 8px above it and footer 8px below; sections sit 32px apart.
 * Its children are rows: ListRow (ListLinkRow), ListValueRow, Switch,
 * ListCell, or RadioCard from ui.tsx.
 *
 * Rows are at least 52px on touch (56px at xl, 44px under a mouse on a desk,
 * via --row-min), 12px by 16px padding. Separators are 1px --separator from
 * the text's leading edge (16px, or 58px after a 30px icon tile) to the
 * trailing edge; the last row has none. No swipe actions: what a swipe would
 * carry stays in a visible button or the row's ⋯ menu.
 */

export { PageHeader, PageChromeContext, type PageChrome } from './ui';

/** The inset hairline under a row (none under the last one). */
function sepCls(inset: boolean): string {
  return `relative after:pointer-events-none after:absolute after:bottom-0 after:right-0 after:h-px after:bg-[var(--separator)] last:after:hidden ${
    inset ? 'after:left-[58px]' : 'after:left-4'
  }`;
}
const ROW = 'flex min-h-[var(--row-min)] w-full items-center gap-3 px-4 py-3 text-left';
/** Press: --highlight at once, fading out over 300ms. Hover (mouse only) a --fill wash. */
const PRESSABLE =
  'transition-colors duration-[var(--dur-highlight)] hover:bg-[var(--fill)] active:bg-[var(--highlight)] active:duration-0 focus-visible:-outline-offset-2';

/** Footnote 13/18 --label-secondary, sentence case, 16px in from the group's edge, 8px above it. */
export function SectionHeader({
  children,
  id,
  as: Tag = 'h2',
  className = '',
}: {
  children: ReactNode;
  id?: string;
  as?: 'h2' | 'h3' | 'p';
  className?: string;
}) {
  return (
    <Tag id={id} className={`px-4 pb-2 text-footnote text-[var(--label-secondary)] ${className}`}>
      {children}
    </Tag>
  );
}

/** The same style as the header, 8px under the group. Advice that applies to every row goes here once. */
export function SectionFooter({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`px-4 pt-2 text-footnote text-[var(--label-secondary)] ${className}`}>{children}</div>;
}

/** A white inset group of rows with an optional header and footer. */
export function ListSection({
  header,
  footer,
  children,
  className = '',
  headerAs,
}: {
  header?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The header's element: h2 (default), h3 inside a Card, or p. */
  headerAs?: 'h2' | 'h3' | 'p';
}) {
  const hid = useId();
  return (
    <section aria-labelledby={header ? hid : undefined} className={`mb-8 ${className}`}>
      {header && (
        <SectionHeader id={hid} as={headerAs}>
          {header}
        </SectionHeader>
      )}
      <div className="certificate overflow-hidden">{children}</div>
      {footer && <SectionFooter>{footer}</SectionFooter>}
    </section>
  );
}

/**
 * The 30×30 icon tile that leads a row (the way Settings colours its row
 * icons): --radius-tile, a crop wash (cropAccent) or --fill, an 18px glyph.
 */
export function RowIcon({ children, wash, ink }: { children: ReactNode; wash?: string; ink?: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-tile [&_svg]:h-[18px] [&_svg]:w-[18px]"
      style={{ background: wash ?? 'var(--fill)', color: ink ?? 'var(--label-secondary-strong)' }}
    >
      {children}
    </span>
  );
}

function Accessory({ kind }: { kind: 'chevron' | 'check' | ReactNode }) {
  if (kind === 'chevron')
    return <Glyph name="chevronRight" strokeWidth={2} className="h-3.5 w-3.5 shrink-0 text-[var(--label-tertiary)]" />;
  if (kind === 'check') return <Glyph name="check" strokeWidth={2.25} className="h-5 w-5 shrink-0 text-[var(--tint)]" />;
  return <span className="flex shrink-0 items-center">{kind}</span>;
}

export interface ListRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** A RowIcon (30px tile), or any leading mark. */
  leading?: ReactNode;
  /** A value at the trailing edge: plain text reads in Body --label-secondary; pass your own node for money or a StateBadge. */
  trailing?: ReactNode;
  /** 'chevron' to drill in (the default for a link row), 'check' when picked, or a node (a StateBadge, a button). */
  accessory?: 'chevron' | 'check' | ReactNode;
  /** Makes the whole row one link (a drill-in: it slides in from the right). */
  to?: string;
  /** Router state carried by the link, e.g. where its Back should lead. */
  state?: unknown;
  /** Makes the whole row one button. With `to`, runs before navigating. */
  onClick?: () => void;
  /** A record (a lot, a sale): the title in Headline (600) instead of Body. */
  record?: boolean;
  /** For a button row that should look picked to assistive tech (a menu choice). */
  pressed?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  className?: string;
}

/**
 * One row: optional leading tile, a title (Body, or Headline for a record),
 * an optional Subhead subtitle in --label-secondary, an optional trailing
 * value, and one accessory. The whole row is one link or one button. With
 * large text the trailing value wraps under the title, left-aligned; prices
 * and names never truncate.
 */
export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  accessory,
  to,
  state,
  onClick,
  record = false,
  pressed,
  disabled,
  className = '',
  ...aria
}: ListRowProps) {
  const acc = accessory ?? (to ? 'chevron' : undefined);
  const trailingNode =
    trailing == null || trailing === false ? null : typeof trailing === 'string' || typeof trailing === 'number' ? (
      <span className="text-body text-[var(--label-secondary)]">{trailing}</span>
    ) : (
      trailing
    );
  const body = (
    <>
      {leading}
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
        <span className="min-w-0 break-words">
          <span className={`block text-[var(--label)] ${record ? 'text-headline' : 'text-body'}`}>{title}</span>
          {subtitle && <span className="block text-subhead text-[var(--label-secondary)]">{subtitle}</span>}
        </span>
        {trailingNode && <span className="flex max-w-full shrink-0 items-center gap-2">{trailingNode}</span>}
      </span>
      {acc !== undefined && acc !== null && <Accessory kind={acc} />}
    </>
  );
  const cls = `${ROW} ${sepCls(Boolean(leading))} ${className}`;
  if (to) {
    return (
      <Link
        to={to}
        state={state}
        viewTransition
        aria-label={aria['aria-label']}
        onClick={() => {
          pushNav();
          onClick?.();
        }}
        className={`${cls} ${PRESSABLE}`}
      >
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-pressed={pressed}
        aria-label={aria['aria-label']}
        className={`${cls} ${PRESSABLE} disabled:opacity-40`}
      >
        {body}
      </button>
    );
  }
  return <div className={cls}>{body}</div>;
}

/** ListRow with `to`: a drill-in row with a trailing chevron. */
export function ListLinkRow(props: ListRowProps & { to: string }) {
  return <ListRow {...props} />;
}

/**
 * A label and its value. The label leads in Body --label; the value trails in
 * Body --label-secondary, or 17/600 tabular --label for money. `total` makes
 * the row the sum: the label in Headline and the value in Title 3. With large
 * text the value wraps under the label, left-aligned.
 */
export function ListValueRow({
  label,
  value,
  money = false,
  total = false,
  className = '',
}: {
  label: ReactNode;
  value: ReactNode;
  money?: boolean;
  total?: boolean;
  className?: string;
}) {
  return (
    <div className={`${ROW} ${sepCls(false)} flex-wrap justify-between gap-x-4 gap-y-0.5 ${className}`}>
      <span className={`min-w-0 break-words text-[var(--label)] ${total ? 'text-headline' : 'text-body'}`}>{label}</span>
      <span
        className={
          total
            ? 'serial text-title3 text-[var(--label)]'
            : money
              ? 'serial text-body font-semibold text-[var(--label)]'
              : 'min-w-0 break-words text-body text-[var(--label-secondary)]'
        }
      >
        {value}
      </span>
    </div>
  );
}

/** Any content as one cell of a group (a note, a chart, a form block), with row padding and the hairline. */
export function ListCell({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`${sepCls(false)} px-4 py-3 ${className}`}>{children}</div>;
}

/**
 * An on/off switch as a full row: `<input type="checkbox" role="switch">`
 * inside the row's <label>, so the whole row toggles it. The track is 51×31:
 * --tint-fill when on; --fill plus a 1.5px --border-control ring (3.44) when
 * off. The 27px white thumb moves on the snappy spring, so position carries
 * the state as well as colour; more contrast adds an "I" mark when on.
 */
export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled,
  className = '',
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <label className={`group/switch ${ROW} ${sepCls(false)} cursor-pointer has-[:disabled]:cursor-not-allowed ${className}`}>
      <span className="min-w-0 flex-1">
        <span id={`${id}-l`} className="block text-body text-[var(--label)]">
          {label}
        </span>
        {description && (
          <span id={`${id}-d`} className="block text-subhead text-[var(--label-secondary)]">
            {description}
          </span>
        )}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="sr-only"
        checked={checked}
        disabled={disabled}
        aria-labelledby={`${id}-l`}
        aria-describedby={description ? `${id}-d` : undefined}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden="true"
        className="relative h-[31px] w-[51px] shrink-0 rounded-full bg-[var(--fill)] shadow-[inset_0_0_0_1.5px_var(--border-control)] transition-[background-color,box-shadow] duration-[var(--dur-base)] group-has-[:checked]/switch:bg-[var(--tint-fill)] group-has-[:checked]/switch:shadow-none group-has-[:focus-visible]/switch:outline-2 group-has-[:focus-visible]/switch:outline-offset-2 group-has-[:focus-visible]/switch:outline-[var(--tint)] group-has-[:disabled]/switch:opacity-40"
      >
        <span className="absolute left-[12px] top-[10px] h-[11px] w-[2px] rounded-full bg-white opacity-0 group-has-[:checked]/switch:opacity-[var(--switch-mark-opacity)]" />
        <span className="absolute left-[2px] top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow-[var(--shadow-thumb)] transition-transform duration-[var(--dur-slow)] ease-[var(--spring-snappy)] group-has-[:checked]/switch:translate-x-5 motion-reduce:transition-none" />
      </span>
    </label>
  );
}

/**
 * A number to type, with 44px gray − and + capsules either side (HIG
 * steppers, with the field as the main control). The unit reads inside the
 * field ("bags"). The buttons step by `step` within min/max; what they set is
 * echoed to screen readers. `value` is the field's text, so an empty or
 * half-typed field is allowed; onChange gets the new text.
 */
export function QuantityField({
  value,
  onChange,
  step = 1,
  min = 0,
  max,
  unit,
  label,
  id: idProp,
  error,
  hint,
  name,
  disabled,
  className = '',
}: {
  value: string | number;
  onChange: (next: string) => void;
  step?: number;
  min?: number;
  max?: number;
  unit: string;
  label: ReactNode;
  id?: string;
  error?: string | null;
  hint?: ReactNode;
  name?: string;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useT();
  const autoId = useId();
  const id = idProp ?? autoId;
  const [echo, setEcho] = useState('');
  const text = String(value);
  const n = Number(text.replace(/,/g, ''));
  const current = text.trim() !== '' && Number.isFinite(n) ? n : null;
  const decimals = (String(step).split('.')[1] ?? '').length;
  const atMin = current !== null && current <= min;
  const atMax = max !== undefined && current !== null && current >= max;

  const bump = (dir: 1 | -1) => {
    let next = (current ?? min) + dir * step;
    if (current === null && dir === 1) next = Math.max(min, step);
    next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    const out = Number(next.toFixed(decimals));
    onChange(String(out));
    setEcho(`${out} ${unit}`);
  };

  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  const stepCls =
    'inline-flex h-11 w-14 shrink-0 items-center justify-center rounded-full bg-[var(--fill)] text-[var(--label)] transition-[background-color,scale] not-disabled:hover:bg-[var(--fill-strong)] not-disabled:active:bg-[var(--fill-strong)] motion-safe:not-disabled:active:scale-[0.97] disabled:opacity-40';

  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-subhead font-semibold text-[var(--label)]">
        {label}
      </label>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className={stepCls}
          disabled={disabled || atMin}
          aria-controls={id}
          aria-label={t('web.qty.less', 'Fewer {unit}', { unit })}
          onClick={() => bump(-1)}
        >
          <Glyph name="minus" strokeWidth={2.25} className="h-5 w-5" />
        </button>
        <div className={`${affixWrapCls} min-w-0 flex-1`}>
          <input
            id={id}
            name={name}
            className={`${affixInputCls} text-center`}
            inputMode={decimals > 0 ? 'decimal' : 'numeric'}
            autoComplete="off"
            enterKeyHint="next"
            disabled={disabled}
            value={text}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => onChange(e.target.value)}
          />
          <span className={`${affixTextCls} pr-3`}>{unit}</span>
        </div>
        <button
          type="button"
          className={stepCls}
          disabled={disabled || atMax}
          aria-controls={id}
          aria-label={t('web.qty.more', 'More {unit}', { unit })}
          onClick={() => bump(1)}
        >
          <Glyph name="plus" strokeWidth={2.25} className="h-5 w-5" />
        </button>
      </div>
      <span className="sr-only" aria-live="polite">
        {echo}
      </span>
      <FieldError id={`${id}-error`} message={error} />
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-footnote text-[var(--label-secondary)]">
          {hint}
        </p>
      )}
    </div>
  );
}
