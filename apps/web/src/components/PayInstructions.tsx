import { useState } from 'react';
import { dateTime, ghs, type PayInstruction } from '../api';
import { useT } from '../lib/i18n';
import { formatMsisdn } from '../lib/phone';
import { ListRow, ListSection } from './list';
import { pillCls } from './ui';

/**
 * "Pay GHS 900 to 024 123 4567 and write F2M-3FA9C1" — the pilot's manual money rail
 * (PAYMENT_PROVIDER=manual). The server sends these only while a hold is waiting, so the card
 * is there until the money clears and then goes by itself. With simulated payments the list is
 * empty and nothing shows.
 *
 * Honest wording: F2M has not received anything until the reference matches. Never "escrow".
 */
export function PayInstructions({ items }: { items: PayInstruction[] | null | undefined }) {
  const { t, code } = useT();
  if (!items || items.length === 0) return null;
  return (
    <ListSection
      header={t('web.pay.title', 'How to pay')}
      footer={t(
        'web.pay.footer',
        'F2M sees your payment when the reference matches, usually within minutes. Until then nothing is held, and the farmer keeps the produce.',
      )}
    >
      {items.map((p) => (
        <PayRow key={p.reference} p={p} t={t} code={code} />
      ))}
    </ListSection>
  );
}

function PayRow({ p, t, code }: { p: PayInstruction; t: ReturnType<typeof useT>['t']; code: string }) {
  const [copied, setCopied] = useState(false);
  const number = formatMsisdn(p.payTo);
  const copy = () => {
    try {
      void navigator.clipboard?.writeText(p.reference).then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      });
    } catch {
      // No clipboard (an old browser, an insecure page): the reference is on screen to copy by hand.
    }
  };
  return (
    <>
      <ListRow
        record
        title={
          p.forTransport
            ? t('web.pay.sendTransport', 'Send {amount} for the driver', { amount: ghs(p.amount, code) })
            : t('web.pay.send', 'Send {amount}', { amount: ghs(p.amount, code) })
        }
        subtitle={
          p.payToName
            ? t('web.pay.toNamed', 'To {name}, mobile money {number}', { name: p.payToName, number })
            : t('web.pay.toNumber', 'To mobile money {number}', { number })
        }
      />
      <ListRow
        title={t('web.pay.writeRef', 'Write this as the reference')}
        subtitle={
          p.dueBy ? t('web.pay.until', 'Pay by {when}', { when: dateTime(p.dueBy, code) }) : undefined
        }
        trailing={
          <span className="flex items-center gap-2">
            <span className="serial text-body font-semibold text-[var(--label)]">{p.reference}</span>
            <button type="button" className={`${pillCls} px-3`} onClick={copy} aria-live="polite">
              {copied ? t('web.pay.copied', 'Copied') : t('web.pay.copy', 'Copy')}
            </button>
          </span>
        }
      />
    </>
  );
}
