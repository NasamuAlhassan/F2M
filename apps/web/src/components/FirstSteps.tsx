import { useState } from 'react';
import type { Role } from '../api';
import { useT, type Translate } from '../lib/i18n';
import { useAccount } from '../lib/session';
import { Glyph } from './engrave';
import { quietBtnCls } from './ui';

interface Step {
  glyph: string;
  label: string;
  /** The whole sentence, for a screen reader and a long press. */
  full: string;
}

function stepsFor(role: Role, t: Translate): Step[] {
  if (role === 'buyer')
    return [
      { glyph: 'search', label: t('web.firstSteps.buyerA', 'Make an offer'), full: t('web.firstSteps.buyer1', 'Find produce and make an offer.') },
      { glyph: 'lock', label: t('web.firstSteps.buyerB', 'Pay. F2M holds it'), full: t('web.firstSteps.buyer2', 'When the farmer accepts, pay. F2M holds your money.') },
      { glyph: 'check', label: t('web.firstSteps.buyerC', 'Check, then confirm'), full: t('web.firstSteps.buyer3', 'Check the goods when they arrive, then confirm.') },
    ];
  if (role === 'farmer')
    return [
      { glyph: 'basket', label: t('web.firstSteps.farmerA', 'List your harvest'), full: t('web.firstSteps.farmer1', 'List what you have to sell, here or from your phone menu.') },
      { glyph: 'sms', label: t('web.firstSteps.farmerB', 'Answer offers'), full: t('web.firstSteps.farmer2', 'Answer each offer: accept it, refuse it or name your price.') },
      { glyph: 'check', label: t('web.firstSteps.farmerC', 'Get paid'), full: t('web.firstSteps.farmer3', 'You get part of the money at pickup and the rest after delivery.') },
    ];
  return [
    { glyph: 'list', label: t('web.firstSteps.driverA', 'Accept a job'), full: t('web.firstSteps.driver1', 'Choose a job on the board and accept it.') },
    { glyph: 'lock', label: t('web.firstSteps.driverB', 'Go when the fee is held'), full: t('web.firstSteps.driver2', 'Wait until your fee is held, then go to the farm.') },
    { glyph: 'route', label: t('web.firstSteps.driverC', 'Deliver, get paid'), full: t('web.firstSteps.driver3', 'Tap each step as you go. You are paid after delivery.') },
  ];
}

const read = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};

/** Three plain steps on a person's home page until they put them away, on this phone. */
export function FirstSteps({ role }: { role: Role }) {
  const { account } = useAccount();
  if (!account || account.role !== role) return null;
  return <Card key={account.id} storeKey={`f2m.firststeps.${account.id}`} role={role} />;
}

function Card({ storeKey, role }: { storeKey: string; role: Role }) {
  const { t } = useT();
  const [gone, setGone] = useState(() => read(storeKey));
  if (gone) return null;
  const put = () => {
    try {
      localStorage.setItem(storeKey, '1');
    } catch {
      // Private browsing: it is put away for now and shows again next time.
    }
    setGone(true);
  };
  // Three pictures in a row, each with a few words (research: docs/plans/overnight-web.md). The whole sentence stays for a screen reader.
  return (
    <section aria-label={t('web.firstSteps.title', 'How it works')} className="certificate mb-6 px-3 pb-1 pt-4">
      <ol className="grid grid-cols-3 gap-2">
        {stepsFor(role, t).map((step, i) => (
          <li key={step.label} title={step.full} className="flex min-w-0 flex-col items-center gap-2 text-center">
            <span aria-hidden="true" className="relative flex h-12 w-12 items-center justify-center rounded-full bg-[var(--tint-wash)] text-[var(--tint-strong)]">
              <Glyph name={step.glyph} className="h-6 w-6" />
              <span className="serial absolute -left-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--tint)] text-caption2 font-semibold text-[var(--on-tint)]">{i + 1}</span>
            </span>
            <span aria-hidden="true" className="text-pretty text-footnote font-semibold leading-snug text-[var(--label)]">
              {step.label}
            </span>
            <span className="sr-only">{step.full}</span>
          </li>
        ))}
      </ol>
      <button type="button" className={`${quietBtnCls} mt-1 w-full justify-center`} onClick={put}>
        {t('web.firstSteps.done', 'Got it')}
      </button>
    </section>
  );
}
