import type { ReactNode } from 'react';
import { ghs } from '../api';
import { useT } from '../lib/i18n';
import { Glyph } from './engrave';

/**
 * Where an amount of money is right now: held, on its way, paid, returned or
 * not paid. Each state has its own glyph and its own words, so colour is never
 * the only signal, and held money is never shown as paid.
 *
 * D-060: the amount is always --label, 17/600 tabular (a cancelled amount is
 * --label-secondary, struck through). The state's colour lives in the chip,
 * never on the figure. The chip has StateBadge geometry with a 14px glyph.
 */
export type MoneyStateKind = 'held' | 'moving' | 'paid' | 'refunded' | 'cancelled';

const MARK: Record<MoneyStateKind, string | null> = {
  held: 'lock',
  moving: 'clock',
  paid: 'check',
  refunded: 'return',
  cancelled: 'cross',
};

// Orange, blue and green text on their own washes; the two grays are
// --label-secondary-strong on --fill (5.90 over grey, 6.56 over white).
const TONE: Record<MoneyStateKind, string> = {
  held: 'bg-[var(--orange-wash)] text-[var(--orange)]',
  moving: 'bg-[var(--blue-wash)] text-[var(--blue)]',
  paid: 'bg-[var(--green-wash)] text-[var(--green)]',
  refunded: 'bg-[var(--fill)] text-[var(--label-secondary-strong)]',
  cancelled: 'bg-[var(--fill)] text-[var(--label-secondary-strong)]',
};

export function MoneyState({
  state,
  amount,
  note,
  label,
  className = '',
}: {
  state: MoneyStateKind;
  /** Pesewas. Null shows the state alone: no figure, no dash. */
  amount: number | null;
  /** One short line under it: what releases held money, when it lands. */
  note?: ReactNode;
  /** Override the state's words for one screen ("Held for Ama"). */
  label?: string;
  className?: string;
}) {
  const { t, code } = useT();
  const words: Record<MoneyStateKind, string> = {
    held: t('web.money.held', 'Held for you'),
    moving: t('web.money.moving', 'On its way'),
    paid: t('web.money.paid', 'Paid'),
    refunded: t('web.money.refunded', 'Returned'),
    cancelled: t('web.money.cancelled', 'Not paid'),
  };
  const mark = MARK[state];
  return (
    <span className={`inline-flex flex-col gap-0.5 ${className}`}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {amount !== null && (
          <span
            className={
              state === 'cancelled'
                ? 'serial text-body font-semibold text-[var(--label-secondary)] line-through decoration-1'
                : 'serial text-body font-semibold text-[var(--label)]'
            }
          >
            {ghs(amount, code)}
          </span>
        )}
        <span
          className={`stamp inline-flex min-h-6 items-center gap-1 whitespace-nowrap px-2 py-0.5 text-footnote font-semibold ${TONE[state]}`}
        >
          {mark && <Glyph name={mark} strokeWidth={2} className="h-3.5 w-3.5" />}
          {label ?? words[state]}
        </span>
      </span>
      {note && <span className="text-footnote text-[var(--label-secondary)]">{note}</span>}
    </span>
  );
}
