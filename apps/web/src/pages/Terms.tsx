import { useEffect } from 'react';
import { ListCell, ListRow, ListSection } from '../components/list';
import { PageHeader } from '../components/ui';
import { useT } from '../lib/i18n';

/*
 * DRAFT terms of use, open to anyone. The lines below only describe what the
 * product does today; they are for a lawyer to rewrite, and the page says so.
 * English only, like the privacy notice. Keep them true when behaviour changes.
 */
const SECTIONS: { title: string; lines: string[] }[] = [
  {
    title: 'What F2M is',
    lines: [
      'F2M is a place where farmers list produce, buyers make offers and drivers carry it. F2M keeps the record of each sale and of the money.',
      'F2M does not buy or own the produce.',
    ],
  },
  {
    title: 'Your account',
    lines: ['Use your own phone number and give true details. Keep your password to yourself.'],
  },
  {
    title: 'Selling and buying',
    lines: [
      'A farmer says honestly what the produce is, how much there is, its quality and the price.',
      'An offer becomes a sale when the other side accepts it.',
    ],
  },
  {
    title: 'Money',
    lines: [
      'The buyer pays before collection and F2M holds the money.',
      'The farmer receives part of it when the produce is collected, and the rest when the buyer confirms it arrived or the time shown on the sale runs out.',
      'Any F2M fee is added to what the buyer pays and shown with the payment details. The farmer receives the agreed price.',
    ],
  },
  {
    title: 'Quality and problems',
    lines: [
      'Either side can ask for an independent inspector.',
      'A buyer can report a problem within the time shown on the sale. The farmer answers, and F2M reviews a claim the farmer does not accept.',
    ],
  },
  {
    title: 'Drivers',
    lines: [
      'The transport fee is held when a driver takes the job and paid after delivery.',
      'A driver who gives a job back or does not come is marked for it. Repeated marks pause new job offers for a while.',
      'A driver chooses whether to share their location. While it is on, the buyer and the farmer on that sale can see how far away they are.',
    ],
  },
];

const UNWRITTEN = [
  'Who holds the money in law, and what happens to it if F2M stops operating.',
  'Who bears loss or damage on the road.',
  'The limits of F2M’s responsibility.',
  'Closing or suspending an account.',
  'How disagreements are settled, and which law applies.',
  'How these terms may change.',
];

export function TermsPage() {
  const { t, code } = useT();
  useEffect(() => {
    document.title = `${t('web.terms.title', 'Terms of use')} · Farm to Market`;
  }, [t]);

  return (
    <div className="mx-auto max-w-[var(--measure)]">
      <PageHeader title={t('web.terms.title', 'Terms of use')} summary={t('web.terms.summary', 'How selling, buying, money and delivery work on F2M.')} />
      <p className="mb-6 rounded-notice bg-[var(--orange-wash)] px-4 py-3 text-subhead font-semibold text-[var(--label)]">
        {t('web.terms.draft', 'Draft. A lawyer has not reviewed this and it is not yet an agreement.')}
        {code !== 'en' && ` ${t('web.terms.englishOnly', 'It is only in English for now.')}`}
      </p>
      <div lang="en">
        {SECTIONS.map((s) => (
          <ListSection key={s.title} header={s.title}>
            {s.lines.map((line) => (
              <ListCell key={line}>
                <p className="text-pretty text-body leading-relaxed text-[var(--label)]">{line}</p>
              </ListCell>
            ))}
          </ListSection>
        ))}
        <ListSection header="Still to be written">
          {UNWRITTEN.map((line) => (
            <ListCell key={line}>
              <p className="text-pretty text-body leading-relaxed text-[var(--label-secondary)]">{line}</p>
            </ListCell>
          ))}
        </ListSection>
      </div>
      <ListSection>
        <ListRow to="/privacy" title={t('web.account.privacy', 'Privacy and my data')} />
      </ListSection>
    </div>
  );
}
