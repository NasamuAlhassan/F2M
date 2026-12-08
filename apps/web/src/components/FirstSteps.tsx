import { useState } from 'react';
import type { Role } from '../api';
import { useT, type Translate } from '../lib/i18n';
import { useAccount } from '../lib/session';
import { ListCell, ListSection } from './list';
import { quietBtnCls } from './ui';

function stepsFor(role: Role, t: Translate): string[] {
  if (role === 'buyer')
    return [
      t('web.firstSteps.buyer1', 'Find produce and make an offer.'),
      t('web.firstSteps.buyer2', 'When the farmer accepts, pay. F2M holds your money.'),
      t('web.firstSteps.buyer3', 'Check the goods when they arrive, then confirm.'),
    ];
  if (role === 'farmer')
    return [
      t('web.firstSteps.farmer1', 'List what you have to sell, here or from your phone menu.'),
      t('web.firstSteps.farmer2', 'Answer each offer: accept it, refuse it or name your price.'),
      t('web.firstSteps.farmer3', 'You get part of the money at pickup and the rest after delivery.'),
    ];
  return [
    t('web.firstSteps.driver1', 'Choose a job on the board and accept it.'),
    t('web.firstSteps.driver2', 'Wait until your fee is held, then go to the farm.'),
    t('web.firstSteps.driver3', 'Tap each step as you go. You are paid after delivery.'),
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
  return (
    <ListSection header={t('web.firstSteps.title', 'How it works')}>
      <ol>
        {stepsFor(role, t).map((step, i) => (
          <li key={step}>
            <ListCell className={i ? 'border-t border-[var(--separator)]' : ''}>
              <p className="flex gap-3 text-body text-[var(--label)]">
                <span aria-hidden="true" className="serial shrink-0 font-semibold text-[var(--tint-strong)]">
                  {i + 1}
                </span>
                <span className="text-pretty">{step}</span>
              </p>
            </ListCell>
          </li>
        ))}
      </ol>
      <div className="border-t border-[var(--separator)] px-1">
        <button
          type="button"
          className={`${quietBtnCls} w-full justify-center`}
          onClick={() => {
            try {
              localStorage.setItem(storeKey, '1');
            } catch {
              // Private browsing: it is put away for now and shows again next time.
            }
            setGone(true);
          }}
        >
          {t('web.firstSteps.done', 'Got it')}
        </button>
      </div>
    </ListSection>
  );
}
