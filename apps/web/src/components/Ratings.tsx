import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type DealRatings, type Rating, type RatingParty } from '../api';
import { useT } from '../lib/i18n';
import { ListCell, ListRow, ListSection } from './list';
import { btnCls, BusyLabel, FormField, inputCls, useErrorText } from './ui';

/**
 * How others found a person, as the server's reputation shape sends it: `average` is null until
 * there are three ratings. Below that the page says "New" or "2 ratings", never a lone score
 * that one friend or one enemy could set. Nothing at all when the server sent no rating.
 */
export function RatingLine({
  rating,
  hideNew = false,
  className = '',
}: {
  rating: Rating | null | undefined;
  /** Say nothing for someone with no ratings: in a list where nearly everyone is new, the line tells nobody anything. */
  hideNew?: boolean;
  className?: string;
}) {
  const { t, tn } = useT();
  if (!rating || (hideNew && rating.count === 0)) return null;
  const text =
    rating.average !== null
      ? t('web.rating.score', '{score} out of 5 · {count} ratings', { score: rating.average.toFixed(1), count: rating.count })
      : rating.count === 0
        ? t('web.rating.new', 'New on Farm to Market')
        : tn('web.rating.fewCount', rating.count, { one: '{count} rating so far', other: '{count} ratings so far' });
  return (
    <span className={`inline-flex items-center gap-1 text-footnote text-[var(--label-secondary-strong)] ${className}`}>
      {rating.average !== null && (
        <span aria-hidden className="text-[var(--tint-strong)]">
          ★
        </span>
      )}
      {text}
    </span>
  );
}

const PARTY_WORD = (party: RatingParty, t: ReturnType<typeof useT>['t']): string =>
  party === 'farmer' ? t('web.rating.partyFarmer', 'farmer') : party === 'buyer' ? t('web.rating.partyBuyer', 'buyer') : t('web.rating.partyDriver', 'driver');

/**
 * After the order is received, each party can rate the others once (no editing). Shows a form per
 * person still to rate and, below it, what this person already gave. Nothing before then.
 * `sample` (the design fixtures) never sends.
 */
export function RateCard({
  dealId,
  ratings,
  queryKey,
  sample = false,
}: {
  dealId: string;
  ratings: DealRatings | null | undefined;
  queryKey: QueryKey;
  sample?: boolean;
}) {
  const { t } = useT();
  if (!ratings || (ratings.canRate.length === 0 && ratings.given.length === 0)) return null;
  return (
    <>
      {ratings.canRate.length > 0 && (
        <ListSection
          header={t('web.rating.title', 'How did it go?')}
          footer={t('web.rating.footer', 'Ratings help the next person decide. You can rate once and cannot change it. Be fair and stick to what happened.')}
        >
          {ratings.canRate.map((c) => (
            <RateForm key={c.about} dealId={dealId} about={c.about} name={c.name} queryKey={queryKey} sample={sample} />
          ))}
        </ListSection>
      )}
      {ratings.given.length > 0 && (
        <ListSection header={t('web.rating.given', 'Your ratings')}>
          {ratings.given.map((g) => (
            <ListRow
              key={g.about}
              title={t('web.rating.gaveTitle', 'Your {party}', { party: PARTY_WORD(g.about, t) })}
              subtitle={g.comment ?? undefined}
              trailing={
                <span className="serial text-body font-semibold text-[var(--label)]" aria-label={t('web.rating.starsOf', '{n} out of 5 stars', { n: g.stars })}>
                  {'★'.repeat(g.stars)}
                  <span className="text-[var(--label-tertiary)]">{'★'.repeat(5 - g.stars)}</span>
                </span>
              }
            />
          ))}
        </ListSection>
      )}
    </>
  );
}

function RateForm({ dealId, about, name, queryKey, sample }: { dealId: string; about: RatingParty; name: string; queryKey: QueryKey; sample: boolean }) {
  const { t } = useT();
  const say = useErrorText();
  const qc = useQueryClient();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const send = useMutation({
    mutationFn: () =>
      sample
        ? Promise.resolve({ ok: true })
        : api<{ ok: boolean }>(`/api/deals/${dealId}/ratings`, {
            method: 'POST',
            body: JSON.stringify({ about, stars, ...(comment.trim() ? { comment: comment.trim() } : {}) }),
          }),
    onSuccess: () => {
      setSent(true);
      if (!sample) void qc.invalidateQueries({ queryKey });
    },
    onError: (err) => {
      setProblem(say(err, t('web.rating.failed', 'Could not send your rating. Nothing was changed.')));
      // Already rated, or the sale moved on: show it as it now stands.
      void qc.invalidateQueries({ queryKey });
    },
  });

  if (sent) {
    return (
      <ListCell>
        <p className="text-body text-[var(--label)]">{t('web.rating.thanks', 'Thank you. Your rating of {name} is saved.', { name })}</p>
      </ListCell>
    );
  }
  return (
    <ListCell>
      <p className="text-headline text-[var(--label)]">{t('web.rating.rateWho', 'Rate your {party}, {name}', { party: PARTY_WORD(about, t), name })}</p>
      <div role="radiogroup" aria-label={t('web.rating.starsLabel', 'Stars for {name}', { name })} className="mt-2 flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={stars === n}
            aria-label={t('web.rating.starsOf', '{n} out of 5 stars', { n })}
            onClick={() => setStars(n)}
            className={`flex h-11 w-11 items-center justify-center rounded-full text-[28px] leading-none transition-transform motion-safe:active:scale-90 ${
              n <= stars ? 'text-[var(--tint)]' : 'text-[var(--label-tertiary)]'
            }`}
          >
            ★
          </button>
        ))}
      </div>
      <div className="mt-3">
        <FormField id={`rate-${about}`} label={t('web.rating.comment', 'A few words')} optional={t('web.common.optional', 'Optional')}>
          <textarea
            id={`rate-${about}`}
            className={`${inputCls} min-h-20 py-3 leading-snug`}
            maxLength={300}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </FormField>
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-subhead text-[var(--red)]">
          {problem}
        </p>
      )}
      <button
        type="button"
        className={`${btnCls} mt-3`}
        disabled={stars === 0 || send.isPending}
        aria-busy={send.isPending || undefined}
        onClick={() => {
          setProblem(null);
          send.mutate();
        }}
      >
        <BusyLabel busy={send.isPending} label={t('web.rating.send', 'Send rating')} busyLabel={t('web.rating.sending', 'Sending…')} />
      </button>
    </ListCell>
  );
}
